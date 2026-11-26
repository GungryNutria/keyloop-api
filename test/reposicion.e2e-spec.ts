import { escenarioHttp } from './arnes';

describe('reposición de un TAG (D-1, REQ-29)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  const V = '/api/v1';
  beforeAll(async () => {
    e = await escenarioHttp(['super.norte', 'caja.norte']);
  });
  afterAll(() => e.cerrar());

  const ficha = async (titular: string) => (await e.api('caja.norte').get(`${V}/titulares/${titular}`)).body;
  const cobrar = (borrador: object, total: number, llave: string) =>
    e.api('caja.norte').post(`${V}/tickets`, { metodo: 'efectivo', totalEsperadoCentavos: total, ...borrador }).set('Idempotency-Key', llave);

  it('cobrar la reposición deja el TAG nuevo pendiente de activar y crea la solicitud; el anterior sigue activo', async () => {
    const borrador = { titularId: e.ids.titulares.maria, renglones: [], extras: { reposicion: [{ tagAnteriorId: e.ids.tags['norte:10000001'], numeroNuevo: '10000011' }] } };
    const p = await e.api('caja.norte').post(`${V}/cobro/vista-previa`, { metodo: 'efectivo', ...borrador });
    expect([p.status, p.body.totalCentavos, p.body.renglones[0]]).toEqual([200, 15000, expect.objectContaining({ tipo: 'reposicion', numero: '10000011', importeCentavos: 15000 })]);
    expect((await ficha(e.ids.titulares.maria)).tags).toHaveLength(2); // la vista previa no escribe

    const r = await cobrar(borrador, 15000, 'repo-1');
    expect([r.status, r.body.folio, r.body.totalCentavos]).toEqual([201, 40249, 15000]);
    expect(r.body.reposicionPendiente).toEqual([expect.objectContaining({ numero: '10000011', solicitudId: expect.any(String) })]);

    const f = await ficha(e.ids.titulares.maria);
    const por = Object.fromEntries(f.tags.map((t: { numero: string }) => [t.numero, t]));
    expect(por['10000011']).toMatchObject({ estadoAdmin: 'pendiente_activar', pagadoHasta: '2026-11' });
    expect(por['10000001']).toMatchObject({ estadoAdmin: 'activo', pagadoHasta: '2026-11' });
    const log = await e.api('super.norte').get(`${V}/bitacora?entidad=tag&entidadId=${r.body.reposicionPendiente[0].tagId}`);
    expect(log.body.items[0]).toMatchObject({ accion: 'crear', despues: { estadoAdmin: 'pendiente_activar', reponeA: '10000001' } });
  });

  it('el TAG pendiente de activar no se cobra por mensualidad (REQ-115) y no entra a la propuesta', async () => {
    const nuevo = (await ficha(e.ids.titulares.maria)).tags.find((t: { numero: string }) => t.numero === '10000011');
    const r = await e.api('caja.norte').post(`${V}/cobro/vista-previa`, { metodo: 'efectivo', titularId: e.ids.titulares.maria, renglones: [{ tagId: nuevo.id, esquema: 'mensual', meses: 1 }] });
    expect([r.status, r.body.codigo]).toEqual([422, 'TAG_NO_COBRABLE']);
    const propuesta = (await e.api('caja.norte').get(`${V}/cobro/propuesta?titularId=${e.ids.titulares.maria}`)).body;
    expect(propuesta.renglones.map((x: { numero: string }) => x.numero)).not.toContain('10000011');
    expect(propuesta.avisos).toEqual([expect.objectContaining({ numero: '10000011', motivo: 'PENDIENTE_ACTIVAR' })]);
  });

  it('un número repetido, de otro titular o mal formado se rechaza y no consume folio ni crea nada', async () => {
    const con = (numeroNuevo: string, tagAnteriorId = e.ids.tags['norte:10000002'], titularId = e.ids.titulares.maria) => ({ titularId, renglones: [], extras: { reposicion: [{ tagAnteriorId, numeroNuevo }] } });
    expect((await cobrar(con('10000003'), 15000, 'repo-2')).body.codigo).toBe('TAG_DUPLICADO');
    expect((await cobrar(con('1000'), 15000, 'repo-3')).status).toBe(400);
    const ajeno = await cobrar(con('10000012', e.ids.tags['norte:10000003']), 15000, 'repo-4');
    expect([ajeno.status, ajeno.body.codigo]).toEqual([422, 'TITULARES_DISTINTOS']);
    const dos = await cobrar({ titularId: e.ids.titulares.maria, renglones: [], extras: { reposicion: [{ tagAnteriorId: e.ids.tags['norte:10000001'], numeroNuevo: '10000013' }, { tagAnteriorId: e.ids.tags['norte:10000002'], numeroNuevo: '10000013' }] } }, 30000, 'repo-5');
    expect(dos.status).toBe(400);
    const ok = await cobrar(con('10000012'), 15000, 'repo-6');
    expect(ok.body.folio).toBe(40250); // los rechazos no gastaron folios
  });

  it('AC-81: a una visita programada sí se le cobra una reposición ($150.00); el TAG nuevo hereda que no se cobra', async () => {
    const r = await cobrar({ titularId: e.ids.titulares.visita, renglones: [], extras: { reposicion: [{ tagAnteriorId: e.ids.tags['norte:10000040'], numeroNuevo: '10000049' }] } }, 15000, 'repo-visita');
    expect([r.status, r.body.totalCentavos]).toEqual([201, 15000]);
    const nuevo = (await ficha(e.ids.titulares.visita)).tags.find((t: { numero: string }) => t.numero === '10000049');
    expect(nuevo).toMatchObject({ sinCobro: true, estadoAdmin: 'pendiente_activar' });
  });

  it('dos reposiciones en un ticket cobran $300.00 y piden dos activaciones', async () => {
    const r = await cobrar({ titularId: e.ids.titulares.jardines, renglones: [], extras: { reposicion: [{ tagAnteriorId: e.ids.tags['norte:10000010'], numeroNuevo: '10000021' }, { tagAnteriorId: e.ids.tags['norte:10000010'], numeroNuevo: '10000022' }] } }, 30000, 'repo-dos');
    expect([r.status, r.body.reposicionPendiente.map((x: { numero: string }) => x.numero).sort()]).toEqual([201, ['10000021', '10000022']]);
  });
});
