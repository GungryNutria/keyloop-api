import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { leerArchivo } from '../src/modulos/importacion/plantilla';
import ExcelJS from 'exceljs';
import { convertir, csvCorrecciones } from './convertir-inovaccess';
import { interpretarVehiculo, interpretarVehiculos } from './vehiculos-mx';

const FIXTURE = join(__dirname, '..', 'test', 'fixtures', 'inovaccess-ficticio.xlsx');

describe('convertir-inovaccess (solo contra el Excel ficticio)', () => {
  const entrada = readFileSync(FIXTURE);

  it('agrupa los TAGs de residentes por nombre y teléfono, y calcula el pagado hasta con la regla de INOVACCESS', async () => {
    const { plantilla, reporte } = await convertir(entrada, { cicloFin: '2027-07' });
    expect(reporte).toMatchObject({
      filasLeidas: { residentes: 7, proveedores: 1, escolares: 2 },
      titulares: 9, tags: 9, vehiculos: 5, calles: 2, filasSinTag: 1, tagsRepetidos: 1, telefonosInvalidos: 1, filasConMesesAnterior: 1, filasSinPagos: 3,
    });

    const filas = await leerArchivo(plantilla, 'plantilla.xlsx');
    const por = (hoja: string) => filas.filter((f) => f.hoja === hoja);
    expect(por('Calles').map((f) => [f.v.nombre, f.v.clave_corta])).toEqual([['Calle Dos', 'DOS'], ['Calle Uno', 'UNO']]);

    const tags = Object.fromEntries(por('Tags').map((f) => [f.v.numero, f.v]));
    expect(tags['50000001']).toMatchObject({ titular: 'R-0001', pagado_hasta: '2026-08', estatus: 'SUSPENDER', placas: 'ABC-123-A' }); // 2026-01 + 8 meses - 1
    expect(tags['50000002']).toMatchObject({ titular: 'R-0001', pagado_hasta: '2026-11', estatus: 'MOROSO' });
    expect(tags['50000003']).toMatchObject({ titular: 'R-0002', pagado_hasta: '2026-12', estatus: 'AVISAR' });
    expect(tags['50000004']).toMatchObject({ pagado_hasta: '', estatus: 'SACAR' });
    expect(tags['50000006']).toMatchObject({ pagado_hasta: '2026-03' }); // no se suma MESES ANTERIOR
    expect(tags['50000010']).toMatchObject({ titular: 'P-0001', pagado_hasta: '2026-11', estatus: 'OK' });
    expect(tags['50000011']).toMatchObject({ titular: 'P-0001', pagado_hasta: '2026-11' });
    expect(tags['50000020']).toMatchObject({ titular: 'E-0001', pagado_hasta: '2027-07', estatus: 'OK' });
    expect(tags['50000021']).toMatchObject({ pagado_hasta: '', estatus: 'CANCELAR' });
    expect(Object.keys(tags)).toHaveLength(9);

    const titulares = Object.fromEntries(por('Titulares').map((f) => [f.v.clave_externa, f.v]));
    expect(titulares['R-0001']).toMatchObject({ tipo: 'residente', nombre: 'María Ejemplo', celular: '8710000001', calle: 'Calle Uno', edificio: 'Torre B', interior: '0204', tenencia: 'propietario' });
    expect(titulares['P-0001']).toMatchObject({ tipo: 'proveedor', razon_social: 'Jardines Demo SA de CV', con_factura: 'si' });
    expect(titulares['E-0001']).toMatchObject({ tipo: 'escolar', escuela: 'Escuela Demo', puesto: 'padre de familia', alumno: 'Alumno Ficticio', nivel: 'primaria' });
    expect(por('Vehiculos').map((f) => f.v.placas).sort()).toEqual(['ABC-123-A', 'MOT-123', 'PRV-001', 'XYZ-987-B', 'ZZZ-999-Z']);
  });

  it('el reporte avisa de lo que no pudo convertir; sin --ciclo-fin, los escolares quedan sin pagado hasta', async () => {
    const { plantilla, reporte } = await convertir(entrada);
    expect(reporte.advertencias.map((a) => a.motivo)).toEqual(expect.arrayContaining([
      expect.stringContaining('ya apareció en otra fila'),
      expect.stringContaining('no tiene calle'),
      expect.stringContaining('--ciclo-fin'),
    ]));
    const luis = (await leerArchivo(plantilla, 'p.xlsx')).find((f) => f.hoja === 'Tags' && f.v.numero === '50000020');
    expect(luis?.v.pagado_hasta).toBe('');
  });

  it('el fixture es ficticio: ningún dato real', () => {
    const texto = entrada.toString('latin1');
    expect(texto).not.toMatch(/@(gmail|hotmail|outlook|yahoo)\./i);
  });
});

