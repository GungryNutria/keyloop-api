import { escenarioHttp } from './arnes';

describe('activar una reposición (AC-19, AC-70, D-1, REQ-29)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  const V = '/api/v1';
  let llave = 0;
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte', 'caja.sur']);
  });
  afterAll(() => e.cerrar());

  const reponer = async (anterior: string, nuevo: string, titular = e.ids.titulares.maria) => {
    const r = await e.api('caja.norte').post(`${V}/tickets`, { titularId: titular, renglones: [], extras: { reposicion: [{ tagAnteriorId: anterior, numeroNuevo: nuevo }] }, metodo: 'efectivo', totalEsperadoCentavos: 15000 }).set('Idempotency-Key', `rp-${++llave}`);
    expect(r.status).toBe(201);
    return r.body as { id: string; reposicionPendiente: { tagId: string; solicitudId: string }[] };
  };
  const ficha = async (titular: string) => (await e.api('caja.norte').get(`${V}/titulares/${titular}`)).body;
  const por = (f: { tags: { numero: string }[] }, numero: string) => f.tags.find((t) => t.numero === numero) as Record<string, unknown>;

  it('AC-19: el TAG nuevo queda pendiente con el mismo pagado hasta; super.norte lo activa y el anterior queda cancelado por reposición', async () => {
    const t = await reponer(e.ids.tags['norte:10000002'], '10000777');
    const antes = await ficha(e.ids.titulares.maria);
    expect(por(antes, '10000777')).toMatchObject({ estadoAdmin: 'pendiente_activar', pagadoHasta: '2026-09' });
    expect(por(antes, '10000002')).toMatchObject({ estadoAdmin: 'activo', pagadoHasta: '2026-09' });

    const lista = await e.api('super.norte').get(`${V}/solicitudes?estado=pendiente`);
    expect(lista.body.items[0]).toMatchObject({ tipo: 'activacion_reposicion', tagNumero: '10000777', ticketId: t.id, solicitadaPor: { nombre: 'caja.norte' } });

    // AC-70: caja.norte cobra la reposición pero no puede activar el TAG nuevo
    expect((await e.api('caja.norte').post(`${V}/solicitudes/${t.reposicionPendiente[0].solicitudId}/aprobar`, {})).status).toBe(403);
    const ok = await e.api('super.norte').post(`${V}/solicitudes/${t.reposicionPendiente[0].solicitudId}/aprobar`, {});
    expect([ok.status, ok.body.estado]).toEqual([200, 'aprobada']);

    const despues = await ficha(e.ids.titulares.maria);
    expect(por(despues, '10000777')).toMatchObject({ estadoAdmin: 'activo', pagadoHasta: '2026-09', estadoCobranza: 'SUSPENDER' });
    expect(por(despues, '10000002')).toMatchObject({ estadoAdmin: 'cancelado' });

    const hAnterior = await e.api('super.norte').get(`${V}/tags/${e.ids.tags['norte:10000002']}/historial`);
    expect(hAnterior.body[0]).toMatchObject({ accion: 'cancelar', motivo: 'reposición', usuarioId: e.ids.usuarios['super.norte'], antes: { estadoAdmin: 'activo' }, despues: { estadoAdmin: 'cancelado' } });
    const hNuevo = await e.api('super.norte').get(`${V}/tags/${por(despues, '10000777').id}/historial`);
    expect(hNuevo.body.map((x: { accion: string; motivo: string | null }) => [x.accion, x.motivo])).toEqual([['activar', 'reposición'], ['crear', null]]);
  });

  it('anular el ticket de una reposición sin activar cancela el TAG nuevo y su solicitud', async () => {
    const t = await reponer(e.ids.tags['norte:10000001'], '10000778');
    const s = await e.api('caja.norte').post(`${V}/tickets/${t.id}/solicitar-anulacion`, { motivo: 'cobro por error' });
    expect((await e.api('super.norte').post(`${V}/solicitudes/${s.body.solicitudId}/aprobar`, {})).status).toBe(200);
    const f = await ficha(e.ids.titulares.maria);
    expect(por(f, '10000778')).toMatchObject({ estadoAdmin: 'cancelado' });
    expect(por(f, '10000001')).toMatchObject({ estadoAdmin: 'activo' });
    const solicitudes = (await e.api('super.norte').get(`${V}/solicitudes`)).body.items;
    expect(solicitudes.find((x: { tagNumero: string }) => x.tagNumero === '10000778')).toMatchObject({ estado: 'rechazada', motivoRechazo: 'Se anuló el ticket de la reposición' });
  });

  it('un ticket de reposición ya activada no se puede anular: 422 REPOSICION_ACTIVADA', async () => {
    const t = await reponer(e.ids.tags['norte:10000003'], '10000779', e.ids.titulares.ana);
    await e.api('super.norte').post(`${V}/solicitudes/${t.reposicionPendiente[0].solicitudId}/aprobar`, {});
    const s = await e.api('caja.norte').post(`${V}/tickets/${t.id}/solicitar-anulacion`, { motivo: 'x' });
    const r = await e.api('super.norte').post(`${V}/solicitudes/${s.body.solicitudId}/aprobar`, {});
    expect([r.status, r.body.codigo]).toEqual([422, 'REPOSICION_ACTIVADA']);
    expect((await e.api('caja.norte').get(`${V}/tickets/${t.id}`)).body.estado).toBe('vigente');
  });

  it('reponer y cobrar un mes en el mismo ticket: al activar, el TAG nuevo queda con los meses cobrados (pagado hasta nov -> dic)', async () => {
    const anterior = e.ids.tags['norte:10000001'];
    const r = await e.api('caja.norte').post(`${V}/tickets`, {
      titularId: e.ids.titulares.maria, renglones: [{ tagId: anterior, esquema: 'mensual', meses: 1 }],
      extras: { reposicion: [{ tagAnteriorId: anterior, numeroNuevo: '10000781' }] }, metodo: 'efectivo', totalEsperadoCentavos: 24000,
    }).set('Idempotency-Key', `rp-${++llave}`);
    expect(r.status).toBe(201);
    const pendiente = por(await ficha(e.ids.titulares.maria), '10000781');
    expect(pendiente).toMatchObject({ estadoAdmin: 'pendiente_activar', pagadoHasta: '2026-11' }); // aún no se activa: los meses están en el TAG anterior
    expect((await e.api('super.norte').post(`${V}/solicitudes/${r.body.reposicionPendiente[0].solicitudId}/aprobar`, {})).status).toBe(200);
    const f = await ficha(e.ids.titulares.maria);
    expect(por(f, '10000781')).toMatchObject({ estadoAdmin: 'activo', pagadoHasta: '2026-12' });
    expect(por(f, '10000001')).toMatchObject({ estadoAdmin: 'cancelado' });
    const h = await e.api('super.norte').get(`${V}/tags/${pendiente.id}/historial`);
    expect(h.body[0]).toMatchObject({ accion: 'activar', antes: { pagadoHasta: '2026-11' }, despues: { estadoAdmin: 'activo', pagadoHasta: '2026-12' } });
  });

  it('rechazar la activación deja el TAG pendiente, con el motivo visible para quien cobró', async () => {
    const t = await reponer(e.ids.tags['norte:10000010'], '10000780', e.ids.titulares.jardines);
    const r = await e.api('super.norte').post(`${V}/solicitudes/${t.reposicionPendiente[0].solicitudId}/rechazar`, { motivo: 'Falta el TAG viejo' });
    expect(r.body).toMatchObject({ estado: 'rechazada', motivoRechazo: 'Falta el TAG viejo' });
    expect(por(await ficha(e.ids.titulares.jardines), '10000780')).toMatchObject({ estadoAdmin: 'pendiente_activar' });
    expect((await e.api('caja.norte').get(`${V}/solicitudes?estado=rechazada`)).body.items[0].motivoRechazo).toBe('Falta el TAG viejo');
  });

  it('otra privada no ve ni resuelve estas solicitudes', async () => {
    const t = await reponer(e.ids.tags['norte:10000040'], '10000049', e.ids.titulares.visita);
    expect((await e.api('caja.sur').post(`${V}/solicitudes/${t.reposicionPendiente[0].solicitudId}/aprobar`, {})).status).toBe(403);
    await e.api('admin.demo').put(`${V}/sesion/privada`, { privadaId: e.ids.privadas.sur });
    expect((await e.api('admin.demo').post(`${V}/solicitudes/${t.reposicionPendiente[0].solicitudId}/aprobar`, {})).status).toBe(404);
  });
});
