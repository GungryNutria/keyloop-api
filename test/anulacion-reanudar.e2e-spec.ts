import { Client } from 'pg';
import { escenarioHttp } from './arnes';

/**
 * Anular un ticket que reactivó (spec 036, T3). Hoy 2026-12-05 (H = 2026-12), mensualidad $90.00, cuota por casa $250.00.
 * Contrato: anular regresa el pagado hasta que tenía suspendido y vuelve a suspender (S0) al TAG y a la casa (con sus TAGs cubiertos);
 * un TAG cancelado después del cobro sigue cancelado (pagado hasta = mes anterior al que cobró el ticket); la bitácora dice `suspender`
 * con «Se anuló el ticket {folio}»; ANULAR_POSTERIOR_PRIMERO cuenta solo tickets con folio mayor.
 */
const V = '/api/v1';
const MES = 9000;
const CUOTA = 25000;

describe('anular un ticket que reactivó: TAG (spec 036 T3)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  let n = 0;
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte']);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
  });
  afterAll(async () => {
    await db.end();
    await e.cerrar();
  });

  const tag = (numero: string) => e.ids.tags[`norte:${numero}`];
  const fila = async (numero: string) =>
    (await db.query("SELECT to_char(pagado_hasta, 'YYYY-MM') AS p, to_char(suspendido_desde, 'YYYY-MM') AS s, estado_admin FROM tags WHERE id = $1", [tag(numero)])).rows[0] as { p: string | null; s: string | null; estado_admin: string };
  const estado = async (numero: string, p: string | null, s: string | null) =>
    db.query("UPDATE tags SET pagado_hasta = $2, suspendido_desde = $3, reanudado_periodo = NULL, estado_admin = 'activo' WHERE id = $1", [tag(numero), p, s]);
  const cobrar = (u: string, b: object, total: number) => e.api(u).post(`${V}/tickets`, { metodo: 'efectivo', totalEsperadoCentavos: total, ...b }).set('Idempotency-Key', `anul-r-${++n}`);
  const reanudarTag = (numero: string, titularId: string, desde: string, meses: number, extra: object = {}) =>
    cobrar('caja.norte', { titularId, renglones: [{ tagId: tag(numero), esquema: 'mensual', desde, meses, reanudar: { motivo: 'Regresó' } }], ...extra }, meses * MES);
  const anular = (u: string, id: string) => e.api(u).post(`${V}/tickets/${id}/solicitar-anulacion`, { motivo: 'Cobro por error', devolucion: { montoCentavos: 0 } });
  const bitacora = async (id: string, accion: string) => (await db.query('SELECT antes, despues, motivo FROM bitacora WHERE entidad_id = $1 AND accion = $2 ORDER BY id', [id, accion])).rows;

  it('anular lo regresa a suspendido: pagado hasta original y S0; la vista previa y la respuesta lo dicen; bitácora `suspender` con el folio', async () => {
    await estado('10000003', '2026-08-01', '2026-10-01');
    const t = await reanudarTag('10000003', e.ids.titulares.ana, '2026-11', 2);
    expect(t.status).toBe(201);
    expect(await fila('10000003')).toEqual({ p: '2026-12', s: null, estado_admin: 'activo' });
    const previa = await e.api('admin.demo').get(`${V}/tickets/${t.body.id}/regresos`);
    const esperado = [{ tagId: tag('10000003'), numero: '10000003', pagadoHasta: '2026-08', efecto: 'regresa_pagado', estadoAdminNuevo: null, suspendidoDesde: '2026-10' }];
    expect([previa.status, previa.body.regresos, previa.body.regresoCasa]).toEqual([200, esperado, null]);
    expect(await fila('10000003')).toEqual({ p: '2026-12', s: null, estado_admin: 'activo' }); // la vista previa no escribe
    const r = await anular('admin.demo', t.body.id);
    expect([r.status, r.body.estado, r.body.regresos, r.body.regresoCasa]).toEqual([201, 'aprobada', esperado, null]);
    expect(await fila('10000003')).toEqual({ p: '2026-08', s: '2026-10', estado_admin: 'activo' });
    expect((await db.query('SELECT estado FROM tickets WHERE id = $1', [t.body.id])).rows[0].estado).toBe('anulado');
    const log = await bitacora(tag('10000003'), 'suspender');
    expect(log.at(-1)).toEqual({
      antes: { suspendidoDesde: null, pagadoHasta: '2026-12' }, despues: { suspendidoDesde: '2026-10', pagadoHasta: '2026-08' }, motivo: `Se anuló el ticket ${t.body.folio}`,
    });
    expect(await bitacora(tag('10000003'), 'regresar_pagado_hasta')).toEqual([]);
    // Suspendido otra vez: sigue sin cobrarse hasta reactivarlo.
    const otra = await e.api('caja.norte').post(`${V}/cobro/vista-previa`, { metodo: 'efectivo', titularId: e.ids.titulares.ana, renglones: [{ tagId: tag('10000003'), esquema: 'mensual', desde: '2026-11', meses: 2 }] });
    expect([otra.status, otra.body.codigo]).toEqual([422, 'TAG_SUSPENDIDO']);
  });

  it('el cajero la solicita y otra persona la aprueba: la solicitud pendiente ya muestra lo que recuperará (`regresos` y `regresoCasa`)', async () => {
    await estado('10000003', '2026-08-01', '2026-10-01');
    const t = await reanudarTag('10000003', e.ids.titulares.ana, '2026-11', 2);
    const s = await anular('caja.norte', t.body.id);
    expect([s.status, s.body.estado, s.body.regresos[0].suspendidoDesde, s.body.regresos[0].pagadoHasta, s.body.regresoCasa]).toEqual([201, 'pendiente', '2026-10', '2026-08', null]);
    expect(await fila('10000003')).toEqual({ p: '2026-12', s: null, estado_admin: 'activo' }); // pendiente: no cambia nada
    const lista = (await e.api('super.norte').get(`${V}/solicitudes?estado=pendiente`)).body.items as { id: string; regresos: { suspendidoDesde: string | null }[]; regresoCasa: unknown }[];
    const x = lista.find((y) => y.id === s.body.solicitudId);
    expect([x?.regresos[0].suspendidoDesde, x?.regresoCasa]).toEqual(['2026-10', null]);
    const a = await e.api('super.norte').post(`${V}/solicitudes/${s.body.solicitudId}/aprobar`, {});
    expect(a.status).toBe(200);
    expect(await fila('10000003')).toEqual({ p: '2026-08', s: '2026-10', estado_admin: 'activo' });
  });

  it('con prepago: el ticket anterior no bloquea (solo cuentan los de folio mayor) y al anular vuelve el prepago y S0; un posterior la bloquea (409) hasta anularlo', async () => {
    // Ana paga hasta dic; un ticket A le prepaga ene y feb 2027 (hasta 2027-02); luego se suspende en nov (P ≥ S0, otro mes que H): P' = nov y el ticket B cobra dic.
    // (Suspendida en dic y reanudada en dic ya no cobra: spec 036 M1, `mes-pagado.e2e-spec.ts`.)
    await estado('10000003', '2026-12-01', null);
    const a = await cobrar('caja.norte', { titularId: e.ids.titulares.ana, renglones: [{ tagId: tag('10000003'), esquema: 'mensual', desde: '2027-01', meses: 2 }] }, 2 * MES);
    expect(a.status).toBe(201);
    await db.query("UPDATE tags SET suspendido_desde = '2026-11-01' WHERE id = $1", [tag('10000003')]);
    const b = await reanudarTag('10000003', e.ids.titulares.ana, '2026-12', 1);
    expect(b.status).toBe(201);
    expect(await fila('10000003')).toEqual({ p: '2026-12', s: null, estado_admin: 'activo' });
    // Un ticket C posterior a la reactivación sí la bloquea (folio mayor y paga meses desde la reactivación): primero C.
    const c = await cobrar('caja.norte', { titularId: e.ids.titulares.ana, renglones: [{ tagId: tag('10000003'), esquema: 'mensual', desde: '2027-01', meses: 1 }] }, MES);
    expect(c.status).toBe(201);
    const primero = await anular('admin.demo', b.body.id);
    expect([primero.status, primero.body.codigo, primero.body.detalles?.folioPosterior]).toEqual([409, 'ANULAR_POSTERIOR_PRIMERO', c.body.folio]);
    expect((await anular('admin.demo', c.body.id)).status).toBe(201);
    const r = await anular('admin.demo', b.body.id);
    expect([r.status, r.body.estado]).toEqual([201, 'aprobada']);
    expect(await fila('10000003')).toEqual({ p: '2027-02', s: '2026-11', estado_admin: 'activo' });
    expect((await bitacora(tag('10000003'), 'suspender')).at(-1)?.despues).toEqual({ suspendidoDesde: '2026-11', pagadoHasta: '2027-02' });
  });

  // Spec 039 (B5 y B6): el pagado hasta no sube al anular, pero lo que sí es adelanto sigue regresando (feb).
  it.each([['sin suspensión en medio (B6)', false], ['anulando estando suspendido, sin reanudar (B5)', true]])('pagado dic, ticket 1 ene-feb y ticket 2 mar-abr, %s: anular el 2 regresa a feb y conserva la suspensión', async (_n, suspende) => {
    await estado('10000003', '2026-12-01', null);
    const paga = (desde: string) => cobrar('caja.norte', { titularId: e.ids.titulares.ana, renglones: [{ tagId: tag('10000003'), esquema: 'mensual', desde, meses: 2 }] }, 2 * MES);
    expect((await paga('2027-01')).status).toBe(201);
    const t2 = await paga('2027-03');
    expect(t2.status).toBe(201);
    if (suspende) await db.query("UPDATE tags SET suspendido_desde = '2026-12-01' WHERE id = $1", [tag('10000003')]);
    const r = await anular('admin.demo', t2.body.id);
    expect([r.status, r.body.regresos[0].pagadoHasta]).toEqual([201, '2027-02']);
    expect(await fila('10000003')).toEqual({ p: '2027-02', s: suspende ? '2026-12' : null, estado_admin: 'activo' });
  });

  it('un TAG cancelado después del cobro sigue cancelado: sin S0 y con pagado hasta el mes anterior al que cobró el ticket', async () => {
    await estado('10000004', '2026-07-01', '2026-10-01');
    const t = await reanudarTag('10000004', e.ids.titulares.jose, '2026-10', 3);
    expect(t.status).toBe(201); // P = jul < S0: P' = jul + 2 = sep; cobra oct, nov y dic
    expect((await e.api('super.norte').post(`${V}/tags/${tag('10000004')}/estado`, { accion: 'cancelar', motivo: 'Se fue' })).status).toBe(200);
    const previa = await e.api('admin.demo').get(`${V}/tickets/${t.body.id}/regresos`);
    expect(previa.body.regresos).toEqual([expect.objectContaining({ numero: '10000004', pagadoHasta: '2026-09', suspendidoDesde: null, efecto: 'regresa_pagado' })]);
    const r = await anular('admin.demo', t.body.id);
    expect(r.status).toBe(201);
    expect(await fila('10000004')).toEqual({ p: '2026-09', s: null, estado_admin: 'cancelado' });
  });

  it('una carrera de dos anulaciones del mismo ticket: una aplica y la otra es 422 TICKET_NO_ANULABLE; el TAG vuelve suspendido una sola vez', async () => {
    await estado('10000003', '2026-08-01', '2026-10-01');
    const t = await reanudarTag('10000003', e.ids.titulares.ana, '2026-11', 2);
    const [x, y] = await Promise.all([anular('admin.demo', t.body.id), anular('admin.demo', t.body.id)]);
    expect([x.status, y.status].sort()).toEqual([201, 422]);
    expect([x, y].find((q) => q.status === 422)?.body.codigo).toBe('TICKET_NO_ANULABLE');
    expect(await fila('10000003')).toEqual({ p: '2026-08', s: '2026-10', estado_admin: 'activo' });
    expect((await bitacora(tag('10000003'), 'suspender')).filter((b) => b.motivo === `Se anuló el ticket ${t.body.folio}`)).toHaveLength(1);
  });
});