describe('vehículos: marca, modelo y placas (datos ficticios)', () => {
  const v = (x: string) => interpretarVehiculo(x);

  it('identifica la marca sin distinguir mayúsculas, acentos ni alias o errores típicos', () => {
    expect(v('NISAN versa abc-123-a')).toMatchObject({ marca: 'Nissan', modelo: 'Versa', origen: 'marca', marcaModelo: 'Nissan Versa', placas: 'ABC-123-A' });
    expect(v('chevy Aveo 2015 XYZ-987-B')).toMatchObject({ marca: 'Chevrolet', modelo: 'Aveo', marcaModelo: 'Chevrolet Aveo' });
    expect(v('vw Jetta ABC1234')).toMatchObject({ marca: 'Volkswagen', modelo: 'Jetta' });
    expect(v('Volks Wagen Polo ABC-12-34')).toMatchObject({ marca: 'Volkswagen', modelo: 'Polo' });
    expect(v('Mercedes Benz Clase C ABC-123')).toMatchObject({ marca: 'Mercedes-Benz', modelo: 'Clase C' });
    expect(v('mercedes ABC-123')).toMatchObject({ marca: 'Mercedes-Benz' });
    expect(v('Mazda 3 ABC-123-A')).toMatchObject({ marca: 'Mazda', modelo: '3' });
    expect(v('Itálika FT150 123-ABC')).toMatchObject({ marca: 'Motocicletas Italika', modelo: 'FT150', placas: '123-ABC' });
    expect(v('Hyundai Grand I10 A12-BCD')).toMatchObject({ marca: 'Hyundai', modelo: 'Grand I10', placas: 'A12-BCD' });
  });

  it('si no viene el modelo, el modelo queda igual a la marca', () => {
    expect(v('Toyota ABC-123-A')).toMatchObject({ marca: 'Toyota', modelo: 'Toyota', marcaModelo: 'Toyota', origen: 'marca' });
    expect(v('KIA 2020 ABC-123-A')).toMatchObject({ marca: 'Kia', modelo: 'Kia' });
    expect(v('Mini Cooper ABC-123-A')).toMatchObject({ marca: 'Mini', modelo: 'Mini' });
  });

  it('infiere la marca de un modelo conocido cuando no viene la marca', () => {
    expect(v('Tsuru ABC-123-A')).toMatchObject({ marca: 'Nissan', modelo: 'Tsuru', origen: 'inferida', marcaModelo: 'Nissan Tsuru' });
    expect(v('versa 2019 ABC-123-A')).toMatchObject({ marca: 'Nissan', modelo: 'Versa' });
    expect(v('Aveo ABC-123-A')).toMatchObject({ marca: 'Chevrolet', origen: 'inferida' });
    expect(v('Vento ABC-123-A')).toMatchObject({ marca: 'Volkswagen' });
    expect(v('Hilux ABC-123-A')).toMatchObject({ marca: 'Toyota' });
    expect(v('Corolla ABC-123-A')).toMatchObject({ marca: 'Toyota' });
    expect(v('CX-5 ABC-123-A')).toMatchObject({ marca: 'Mazda', modelo: 'CX-5' });
  });

  it('no inventa: lo que no se reconoce queda sin marca y como SIN IDENTIFICAR', () => {
    expect(v('Auto Demo ABC-123-A')).toMatchObject({ marca: null, modelo: null, origen: 'sinIdentificar', marcaModelo: 'SIN IDENTIFICAR', placas: 'ABC-123-A' });
    expect(v('carro rojo ABC-123-A').marca).toBeNull();
  });

  it('detecta las placas por patrón, en mayúsculas, y vehículos separados por ; o /', () => {
    expect(v('Nissan Versa abc 123 a').placas).toBe('ABC-123-A');
    expect(v('Nissan Versa').placas).toBe('');
    expect(v('Mazda3 2018 ABC-123-A').placas).toBe('ABC-123-A');
    expect(interpretarVehiculos('Nissan Tsuru ABC-123-A; Honda MOT-123 / ').map((x) => x.placas)).toEqual(['ABC-123-A', 'MOT-123']);
  });

  it('el script cuenta marca identificada, inferida, modelo = marca y sin identificar, y avisa de lo no identificado', async () => {
    const libro = new ExcelJS.Workbook();
    const ws = libro.addWorksheet('RESIDENTES');
    ws.addRow(['NOMBRE', 'TELEFONO', 'CALLE', 'TAG', 'Vehiculo(s)', 'ESTATUS']);
    ws.addRow(['Ana Ejemplo', '8710000001', 'Calle Uno', '50000101', 'nisan Versa ABC-123-A', 'OK']);
    ws.addRow(['Beto Ejemplo', '8710000002', 'Calle Uno', '50000102', 'Tsuru DEF-456-B', 'OK']);
    ws.addRow(['Cata Ejemplo', '8710000003', 'Calle Uno', '50000103', 'Toyota GHI-789-C', 'OK']);
    ws.addRow(['Dani Ejemplo', '8710000004', 'Calle Uno', '50000104', 'Vehiculo raro JKL-012-D; Honda Civic', 'OK']);
    const { plantilla, reporte } = await convertir(Buffer.from(await libro.xlsx.writeBuffer()));

    expect(reporte).toMatchObject({ vehiculos: 5, vehiculosConMarca: 3, vehiculosMarcaInferida: 1, vehiculosModeloIgualMarca: 1, vehiculosSinIdentificar: 1, vehiculosSinPlacas: 1 });
    expect(reporte.advertencias.map((a) => a.motivo)).toEqual(expect.arrayContaining([
      expect.stringContaining('No se identificó la marca del vehículo "Vehiculo raro"'),
      expect.stringContaining('se cargó con placas "SIN PLACAS"'),
    ]));
    const filas = await leerArchivo(plantilla, 'p.xlsx');
    expect(filas.filter((f) => f.hoja === 'Vehiculos').map((f) => [f.v.marca_modelo, f.v.placas])).toEqual([
      ['Nissan Versa', 'ABC-123-A'], ['Nissan Tsuru', 'DEF-456-B'], ['Toyota', 'GHI-789-C'], ['SIN IDENTIFICAR', 'JKL-012-D'], ['Honda Civic', 'SIN PLACAS'],
    ]);
  });
});

