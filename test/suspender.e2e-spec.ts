import { Client } from 'pg';
import { escenarioHttp } from './arnes';

/**
 * Spec 019 (PR-1): suspender y reanudar un TAG (POST /tags/{id}/estado) y una casa (POST /unidades/{id}/estado). Decisiones del
 * Chief del 2026-12-18: se suspende en el momento (desde = periodo en curso H), el prepago no se recorre y cancelar un suspendido
 * no cobra los meses suspendidos; no se suspende quien debe meses anteriores a H (422 `TIENE_ADEUDO`). F1 al 2026-12-05 (D = 1, gracia 1, H = 2026-12): María 10000001 pagado hasta 2026-11 y 10000002
 * hasta 2026-09 (casa UNO-A-101); Ana 10000003 hasta 2026-12 y José 10000004 hasta 2026-07 (casa UNO-B-204).
 * T-0 complementario (solicitud de suspensión): suspender ya no es directo (422 `SUSPENDER_CON_SOLICITUD`); `estado`/`estadoCasa` con
 * `accion: 'suspender'` lo piden en `solicitar-suspension` y lo aprueba otra persona sin reembolso (aquí ningún TAG tiene ticket: el
 * sugerido es 0). La regla y los candados son los mismos (`titulares/suspension.ts`): los asserts de la mecánica no cambian.
 */
const V = '/api/v1';
type Vista = Record<string, unknown>;

async function preparar(hoy?: string) {
  const e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte'], hoy ? { hoy } : {});
  const db = new Client({ connectionString: e.base.urlAdmin });
  await db.connect();
  const tag = (n: string) => e.ids.tags[`norte:${n}`];
  const ficha = async (titular: string) => (await e.api('super.norte').get(`${V}/titulares/${titular}`)).body;
  type Cuerpo = { accion: string; motivo?: string; desde?: string };
  /** Suspender = solicitar (u) + aprobar (otra persona, sin reembolso); responde como el cambio directo (status y vista). */
  const porSolicitud = async (u: string, ruta: 'tags' | 'unidades', id: string, cuerpo: Cuerpo, vista: () => Promise<unknown>) => {
    const s = await e.api(u).post(`${V}/${ruta}/${id}/solicitar-suspension`, { motivo: cuerpo.motivo });
    if (s.status !== 201) return s;
    const decision = s.body.sugerido.centavos > 0 ? { reembolso: { montoCentavos: 0, sugeridoCentavos: s.body.sugerido.centavos } } : {};
    const a = await e.api(u === 'super.norte' ? 'admin.demo' : 'super.norte').post(`${V}/solicitudes/${s.body.solicitudId}/aprobar`, decision);
    if (a.status !== 200) return a;
    return { status: 200, body: (await vista()) as Record<string, unknown> & { casa?: unknown } };
  };
  const vistaTag = async (id: string) => {
    const titular = (await db.query('SELECT titular_id FROM tags WHERE id = $1', [id])).rows[0].titular_id as string;
    return (await ficha(titular)).tags.find((t: { id: string }) => t.id === id);
  };
  const estado = (u: string, id: string, cuerpo: Cuerpo) =>
    cuerpo.accion === 'suspender' ? porSolicitud(u, 'tags', id, cuerpo, () => vistaTag(id)) : e.api(u).post(`${V}/tags/${id}/estado`, cuerpo);
  const estadoCasa = (u: string, id: string, cuerpo: Cuerpo) =>
    cuerpo.accion === 'suspender'
      ? porSolicitud(u, 'unidades', id, cuerpo, async () => (await e.api('super.norte').get(`${V}/unidades/${id}`)).body)
      : e.api(u).post(`${V}/unidades/${id}/estado`, cuerpo);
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
  /**
   * Spec 036: reanudar un TAG que se cobra va dentro de un ticket (el camino directo es 422 REANUDAR_AL_COBRAR). Toma de la propuesta con
   * `reanudarTagId` el `desde` y los meses que toca y cobra de contado, como lo haría la caja.
   */
  let llaves = 0;
  const reanudarCobrando = async (numero: string, titularId: string, motivo = 'Regresó') => {
    const id = tag(numero);
    const prop = (await e.api('super.norte').get(`${V}/cobro/propuesta?titularId=${titularId}&reanudarTagId=${id}`)).body.renglones.find((r: { tagId: string }) => r.tagId === id);
    const cuerpo = { metodo: 'efectivo', titularId, renglones: [{ tagId: id, esquema: 'mensual', desde: prop.desdeMes, meses: prop.meses, reanudar: { motivo } }] };
    const previa = await e.api('super.norte').post(`${V}/cobro/vista-previa`, cuerpo);
    expect(previa.status).toBe(200);
    return e.api('super.norte').post(`${V}/tickets`, { ...cuerpo, totalEsperadoCentavos: previa.body.totalCentavos }).set('Idempotency-Key', `susp-${++llaves}`);
  };
  return { e, db, tag, estado, estadoCasa, ficha, por, fila, unidad, bitacora, buscar, vistaPrevia, reanudarCobrando };
}