describe('anular con una suspensión más nueva que el ticket (spec 036)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  let n = 0;
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'caja.norte', 'caja.sur']);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
  });
  afterAll(async () => {
    await db.end();
    await e.cerrar();
  });
  const tag = (numero: string) => e.ids.tags[`norte:${numero}`];
  const fila = async () => (await db.query("SELECT to_char(pagado_hasta, 'YYYY-MM') AS p, to_char(suspendido_desde, 'YYYY-MM') AS s, estado_admin FROM tags WHERE id = $1", [tag('10000003')])).rows[0];
  const suspendido = (p: string, s: string) => db.query("UPDATE tags SET pagado_hasta = $2, suspendido_desde = $3, reanudado_periodo = NULL, estado_admin = 'activo' WHERE id = $1", [tag('10000003'), p, s]);
  const reactivar = async (desde: string, meses: number) => {
    const r = await e.api('caja.norte').post(`${V}/tickets`, {
      metodo: 'efectivo', titularId: e.ids.titulares.ana, renglones: [{ tagId: tag('10000003'), esquema: 'mensual', desde, meses, reanudar: { motivo: 'Regresó' } }], totalEsperadoCentavos: meses * MES,
    }).set('Idempotency-Key', `anul-s-${++n}`);
    expect(r.status).toBe(201);
    return r.body as { id: string; folio: number };
  };
  const anular = (u: string, id: string) => e.api(u).post(`${V}/tickets/${id}/solicitar-anulacion`, { motivo: 'Cobro por error', devolucion: { montoCentavos: 0 } });

  it.each([['en el mismo mes', '2026-12'], ['meses después', '2027-03']])('el TAG se volvió a suspender %s: anular no pisa la suspensión nueva, solo regresa el pagado hasta de antes de cobrar', async (_, s1) => {
    await suspendido('2026-08-01', '2026-10-01');
    const t = await reactivar('2026-11', 2);
    await db.query('UPDATE tags SET suspendido_desde = $2 WHERE id = $1', [tag('10000003'), `${s1}-01`]);
    const previa = await e.api('caja.norte').get(`${V}/tickets/${t.id}/regresos`);
    expect([previa.status, previa.body.regresos[0].suspendidoDesde, previa.body.regresos[0].pagadoHasta]).toEqual([200, null, '2026-10']);
    expect((await anular('admin.demo', t.id)).status).toBe(201);
    expect(await fila()).toEqual({ p: '2026-10', s: s1, estado_admin: 'activo' });
    const log = (await db.query("SELECT accion FROM bitacora WHERE entidad_id = $1 AND accion IN ('suspender', 'regresar_pagado_hasta') ORDER BY id DESC LIMIT 1", [tag('10000003')])).rows[0];
    expect(log.accion).toBe('regresar_pagado_hasta');
  });

  it('dos reactivaciones anuladas en orden, la nueva y luego la vieja: la nueva devuelve la suspensión que la precedía y la vieja ya no la pisa', async () => {
    await suspendido('2026-08-01', '2026-10-01');
    const r1 = await reactivar('2026-11', 2); // pagado hasta dic
    await db.query("UPDATE tags SET suspendido_desde = '2026-11-01' WHERE id = $1", [tag('10000003')]);
    const r2 = await reactivar('2026-12', 1); // suspendido en nov con P = dic: P' = nov y cobra dic; vuelve a dic
    const nueva = await anular('admin.demo', r2.id);
    expect([nueva.status, nueva.body.regresos[0].suspendidoDesde]).toEqual([201, '2026-11']);
    expect(await fila()).toEqual({ p: '2026-12', s: '2026-11', estado_admin: 'activo' });
    const vieja = await anular('admin.demo', r1.id);
    expect([vieja.status, vieja.body.regresos[0].suspendidoDesde]).toEqual([201, null]);
    expect(await fila()).toEqual({ p: '2026-10', s: '2026-11', estado_admin: 'activo' });
  });

  it('el cajero lee el efecto (200) y un usuario de otra privada no ve el ticket (404)', async () => {
    await suspendido('2026-08-01', '2026-10-01');
    const t = await reactivar('2026-11', 2);
    expect((await e.api('caja.norte').get(`${V}/tickets/${t.id}/regresos`)).status).toBe(200);
    expect((await e.api('caja.sur').get(`${V}/tickets/${t.id}/regresos`)).status).toBe(404);
  });
});

