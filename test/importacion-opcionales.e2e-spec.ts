import ExcelJS from 'exceljs';
import { escenarioHttp, conDesde } from './arnes';

type Fila = (string | number)[];

async function xlsx(hojas: Record<string, Fila[]>): Promise<Buffer> {
  const libro = new ExcelJS.Workbook();
  for (const [nombre, filas] of Object.entries(hojas)) {
    const ws = libro.addWorksheet(nombre);
    filas.forEach((f) => ws.addRow(f));
  }
  return Buffer.from(await libro.xlsx.writeBuffer());
}

const CALLES: Fila[] = [['nombre', 'clave_corta'], ['Calle Uno', 'UNO']];
const ENC_TIT: Fila = ['clave_externa', 'tipo', 'nombre', 'celular', 'correo', 'calle', 'edificio', 'interior', 'tenencia'];
const ENC_VEH: Fila = ['titular', 'marca_modelo', 'placas'];
const ENC_TAG: Fila = ['numero', 'titular', 'placas', 'marca_modelo', 'pagado_hasta', 'estatus'];

/** Primera versión del archivo (AC-121): todos los casos opcionales y dos filas con el mismo TAG. */
const V1 = {
  Calles: CALLES,
  Titulares: [
    ENC_TIT,
    ['K-A', 'residente', 'Sin Celular Demo', '', '', 'Calle Uno', 'Torre A', '301', ''],
    ['K-B', 'residente', 'Celular Corto Demo', '87100000', '', 'Calle Uno', 'Torre A', '302', 'propietario'],
    ['K-C', 'proveedor', 'Correo Malo Demo', '8710000303', 'sin-arroba', '', '', '', ''],
    ['K-D', 'residente', 'Varios Autos Demo', '8710000304', 'Dueno@Demo.Test', 'Calle Uno', 'Torre A', '303', 'inquilino'],
    ['K-E', 'proveedor', 'Sin Tag Demo', '8710000305', '', '', '', '', ''],
    ['K-F', 'residente', 'Titular Que Falta Demo', '8710000306', '', 'Calle Uno', 'Torre A', '304', 'propietario'],
  ],
  Vehiculos: [
    ENC_VEH,
    ['K-D', 'Auto Demo', ''],
    ['K-D', '', 'QWE-111-A'],
    ['K-D', 'Carrito Azul', 'QWE-222-A'],
    ['K-D', '', ''],
  ],
  Tags: [
    ENC_TAG,
    ['70000001', 'K-A', '', '', '2026-12', 'OK'],
    ['70000002', 'K-B', '', '', '2026-10', 'OK'],
    ['70000003', 'K-C', '', '', '2026-12', 'OK'],
    ['70000004', 'K-D', '', 'Auto Demo', '2026-12', 'OK'],
    ['70000005', 'K-D', 'QWE-111-A', '', '2026-12', 'OK'],
    ['70000005', 'K-A', '', '', '2026-12', 'OK'],
    ['70000006', 'K-F', '', '', '2026-12', 'OK'],
    ['70000008', 'K-D', '', 'Camión', '2026-12', 'OK'],
  ],
};

/** Versión más nueva (AC-122): filas reordenadas, un titular nuevo al inicio y otro que ya no viene, K-C con otra clave, "Auto Demo" con placas y el TAG cobrado con su pagado hasta viejo. */
const V2 = {
  Calles: CALLES,
  Titulares: [
    ENC_TIT,
    ['K-N', 'residente', 'Titular Nuevo Demo', '8710000307', '', 'Calle Uno', 'Torre A', '305', 'propietario'],
    ['K-E', 'proveedor', 'Sin Tag Demo', '8710000305', '', '', '', '', ''],
    ['K-D', 'residente', 'Varios Autos Demo', '8710000304', 'Dueno@Demo.Test', 'Calle Uno', 'Torre A', '303', 'inquilino'],
    ['K-C2', 'proveedor', 'Correo Malo Demo', '8710000303', 'sin-arroba', '', '', '', ''],
    ['K-B', 'residente', 'Celular Corto Demo', '87100000', '', 'Calle Uno', 'Torre A', '302', 'propietario'],
    ['K-A', 'residente', 'Sin Celular Demo', '', '', 'Calle Uno', 'Torre A', '301', ''],
  ],
  Vehiculos: [
    ENC_VEH,
    ['K-D', 'Carrito Azul', 'QWE-222-A'],
    ['K-D', 'Auto Demo', 'QWE-333-A'],
    ['K-D', '', 'QWE-111-A'],
  ],
  Tags: [
    ENC_TAG,
    ['70000008', 'K-D', '', 'Camión', '2026-12', 'OK'],
    ['70000005', 'K-D', 'QWE-111-A', '', '2026-12', 'OK'],
    ['70000004', 'K-D', 'QWE-333-A', '', '2026-12', 'OK'],
    ['70000003', 'K-C2', '', '', '2026-12', 'OK'],
    ['70000002', 'K-B', '', '', '2026-10', 'OK'],
    ['70000001', 'K-A', '', '', '2026-12', 'OK'],
  ],
};

