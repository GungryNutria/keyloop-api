import { Client } from 'pg';
import { escenarioHttp } from './arnes';

/**
 * Reanudar sin cobrar cuando el mes en curso ya está pagado (spec 036, M1; decisiones del Chief: lo pagado por adelantado se pierde y el cajero
 * también reanuda). Hoy 2026-12-05 (H = 2026-12), mensualidad $90.00, cuota por casa $250.00. La regla es una sola (`pagadoAlReanudar`):
 * no escolar, H = S0 y P ≥ S0 ⇒ sin ticket y P' = S0; en cualquier otro caso se cobra como hasta ahora. Los casos de la tabla del T-0 están
 * en `src/core/suspendido.spec.ts`; aquí van las rutas, los candados, la bitácora y el cobro. No se leen solicitudes ni reembolsos.
 */
const V = '/api/v1';
const MES = 9000;

type Fila = { p: string | null; s: string | null; estado_admin: string };

describe('reanudar sin cobrar: TAG (spec 036 M1, privada por TAG)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  let n = 0;
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte', 'caja2.norte']);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
  });
  afterAll(async () => {
    await db.end();
    await e.cerrar();
  });

  const tag = (numero: string) => e.ids.tags[`norte:${numero}`];
  const fila = async (numero: string) =>
    (await db.query("SELECT to_char(pagado_hasta, 'YYYY-MM') AS p, to_char(suspendido_desde, 'YYYY-MM') AS s, estado_admin FROM tags WHERE id = $1", [tag(numero)])).rows[0] as Fila;
  const poner = (numero: string, p: string | null, s: string | null) =>
    db.query("UPDATE tags SET pagado_hasta = $2, suspendido_desde = $3, reanudado_periodo = NULL, estado_admin = 'activo' WHERE id = $1", [tag(numero), p, s]);
  const bitacora = async (numero: string, accion = 'reanudar') =>
    (await db.query('SELECT antes, despues, motivo FROM bitacora WHERE entidad_id = $1 AND accion = $2 ORDER BY id', [tag(numero), accion])).rows as { antes: Record<string, unknown>; despues: Record<string, unknown>; motivo: string }[];
  const tickets = async () => Number((await db.query('SELECT count(*) AS n FROM tickets')).rows[0].n);
  const reanudar = (u: string, numero: string, motivo: string | null = 'Regresó') => e.api(u).post(`${V}/tags/${tag(numero)}/reanudar`, motivo === null ? {} : { motivo });
  const ficha = async (titular: string, numero: string) =>
    (await e.api('super.norte').get(`${V}/titulares/${titular}`)).body.tags.find((t: { numero: string }) => t.numero === numero);
  const cobrar = (u: string, b: object, total: number) => e.api(u).post(`${V}/tickets`, { metodo: 'efectivo', totalEsperadoCentavos: total, ...b }).set('Idempotency-Key', `mes-pagado-${++n}`);
  const anular = (u: string, id: string) => e.api(u).post(`${V}/tickets/${id}/solicitar-anulacion`, { motivo: 'Cobro por error', devolucion: { montoCentavos: 0 } });

  it('AC-2 y AC-4: pagó dic, suspendido en dic, regresa en dic: la ficha lo avisa, el cajero lo reanuda sin ticket, queda pagado hasta dic y con una entrada en la bitácora', async () => {
    await poner('10000003', '2026-12-01', '2026-12-01');
    expect((await ficha(e.ids.titulares.ana, '10000003')).suspendido).toMatchObject({ desde: '2026-12', pagadoHasta: '2026-12', pagadoAlReanudar: '2026-12' });
    const antes = await tickets();
    const antesBit = (await bitacora('10000003')).length;
    const r = await reanudar('caja.norte', '10000003');
    expect([r.status, r.body.pagadoHasta, r.body.suspendido]).toEqual([200, '2026-12', null]);
    expect(await fila('10000003')).toEqual({ p: '2026-12', s: null, estado_admin: 'activo' });
    expect(await tickets()).toBe(antes);
    const log = await bitacora('10000003');
    expect(log).toHaveLength(antesBit + 1);
    expect(log.at(-1)).toEqual({ antes: { suspendidoDesde: '2026-12', pagadoHasta: '2026-12' }, despues: { suspendidoDesde: null, pagadoHasta: '2026-12', causa: 'mes_pagado' }, motivo: 'Regresó' });
    // De vuelta en el padrón: el historial dice «reanudado sin cobro» y la ficha ya no trae `suspendido`.
    expect((await ficha(e.ids.titulares.ana, '10000003')).suspendido).toBeNull();
  });

  it('AC-3: lo pagado por adelantado se pierde (P = nov 2027, S0 = dic): P\' = dic y la ficha avisa el pagado actual; sin reembolso de por medio, el mes siguiente se cobra', async () => {
    await poner('10000003', '2027-11-01', '2026-12-01');
    expect((await ficha(e.ids.titulares.ana, '10000003')).suspendido).toMatchObject({ pagadoHasta: '2027-11', pagadoAlReanudar: '2026-12' });
    expect((await reanudar('caja.norte', '10000003')).status).toBe(200);
    expect(await fila('10000003')).toEqual({ p: '2026-12', s: null, estado_admin: 'activo' });
    // enero se cobra: la propuesta lo trae desde 2027-01
    const prop = (await e.api('super.norte').get(`${V}/cobro/propuesta?titularId=${e.ids.titulares.ana}`)).body;
    expect(prop.renglones.find((r: { numero: string }) => r.numero === '10000003')?.desdeMes).toBe('2027-01');
  });

  it('motivo obligatorio (422 MOTIVO_REQUERIDO, sin escribir); un TAG no suspendido es 409 YA_REANUDADO; uno que no existe, 404', async () => {
    await poner('10000003', '2026-12-01', '2026-12-01');
    for (const motivo of [null, '   ']) {
      const r = await reanudar('caja.norte', '10000003', motivo);
      expect([r.status, r.body.codigo]).toEqual([422, 'MOTIVO_REQUERIDO']);
    }
    expect((await fila('10000003')).s).toBe('2026-12');
    expect((await reanudar('caja.norte', '10000003')).status).toBe(200);
    const otra = await reanudar('caja.norte', '10000003');
    expect([otra.status, otra.body.codigo, otra.body.mensaje]).toEqual([409, 'YA_REANUDADO', 'El TAG 10000003 ya se había reactivado.']);
    expect((await e.api('caja.norte').post(`${V}/tags/00000000-0000-4000-8000-000000000001/reanudar`, { motivo: 'x' })).status).toBe(404);
  });

  it('AC-5: dos reanudaciones simultáneas: una entrada en la bitácora, un 200 y un 409 YA_REANUDADO', async () => {
    await poner('10000003', '2026-12-01', '2026-12-01');
    const antes = (await bitacora('10000003')).length;
    const rs = await Promise.all([reanudar('caja.norte', '10000003'), reanudar('caja2.norte', '10000003')]);
    expect(rs.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(rs.find((r) => r.status === 409)?.body.codigo).toBe('YA_REANUDADO');
    expect((await bitacora('10000003')).length).toBe(antes + 1);
    expect(await fila('10000003')).toEqual({ p: '2026-12', s: null, estado_admin: 'activo' });
  });

  it('no está cubierto (debía dic al suspender: P = nov): 422 REANUDAR_AL_COBRAR y no escribe; el ticket que reactiva sí lo cobra', async () => {
    await poner('10000003', '2026-11-01', '2026-12-01');
    const r = await reanudar('caja.norte', '10000003');
    expect([r.status, r.body.codigo]).toEqual([422, 'REANUDAR_AL_COBRAR']);
    expect(await fila('10000003')).toEqual({ p: '2026-11', s: '2026-12', estado_admin: 'activo' });
    const prop = (await e.api('super.norte').get(`${V}/cobro/propuesta?titularId=${e.ids.titulares.ana}&reanudarTagId=${tag('10000003')}`)).body;
    expect(prop.renglones.find((x: { tagId: string }) => x.tagId === tag('10000003'))).toMatchObject({ desdeMes: '2026-12', meses: 1 });
    const t = await cobrar('caja.norte', { titularId: e.ids.titulares.ana, renglones: [{ tagId: tag('10000003'), esquema: 'mensual', desde: '2026-12', meses: 1, reanudar: { motivo: 'Regresó' } }] }, MES);
    expect(t.status).toBe(201);
    expect(await fila('10000003')).toEqual({ p: '2026-12', s: null, estado_admin: 'activo' });
  });

  it('AC-8: la propuesta ignora `reanudarTagId` de un TAG cubierto (reanuda nulo, sin renglón); el ticket y la vista previa con `reanudar` son 422 REANUDAR_SIN_COBRAR y no escriben', async () => {
    await poner('10000003', '2026-12-01', '2026-12-01');
    const prop = (await e.api('super.norte').get(`${V}/cobro/propuesta?titularId=${e.ids.titulares.ana}&reanudarTagId=${tag('10000003')}`)).body;
    expect(prop.reanuda ?? null).toBeNull();
    expect(prop.renglones.map((r: { tagId: string }) => r.tagId)).not.toContain(tag('10000003'));
    expect(prop.avisos).toContainEqual({ tagId: tag('10000003'), numero: '10000003', motivo: 'SUSPENDIDO' });
    const cuerpo = { titularId: e.ids.titulares.ana, renglones: [{ tagId: tag('10000003'), esquema: 'mensual', desde: '2026-12', meses: 1, reanudar: { motivo: 'Regresó' } }] };
    const antes = await tickets();
    const previa = await e.api('caja.norte').post(`${V}/cobro/vista-previa`, { metodo: 'efectivo', ...cuerpo });
    expect([previa.status, previa.body.codigo, previa.body.mensaje]).toEqual([422, 'REANUDAR_SIN_COBRAR', 'El TAG 10000003 ya tiene pagado dic 2026: reanúdalo desde su ficha, sin cobrar.']);
    const t = await cobrar('caja.norte', cuerpo, MES);
    expect([t.status, t.body.codigo]).toEqual([422, 'REANUDAR_SIN_COBRAR']);
    expect(await tickets()).toBe(antes);
    expect(await fila('10000003')).toEqual({ p: '2026-12', s: '2026-12', estado_admin: 'activo' });
  });

  it('AC-9: el ticket que pagó el mes se anula después de reanudar sin cobrar: el TAG sigue activo, vuelve al pagado anterior y no se suspende otra vez', async () => {
    await poner('10000003', '2026-11-01', null);
    const t = await cobrar('caja.norte', { titularId: e.ids.titulares.ana, renglones: [{ tagId: tag('10000003'), esquema: 'mensual', desde: '2026-12', meses: 1 }] }, MES);
    expect(t.status).toBe(201);
    await db.query("UPDATE tags SET suspendido_desde = '2026-12-01' WHERE id = $1", [tag('10000003')]);
    expect((await reanudar('caja.norte', '10000003')).status).toBe(200);
    const r = await anular('admin.demo', t.body.id);
    expect([r.status, r.body.estado]).toEqual([201, 'aprobada']);
    expect(await fila('10000003')).toEqual({ p: '2026-11', s: null, estado_admin: 'activo' });
  });

  it.each([
    ['reanudar y después anular', true],
    ['anular y después reanudar', false],
  ])('AC-6: anular el ticket del mes y reanudar a la vez (%s): nunca queda activo y pagado con el ticket anulado', async (_n, reanudaPrimero) => {
    await poner('10000003', '2026-11-01', null);
    const t = await cobrar('caja.norte', { titularId: e.ids.titulares.ana, renglones: [{ tagId: tag('10000003'), esquema: 'mensual', desde: '2026-12', meses: 1 }] }, MES);
    expect(t.status).toBe(201);
    await db.query("UPDATE tags SET suspendido_desde = '2026-12-01' WHERE id = $1", [tag('10000003')]);
    const peticiones = [() => reanudar('caja.norte', '10000003'), () => anular('admin.demo', t.body.id)];
    const rs = await Promise.all((reanudaPrimero ? peticiones : [...peticiones].reverse()).map((f) => f()));
    for (const r of rs) expect([200, 201, 409, 422]).toContain(r.status);
    const anulado = (await db.query('SELECT estado FROM tickets WHERE id = $1', [t.body.id])).rows[0].estado === 'anulado';
    const f = await fila('10000003');
    expect(anulado).toBe(true);
    // Con el ticket anulado, el mes ya no está pagado: o volvió a nov (activo o suspendido), nunca dic activo.
    expect(f.p).toBe('2026-11');
    expect(f.estado_admin).toBe('activo');
    for (const r of rs.filter((x) => x.status === 422)) expect(r.body.codigo).toBe('REANUDAR_AL_COBRAR');
  });

  it('AC-7: escolar cubierto: 422 REANUDAR_AL_COBRAR (se cobra el ciclo); con la regla de siempre', async () => {
    const privada = e.ids.privadas.norte;
    const id = '00000000-0000-4000-8000-0000000036e1';
    await db.query("INSERT INTO titulares (id, empresa_id, privada_id, tipo, nombre, busqueda, celular, puesto) VALUES ($1, $2, $3, 'escolar', 'Prueba escolar', 'prueba escolar', '8710000071', 'padre de familia')", [id, e.ids.empresas.innovaccess, privada]);
    await db.query("INSERT INTO tags (id, empresa_id, privada_id, numero, titular_id, pagado_hasta, suspendido_desde) VALUES (gen_random_uuid(), $1, $2, '20000036', $3, '2027-07-01', '2026-12-01')", [e.ids.empresas.innovaccess, privada, id]);
    const t = (await db.query("SELECT id FROM tags WHERE numero = '20000036'")).rows[0].id as string;
    const r = await e.api('super.norte').post(`${V}/tags/${t}/reanudar`, { motivo: 'Regresó' });
    expect([r.status, r.body.codigo]).toEqual([422, 'REANUDAR_AL_COBRAR']);
    const f = (await db.query("SELECT to_char(pagado_hasta, 'YYYY-MM') AS p, to_char(suspendido_desde, 'YYYY-MM') AS s FROM tags WHERE id = $1", [t])).rows[0];
    expect(f).toEqual({ p: '2027-07', s: '2026-12' });
  });

  it('AC-11: cancelar un suspendido cubierto no pierde el mes pagado: P\' = S0 y al reactivarlo no se cobra otra vez dic', async () => {
    await poner('10000003', '2026-12-01', '2026-12-01');
    const c = await e.api('super.norte').post(`${V}/tags/${tag('10000003')}/estado`, { accion: 'cancelar', motivo: 'Se fue' });
    expect([c.status, c.body.estadoAdmin, c.body.pagadoHasta]).toEqual([200, 'cancelado', '2026-12']);
    expect((await bitacora('10000003')).at(-1)).toMatchObject({ despues: { pagadoHasta: '2026-12', causa: 'mes_pagado' }, motivo: 'Cancelación: Se fue' });
    const r = await e.api('super.norte').post(`${V}/tags/${tag('10000003')}/estado`, { accion: 'reactivar', motivo: 'Volvió' });
    expect([r.status, r.body.estadoAdmin, r.body.pagadoHasta]).toEqual([200, 'activo', '2026-12']);
    const prop = (await e.api('super.norte').get(`${V}/cobro/propuesta?titularId=${e.ids.titulares.ana}`)).body;
    expect(prop.renglones.find((x: { numero: string }) => x.numero === '10000003')?.desdeMes ?? '2027-01').toBe('2027-01');
  });

  it('AC-10: TAG sin cobro suspendido y no cubierto (P < S0): el cajero recibe 403 sin escribir nada; el supervisor lo reanuda (200)', async () => {
    await poner('10000003', '2026-11-01', '2026-12-01');
    await db.query('UPDATE tags SET sin_cobro = true WHERE id = $1', [tag('10000003')]);
    try {
      const antes = (await bitacora('10000003')).length;
      const c = await reanudar('caja.norte', '10000003');
      expect(c.status).toBe(403);
      expect(await fila('10000003')).toEqual({ p: '2026-11', s: '2026-12', estado_admin: 'activo' });
      expect((await bitacora('10000003')).length).toBe(antes);
      expect((await reanudar('super.norte', '10000003')).status).toBe(200);
    } finally {
      await db.query('UPDATE tags SET sin_cobro = false WHERE id = $1', [tag('10000003')]);
    }
  });

  it('AC-10: la ruta nueva la usan los tres roles; por `/estado` el cajero sigue en 403', async () => {
    for (const u of ['caja.norte', 'super.norte', 'admin.demo']) {
      await poner('10000003', '2026-12-01', '2026-12-01');
      expect([u, (await reanudar(u, '10000003')).status]).toEqual([u, 200]);
    }
    await poner('10000003', '2026-12-01', '2026-12-01');
    expect((await e.api('caja.norte').post(`${V}/tags/${tag('10000003')}/estado`, { accion: 'reanudar', motivo: 'x' })).status).toBe(403);
  });

  // Spec 039 (B): al anular, el pagado hasta nunca sube. Pagado a dic; el ticket 1 paga ene-feb de 2027 y el 2 mar-abr; se suspende en dic
  // (P = abr) y se reanuda en dic por mes pagado (pierde lo adelantado: P' = dic). El `pagado_hasta_anterior` del ticket 2 (feb) ya no es cierto.
  const adelantados = async () => {
    await poner('10000003', '2026-12-01', null);
    const titularId = e.ids.titulares.ana;
    const t1 = await cobrar('caja.norte', { titularId, renglones: [{ tagId: tag('10000003'), esquema: 'mensual', desde: '2027-01', meses: 2 }] }, 2 * MES);
    const t2 = await cobrar('caja.norte', { titularId, renglones: [{ tagId: tag('10000003'), esquema: 'mensual', desde: '2027-03', meses: 2 }] }, 2 * MES);
    expect([t1.status, t2.status]).toEqual([201, 201]);
    expect((await fila('10000003')).p).toBe('2027-04');
    await db.query("UPDATE tags SET suspendido_desde = '2026-12-01' WHERE id = $1", [tag('10000003')]);
    expect((await reanudar('caja.norte', '10000003')).status).toBe(200);
    expect(await fila('10000003')).toEqual({ p: '2026-12', s: null, estado_admin: 'activo' });
    return { t1: t1.body as { id: string; folio: number }, t2: t2.body as { id: string; folio: number } };
  };
  const regresaPagado = async (numero: string) => (await bitacora(numero, 'regresar_pagado_hasta')).length;

  it('B1 y B3: reanudó en dic y se anula el ticket 2 (mar-abr): sigue en dic, la vista previa lo dice y no hay entrada `regresar_pagado_hasta`; anular el ticket 1 antes que el 2 es 409', async () => {
    const { t1, t2 } = await adelantados();
    const inverso = await anular('admin.demo', t1.id);
    expect([inverso.status, inverso.body.codigo, inverso.body.detalles?.folioPosterior]).toEqual([409, 'ANULAR_POSTERIOR_PRIMERO', t2.folio]);
    const previa = await e.api('admin.demo').get(`${V}/tickets/${t2.id}/regresos`);
    expect([previa.status, previa.body.regresos.map((r: { pagadoHasta: string | null }) => r.pagadoHasta)]).toEqual([200, ['2026-12']]);
    const antes = await regresaPagado('10000003');
    const r = await anular('admin.demo', t2.id);
    expect([r.status, r.body.estado, r.body.regresos[0].pagadoHasta]).toEqual([201, 'aprobada', '2026-12']);
    expect(await fila('10000003')).toEqual({ p: '2026-12', s: null, estado_admin: 'activo' });
    expect(await regresaPagado('10000003')).toBe(antes);
    // Luego el ticket 1: tampoco sube (su anterior era dic y el actual es dic).
    expect((await anular('admin.demo', t1.id)).status).toBe(201);
    expect(await fila('10000003')).toEqual({ p: '2026-12', s: null, estado_admin: 'activo' });
  });

  it('B4: tras reanudar en dic se cobra el ticket 3 (ene); anular el ticket 2 deja ene, no feb', async () => {
    const { t2 } = await adelantados();
    const t3 = await cobrar('caja.norte', { titularId: e.ids.titulares.ana, renglones: [{ tagId: tag('10000003'), esquema: 'mensual', desde: '2027-01', meses: 1 }] }, MES);
    expect(t3.status).toBe(201);
    expect((await anular('admin.demo', t2.id)).status).toBe(201);
    expect(await fila('10000003')).toEqual({ p: '2027-01', s: null, estado_admin: 'activo' });
  });

  it('supervisor + TAG suspendido y cubierto + POST /tags/:id/estado (reanudar): exige motivo, deja `causa: mes_pagado` y pierde lo adelantado', async () => {
    await poner('10000003', '2027-02-01', '2026-12-01');
    const sinMotivo = await e.api('super.norte').post(`${V}/tags/${tag('10000003')}/estado`, { accion: 'reanudar' });
    expect([sinMotivo.status, sinMotivo.body.codigo]).toEqual([422, 'MOTIVO_REQUERIDO']);
    expect(await fila('10000003')).toEqual({ p: '2027-02', s: '2026-12', estado_admin: 'activo' });
    const r = await e.api('super.norte').post(`${V}/tags/${tag('10000003')}/estado`, { accion: 'reanudar', motivo: 'Volvió' });
    expect([r.status, r.body.pagadoHasta]).toEqual([200, '2026-12']);
    expect(await fila('10000003')).toEqual({ p: '2026-12', s: null, estado_admin: 'activo' });
    expect((await bitacora('10000003')).at(-1)).toEqual({ antes: { suspendidoDesde: '2026-12', pagadoHasta: '2027-02' }, despues: { suspendidoDesde: null, pagadoHasta: '2026-12', causa: 'mes_pagado' }, motivo: 'Volvió' });
  });

  it('otro mes que S0 (suspendido en nov, hoy dic): sin `pagadoAlReanudar` y se cobra', async () => {
    // El mes que cambia con el diálogo abierto: la regla se recalcula con H en cada petición, no se congela en la ficha.
    await poner('10000003', '2026-12-01', '2026-11-01');
    const f = await ficha(e.ids.titulares.ana, '10000003');
    expect(f.suspendido.pagadoAlReanudar).toBeNull();
    const r = await reanudar('caja.norte', '10000003');
    expect([r.status, r.body.codigo]).toEqual([422, 'REANUDAR_AL_COBRAR']);
  });
});

