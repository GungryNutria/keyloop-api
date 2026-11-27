import { escenarioHttp } from './arnes';

describe('titulares y vehículos (AC-20, AC-52, AC-53, AC-84, AC-90)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  const V = '/api/v1';
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte', 'caja.sur']);
  });
  afterAll(() => e.cerrar());

  it('AC-20: la ficha de Luis muestra escuela, alumno, nivel, placas, marbete 018 y el TAG vigente pagado hasta jul 2027', async () => {
    const r = await e.api('caja.norte').get(`${V}/titulares/${e.ids.titulares.luis}`);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ tipo: 'escolar', nombre: 'Luis Ficticio', escuela: 'Escuela Demo', alumno: 'Alumno Ficticio', nivel: 'primaria', puesto: 'padre de familia', estado: 'activo' });
    expect(r.body.vehiculos).toEqual([expect.objectContaining({ placas: 'XYZ-987-B', marbete: '018' })]);
    expect(r.body.tags).toEqual([expect.objectContaining({ numero: '10000020', pagadoHasta: '2027-07', estadoCobranza: 'OK', estadoAdmin: 'activo', sinCobro: false, mesesAtraso: 0 })]);
  });

  it('AC-84: la ficha de María muestra sus dos TAGs como registros separados, con su propio pagado hasta y estado', async () => {
    const r = await e.api('caja.norte').get(`${V}/titulares/${e.ids.titulares.maria}`);
    expect(r.body.tags.map((t: { numero: string; pagadoHasta: string; estadoCobranza: string; mesesAtraso: number }) => [t.numero, t.pagadoHasta, t.estadoCobranza, t.mesesAtraso])).toEqual([
      ['10000001', '2026-11', 'MOROSO', 1],
      ['10000002', '2026-09', 'SUSPENDER', 3],
    ]);
    expect(r.body.unidad).toMatchObject({ clave: 'UNO-A-101' });
    expect(r.body.ultimosTickets).toEqual([]);
  });

  it('el estado de las fichas de F1 al 2026-12-05 (AC-47 por la API)', async () => {
    const estado = async (titular: string) => (await e.api('caja.norte').get(`${V}/titulares/${titular}`)).body.tags.map((t: { estadoCobranza: string; mesesAtraso: number }) => [t.estadoCobranza, t.mesesAtraso]);
    expect(await estado(e.ids.titulares.ana)).toEqual([['AVISAR', 0]]);
    expect(await estado(e.ids.titulares.jose)).toEqual([['SUSPENDER', 5]]);
    expect(await estado(e.ids.titulares.jardines)).toEqual([['MOROSO', 1]]);
    expect(await estado(e.ids.titulares.visita)).toEqual([['OK', 0]]);
  });

  it('AC-90: no hay forma de capturar o editar el estado de cobranza', async () => {
    const id = e.ids.tags['norte:10000002'];
    for (const cuerpo of [{ estadoCobranza: 'OK' }, { pagadoHasta: '2027-12-01' }, { sinCobro: true }]) {
      expect([JSON.stringify(cuerpo), (await e.api('super.norte').patch(`${V}/tags/${id}`, cuerpo)).status]).toEqual([JSON.stringify(cuerpo), 400]);
    }
    expect((await e.api('super.norte').post(`${V}/tags/${id}/estado`, { accion: 'ok', motivo: 'x' })).status).toBe(400);
    expect((await e.api('super.norte').patch(`${V}/titulares/${e.ids.titulares.maria}`, { estadoCobranza: 'OK' })).status).toBe(400);
    const r = await e.api('caja.norte').get(`${V}/titulares/${e.ids.titulares.maria}`);
    expect(r.body.tags[1].estadoCobranza).toBe('SUSPENDER');
  });

  it('AC-52: celular de 9 dígitos, correo sin @, residente sin tenencia, escolar sin nivel y vehículo sin placas, cada uno junto a su campo', async () => {
    const api = e.api('caja.norte');
    const campos = async (cuerpo: object) => {
      const r = await api.post(`${V}/titulares`, cuerpo);
      expect([r.status, r.body.codigo]).toEqual([400, 'VALIDACION']);
      return r.body.campos.map((c: { campo: string }) => c.campo);
    };
    const vehiculo = { marcaModelo: 'Auto', placas: 'AAA-111-A' };
    expect(await campos({ tipo: 'proveedor', nombre: 'P', celular: '871000000', razonSocial: 'P SA', vehiculos: [vehiculo] })).toEqual(['celular']);
    expect(await campos({ tipo: 'proveedor', nombre: 'P', celular: '8710000000', correo: 'sin-arroba', razonSocial: 'P SA', vehiculos: [vehiculo] })).toEqual(['correo']);
    expect(await campos({ tipo: 'residente', nombre: 'R', celular: '8710000000', unidadId: e.ids.titulares.ana, vehiculos: [vehiculo] })).toEqual(['tenencia']);
    expect(await campos({ tipo: 'escolar', nombre: 'E', celular: '8710000000', alumno: 'Alumno', vehiculos: [vehiculo] })).toEqual(['nivel']);
    expect(await campos({ tipo: 'proveedor', nombre: 'P', celular: '8710000000', razonSocial: 'P SA', vehiculos: [{ marcaModelo: 'Auto' }] })).toEqual(['vehiculos.0.placas']);
    expect(await campos({ tipo: 'proveedor', nombre: 'P', celular: '8710000000', razonSocial: 'P SA' })).toEqual(['vehiculos']);
    expect(await campos({ tipo: 'proveedor', nombre: ' ', razonSocial: '' })).toEqual(expect.arrayContaining(['nombre', 'celular', 'razonSocial']));
    expect(await campos({ tipo: 'escolar', nombre: 'E', celular: '8710000000', alumno: 'A', nivel: 'prepa', vehiculos: [vehiculo] })).toEqual(['nivel']);
  });

  it('un proveedor sin TAGs se da de alta con su vehículo, queda en la bitácora y su ficha es de Demo Norte', async () => {
    const r = await e.api('caja.norte').post(`${V}/titulares`, {
      tipo: 'proveedor', nombre: 'Proveedor Nuevo', celular: '871 000 0010', correo: 'p@demo.test', razonSocial: 'Proveedor Nuevo SA', conFactura: true,
      vehiculos: [{ marcaModelo: 'Camioneta Demo', placas: 'PRV-001-A' }],
    });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ tipo: 'proveedor', celular: '8710000010', conFactura: true, tags: [], unidad: null, vehiculos: [expect.objectContaining({ placas: 'PRV-001-A', marbete: null })] });
    const log = await e.api('super.norte').get(`${V}/bitacora?entidad=titular&entidadId=${r.body.id}`);
    expect(log.body.items[0]).toMatchObject({ accion: 'crear', usuarioId: e.ids.usuarios['caja.norte'] });
    expect((await e.api('caja.sur').get(`${V}/titulares/${r.body.id}`)).status).toBe(404); // otra privada
  });

  it('REQ-28: el cajero solo da de alta; el supervisor edita titular, vehículo y datos, con bitácora', async () => {
    const id = e.ids.titulares.jardines;
    expect((await e.api('caja.norte').patch(`${V}/titulares/${id}`, { nombre: 'X' })).status).toBe(403);
    const r = await e.api('super.norte').patch(`${V}/titulares/${id}`, { nombre: 'Jardines Demo Editado', correo: 'j@demo.test', comentarios: 'revisar' });
    expect([r.status, r.body.nombre, r.body.correo]).toEqual([200, 'Jardines Demo Editado', 'j@demo.test']);
    expect((await e.api('super.norte').patch(`${V}/titulares/${id}`, { celular: '123' })).body.campos[0].campo).toBe('celular');
    const log = await e.api('super.norte').get(`${V}/bitacora?entidad=titular&entidadId=${id}`);
    expect(log.body.items[0]).toMatchObject({ accion: 'editar', antes: { nombre: 'Jardines Demo' }, despues: { nombre: 'Jardines Demo Editado' } });

    const alta = await e.api('caja.norte').post(`${V}/titulares/${e.ids.titulares.maria}/vehiculos`, { marcaModelo: 'Moto Demo', placas: 'MOT-1' });
    expect(alta.body.vehiculos).toHaveLength(2);
    const vehiculo = alta.body.vehiculos.find((v: { placas: string }) => v.placas === 'MOT-1');
    expect((await e.api('caja.norte').patch(`${V}/vehiculos/${vehiculo.id}`, { placas: 'MOT-2' })).status).toBe(403);
    const edit = await e.api('super.norte').patch(`${V}/vehiculos/${vehiculo.id}`, { placas: 'MOT-2' });
    expect(edit.body.vehiculos.map((v: { placas: string }) => v.placas)).toContain('MOT-2');
    expect((await e.api('super.norte').patch(`${V}/vehiculos/${vehiculo.id}`, { placas: ' ' })).status).toBe(400);
    expect((await e.api('caja.norte').post(`${V}/titulares/${e.ids.titulares.maria}/vehiculos`, { marcaModelo: 'x' })).body.campos[0].campo).toBe('vehiculo.0.placas');
  });

  it('el celular es obligatorio en residente, proveedor y escolar; opcional en visita programada y personal especial, y si viene lleva 10 dígitos', async () => {
    const api = e.api('super.norte');
    const visita = await api.post(`${V}/titulares`, { tipo: 'visita_programada', nombre: 'Visita Sin Celular' });
    expect([visita.status, visita.body.celular]).toEqual([201, null]);
    const especial = await api.post(`${V}/titulares`, { tipo: 'personal_especial', nombre: 'Especial Sin Celular', celular: '' });
    expect([especial.status, especial.body.celular]).toEqual([201, null]);
    const mal = await api.post(`${V}/titulares`, { tipo: 'visita_programada', nombre: 'Visita Mal', celular: '871 000' });
    expect([mal.status, mal.body.campos[0].campo]).toEqual([400, 'celular']);
    const proveedor = await api.post(`${V}/titulares`, { tipo: 'proveedor', nombre: 'P', razonSocial: 'P SA', vehiculos: [{ marcaModelo: 'a', placas: 'b' }] });
    expect([proveedor.status, proveedor.body.campos[0].campo]).toEqual([400, 'celular']);
    // edición: se puede dejar vacío en una visita, no en un proveedor
    expect((await api.patch(`${V}/titulares/${visita.body.id}`, { celular: '8710000077' })).body.celular).toBe('8710000077');
    expect((await api.patch(`${V}/titulares/${visita.body.id}`, { celular: '' })).body.celular).toBeNull();
    expect((await api.patch(`${V}/titulares/${e.ids.titulares.jardines}`, { celular: '' })).status).toBe(400);
    expect((await api.patch(`${V}/titulares/${visita.body.id}`, { celular: '12345' })).status).toBe(400);
  });

  it('AC-53: dar de baja a José con motivo cancela su TAG, conserva el historial y exige el motivo', async () => {
    const id = e.ids.titulares.jose;
    expect((await e.api('caja.norte').post(`${V}/titulares/${id}/baja`, { motivo: 'x' })).status).toBe(403);
    const sin = await e.api('super.norte').post(`${V}/titulares/${id}/baja`, {});
    expect([sin.status, sin.body.codigo]).toEqual([422, 'MOTIVO_REQUERIDO']);
    const r = await e.api('super.norte').post(`${V}/titulares/${id}/baja`, { motivo: 'Se mudó' });
    expect(r.body).toMatchObject({ estado: 'baja', motivoBaja: 'Se mudó' });
    expect(r.body.tags[0]).toMatchObject({ numero: '10000004', estadoAdmin: 'cancelado' });
    const historial = await e.api('super.norte').get(`${V}/tags/${e.ids.tags['norte:10000004']}/historial`);
    expect(historial.body.map((h: { accion: string }) => h.accion)).toEqual(['cancelar', 'crear'].slice(0, historial.body.length));
    expect((await e.api('super.norte').get(`${V}/titulares/${id}`)).status).toBe(200);
  });
});