/** El cambio directo (`POST .../estado`), sin pasar por la solicitud. */
function directo(x: Awaited<ReturnType<typeof preparar>>, u: string, ruta: 'tags' | 'unidades', id: string, cuerpo: object) {
  return x.e.api(u).post(`${V}/${ruta}/${id}/estado`, cuerpo);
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

  it('permiso y motivo: el cambio directo del cajero es 403 y el del supervisor 422 SUSPENDER_CON_SOLICITUD; sin justificación 422; no toca nada', async () => {
    const id = x.tag('10000001');
    expect((await directo(x, 'caja.norte', 'tags', id, { accion: 'suspender', motivo: 'x' })).status).toBe(403);
    for (const cuerpo of [{ accion: 'suspender', motivo: 'x' }, { accion: 'suspender', motivo: 'x', desde: '2026-12' }]) {
      const r = await directo(x, 'super.norte', 'tags', id, cuerpo);
      expect([r.status, r.body.codigo]).toEqual([422, 'SUSPENDER_CON_SOLICITUD']);
    }
    for (const u of ['caja.norte', 'super.norte']) {
      const sinMotivo = await x.estado(u, id, { accion: 'suspender', motivo: '  ' });
      expect([sinMotivo.status, sinMotivo.body.codigo]).toEqual([422, 'MOTIVO_REQUERIDO']);
    }
    // La solicitud no lleva `desde`: se suspende en el momento de aprobarla.
    expect((await x.e.api('super.norte').post(`${V}/tags/${id}/solicitar-suspension`, { motivo: 'x', desde: '2026-12' })).status).toBe(400);
    const sinSuspender = await x.estado('super.norte', id, { accion: 'reanudar', motivo: 'x' });
    expect([sinSuspender.status, sinSuspender.body.codigo]).toEqual([422, 'TRANSICION_INVALIDA']);
    expect(await x.fila('10000001')).toEqual({ p: '2026-11', s: null, estado_admin: 'activo' });
    expect((await x.db.query("SELECT count(*)::int AS n FROM solicitudes WHERE tipo = 'suspension'")).rows[0].n).toBe(0);
  });

  it('no se suspende si debe: 10000002 (pagado hasta 2026-09, debe oct y nov) es 422 TIENE_ADEUDO; sin pagos también', async () => {
    const r = await x.estado('super.norte', x.tag('10000002'), { accion: 'suspender', motivo: 'x' });
    expect([r.status, r.body.codigo]).toEqual([422, 'TIENE_ADEUDO']);
    expect(await x.fila('10000002')).toEqual({ p: '2026-09', s: null, estado_admin: 'activo' });
    await x.db.query('UPDATE tags SET pagado_hasta = NULL WHERE id = $1', [x.tag('10000002')]);
    try {
      expect((await x.estado('super.norte', x.tag('10000002'), { accion: 'suspender', motivo: 'x' })).body.codigo).toBe('TIENE_ADEUDO');
    } finally {
      await x.db.query("UPDATE tags SET pagado_hasta = '2026-09-01' WHERE id = $1", [x.tag('10000002')]);
    }
  });

  it('suspender (debe solo H): desde = H, pagado hasta intacto, sin adeudo previo, bitácora y frase; dos veces 422', async () => {
    const id = x.tag('10000001');
    const r = await x.estado('super.norte', id, { accion: 'suspender', motivo: 'Lo pidió el residente', desde: '2026-12' });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ pagadoHasta: '2026-11', estadoAdmin: 'activo', suspendido: { desde: '2026-12', vigente: true, adeudoPrevio: null } });
    expect(await x.fila('10000001')).toEqual({ p: '2026-11', s: '2026-12', estado_admin: 'activo' });
    expect(await x.bitacora(id)).toEqual([{ accion: 'suspender', antes: { suspendidoDesde: null, pagadoHasta: '2026-11' }, despues: { suspendidoDesde: '2026-12' }, motivo: 'Lo pidió el residente' }]);
    const otra = await x.estado('super.norte', id, { accion: 'suspender', motivo: 'otra vez' });
    expect([otra.status, otra.body.codigo]).toEqual([422, 'TRANSICION_INVALIDA']);
    const historial = (await x.e.api('super.norte').get(`${V}/titulares/${x.e.ids.titulares.maria}/historial`)).body.items as { frase: string }[];
    expect(historial.map((h) => h.frase)).toContain('TAG 10000001: suspendido');
    expect(x.por(await x.ficha(x.e.ids.titulares.maria), '10000002')).toMatchObject({ suspendido: null });
  });

  it('búsqueda: ?estado=suspendido lista a los suspendidos; ?estado=moroso y los conteos excluyen a un suspendido en SUSPENDER', async () => {
    // José (solo 10000004, pagado hasta 2026-07) como si lo hubieran suspendido en 2026-08: su pagado hasta lo deja en SUSPENDER.
    await x.db.query("UPDATE tags SET suspendido_desde = '2026-08-01' WHERE id = $1", [x.tag('10000004')]);
    const nombres = (r: Vista[]) => r.map((y) => y.titularNombre);
    expect(nombres(await x.buscar('estado=suspendido'))).toEqual(expect.arrayContaining(['María Ejemplo', 'José Muestra']));
    expect(nombres(await x.buscar('estado=moroso'))).not.toContain('José Muestra');
    expect(nombres(await x.buscar('estado=moroso'))).toContain('María Ejemplo'); // por 10000002, que no está suspendido
    expect((await x.buscar('q=muestra'))[0]).toMatchObject({ titularNombre: 'José Muestra', tagsEnSuspender: 0, tagsMorosos: 0, tagsSuspendidos: 1 });
    expect((await x.buscar('q=ejemplo'))[0]).toMatchObject({ titularNombre: 'María Ejemplo', tagsEnSuspender: 1, tagsMorosos: 1, tagsSuspendidos: 1 });
  });

  it('cobro: la propuesta lo avisa como SUSPENDIDO y no lo propone; cobrarlo o reponerlo es 422 TAG_SUSPENDIDO', async () => {
    const id = x.tag('10000001');
    const prop = (await x.e.api('caja.norte').get(`${V}/cobro/propuesta?titularId=${x.e.ids.titulares.maria}`)).body;
    expect(prop.avisos).toContainEqual({ tagId: id, numero: '10000001', motivo: 'SUSPENDIDO' });
    expect(prop.renglones.map((y: { numero: string }) => y.numero)).toEqual(['10000002']);
    const cobro = await x.vistaPrevia({ titularId: x.e.ids.titulares.maria, renglones: [{ tagId: id, esquema: 'mensual', meses: 1 }] });
    expect([cobro.status, cobro.body.codigo, cobro.body.detalles]).toEqual([422, 'TAG_SUSPENDIDO', { tagId: id }]);
    const repo = await x.vistaPrevia({ titularId: x.e.ids.titulares.maria, renglones: [], extras: { reposicion: [{ tagAnteriorId: id, numeroNuevo: '10000901' }] } });
    expect([repo.status, repo.body.codigo]).toEqual([422, 'TAG_SUSPENDIDO']);
    // discriminante: el otro TAG del titular sí se cobra
    expect((await x.vistaPrevia({ titularId: x.e.ids.titulares.maria, renglones: [{ tagId: x.tag('10000002'), esquema: 'mensual', meses: 1 }] })).status).toBe(200);
  });

  it('carga: un TAG que estaba en la carga sale con motivo SUSPENDIDO', async () => {
    const id = x.tag('10000003');
    expect((await x.e.api('super.norte').post(`${V}/cargas`)).status).toBe(201);
    expect((await x.estado('super.norte', id, { accion: 'suspender', motivo: 'Viaje largo' })).status).toBe(200);
    const vista = (await x.e.api('super.norte').post(`${V}/cargas/vista-previa`)).body as { entran: { numero: string }[]; salen: { numero: string; motivo: string; suspension: string | null }[] };
    expect(vista.salen.find((y) => y.numero === '10000003')).toMatchObject({ motivo: 'SUSPENDIDO', suspension: null });
    expect(vista.entran.map((y) => y.numero)).not.toContain('10000003');
  });

  it('proyección: los 3 suspendidos (10000001, 10000003 y 10000004) salen de la cohorte como excluidos.suspendido', async () => {
    const r = await x.e.api('super.norte').post(`${V}/proyecciones`, {});
    expect(r.status).toBe(201);
    expect(r.body.privadas[0].conteos.excluidos.suspendido).toBe(3);
  });

  it('reanudar con adeudo previo (P < S0): P\' = P + (H − S0); los meses suspendidos no se deben', async () => {
    const id = x.tag('10000001');
    // Como si se hubiera suspendido en 2026-10 debiendo 2026-09: P = 2026-08, P' = 2026-08 + (12 − 10) = 2026-10 (debe nov y H).
    await x.db.query("UPDATE tags SET pagado_hasta = '2026-08-01', suspendido_desde = '2026-10-01' WHERE id = $1", [id]);
    // Spec 036: ya no es directo (422 REANUDAR_AL_COBRAR); se reactiva al cobrar y la fórmula es la misma: cobra de P' (2026-10) a H (nov y dic).
    const directoRechazado = await x.estado('super.norte', id, { accion: 'reanudar', motivo: 'Regresó' });
    expect([directoRechazado.status, directoRechazado.body.codigo]).toEqual([422, 'REANUDAR_AL_COBRAR']);
    expect(await x.fila('10000001')).toEqual({ p: '2026-08', s: '2026-10', estado_admin: 'activo' });
    const r = await x.reanudarCobrando('10000001', x.e.ids.titulares.maria);
    expect(r.status).toBe(201);
    expect(r.body.tags[0]).toMatchObject({ pagadoHastaAnterior: '2026-10', pagadoHastaNuevo: '2026-12', reanuda: { desde: '2026-10', pagadoHasta: '2026-08' } });
    expect(r.body.totalCentavos).toBe(18000);
    expect(await x.fila('10000001')).toEqual({ p: '2026-12', s: null, estado_admin: 'activo' });
    expect((await x.bitacora(id)).at(-1)).toEqual({
      accion: 'reanudar', antes: { suspendidoDesde: '2026-10', pagadoHasta: '2026-08' }, despues: { suspendidoDesde: null, pagadoHasta: '2026-12', ticketId: r.body.id, folio: r.body.folio }, motivo: 'Regresó',
    });
    const historial = (await x.e.api('super.norte').get(`${V}/titulares/${x.e.ids.titulares.maria}/historial`)).body.items as { frase: string }[];
    expect(historial.map((h) => h.frase)).toContain('TAG 10000001: reanudado, pagado hasta 2026-12');
  });

  it('reanudar con prepago (P ≥ S0): el prepago no se recorre, P\' = H − 1', async () => {
    const id = x.tag('10000003');
    await x.db.query("UPDATE tags SET suspendido_desde = '2026-10-01' WHERE id = $1", [id]);
    // Spec 036: al reactivar al cobrar, P' = H − 1 (nov) y el ticket cobra dic.
    const r = await x.reanudarCobrando('10000003', x.e.ids.titulares.ana);
    expect(r.status).toBe(201);
    expect(r.body.tags[0]).toMatchObject({ pagadoHastaAnterior: '2026-11', pagadoHastaNuevo: '2026-12', reanuda: { desde: '2026-10', pagadoHasta: '2026-12', adeudoPrevio: null } });
    expect(await x.fila('10000003')).toEqual({ p: '2026-12', s: null, estado_admin: 'activo' });
  });

  it('cancelar un suspendido: primero lo reanuda (los meses suspendidos no se cobran) y luego lo cancela', async () => {
    const id = x.tag('10000004');
    // Suspendido desde 2026-08 con P = 2026-07: P' = 2026-07 + (12 − 8) = 2026-11.
    const r = await x.estado('super.norte', id, { accion: 'cancelar', motivo: 'Se fue' });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ estadoAdmin: 'cancelado', pagadoHasta: '2026-11', suspendido: null });
    expect((await x.bitacora(id)).map((b) => [b.accion, b.motivo])).toEqual([['reanudar', 'Cancelación: Se fue'], ['cancelar', 'Se fue']]);
  });

  it('baja del titular con un TAG suspendido: lo reanuda y luego lo cancela; el que no estaba suspendido solo se cancela', async () => {
    // 10000001 quedó pagado hasta 2026-12 al reactivarlo; como si lo hubieran suspendido en 2026-11 (P ≥ S0): P' = H − 1 = 2026-11.
    await x.db.query("UPDATE tags SET suspendido_desde = '2026-11-01' WHERE id = $1", [x.tag('10000001')]);
    expect((await x.e.api('super.norte').post(`${V}/titulares/${x.e.ids.titulares.maria}/baja`, { motivo: 'Se mudó' })).status).toBe(200);
    expect(await x.fila('10000001')).toEqual({ p: '2026-11', s: null, estado_admin: 'cancelado' });
    expect((await x.bitacora(x.tag('10000001'))).slice(-2).map((b) => [b.accion, b.motivo])).toEqual([['reanudar', 'Baja del titular: Se mudó'], ['cancelar', 'Baja del titular: Se mudó']]);
    expect(await x.fila('10000002')).toEqual({ p: '2026-09', s: null, estado_admin: 'cancelado' });
    expect((await x.bitacora(x.tag('10000002'))).map((b) => b.accion)).toEqual(['cancelar']);
  });

  it('no se suspende un TAG cancelado (422) y la casa en una privada por TAG es 422 SUSPENDER_POR_TAG', async () => {
    const r = await x.estado('super.norte', x.tag('10000004'), { accion: 'suspender', motivo: 'x' });
    expect([r.status, r.body.codigo]).toEqual([422, 'TRANSICION_INVALIDA']);
    const casa = await x.estadoCasa('super.norte', await x.unidad('UNO-A-101'), { accion: 'suspender', motivo: 'x' });
    expect([casa.status, casa.body.codigo]).toEqual([422, 'SUSPENDER_POR_TAG']);
  });

  it('B1: con TAGs suspendidos no se cambia a cobro por casa (422 HAY_TAGS_SUSPENDIDOS) y la modalidad no cambia', async () => {
    expect((await x.estado('super.norte', x.tag('10000003'), { accion: 'suspender', motivo: 'Otra vez' })).status).toBe(200);
    const r = await x.e.api('admin.demo').patch(`${V}/configuracion`, { modalidadCobro: 'por_unidad' });
    expect([r.status, r.body.codigo, r.body.detalles]).toEqual([422, 'HAY_TAGS_SUSPENDIDOS', { tagsSuspendidos: 1 }]);
    expect((await x.db.query('SELECT modalidad_cobro FROM privadas WHERE id = $1', [x.e.ids.privadas.norte])).rows[0].modalidad_cobro).toBe('por_tag');
    expect(await x.fila('10000003')).toMatchObject({ s: '2026-12' });
    // discriminante: al reanudarlo, el cambio sí procede (Ana pagó dic y se suspendió en dic: spec 036 M1, se reanuda sin cobrar)
    expect((await x.e.api('super.norte').post(`${V}/tags/${x.tag('10000003')}/reanudar`, { motivo: 'x' })).status).toBe(200);
    expect((await x.e.api('admin.demo').patch(`${V}/configuracion`, { modalidadCobro: 'por_unidad' })).status).toBe(200);
  });
});

