import { Client } from 'pg';
import { escenarioHttp, conDesde } from './arnes';

/** Una anulación pendiente (sin devolución) de caja.norte, insertada por la base, sobre un ticket que ya tiene otro posterior. */
async function pendientePrevia(e: Awaited<ReturnType<typeof escenarioHttp>>, ticketId: string): Promise<string> {
  const db = new Client({ connectionString: e.base.urlAdmin });
  await db.connect();
  try {
    return (await db.query(
      `INSERT INTO solicitudes (empresa_id, privada_id, tipo, estado, ticket_id, motivo, solicitada_por, registro_dinero_por, devolucion_centavos)
       SELECT empresa_id, privada_id, 'anulacion', 'pendiente', id, 'error de captura', $2, cajero_id, 0 FROM tickets WHERE id = $1 RETURNING id`,
      [ticketId, e.ids.usuarios['caja.norte']],
    )).rows[0].id as string;
  } finally {
    await db.end();
  }
}

describe('anulación con dos personas (AC-16, AC-54, AC-71, AC-72, AC-106, REQ-72, REQ-86)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  const V = '/api/v1';
  let llave = 0;
  const tag = (n: string) => e.ids.tags[`norte:${n}`];
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte', 'caja2.norte', 'caja.sur']);
  });
  afterAll(() => e.cerrar());

  const cobrar = async (u: string, borrador: object, total: number) => {
    const r = await e.api(u).post(`${V}/tickets`, await conDesde(e.api(u), { metodo: 'efectivo', totalEsperadoCentavos: total, ...borrador })).set('Idempotency-Key', `an-${++llave}`);
    expect(r.status).toBe(201);
    return r.body as { id: string; folio: number };
  };
  const maria = () => ({ titularId: e.ids.titulares.maria, renglones: [{ tagId: tag('10000001'), esquema: 'mensual', meses: 1 }, { tagId: tag('10000002'), esquema: 'mensual', meses: 3 }] });
  const solicitar = (u: string, ticket: string, motivo?: string) => e.api(u).post(`${V}/tickets/${ticket}/solicitar-anulacion`, { motivo, devolucion: { montoCentavos: 0 } });
  const aprobar = (u: string, id: string) => e.api(u).post(`${V}/solicitudes/${id}/aprobar`, {});
  const ficha = async (titular: string) => (await e.api('caja.norte').get(`${V}/titulares/${titular}`)).body;

  it('AC-16 y AC-71: caja.norte solicita con motivo; el ticket sigue vigente; super.norte autoriza y los TAGs regresan', async () => {
    const t = await cobrar('caja.norte', maria(), 36000);
    expect(t.folio).toBe(40249);
    const sin = await solicitar('caja.norte', t.id);
    expect([sin.status, sin.body.codigo]).toEqual([422, 'MOTIVO_REQUERIDO']);
    expect((await solicitar('caja.norte', t.id, '   ')).body.codigo).toBe('MOTIVO_REQUERIDO');

    const s = await solicitar('caja.norte', t.id, 'monto equivocado');
    expect(s.status).toBe(201);
    expect(s.body.regresos).toEqual([
      { tagId: tag('10000001'), numero: '10000001', pagadoHasta: '2026-11' },
      { tagId: tag('10000002'), numero: '10000002', pagadoHasta: '2026-09' },
    ].sort((a, b) => a.numero.localeCompare(b.numero)).map((x) => expect.objectContaining(x)));
    expect((await e.api('caja.norte').get(`${V}/tickets/${t.id}`)).body.estado).toBe('vigente'); // el ticket sigue como estaba
    expect((await solicitar('caja.norte', t.id, 'otra vez')).body.codigo).toBe('SOLICITUD_PENDIENTE');

    expect((await aprobar('caja.norte', s.body.solicitudId)).status).toBe(403); // no puede autorizar su propia solicitud
    const autorizable = async (u: string, id: string) => (await e.api(u).get(`${V}/solicitudes?estado=pendiente`)).body.items.find((x: { id: string }) => x.id === id)?.autorizable;
    expect([await autorizable('caja.norte', s.body.solicitudId), await autorizable('super.norte', s.body.solicitudId), await autorizable('admin.demo', s.body.solicitudId)]).toEqual([false, true, true]);
    const ok = await aprobar('super.norte', s.body.solicitudId);
    expect([ok.status, ok.body.estado, ok.body.resueltaPor.nombre]).toEqual([200, 'aprobada', 'super.norte']);

    const anulado = (await e.api('caja.norte').get(`${V}/tickets/${t.id}`)).body;
    expect([anulado.estado, anulado.anuladoMotivo]).toEqual(['anulado', 'monto equivocado']);
    expect([anulado.anuladoPor.nombre, anulado.anuladoAutorizoPor.nombre]).toEqual(['caja.norte', 'super.norte']);
    expect((await e.api('super.norte').get(`${V}/solicitudes?estado=aprobada`)).body.items.find((x: { id: string }) => x.id === s.body.solicitudId).autorizable).toBe(false); // resuelta: ya no
    expect((await e.api('caja.norte').get(`${V}/tickets/${t.id}`)).body.anuladoPor.id).toBe(e.ids.usuarios['caja.norte']);
    expect((await ficha(e.ids.titulares.maria)).tags.map((x: { pagadoHasta: string; estadoCobranza: string }) => [x.pagadoHasta, x.estadoCobranza])).toEqual([['2026-11', 'MOROSO'], ['2026-09', 'SUSPENDER']]);

    const log = await e.api('super.norte').get(`${V}/bitacora?entidad=ticket&entidadId=${t.id}`);
    expect(log.body.items[0]).toMatchObject({ accion: 'anular', usuarioId: e.ids.usuarios['caja.norte'], autorizoId: e.ids.usuarios['super.norte'], motivo: 'monto equivocado' });
    const logTag = await e.api('super.norte').get(`${V}/bitacora?entidad=tag&entidadId=${tag('10000002')}`);
    expect(logTag.body.items[0]).toMatchObject({ accion: 'regresar_pagado_hasta', antes: { pagadoHasta: '2026-12' }, despues: { pagadoHasta: '2026-09' } });

    expect((await solicitar('caja.norte', t.id, 'x')).body.codigo).toBe('TICKET_NO_ANULABLE');
    expect((await aprobar('super.norte', s.body.solicitudId)).body.codigo).toBe('SOLICITUD_RESUELTA');
    // no existe forma de borrar ni de editar un ticket
    expect((await e.api('admin.demo').delete(`${V}/tickets/${t.id}`)).status).toBe(404);
    expect((await e.api('admin.demo').patch(`${V}/tickets/${t.id}`, { metodo: 'tarjeta' })).status).toBe(404);
  });

  it('AC-54: no se anula el primer ticket mientras el segundo (meses posteriores) siga vigente', async () => {
    // 10000002 pagado hasta sep 2026: el primer ticket cubre oct a dic y el segundo, ene 2027
    const uno = await cobrar('caja.norte', { titularId: e.ids.titulares.maria, renglones: [{ tagId: tag('10000002'), esquema: 'mensual', meses: 3 }] }, 27000);
    const dos = await cobrar('caja.norte', { titularId: e.ids.titulares.maria, renglones: [{ tagId: tag('10000002'), esquema: 'mensual', meses: 1 }] }, 9000);

    // Spec 043: con la anulación pendiente la caja ya no cobra ese TAG; un ticket posterior solo llega por un pago en línea ya abierto o de antes.
    const pendiente = { body: { solicitudId: await pendientePrevia(e, uno.id) } };
    const rechazada = await solicitar('caja.norte', uno.id, 'otro intento');
    expect([rechazada.status, rechazada.body.codigo]).toEqual([409, 'SOLICITUD_PENDIENTE']);
    const bloqueada = await aprobar('super.norte', pendiente.body.solicitudId);
    expect([bloqueada.status, bloqueada.body.codigo, bloqueada.body.detalles.folioPosterior]).toEqual([409, 'ANULAR_POSTERIOR_PRIMERO', dos.folio]);
    expect((await e.api('caja.norte').get(`${V}/tickets/${uno.id}`)).body.estado).toBe('vigente');

    // se anula el segundo primero y luego el primero
    const s2 = await solicitar('caja.norte', dos.id, 'se anula primero');
    expect((await aprobar('super.norte', s2.body.solicitudId)).status).toBe(200);
    expect((await ficha(e.ids.titulares.maria)).tags.find((x: { numero: string }) => x.numero === '10000002').pagadoHasta).toBe('2026-12');
    expect((await aprobar('super.norte', pendiente.body.solicitudId)).status).toBe(200);
    expect((await ficha(e.ids.titulares.maria)).tags.find((x: { numero: string }) => x.numero === '10000002').pagadoHasta).toBe('2026-09');
  });

  it('REQ-72: pedir la anulación del primer ticket cuando ya existe el segundo se rechaza de inmediato', async () => {
    const uno = await cobrar('caja.norte', { titularId: e.ids.titulares.ana, renglones: [{ tagId: tag('10000003'), esquema: 'mensual', meses: 1 }] }, 9000);
    const dos = await cobrar('caja.norte', { titularId: e.ids.titulares.ana, renglones: [{ tagId: tag('10000003'), esquema: 'mensual', meses: 1 }] }, 9000);
    const r = await solicitar('caja.norte', uno.id, 'x');
    expect([r.status, r.body.codigo, r.body.detalles.folioPosterior]).toEqual([409, 'ANULAR_POSTERIOR_PRIMERO', dos.folio]);
  });

  it('AC-72: lo cobrado por super.norte no lo autoriza él (aunque lo solicite caja.norte): solo admin.demo', async () => {
    const t = await cobrar('super.norte', { titularId: e.ids.titulares.jardines, renglones: [{ tagId: tag('10000010'), esquema: 'mensual', meses: 1 }] }, 11500);
    const pedida = await solicitar('caja.norte', t.id, 'el cliente se arrepintió'); // la solicita un cajero que no cobró
    expect(pedida.status).toBe(201);
    const quien = async (u: string) => (await e.api(u).get(`${V}/solicitudes?estado=pendiente`)).body.items.find((x: { id: string }) => x.id === pedida.body.solicitudId).autorizable;
    expect([await quien('super.norte'), await quien('admin.demo')]).toEqual([false, true]); // lo cobrado por un supervisor: solo el administrador
    const mismo = await aprobar('super.norte', pedida.body.solicitudId);
    expect([mismo.status, mismo.body.codigo]).toEqual([422, 'AUTORIZADOR_INVALIDO']);
    const admin = await aprobar('admin.demo', pedida.body.solicitudId);
    expect([admin.status, admin.body.estado]).toEqual([200, 'aprobada']);
    expect((await solicitar('caja.norte', '00000000-0000-4000-8000-000000000001', 'x')).status).toBe(404);
    expect((await solicitar('caja.sur', t.id, 'x')).status).toBe(404); // otra privada
  });

  it('spec 035: la anulación del administrador nace aprobada y anula en el momento (antes quedaba pendiente y la aprobaba un supervisor); el cajero no autoriza ni lo suyo', async () => {
    const t = await cobrar('admin.demo', { titularId: e.ids.titulares.jose, renglones: [{ tagId: tag('10000004'), esquema: 'mensual', meses: 1 }] }, 9000);
    const s = await solicitar('admin.demo', t.id, 'prueba');
    expect([s.status, s.body.estado]).toEqual([201, 'aprobada']);
    expect((await e.api('admin.demo').get(`${V}/tickets/${t.id}`)).body.estado).toBe('anulado');
    expect((await aprobar('caja2.norte', s.body.solicitudId)).status).toBe(403);
    expect((await aprobar('super.norte', s.body.solicitudId)).body.codigo).toBe('SOLICITUD_RESUELTA');
  });

  it('AC-106: rechazar sin motivo se rechaza; con motivo queda rechazada y caja.norte ve el motivo; el ticket sigue vigente', async () => {
    const t = await cobrar('caja.norte', { titularId: e.ids.titulares.ana, extras: { portaTag: 1 }, renglones: [] }, 3000);
    const s = await solicitar('caja.norte', t.id, 'me equivoqué');
    const sin = await e.api('super.norte').post(`${V}/solicitudes/${s.body.solicitudId}/rechazar`, {});
    expect([sin.status, sin.body.codigo]).toEqual([422, 'MOTIVO_REQUERIDO']);
    expect((await e.api('caja.norte').post(`${V}/solicitudes/${s.body.solicitudId}/rechazar`, { motivo: 'x' })).status).toBe(403);
    const r = await e.api('super.norte').post(`${V}/solicitudes/${s.body.solicitudId}/rechazar`, { motivo: 'El monto está bien' });
    expect([r.status, r.body.estado, r.body.motivoRechazo]).toEqual([200, 'rechazada', 'El monto está bien']);

    const mias = await e.api('caja.norte').get(`${V}/solicitudes?estado=rechazada`);
    expect(mias.body.items[0]).toMatchObject({ ticketId: t.id, motivoRechazo: 'El monto está bien', estado: 'rechazada', autorizable: false });
    expect((await e.api('caja.norte').get(`${V}/tickets/${t.id}`)).body).toMatchObject({ anuladoPor: null, anuladoAutorizoPor: null }); // sin anular, sin nombres
    expect((await e.api('caja.norte').get(`${V}/tickets/${t.id}`)).body.estado).toBe('vigente');
    expect((await solicitar('caja.norte', t.id, 'otra vez')).status).toBe(201); // después de un rechazo se puede volver a pedir
  });

  it('la bandeja: el cajero ve las suyas; supervisor y administrador, todas, con el contador de pendientes', async () => {
    const propias = await e.api('caja.norte').get(`${V}/solicitudes`);
    const todas = await e.api('super.norte').get(`${V}/solicitudes`);
    expect(propias.body.items.every((x: { solicitadaPor: { nombre: string } }) => x.solicitadaPor.nombre === 'caja.norte')).toBe(true);
    expect(todas.body.items.length).toBeGreaterThan(propias.body.items.length - 1);
    const pendientes = todas.body.items.filter((x: { estado: string }) => x.estado === 'pendiente').length;
    expect(todas.body.pendientes).toBe(pendientes);
    expect((await e.api('super.norte').get(`${V}/solicitudes?estado=pendiente&mias=true`)).body.items).toEqual([]);
    expect((await e.api('caja.sur').get(`${V}/solicitudes`)).body.items).toEqual([]); // otra privada
    expect((await e.api('super.norte').get(`${V}/solicitudes?estado=otra`)).status).toBe(400);
  });

  it('la autorización con credenciales en el momento es de la fase E3: responde 422', async () => {
    const t = await cobrar('caja.norte', { titularId: e.ids.titulares.ana, extras: { portaTag: 1 }, renglones: [] }, 3000);
    const s = await solicitar('caja.norte', t.id, 'prueba');
    const r = await e.api('super.norte').post(`${V}/solicitudes/${s.body.solicitudId}/aprobar`, { credenciales: { usuario: 'x', contrasena: 'y' } });
    expect([r.status, r.body.codigo]).toEqual([422, 'CREDENCIALES_NO_DISPONIBLES']);
  });
});

