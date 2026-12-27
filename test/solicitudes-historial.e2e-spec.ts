import { Client } from 'pg';
import { consultaHistorial } from '../src/modulos/solicitudes/historial';
import { crearDs, escenarioHttp, probar, conDesde } from './arnes';

/**
 * Spec 035, T-3: `GET /solicitudes/historial` (AC-15 a AC-17). Zona de Demo Norte: America/Mexico_City (UTC−6), así que 23:30 locales del
 * 2 de noviembre caen el día 3 en UTC. Las filas se siembran con el superusuario con fechas fijas; las pruebas van en orden.
 */
const V = '/api/v1';
const TZ = 'America/Mexico_City';

describe('Historial de solicitudes (spec 035, T-3)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  const usuario = (u: string) => e.ids.usuarios[u];
  const tag = (n: string) => e.ids.tags[`norte:${n}`];
  const sembradas: Record<string, string> = {};

  /** Una solicitud ya resuelta (o pendiente si `resuelve` es nulo) con `resuelta_en` en la hora local indicada. */
  const sembrar = async (clave: string, tipo: string, estado: 'aprobada' | 'rechazada' | 'pendiente', solicita: string, resuelve: string | null, local: string | null, privada = e.ids.privadas.norte) => {
    const r = await db.query(
      `INSERT INTO solicitudes (empresa_id, privada_id, tipo, estado, tag_id, motivo, solicitada_por, resuelta_por, resuelta_en, motivo_rechazo)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, CASE WHEN $9::text IS NULL THEN NULL ELSE ($9::timestamp AT TIME ZONE $10) END, CASE WHEN $4 = 'rechazada' THEN 'No procede' END) RETURNING id`,
      [e.ids.empresas.innovaccess, privada, tipo, estado, tipo === 'suspension' ? tag('10000001') : null, `motivo ${clave}`, usuario(solicita), resuelve ? usuario(resuelve) : null, local, TZ],
    );
    sembradas[clave] = r.rows[0].id;
  };
  const ids = (items: { id: string }[]) => items.map((x) => x.id);
  const claves = (items: { id: string }[]) => items.map((x) => Object.entries(sembradas).find(([, id]) => id === x.id)?.[0] ?? 'otra');
  const historial = (u: string, consulta = '') => e.api(u).get(`${V}/solicitudes/historial${consulta}`);

  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte']);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
    await db.query('UPDATE privadas SET zona_horaria = $1 WHERE id = $2', [TZ, e.ids.privadas.norte]);
    await sembrar('A', 'anulacion', 'aprobada', 'admin.demo', 'admin.demo', '2026-11-02 23:30');
    await sembrar('B', 'anulacion', 'aprobada', 'caja.norte', 'super.norte', '2026-11-03 00:10');
    await sembrar('C', 'anulacion', 'rechazada', 'caja.norte', 'super.norte', '2026-11-03 12:00');
    await sembrar('D', 'suspension', 'aprobada', 'admin.demo', 'admin.demo', '2026-11-04 10:00');
    await sembrar('E', 'suspension', 'aprobada', 'super.norte', 'admin.demo', '2026-11-05 09:00');
    await sembrar('F', 'activacion_reposicion', 'rechazada', 'caja.norte', 'super.norte', '2026-11-06 18:45');
    await sembrar('G', 'anulacion', 'pendiente', 'caja.norte', null, null); // pendiente: no es historia
    await sembrar('SUR', 'anulacion', 'aprobada', 'admin.demo', 'admin.demo', '2026-11-04 11:00', e.ids.privadas.sur); // otra privada
  });
  afterAll(async () => {
    await db.end();
    await e.cerrar();
  });

  it('AC-15: sin filtros, las resueltas de la privada por resuelta_en descendente, con el total; las pendientes y las de otra privada no salen', async () => {
    const r = await historial('admin.demo');
    expect([r.status, r.body.total, r.body.pagina, r.body.tamano]).toEqual([200, 6, 1, 50]);
    expect(claves(r.body.items)).toEqual(['F', 'E', 'D', 'C', 'B', 'A']);
    expect(r.body.items.find((x: { id: string }) => x.id === sembradas.A)).toMatchObject({ estado: 'aprobada', autoaprobada: true, autorizable: false, resueltaPor: { nombre: 'admin.demo' } });
    expect(r.body.items.find((x: { id: string }) => x.id === sembradas.B)).toMatchObject({ autoaprobada: false });
    expect(r.body.items.find((x: { id: string }) => x.id === sembradas.C)).toMatchObject({ estado: 'rechazada', motivoRechazo: 'No procede', autoaprobada: false });
    // el supervisor también lo ve
    expect(claves((await historial('super.norte')).body.items)).toEqual(['F', 'E', 'D', 'C', 'B', 'A']);
  });

  it('AC-15: cada filtro, solo y combinado, con su total', async () => {
    const q = async (consulta: string) => {
      const r = await historial('admin.demo', consulta);
      expect(r.status).toBe(200);
      return [r.body.total, claves(r.body.items)];
    };
    expect(await q('?tipo=suspension')).toEqual([2, ['E', 'D']]);
    expect(await q('?tipo=anulacion')).toEqual([3, ['C', 'B', 'A']]);
    expect(await q('?tipo=activacion_reposicion')).toEqual([1, ['F']]);
    expect(await q('?resultado=rechazada')).toEqual([2, ['F', 'C']]);
    expect(await q('?resultado=aprobada')).toEqual([4, ['E', 'D', 'B', 'A']]);
    expect(await q('?autoaprobada=true')).toEqual([2, ['D', 'A']]);
    expect(await q('?autoaprobada=false')).toEqual([4, ['F', 'E', 'C', 'B']]);
    // Un rechazo hecho por quien la pidió no es «aprobada automáticamente».
    await sembrar('R', 'anulacion', 'rechazada', 'admin.demo', 'admin.demo', '2026-11-07 08:00');
    expect(await q('?autoaprobada=true')).toEqual([2, ['D', 'A']]);
    expect(await q('?resultado=rechazada&autoaprobada=false')).toEqual([3, ['R', 'F', 'C']]);
    // combinados
    expect(await q('?tipo=anulacion&resultado=aprobada&autoaprobada=false')).toEqual([1, ['B']]);
    expect(await q('?tipo=suspension&autoaprobada=true')).toEqual([1, ['D']]);
    expect(await q('?tipo=anulacion&resultado=rechazada&desde=2026-11-03&hasta=2026-11-03')).toEqual([1, ['C']]);
    expect(await q('?tipo=cierre_ajuste')).toEqual([0, []]);
  });

  it('AC-15: las fechas son días locales de la privada: 23:30 locales del día 2 caen en el día 2 (no en el 3 de UTC)', async () => {
    const q = async (consulta: string) => {
      const r = await historial('admin.demo', consulta);
      expect(r.status).toBe(200);
      return [r.body.total, claves(r.body.items)];
    };
    expect(await q('?desde=2026-11-02&hasta=2026-11-02')).toEqual([1, ['A']]);
    expect(await q('?desde=2026-11-03&hasta=2026-11-03')).toEqual([2, ['C', 'B']]);
    expect(await q('?desde=2026-11-03&hasta=2026-11-04')).toEqual([3, ['D', 'C', 'B']]);
    expect(await q('?desde=2026-11-05')).toEqual([3, ['R', 'F', 'E']]);
    expect(await q('?hasta=2026-11-02')).toEqual([1, ['A']]);
    expect(await q('?desde=2026-12-01')).toEqual([0, []]);
    for (const mala of ['?desde=2026-02-30', '?hasta=ayer', '?tipo=otro', '?resultado=pendiente', '?autoaprobada=si', '?tamano=0', '?tamano=201', '?pagina=0']) {
      const r = await historial('admin.demo', mala);
      expect([mala, r.status, r.body.codigo]).toEqual([mala, 400, 'VALIDACION']);
    }
  });

  it('AC-15: la paginación respeta el orden y el total es el del filtro, no el de la página', async () => {
    const p1 = await historial('admin.demo', '?tamano=3&pagina=1');
    const p2 = await historial('admin.demo', '?tamano=3&pagina=2');
    const p3 = await historial('admin.demo', '?tamano=3&pagina=3');
    expect([p1.body.total, p2.body.total, p3.body.total, p1.body.tamano, p2.body.pagina]).toEqual([7, 7, 7, 3, 2]);
    expect([claves(p1.body.items), claves(p2.body.items), claves(p3.body.items)]).toEqual([['R', 'F', 'E'], ['D', 'C', 'B'], ['A']]);
    expect(new Set([...ids(p1.body.items), ...ids(p2.body.items), ...ids(p3.body.items)]).size).toBe(7);
    // empate de `resuelta_en`: el desempate es el id descendente, estable entre páginas
    await db.query('UPDATE solicitudes SET resuelta_en = (SELECT resuelta_en FROM solicitudes WHERE id = $1) WHERE id = $2', [sembradas.B, sembradas.C]);
    const orden = ids((await historial('admin.demo', '?tamano=200')).body.items);
    const empatadas = [sembradas.B, sembradas.C].sort().reverse();
    expect(orden.filter((x) => empatadas.includes(x))).toEqual(empatadas);
  });

  it('AC-15: la anulación trae el monto de su ticket; lo que el administrador anuló sale marcado y primero', async () => {
    const cobro = await e.api('caja.norte').post(`${V}/tickets`, await conDesde(e.api('caja.norte'), { metodo: 'efectivo', totalEsperadoCentavos: 9_000, titularId: e.ids.titulares.jose, renglones: [{ tagId: tag('10000004'), esquema: 'mensual', meses: 1 }] })).set('Idempotency-Key', 'hi-1');
    expect(cobro.status).toBe(201);
    const anulada = await e.api('admin.demo').post(`${V}/tickets/${cobro.body.id}/solicitar-anulacion`, { motivo: 'Cobro duplicado', devolucion: { montoCentavos: 0 } });
    expect([anulada.status, anulada.body.estado]).toEqual([201, 'aprobada']);
    const r = await historial('admin.demo', '?tamano=1');
    expect(r.body.total).toBe(8);
    expect(r.body.items[0]).toMatchObject({ id: anulada.body.solicitudId, tipo: 'anulacion', autoaprobada: true, ticketFolio: cobro.body.folio, ticketTotalCentavos: 9_000, motivo: 'Cobro duplicado' });
    expect((await historial('admin.demo', '?autoaprobada=true&tipo=anulacion')).body.total).toBe(2);
  });

  it('AC-16: el cajero recibe 403 (y conserva «Mis solicitudes»); nada de otra privada', async () => {
    const r = await historial('caja.norte');
    expect([r.status, r.body.codigo]).toEqual([403, 'SIN_PERMISO']);
    expect((await e.api('caja.norte').get(`${V}/solicitudes`)).status).toBe(200);
    const todas = (await historial('admin.demo', '?tamano=200')).body.items as { id: string }[];
    expect(ids(todas)).not.toContain(sembradas.SUR);
    expect(ids(todas)).not.toContain(sembradas.G);
    // la privada activa manda: con Demo Sur activa, solo ve la suya
    await e.api('admin.demo').put(`${V}/sesion/privada`, { privadaId: e.ids.privadas.sur });
    const sur = await historial('admin.demo');
    expect([sur.body.total, claves(sur.body.items)]).toEqual([1, ['SUR']]);
    await e.api('admin.demo').put(`${V}/sesion/privada`, { privadaId: e.ids.privadas.norte });
  });

  it('AC-17: con volumen sembrado, EXPLAIN de la consulta usa solicitudes_historial_idx (y sin ordenar) para el listado y los filtros por fecha, tipo y resultado', async () => {
    const { empresas, privadas } = e.ids;
    // 40 mil resueltas y 2 mil pendientes por privada, repartidas en dos años, más otra privada del mismo tamaño que el índice debe saltarse.
    for (const privada of [privadas.norte, privadas.sur]) {
      await db.query(
        `INSERT INTO solicitudes (empresa_id, privada_id, tipo, estado, motivo, solicitada_por, resuelta_por, resuelta_en, motivo_rechazo)
         SELECT $1, $2, CASE WHEN n % 3 = 0 THEN 'activacion_reposicion' ELSE 'anulacion' END,
                CASE WHEN n % 21 = 0 THEN 'pendiente' WHEN n % 5 = 0 THEN 'rechazada' ELSE 'aprobada' END, 'volumen', $3,
                CASE WHEN n % 21 = 0 THEN NULL WHEN n % 7 = 0 THEN $3::uuid ELSE $4::uuid END,
                CASE WHEN n % 21 = 0 THEN NULL ELSE '2025-01-01'::timestamptz + (n * interval '23 minutes') END,
                CASE WHEN n % 21 <> 0 AND n % 5 = 0 THEN 'No procede' END
         FROM generate_series(1, 42000) n`,
        [empresas.innovaccess, privada, usuario('caja.norte'), usuario('super.norte')],
      );
    }
    await db.query('ANALYZE solicitudes');
    const ds = crearDs(e.base.urlApp);
    await ds.initialize();
    try {
      const ctx = { empresaId: empresas.innovaccess, privadas: [privadas.norte], privadaId: privadas.norte, rol: 'administrador' as const };
      const plan = async (q: object, pagina = 1) =>
        probar(ds, ctx, async (m) => {
          const [sql, params] = consultaHistorial(m, privadas.norte, TZ, q).skip((pagina - 1) * 50).take(50).getQueryAndParameters();
          const filas: { 'QUERY PLAN': object }[] = await m.query(`EXPLAIN (FORMAT JSON) ${sql}`, params);
          return JSON.stringify(filas[0]['QUERY PLAN']);
        });
      const sinFiltros = await plan({});
      expect(sinFiltros).toContain('solicitudes_historial_idx');
      expect(sinFiltros).not.toContain('"Node Type":"Sort"'); // el índice ya trae el orden
      expect(sinFiltros).not.toContain('Seq Scan');
      expect(await plan({}, 5)).toContain('solicitudes_historial_idx');
      expect(await plan({ desde: '2026-03-01', hasta: '2026-03-31' })).toContain('solicitudes_historial_idx');
      expect(await plan({ tipo: 'anulacion', resultado: 'aprobada' })).toContain('solicitudes_historial_idx');
      // `autoaprobada` compara dos columnas: el planificador no tiene estadística para ello y puede preferir otro plan; no se afirma.
    } finally {
      await ds.destroy();
    }
    // y el API lo responde con el volumen: la primera página y el total
    const r = await historial('admin.demo', '?tamano=50');
    expect([r.status, r.body.items.length]).toEqual([200, 50]);
    expect(r.body.total).toBeGreaterThan(40_000);
  });
});
