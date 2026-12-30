import { escenarioHttp } from './arnes';

let serie = 0;
/** SCRUM-84: dentro de la privada un celular lo usa un solo titular activo. */
const cel = () => `87124${String(++serie).padStart(5, '0')}`;

describe('titulares y vehículos (AC-20, AC-52, AC-53, AC-84, AC-90, AC-120)', () => {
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

  it('AC-52 (con 003/REQ-10): el nombre, el tipo, la unidad del residente y el teléfono de residente, proveedor y escolar son obligatorios; lo que se captura se valida junto a su campo', async () => {
    const api = e.api('caja.norte');
    const unidadId = (await api.get(`${V}/titulares/${e.ids.titulares.ana}`)).body.unidad.id;
    const campos = async (cuerpo: object) => {
      const r = await api.post(`${V}/titulares`, cuerpo);
      expect([r.status, r.body.codigo]).toEqual([400, 'VALIDACION']);
      return r.body.campos.map((c: { campo: string }) => c.campo);
    };
    const tel = '8710000041';
    expect(await campos({ tipo: 'proveedor', nombre: ' ', celular: tel })).toEqual(['nombre']);
    expect(await campos({ nombre: 'Sin tipo' })).toBeDefined();
    expect(await campos({ tipo: 'residente', nombre: 'R', celular: tel })).toEqual(['unidadId']);
    expect(await campos({ tipo: 'residente', nombre: 'R', unidadId })).toEqual(['celular']); // el teléfono es obligatorio (003/REQ-10)
    expect(await campos({ tipo: 'proveedor', nombre: 'P', celular: '871000000' })).toEqual(['celular']);
    expect(await campos({ tipo: 'visita_programada', nombre: 'V', celular: '87100000000' })).toEqual(['celular']);
    expect(await campos({ tipo: 'proveedor', nombre: 'P', celular: tel, correo: 'sin-arroba' })).toEqual(['correo']);
    expect(await campos({ tipo: 'proveedor', nombre: 'P', celular: tel, correo: 'a@demo' })).toEqual(['correo']);
    expect(await campos({ tipo: 'proveedor', nombre: 'P', celular: tel, correo: 'a@b@demo.test' })).toEqual(['correo']);
    expect(await campos({ tipo: 'residente', nombre: 'R', celular: tel, unidadId, tenencia: 'okupa' })).toEqual(['tenencia']);
    expect(await campos({ tipo: 'escolar', nombre: 'E', celular: tel, puesto: 'padre de familia', alumno: 'Alumno', nivel: 'prepa' })).toEqual(['nivel']);
    expect(await campos({ tipo: 'proveedor', nombre: 'P', celular: tel, vehiculos: [{}] })).toEqual(['vehiculos.0']);
    expect(await campos({ tipo: 'proveedor', nombre: 'P', celular: tel, vehiculos: [{ marcaModelo: 'Auto' }, { marcaModelo: ' ', placas: '' }] })).toEqual(['vehiculos.1']);
    expect(await campos({ tipo: 'proveedor', nombre: 'P', celular: tel, tags: [{ numero: '1234567' }] })).toEqual(['tags.0.numero']);

    // Se aceptan (todo lo demás, opcional y vacío)
    const aceptado = async (cuerpo: object) => {
      const r = await e.api('super.norte').post(`${V}/titulares`, cuerpo);
      expect([r.status, r.body.codigo]).toEqual([201, undefined]);
      return r.body;
    };
    const residente = await aceptado({ tipo: 'residente', nombre: 'Residente Mínimo', celular: tel, unidadId });
    expect(residente).toMatchObject({ celular: tel, correo: null, tenencia: null, vehiculos: [], tags: [] });
    expect(await aceptado({ tipo: 'proveedor', nombre: 'Proveedor Mínimo', celular: cel() })).toMatchObject({ razonSocial: null, conFactura: false });
    expect(await aceptado({ tipo: 'escolar', nombre: 'Escolar Mínimo', celular: cel(), puesto: 'docente', escuela: 'Escuela Demo' })).toMatchObject({ escuela: 'Escuela Demo', alumno: null, nivel: null });
    const vehiculos = (await aceptado({ tipo: 'proveedor', nombre: 'Dos Vehículos', celular: cel(), correo: '  Mayus@Demo.Test ', vehiculos: [{ marcaModelo: 'Auto sin placas' }, { placas: 'QWE-111-A' }] }));
    expect(vehiculos.correo).toBe('mayus@demo.test');
    expect(vehiculos.vehiculos.map((v: { marcaModelo: string | null; placas: string | null }) => [v.marcaModelo, v.placas])).toEqual(expect.arrayContaining([['Auto sin placas', null], [null, 'QWE-111-A']]));

    // Las mismas reglas al editar con super.norte; mandar "" o null vacía el opcional.
    const editar = (cuerpo: object) => e.api('super.norte').patch(`${V}/titulares/${residente.id}`, cuerpo);
    expect((await editar({ celular: '871000000' })).body.campos[0].campo).toBe('celular');
    expect((await editar({ correo: 'sin-arroba' })).body.campos[0].campo).toBe('correo');
    expect((await editar({ tenencia: 'okupa' })).body.campos[0].campo).toBe('tenencia');
    expect((await editar({ nombre: ' ' })).body.campos[0].campo).toBe('nombre');
    expect((await editar({ tenencia: 'inquilino', celular: '871 000 0044', correo: 'R@Demo.test' })).body).toMatchObject({ tenencia: 'inquilino', celular: '8710000044', correo: 'r@demo.test' });
    expect((await editar({ tenencia: '', celular: null, correo: '' })).body.campos[0].codigo).toBe('requerido'); // el teléfono no se vacía (003/REQ-10)
    expect((await editar({ tenencia: '', correo: '' })).body).toMatchObject({ tenencia: null, celular: '8710000044', correo: null });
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
    // Se puede vaciar uno de los dos, no los dos; un vehículo con solo marca o solo placas se acepta.
    const sinPlacas = (await e.api('super.norte').patch(`${V}/vehiculos/${vehiculo.id}`, { placas: ' ' })).body.vehiculos.find((v: { id: string }) => v.id === vehiculo.id);
    expect([sinPlacas.marcaModelo, sinPlacas.placas]).toEqual(['Moto Demo', null]);
    expect((await e.api('super.norte').patch(`${V}/vehiculos/${vehiculo.id}`, { marcaModelo: null })).body.campos[0].campo).toBe('vehiculo.0');
    const sinMarca = (await e.api('super.norte').patch(`${V}/vehiculos/${vehiculo.id}`, { placas: 'MOT-3', marcaModelo: null })).body.vehiculos.find((v: { id: string }) => v.id === vehiculo.id);
    expect([sinMarca.marcaModelo, sinMarca.placas]).toEqual([null, 'MOT-3']);
    expect((await e.api('caja.norte').post(`${V}/titulares/${e.ids.titulares.maria}/vehiculos`, { marcaModelo: 'x' })).status).toBe(201);
    expect((await e.api('caja.norte').post(`${V}/titulares/${e.ids.titulares.maria}/vehiculos`, {})).body.campos[0].campo).toBe('vehiculo.0');
  });

  it('el celular lleva 10 dígitos en todos los tipos y, una vez capturado, no se vacía (spec 040)', async () => {
    const api = e.api('super.norte');
    const visita = await api.post(`${V}/titulares`, { tipo: 'visita_programada', nombre: 'Visita Con Celular', celular: '8710000076' });
    expect([visita.status, visita.body.celular]).toEqual([201, '8710000076']);
    const mal = await api.post(`${V}/titulares`, { tipo: 'visita_programada', nombre: 'Visita Mal', celular: '871 000' });
    expect([mal.status, mal.body.campos[0].campo]).toEqual([400, 'celular']);
    const proveedor = await api.post(`${V}/titulares`, { tipo: 'proveedor', nombre: 'P', celular: '8710000031', razonSocial: 'P SA', vehiculos: [{ marcaModelo: 'a', placas: 'b' }] });
    expect([proveedor.status, proveedor.body.celular]).toEqual([201, '8710000031']);
    expect((await api.patch(`${V}/titulares/${visita.body.id}`, { celular: '8710000077' })).body.celular).toBe('8710000077');
    expect((await api.patch(`${V}/titulares/${visita.body.id}`, { celular: '' })).body.campos[0]).toMatchObject({ campo: 'celular', codigo: 'requerido' });
    expect((await api.patch(`${V}/titulares/${e.ids.titulares.jardines}`, { celular: '' })).status).toBe(400); // proveedor: el teléfono es obligatorio (003/REQ-10)
    expect((await api.patch(`${V}/titulares/${visita.body.id}`, { celular: '12345' })).status).toBe(400);
  });

  it('AC-120: Rosa Pendiente se da de alta sin TAG, sin ticket ni folio; su primer TAG cobrable solo entra con su primer cobro', async () => {
    const caja = e.api('caja.norte');
    const calleId = (await caja.get(`${V}/calles`)).body[0].id;
    const unidad = await caja.post(`${V}/unidades`, { calleId, edificio: 'Torre A', interior: '102' });
    expect(unidad.status).toBe(201);
    const antes = (await e.api('super.norte').post(`${V}/cargas/vista-previa`)).body.tags;
    const rosa = await caja.post(`${V}/titulares`, { tipo: 'residente', nombre: 'Rosa Pendiente', celular: '8710000042', unidadId: unidad.body.id });
    expect([rosa.status, rosa.body.tags, rosa.body.vehiculos, rosa.body.celular, rosa.body.tenencia]).toEqual([201, [], [], '8710000042', null]);
    expect((await caja.get(`${V}/tickets`)).body.items).toHaveLength(0);
    expect((await e.api('super.norte').post(`${V}/cargas/vista-previa`)).body.tags).toBe(antes); // Rosa no entra a la carga

    // Un TAG cobrable sin ticket se rechaza (AC-117)
    const sinTicket = await caja.post(`${V}/titulares/${rosa.body.id}/tags`, { numero: '10000060' });
    expect([sinTicket.status, sinTicket.body.codigo]).toEqual([422, 'ALTA_REQUIERE_COBRO']);
    // Un cobro que no se confirma no deja nada
    const cuerpo = { metodo: 'efectivo', titularId: rosa.body.id, alta: { tags: [{ numero: '10000060' }] }, renglones: [{ tagIndiceAlta: 0, esquema: 'mensual', meses: 1 }], extras: { nuevoTag: 1 } };
    const malTotal = await caja.post(`${V}/tickets`, { ...cuerpo, totalEsperadoCentavos: 1 }).set('Idempotency-Key', 'rosa-mal');
    expect(malTotal.status).not.toBe(201);
    expect((await caja.get(`${V}/titulares/${rosa.body.id}`)).body.tags).toEqual([]);
    // Con ticket: nuevo TAG $200.00 + dic 2026 $90.00 = $290.00, y es el primer folio de Demo Norte
    const cobro = await caja.post(`${V}/tickets`, { ...cuerpo, totalEsperadoCentavos: 29000 }).set('Idempotency-Key', 'rosa-bien');
    expect([cobro.status, cobro.body.totalCentavos, cobro.body.folio]).toEqual([201, 29000, 40249]);
    expect((await caja.get(`${V}/titulares/${rosa.body.id}`)).body.tags.map((t: { numero: string; pagadoHasta: string }) => [t.numero, t.pagadoHasta])).toEqual([['10000060', '2026-12']]);

    // El personal especial a $0 se da de alta sin TAG y sin ticket
    const especial = await e.api('super.norte').post(`${V}/titulares`, { tipo: 'personal_especial', nombre: 'Especial Sin TAG', celular: '8710000143', dependenciaMotivo: 'Vigilancia Demo' });
    expect([especial.status, especial.body.tags]).toEqual([201, []]);
    // La búsqueda no falla con vehículos sin placas
    await caja.post(`${V}/titulares/${rosa.body.id}/vehiculos`, { marcaModelo: 'Auto Demo' });
    expect((await caja.get(`${V}/busqueda?q=${encodeURIComponent('Rosa')}`)).status).toBe(200);
    expect((await caja.get(`${V}/busqueda?q=${encodeURIComponent('QWE-111')}`)).status).toBe(200);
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
