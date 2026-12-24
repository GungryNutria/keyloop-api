import { conContexto } from '../src/db/contexto';
import { crearDs, escenarioHttp } from './arnes';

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

  it('REQ-34, AC-32: el teléfono de emergencia va fijo; PATCH lo acepta y lo ignora (web anterior) y solo el administrador cambia la configuración', async () => {
    const api = e.api('admin.demo');
    const FIJO = '5558867725';
    // GET devuelve el fijo aunque la columna guarde otro valor (la semilla pone 8710000099) y también a la caja.
    expect((await api.get('/api/v1/configuracion')).body.telefonoEmergencia).toBe(FIJO);
    expect((await e.api('caja.norte').get('/api/v1/configuracion')).body.telefonoEmergencia).toBe(FIJO);
    // Lo que mande la web anterior (válido, inválido, vacío, null, número) no da 400, no cambia nada y no se escribe en la columna.
    for (const v of ['8711111111', '871000009', '871-000-0099', '', null, 8710000099]) {
      const r = await api.patch('/api/v1/configuracion', { telefonoEmergencia: v });
      expect([JSON.stringify(v), r.status, r.body.telefonoEmergencia]).toEqual([JSON.stringify(v), 200, FIJO]);
    }
    expect((await api.patch('/api/v1/configuracion', { diasAviso: 5, telefonoEmergencia: '8711111111' })).body).toMatchObject({ diasAviso: 5, telefonoEmergencia: FIJO });
    const ds = crearDs(e.base.urlApp, 2);
    await ds.initialize();
    const [fila] = await conContexto(ds, { empresaId: e.ids.empresas.innovaccess, privadas: [e.ids.privadas.norte], rol: 'supervisor' }, (m) =>
      m.query('SELECT telefono_emergencia AS tel FROM privadas WHERE id = $1', [e.ids.privadas.norte]),
    );
    await ds.destroy();
    expect(fila.tel).toBe('8710000099'); // la columna queda como estaba: ya no se escribe
    // La regla de permisos sigue: solo el administrador cambia la configuración.
    expect((await e.api('super.norte').patch('/api/v1/configuracion', { telefonoEmergencia: '8711111111' })).status).toBe(403);
    expect((await e.api('caja.norte').patch('/api/v1/configuracion', { telefonoEmergencia: '8711111111' })).status).toBe(403);
    const log = await e.api('super.norte').get('/api/v1/bitacora?entidad=configuracion');
    expect(log.body.items.some((i: { despues: Record<string, unknown> }) => 'telefonoEmergencia' in i.despues)).toBe(false);
  });

  it('la configuración de otra privada no se toca', async () => {
    await e.api('admin.demo').put('/api/v1/sesion/privada', { privadaId: e.ids.privadas.sur });
    expect((await e.api('admin.demo').get('/api/v1/configuracion')).body).toMatchObject({ nombre: 'Demo Sur', mesesGracia: 1, formatoTicket: 'carta', topeVigenciaEscolarMeses: 12 });
  });

  it('spec 007, AC-6: el día de inicio del periodo (1 a 28) lo cambia solo el administrador; GET da el día y el periodo en curso', async () => {
    const api = e.api('admin.demo');
    // El caso anterior deja a admin.demo en Demo Sur: sin esto el PATCH cambiaría Sur y la caja de Norte leería otra privada.
    await api.put('/api/v1/sesion/privada', { privadaId: e.ids.privadas.norte });
    const antes = (await api.get('/api/v1/configuracion')).body;
    expect([antes.privadaId, antes.diaInicioPeriodo, antes.hoy, antes.periodoEnCurso]).toEqual([e.ids.privadas.norte, 1, '2026-12-05', '2026-12']);
    for (const mal of [0, 29, 1.5, '15']) {
      const r = await api.patch('/api/v1/configuracion', { diaInicioPeriodo: mal });
      expect([JSON.stringify(mal), r.status, r.body.codigo, r.body.campos?.[0]?.campo, r.body.campos?.[0]?.mensaje])
        .toEqual([JSON.stringify(mal), 400, 'VALIDACION', 'diaInicioPeriodo', 'El día de inicio del periodo va del 1 al 28.']);
    }
    for (const u of ['caja.norte', 'super.norte']) {
      const r = await e.api(u).patch('/api/v1/configuracion', { diaInicioPeriodo: 15 });
      expect([u, r.status, r.body.codigo]).toEqual([u, 403, 'SIN_PERMISO']);
    }
    expect((await api.get('/api/v1/configuracion')).body.diaInicioPeriodo).toBe(1); // nada cambió

    const r = await api.patch('/api/v1/configuracion', { diaInicioPeriodo: 15 });
    expect([r.status, r.body.privadaId, r.body.diaInicioPeriodo, r.body.periodoEnCurso]).toEqual([200, e.ids.privadas.norte, 15, '2026-11']); // 2026-12-05 cae en el periodo que inició el 15 nov
    // lo que cambió el administrador lo ve la caja de la misma privada, en otra sesión
    const leida = (await e.api('caja.norte').get('/api/v1/configuracion')).body;
    expect([leida.privadaId, leida.diaInicioPeriodo, leida.periodoEnCurso]).toEqual([e.ids.privadas.norte, 15, '2026-11']);
    const log = await e.api('super.norte').get('/api/v1/bitacora?entidad=configuracion');
    expect(log.body.items[0]).toMatchObject({ accion: 'cambiar', antes: { diaInicioPeriodo: 1 }, despues: { diaInicioPeriodo: 15 } });
    expect(Object.keys(log.body.items[0].antes)).toEqual(['diaInicioPeriodo']);

    // la otra privada no se tocó
    await api.put('/api/v1/sesion/privada', { privadaId: e.ids.privadas.sur });
    expect((await api.get('/api/v1/configuracion')).body).toMatchObject({ privadaId: e.ids.privadas.sur, diaInicioPeriodo: 1, periodoEnCurso: '2026-12' });
    await api.put('/api/v1/sesion/privada', { privadaId: e.ids.privadas.norte });
    expect((await api.patch('/api/v1/configuracion', { diaInicioPeriodo: 1 })).body.periodoEnCurso).toBe('2026-12');
  });
});