describe('placas: cualquier token alfanumérico de 4 a 8 con dígito', () => {
  const placas = (x: string) => interpretarVehiculo(x).placas;

  it('acepta formas variadas y toma el último candidato', () => {
    expect(placas('Nissan Versa 12AB34')).toBe('12AB34');
    expect(placas('Nissan Versa 1234AB')).toBe('1234AB');
    expect(placas('Nissan Versa AB1234C')).toBe('AB1234C');
    expect(placas('Nissan Versa 123456')).toBe('123456');
    expect(placas('Nissan Versa LLL12345')).toBe('LLL12345');
    expect(placas('Nissan 12AB34 Versa XY9876')).toBe('XY9876');
  });

  it('no toma años, modelos con número ni un dígito suelto', () => {
    expect(placas('Nissan Versa 2018')).toBe('');
    expect(placas('Mazda3 2018')).toBe('');
    expect(placas('Peugeot 3008')).toBe('');
    expect(placas('Peugeot 2008 ABC-123')).toBe('ABC-123');
    expect(placas('Volvo C40')).toBe('');
    expect(placas('BMW X5')).toBe('');
    expect(placas('Audi A4 ABC-123')).toBe('ABC-123');
    expect(placas('RAM 1500')).toBe('');
    expect(placas('Mazda CX5')).toBe('');
    expect(placas('Nissan Versa 3')).toBe('');
    expect(placas('Nissan sin placa')).toBe('');
  });

  it('sin placas el vehículo sí se carga con "SIN PLACAS", cuenta y avisa', async () => {
    const libro = new ExcelJS.Workbook();
    const ws = libro.addWorksheet('RESIDENTES');
    ws.addRow(['NOMBRE', 'TELEFONO', 'CALLE', 'TAG', 'Vehiculo(s)']);
    ws.addRow(['Eva Ejemplo', '8710000005', 'Calle Uno', '50000201', 'Nissan Tsuru']);
    ws.addRow(['Eva Ejemplo', '8710000005', 'Calle Uno', '50000202', 'Honda Civic']);
    const { plantilla, reporte } = await convertir(Buffer.from(await libro.xlsx.writeBuffer()));
    expect(reporte).toMatchObject({ vehiculos: 1, vehiculosSinPlacas: 1 });
    expect(reporte.advertencias.map((a) => a.motivo)).toEqual(expect.arrayContaining([expect.stringContaining('ya tiene un vehículo sin placas')]));
    const filas = await leerArchivo(plantilla, 'p.xlsx');
    expect(filas.filter((f) => f.hoja === 'Vehiculos').map((f) => [f.v.marca_modelo, f.v.placas])).toEqual([['Nissan Tsuru', 'SIN PLACAS']]);
    expect(filas.find((f) => f.hoja === 'Tags' && f.v.numero === '50000201')?.v.placas).toBe('SIN PLACAS');
  });
});

