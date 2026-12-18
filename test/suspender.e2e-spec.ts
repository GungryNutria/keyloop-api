import { Client } from 'pg';
import { escenarioHttp } from './arnes';

/**
 * Spec 019 (PR-1): suspender y reanudar un TAG (POST /tags/{id}/estado) y una casa (POST /unidades/{id}/estado). Decisiones del
 * Chief del 2026-12-18: se suspende en el momento (desde = periodo en curso H), el prepago no se recorre y cancelar un suspendido
 * no cobra los meses suspendidos. F1 al 2026-12-05 (D = 1, gracia 1, H = 2026-12): María 10000001 pagado hasta 2026-11 y 10000002
 * hasta 2026-09 (casa UNO-A-101); Ana 10000003 hasta 2026-12 y José 10000004 hasta 2026-07 (casa UNO-B-204).
 */
const V = '/api/v1';
type Vista = Record<string, unknown>;

async function preparar() {
  const e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte']);
  const db = new Client({ connectionString: e.base.urlAdmin });
  await db.connect();
  const tag = (n: string) => e.ids.tags[`norte:${n}`];
  const estado = (u: string, id: string, cuerpo: object) => e.api(u).post(`${V}/tags/${id}/estado`, cuerpo);
  const estadoCasa = (u: string, id: string, cuerpo: object) => e.api(u).post(`${V}/unidades/${id}/estado`, cuerpo);
  const ficha = async (titular: string) => (await e.api('super.norte').get(`${V}/titulares/${titular}`)).body;
  const por = (f: { tags: { numero: string }[] }, numero: string) => f.tags.find((t) => t.numero === numero) as Vista;
  const fila = async (numero: string) =>
    (await db.query("SELECT to_char(pagado_hasta, 'YYYY-MM') AS p, to_char(suspendido_desde, 'YYYY-MM') AS s, estado_admin FROM tags WHERE privada_id = $1 AND numero = $2", [e.ids.privadas.norte, numero])).rows[0] as
      { p: string | null; s: string | null; estado_admin: string };
  const unidad = async (clave: string): Promise<string> => (await db.query('SELECT id FROM unidades WHERE clave = $1', [clave])).rows[0].id;
  const bitacora = async (id: string) =>
    (await db.query("SELECT accion, antes, despues, motivo FROM bitacora WHERE entidad_id = $1 AND accion IN ('suspender', 'reanudar', 'cancelar') ORDER BY id", [id])).rows as
      { accion: string; antes: Vista; despues: Vista; motivo: string }[];
  const buscar = async (consulta: string) => (await e.api('caja.norte').get(`${V}/busqueda?${consulta}`)).body.resultados as Vista[];
  const vistaPrevia = (borrador: object) => e.api('caja.norte').post(`${V}/cobro/vista-previa`, { metodo: 'efectivo', ...borrador });
  return { e, db, tag, estado, estadoCasa, ficha, por, fila, unidad, bitacora, buscar, vistaPrevia };
}

