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
 * antes. Para el down (g): Jardines tiene además 30000101 a 30000103 sin pagos (los suspende la migración) y 30000105 pagado con una
 * suspensión manual (019) anterior a la migración. Hay una casa vacía, UNO-C-999, sin pagos y sin TAGs cubiertos (e): no se suspende.
 * La migración corre como el dueño (`urlOwner`): con RLS FORCE, sin el NO FORCE no vería ninguna fila.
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
  const idDe = async (n: string): Promise<string> => (await db.query('SELECT id FROM tags WHERE privada_id = $1 AND numero = $2', [e.ids.privadas.norte, n])).rows[0].id;
  /** Lo que suspende la API (KEYLOOP_HOY = 2026-12-05). */
  const H_API = '2026-12';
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
    for (const [numero, pagado] of [['30000101', null], ['30000102', null], ['30000103', null], ['30000105', '2026-12-01']]) {
      await db.query('INSERT INTO tags (empresa_id, privada_id, numero, titular_id, pagado_hasta) SELECT empresa_id, privada_id, $2, titular_id, $3::date FROM tags WHERE id = $1', [tag('10000010'), numero, pagado]);
    }
    // La suspensión manual (019): se solicita y la aprueba otra persona (sin tickets: sin reembolso).
    const solicitud = await e.api('super.norte').post(`${V}/tags/${await idDe('30000105')}/solicitar-suspension`, { motivo: 'Suspensión manual (019)' });
    expect(solicitud.status).toBe(201);
    expect((await e.api('admin.demo').post(`${V}/solicitudes/${solicitud.body.solicitudId}/aprobar`, {})).status).toBe(200);
    await db.query("INSERT INTO unidades (empresa_id, privada_id, calle_id, edificio, interior, clave, busqueda) SELECT empresa_id, privada_id, calle_id, 'C', '999', 'UNO-C-999', 'calle uno c 999' FROM unidades WHERE clave = 'UNO-A-101'");
    expect((await e.api('super.norte').post(`${V}/cargas`)).status).toBe(201); // la última carga, antes de la migración
    expect(await conteo()).toMatchObject({ tags_sin_pagos: 4, casas_sin_pagos: 1, tags_de_casas_sin_pagos: 2, en_ultima_carga: 0, ya_automaticos: 0, visitas_especiales_sin_pagos: 1 });
    await migracion.up(qr());
  });
  afterAll(async () => {
    await owner.end();
    await db.end();
    await e.cerrar();
  });

  it('AC-1: suspende desde H los TAGs sin pagos y la casa sin cuota con sus TAGs cubiertos; nada más (ni la manual ni la casa vacía)', async () => {
    expect(await suspendidos()).toEqual([['10000003', h], ['10000004', h], ['10000010', h], ['30000101', h], ['30000102', h], ['30000103', h], ['30000105', H_API]]);
    expect(await casasSuspendidas()).toEqual([['UNO-B-204', h]]); // UNO-C-999 no cubre ningún TAG (e)
  });

  it('AC-1, AC-8: una entrada `suspender` de autor migración por la casa y por cada TAG, con el motivo y automatica', async () => {
    const casa = await unidad('UNO-B-204');
    const filas = (await deMigracion()).map((b) => [b.entidad, b.entidad_id, b.usuario_id, b.accion, b.motivo, b.despues.automatica, b.despues.clave ?? null]);
    expect(filas.sort((a, b) => String(a[1]).localeCompare(String(b[1])))).toEqual([
      ['unidad', casa, null, 'suspender', MOTIVO, true, null],
      ['tag', tag('10000003'), null, 'suspender', MOTIVO, true, 'UNO-B-204'],
      ['tag', tag('10000004'), null, 'suspender', MOTIVO, true, 'UNO-B-204'],
      ['tag', tag('10000010'), null, 'suspender', MOTIVO, true, null],
      ['tag', await idDe('30000101'), null, 'suspender', MOTIVO, true, null],
      ['tag', await idDe('30000102'), null, 'suspender', MOTIVO, true, null],
      ['tag', await idDe('30000103'), null, 'suspender', MOTIVO, true, null],
    ].sort((a, b) => String(a[1]).localeCompare(String(b[1]))));
  });

  it('AC-9, AC-6: el conteo da 0 y la carga al panel no cambia (sin pagos ya no entraban)', async () => {
    expect(await conteo()).toMatchObject({ tags_sin_pagos: 0, casas_sin_pagos: 0, tags_de_casas_sin_pagos: 0, en_ultima_carga: 0, ya_automaticos: 6, visitas_especiales_sin_pagos: 1 });
    const carga = (await e.api('super.norte').post(`${V}/cargas/vista-previa`)).body;
    expect([carga.entran, carga.salen]).toEqual([[], []]);
  });

  it('es idempotente: otra corrida no escribe nada', async () => {
    const antes = (await deMigracion()).length;
    await migracion.up(qr());
    expect((await deMigracion()).length).toBe(antes);
    expect(await suspendidos()).toEqual([['10000003', h], ['10000004', h], ['10000010', h], ['30000101', h], ['30000102', h], ['30000103', h], ['30000105', H_API]]);
  });

  it('down (g): quita solo lo suyo; no toca la manual, lo reactivado, lo que otra persona volvió a suspender ni lo que ya tiene pagos', async () => {
    // 10000010 se reactivó después (cobrando el mes en curso: con pago y sin suspensión).
    await db.query("UPDATE tags SET pagado_hasta = '2026-12-01', suspendido_desde = NULL WHERE id = $1", [tag('10000010')]);
    // 30000101: alguien lo canceló y lo reactivó por la API, que lo volvió a suspender: su última entrada `suspender` es de una persona,
    // con el mismo motivo, el mismo periodo y sin pagos; solo el autor la distingue.
    const t101 = await idDe('30000101');
    expect((await e.api('super.norte').post(`${V}/tags/${t101}/estado`, { accion: 'cancelar', motivo: 'Prueba 027' })).status).toBe(200);
    expect((await e.api('super.norte').post(`${V}/tags/${t101}/estado`, { accion: 'reactivar', motivo: 'Prueba 027' })).status).toBe(200);
    expect((await db.query("SELECT b.usuario_id, b.motivo, b.despues->>'suspendidoDesde' AS d FROM bitacora b WHERE b.entidad = 'tag' AND b.entidad_id = $1 ORDER BY b.id DESC LIMIT 1", [t101])).rows[0])
      .toEqual({ usuario_id: e.ids.usuarios['super.norte'], motivo: MOTIVO, d: H_API });
    // 30000102: ya tiene pagos (su suspensión dejó de ser automática); su última entrada sigue siendo la de la migración.
    await db.query("UPDATE tags SET pagado_hasta = '2026-12-01' WHERE id = $1", [await idDe('30000102')]);

    await migracion.down(qr());
    expect(await suspendidos()).toEqual([['30000101', H_API], ['30000102', h], ['30000105', H_API]]);
    expect(await casasSuspendidas()).toEqual([]);
    const revertidos = (await deMigracion()).filter((b) => b.accion === 'reanudar').map((b) => b.entidad_id).sort();
    expect(revertidos).toEqual([await unidad('UNO-B-204'), tag('10000003'), tag('10000004'), await idDe('30000103')].sort());
    // La manual no recibe nada de la migración.
    expect((await db.query("SELECT count(*)::int AS n FROM bitacora WHERE entidad_id = $1 AND autor_sistema = 'migracion'", [await idDe('30000105')])).rows[0].n).toBe(0);
    // otro ciclo: vuelve a subir y suspende lo que sigue sin pagos
    await migracion.up(qr());
    expect(await suspendidos()).toEqual([['10000003', h], ['10000004', h], ['30000101', H_API], ['30000102', h], ['30000103', h], ['30000105', H_API]]);
    expect(await casasSuspendidas()).toEqual([['UNO-B-204', h]]);
    expect(await conteo()).toMatchObject({ tags_sin_pagos: 0, casas_sin_pagos: 0, en_ultima_carga: 0 });
  });
});