describe('catálogo: faltantes reales y tolerancia', () => {
  const m = (x: string) => interpretarVehiculo(`${x} ABC-123-A`);

  it.each([
    ['Minicooper', 'Mini'], ['Cooper', 'Mini'], ['Cupra', 'Cupra'], ['Formentor', 'Cupra'], ['Smart', 'Smart'], ['Geely', 'Geely'],
    ['Tida', 'Nissan'], ['Astra', 'Chevrolet'], ['Opel Astra', 'Chevrolet'], ['Avenger', 'Dodge'], ['Attitud', 'Dodge'], ['Nitro', 'Dodge'], ['Caravan', 'Dodge'], ['Verna', 'Dodge'],
    ['Transporter', 'Volkswagen'], ['Taigun', 'Volkswagen'], ['Bettle', 'Volkswagen'], ['T-Cross', 'Volkswagen'], ['Clasico', 'Volkswagen'],
    ['Omoda', 'Omoda'], ['Tiggo', 'Chirey'], ['Terrain', 'GMC'], ['Acadia', 'GMC'], ['Fluence', 'Renault'], ['Kangoo', 'Renault'], ['Pulse', 'Renault'],
    ['Groove', 'Chevrolet'], ['Monza', 'Chevrolet'], ['Meriva', 'Chevrolet'], ['Corvette', 'Chevrolet'], ['Windstar', 'Ford'], ['Aerostar', 'Ford'], ['Mondeo', 'Ford'], ['Ka', 'Ford'],
    ['Ecoesport', 'Ford'], ['Scape', 'Ford'], ['Terrytory', 'Ford'], ['Tarraco', 'Seat'], ['Odisey', 'Honda'], ['Odysey', 'Honda'], ['Odyssey', 'Honda'],
    ['Town and Country', 'Chrysler'], ['Hyunday', 'Hyundai'], ['Scala', 'Skoda'], ['Skoda', 'Skoda'], ['Robust', 'RAM'], ['Forester', 'Subaru'], ['Mercury', 'Mercury'],
    ['Corola', 'Toyota'], ['Ducati', 'Ducati'], ['Mazda 3', 'Mazda'], ['Mazda3', 'Mazda'], ['CX-5', 'Mazda'], ['Volvo C40', 'Volvo'],
  ])('%s -> %s', (texto, marca) => {
    expect(m(texto).marca).toBe(marca);
  });

  it('una marca explícita gana sobre el modelo (Fiat Pulse sigue siendo Fiat)', () => {
    expect(m('Fiat Pulse')).toMatchObject({ marca: 'Fiat', modelo: 'Pulse', origen: 'marca' });
  });

  it('PICKUP sin marca queda sin identificar', () => {
    expect(m('Pickup')).toMatchObject({ marca: null, marcaModelo: 'SIN IDENTIFICAR' });
  });

  it('tolera una letra de error solo en modelos de 6 o más letras', () => {
    expect(m('Sentrq')).toMatchObject({ marca: 'Nissan', origen: 'inferida' });
    expect(m('Corrolla')).toMatchObject({ marca: 'Toyota' });
    expect(m('Silverao')).toMatchObject({ marca: 'Chevrolet' });
    expect(m('Aevo').marca).toBeNull(); // modelo de 4 letras: sin tolerancia
    expect(m('Versq').marca).toBeNull();
  });
});

describe('lista de correcciones para Aron', () => {
  it('solo trae fila y motivo (más TAG si aplica), sin nombres ni celulares', async () => {
    const libro = new ExcelJS.Workbook();
    const ws = libro.addWorksheet('RESIDENTES');
    ws.addRow(['NOMBRE', 'TELEFONO', 'CALLE', 'TAG', 'Vehiculo(s)']);
    ws.addRow(['Fer Secreto', '12345', 'Calle Uno', '5000030', 'Kia ABC-123-A']); // celular y TAG inválidos
    ws.addRow(['Gus Secreto', '8710000007', 'Calle Uno', '50000301', 'Kia DEF-456-B']);
    ws.addRow(['Hugo Secreto', '8710000008', 'Calle Uno', '50000301', 'Kia GHI-789-C']); // TAG repetido
    ws.addRow(['Iris Secreto', '8710000009', 'Calle Uno', '', 'Kia JKL-012-D']); // sin TAG
    const { reporte } = await convertir(Buffer.from(await libro.xlsx.writeBuffer()));
    const csv = csvCorrecciones(reporte.correcciones);
    const filas = csv.trim().split('\r\n');
    expect(filas[0]).toBe('hoja,fila,motivo,tag');
    expect(filas).toEqual(expect.arrayContaining([
      '"RESIDENTES",2,"Celular vacío o inválido (no tiene 10 dígitos).",""',
      '"RESIDENTES",2,"El TAG no tiene 8 dígitos y no se convirtió.","5000030"',
      '"RESIDENTES",4,"El TAG ya apareció en otra fila y se omitió.","50000301"',
      '"RESIDENTES",5,"La fila no tiene TAG.",""',
    ]));
    expect(csv).not.toMatch(/Secreto|871000|12345/);
  });
});

