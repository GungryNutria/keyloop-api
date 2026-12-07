import { escenarioHttp } from './arnes';

describe('configuración por privada (AC-118, REQ-96, REQ-100)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte', 'caja.ambas']);
  });
  afterAll(() => e.cerrar());

  it('la lee todo el que cobra; Demo Norte: efectivo y tarjeta con efectivo por omisión, gracia 1, aviso 7, tope 12', async () => {
    for (const u of ['admin.demo', 'super.norte', 'caja.norte']) {
      const r = await e.api(u).get('/api/v1/configuracion');
      expect(r.body).toMatchObject({
        nombre: 'Demo Norte', mesesGracia: 1, diasAviso: 7, formatoTicket: 'carta', topeVigenciaEscolarMeses: 12,
        metodosPago: { activos: ['efectivo', 'tarjeta'], porOmision: 'efectivo' },
      });
    }
  });

  it('AC-118: caja.ambas ve tres métodos con tarjeta por omisión en Demo Sur y dos con efectivo en Demo Norte', async () => {
    await e.api('caja.ambas').put('/api/v1/sesion/privada', { privadaId: e.ids.privadas.sur });
    expect((await e.api('caja.ambas').get('/api/v1/configuracion')).body.metodosPago).toEqual({ activos: ['efectivo', 'tarjeta', 'transferencia'], porOmision: 'tarjeta' });
    await e.api('caja.ambas').put('/api/v1/sesion/privada', { privadaId: e.ids.privadas.norte });
    expect((await e.api('caja.ambas').get('/api/v1/configuracion')).body.metodosPago).toEqual({ activos: ['efectivo', 'tarjeta'], porOmision: 'efectivo' });
  });

  it('AC-118: sin métodos activos o con una omisión desactivada se rechaza con 422 METODOS_PAGO_INVALIDOS', async () => {
    const api = e.api('admin.demo');
    for (const metodosPago of [
      { activos: [], porOmision: 'efectivo' },
      { activos: ['efectivo', 'tarjeta'], porOmision: 'transferencia' },
    ]) {
      const r = await api.patch('/api/v1/configuracion', { metodosPago });
      expect([r.status, r.body.codigo]).toEqual([422, 'METODOS_PAGO_INVALIDOS']);
    }
    expect((await api.patch('/api/v1/configuracion', { metodosPago: { activos: ['cheque'], porOmision: 'cheque' } })).status).toBe(400);
    expect((await api.get('/api/v1/configuracion')).body.metodosPago.activos).toEqual(['efectivo', 'tarjeta']); // nada cambió
  });

  it('AC-118: super.norte no cambia los métodos de pago; admin.demo sí y queda en la bitácora', async () => {
    const cuerpo = { metodosPago: { activos: ['efectivo', 'transferencia'], porOmision: 'transferencia' } };
    expect((await e.api('super.norte').patch('/api/v1/configuracion', cuerpo)).status).toBe(403);
    const r = await e.api('admin.demo').patch('/api/v1/configuracion', cuerpo);
    expect([r.status, r.body.metodosPago]).toEqual([200, { activos: ['efectivo', 'transferencia'], porOmision: 'transferencia' }]);
    const log = await e.api('super.norte').get('/api/v1/bitacora?entidad=configuracion');
    expect(log.body.items[0]).toMatchObject({
      accion: 'cambiar',
      antes: { metodosPago: { activos: ['efectivo', 'tarjeta'], porOmision: 'efectivo' } },
      despues: { metodosPago: { activos: ['efectivo', 'transferencia'], porOmision: 'transferencia' } },
    });
  });

  it('REQ-96: el tope de vigencia escolar va de 1 a 24 meses', async () => {
    const api = e.api('admin.demo');
    expect((await api.patch('/api/v1/configuracion', { topeVigenciaEscolarMeses: 6 })).body.topeVigenciaEscolarMeses).toBe(6);
    for (const n of [0, 25, 1.5]) expect((await api.patch('/api/v1/configuracion', { topeVigenciaEscolarMeses: n })).status).toBe(400);
    expect((await e.api('caja.norte').get('/api/v1/configuracion')).body.topeVigenciaEscolarMeses).toBe(6);
  });

  it('gracia, aviso, formato de ticket, textos y categorías de la carga', async () => {
    const api = e.api('admin.demo');
    const r = await api.patch('/api/v1/configuracion', {
      mesesGracia: 2, diasAviso: 10, formatoTicket: '80mm', textoAgradecimiento: 'Gracias', textoPublicitario: 'Anúnciate aquí',
      categoriasCarga: { organizacion: { escolar: 'Escuelas Demo' } },
    });
    expect(r.body).toMatchObject({ mesesGracia: 2, diasAviso: 10, formatoTicket: '80mm', textoAgradecimiento: 'Gracias', categoriasCarga: { organizacion: { escolar: 'Escuelas Demo' } } });
    const mas = await api.patch('/api/v1/configuracion', { categoriasCarga: { organizacion: { proveedor: 'Prov' }, nombre: { escolar: 'Escolar' } } });
    expect(mas.body.categoriasCarga).toEqual({ organizacion: { escolar: 'Escuelas Demo', proveedor: 'Prov' }, nombre: { escolar: 'Escolar' } });
    for (const mal of [{ mesesGracia: -1 }, { diasAviso: 61 }, { formatoTicket: 'a4' }, { textoPublicitario: 'x'.repeat(301) }, { categoriasCarga: { organizacion: { alumno: 'X' } } }, { categoriasCarga: { nombre: { escolar: '' } } }]) {
      expect([JSON.stringify(mal), (await api.patch('/api/v1/configuracion', mal)).status]).toEqual([JSON.stringify(mal), 400]);
    }
    expect((await e.api('caja.norte').patch('/api/v1/configuracion', { diasAviso: 3 })).status).toBe(403);
  });

  it('REQ-34, AC-32: el teléfono de emergencia (10 dígitos) lo cambia solo el administrador y vacío lo borra', async () => {
    const api = e.api('admin.demo');
    expect((await api.get('/api/v1/configuracion')).body.telefonoEmergencia).toBe('8710000099');
    const r = await api.patch('/api/v1/configuracion', { telefonoEmergencia: '8710000099' });
    expect([r.status, r.body.telefonoEmergencia]).toEqual([200, '8710000099']);
    expect((await e.api('caja.norte').get('/api/v1/configuracion')).body.telefonoEmergencia).toBe('8710000099');
    expect((await e.api('super.norte').patch('/api/v1/configuracion', { telefonoEmergencia: '8711111111' })).status).toBe(403);
    expect((await e.api('caja.norte').patch('/api/v1/configuracion', { telefonoEmergencia: '8711111111' })).status).toBe(403);
    for (const mal of ['871000009', '87100000999', '871-000-0099', 'abcdefghij', 8710000099]) {
      expect([JSON.stringify(mal), (await api.patch('/api/v1/configuracion', { telefonoEmergencia: mal })).status]).toEqual([JSON.stringify(mal), 400]);
    }
    expect((await api.get('/api/v1/configuracion')).body.telefonoEmergencia).toBe('8710000099');
    expect((await api.patch('/api/v1/configuracion', { diasAviso: 5 })).body.telefonoEmergencia).toBe('8710000099');
    expect((await api.patch('/api/v1/configuracion', { telefonoEmergencia: '' })).body.telefonoEmergencia).toBeNull();
    await api.patch('/api/v1/configuracion', { telefonoEmergencia: '8710000099' });
    expect((await api.patch('/api/v1/configuracion', { telefonoEmergencia: null })).body.telefonoEmergencia).toBeNull();
    const log = await e.api('super.norte').get('/api/v1/bitacora?entidad=configuracion');
    expect(log.body.items.some((i: { despues: Record<string, unknown> }) => i.despues.telefonoEmergencia === '8710000099')).toBe(true);
  });

  it('la configuración de otra privada no se toca', async () => {
    await e.api('admin.demo').put('/api/v1/sesion/privada', { privadaId: e.ids.privadas.sur });
    expect((await e.api('admin.demo').get('/api/v1/configuracion')).body).toMatchObject({ nombre: 'Demo Sur', mesesGracia: 1, formatoTicket: 'carta', topeVigenciaEscolarMeses: 12 });
  });
});
