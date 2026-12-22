import { Client } from 'pg';
import type { QueryRunner } from 'typeorm';
import { SuspensionSinPagos1797277900000 } from '../src/db/migraciones/1797277900000-suspension-sin-pagos';
import { RevertirSuspensionSinPagos1797278000000 } from '../src/db/migraciones/1797278000000-revertir-suspension-sin-pagos';
import { escenarioHttp } from './arnes';

/**
 * Se revierte la spec 027: migración revertir-suspension-sin-pagos. En Demo Norte, en cobro por casa, la migración de la 027 suspende la
 * casa UNO-B-204 (y sus TAGs cubiertos 10000003 y 10000004), el TAG 10000010 y 30000101 a 30000103 (sin pagos). Además se simula lo que
 * dejaba el código de la 027 (ya revertido): 30000201 suspendido al venderse sin mes y 30000202 al importarse sin fecha (entrada de una
 * persona, motivo automático y `automatica`). No se tocan: 30000105 (suspensión manual 019 aprobada por la API), 30000102 (la migración
 * lo suspendió pero ya tiene pagos), 30000104 (sin pagos, pero su última suspensión no es automática) ni la casa UNO-A-101 (suspendida a
 * mano, con cuota pagada). Corre como el dueño (`urlOwner`), como las migraciones reales.
 */
const V = '/api/v1';
const MOTIVO_AUTOMATICA = 'Suspensión automática: sin pagos registrados';
const MOTIVO = 'Se revierte la suspensión automática (sin pagos)';