describe('suspender y reanudar un TAG (spec 019, privada por TAG)', () => {
  let x: Awaited<ReturnType<typeof preparar>>;
  beforeAll(async () => {
    x = await preparar();
  });
  afterAll(async () => {
    await x.db.end();
    await x.e.cerrar();
  });

  it('permiso, motivo y desde: el cajero no puede (403), sin motivo 422, desde distinto de H 400; no toca nada', async () => {
    const id = x.tag('10000002');
    expect((await x.estado('caja.norte', id, { accion: 'suspender', motivo: 'x' })).status).toBe(403);
    const sinMotivo = await x.estado('super.norte', id, { accion: 'suspender', motivo: '  ' });
    expect([sinMotivo.status, sinMotivo.body.codigo]).toEqual([422, 'MOTIVO_REQUERIDO']);
    for (const desde of ['2027-01', '2026-11']) {
      const r = await x.estado('super.norte', id, { accion: 'suspender', motivo: 'x', desde });
      expect([r.status, r.body.codigo, r.body.campos?.[0]?.campo]).toEqual([400, 'VALIDACION', 'desde']);
    }
    expect((await x.estado('super.norte', id, { accion: 'suspender', motivo: 'x', desde: '2026-12-01' })).status).toBe(400);
    const sinSuspender = await x.estado('super.norte', id, { accion: 'reanudar', motivo: 'x' });
    expect([sinSuspender.status, sinSuspender.body.codigo]).toEqual([422, 'TRANSICION_INVALIDA']);
    expect(await x.fila('10000002')).toEqual({ p: '2026-09', s: null, estado_admin: 'activo' });
  });

  it('suspender: desde = H, pagado hasta intacto, adeudo previo visible, bitácora y frase; dos veces 422', async () => {
    const id = x.tag('10000002');
    const r = await x.estado('super.norte', id, { accion: 'suspender', motivo: 'Lo pidió el residente', desde: '2026-12' });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ pagadoHasta: '2026-09', estadoAdmin: 'activo', suspendido: { desde: '2026-12', vigente: true, adeudoPrevio: { desde: '2026-10', hasta: '2026-11', meses: 2 } } });
    expect(await x.fila('10000002')).toEqual({ p: '2026-09', s: '2026-12', estado_admin: 'activo' });
    expect(await x.bitacora(id)).toEqual([{ accion: 'suspender', antes: { suspendidoDesde: null, pagadoHasta: '2026-09' }, despues: { suspendidoDesde: '2026-12' }, motivo: 'Lo pidió el residente' }]);
    const otra = await x.estado('super.norte', id, { accion: 'suspender', motivo: 'otra vez' });
    expect([otra.status, otra.body.codigo]).toEqual([422, 'TRANSICION_INVALIDA']);
    const historial = (await x.e.api('super.norte').get(`${V}/titulares/${x.e.ids.titulares.maria}/historial`)).body.items as { frase: string }[];
    expect(historial.map((h) => h.frase)).toContain('TAG 10000002: suspendido');
    // Los demás TAGs del titular no cambian.
    expect(x.por(await x.ficha(x.e.ids.titulares.maria), '10000001')).toMatchObject({ suspendido: null });
  });

  it('búsqueda: ?estado=suspendido lo lista, ?estado=moroso ya no (su otro TAG no está en SUSPENDER) y tagsSuspendidos lo cuenta aparte', async () => {
    const nombres = (r: Vista[]) => r.map((y) => y.titularNombre);
    expect(nombres(await x.buscar('estado=suspendido'))).toContain('María Ejemplo');
    expect(nombres(await x.buscar('estado=moroso'))).not.toContain('María Ejemplo');
    expect((await x.buscar('q=ejemplo'))[0]).toMatchObject({ titularNombre: 'María Ejemplo', tagsEnSuspender: 0, tagsMorosos: 0, tagsSuspendidos: 1 });
  });

  it('cobro: la propuesta lo avisa como SUSPENDIDO y no lo propone; cobrarlo o reponerlo es 422 TAG_SUSPENDIDO', async () => {
    const id = x.tag('10000002');
    const prop = (await x.e.api('caja.norte').get(`${V}/cobro/propuesta?titularId=${x.e.ids.titulares.maria}`)).body;
    expect(prop.avisos).toContainEqual({ tagId: id, numero: '10000002', motivo: 'SUSPENDIDO' });
    expect(prop.renglones.map((y: { numero: string }) => y.numero)).toEqual(['10000001']);
    const cobro = await x.vistaPrevia({ titularId: x.e.ids.titulares.maria, renglones: [{ tagId: id, esquema: 'mensual', meses: 1 }] });
    expect([cobro.status, cobro.body.codigo, cobro.body.detalles]).toEqual([422, 'TAG_SUSPENDIDO', { tagId: id }]);
    const repo = await x.vistaPrevia({ titularId: x.e.ids.titulares.maria, renglones: [], extras: { reposicion: [{ tagAnteriorId: id, numeroNuevo: '10000901' }] } });
    expect([repo.status, repo.body.codigo]).toEqual([422, 'TAG_SUSPENDIDO']);
    // discriminante: el otro TAG del titular sí se cobra
    expect((await x.vistaPrevia({ titularId: x.e.ids.titulares.maria, renglones: [{ tagId: x.tag('10000001'), esquema: 'mensual', meses: 1 }] })).status).toBe(200);
  });

  it('carga: un TAG que estaba en la carga sale con motivo SUSPENDIDO', async () => {
    const id = x.tag('10000003');
    expect((await x.e.api('super.norte').post(`${V}/cargas`)).status).toBe(201);
    expect((await x.estado('super.norte', id, { accion: 'suspender', motivo: 'Viaje largo' })).status).toBe(200);
    const vista = (await x.e.api('super.norte').post(`${V}/cargas/vista-previa`)).body as { entran: { numero: string }[]; salen: { numero: string; motivo: string; suspension: string | null }[] };
    expect(vista.salen.find((y) => y.numero === '10000003')).toMatchObject({ motivo: 'SUSPENDIDO', suspension: null });
    expect(vista.entran.map((y) => y.numero)).not.toContain('10000003');
  });

  it('proyección: el suspendido sale de la cohorte como excluidos.suspendido', async () => {
    const r = await x.e.api('super.norte').post(`${V}/proyecciones`, {});
    expect(r.status).toBe(201);
    expect(r.body.privadas[0].conteos.excluidos.suspendido).toBeGreaterThanOrEqual(1);
  });

  it('reanudar con adeudo previo (P < S0): P\' = P + (H − S0); los meses suspendidos no se deben', async () => {
    const id = x.tag('10000002');
    // Como si se hubiera suspendido en 2026-10: P = 2026-09 < S0, sin adeudo previo; P' = 2026-09 + (12 − 10) = 2026-11 (debe solo H).
    await x.db.query("UPDATE tags SET suspendido_desde = '2026-10-01' WHERE id = $1", [id]);
    const r = await x.estado('super.norte', id, { accion: 'reanudar', motivo: 'Regresó' });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ pagadoHasta: '2026-11', suspendido: null });
    expect((await x.bitacora(id)).at(-1)).toEqual({ accion: 'reanudar', antes: { suspendidoDesde: '2026-10', pagadoHasta: '2026-09' }, despues: { suspendidoDesde: null, pagadoHasta: '2026-11' }, motivo: 'Regresó' });
    const historial = (await x.e.api('super.norte').get(`${V}/titulares/${x.e.ids.titulares.maria}/historial`)).body.items as { frase: string }[];
    expect(historial.map((h) => h.frase)).toContain('TAG 10000002: reanudado, pagado hasta 2026-11');
  });

  it('reanudar con prepago (P ≥ S0): el prepago no se recorre, P\' = H − 1', async () => {
    const id = x.tag('10000003');
    await x.db.query("UPDATE tags SET suspendido_desde = '2026-10-01' WHERE id = $1", [id]);
    const r = await x.estado('super.norte', id, { accion: 'reanudar', motivo: 'Regresó' });
    expect(r.body).toMatchObject({ pagadoHasta: '2026-11', suspendido: null });
  });

  it('cancelar un suspendido: primero lo reanuda (los meses suspendidos no se cobran) y luego lo cancela', async () => {
    const id = x.tag('10000004');
    expect((await x.estado('super.norte', id, { accion: 'suspender', motivo: 'Pausa' })).status).toBe(200);
    // Suspendido desde 2026-09 con P = 2026-07: al cancelar queda P' = 2026-07 + 3 = 2026-10.
    await x.db.query("UPDATE tags SET suspendido_desde = '2026-09-01' WHERE id = $1", [id]);
    const r = await x.estado('super.norte', id, { accion: 'cancelar', motivo: 'Se fue' });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ estadoAdmin: 'cancelado', pagadoHasta: '2026-10', suspendido: null });
    expect((await x.bitacora(id)).map((b) => [b.accion, b.motivo])).toEqual([['suspender', 'Pausa'], ['reanudar', 'Cancelación: Se fue'], ['cancelar', 'Se fue']]);
  });

  it('no se suspende un TAG cancelado (422) y la casa en una privada por TAG es 422 SUSPENDER_POR_TAG', async () => {
    const r = await x.estado('super.norte', x.tag('10000004'), { accion: 'suspender', motivo: 'x' });
    expect([r.status, r.body.codigo]).toEqual([422, 'TRANSICION_INVALIDA']);
    const casa = await x.estadoCasa('super.norte', await x.unidad('UNO-A-101'), { accion: 'suspender', motivo: 'x' });
    expect([casa.status, casa.body.codigo]).toEqual([422, 'SUSPENDER_POR_TAG']);
  });
});