describe('encabezados de mes sin año (como el Excel real)', () => {
  const NOMBRES = ['ENERO', 'FEBRERO', 'MARZO', 'ABRIL', 'MAYO', 'JUNIO', 'JULIO', 'AGOSTO', 'SEPTIEMBRE', 'OCTUBRE', 'NOVIEMBRE', 'DICIEMBRE'];
  // 57 columnas, de MARZO 2022 a NOVIEMBRE 2026, repetidas sin año como en el Excel real.
  const ENCABEZADOS = Array.from({ length: 57 }, (_, i) => NOMBRES[(2 + i) % 12]);
  const COLUMNA_ENERO_2026 = 46;

  async function libroSinAnio(encabezados: string[], pagos: Record<number, number>): Promise<Buffer> {
    const libro = new ExcelJS.Workbook();
    const ws = libro.addWorksheet('RESIDENTES');
    ws.addRow(['TOTALES']);
    ws.addRow(['NOMBRE', 'TELEFONO', 'CALLE', 'TAG', ...encabezados]);
    const fila = ['Ana Ejemplo', '8710000001', 'Calle Uno', '50000401', ...encabezados.map(() => null)];
    for (const [i, n] of Object.entries(pagos)) fila[4 + Number(i)] = n as never;
    ws.addRow(fila);
    return Buffer.from(await libro.xlsx.writeBuffer());
  }

  it('asigna el año por secuencia: un 12 en enero 2026 da pagado hasta diciembre 2026', async () => {
    const { plantilla, reporte } = await convertir(await libroSinAnio(ENCABEZADOS, { [COLUMNA_ENERO_2026]: 12 }), { ultimoMes: '2026-11' });
    expect(reporte.mesesDetectados.residentes).toEqual({ primero: '2022-03', ultimo: '2026-11', columnas: 57 });
    expect(reporte.filasSinPagos).toBe(0);
    const tag = (await leerArchivo(plantilla, 'p.xlsx')).find((f) => f.hoja === 'Tags');
    expect(tag?.v.pagado_hasta).toBe('2026-12');
  });

  it('suma un año cuando el mes retrocede y acepta nombres con acentos, mayúsculas, SEPT y SETIEMBRE', async () => {
    const encabezados = ['Noviembre', 'DICIEMBRE', 'Enero', 'febrero', 'MARZO', 'abril', 'MAYO', 'junio', 'julio', 'AGOSTO', 'SEPT', 'Octubre', 'noviembre'];
    const { reporte } = await convertir(await libroSinAnio(encabezados, { 0: 1 }), { ultimoMes: '2026-11' });
    expect(reporte.mesesDetectados.residentes).toEqual({ primero: '2025-11', ultimo: '2026-11', columnas: 13 });
    const setiembre = await convertir(await libroSinAnio(['AGOSTO', 'SETIEMBRE'], {}), { ultimoMes: '2026-09' });
    expect(setiembre.reporte.mesesDetectados.residentes).toMatchObject({ primero: '2026-08', ultimo: '2026-09' });
  });

  it('sin --ultimo-mes, o con columnas no consecutivas o mes final distinto, aborta con error claro', async () => {
    await expect(convertir(await libroSinAnio(ENCABEZADOS, {}))).rejects.toThrow('--ultimo-mes');
    await expect(convertir(await libroSinAnio(['MARZO', 'MAYO'], {}), { ultimoMes: '2026-05' })).rejects.toThrow('no son consecutivas');
    await expect(convertir(await libroSinAnio(['MARZO', 'ABRIL'], {}), { ultimoMes: '2026-05' })).rejects.toThrow('no es el mes de --ultimo-mes');
  });

  it('los encabezados AAAA-MM siguen funcionando y se reportan', async () => {
    const { reporte } = await convertir(readFileSync(FIXTURE), { cicloFin: '2027-07' });
    expect(reporte.mesesDetectados.residentes.columnas).toBeGreaterThan(0);
    expect(reporte.mesesDetectados.residentes.primero).toMatch(/^\d{4}-\d{2}$/);
  });
});