describe('suspender y reanudar una casa (spec 019, privada por casa)', () => {
  let x: Awaited<ReturnType<typeof preparar>>;
  let casa = '';
  beforeAll(async () => {
    x = await preparar();
    const t = await x.e.api('admin.demo').post(`${V}/tarifas`, {
      mensualResidente: 9000, mensualProveedor: 11500, mensualPersonalEspecial: 0, cicloEscolar: 20000, nuevoTag: 20000, reposicion: 15000, portaTag: 3000,
      ivaBp: 1600, mensualUnidad: 25000,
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

  it('una casa que debe meses anteriores a H no se suspende: 422 TIENE_ADEUDO', async () => {
    const otra = await x.unidad('UNO-B-204');
    await x.db.query("UPDATE unidades SET pagado_hasta = '2026-09-01' WHERE id = $1", [otra]);
    try {
      const r = await x.estadoCasa('super.norte', otra, { accion: 'suspender', motivo: 'x' });
      expect([r.status, r.body.codigo]).toEqual([422, 'TIENE_ADEUDO']);
      expect((await x.db.query('SELECT suspendida_desde FROM unidades WHERE id = $1', [otra])).rows[0].suspendida_desde).toBeNull();
    } finally {
      await x.db.query("UPDATE unidades SET pagado_hasta = '2026-12-01' WHERE id = $1", [otra]);
    }
  });

  it('suspender la casa: la unidad es la fuente y sus TAGs cubiertos la espejan; bitácora en la casa y en cada TAG', async () => {
    expect((await directo(x, 'caja.norte', 'unidades', casa, { accion: 'suspender', motivo: 'x' })).status).toBe(403);
    const directa = await directo(x, 'super.norte', 'unidades', casa, { accion: 'suspender', motivo: 'x' });
    expect([directa.status, directa.body.codigo]).toEqual([422, 'SUSPENDER_CON_SOLICITUD']);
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

  it('un titular que se cambia a una casa suspendida: sus TAGs toman la suspensión de la casa (espejarTitular) con su bitácora', async () => {
    const r = await x.e.api('super.norte').patch(`${V}/titulares/${x.e.ids.titulares.ana}`, { unidadId: casa, celular: '8710000123' });
    expect([r.status, r.body.codigo]).toEqual([200, undefined]);
    expect(await x.fila('10000003')).toEqual({ p: '2026-11', s: '2026-12', estado_admin: 'activo' });
    expect(x.por(await x.ficha(x.e.ids.titulares.ana), '10000003')).toMatchObject({ suspendido: { desde: '2026-12', vigente: true }, cubiertoPorCasa: true });
    expect((await x.bitacora(x.tag('10000003'))).at(-1)).toMatchObject({ accion: 'suspender', antes: { suspendidoDesde: null }, despues: { suspendidoDesde: '2026-12', unidadId: casa } });
    const historial = (await x.e.api('super.norte').get(`${V}/titulares/${x.e.ids.titulares.ana}/historial`)).body.items as { frase: string }[];
    expect(historial.map((h) => h.frase)).toContain('TAG 10000003: suspendido (por su casa)');
  });

  it('proyección por casa (filasPorCasa): la casa suspendida cuenta en excluidos.suspendido', async () => {
    const r = await x.e.api('super.norte').post(`${V}/proyecciones`, {});
    expect(r.status).toBe(201);
    expect(r.body.privadas[0]).toMatchObject({ modalidad: 'por_unidad' });
    expect(r.body.privadas[0].conteos.excluidos.suspendido).toBe(1);
  });

  it('cobro: la cuota de una casa suspendida es 422 CASA_SUSPENDIDA y la propuesta no la trae', async () => {
    const prop = (await x.e.api('caja.norte').get(`${V}/cobro/propuesta?titularId=${x.e.ids.titulares.maria}`)).body;
    expect(prop.cuotaCasa).toBeUndefined();
    const r = await x.vistaPrevia({ titularId: x.e.ids.titulares.maria, renglones: [], cuotaCasa: { meses: 1 } });
    expect([r.status, r.body.codigo]).toEqual([422, 'CASA_SUSPENDIDA']);
  });

  it('reanudar la casa: P\' con la misma regla, espejado en sus TAGs, bitácora solo de los TAGs que cambiaron', async () => {
    // Como si se hubiera suspendido en 2026-10 debiendo 2026-09: P = 2026-08 < S0, P' = 2026-08 + 2 = 2026-10 (debe 2026-11 y H).
    await x.db.query("UPDATE unidades SET pagado_hasta = '2026-08-01', suspendida_desde = '2026-10-01' WHERE id = $1", [casa]);
    // 10000002 ya coincide con lo que dejará la casa: no cambia y no deja entrada.
    await x.db.query("UPDATE tags SET pagado_hasta = '2026-10-01', suspendido_desde = NULL, reanudado_periodo = '2026-12-01' WHERE id = $1", [x.tag('10000002')]);
    const antes2 = (await x.bitacora(x.tag('10000002'))).length;
    // Spec 036: la casa que se cobra no se reanuda directo (422 REANUDAR_AL_COBRAR); la cuota la reactiva: cobra de P' (2026-10) a H (nov y dic) y se espeja.
    const directoRechazado = await x.estadoCasa('super.norte', casa, { accion: 'reanudar', motivo: 'Terminó la obra' });
    expect([directoRechazado.status, directoRechazado.body.codigo]).toEqual([422, 'REANUDAR_AL_COBRAR']);
    const cuerpo = { metodo: 'efectivo', titularId: x.e.ids.titulares.maria, renglones: [], cuotaCasa: { desde: '2026-11', meses: 2, reanudar: { motivo: 'Terminó la obra' } } };
    const r = await x.e.api('super.norte').post(`${V}/tickets`, { ...cuerpo, totalEsperadoCentavos: 50000 }).set('Idempotency-Key', 'susp-casa-1');
    expect(r.status).toBe(201);
    expect(r.body.casa).toMatchObject({ pagadoHastaAnterior: '2026-10', pagadoHastaNuevo: '2026-12', reanuda: { desde: '2026-10', pagadoHasta: '2026-08' } });
    expect((await x.db.query("SELECT to_char(pagado_hasta, 'YYYY-MM') AS p, suspendida_desde FROM unidades WHERE id = $1", [casa])).rows[0]).toEqual({ p: '2026-12', suspendida_desde: null });
    expect([await x.fila('10000001'), await x.fila('10000002')].map((f) => [f.p, f.s])).toEqual([['2026-12', null], ['2026-12', null]]);
    expect((await x.bitacora(x.tag('10000001'))).at(-1)).toMatchObject({ accion: 'reanudar', despues: { suspendidoDesde: null, pagadoHasta: '2026-12' } });
    expect(await x.bitacora(x.tag('10000002'))).toHaveLength(antes2);
    const otra = await x.estadoCasa('super.norte', casa, { accion: 'reanudar', motivo: 'x' });
    expect([otra.status, otra.body.codigo]).toEqual([422, 'TRANSICION_INVALIDA']);
  });
});

describe('después del corte (spec 019, reglas del Chief del 2026-12-18): hoy 2026-12-26, D = 15, N = 10, gracia 0', () => {
  let x: Awaited<ReturnType<typeof preparar>>;
  const configurar = async (cambios: object) => expect((await x.e.api('admin.demo').patch(`${V}/configuracion`, cambios)).status).toBe(200);
  const entran = async (): Promise<string[]> => (await x.e.api('super.norte').post(`${V}/cargas/vista-previa`)).body.entran.map((y: { numero: string }) => y.numero);
  beforeAll(async () => {
    x = await preparar('2026-12-26');
    await configurar({ mesesGracia: 0, diaInicioPeriodo: 15, diasParaPagar: 10 });
  });
  afterAll(async () => {
    await x.db.end();
    await x.e.cerrar();
  });

  it('no se suspende pasado el corte sin pagar H (10000001, P = H − 1, SUSPENDER); dentro de la ventana D+1..D+N sí', async () => {
    const id = x.tag('10000001');
    expect(x.por(await x.ficha(x.e.ids.titulares.maria), '10000001')).toMatchObject({ pagadoHasta: '2026-11', estadoCobranza: 'SUSPENDER' });
    const r = await x.estado('super.norte', id, { accion: 'suspender', motivo: 'x' });
    expect([r.status, r.body.codigo]).toEqual([422, 'TIENE_ADEUDO']);
    // Con N = 13 el corte es el 28: el 26 está en la ventana (MOROSO) y se puede suspender.
    await configurar({ diasParaPagar: 13 });
    expect((await x.estado('super.norte', id, { accion: 'suspender', motivo: 'Pausa' })).status).toBe(200);
    await configurar({ diasParaPagar: 10 });
  });

  it('reanudar pasado el corte no lo deja Moroso: debe H, cuenta como la ventana de pago y entra a la carga', async () => {
    const id = x.tag('10000001');
    // Spec 036: nadie escribe `reanudado_periodo` (se reactiva al cobrar y queda pagado hasta H). La lectura sigue vigente para lo que ya estaba guardado
    // (T6 la retira): se deja el TAG como lo dejaba la reanudación directa de antes, con el periodo escrito en la base.
    await x.db.query("UPDATE tags SET suspendido_desde = NULL, reanudado_periodo = '2026-12-01' WHERE id = $1", [id]);
    expect(x.por(await x.ficha(x.e.ids.titulares.maria), '10000001')).toMatchObject({ pagadoHasta: '2026-11', estadoCobranza: 'MOROSO', suspension: null, suspendido: null });
    expect(await entran()).toContain('10000001');
    const nombres = (await x.buscar('estado=moroso')).map((y) => y.titularNombre);
    expect(nombres).toContain('María Ejemplo'); // por 10000002 (pagado hasta 2026-09)
    expect((await x.buscar('q=ejemplo'))[0]).toMatchObject({ tagsEnSuspender: 1, tagsSuspendidos: 0 });
    // discriminante: sin el periodo de reanudación es SUSPENDER y no entra a la carga
    await x.db.query('UPDATE tags SET reanudado_periodo = NULL WHERE id = $1', [id]);
    try {
      expect(x.por(await x.ficha(x.e.ids.titulares.maria), '10000001')).toMatchObject({ estadoCobranza: 'SUSPENDER', suspension: 'SUSPENDIDO' });
      expect(await entran()).not.toContain('10000001');
      expect((await x.buscar('q=ejemplo'))[0]).toMatchObject({ tagsEnSuspender: 2 });
    } finally {
      await x.db.query("UPDATE tags SET reanudado_periodo = '2026-12-01' WHERE id = $1", [id]);
    }
  });

  it('cobro: la propuesta y la vista previa muestran el estado actual de un TAG reanudado como MOROSO, sin etiqueta', async () => {
    const id = x.tag('10000001');
    const prop = (await x.e.api('caja.norte').get(`${V}/cobro/propuesta?titularId=${x.e.ids.titulares.maria}`)).body;
    expect(prop.renglones.find((y: { numero: string }) => y.numero === '10000001')).toMatchObject({ estadoActual: 'MOROSO', suspensionActual: null });
    expect(prop.renglones.find((y: { numero: string }) => y.numero === '10000002')).toMatchObject({ estadoActual: 'SUSPENDER' }); // discriminante
    const previa = await x.vistaPrevia({ titularId: x.e.ids.titulares.maria, renglones: [{ tagId: id, esquema: 'mensual', meses: 1 }] });
    expect(previa.status).toBe(200);
    expect(previa.body.tags[0]).toMatchObject({ numero: '10000001', estadoActual: 'MOROSO', suspensionActual: null, pagadoHastaNuevo: '2026-12' });
  });

  it('casa reanudada pasado el corte: MOROSO sin etiqueta en la ficha y en el cobro, y sus TAGs entran a la carga', async () => {
    const t = await x.e.api('admin.demo').post(`${V}/tarifas`, {
      mensualResidente: 9000, mensualProveedor: 11500, mensualPersonalEspecial: 0, cicloEscolar: 20000, nuevoTag: 20000, reposicion: 15000, portaTag: 3000,
      ivaBp: 1600, mensualUnidad: 25000,
    });
    expect(t.status).toBe(201);
    await configurar({ modalidadCobro: 'por_unidad' });
    const casa = await x.unidad('UNO-A-101');
    // inicializarCasas toma la reanudación más reciente de sus TAGs (10000001 se reanudó en 2026-12): el cambio de modalidad no la borra.
    expect((await x.db.query("SELECT to_char(reanudada_periodo, 'YYYY-MM') AS r FROM unidades WHERE id = $1", [casa])).rows[0].r).toBe('2026-12');
    expect((await x.ficha(x.e.ids.titulares.maria)).casa).toMatchObject({ pagadoHasta: '2026-11', estadoCobranza: 'MOROSO', suspension: null });
    // La casa (pagada hasta 2026-11, la del TAG más reciente) como si se hubiera suspendido en 2026-12; se reanuda el 26-dic.
    await x.db.query("UPDATE unidades SET suspendida_desde = '2026-12-01' WHERE id = $1", [casa]);
    // Spec 036: igual que arriba, la reanudación de antes se deja escrita en la base (la casa y sus TAGs cubiertos).
    await x.db.query("UPDATE unidades SET suspendida_desde = NULL, reanudada_periodo = '2026-12-01' WHERE id = $1", [casa]);
    await x.db.query("UPDATE tags SET suspendido_desde = NULL, reanudado_periodo = '2026-12-01' WHERE id = ANY ($1)", [[x.tag('10000001'), x.tag('10000002')]]);
    expect((await x.ficha(x.e.ids.titulares.maria)).casa).toMatchObject({ pagadoHasta: '2026-11', estadoCobranza: 'MOROSO', suspension: null, suspendido: null });
    expect(await entran()).toEqual(expect.arrayContaining(['10000001', '10000002']));
    const prop = (await x.e.api('caja.norte').get(`${V}/cobro/propuesta?titularId=${x.e.ids.titulares.maria}`)).body;
    expect(prop.cuotaCasa).toMatchObject({ estadoActual: 'MOROSO', suspensionActual: null });
    // discriminante: sin el periodo de reanudación la casa está en SUSPENDER y sus TAGs fuera de la carga
    await x.db.query('UPDATE unidades SET reanudada_periodo = NULL WHERE id = $1', [casa]);
    await x.db.query("UPDATE tags SET reanudado_periodo = NULL WHERE id = ANY ($1)", [[x.tag('10000001'), x.tag('10000002')]]);
    expect((await x.ficha(x.e.ids.titulares.maria)).casa).toMatchObject({ estadoCobranza: 'SUSPENDER', suspension: 'SUSPENDIDO' });
    expect(await entran()).not.toContain('10000001');
  });
});
