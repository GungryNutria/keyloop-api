import { escenarioHttp } from './arnes';

describe('completar un dato opcional vacío (AC-123, REQ-129)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  const V = '/api/v1';
  beforeAll(async () => {
    e = await escenarioHttp(['super.norte', 'caja.norte', 'caja.sur']);
  });
  afterAll(() => e.cerrar());

  it('AC-123: el cajero completa lo vacío con la validación del alta, no cambia lo capturado y la bitácora registra cada dato', async () => {
    const caja = e.api('caja.norte');
    const unidadId = (await caja.get(`${V}/titulares/${e.ids.titulares.ana}`)).body.unidad.id;
    const rosa = (await caja.post(`${V}/titulares`, { tipo: 'residente', nombre: 'Rosa Pendiente', unidadId })).body;
    const completar = (usuario: string, cuerpo: object, id = rosa.id) => e.api(usuario).post(`${V}/titulares/${id}/completar`, cuerpo);

    // La validación del alta: un celular de 9 dígitos se rechaza junto al campo, y no se escribe nada
    const mal = await completar('caja.norte', { celular: '871000006', tenencia: 'inquilino' });
    expect([mal.status, mal.body.campos.map((c: { campo: string }) => c.campo)]).toEqual([400, ['celular']]);
    expect((await caja.get(`${V}/titulares/${rosa.id}`)).body).toMatchObject({ celular: null, tenencia: null });
    expect((await completar('caja.norte', { tenencia: 'okupa' })).body.campos[0].campo).toBe('tenencia');
    expect((await completar('caja.norte', { celular: '' })).body.campos[0].campo).toBe('celular');
    expect((await completar('caja.norte', {})).body.campos[0].campo).toBe('cuerpo');
    expect((await completar('caja.norte', { razonSocial: 'No aplica SA' })).body.campos[0].campo).toBe('razonSocial'); // es residente
    expect((await completar('caja.norte', { nombre: 'Otro' })).status).toBe(400); // solo los datos opcionales

    // Completa lo vacío
    const ok = await completar('caja.norte', { celular: '871 000 0060', tenencia: 'inquilino', correo: ' Rosa@Demo.Test ' });
    expect([ok.status, ok.body.celular, ok.body.tenencia, ok.body.correo]).toEqual([200, '8710000060', 'inquilino', 'rosa@demo.test']);

    // Cambiar lo ya capturado es de un supervisor: 409 y no se escribe nada (todo o nada)
    const ya = await completar('caja.norte', { celular: '8710000099', correo: 'otro@demo.test' });
    expect([ya.status, ya.body.codigo, ya.body.detalles.campos]).toEqual([409, 'DATO_YA_CAPTURADO', ['celular', 'correo']]);
    expect(ya.body.mensaje).toContain('supervisor');
    expect((await caja.get(`${V}/titulares/${rosa.id}`)).body).toMatchObject({ celular: '8710000060', correo: 'rosa@demo.test' });
    expect((await e.api('super.norte').patch(`${V}/titulares/${rosa.id}`, { celular: '8710000099' })).body.celular).toBe('8710000099');

    // Vehículo: sin placas se completan; con placas no se cambian
    const conVehiculo = await caja.post(`${V}/titulares/${rosa.id}/vehiculos`, { marcaModelo: 'Auto Demo' });
    const vehiculo = conVehiculo.body.vehiculos[0];
    expect(vehiculo).toMatchObject({ marcaModelo: 'Auto Demo', placas: null });
    const completarVeh = (usuario: string, cuerpo: object) => e.api(usuario).post(`${V}/vehiculos/${vehiculo.id}/completar`, cuerpo);
    expect((await completarVeh('caja.norte', { placas: '' })).body.campos[0].campo).toBe('placas');
    expect((await completarVeh('caja.norte', { marcaModelo: 'Otro' })).body.detalles.campos).toEqual(['marcaModelo']);
    const conPlacas = await completarVeh('caja.norte', { placas: 'QWE-123-A' });
    expect([conPlacas.status, conPlacas.body.vehiculos[0].placas]).toEqual([200, 'QWE-123-A']);
    const cambio = await completarVeh('caja.norte', { placas: 'ZZZ-000-Z' });
    expect([cambio.status, cambio.body.codigo, cambio.body.detalles.campos]).toEqual([409, 'DATO_YA_CAPTURADO', ['placas']]);
    expect((await e.api('caja.sur').post(`${V}/vehiculos/${vehiculo.id}/completar`, { marcaModelo: 'x' })).status).toBe(404); // otra privada

    // La bitácora registra cada dato completado, con quién
    const log = (await e.api('super.norte').get(`${V}/bitacora?entidad=titular&entidadId=${rosa.id}`)).body.items;
    expect(log.find((x: { accion: string }) => x.accion === 'completar')).toMatchObject({ usuarioId: e.ids.usuarios['caja.norte'], antes: { celular: null, tenencia: null, correo: null }, despues: { celular: '8710000060', tenencia: 'inquilino', correo: 'rosa@demo.test' } });
    const logVeh = (await e.api('super.norte').get(`${V}/bitacora?entidad=vehiculo&entidadId=${vehiculo.id}`)).body.items;
    expect(logVeh.find((x: { accion: string }) => x.accion === 'completar')).toMatchObject({ usuarioId: e.ids.usuarios['caja.norte'], antes: { placas: null }, despues: { placas: 'QWE-123-A' } });
  });
});