describe('reanudar sin cobrar: tarifa $0 (spec 036 M1, AC-10)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte']);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
    const t = await e.api('admin.demo').post(`${V}/tarifas`, {
      mensualResidente: 0, mensualProveedor: 11500, mensualPersonalEspecial: 0, cicloEscolar: 20000, nuevoTag: 20000, reposicion: 15000, portaTag: 3000, ivaBp: 1600,
    });
    expect(t.status).toBe(201);
  });
  afterAll(async () => {
    await db.end();
    await e.cerrar();
  });

  it('con tarifa $0 reanudar no genera cobro: el administrador y el supervisor lo hacen; el cajero recibe 403 y no escribe', async () => {
    const id = e.ids.tags['norte:10000003'];
    const poner = () => db.query("UPDATE tags SET pagado_hasta = '2026-11-01', suspendido_desde = '2026-12-01', reanudado_periodo = NULL WHERE id = $1", [id]);
    await poner();
    const c = await e.api('caja.norte').post(`${V}/tags/${id}/reanudar`, { motivo: 'Regresó' });
    expect([c.status]).toEqual([403]);
    expect((await db.query('SELECT suspendido_desde FROM tags WHERE id = $1', [id])).rows[0].suspendido_desde).not.toBeNull();
    expect((await e.api('super.norte').post(`${V}/tags/${id}/reanudar`, { motivo: 'Regresó' })).status).toBe(200);
  });
});

