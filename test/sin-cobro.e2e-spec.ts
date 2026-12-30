import { escenarioHttp } from './arnes';

let serie = 0;
/** SCRUM-84: dentro de la privada un celular lo usa un solo titular activo. */
const cel = () => `87121${String(++serie).padStart(5, '0')}`;

describe('altas sin cobro: personal especial y visitas (AC-98, AC-100, REQ-109)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  const V = '/api/v1';
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte']);
  });
  afterAll(() => e.cerrar());

  const especial = (numero: string, extra: object = {}) => ({ tipo: 'personal_especial', nombre: `Especial ${numero}`, celular: cel(), dependenciaMotivo: 'Servicio especial demo', tags: [{ numero }], ...extra });

  it('AC-100: caja.norte intenta dar de alta un personal especial con precio $0 y se rechaza', async () => {
    const r = await e.api('caja.norte').post(`${V}/titulares`, especial('10000051'));
    expect([r.status, r.body.codigo]).toEqual([403, 'SIN_PERMISO']);
    expect((await e.api('caja.norte').post(`${V}/titulares`, { ...especial('10000051'), tags: [] })).status).toBe(403);
  });

  it('AC-100: super.norte lo da de alta con "Servicio especial demo": con su ticket de entrega en $0 (spec 042), activo, en OK y con bitácora', async () => {
    const r = await e.api('super.norte').post(`${V}/titulares`, especial('10000052', { dependenciaMotivo: 'Servicio especial demo' }));
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ tipo: 'personal_especial', dependenciaMotivo: 'Servicio especial demo', ultimosTickets: [{ totalCentavos: 0, estado: 'vigente' }] });
    expect(r.body.tags).toEqual([expect.objectContaining({ numero: '10000052', sinCobro: true, estadoCobranza: 'OK', estadoAdmin: 'activo', pagadoHasta: null })]);
    const log = await e.api('super.norte').get(`${V}/bitacora?entidad=tag&entidadId=${r.body.tags[0].id}`);
    expect(log.body.items[0]).toMatchObject({ accion: 'crear', usuarioId: e.ids.usuarios['super.norte'], despues: { numero: '10000052', sinCobro: true } });
    const folio = await e.api('super.norte').get(`${V}/bitacora?entidad=ticket`);
    expect(folio.body.total).toBe(1);
  });

  it('AC-98: al subir el precio del personal especial a $50, 10000050 sigue sin cobro; uno nuevo queda en SIN PAGO y solo S y A lo dan de alta', async () => {
    const antes = await e.api('super.norte').get(`${V}/titulares/${e.ids.titulares.pedro}`);
    expect(antes.body.tags[0]).toMatchObject({ numero: '10000050', sinCobro: true, estadoCobranza: 'OK' });

    const tarifa = (await e.api('admin.demo').get(`${V}/tarifas/vigente`)).body;
    const { id, vigenteDesde, ...precios } = tarifa;
    expect(id && vigenteDesde).toBeTruthy();
    expect((await e.api('admin.demo').post(`${V}/tarifas`, { ...precios, mensualPersonalEspecial: 5000 })).status).toBe(201);

    const despues = await e.api('super.norte').get(`${V}/titulares/${e.ids.titulares.pedro}`);
    expect(despues.body.tags[0]).toMatchObject({ numero: '10000050', sinCobro: true, estadoCobranza: 'OK', estadoAdmin: 'activo' });

    const cajero = await e.api('caja.norte').post(`${V}/titulares`, especial('10000053'));
    expect([cajero.status, cajero.body.codigo]).toEqual([422, 'ALTA_REQUIERE_COBRO']);
    const nuevo = await e.api('super.norte').post(`${V}/titulares`, especial('10000053'));
    expect(nuevo.status).toBe(201);
    expect(nuevo.body.tags[0]).toMatchObject({ numero: '10000053', sinCobro: false, pagadoHasta: null, estadoCobranza: 'SIN_PAGO' });
    // un cajero sí puede dar de alta al titular sin TAGs, y un TAG nuevo de uno cobrable también lo bloquea
    const sinTags = await e.api('caja.norte').post(`${V}/titulares`, { ...especial('x'), tags: [] });
    expect(sinTags.status).toBe(201);
    expect((await e.api('caja.norte').post(`${V}/titulares/${sinTags.body.id}/tags`, { numero: '10000054' })).body.codigo).toBe('ALTA_REQUIERE_COBRO');
    expect((await e.api('super.norte').post(`${V}/titulares/${sinTags.body.id}/tags`, { numero: '10000054' })).body.tags[0].estadoCobranza).toBe('SIN_PAGO');
  });

  it('una visita programada se da de alta con su TAG sin cobro, aunque la dé un cajero', async () => {
    const r = await e.api('caja.norte').post(`${V}/titulares`, { tipo: 'visita_programada', nombre: 'Visita Nueva', celular: cel(), tags: [{ numero: '10000045' }] });
    expect(r.status).toBe(201);
    expect(r.body.tags[0]).toMatchObject({ sinCobro: true, estadoCobranza: 'OK' });
  });
});
