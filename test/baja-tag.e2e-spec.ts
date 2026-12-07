import { escenarioHttp } from './arnes';

describe('TAGs dados de baja: datos de la ficha (003, REQ-21, AC-19)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  const V = '/api/v1';
  beforeAll(async () => {
    e = await escenarioHttp(['super.norte', 'caja.norte']);
  });
  afterAll(() => e.cerrar());

  const ficha = async (titular: string) => (await e.api('caja.norte').get(`${V}/titulares/${titular}`)).body;
  const por = (f: { tags: { numero: string }[] }, numero: string) => f.tags.find((t) => t.numero === numero) as Record<string, unknown>;

  it('una reposición de F1: el anterior queda dado de baja con fecha, motivo y "reemplazado por"; el nuevo dice "reemplaza a"', async () => {
    const antes = Date.now();
    const r = await e.api('caja.norte').post(`${V}/tickets`, { titularId: e.ids.titulares.maria, renglones: [], extras: { reposicion: [{ tagAnteriorId: e.ids.tags['norte:10000002'], numeroNuevo: '10000555' }] }, metodo: 'efectivo', totalEsperadoCentavos: 15000 }).set('Idempotency-Key', 'baja-1');
    expect(r.status).toBe(201);

    // Con el nuevo pendiente de activar, el anterior sigue activo y nadie tiene baja.
    const previa = await ficha(e.ids.titulares.maria);
    expect(por(previa, '10000002')).toMatchObject({ estadoAdmin: 'activo', motivoEstado: null, bajaEn: null, reemplazaA: null, reemplazadoPor: { numero: '10000555' } });
    expect(por(previa, '10000555')).toMatchObject({ bajaEn: null, reemplazaA: { id: e.ids.tags['norte:10000002'], numero: '10000002' }, reemplazadoPor: null });

    const ok = await e.api('super.norte').post(`${V}/solicitudes/${r.body.reposicionPendiente[0].solicitudId}/aprobar`, {});
    expect(ok.status).toBe(200);

    const f = await ficha(e.ids.titulares.maria);
    const viejo = por(f, '10000002');
    expect(viejo).toMatchObject({ estadoAdmin: 'cancelado', motivoEstado: 'reposición', reemplazaA: null, reemplazadoPor: { id: r.body.reposicionPendiente[0].tagId, numero: '10000555' } });
    expect(Date.parse(viejo.bajaEn as string)).toBeGreaterThanOrEqual(antes - 5000);
    expect(por(f, '10000555')).toMatchObject({ estadoAdmin: 'activo', bajaEn: null, reemplazaA: { numero: '10000002' }, reemplazadoPor: null });
    // Un TAG sin reposición no trae relaciones.
    expect(por(f, '10000001')).toMatchObject({ bajaEn: null, reemplazaA: null, reemplazadoPor: null });
  });

  it('cancelar a mano pone la baja con el motivo capturado; el cambio de estado la devuelve en la respuesta', async () => {
    const r = await e.api('super.norte').post(`${V}/tags/${e.ids.tags['norte:10000001']}/estado`, { accion: 'cancelar', motivo: 'se perdió' });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ estadoAdmin: 'cancelado', motivoEstado: 'se perdió', reemplazaA: null, reemplazadoPor: null });
    expect(typeof r.body.bajaEn).toBe('string');
    expect(por(await ficha(e.ids.titulares.maria), '10000001').bajaEn).toBe(r.body.bajaEn);
  });

  it('anular el ticket de una reposición sin activar da de baja al nuevo con motivo y fecha', async () => {
    const t = await e.api('caja.norte').post(`${V}/tickets`, { titularId: e.ids.titulares.ana, renglones: [], extras: { reposicion: [{ tagAnteriorId: e.ids.tags['norte:10000003'], numeroNuevo: '10000556' }] }, metodo: 'efectivo', totalEsperadoCentavos: 15000 }).set('Idempotency-Key', 'baja-2');
    const s = await e.api('caja.norte').post(`${V}/tickets/${t.body.id}/solicitar-anulacion`, { motivo: 'cobro por error' });
    expect((await e.api('super.norte').post(`${V}/solicitudes/${s.body.solicitudId}/aprobar`, {})).status).toBe(200);
    const f = await ficha(e.ids.titulares.ana);
    expect(por(f, '10000556')).toMatchObject({ estadoAdmin: 'cancelado', motivoEstado: 'Se anuló el ticket de la reposición', reemplazaA: { numero: '10000003' } });
    expect(typeof por(f, '10000556').bajaEn).toBe('string');
    expect(por(f, '10000003')).toMatchObject({ estadoAdmin: 'activo', bajaEn: null, reemplazadoPor: { numero: '10000556' } });
  });
});
