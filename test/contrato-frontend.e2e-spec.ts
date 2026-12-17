import sharp from 'sharp';
import { escenarioHttp } from './arnes';

describe('huecos del contrato que pidió el frontend', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  const V = '/api/v1';
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte']);
  });
  afterAll(() => e.cerrar());

  it('GET /configuracion dice de dónde sale el logo: null, empresa o privada', async () => {
    const origen = async () => (await e.api('caja.norte').get(`${V}/configuracion`)).body.logo;
    expect(await origen()).toEqual({ origen: null });
    const png = await sharp({ create: { width: 100, height: 100, channels: 4, background: '#336699' } }).png().toBuffer();
    await e.api('admin.demo').subir(`${V}/configuracion/logo?ambito=empresa`, png);
    expect(await origen()).toEqual({ origen: 'empresa' });
    await e.api('admin.demo').subir(`${V}/configuracion/logo?ambito=privada`, png);
    expect(await origen()).toEqual({ origen: 'privada' });
    expect((await e.api('admin.demo').patch(`${V}/configuracion`, { diasAviso: 9 })).body.logo).toEqual({ origen: 'privada' });
    await e.api('admin.demo').delete(`${V}/configuracion/logo?ambito=privada`);
    expect(await origen()).toEqual({ origen: 'empresa' });
  });

  it('GET /configuracion trae el "hoy" de la privada y su zona horaria (KEYLOOP_HOY en pruebas)', async () => {
    const c = (await e.api('caja.norte').get(`${V}/configuracion`)).body;
    expect([c.hoy, c.zonaHoraria]).toEqual(['2026-12-05', 'America/Monterrey']);
    expect((await e.api('admin.demo').patch(`${V}/configuracion`, { diasAviso: 8 })).body.hoy).toBe('2026-12-05');
  });

  it('la lista de tickets trae el nombre del cajero', async () => {
    await e.api('caja.norte').post(`${V}/tickets`, { titularId: e.ids.titulares.ana, renglones: [], extras: { portaTag: 1 }, metodo: 'efectivo', totalEsperadoCentavos: 3000 }).set('Idempotency-Key', 'cf-1');
    const r = await e.api('super.norte').get(`${V}/tickets`);
    expect(r.body.items[0]).toMatchObject({ cajeroId: e.ids.usuarios['caja.norte'], cajeroNombre: 'caja.norte' });
  });

  it('cada TAG de la ficha, de la unidad y del cambio de estado trae su vehículo', async () => {
    const ficha = (await e.api('caja.norte').get(`${V}/titulares/${e.ids.titulares.maria}`)).body;
    const uno = ficha.tags.find((t: { numero: string }) => t.numero === '10000001');
    expect(uno.vehiculo).toEqual({ id: expect.any(String), descripcion: 'Auto Demo', placas: 'ABC-123-A' });
    expect(ficha.tags.find((t: { numero: string }) => t.numero === '10000002').vehiculo).toBeNull();
    const luis = (await e.api('caja.norte').get(`${V}/titulares/${e.ids.titulares.luis}`)).body;
    expect(luis.tags[0].vehiculo).toMatchObject({ placas: 'XYZ-987-B' });

    const unidad = (await e.api('caja.norte').get(`${V}/busqueda?q=${encodeURIComponent('uno a 101')}`)).body.resultados.find((x: { tipo: string }) => x.tipo === 'unidad');
    const deUnidad = (await e.api('caja.norte').get(`${V}/unidades/${unidad.id}`)).body;
    expect(deUnidad.titulares[0].tags.find((t: { numero: string }) => t.numero === '10000001').vehiculo).toMatchObject({ placas: 'ABC-123-A' });

    const cancelado = await e.api('super.norte').post(`${V}/tags/${e.ids.tags['norte:10000001']}/estado`, { accion: 'cancelar', motivo: 'Prueba' });
    expect(cancelado.body).toMatchObject({ estadoAdmin: 'cancelado', noReactivable: null, vehiculo: { descripcion: 'Auto Demo', placas: 'ABC-123-A' } });
    const estado = await e.api('super.norte').post(`${V}/tags/${e.ids.tags['norte:10000001']}/estado`, { accion: 'reactivar', motivo: 'Prueba' });
    expect(estado.body).toMatchObject({ estadoAdmin: 'activo', noReactivable: null, bajaEn: null });
    expect(estado.body.vehiculo).toMatchObject({ descripcion: 'Auto Demo', placas: 'ABC-123-A' });
  });
});