describe('reanudar sin cobrar: casa (spec 036 M1, privada por casa)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  let casa = '';
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte']);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
    const t = await e.api('admin.demo').post(`${V}/tarifas`, {
      mensualResidente: 9000, mensualProveedor: 11500, mensualPersonalEspecial: 0, cicloEscolar: 20000, nuevoTag: 20000, reposicion: 15000, portaTag: 3000,
      ivaBp: 1600, mensualUnidad: 25000,
    });
    expect(t.status).toBe(201);
    expect((await e.api('admin.demo').patch(`${V}/configuracion`, { modalidadCobro: 'por_unidad' })).status).toBe(200);
    casa = (await db.query("SELECT id FROM unidades WHERE clave = 'UNO-A-101'")).rows[0].id;
  });
  afterAll(async () => {
    await db.end();
    await e.cerrar();
  });

  const poner = async (p: string, s: string | null) => {
    await db.query('UPDATE unidades SET pagado_hasta = $2, suspendida_desde = $3 WHERE id = $1', [casa, p, s]);
    await db.query("UPDATE tags SET pagado_hasta = $2, suspendido_desde = $3, reanudado_periodo = NULL WHERE id = ANY($1::uuid[])", [[e.ids.tags['norte:10000001'], e.ids.tags['norte:10000002']], p, s]);
  };
  const filas = async () =>
    (await db.query(`SELECT numero, to_char(pagado_hasta, 'YYYY-MM') AS p, to_char(suspendido_desde, 'YYYY-MM') AS s FROM tags WHERE privada_id = '${e.ids.privadas.norte}' AND numero IN ('10000001', '10000002') ORDER BY numero`)).rows;
  const unidad = async () => (await db.query("SELECT to_char(pagado_hasta, 'YYYY-MM') AS p, to_char(suspendida_desde, 'YYYY-MM') AS s FROM unidades WHERE id = $1", [casa])).rows[0];

  it('la casa pagada en dic y suspendida en dic se reanuda sin ticket: P\' = dic en la unidad y en sus TAGs, y la bitácora de la unidad y de cada TAG lleva `mes_pagado`; otra vez, 409', async () => {
    await poner('2026-12-01', '2026-12-01');
    const ficha = (await e.api('super.norte').get(`${V}/unidades/${casa}`)).body;
    expect(ficha.casa.suspendido).toMatchObject({ pagadoAlReanudar: '2026-12' });
    const antes = Number((await db.query('SELECT count(*) AS n FROM tickets')).rows[0].n);
    const r = await e.api('caja.norte').post(`${V}/unidades/${casa}/reanudar`, { motivo: 'Terminó la obra' });
    expect(r.status).toBe(200);
    expect(await unidad()).toEqual({ p: '2026-12', s: null });
    expect(await filas()).toEqual([{ numero: '10000001', p: '2026-12', s: null }, { numero: '10000002', p: '2026-12', s: null }]);
    expect(Number((await db.query('SELECT count(*) AS n FROM tickets')).rows[0].n)).toBe(antes);
    const bit = (await db.query("SELECT despues FROM bitacora WHERE entidad = 'unidad' AND entidad_id = $1 AND accion = 'reanudar' ORDER BY id DESC LIMIT 1", [casa])).rows[0];
    expect(bit.despues).toMatchObject({ suspendidaDesde: null, pagadoHasta: '2026-12', causa: 'mes_pagado' });
    for (const numero of ['10000001', '10000002']) {
      const t = (await db.query("SELECT despues FROM bitacora WHERE entidad = 'tag' AND entidad_id = $1 AND accion = 'reanudar' ORDER BY id DESC LIMIT 1", [e.ids.tags[`norte:${numero}`]])).rows[0];
      expect(t.despues).toMatchObject({ suspendidoDesde: null, pagadoHasta: '2026-12', causa: 'mes_pagado', clave: 'UNO-A-101' });
    }
    const otra = await e.api('caja.norte').post(`${V}/unidades/${casa}/reanudar`, { motivo: 'x' });
    expect([otra.status, otra.body.codigo]).toEqual([409, 'YA_REANUDADO']);
  });

  it('B2: la casa reanudó en dic tras pagar ene-feb y mar-abr; anular la cuota 2 deja la casa y sus TAGs en dic y la bitácora de la casa no registra un regreso que no hubo', async () => {
    await poner('2026-12-01', null);
    const cuota = (desde: string, n: string) =>
      e.api('super.norte').post(`${V}/tickets`, { metodo: 'efectivo', titularId: e.ids.titulares.maria, renglones: [], cuotaCasa: { desde, meses: 2 }, totalEsperadoCentavos: 50000 }).set('Idempotency-Key', `mes-pagado-casa-${n}`);
    const t1 = await cuota('2027-01', 'b2a');
    const t2 = await cuota('2027-03', 'b2b');
    expect([t1.status, t2.status]).toEqual([201, 201]);
    expect(await unidad()).toEqual({ p: '2027-04', s: null });
    await db.query("UPDATE unidades SET suspendida_desde = '2026-12-01' WHERE id = $1", [casa]);
    await db.query("UPDATE tags SET suspendido_desde = '2026-12-01' WHERE id = ANY($1::uuid[])", [[e.ids.tags['norte:10000001'], e.ids.tags['norte:10000002']]]);
    expect((await e.api('caja.norte').post(`${V}/unidades/${casa}/reanudar`, { motivo: 'Terminó la obra' })).status).toBe(200);
    expect(await unidad()).toEqual({ p: '2026-12', s: null });
    const regresos = async () => Number((await db.query("SELECT count(*) AS n FROM bitacora WHERE accion = 'regresar_pagado_hasta' AND entidad_id = ANY($1::text[])", [[casa, e.ids.tags['norte:10000001'], e.ids.tags['norte:10000002']]])).rows[0].n);
    const antes = await regresos();
    const previa = await e.api('admin.demo').get(`${V}/tickets/${t2.body.id}/regresos`);
    expect([previa.body.regresoCasa.pagadoHasta, previa.body.regresos.map((r: { pagadoHasta: string }) => r.pagadoHasta)]).toEqual(['2026-12', ['2026-12', '2026-12']]);
    const r = await e.api('admin.demo').post(`${V}/tickets/${t2.body.id}/solicitar-anulacion`, { motivo: 'Cobro por error', devolucion: { montoCentavos: 0 } });
    expect([r.status, r.body.estado, r.body.regresoCasa.pagadoHasta]).toEqual([201, 'aprobada', '2026-12']);
    expect(await unidad()).toEqual({ p: '2026-12', s: null });
    expect(await filas()).toEqual([{ numero: '10000001', p: '2026-12', s: null }, { numero: '10000002', p: '2026-12', s: null }]);
    expect(await regresos()).toBe(antes);
  });

  it('con la casa cubierta, la propuesta ignora `reanudarCasa` y la cuota con `reanudar` es 422 REANUDAR_SIN_COBRAR sin escribir', async () => {
    await poner('2027-02-01', '2026-12-01');
    const prop = (await e.api('super.norte').get(`${V}/cobro/propuesta?titularId=${e.ids.titulares.maria}&reanudarCasa=true`)).body;
    expect(prop.reanudaCasa ?? prop.casa?.reanuda ?? null).toBeNull();
    const cuerpo = { metodo: 'efectivo', titularId: e.ids.titulares.maria, renglones: [], cuotaCasa: { desde: '2026-12', meses: 1, reanudar: { motivo: 'Regresó' } } };
    const t = await e.api('super.norte').post(`${V}/tickets`, { ...cuerpo, totalEsperadoCentavos: 25000 }).set('Idempotency-Key', 'mes-pagado-casa-1');
    expect([t.status, t.body.codigo]).toEqual([422, 'REANUDAR_SIN_COBRAR']);
    expect(await unidad()).toEqual({ p: '2027-02', s: '2026-12' });
    // La casa con P < S0 sigue reanudando al cobrar: el camino directo es 422.
    await poner('2026-11-01', '2026-12-01');
    const d = await e.api('super.norte').post(`${V}/unidades/${casa}/reanudar`, { motivo: 'Regresó' });
    expect([d.status, d.body.codigo]).toEqual([422, 'REANUDAR_AL_COBRAR']);
  });

  it('dos reanudaciones simultáneas de la casa: un 200 y un 409', async () => {
    await poner('2026-12-01', '2026-12-01');
    const rs = await Promise.all([
      e.api('caja.norte').post(`${V}/unidades/${casa}/reanudar`, { motivo: 'A' }),
      e.api('super.norte').post(`${V}/unidades/${casa}/reanudar`, { motivo: 'B' }),
    ]);
    expect(rs.map((r) => r.status).sort()).toEqual([200, 409]);
  });
});