describe('importación con opcionales y reimportación encima (AC-121, AC-122; REQ-127, REQ-128)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  const V = '/api/v1';
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte']);
  });
  afterAll(() => e.cerrar());

  const subir = async (hojas: Record<string, Fila[]>, nombre = 'archivo.xlsx') => e.api('admin.demo').enviarArchivo(`${V}/importaciones`, await xlsx(hojas), nombre);
  const confirmar = (id: string) => e.api('admin.demo').post(`${V}/importaciones/${id}/confirmar`);
  const ficha = async (id: string) => (await e.api('caja.norte').get(`${V}/titulares/${id}`)).body;
  const porTag = async (n: string) => (await e.api('caja.norte').get(`${V}/busqueda?q=${n}`)).body.resultados.find((r: { tipo: string }) => r.tipo === 'tag');
  const porNombre = async (nombre: string) => (await e.api('caja.norte').get(`${V}/busqueda?q=${encodeURIComponent(nombre)}`)).body.resultados.find((r: { tipo: string }) => r.tipo === 'titular');

  it('AC-121: errores solo lo obligatorio; celular, correo, vehículo vacío y marca ambigua son advertencias; al confirmar lo opcional queda vacío (el teléfono, con el provisional), no con relleno', async () => {
    const r = await subir(V1);
    expect(r.status).toBe(201);
    expect(r.body.errores).toEqual([{ hoja: 'Tags', fila: 7, columna: 'numero', motivo: 'El TAG está repetido en el archivo.' }]);
    expect(r.body.advertencias).toEqual([
      { hoja: 'Titulares', fila: 2, columna: 'celular', motivo: 'Teléfono: vacío. Se importa con teléfono provisional.' }, // 003/REQ-15: residente sin teléfono
      { hoja: 'Titulares', fila: 3, columna: 'celular', motivo: 'Teléfono: 87100000 no tiene 10 dígitos. Se importa con teléfono provisional.' },
      { hoja: 'Titulares', fila: 4, columna: 'correo', motivo: expect.stringContaining('sin-arroba') },
      { hoja: 'Vehiculos', fila: 5, columna: 'marca_modelo', motivo: expect.stringContaining('no trae marca ni placas') },
      { hoja: 'Tags', fila: 9, columna: 'marca_modelo', motivo: expect.stringContaining('Camión') },
    ]);
    expect(r.body.conteos).toMatchObject({ conError: 1, conAdvertencia: 5, conservados: 0 });
    expect(r.body.titularesNuevos).toBe(6);
    expect((await confirmar(r.body.id)).status).toBe(200);

    const b = await ficha((await porTag('70000002')).titularId);
    expect([b.nombre, b.celular]).toEqual(['Celular Corto Demo', null]);
    const c = await ficha((await porTag('70000003')).titularId);
    expect(c.correo).toBeNull();
    const d = await ficha((await porTag('70000004')).titularId);
    expect(d.correo).toBe('dueno@demo.test');
    expect(d.vehiculos.map((v: { marcaModelo: string | null; placas: string | null }) => `${v.marcaModelo}|${v.placas}`).sort()).toEqual(['Auto Demo|null', 'Carrito Azul|QWE-222-A', 'null|QWE-111-A']);
    expect(d.tags.find((t: { numero: string }) => t.numero === '70000004').vehiculo).toMatchObject({ descripcion: 'Auto Demo', placas: null });
    expect(d.tags.find((t: { numero: string }) => t.numero === '70000005').vehiculo).toMatchObject({ placas: 'QWE-111-A' });
    expect(d.tags.find((t: { numero: string }) => t.numero === '70000008').vehiculo).toBeNull(); // sin vehículo, con advertencia
    const sinTag = await ficha((await porNombre('Sin Tag Demo')).id);
    expect([sinTag.nombre, sinTag.tags]).toEqual(['Sin Tag Demo', []]);
    expect((await porTag('70000005')).titularId).toBe(d.id); // el TAG repetido es de la primera fila
  });

  it('AC-122: un archivo más nuevo se importa encima sin duplicar, completa sin borrar y conserva el TAG cobrado; reimportarlo da 0 nuevos y 0 actualizados', async () => {
    // Lo que pasó en Keyloop después de la primera importación: cobro de dic 2026 y un celular completado.
    const b = await ficha((await porTag('70000002')).titularId);
    const cobro = await e.api('caja.norte').post(`${V}/tickets`, await conDesde(e.api('caja.norte'), { metodo: 'efectivo', totalEsperadoCentavos: 18000, titularId: b.id, renglones: [{ tagId: b.tags[0].id, esquema: 'mensual', meses: 2 }] })).set('Idempotency-Key', 'cobro-b');
    expect([cobro.status, cobro.body.tags[0].pagadoHastaNuevo]).toEqual([201, '2026-12']);
    const a = await ficha((await porTag('70000001')).titularId);
    expect((await e.api('super.norte').patch(`${V}/titulares/${a.id}`, { celular: '8710000301' })).status).toBe(200);
    const faltante = await porTag('70000006');

    const r = await subir(V2, 'nuevo.xlsx');
    expect(r.body.errores).toEqual([]);
    expect(r.body.titularesNuevos).toBe(1);
    expect(r.body.porHoja.Titulares).toEqual({ nuevas: 1, actualizadas: 1, sinCambios: 4, conError: 0 }); // K-C2 toma su clave por el ancla de su TAG
    expect(r.body.porHoja.Vehiculos).toEqual({ nuevas: 0, actualizadas: 1, sinCambios: 2, conError: 0 });
    expect(r.body.conteos.conservados).toBe(1);
    expect(r.body.tags.find((t: { numero: string }) => t.numero === '70000002')).toMatchObject({ accion: 'conservado', pagadoHasta: '2026-12' });
    expect((await confirmar(r.body.id)).status).toBe(200);

    const d = await ficha((await porTag('70000004')).titularId);
    expect(d.vehiculos.map((v: { placas: string | null }) => v.placas).sort()).toEqual(['QWE-111-A', 'QWE-222-A', 'QWE-333-A']); // se completó, no se creó otro
    expect(d.vehiculos.find((v: { placas: string }) => v.placas === 'QWE-333-A').marcaModelo).toBe('Auto Demo');
    expect((await ficha(a.id)).celular).toBe('8710000301'); // el vacío del archivo no borra lo que completó la caja
    const bDespues = await ficha(b.id);
    expect(bDespues.tags[0]).toMatchObject({ pagadoHasta: '2026-12', estadoAdmin: 'activo' });
    expect((await ficha((await porTag('70000003')).titularId)).nombre).toBe('Correo Malo Demo'); // sin duplicar a K-C
    expect(await porNombre('Titular Nuevo Demo')).toBeDefined();
    expect((await ficha(faltante.titularId)).nombre).toBe('Titular Que Falta Demo'); // lo que ya no viene queda como estaba

    // Mismo archivo otra vez: 0 nuevos y 0 actualizados
    const otra = await subir(V2, 'nuevo.xlsx');
    expect(otra.body.conteos).toMatchObject({ nuevas: 0, actualizadas: 0, conError: 0, conservados: 1 });
    expect(otra.body.titularesNuevos).toBe(0);
    expect((await confirmar(otra.body.id)).status).toBe(200);
    expect((await ficha(a.id)).celular).toBe('8710000301');
  });
  it('un cobro entre la vista previa y la confirmación: el TAG cobrado conserva su pagado hasta aunque la vista previa fuera anterior', async () => {
    const tag = await porTag('70000005');
    const titular = await ficha(tag.titularId);
    const antes = titular.tags.find((t: { numero: string }) => t.numero === '70000005');
    expect(antes.pagadoHasta).toBe('2026-12');
    const viejo = { ...V2, Tags: V2.Tags.map((f) => (f[0] === '70000005' ? ['70000005', 'K-D', 'QWE-111-A', '', '2026-10', 'OK'] : f)) };
    const previa = await subir(viejo, 'previo.xlsx');
    expect(previa.body.tags.find((t: { numero: string }) => t.numero === '70000005')).toMatchObject({ accion: 'actualizada', pagadoHasta: '2026-10' }); // aún sin cobros
    const cobro = await e.api('caja.norte').post(`${V}/tickets`, await conDesde(e.api('caja.norte'), { metodo: 'efectivo', totalEsperadoCentavos: 9000, titularId: titular.id, renglones: [{ tagId: antes.id, esquema: 'mensual', meses: 1 }] })).set('Idempotency-Key', 'cobro-d');
    expect([cobro.status, cobro.body.tags[0].pagadoHastaNuevo]).toEqual([201, '2027-01']);
    const antesConservados = previa.body.conteos.conservados; // el 70000002 de la prueba anterior ya cuenta; el 70000005 aún no
    const confirmada = await confirmar(previa.body.id);
    expect(confirmada.status).toBe(200);
    // El resumen de la confirmación cuenta el TAG cobrado como conservado, no como actualizado
    expect(confirmada.body.conteos).toMatchObject({ conservados: antesConservados + 1, actualizadas: previa.body.conteos.actualizadas - 1, sinCambios: previa.body.conteos.sinCambios + 1 });
    expect((await e.api('admin.demo').get(`${V}/importaciones`)).body.find((i: { id: string }) => i.id === previa.body.id).conteos).toEqual(confirmada.body.conteos); // el historial guarda lo real
    const despues = (await ficha(titular.id)).tags.find((t: { numero: string }) => t.numero === '70000005');
    expect(despues).toMatchObject({ pagadoHasta: '2027-01', estadoAdmin: 'activo' });
  });
});