describe('anulación de un ticket con reposición o TAG nuevo (003, AC-27, REQ-29)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  const V = '/api/v1';
  let llave = 0;
  const tag = (n: string) => e.ids.tags[`norte:${n}`];
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte']);
  });
  afterAll(() => e.cerrar());

  const cobrar = async (u: string, borrador: object, total: number) => {
    const r = await e.api(u).post(`${V}/tickets`, await conDesde(e.api(u), { metodo: 'efectivo', totalEsperadoCentavos: total, ...borrador })).set('Idempotency-Key', `ar-${++llave}`);
    expect([r.status, r.body.codigo]).toEqual([201, undefined]);
    return r.body as { id: string; folio: number; tagsCreados: { tagId: string; numero: string }[] };
  };
  const reponer = (titularId: string, anterior: string, nuevo: string, extra: object = {}, total = 15000) =>
    cobrar('caja.norte', { titularId, renglones: [], extras: { reposicion: [{ tagAnteriorId: anterior, numeroNuevo: nuevo }] }, ...extra }, total);
  const solicitar = (ticket: string) => e.api('caja.norte').post(`${V}/tickets/${ticket}/solicitar-anulacion`, { motivo: 'cobro por error', devolucion: { montoCentavos: 0 } });
  const aprobar = (id: string) => e.api('super.norte').post(`${V}/solicitudes/${id}/aprobar`, {});
  const ficha = async (titular: string) => (await e.api('caja.norte').get(`${V}/titulares/${titular}`)).body;
  const por = (f: { tags: { numero: string }[] }, numero: string) => f.tags.find((t) => t.numero === numero) as Record<string, unknown>;
  const bitacora = async (tagId: string) => (await e.api('super.norte').get(`${V}/bitacora?entidad=tag&entidadId=${tagId}`)).body.items as { accion: string; usuarioId: string; autorizoId: string | null; antes: unknown; despues: unknown; motivo: string | null }[];

  it('AC-27: anulado el ticket de la reposición de 10000002, 10000777 queda CANCELADO por "anulación" y 10000002 vuelve a activo con su pagado hasta; la bitácora registra la reversión', async () => {
    const t = await reponer(e.ids.titulares.maria, tag('10000002'), '10000777');
    const s = await solicitar(t.id);
    expect(s.status).toBe(201);
    expect(s.body.regresos).toEqual([
      { tagId: tag('10000002'), numero: '10000002', pagadoHasta: '2026-09', efecto: 'vuelve_a_estado', estadoAdminNuevo: 'activo', suspendidoDesde: null },
      { tagId: t.tagsCreados[0].tagId, numero: '10000777', pagadoHasta: null, efecto: 'se_cancela', estadoAdminNuevo: 'cancelado', suspendidoDesde: null },
    ]);
    // Pedirla no cambia nada
    expect(por(await ficha(e.ids.titulares.maria), '10000777')).toMatchObject({ estadoAdmin: 'activo' });

    expect((await aprobar(s.body.solicitudId)).status).toBe(200);
    const f = await ficha(e.ids.titulares.maria);
    expect(por(f, '10000777')).toMatchObject({ estadoAdmin: 'cancelado', motivoEstado: 'anulación', bajaEn: expect.any(String), reemplazaA: null });
    expect(por(f, '10000002')).toMatchObject({ estadoAdmin: 'activo', pagadoHasta: '2026-09', motivoEstado: null, bajaEn: null, reemplazadoPor: null });
    expect((await e.api('caja.norte').get(`${V}/tickets/${t.id}`)).body.estado).toBe('anulado');

    const reversion = (await bitacora(tag('10000002'))).find((x) => x.accion === 'revertir_reposicion');
    expect(reversion).toMatchObject({
      usuarioId: e.ids.usuarios['caja.norte'], autorizoId: e.ids.usuarios['super.norte'], motivo: `Se anuló el ticket ${t.folio}`,
      antes: { estadoAdmin: 'cancelado' }, despues: { estadoAdmin: 'activo', pagadoHasta: '2026-09' },
    });
    expect((await bitacora(t.tagsCreados[0].tagId)).find((x) => x.accion === 'cancelar')).toMatchObject({ despues: { estadoAdmin: 'cancelado' }, motivo: `Se anuló el ticket ${t.folio}` });
    // El anterior vuelve a poder cobrarse y reponerse
    const otra = await reponer(e.ids.titulares.maria, tag('10000002'), '10000778');
    expect(otra.tagsCreados[0].numero).toBe('10000778');
  });

  it('AC-27: anulado el ticket de un TAG nuevo, ese TAG queda CANCELADO; los meses que cobraba no regresan a ningún lado', async () => {
    const t = await cobrar('caja.norte', { titularId: e.ids.titulares.ana, alta: { tags: [{ numero: '10000888' }] }, renglones: [{ tagIndiceAlta: 0, esquema: 'mensual', meses: 1 }], extras: { nuevoTag: 1 } }, 29000);
    const s = await solicitar(t.id);
    expect(s.body.regresos).toEqual([{ tagId: t.tagsCreados[0].tagId, numero: '10000888', pagadoHasta: null, efecto: 'se_cancela', estadoAdminNuevo: 'cancelado', suspendidoDesde: null }]);
    expect((await aprobar(s.body.solicitudId)).status).toBe(200);
    const f = await ficha(e.ids.titulares.ana);
    expect(por(f, '10000888')).toMatchObject({ estadoAdmin: 'cancelado', motivoEstado: 'anulación', bajaEn: expect.any(String) });
    expect(por(f, '10000003')).toMatchObject({ estadoAdmin: 'activo', pagadoHasta: '2026-12' }); // el otro TAG de Ana no se toca
  });

  it('reposición y un mes cobrado en el mismo ticket: al anular, el anterior vuelve a su pagado hasta (dic -> nov) y el nuevo se cancela', async () => {
    const t = await cobrar('caja.norte', {
      titularId: e.ids.titulares.maria, renglones: [{ tagId: tag('10000001'), esquema: 'mensual', meses: 1 }], extras: { reposicion: [{ tagAnteriorId: tag('10000001'), numeroNuevo: '10000781' }] },
    }, 24000);
    expect(t.tagsCreados[0]).toMatchObject({ numero: '10000781', pagadoHasta: '2026-12' });
    const s = await solicitar(t.id);
    expect(s.body.regresos).toEqual([
      { tagId: tag('10000001'), numero: '10000001', pagadoHasta: '2026-11', efecto: 'vuelve_a_estado', estadoAdminNuevo: 'activo', suspendidoDesde: null },
      expect.objectContaining({ numero: '10000781', efecto: 'se_cancela' }),
    ]);
    expect((await aprobar(s.body.solicitudId)).status).toBe(200);
    const f = await ficha(e.ids.titulares.maria);
    expect(por(f, '10000001')).toMatchObject({ estadoAdmin: 'activo', pagadoHasta: '2026-11', motivoEstado: null });
    expect(por(f, '10000781')).toMatchObject({ estadoAdmin: 'cancelado', motivoEstado: 'anulación' });
  });

  it('spec 017, D-6: anular la reposición de un TAG que estaba sacado lo devuelve a cancelado con motivo sacado (no a SACADO)', async () => {
    const t = await reponer(e.ids.titulares.jardines, tag('10000010'), '10000021');
    // Una reposición hecha antes de la 017 sobre un TAG sacado: su renglón guarda 'sacado' (la migración no toca esa historia).
    const db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
    try {
      expect((await db.query("UPDATE ticket_renglones SET estado_admin_anterior = 'sacado' WHERE ticket_id = $1 AND tipo = 'reposicion'", [t.id])).rowCount).toBe(1);
    } finally {
      await db.end();
    }
    const s = await solicitar(t.id);
    expect(s.body.regresos[0]).toMatchObject({ numero: '10000010', efecto: 'vuelve_a_estado', estadoAdminNuevo: 'cancelado' });
    expect((await aprobar(s.body.solicitudId)).status).toBe(200);
    const f = por(await ficha(e.ids.titulares.jardines), '10000010');
    expect(f).toMatchObject({ estadoAdmin: 'cancelado', motivoEstado: 'sacado', noReactivable: null });
    expect(f.bajaEn).toEqual(expect.any(String));
  });

  it('REQ-72: no se anula un ticket cuyo TAG creado ya se cobró o se repuso en otro ticket vigente: 409 ANULAR_POSTERIOR_PRIMERO', async () => {
    // Un mes cobrado después sobre el TAG nuevo de la reposición (el ticket de la reposición cobró sus meses sobre el anterior)
    const r1 = await reponer(e.ids.titulares.ana, tag('10000003'), '10000779');
    const cobro = await cobrar('caja.norte', { titularId: e.ids.titulares.ana, renglones: [{ tagId: r1.tagsCreados[0].tagId, esquema: 'mensual', meses: 1 }] }, 9000);
    const bloqueada = await solicitar(r1.id);
    expect([bloqueada.status, bloqueada.body.codigo, bloqueada.body.detalles.folioPosterior]).toEqual([409, 'ANULAR_POSTERIOR_PRIMERO', cobro.folio]);
    // Se anula primero el cobro posterior y entonces sí se puede anular la reposición
    const sc = await solicitar(cobro.id);
    expect((await aprobar(sc.body.solicitudId)).status).toBe(200);
    const s1 = await solicitar(r1.id);
    expect(s1.status).toBe(201);
    expect((await aprobar(s1.body.solicitudId)).status).toBe(200);
    expect(por(await ficha(e.ids.titulares.ana), '10000003')).toMatchObject({ estadoAdmin: 'activo' });

    // Un TAG que se repuso otra vez en un ticket posterior tampoco deja anular el primero
    const a = await reponer(e.ids.titulares.jose, tag('10000004'), '10000791');
    const b = await reponer(e.ids.titulares.jose, a.tagsCreados[0].tagId, '10000792');
    const otra = await solicitar(a.id);
    expect([otra.status, otra.body.codigo, otra.body.detalles.folioPosterior]).toEqual([409, 'ANULAR_POSTERIOR_PRIMERO', b.folio]);
  });

  it('la bandeja del autorizador trae el efecto por TAG de la anulación pendiente, igual que al solicitarla; resuelta o de otro tipo, vacío', async () => {
    const t = await reponer(e.ids.titulares.ana, tag('10000003'), '10000795');
    const s = await solicitar(t.id);
    const item = async (estado: string) => (await e.api('super.norte').get(`${V}/solicitudes?estado=${estado}`)).body.items.find((x: { id: string }) => x.id === s.body.solicitudId);
    expect((await item('pendiente')).regresos).toEqual(s.body.regresos);
    expect((await item('pendiente')).regresos.map((r: { numero: string }) => r.numero)).toEqual(['10000003', '10000795']);
    expect((await aprobar(s.body.solicitudId)).status).toBe(200);
    expect((await item('aprobada')).regresos).toEqual([]);
  });
});