describe('anular un ticket que reactivó: casa (spec 036 T3)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'caja.norte']);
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

  it('anular la cuota que reactivó la casa: la casa y sus TAGs cubiertos vuelven suspendidos con su pagado hasta; `regresoCasa` y bitácora `suspender`', async () => {
    const clave = 'UNO-B-204';
    const ids = [e.ids.tags['norte:10000003'], e.ids.tags['norte:10000004']];
    await db.query("UPDATE unidades SET pagado_hasta = '2026-08-01', suspendida_desde = '2026-10-01', reanudada_periodo = NULL WHERE clave = $1", [clave]);
    await db.query("UPDATE tags SET pagado_hasta = '2026-08-01', suspendido_desde = '2026-10-01', reanudado_periodo = NULL WHERE id = ANY ($1)", [ids]);
    const unidad = (await db.query('SELECT id FROM unidades WHERE clave = $1', [clave])).rows[0].id as string;
    const t = await e.api('caja.norte').post(`${V}/tickets`, {
      metodo: 'efectivo', titularId: e.ids.titulares.ana, renglones: [], cuotaCasa: { desde: '2026-11', meses: 2, reanudar: { motivo: 'Regresó la familia' } }, totalEsperadoCentavos: 2 * CUOTA,
    }).set('Idempotency-Key', 'anul-casa-1');
    expect(t.status).toBe(201);
    const estadoTags = async () => (await db.query("SELECT to_char(pagado_hasta, 'YYYY-MM') AS p, to_char(suspendido_desde, 'YYYY-MM') AS s FROM tags WHERE id = ANY ($1) ORDER BY numero", [ids])).rows;
    const casa = async () => (await db.query("SELECT to_char(pagado_hasta, 'YYYY-MM') AS p, to_char(suspendida_desde, 'YYYY-MM') AS s FROM unidades WHERE id = $1", [unidad])).rows[0];
    expect([await casa(), await estadoTags()]).toEqual([{ p: '2026-12', s: null }, [{ p: '2026-12', s: null }, { p: '2026-12', s: null }]]);
    const previa = await e.api('admin.demo').get(`${V}/tickets/${t.body.id}/regresos`);
    expect([previa.status, previa.body.regresoCasa]).toEqual([200, { unidadId: unidad, clave, pagadoHasta: '2026-08', suspendidoDesde: '2026-10' }]);
    expect(previa.body.regresos.map((r: { suspendidoDesde: string; pagadoHasta: string }) => [r.suspendidoDesde, r.pagadoHasta])).toEqual([['2026-10', '2026-08'], ['2026-10', '2026-08']]);
    const r = await e.api('admin.demo').post(`${V}/tickets/${t.body.id}/solicitar-anulacion`, { motivo: 'Cobro por error', devolucion: { montoCentavos: 0 } });
    expect([r.status, r.body.estado, r.body.regresoCasa]).toEqual([201, 'aprobada', previa.body.regresoCasa]);
    expect([await casa(), await estadoTags()]).toEqual([{ p: '2026-08', s: '2026-10' }, [{ p: '2026-08', s: '2026-10' }, { p: '2026-08', s: '2026-10' }]]);
    const log = (await db.query("SELECT entidad, motivo FROM bitacora WHERE accion = 'suspender' AND (entidad_id = $1 OR entidad_id = ANY ($2)) ORDER BY id", [unidad, ids])).rows;
    expect(log.filter((b: { motivo: string }) => b.motivo === `Se anuló el ticket ${t.body.folio}`).map((b: { entidad: string }) => b.entidad).sort()).toEqual(['tag', 'tag', 'unidad']);
  });

  it('la casa se volvió a suspender después del cobro: anular no pisa la suspensión nueva y regresa el pagado hasta de antes de cobrar', async () => {
    const clave = 'UNO-B-204';
    const ids = [e.ids.tags['norte:10000003'], e.ids.tags['norte:10000004']];
    await db.query("UPDATE unidades SET pagado_hasta = '2026-08-01', suspendida_desde = '2026-10-01', reanudada_periodo = NULL WHERE clave = $1", [clave]);
    await db.query("UPDATE tags SET pagado_hasta = '2026-08-01', suspendido_desde = '2026-10-01', reanudado_periodo = NULL WHERE id = ANY ($1)", [ids]);
    const t = await e.api('caja.norte').post(`${V}/tickets`, {
      metodo: 'efectivo', titularId: e.ids.titulares.ana, renglones: [], cuotaCasa: { desde: '2026-11', meses: 2, reanudar: { motivo: 'Regresó' } }, totalEsperadoCentavos: 2 * CUOTA,
    }).set('Idempotency-Key', 'anul-casa-3');
    expect(t.status).toBe(201);
    await db.query("UPDATE unidades SET suspendida_desde = '2027-02-01' WHERE clave = $1", [clave]);
    await db.query("UPDATE tags SET suspendido_desde = '2027-02-01' WHERE id = ANY ($1)", [ids]);
    const previa = await e.api('admin.demo').get(`${V}/tickets/${t.body.id}/regresos`);
    expect([previa.body.regresoCasa.suspendidoDesde, previa.body.regresoCasa.pagadoHasta]).toEqual([null, '2026-10']);
    expect((await e.api('admin.demo').post(`${V}/tickets/${t.body.id}/solicitar-anulacion`, { motivo: 'x', devolucion: { montoCentavos: 0 } })).status).toBe(201);
    expect((await db.query("SELECT to_char(pagado_hasta, 'YYYY-MM') AS p, to_char(suspendida_desde, 'YYYY-MM') AS s FROM unidades WHERE clave = $1", [clave])).rows[0]).toEqual({ p: '2026-10', s: '2027-02' });
    expect((await db.query("SELECT to_char(pagado_hasta, 'YYYY-MM') AS p, to_char(suspendido_desde, 'YYYY-MM') AS s FROM tags WHERE id = ANY ($1) ORDER BY numero", [ids])).rows).toEqual([{ p: '2026-10', s: '2027-02' }, { p: '2026-10', s: '2027-02' }]);
  });

  it('un ticket sin cuota: `regresoCasa` es null', async () => {
    await e.api('admin.demo').patch(`${V}/configuracion`, { modalidadCobro: 'por_tag' });
    const t = await e.api('caja.norte').post(`${V}/tickets`, {
      metodo: 'efectivo', titularId: e.ids.titulares.maria, renglones: [{ tagId: e.ids.tags['norte:10000001'], esquema: 'mensual', desde: '2026-12', meses: 1 }], totalEsperadoCentavos: MES,
    }).set('Idempotency-Key', 'anul-casa-2');
    expect(t.status).toBe(201);
    const previa = await e.api('admin.demo').get(`${V}/tickets/${t.body.id}/regresos`);
    expect([previa.status, previa.body.regresoCasa]).toEqual([200, null]);
  });
});
