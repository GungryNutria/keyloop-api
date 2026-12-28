import { Client } from 'pg';
import { escenarioHttp } from './arnes';

/**
 * Spec 017, S-4 (T-0 D-9; decisión del Chief del 2026-12-17, P3 y P5): `accion: 'reactivar'` en POST /tags/{id}/estado.
 * F1 al 2026-12-05: María 10000001 pagado hasta 2026-11 y 10000002 hasta 2026-09; Ana 10000003 hasta 2026-12; José 10000004
 * hasta 2026-07.
 */
const V = '/api/v1';
type Escenario = Awaited<ReturnType<typeof escenarioHttp>>;
type Vista = Record<string, unknown>;

const helpers = (e: () => Escenario) => {
  let llave = 0;
  const tag = (n: string) => e().ids.tags[`norte:${n}`];
  const estado = (u: string, id: string, accion: string, motivo?: string) => e().api(u).post(`${V}/tags/${id}/estado`, { accion, motivo });
  const ficha = async (titular: string) => (await e().api('super.norte').get(`${V}/titulares/${titular}`)).body;
  const por = (f: { tags: { numero: string }[] }, numero: string) => f.tags.find((t) => t.numero === numero) as Vista;
  const cobrar = async (borrador: object) => {
    const previa = await e().api('caja.norte').post(`${V}/cobro/vista-previa`, { metodo: 'efectivo', ...borrador });
    expect([previa.status, previa.body.codigo]).toEqual([200, undefined]);
    const r = await e().api('caja.norte').post(`${V}/tickets`, { metodo: 'efectivo', ...borrador, totalEsperadoCentavos: previa.body.totalCentavos }).set('Idempotency-Key', `react-${++llave}`);
    expect([r.status, r.body.codigo]).toEqual([201, undefined]);
    return r.body as { id: string; tagsCreados: { tagId: string; numero: string }[] };
  };
  return { tag, estado, ficha, por, cobrar };
};

describe('reactivar un TAG cancelado (spec 017, S-4, AC-5)', () => {
  let e: Escenario;
  const { tag, estado, ficha, por, cobrar } = helpers(() => e);
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte']);
  });
  afterAll(() => e.cerrar());

  it('AC-5: vuelve a activo con su pagado hasta (debe los meses que estuvo cancelado), sin fecha de baja y con su entrada tag/reactivar', async () => {
    const id = tag('10000002');
    const cancelado = await estado('super.norte', id, 'cancelar', 'Ya no paga');
    expect(cancelado.body).toMatchObject({ estadoAdmin: 'cancelado', bajaEn: expect.any(String), noReactivable: null });
    expect((await estado('caja.norte', id, 'reactivar', 'x')).status).toBe(403);
    const sinMotivo = await estado('super.norte', id, 'reactivar', '  ');
    expect([sinMotivo.status, sinMotivo.body.codigo]).toEqual([422, 'MOTIVO_REQUERIDO']);
    expect((await estado('super.norte', id, 'sacar', 'x')).status).toBe(400); // AC-4

    const r = await estado('super.norte', id, 'reactivar', 'Volvió a pagar');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ estadoAdmin: 'activo', pagadoHasta: '2026-09', bajaEn: null, noReactivable: null, motivoEstado: 'Volvió a pagar' });
    expect(['MOROSO', 'SUSPENDER']).toContain(r.body.estadoCobranza); // con su adeudo
    const otra = await estado('super.norte', id, 'reactivar', 'otra vez');
    expect([otra.status, otra.body.codigo]).toEqual([422, 'TRANSICION_INVALIDA']);

    const h = (await e.api('super.norte').get(`${V}/tags/${id}/historial`)).body;
    expect(h[0]).toMatchObject({
      accion: 'reactivar', autor: 'usuario', usuarioId: e.ids.usuarios['super.norte'], motivo: 'Volvió a pagar',
      antes: { estadoAdmin: 'cancelado', motivoEstado: 'Ya no paga', pagadoHasta: '2026-09' }, despues: { estadoAdmin: 'activo' },
    });
    expect(por(await ficha(e.ids.titulares.maria), '10000002')).toMatchObject({ estadoAdmin: 'activo', pagadoHasta: '2026-09' });
  });

  it('AC-5: uno repuesto → 422 TAG_REPUESTO_NO_REACTIVABLE y la ficha lo marca REPUESTO', async () => {
    await cobrar({ titularId: e.ids.titulares.ana, renglones: [], extras: { reposicion: [{ tagAnteriorId: tag('10000003'), numeroNuevo: '10000731' }] } });
    expect(por(await ficha(e.ids.titulares.ana), '10000003')).toMatchObject({ estadoAdmin: 'cancelado', motivoEstado: 'reposición', noReactivable: 'REPUESTO' });
    const r = await estado('super.norte', tag('10000003'), 'reactivar', 'Lo encontró');
    expect([r.status, r.body.codigo]).toEqual([422, 'TAG_REPUESTO_NO_REACTIVABLE']);
    expect(por(await ficha(e.ids.titulares.ana), '10000003')).toMatchObject({ estadoAdmin: 'cancelado' }); // no cambió nada
  });

  it('AC-5: uno cuyo ticket de alta se anuló → 422 TAG_ANULADO_NO_REACTIVABLE y la ficha lo marca ANULADO', async () => {
    const t = await cobrar({ titularId: e.ids.titulares.ana, alta: { tags: [{ numero: '10000732' }] }, renglones: [{ tagIndiceAlta: 0, esquema: 'mensual', meses: 1 }], extras: { nuevoTag: 1 } });
    const s = await e.api('caja.norte').post(`${V}/tickets/${t.id}/solicitar-anulacion`, { motivo: 'cobro por error', devolucion: { montoCentavos: 0 } });
    expect(s.status).toBe(201);
    expect((await e.api('super.norte').post(`${V}/solicitudes/${s.body.solicitudId}/aprobar`, {})).status).toBe(200);
    expect(por(await ficha(e.ids.titulares.ana), '10000732')).toMatchObject({ estadoAdmin: 'cancelado', motivoEstado: 'anulación', noReactivable: 'ANULADO' });
    const r = await estado('super.norte', t.tagsCreados[0].tagId, 'reactivar', 'Sí lo pagó');
    expect([r.status, r.body.codigo]).toEqual([422, 'TAG_ANULADO_NO_REACTIVABLE']);
  });

  it('409 TITULAR_EN_BAJA: no se reactiva el TAG de un titular dado de baja', async () => {
    expect((await e.api('super.norte').post(`${V}/titulares/${e.ids.titulares.jose}/baja`, { motivo: 'Se mudó' })).status).toBe(200);
    expect(por(await ficha(e.ids.titulares.jose), '10000004')).toMatchObject({ estadoAdmin: 'cancelado', noReactivable: null });
    const r = await estado('super.norte', tag('10000004'), 'reactivar', 'Regresó');
    expect([r.status, r.body.codigo]).toEqual([409, 'TITULAR_EN_BAJA']);
  });

  it('un TAG que no está cancelado no se reactiva (422 TRANSICION_INVALIDA) y uno de otra privada no existe (404)', async () => {
    const r = await estado('super.norte', tag('10000001'), 'reactivar', 'x');
    expect([r.status, r.body.codigo]).toEqual([422, 'TRANSICION_INVALIDA']);
    expect((await estado('super.norte', e.ids.tags['sur:10000001'], 'reactivar', 'x')).status).toBe(404);
  });
});