describe('suspender y reanudar una casa (spec 019, privada por casa)', () => {
  let x: Awaited<ReturnType<typeof preparar>>;
  let casa = '';
  beforeAll(async () => {
    x = await preparar();
    const t = await x.e.api('admin.demo').post(`${V}/tarifas`, {
      mensualResidente: 9000, mensualProveedor: 11500, mensualPersonalEspecial: 0, cicloEscolar: 20000, nuevoTag: 20000, reposicion: 15000, portaTag: 3000,
      anualidadMesesCobrados: 12, ivaBp: 1600, mensualUnidad: 25000,
    });
    expect(t.status).toBe(201);
    expect((await x.e.api('admin.demo').patch(`${V}/configuracion`, { modalidadCobro: 'por_unidad' })).status).toBe(200);
    casa = await x.unidad('UNO-A-101');
  });
  afterAll(async () => {
    await x.db.end();
    await x.e.cerrar();
  });

  it('un TAG cubierto se suspende en la casa: 422 SUSPENDER_POR_CASA', async () => {
    const r = await x.estado('super.norte', x.tag('10000001'), { accion: 'suspender', motivo: 'x' });
    expect([r.status, r.body.codigo, r.body.detalles]).toEqual([422, 'SUSPENDER_POR_CASA', { unidadId: casa }]);
  });

  it('suspender la casa: la unidad es la fuente y sus TAGs cubiertos la espejan; bitácora en la casa y en cada TAG', async () => {
    expect((await x.estadoCasa('caja.norte', casa, { accion: 'suspender', motivo: 'x' })).status).toBe(403);
    const r = await x.estadoCasa('super.norte', casa, { accion: 'suspender', motivo: 'Casa en remodelación' });
    expect(r.status).toBe(200);
    expect(r.body.casa).toMatchObject({ clave: 'UNO-A-101', pagadoHasta: '2026-11', suspendido: { desde: '2026-12', vigente: true, adeudoPrevio: null } });
    expect([(await x.fila('10000001')).s, (await x.fila('10000002')).s]).toEqual(['2026-12', '2026-12']);
    expect(x.por(await x.ficha(x.e.ids.titulares.maria), '10000001')).toMatchObject({ suspendido: { desde: '2026-12', vigente: true }, cubiertoPorCasa: true });
    expect((await x.bitacora(casa)).map((b) => b.accion)).toEqual(['suspender']);
    expect((await x.bitacora(x.tag('10000001'))).at(-1)).toMatchObject({ accion: 'suspender', despues: { suspendidoDesde: '2026-12', unidadId: casa, clave: 'UNO-A-101' } });
    const historial = (await x.e.api('super.norte').get(`${V}/titulares/${x.e.ids.titulares.maria}/historial`)).body.items as { frase: string }[];
    expect(historial.map((h) => h.frase)).toContain('TAG 10000001: suspendido (casa UNO-A-101)');
  });

  it('cobro: la cuota de una casa suspendida es 422 CASA_SUSPENDIDA y la propuesta no la trae', async () => {
    const prop = (await x.e.api('caja.norte').get(`${V}/cobro/propuesta?titularId=${x.e.ids.titulares.maria}`)).body;
    expect(prop.cuotaCasa).toBeUndefined();
    const r = await x.vistaPrevia({ titularId: x.e.ids.titulares.maria, renglones: [], cuotaCasa: { meses: 1 } });
    expect([r.status, r.body.codigo]).toEqual([422, 'CASA_SUSPENDIDA']);
  });

  it('reanudar la casa: P\' con la misma regla, espejado en sus TAGs y sin suspensión', async () => {
    await x.db.query("UPDATE unidades SET pagado_hasta = '2026-08-01', suspendida_desde = '2026-10-01' WHERE id = $1", [casa]);
    // Como si se hubiera suspendido en 2026-10 debiendo 2026-09: P = 2026-08 < S0, P' = 2026-08 + 2 = 2026-10 (debe 2026-11 y H).
    const r = await x.estadoCasa('super.norte', casa, { accion: 'reanudar', motivo: 'Terminó la obra' });
    expect(r.status).toBe(200);
    expect(r.body.casa).toMatchObject({ pagadoHasta: '2026-10', suspendido: null });
    expect([await x.fila('10000001'), await x.fila('10000002')].map((f) => [f.p, f.s])).toEqual([['2026-10', null], ['2026-10', null]]);
    const otra = await x.estadoCasa('super.norte', casa, { accion: 'reanudar', motivo: 'x' });
    expect([otra.status, otra.body.codigo]).toEqual([422, 'TRANSICION_INVALIDA']);
  });
});
