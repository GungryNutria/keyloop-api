import { Client } from 'pg';
import { escenarioHttp } from './arnes';

/**
 * Reanudar al cobrar, casa (spec 036, T2). Hoy 2026-12-05 (H = 2026-12), cuota por casa $250.00. Casa UNO-B-204: Ana (10000003) y José (10000004).
 * La casa suspendida desde oct con pagado hasta ago recalcula a oct: el ticket cobra nov y dic (2 cuotas) y reactiva la casa y sus TAGs cubiertos.
 */
const V = '/api/v1';
const CUOTA = 25000;
const CLAVE = 'UNO-B-204';

describe('reanudar al cobrar: casa (spec 036 T2)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  let n = 0;
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte', 'caja2.norte']);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
    const t = await e.api('admin.demo').post(`${V}/tarifas`, {
      mensualResidente: 9000, mensualProveedor: 11500, mensualPersonalEspecial: 0, cicloEscolar: 20000, nuevoTag: 20000, reposicion: 15000, portaTag: 3000, ivaBp: 1600, mensualUnidad: CUOTA,
    });
    expect(t.status).toBe(201);
    expect((await e.api('admin.demo').patch(`${V}/configuracion`, { modalidadCobro: 'por_unidad' })).status).toBe(200);
  });
  afterAll(async () => {
    await db.end();
    await e.cerrar();
  });

  const unidad = async (): Promise<string> => (await db.query('SELECT id FROM unidades WHERE clave = $1', [CLAVE])).rows[0].id;
  const motivo = 'Regresó la familia';
  const reanudar = { motivo };
  /** Deja la casa y sus TAGs cubiertos como `espejarCasa` los dejaría. */
  const suspender = async (pagado: string | null, s0: string | null) => {
    await db.query('UPDATE unidades SET pagado_hasta = $1, suspendida_desde = $2, reanudada_periodo = NULL WHERE clave = $3', [pagado, s0, CLAVE]);
    await db.query('UPDATE tags SET pagado_hasta = $1, suspendido_desde = $2, reanudado_periodo = NULL WHERE id = ANY ($3)', [pagado, s0, [e.ids.tags['norte:10000003'], e.ids.tags['norte:10000004']]]);
  };
  const casa = async () => (await db.query("SELECT to_char(pagado_hasta, 'YYYY-MM') AS p, to_char(suspendida_desde, 'YYYY-MM') AS s FROM unidades WHERE clave = $1", [CLAVE])).rows[0] as { p: string | null; s: string | null };
  const tags = async () => (await db.query("SELECT numero, to_char(pagado_hasta, 'YYYY-MM') AS p, to_char(suspendido_desde, 'YYYY-MM') AS s FROM tags WHERE id = ANY ($1) ORDER BY numero", [[e.ids.tags['norte:10000003'], e.ids.tags['norte:10000004']]])).rows;
  const tickets = async (): Promise<number> => (await db.query('SELECT count(*)::int AS n FROM tickets WHERE titular_id = ANY ($1)', [[e.ids.titulares.ana, e.ids.titulares.jose]])).rows[0].n;
  const borrador = (titularId: string, extra: object = {}) => ({ titularId, renglones: [], cuotaCasa: { desde: '2026-11', meses: 2, reanudar }, ...extra });
  const cobrar = (u: string, b: object, total: number, llave = `rcasa-${++n}`) => e.api(u).post(`${V}/tickets`, { metodo: 'efectivo', totalEsperadoCentavos: total, ...b }).set('Idempotency-Key', llave);
  const previa = (b: object) => e.api('caja.norte').post(`${V}/cobro/vista-previa`, { metodo: 'efectivo', ...b });
  const resumen = (r: { status: number; body: { codigo?: string } }) => [r.status, r.body.codigo];
  const intacto = async (antes: number) => {
    expect(await casa()).toEqual({ p: '2026-08', s: '2026-10' });
    expect(await tags()).toEqual([{ numero: '10000003', p: '2026-08', s: '2026-10' }, { numero: '10000004', p: '2026-08', s: '2026-10' }]);
    expect(await tickets()).toBe(antes);
  };

  it('la propuesta con reanudarCasa trae la cuota recalculada con su `reanuda`; sin el parámetro, la casa suspendida no se propone; no escribe', async () => {
    await suspender('2026-08-01', '2026-10-01');
    const sin = (await e.api('caja.norte').get(`${V}/cobro/propuesta?titularId=${e.ids.titulares.ana}`)).body;
    expect(sin.cuotaCasa).toBeUndefined();
    const con = (await e.api('caja.norte').get(`${V}/cobro/propuesta?titularId=${e.ids.titulares.ana}&reanudarCasa=true`)).body;
    expect([con.cuotaCasa.desdeMes, con.cuotaCasa.meses, con.cuotaCasa.reanuda]).toEqual(['2026-11', 2, { desde: '2026-10', pagadoHasta: '2026-08', adeudoPrevio: { desde: '2026-09', hasta: '2026-09', meses: 1 } }]);
    await intacto(0);
  });

  it('la vista previa y el ticket con reanudar: reactiva la casa y sus TAGs cubiertos en el mismo ticket, con bitácora de la casa y de cada TAG', async () => {
    await suspender('2026-08-01', '2026-10-01');
    const ana = e.ids.titulares.ana;
    const p = await previa(borrador(ana));
    expect([p.status, p.body.totalCentavos, p.body.casa.reanuda]).toEqual([200, 2 * CUOTA, { desde: '2026-10', pagadoHasta: '2026-08', adeudoPrevio: { desde: '2026-09', hasta: '2026-09', meses: 1 } }]);
    await intacto(0);
    const r = await cobrar('caja.norte', borrador(ana), 2 * CUOTA);
    expect(r.status).toBe(201);
    expect(r.body.casa.reanuda.desde).toBe('2026-10');
    expect(await casa()).toEqual({ p: '2026-12', s: null });
    expect(await tags()).toEqual([{ numero: '10000003', p: '2026-12', s: null }, { numero: '10000004', p: '2026-12', s: null }]);
    const col = (await db.query("SELECT tipo, to_char(suspendido_desde_anterior, 'YYYY-MM') AS s, to_char(pagado_hasta_suspendido, 'YYYY-MM') AS p FROM ticket_renglones WHERE ticket_id = $1", [r.body.id])).rows;
    expect(col).toEqual([{ tipo: 'cuota_unidad', s: '2026-10', p: '2026-08' }]);
    const log = (await db.query("SELECT entidad, motivo FROM bitacora WHERE accion = 'reanudar' AND (entidad_id = $1 OR entidad_id = ANY ($2)) ORDER BY entidad", [await unidad(), [e.ids.tags['norte:10000003'], e.ids.tags['norte:10000004']]])).rows;
    expect(log).toEqual([{ entidad: 'tag', motivo }, { entidad: 'tag', motivo }, { entidad: 'unidad', motivo }]);
    expect((await e.api('caja.norte').get(`${V}/tickets/${r.body.id}`)).body.casa.reanuda).toEqual(r.body.casa.reanuda);
  });

  it('errores: pago parcial (REANUDAR_SIN_MES), descuento del total (REANUDAR_EN_CERO), pago en línea y sin motivo; ningún ticket', async () => {
    await suspender('2026-08-01', '2026-10-01');
    const ana = e.ids.titulares.ana;
    const parcial = { titularId: ana, renglones: [], cuotaCasa: { desde: '2026-11', meses: 1, reanudar } };
    for (const r of [await previa(parcial), await cobrar('caja.norte', parcial, CUOTA)]) {
      expect([r.status, r.body.codigo, r.body.detalles, r.body.mensaje]).toEqual([422, 'REANUDAR_SIN_MES', { unidadId: await unidad(), periodo: '2026-12' }, `Para reactivar la casa ${CLAVE}, el ticket tiene que pagar hasta dic 2026.`]);
    }
    const descuento = { alcance: 'total', montoCentavos: 2 * CUOTA, motivo: 'Cortesía' };
    for (const r of [await previa(borrador(ana, { descuento })), await cobrar('caja.norte', borrador(ana, { descuento }), 1)]) {
      expect([r.status, r.body.codigo, r.body.detalles, r.body.mensaje]).toEqual([
        422, 'REANUDAR_EN_CERO', { unidadId: await unidad(), maximoCentavos: 2 * CUOTA - 1 }, `El descuento deja en $0.00 la cuota de la casa ${CLAVE} y así no se puede reactivar. Baja el descuento.`,
      ]);
    }
    const sinMotivo = await cobrar('caja.norte', { titularId: ana, renglones: [], cuotaCasa: { desde: '2026-11', meses: 2, reanudar: { motivo: ' ' } } }, 2 * CUOTA);
    expect(resumen(sinMotivo)).toEqual([422, 'MOTIVO_REQUERIDO']);
    const sin = await cobrar('caja.norte', { titularId: ana, renglones: [], cuotaCasa: { desde: '2026-11', meses: 2 } }, 2 * CUOTA);
    expect(resumen(sin)).toEqual([422, 'CASA_SUSPENDIDA']);
    await intacto(await tickets());
  });

  it('dos cajas (Ana y José, misma casa) a la vez: un ticket y un 409 YA_REANUDADO; en secuencia, lo mismo', async () => {
    await suspender('2026-08-01', '2026-10-01');
    const antes = await tickets();
    const [a, b] = await Promise.all([
      cobrar('caja.norte', borrador(e.ids.titulares.ana), 2 * CUOTA, 'rcasa-A'),
      cobrar('caja2.norte', borrador(e.ids.titulares.jose), 2 * CUOTA, 'rcasa-B'),
    ]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    const perdedora = a.status === 409 ? a : b;
    expect([perdedora.body.codigo, perdedora.body.detalles]).toEqual(['YA_REANUDADO', { unidadId: await unidad(), clave: CLAVE }]);
    expect(perdedora.body.mensaje).toBe(`La casa ${CLAVE} ya se había reactivado. Este cobro no se hizo.`);
    expect(await tickets()).toBe(antes + 1);
    expect(await casa()).toEqual({ p: '2026-12', s: null });
    const tercera = await cobrar('caja2.norte', borrador(e.ids.titulares.jose), 2 * CUOTA);
    expect(resumen(tercera)).toEqual([409, 'YA_REANUDADO']);
    expect(await tickets()).toBe(antes + 1);
  });

  it('la misma llave devuelve el mismo ticket al reintentar, y el camino directo de una casa que se cobra da 422 REANUDAR_AL_COBRAR (cajero, 403)', async () => {
    await suspender('2026-08-01', '2026-10-01');
    const id = await unidad();
    const caja = await e.api('caja.norte').post(`${V}/unidades/${id}/estado`, { accion: 'reanudar', motivo });
    expect(resumen(caja)).toEqual([403, 'SIN_PERMISO']);
    const directo = await e.api('super.norte').post(`${V}/unidades/${id}/estado`, { accion: 'reanudar', motivo });
    expect([directo.status, directo.body.codigo]).toEqual([422, 'REANUDAR_AL_COBRAR']);
    const antes = await tickets();
    const a = await cobrar('caja.norte', borrador(e.ids.titulares.ana), 2 * CUOTA, 'rcasa-llave');
    const b = await cobrar('caja.norte', borrador(e.ids.titulares.ana), 2 * CUOTA, 'rcasa-llave');
    expect([a.status, b.status, b.body.id]).toEqual([201, 201, a.body.id]);
    expect(await tickets()).toBe(antes + 1);
  });
});