describe('migración revertir-suspension-sin-pagos', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  let owner: Client;
  let h = '';
  const qr = () => ({ query: (sql: string, params?: unknown[]) => owner.query(sql, params).then((r) => r.rows) }) as unknown as QueryRunner;
  const tag = (n: string) => e.ids.tags[`norte:${n}`];
  const idDe = async (n: string): Promise<string> => (await db.query('SELECT id FROM tags WHERE privada_id = $1 AND numero = $2', [e.ids.privadas.norte, n])).rows[0].id;
  const unidad = async (clave: string): Promise<string> => (await db.query('SELECT id FROM unidades WHERE clave = $1', [clave])).rows[0].id;
  /** Lo que suspende la API (KEYLOOP_HOY = 2026-12-05). */
  const H_API = '2026-12';
  const suspendidos = async () =>
    (await db.query("SELECT numero, to_char(suspendido_desde, 'YYYY-MM') AS s FROM tags WHERE privada_id = $1 AND suspendido_desde IS NOT NULL ORDER BY numero", [e.ids.privadas.norte])).rows
      .map((f: { numero: string; s: string }) => [f.numero, f.s]);
  const casasSuspendidas = async () =>
    (await db.query("SELECT clave, to_char(suspendida_desde, 'YYYY-MM') AS s FROM unidades WHERE suspendida_desde IS NOT NULL ORDER BY clave")).rows.map((f: { clave: string; s: string }) => [f.clave, f.s]);
  const reanudaciones = async () =>
    (await db.query("SELECT entidad, entidad_id, usuario_id, autor_sistema, antes, despues FROM bitacora WHERE accion = 'reanudar' AND motivo = $1 ORDER BY id", [MOTIVO])).rows as
      { entidad: string; entidad_id: string; usuario_id: string | null; autor_sistema: string; antes: Record<string, unknown>; despues: Record<string, unknown> }[];
  /** Una entrada `suspender` como la de una persona (la API), con el motivo y la marca que se le pasen. */
  const suspenderComoApi = async (entidad: 'tag' | 'unidad', id: string, motivo: string, despues: object) => {
    await db.query(
      `INSERT INTO bitacora (empresa_id, privada_id, usuario_id, entidad, entidad_id, accion, antes, despues, motivo)
       SELECT empresa_id, id, $2, $3, $4, 'suspender', '{}'::jsonb, $5::jsonb, $6 FROM privadas WHERE id = $1`,
      [e.ids.privadas.norte, e.ids.usuarios['super.norte'], entidad, id, JSON.stringify(despues), motivo],
    );
  };
  const nuevoTag = async (numero: string, pagado: string | null, suspendido: string | null) => {
    await db.query(
      'INSERT INTO tags (empresa_id, privada_id, numero, titular_id, pagado_hasta, suspendido_desde) SELECT empresa_id, privada_id, $2, titular_id, $3::date, $4::date FROM tags WHERE id = $1',
      [tag('10000010'), numero, pagado, suspendido],
    );
    return idDe(numero);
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
    for (const n of ['30000101', '30000102', '30000103']) await nuevoTag(n, null, null);
    await nuevoTag('30000105', '2026-12-01', null);
    // La suspensión manual (019): se solicita y la aprueba otra persona.
    const solicitud = await e.api('super.norte').post(`${V}/tags/${await idDe('30000105')}/solicitar-suspension`, { motivo: 'Suspensión manual (019)' });
    expect(solicitud.status).toBe(201);
    expect((await e.api('admin.demo').post(`${V}/solicitudes/${solicitud.body.solicitudId}/aprobar`, {})).status).toBe(200);

    // Lo que hizo producción: la migración de la 027…
    await new SuspensionSinPagos1797277900000().up(qr());
    // …y después el código de la 027: venta de un plástico sin mes y una importación sin fecha (como `suspenderSinPagos`).
    await suspenderComoApi('tag', await nuevoTag('30000201', null, '2026-12-01'), MOTIVO_AUTOMATICA, { suspendidoDesde: H_API, automatica: true });
    await suspenderComoApi('tag', await nuevoTag('30000202', null, '2026-12-01'), MOTIVO_AUTOMATICA, { suspendidoDesde: H_API, automatica: true });
    // 30000102 ya pagó (su última entrada sigue siendo la automática de la migración).
    await db.query("UPDATE tags SET pagado_hasta = '2026-12-01' WHERE id = $1", [await idDe('30000102')]);
    // 30000104: sin pagos y suspendido, pero su última suspensión no es automática (discrimina el criterio de bitácora contra «P nulo»).
    await suspenderComoApi('tag', await nuevoTag('30000104', null, '2026-12-01'), 'Suspensión manual (019)', { suspendidoDesde: H_API });
    // La casa UNO-A-101 suspendida a mano (019, con cuota pagada).
    await db.query("UPDATE unidades SET suspendida_desde = '2026-12-01' WHERE clave = 'UNO-A-101'");
    await suspenderComoApi('unidad', await unidad('UNO-A-101'), 'Suspensión manual (019)', { suspendidaDesde: H_API, pagadoHasta: '2026-11' });

    expect(await suspendidos()).toEqual([
      ['10000003', h], ['10000004', h], ['10000010', h], ['30000101', h], ['30000102', h], ['30000103', h], ['30000104', H_API], ['30000105', H_API],
      ['30000201', H_API], ['30000202', H_API],
    ]);
    expect(await casasSuspendidas()).toEqual([['UNO-A-101', H_API], ['UNO-B-204', h]]);
    await new RevertirSuspensionSinPagos1797278000000().up(qr());
  });
  afterAll(async () => {
    await owner.end();
    await db.end();
    await e.cerrar();
  });

  it('levanta las automáticas (migración, venta, importación, casa y sus TAGs cubiertos) y deja la manual, la pagada y la no automática', async () => {
    expect(await suspendidos()).toEqual([['30000102', h], ['30000104', H_API], ['30000105', H_API]]);
    expect(await casasSuspendidas()).toEqual([['UNO-A-101', H_API]]);
  });

  it('deja un `reanudar` de autor migración por cada una (la casa y sus TAGs cubiertos con clave), y ninguno en lo que no tocó', async () => {
    const casa = await unidad('UNO-B-204');
    const filas = (await reanudaciones()).map((b) => [b.entidad, b.entidad_id, b.usuario_id, b.autor_sistema, b.entidad === 'tag' ? b.despues.suspendidoDesde : b.despues.suspendidaDesde, b.despues.clave ?? null]);
    const esperadas = [
      ['unidad', casa, null, 'migracion', null, null],
      ['tag', tag('10000003'), null, 'migracion', null, 'UNO-B-204'],
      ['tag', tag('10000004'), null, 'migracion', null, 'UNO-B-204'],
      ['tag', tag('10000010'), null, 'migracion', null, null],
      ['tag', await idDe('30000101'), null, 'migracion', null, null],
      ['tag', await idDe('30000103'), null, 'migracion', null, null],
      ['tag', await idDe('30000201'), null, 'migracion', null, null],
      ['tag', await idDe('30000202'), null, 'migracion', null, null],
    ];
    const orden = (a: unknown[], b: unknown[]) => String(a[1]).localeCompare(String(b[1]));
    expect(filas.sort(orden)).toEqual(esperadas.sort(orden));
    for (const id of [await idDe('30000102'), await idDe('30000104'), await idDe('30000105'), await unidad('UNO-A-101')]) {
      expect((await db.query("SELECT count(*)::int AS n FROM bitacora WHERE entidad_id = $1 AND accion = 'reanudar'", [id])).rows[0].n).toBe(0);
    }
  });

  it('restituye el RLS forzado y es idempotente', async () => {
    const forzadas = (await db.query("SELECT relname FROM pg_class WHERE relname = ANY ($1) AND relforcerowsecurity ORDER BY relname", [['bitacora', 'privadas', 'tags', 'titulares', 'unidades']])).rows;
    expect(forzadas.map((f: { relname: string }) => f.relname)).toEqual(['bitacora', 'privadas', 'tags', 'titulares', 'unidades']);
    const antes = (await reanudaciones()).length;
    await new RevertirSuspensionSinPagos1797278000000().up(qr());
    expect((await reanudaciones()).length).toBe(antes);
    expect(await suspendidos()).toEqual([['30000102', h], ['30000104', H_API], ['30000105', H_API]]);
  });
});