describe('reactivar en una privada por casa (spec 017, D-9)', () => {
  let e: Escenario;
  let db: Client;
  const { tag, estado, ficha } = helpers(() => e);
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte']);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
    const tarifa = await e.api('admin.demo').post(`${V}/tarifas`, {
      mensualResidente: 9000, mensualProveedor: 11500, mensualPersonalEspecial: 0, cicloEscolar: 20000, nuevoTag: 20000, reposicion: 15000, portaTag: 3000,
      ivaBp: 1600, mensualUnidad: 25000,
    });
    expect(tarifa.status).toBe(201);
    expect((await e.api('admin.demo').patch(`${V}/configuracion`, { modalidadCobro: 'por_unidad' })).status).toBe(200);
  });
  afterAll(async () => {
    await db.end();
    await e.cerrar();
  });

  it('al reactivar toma el pagado hasta de su casa (espejarCasa) y lo deja en la bitácora', async () => {
    const casa = (await ficha(e.ids.titulares.maria)).casa.pagadoHasta as string;
    expect(casa).toEqual(expect.any(String));
    const id = tag('10000001');
    expect((await estado('super.norte', id, 'cancelar', 'Prueba casa')).status).toBe(200);
    // Cancelado, la casa ya no lo espeja: su pagado hasta puede quedar atrás de la casa.
    await db.query("UPDATE tags SET pagado_hasta = '2026-05-01' WHERE id = $1", [id]);
    const r = await estado('super.norte', id, 'reactivar', 'Regresa');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ estadoAdmin: 'activo', pagadoHasta: casa });
    const h = (await e.api('super.norte').get(`${V}/tags/${id}/historial`)).body;
    expect(h.slice(0, 2).map((x: { accion: string }) => x.accion)).toEqual(['espejar_casa', 'reactivar']);
    expect(h[0]).toMatchObject({ antes: { pagadoHasta: '2026-05' }, despues: expect.objectContaining({ pagadoHasta: casa }) });
  });
});