/**
 * Spec 038, fix D: un TAG repuesto hereda el pagado hasta del anterior, así que anular un cobro del anterior mientras su reposición sigue vigente
 * dejaría pagado al TAG nuevo sin ticket que lo respalde. Hoy 2026-12-05, mensualidad $90.00, reposición $150.00; privada por TAG.
 */
describe('anular el pago de un TAG que después se repuso (spec 038 D)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  const V = '/api/v1';
  let llave = 0;
  const tag = (n: string) => e.ids.tags[`norte:${n}`];
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte']);
  });
  afterAll(() => e.cerrar());

  type Creado = { id: string; folio: number; tagsCreados: { tagId: string; numero: string }[] };
  const cobrar = async (borrador: object): Promise<Creado> => {
    const previa = await e.api('caja.norte').post(`${V}/cobro/vista-previa`, { metodo: 'efectivo', ...borrador });
    expect(previa.status).toBe(200);
    const r = await e.api('caja.norte').post(`${V}/tickets`, await conDesde(e.api('caja.norte'), { metodo: 'efectivo', totalEsperadoCentavos: previa.body.totalCentavos, ...borrador })).set('Idempotency-Key', `ap-${++llave}`);
    expect([r.status, r.body.codigo]).toEqual([201, undefined]);
    return r.body;
  };
  const pagar = (titularId: string, tagId: string, meses = 1) => cobrar({ titularId, renglones: [{ tagId, esquema: 'mensual', meses }] });
  const reponer = (titularId: string, anteriorId: string, nuevo: string) => cobrar({ titularId, renglones: [], extras: { reposicion: [{ tagAnteriorId: anteriorId, numeroNuevo: nuevo }] } });
  const solicitar = (u: string, ticket: string) => e.api(u).post(`${V}/tickets/${ticket}/solicitar-anulacion`, { motivo: 'cobro por error', devolucion: { montoCentavos: 0 } });
  const aprobar = (id: string) => e.api('super.norte').post(`${V}/solicitudes/${id}/aprobar`, {});
  const tags = async (titular: string) => ((await e.api('caja.norte').get(`${V}/titulares/${titular}`)).body.tags as { numero: string; estadoAdmin: string; pagadoHasta: string | null }[])
    .map((t) => [t.numero, t.estadoAdmin, t.pagadoHasta]).sort();
  const estadoTicket = async (id: string) => (await e.api('caja.norte').get(`${V}/tickets/${id}`)).body.estado;
  const pendientes = async () => (await e.api('super.norte').get(`${V}/solicitudes?estado=pendiente`)).body.items as { id: string; estado: string }[];
  const mensaje = (folio: number, numero: string) => `Primero hay que anular el ticket ${folio}, que repuso el TAG ${numero}.`;

  it('D1 y D2: con el pago vigente y la reposición posterior vigente, anular el pago es 409 ANULAR_POSTERIOR_PRIMERO con el folio de la reposición y no cambia nada', async () => {
    const ana = e.ids.titulares.ana;
    const pago = await pagar(ana, tag('10000003'));
    const repo = await reponer(ana, tag('10000003'), '10000790');
    const antes = await tags(ana);
    const r = await solicitar('caja.norte', pago.id);
    expect([r.status, r.body.codigo, r.body.mensaje, r.body.detalles]).toEqual([
      409, 'ANULAR_POSTERIOR_PRIMERO', mensaje(repo.folio, '10000003'), { folioPosterior: repo.folio, tagId: tag('10000003') },
    ]);
    expect(await tags(ana)).toEqual(antes);
    expect([await estadoTicket(pago.id), await estadoTicket(repo.id), (await pendientes()).length]).toEqual(['vigente', 'vigente', 0]);
  });

  it('D3: anulada la reposición, el pago se anula: el anterior queda activo con su mes anterior y el nuevo cancelado', async () => {
    const jose = e.ids.titulares.jose;
    const inicial = (await tags(jose))[0][2];
    const pago = await pagar(jose, tag('10000004'));
    const repo = await reponer(jose, tag('10000004'), '10000791');
    expect((await solicitar('admin.demo', pago.id)).status).toBe(409);
    expect((await solicitar('admin.demo', repo.id)).status).toBe(201);
    const r = await solicitar('admin.demo', pago.id);
    expect([r.status, r.body.estado]).toEqual([201, 'aprobada']);
    // El TAG nuevo queda cancelado; su pagado hasta no se baja (fuera del alcance de D).
    expect((await tags(jose)).map((t) => (t[0] === '10000004' ? t : t.slice(0, 2)))).toEqual([['10000004', 'activo', inicial], ['10000791', 'cancelado']]);
    expect([await estadoTicket(pago.id), await estadoTicket(repo.id)]).toEqual(['anulado', 'anulado']);
  });

  it('D4: A->B->C solo se deshace en orden inverso (reposición 2, reposición 1, pago) y todos terminan anulados', async () => {
    const maria = e.ids.titulares.maria;
    const pago = await pagar(maria, tag('10000001'));
    const r1 = await reponer(maria, tag('10000001'), '10000792');
    const r2 = await reponer(maria, r1.tagsCreados[0].tagId, '10000793');
    const bloqueo = async (id: string) => { const r = await solicitar('admin.demo', id); return [r.status, r.body.codigo, r.body.detalles?.folioPosterior]; };
    expect(await bloqueo(pago.id)).toEqual([409, 'ANULAR_POSTERIOR_PRIMERO', r1.folio]);
    expect((await bloqueo(r1.id)).slice(0, 2)).toEqual([409, 'ANULAR_POSTERIOR_PRIMERO']);
    for (const t of [r2, r1, pago]) expect([t.id, (await solicitar('admin.demo', t.id)).status]).toEqual([t.id, 201]);
    expect([await estadoTicket(pago.id), await estadoTicket(r1.id), await estadoTicket(r2.id)]).toEqual(['anulado', 'anulado', 'anulado']);
    const f = await tags(maria);
    expect(f.filter((t) => t[0] === '10000001')).toEqual([['10000001', 'activo', '2026-11']]);
    expect(f.filter((t) => ['10000792', '10000793'].includes(t[0] as string)).map((t) => t[1])).toEqual(['cancelado', 'cancelado']);
  });

  it('D6: la vista previa, la solicitud del cajero y la anulación del administrador dan el mismo 409; la aprobación de una pendiente también y la solicitud sigue pendiente', async () => {
    const maria = e.ids.titulares.maria;
    const pago = await pagar(maria, tag('10000002'));
    const repo = await reponer(maria, tag('10000002'), '10000794');
    const esperado = [409, 'ANULAR_POSTERIOR_PRIMERO', mensaje(repo.folio, '10000002')];
    const forma = (r: { status: number; body: { codigo: string; mensaje: string } }) => [r.status, r.body.codigo, r.body.mensaje];
    expect(forma(await e.api('caja.norte').get(`${V}/tickets/${pago.id}/regresos`))).toEqual(esperado);
    expect(forma(await solicitar('caja.norte', pago.id))).toEqual(esperado);
    expect(forma(await solicitar('admin.demo', pago.id))).toEqual(esperado);
    expect(await estadoTicket(pago.id)).toBe('vigente');

    // Una pendiente que se pidió antes de la reposición: aprobarla después da el mismo 409 y sigue pendiente.
    const jardines = e.ids.titulares.jardines;
    const pago2 = await pagar(jardines, tag('10000010'));
    const repo2 = await reponer(jardines, tag('10000010'), '10000795');
    const s = { body: { solicitudId: await pendientePrevia(e, pago2.id) } }; // spec 043: la caja ya no repone un TAG con la anulación pendiente
    const a = await aprobar(s.body.solicitudId);
    expect([a.status, a.body.codigo, a.body.mensaje]).toEqual([409, 'ANULAR_POSTERIOR_PRIMERO', mensaje(repo2.folio, '10000010')]);
    expect((await pendientes()).find((x) => x.id === s.body.solicitudId)?.estado).toBe('pendiente');
    expect(await estadoTicket(pago2.id)).toBe('vigente');
  });
});
