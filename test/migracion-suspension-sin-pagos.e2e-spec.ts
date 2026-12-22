import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';
import type { QueryRunner } from 'typeorm';
import { SuspensionSinPagos1797277900000 } from '../src/db/migraciones/1797277900000-suspension-sin-pagos';
import { escenarioHttp } from './arnes';

/**
 * Spec 027 (R2 «existentes», P2, P5; AC-1, AC-6, AC-9): migración suspension-sin-pagos. En Demo Norte, ya en cobro por casa, se dejan
 * sin pagos: la casa UNO-B-204 (Ana 10000003 y José 10000004), el TAG de Jardines 10000010 (proveedor, no lo cubre una casa), el de
 * Pedro 10000050 con cobro (personal especial: P5, fuera) y un TAG cancelado. La casa UNO-A-101 sí tiene cuota. Se genera una carga
 * justo antes. La migración corre como el dueño (`urlOwner`): con RLS FORCE, sin el NO FORCE no vería ninguna fila.
 */
const V = '/api/v1';
const MOTIVO = 'Suspensión automática: sin pagos registrados';
const CONTEO = readFileSync(join(__dirname, '..', 'scripts', 'conteo-sin-pagos.sql'), 'utf8');

describe('migración suspension-sin-pagos (spec 027)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  let owner: Client;
  let h = '';
  const qr = () => ({ query: (sql: string, params?: unknown[]) => owner.query(sql, params) }) as unknown as QueryRunner;
  const migracion = new SuspensionSinPagos1797277900000();
  const tag = (n: string) => e.ids.tags[`norte:${n}`];
  const unidad = async (clave: string): Promise<string> => (await db.query('SELECT id FROM unidades WHERE clave = $1', [clave])).rows[0].id;
  const suspendidos = async () =>
    (await db.query("SELECT numero, to_char(suspendido_desde, 'YYYY-MM') AS s FROM tags WHERE privada_id = $1 AND suspendido_desde IS NOT NULL ORDER BY numero", [e.ids.privadas.norte])).rows
      .map((f: { numero: string; s: string }) => [f.numero, f.s]);
  const casasSuspendidas = async () =>
    (await db.query("SELECT clave, to_char(suspendida_desde, 'YYYY-MM') AS s FROM unidades WHERE suspendida_desde IS NOT NULL ORDER BY clave")).rows.map((f: { clave: string; s: string }) => [f.clave, f.s]);
  const deMigracion = async () =>
    (await db.query("SELECT entidad, entidad_id, usuario_id, accion, motivo, antes, despues FROM bitacora WHERE autor_sistema = 'migracion' AND (motivo LIKE '%sin pagos%' OR motivo LIKE '%suspension-sin-pagos%') ORDER BY id")).rows as
      { entidad: string; entidad_id: string; usuario_id: string | null; accion: string; motivo: string; antes: object; despues: Record<string, unknown> }[];
  const conteo = async () => {
    const resultados = (await db.query(CONTEO)) as unknown as { fields?: { name: string }[]; rows: Record<string, unknown>[] }[];
    return (resultados.find((r) => r.fields?.some((f) => f.name === 'tags_sin_pagos')) as { rows: Record<string, unknown>[] }).rows.find((f) => f.privada === 'Demo Norte');
  };

  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte']);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
    owner = new Client({ connectionString: e.base.urlOwner });
    await owner.connect();
    h = (await db.query("SELECT to_char(date_trunc('month', (now() AT TIME ZONE zona_horaria)::date - (dia_inicio_periodo - 1)), 'YYYY-MM') AS h FROM privadas WHERE id = $1", [e.ids.privadas.norte])).rows[0].h;
    await db.query("UPDATE privadas SET modalidad_cobro = 'por_unidad' WHERE id = $1", [e.ids.privadas.norte]);
    await db.query("UPDATE unidades SET pagado_hasta = '2026-11-01' WHERE clave = 'UNO-A-101'");
    await db.query('UPDATE tags SET pagado_hasta = NULL WHERE id = ANY ($1)', [[tag('10000003'), tag('10000004'), tag('10000010')]]);
    await db.query('UPDATE tags SET sin_cobro = false WHERE id = $1', [tag('10000050')]);
    await db.query("UPDATE tags SET pagado_hasta = NULL, estado_admin = 'cancelado' WHERE id = $1", [tag('10000020')]);
    expect((await e.api('super.norte').post(`${V}/cargas`)).status).toBe(201); // la última carga, antes de la migración
    expect(await conteo()).toMatchObject({ tags_sin_pagos: 1, casas_sin_pagos: 1, tags_de_casas_sin_pagos: 2, en_ultima_carga: 0, ya_automaticos: 0, visitas_especiales_sin_pagos: 1 });
    await migracion.up(qr());
  });
  afterAll(async () => {
    await owner.end();
    await db.end();
    await e.cerrar();
  });

  it('AC-1: suspende desde H el TAG sin pagos y la casa sin cuota con sus TAGs cubiertos; nada más', async () => {
    expect(await suspendidos()).toEqual([['10000003', h], ['10000004', h], ['10000010', h]]);
    expect(await casasSuspendidas()).toEqual([['UNO-B-204', h]]);
  });

  it('AC-1, AC-8: una entrada `suspender` de autor migración por la casa y por cada TAG, con el motivo y automatica', async () => {
    const casa = await unidad('UNO-B-204');
    const filas = (await deMigracion()).map((b) => [b.entidad, b.entidad_id, b.usuario_id, b.accion, b.motivo, b.despues.automatica, b.despues.clave ?? null]);
    expect(filas.sort((a, b) => String(a[1]).localeCompare(String(b[1])))).toEqual([
      ['unidad', casa, null, 'suspender', MOTIVO, true, null],
      ['tag', tag('10000003'), null, 'suspender', MOTIVO, true, 'UNO-B-204'],
      ['tag', tag('10000004'), null, 'suspender', MOTIVO, true, 'UNO-B-204'],
      ['tag', tag('10000010'), null, 'suspender', MOTIVO, true, null],
    ].sort((a, b) => String(a[1]).localeCompare(String(b[1]))));
  });

  it('AC-9, AC-6: el conteo da 0 y la carga al panel no cambia (sin pagos ya no entraban)', async () => {
    expect(await conteo()).toMatchObject({ tags_sin_pagos: 0, casas_sin_pagos: 0, tags_de_casas_sin_pagos: 0, en_ultima_carga: 0, ya_automaticos: 3, visitas_especiales_sin_pagos: 1 });
    const carga = (await e.api('super.norte').post(`${V}/cargas/vista-previa`)).body;
    expect([carga.entran, carga.salen]).toEqual([[], []]);
  });

  it('es idempotente: otra corrida no escribe nada', async () => {
    const antes = (await deMigracion()).length;
    await migracion.up(qr());
    expect((await deMigracion()).length).toBe(antes);
    expect(await suspendidos()).toEqual([['10000003', h], ['10000004', h], ['10000010', h]]);
  });

  it('down: quita solo lo suyo (lo que después se reactivó o suspendió otra persona no se toca) y deja su entrada', async () => {
    // 10000010 se reactivó después (cobrando el mes en curso: con pago y sin suspensión): el down no lo toca.
    await db.query("UPDATE tags SET pagado_hasta = '2026-12-01', suspendido_desde = NULL WHERE id = $1", [tag('10000010')]);
    await migracion.down(qr());
    expect(await suspendidos()).toEqual([]);
    expect(await casasSuspendidas()).toEqual([]);
    const revertidos = (await deMigracion()).filter((b) => b.accion === 'reanudar').map((b) => b.entidad_id).sort();
    expect(revertidos).toEqual([await unidad('UNO-B-204'), tag('10000003'), tag('10000004')].sort());
    // otro ciclo: vuelve a subir y suspende lo que sigue sin pagos
    await migracion.up(qr());
    expect(await suspendidos()).toEqual([['10000003', h], ['10000004', h]]);
    expect(await conteo()).toMatchObject({ tags_sin_pagos: 0, casas_sin_pagos: 0, en_ultima_carga: 0 });
  });
});