describe('importación y teléfono provisional (003/REQ-15, AC-14)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  const V = '/api/v1';
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte']);
  });
  afterAll(() => e.cerrar());

  const ENC: Fila = ['clave_externa', 'tipo', 'nombre', 'celular', 'calle', 'edificio', 'interior', 'tenencia', 'razon_social'];
  const archivo = (celulares: Record<string, string>) => ({
    Calles: CALLES,
    Titulares: [
      ENC,
      ['T-1', 'residente', 'Sin Teléfono Demo', celulares['T-1'], 'Calle Uno', 'Torre A', '401', 'propietario', ''],
      ['T-2', 'residente', 'Provisional Escrito Demo', celulares['T-2'], 'Calle Uno', 'Torre A', '402', 'propietario', ''],
      ['T-3', 'residente', 'Con Teléfono Demo', celulares['T-3'], 'Calle Uno', 'Torre A', '403', 'propietario', ''],
      ['T-4', 'visita_programada', 'Visita Sin Teléfono Demo', celulares['T-4'], '', '', '', '', ''],
      ['T-5', 'proveedor', 'Proveedor Mal Teléfono Demo', celulares['T-5'], '', '', '', '', 'PMT SA'],
    ],
  });
  const subir = async (hojas: Record<string, Fila[]>) => e.api('admin.demo').enviarArchivo(`${V}/importaciones`, await xlsx(hojas), 'telefonos.xlsx');
  const confirmar = (id: string) => e.api('admin.demo').post(`${V}/importaciones/${id}/confirmar`);
  const porNombre = async (nombre: string) => (await e.api('caja.norte').get(`${V}/busqueda?q=${encodeURIComponent(nombre)}`)).body.resultados.find((r: { tipo: string }) => r.tipo === 'titular');
  const ficha = async (nombre: string) => (await e.api('caja.norte').get(`${V}/titulares/${(await porNombre(nombre)).id}`)).body;

  it('AC-14: residente, proveedor y escolar sin teléfono, inválido o 0000000000 se cargan con el provisional y se listan como advertencia; visita sin teléfono, vacía', async () => {
    const r = await subir(archivo({ 'T-1': '', 'T-2': '0000000000', 'T-3': '8710000401', 'T-4': '', 'T-5': 'abc' }));
    expect(r.status).toBe(201);
    expect(r.body.errores).toEqual([]);
    expect(JSON.stringify(r.body)).not.toContain('0000000000');
    expect(r.body.advertencias).toEqual([
      { hoja: 'Titulares', fila: 2, columna: 'celular', motivo: 'Teléfono: vacío. Se importa con teléfono provisional.' },
      { hoja: 'Titulares', fila: 3, columna: 'celular', motivo: 'Teléfono: el provisional no se captura. Se importa con teléfono provisional.' },
      { hoja: 'Titulares', fila: 6, columna: 'celular', motivo: 'Teléfono: abc no tiene 10 dígitos. Se importa con teléfono provisional.' },
    ]);
    expect((await confirmar(r.body.id)).status).toBe(200);

    // La API los trata como dato faltante: nunca devuelve 0000000000 y la lista los incluye.
    expect(await ficha('Sin Teléfono Demo')).toMatchObject({ celular: null, telefonoProvisional: true });
    expect(await ficha('Provisional Escrito Demo')).toMatchObject({ celular: null, telefonoProvisional: true });
    expect(await ficha('Con Teléfono Demo')).toMatchObject({ celular: '8710000401', telefonoProvisional: false });
    expect(await ficha('Visita Sin Teléfono Demo')).toMatchObject({ celular: null, telefonoProvisional: false });
    expect(await ficha('Proveedor Mal Teléfono Demo')).toMatchObject({ celular: null, telefonoProvisional: true });
    const lista = (await e.api('super.norte').get(`${V}/titulares/sin-telefono`)).body.map((t: { nombre: string }) => t.nombre);
    expect(lista).toEqual(expect.arrayContaining(['Sin Teléfono Demo', 'Provisional Escrito Demo', 'Proveedor Mal Teléfono Demo']));
    expect(lista).not.toContain('Visita Sin Teléfono Demo');
    expect(lista).not.toContain('Con Teléfono Demo');
    // La búsqueda no encuentra el provisional.
    expect((await e.api('caja.norte').get(`${V}/busqueda?q=0000000000`)).body.resultados).toEqual([]);
  });

  it('reimportar no pisa un teléfono real con el provisional: lo completado en caja se conserva y no hay advertencia por él', async () => {
    const sin = await ficha('Sin Teléfono Demo');
    expect((await e.api('caja.norte').post(`${V}/titulares/${sin.id}/completar`, { celular: '8710000402' })).status).toBe(200);
    const r = await subir(archivo({ 'T-1': '', 'T-2': '', 'T-3': '', 'T-4': '', 'T-5': 'abc' }));
    expect(r.body.errores).toEqual([]);
    // T-1 (completado) y T-3 (real) no avisan aunque el archivo venga vacío; T-2 y T-5 siguen sin teléfono real.
    expect(r.body.advertencias.map((a: { fila: number }) => a.fila)).toEqual([3, 6]);
    expect((await confirmar(r.body.id)).status).toBe(200);
    expect(await ficha('Sin Teléfono Demo')).toMatchObject({ celular: '8710000402', telefonoProvisional: false });
    expect(await ficha('Con Teléfono Demo')).toMatchObject({ celular: '8710000401' });
    expect(await ficha('Provisional Escrito Demo')).toMatchObject({ celular: null, telefonoProvisional: true });
    // Y un teléfono real en el archivo sí completa al que tenía el provisional.
    const r2 = await subir(archivo({ 'T-1': '', 'T-2': '871 000 0403', 'T-3': '', 'T-4': '', 'T-5': 'abc' }));
    expect((await confirmar(r2.body.id)).status).toBe(200);
    expect(await ficha('Provisional Escrito Demo')).toMatchObject({ celular: '8710000403', telefonoProvisional: false });
  });
});
