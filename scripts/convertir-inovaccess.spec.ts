import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { leerArchivo } from '../src/modulos/importacion/plantilla';
import ExcelJS from 'exceljs';
import { construirLibro } from '../test/fixtures/construir-inovaccess-ficticio';
import { pagadoHastaDesdeColumnas } from '../src/core/precalculo-inovaccess';
import { claveExterna, convertir, csvCorrecciones, leerCeldaMeses, leerEspeciales } from './convertir-inovaccess';
import { interpretarVehiculo, interpretarVehiculos } from './vehiculos-mx';

const FIXTURE = join(__dirname, '..', 'test', 'fixtures', 'inovaccess-ficticio.xlsx');
// Claves estables de los titulares del fixture (nombre y teléfono, no el orden de las filas).
const R_MARIA = claveExterna('R', 'María Ejemplo', '871 000 0001');
const R_ANA = claveExterna('R', 'Ana Prueba', '871 000 0003');
const P_JARDINES = claveExterna('P', 'Jardines Demo', '871 000 0010');
const E_LUIS = claveExterna('E', 'Luis Ficticio', '871 000 0020');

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
    expect(tags['50000001']).toMatchObject({ titular: R_MARIA, pagado_hasta: '2026-08', estatus: 'SUSPENDER', placas: 'ABC-123-A' }); // 2026-01 + 8 meses - 1
    expect(tags['50000002']).toMatchObject({ titular: R_MARIA, pagado_hasta: '2026-11', estatus: 'MOROSO' });
    expect(tags['50000003']).toMatchObject({ titular: R_ANA, pagado_hasta: '2026-12', estatus: 'AVISAR' });
    expect(tags['50000004']).toMatchObject({ pagado_hasta: '', estatus: 'SACAR' });
    expect(tags['50000006']).toMatchObject({ pagado_hasta: '2026-03' }); // no se suma MESES ANTERIOR
    expect(tags['50000010']).toMatchObject({ titular: P_JARDINES, pagado_hasta: '2026-11', estatus: 'OK' });
    expect(tags['50000011']).toMatchObject({ titular: P_JARDINES, pagado_hasta: '2026-11' });
    expect(tags['50000020']).toMatchObject({ titular: E_LUIS, pagado_hasta: '2027-07', estatus: 'OK' });
    expect(tags['50000021']).toMatchObject({ pagado_hasta: '', estatus: 'CANCELAR' });
    expect(Object.keys(tags)).toHaveLength(9);

    const titulares = Object.fromEntries(por('Titulares').map((f) => [f.v.clave_externa, f.v]));
    expect(titulares[R_MARIA]).toMatchObject({ tipo: 'residente', nombre: 'María Ejemplo', celular: '8710000001', calle: 'Calle Uno', edificio: 'Torre B', interior: '0204', tenencia: '' });
    expect(titulares[P_JARDINES]).toMatchObject({ tipo: 'proveedor', razon_social: 'Jardines Demo SA de CV', con_factura: 'si' });
    expect(titulares[E_LUIS]).toMatchObject({ tipo: 'escolar', escuela: 'Escuela Demo', puesto: 'padre de familia', alumno: 'Alumno Ficticio', nivel: 'primaria' });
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

  it('no inventa: lo que no se reconoce queda sin marca y conserva el texto original sin las placas (hasta 80 caracteres)', () => {
    expect(v('Auto Demo ABC-123-A')).toMatchObject({ marca: null, modelo: null, origen: 'sinIdentificar', marcaModelo: 'Auto Demo', placas: 'ABC-123-A' });
    expect(v('carro rojo ABC-123-A').marca).toBeNull();
    expect(v('ABC-123-A')).toMatchObject({ marcaModelo: '', placas: 'ABC-123-A' }); // solo placas: la marca va vacía
    expect(v(`${'carro '.repeat(30)}ABC-123-A`).marcaModelo.length).toBeLessThanOrEqual(80);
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
      'No se identificó la marca de un vehículo: se cargó con el texto original.',
      'Un vehículo no trae placas reconocibles: se cargó con las placas vacías.',
    ]));
    // La consola imprime las advertencias: sin el texto del vehículo ni placas.
    expect(JSON.stringify(reporte.advertencias)).not.toMatch(/Vehiculo raro|JKL-012-D|Honda|ABC-123-A/);
    const filas = await leerArchivo(plantilla, 'p.xlsx');
    expect(filas.filter((f) => f.hoja === 'Vehiculos').map((f) => [f.v.marca_modelo, f.v.placas])).toEqual([
      ['Nissan Versa', 'ABC-123-A'], ['Nissan Tsuru', 'DEF-456-B'], ['Toyota', 'GHI-789-C'], ['Vehiculo raro', 'JKL-012-D'], ['Honda Civic', ''],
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

  it('sin placas el vehículo se carga con las placas vacías (dos del mismo titular se conservan), cuenta y avisa', async () => {
    const libro = new ExcelJS.Workbook();
    const ws = libro.addWorksheet('RESIDENTES');
    ws.addRow(['NOMBRE', 'TELEFONO', 'CALLE', 'TAG', 'Vehiculo(s)']);
    ws.addRow(['Eva Ejemplo', '8710000005', 'Calle Uno', '50000201', 'Nissan Tsuru']);
    ws.addRow(['Eva Ejemplo', '8710000005', 'Calle Uno', '50000202', 'Honda Civic']);
    ws.addRow(['Eva Ejemplo', '8710000005', 'Calle Uno', '50000203', 'Honda Civic']); // la misma fila repite su vehículo: no se duplica
    const { plantilla, reporte } = await convertir(Buffer.from(await libro.xlsx.writeBuffer()));
    expect(reporte).toMatchObject({ vehiculos: 2, vehiculosSinPlacas: 2 });
    expect(reporte.advertencias.map((a) => a.motivo)).toEqual(expect.arrayContaining([expect.stringContaining('se cargó con las placas vacías')]));
    const filas = await leerArchivo(plantilla, 'p.xlsx');
    expect(filas.filter((f) => f.hoja === 'Vehiculos').map((f) => [f.v.marca_modelo, f.v.placas])).toEqual([['Nissan Tsuru', ''], ['Honda Civic', '']]);
    // Un TAG solo en su fila y sin placas se liga a su vehículo por la marca (hoja Tags, columna marca_modelo)
    expect(filas.find((f) => f.hoja === 'Tags' && f.v.numero === '50000201')?.v).toMatchObject({ placas: '', marca_modelo: 'Nissan Tsuru' });
    expect(filas.find((f) => f.hoja === 'Tags' && f.v.numero === '50000202')?.v).toMatchObject({ placas: '', marca_modelo: 'Honda Civic' });
  });

  it('dos vehículos sin placas de la misma marca en una celda se conservan', async () => {
    const libro = new ExcelJS.Workbook();
    const ws = libro.addWorksheet('RESIDENTES');
    ws.addRow(['NOMBRE', 'TELEFONO', 'CALLE', 'TAG', 'Vehiculo(s)']);
    ws.addRow(['Ivo Ejemplo', '8710000015', 'Calle Uno', '50000211', 'Nissan Tsuru; Nissan Tsuru']);
    const { plantilla } = await convertir(Buffer.from(await libro.xlsx.writeBuffer()));
    expect((await leerArchivo(plantilla, 'p.xlsx')).filter((f) => f.hoja === 'Vehiculos')).toHaveLength(2);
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

  it('PICKUP sin marca queda sin identificar y conserva su texto', () => {
    expect(m('Pickup')).toMatchObject({ marca: null, marcaModelo: 'Pickup' });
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
    ws.addRow(['Jose Secreto', '8710000010', 'Calle Uno', 'PENDIENTE Recado', 'Kia MNO-345-E']); // texto libre en la celda TAG
    const { reporte } = await convertir(Buffer.from(await libro.xlsx.writeBuffer()));
    const csv = csvCorrecciones(reporte.correcciones);
    const filas = csv.trim().split('\r\n');
    expect(filas[0]).toBe('hoja,fila,motivo,tag');
    expect(filas).toEqual(expect.arrayContaining([
      '"RESIDENTES",2,"Celular vacío o inválido (no tiene 10 dígitos).",""',
      '"RESIDENTES",2,"El TAG no tiene 8 dígitos y no se convirtió.",""', // la columna tag solo lleva TAGs de 8 dígitos
      '"RESIDENTES",4,"El TAG ya apareció en otra fila y se omitió.","50000301"',
      '"RESIDENTES",5,"La fila no tiene TAG: el titular se importa sin TAG.",""',
    ]));
    expect(filas.filter((f) => f.startsWith('"RESIDENTES",6,'))).toEqual(Array(2).fill('"RESIDENTES",6,"El TAG no tiene 8 dígitos y no se convirtió.",""'));
    expect(csv).not.toMatch(/Secreto|871000|12345|\b5000030\b|PENDIENTE|Recado/);
    expect(JSON.stringify(reporte.advertencias)).not.toMatch(/\b5000030\b|PENDIENTE|Recado/);
  });
});

describe('TAG en residentes y en proveedores (decisión 2026-11-28)', () => {
  it('gana proveedores; el de residentes se omite con su corrección, sin cambiar las claves de titulares; escolares sigue con "gana el primero"', async () => {
    const libro = new ExcelJS.Workbook();
    const res = libro.addWorksheet('RESIDENTES');
    res.addRow(['NOMBRE', 'TELEFONO', 'CALLE', 'TAG']);
    res.addRow(['Rita Ficticia', '8710000041', 'Calle Uno', '60000001']); // también en proveedores
    res.addRow(['Rita Ficticia', '8710000041', 'Calle Uno', '60000002']); // solo residente
    res.addRow(['Rosa Ficticia', '8710000042', 'Calle Uno', '60000003']); // también en escolares: gana el residente
    const prov = libro.addWorksheet('proveedores');
    prov.addRow(['NOMBRE', 'TELEFONO', 'CALLE', 'TAG']);
    prov.addRow(['Pablo Ficticio', '8710000043', 'Calle Uno', '60000001; 60000004']);
    prov.addRow(['Pablo Dos Ficticio', '8710000044', 'Calle Uno', '60000004']); // misma hoja: gana la primera fila
    const esc = libro.addWorksheet('ESCOLAR 2026');
    esc.addRow(['NOMBRE', 'TELEFONO', 'CALLE', 'TAG', 'STATUS']);
    esc.addRow(['Elena Ficticia', '8710000045', 'Calle Uno', '60000003', 'OK']);
    const { plantilla, reporte } = await convertir(Buffer.from(await libro.xlsx.writeBuffer()));
    const filas = await leerArchivo(plantilla, 'plantilla.xlsx');
    const tags = Object.fromEntries(filas.filter((f) => f.hoja === 'Tags').map((f) => [f.v.numero, f.v.titular]));
    expect(tags).toEqual({
      '60000001': claveExterna('P', 'Pablo Ficticio', '8710000043'),
      '60000002': claveExterna('R', 'Rita Ficticia', '8710000041'),
      '60000003': claveExterna('R', 'Rosa Ficticia', '8710000042'),
      '60000004': claveExterna('P', 'Pablo Ficticio', '8710000043'),
    });
    expect(filas.filter((f) => f.hoja === 'Titulares').map((f) => f.v.clave_externa)).toContain(claveExterna('R', 'Rita Ficticia', '8710000041')); // el titular no cambia
    expect(csvCorrecciones(reporte.correcciones)).toContain('"RESIDENTES",2,"El TAG también está en proveedores; se queda con el proveedor.","60000001"');
    expect(reporte.tagsRepetidos).toBe(3); // residentes/proveedores, proveedores/proveedores y escolares/residentes
  });
});

describe('correo inválido y claves estables (campos opcionales, 2026-11-27)', () => {
  it('un correo mal escrito sale vacío y va a la lista de correcciones sin el correo; uno válido se normaliza', async () => {
    const libro = new ExcelJS.Workbook();
    const ws = libro.addWorksheet('RESIDENTES');
    ws.addRow(['NOMBRE', 'TELEFONO', 'CORREO', 'CALLE', 'TAG']);
    ws.addRow(['Ana Secreta', '8710000011', 'secreto@@demo', 'Calle Uno', '50000301']);
    ws.addRow(['Beto Secreto', '8710000012', ' Beto@Demo.Test ', 'Calle Uno', '50000302']);
    const { plantilla, reporte } = await convertir(Buffer.from(await libro.xlsx.writeBuffer()));
    expect(reporte.correosInvalidos).toBe(1);
    expect(reporte.correcciones).toEqual([{ hoja: 'RESIDENTES', fila: 2, motivo: 'Correo inválido: sale vacío.', tag: '' }]);
    expect(csvCorrecciones(reporte.correcciones)).not.toMatch(/secreto|demo/i);
    const filas = (await leerArchivo(plantilla, 'p.xlsx')).filter((f) => f.hoja === 'Titulares');
    expect(filas.map((f) => f.v.correo)).toEqual(['', 'beto@demo.test']);
  });

  it('los marcadores de "no hay dato" cuentan como vacío en correo, celular y TAG; un correo con @ mal escrito sigue siendo inválido', async () => {
    const libro = new ExcelJS.Workbook();
    const ws = libro.addWorksheet('RESIDENTES');
    ws.addRow(['NOMBRE', 'TELEFONO', 'CORREO', 'CALLE', 'TAG']);
    const marcadores = ['0', '-', '--', '.', 'N/A', 'na', 'S/N', 'sn', 'No', 'NINGUNO', 'Sin Correo', 'sin  tel', 'SIN TELÉFONO'];
    marcadores.forEach((m, i) => ws.addRow([`Marcador ${i}`, m, m, 'Calle Uno', `5000${String(i).padStart(4, '0')}`]));
    ws.addRow(['Sin Tag Marcador', '8710000020', '', 'Calle Uno', '0']);
    ws.addRow(['Sin Tag Guion', '8710000021', '', 'Calle Uno', ' - ']);
    ws.addRow(['Sin Tag NA', '8710000022', '', 'Calle Uno', 'N/A']);
    ws.addRow(['Sin Tag SN', '8710000023', '', 'Calle Uno', 's/n']);
    const malos = ['a@b,com', 'a@-demo.test', 'a@', 'a@demo.test/'];
    malos.forEach((c, i) => ws.addRow([`Correo Malo ${i}`, '8710000030', c, 'Calle Uno', `5001${String(i).padStart(4, '0')}`]));
    const { plantilla, reporte } = await convertir(Buffer.from(await libro.xlsx.writeBuffer()));
    expect(reporte.correosInvalidos).toBe(4);
    expect(reporte.filasSinTag).toBe(4);
    expect(reporte.tags).toBe(marcadores.length + malos.length);
    const motivos = reporte.correcciones.map((c) => c.motivo);
    expect(motivos.filter((m) => m.startsWith('Correo inválido'))).toHaveLength(4);
    expect(motivos.filter((m) => m.includes('no tiene 8 dígitos'))).toHaveLength(0);
    expect(motivos.filter((m) => m.startsWith('La fila no tiene TAG'))).toHaveLength(4);
    const filas = (await leerArchivo(plantilla, 'p.xlsx')).filter((f) => f.hoja === 'Titulares');
    expect(filas.slice(0, marcadores.length).every((f) => f.v.correo === '' && f.v.celular === '')).toBe(true);
    expect(filas.some((f) => f.v.nombre === 'Sin Tag Marcador')).toBe(true); // el titular se importa sin TAG
  });

  it('AC-122: dos versiones del Excel (filas reordenadas, un titular nuevo y otro que falta) dan la misma clave a cada titular', async () => {
    const convertirVersion = async (version: 1 | 2) => {
      const entrada = Buffer.from(await construirLibro(version).xlsx.writeBuffer());
      const { plantilla } = await convertir(entrada, { cicloFin: '2027-07' });
      const filas = await leerArchivo(plantilla, 'p.xlsx');
      return {
        titulares: new Map(filas.filter((f) => f.hoja === 'Titulares').map((f) => [f.v.nombre, f.v.clave_externa])),
        tags: new Map(filas.filter((f) => f.hoja === 'Tags').map((f) => [f.v.numero, f.v.titular])),
        todo: filas,
      };
    };
    const [uno, dos] = [await convertirVersion(1), await convertirVersion(2)];
    expect(dos.titulares.has('Nuevo Titular Demo')).toBe(true);
    expect(uno.titulares.has('Nuevo Titular Demo')).toBe(false);
    expect(dos.titulares.has('José Muestra')).toBe(false);
    expect(uno.titulares.has('José Muestra')).toBe(true);
    for (const [nombre, clave] of uno.titulares) if (dos.titulares.has(nombre)) expect([nombre, dos.titulares.get(nombre)]).toEqual([nombre, clave]);
    // 50000003 viene repetido en el Excel (dos titulares): se queda con quien aparezca primero, así que depende del orden de las filas y no se compara.
    for (const [numero, titular] of uno.tags) if (numero !== '50000003' && dos.tags.has(numero)) expect([numero, dos.tags.get(numero)]).toEqual([numero, titular]);
    expect(uno.titulares.get('María Ejemplo')).toBe(R_MARIA);
    // Las claves son distintas entre sí y con prefijo de su hoja
    expect(new Set(uno.titulares.values()).size).toBe(uno.titulares.size);
    expect([...uno.titulares.values()].every((c) => /^[RPE]-[0-9a-f]{12}$/.test(c))).toBe(true);
    // Ningún texto de relleno en la salida
    for (const version of [uno, dos]) expect(JSON.stringify(version.todo.map((f) => f.v))).not.toMatch(/SIN PLACAS|SIN IDENTIFICAR/);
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

describe('estatus y puesto que la importación no conoce (vista previa de producción, 2026-11-28)', () => {
  async function libro(): Promise<Buffer> {
    const l = new ExcelJS.Workbook();
    const r = l.addWorksheet('RESIDENTES');
    r.addRow(['NOMBRE', 'TELEFONO', 'CALLE', 'TAG', 'ESTATUS', '2026-11']);
    r.addRow(['Ana Demo', '8710000001', 'Calle Uno', '60000001', 'CORRECTO', 1]);
    r.addRow(['Beto Demo', '8710000002', 'Calle Uno', '60000002', 'ok', 1]);
    r.addRow(['Cata Demo', '8710000003', 'Calle Uno', '60000003', 'NO RECIBIR PAGO | nota demo', 1]);
    r.addRow(['Dani Demo', '8710000004', 'Calle Uno', '60000004', 'sacar', 1]);
    const e = l.addWorksheet('ESCOLAR 2026');
    e.addRow(['NOMBRE', 'TELEFONO', 'TAG', 'STATUS', 'PUESTO']);
    e.addRow(['Eli Demo', '8710000005', '60000005', 'CORRECTO', 'Docente o personal escolar']);
    e.addRow(['Fer Demo', '8710000006', '60000006', 'OK', 'PADRE DE FAMILIA']);
    e.addRow(['Gus Demo', '8710000007', '60000007', 'OK', 'conserje']);
    return Buffer.from(await l.xlsx.writeBuffer());
  }

  it('CORRECTO sale OK, una nota sale vacía con su corrección, y el puesto "docente o personal escolar" sale docente', async () => {
    const { plantilla, reporte } = await convertir(await libro(), { cicloFin: '2027-07' });
    const tablas = await leerArchivo(plantilla, 'plantilla.xlsx');
    const tags = Object.fromEntries(tablas.filter((f) => f.hoja === 'Tags').map((f) => [f.v.numero, f.v]));
    expect(Object.fromEntries(Object.entries(tags).map(([n, v]) => [n, v.estatus]))).toEqual({
      '60000001': 'OK', '60000002': 'OK', '60000003': '', '60000004': 'SACAR', '60000005': 'OK', '60000006': 'OK', '60000007': 'OK',
    });

    const puestos = tablas.filter((f) => f.hoja === 'Titulares' && f.v.tipo === 'escolar').map((f) => f.v.puesto);
    expect(puestos).toEqual(['docente', 'padre de familia', '']);
    const motivos = reporte.correcciones.map((c) => `${c.hoja}:${c.fila}:${c.motivo.slice(0, 20)}`);
    expect(motivos).toEqual(expect.arrayContaining(['RESIDENTES:4:El estatus no es OK,', 'ESCOLAR 2026:4:El puesto no es padr']));
    expect(JSON.stringify(reporte.correcciones)).not.toMatch(/nota demo/);
  });
});

/**
 * Spec 015 (T-1b, AC-8, AC-9): hoja Historial desde un RESIDENTES sintético. Los patrones (mes a mes, varios meses, anual y
 * mixto) se generan aquí; ningún dato sale del Excel real.
 */
describe('hoja Historial (spec 015)', () => {
  const MESES = Array.from({ length: 46 }, (_, i) => {
    const n = 2022 * 12 + 2 + i; // desde 2022-03
    return `${Math.floor(n / 12)}-${String((n % 12) + 1).padStart(2, '0')}`;
  });
  const PERSONALES = ['Persona Sintetica', '8719990001', 'sintetica@ejemplo.test', 'Calle Sintetica', 'Torre Z'];

  /** Patrón por índice: 0 mes a mes, 1 cada 3 meses (3), 2 anual (12), 3 mixto; se elige con un LCG para que sea determinista. */
  function patron(i: number): Record<string, number> {
    const celdas: Record<string, number> = {};
    let x = 1103515245 * (i + 7) + 12345;
    const azar = () => ((x = (x * 1103515245 + 12345) % 2147483648) / 2147483648);
    const inicio = Math.floor(azar() * 20);
    for (let k = inicio; k < MESES.length;) {
      const tipo = i % 4 === 3 ? Math.floor(azar() * 3) : i % 4;
      const meses = [1, 3, 12][tipo];
      celdas[MESES[k]] = meses;
      k += meses + (azar() < 0.2 ? 1 : 0); // a veces se atrasa un mes
    }
    return celdas;
  }

  async function libro(filas: { nombre: string; tag: string; celdas: Record<string, number | string> }[], conProveedor?: string): Promise<Buffer> {
    const l = new ExcelJS.Workbook();
    const r = l.addWorksheet('RESIDENTES');
    r.addRow(['NOMBRE', 'CORREO', 'CALLE', 'EDIFICIO', 'DEPTO/CASA', 'TELEFONO', 'TAG', 'ESTATUS', ...MESES]);
    filas.forEach((f, i) => r.addRow([f.nombre, PERSONALES[2], PERSONALES[3], PERSONALES[4], String(i + 1), PERSONALES[1], f.tag, 'OK', ...MESES.map((m) => f.celdas[m] ?? '')]));
    if (conProveedor) {
      const p = l.addWorksheet('proveedores');
      p.addRow(['NOMBRE', 'TELEFONO', 'CALLE', 'TAG', 'ESTATUS']);
      p.addRow(['Proveedor Sintetico', '8719990002', 'Calle Sintetica', conProveedor, 'OK']);
    }
    return Buffer.from(await l.xlsx.writeBuffer());
  }

  const historialDe = async (plantilla: Buffer) => (await leerArchivo(plantilla, 'p.xlsx')).filter((f) => f.hoja === 'Historial');

  it('AC-8 invariante: el pagado hasta que sale del historial de cada TAG es el de su fila en Tags (40 TAGs con 4 patrones)', async () => {
    const filas = Array.from({ length: 40 }, (_, i) => ({ nombre: `${PERSONALES[0]} ${i}`, tag: String(70000000 + i), celdas: patron(i) }));
    const { plantilla, reporte } = await convertir(await libro(filas));
    const leidas = await leerArchivo(plantilla, 'p.xlsx');
    const tags = Object.fromEntries(leidas.filter((f) => f.hoja === 'Tags').map((f) => [f.v.numero, f.v.pagado_hasta]));
    const porTag = new Map<string, Record<string, number>>();
    for (const f of leidas.filter((x) => x.hoja === 'Historial')) porTag.set(f.v.tag, { ...(porTag.get(f.v.tag) ?? {}), [f.v.mes]: Number(f.v.meses_pagados) });
    expect(porTag.size).toBe(40);
    for (const [tag, celdas] of porTag) expect([tag, pagadoHastaDesdeColumnas(celdas)]).toEqual([tag, tags[tag]]);
    // Los 4 patrones aparecen: mes a mes (1), varios meses (3) y anual (12).
    expect(new Set(leidas.filter((x) => x.hoja === 'Historial').map((f) => f.v.meses_pagados))).toEqual(new Set(['1', '3', '12']));
    expect(reporte.historial).toMatchObject({ tags: 40, celdasInvalidas: 0, anterioresA2022: 0 });
    expect(reporte.historial.filas).toBe(leidas.filter((x) => x.hoja === 'Historial').length);
  });

  it('AC-8 datos personales: la hoja Historial solo trae tag, mes y meses_pagados; ninguna celda es nombre, teléfono, correo ni domicilio', async () => {
    const { plantilla } = await convertir(await libro([{ nombre: PERSONALES[0], tag: '70000001', celdas: { '2024-01': 1, '2024-02': 12 } }]), { soloHistorial: true });
    const l = new ExcelJS.Workbook();
    await l.xlsx.load(plantilla as unknown as ArrayBuffer);
    expect(l.worksheets.map((w) => w.name)).toEqual(['Historial']); // --solo-historial
    const valores: string[] = [];
    l.worksheets[0].eachRow((r) => (r.values as ExcelJS.CellValue[]).slice(1).forEach((c) => valores.push(String(c))));
    expect(valores.slice(0, 3)).toEqual(['tag', 'mes', 'meses_pagados']);
    expect(valores).toEqual(['tag', 'mes', 'meses_pagados', '70000001', '2024-01', '1', '70000001', '2024-02', '12']);
    for (const p of PERSONALES) expect(valores.some((v) => v.includes(p))).toBe(false);
    // Completeness (B-1): un .xlsx con solo Historial no es "ninguna hoja de la plantilla".
    expect((await leerArchivo(plantilla, 'solo-historial.xlsx')).map((f) => f.hoja)).toEqual(['Historial', 'Historial']);
  });

  it('AC-9: barra (mismos conteos a cada TAG), repetido (gana la primera fila), proveedor gana, texto e inválidos a correcciones', async () => {
    const { plantilla, reporte } = await convertir(await libro([
      { nombre: 'Uno Sintetico', tag: '71000001/71000002', celdas: { '2023-01': 12 } },
      { nombre: 'Dos Sintetico', tag: '71000001', celdas: { '2023-05': 1 } }, // repetido: se omite
      { nombre: 'Tres Sintetico', tag: '71000003', celdas: { '2023-01': 'pagó', '2023-02': 1.5, '2023-03': -1, '2023-04': 121, '2023-05': 0, '2023-06': 2 } },
      { nombre: 'Cuatro Sintetico', tag: '71000004', celdas: { '2023-01': 1 } }, // también en proveedores
      { nombre: 'Cinco Sintetico', tag: '7100005', celdas: { '2023-01': 1 } }, // 7 dígitos
    ], '71000004'));
    const h = (await historialDe(plantilla)).map((f) => [f.v.tag, f.v.mes, f.v.meses_pagados]);
    expect(h).toEqual([['71000001', '2023-01', '12'], ['71000002', '2023-01', '12'], ['71000003', '2023-06', '2']]);
    expect(reporte.historial).toEqual({ filas: 3, tags: 3, celdasInvalidas: 4, anterioresA2022: 0 });
    const motivos = reporte.correcciones.filter((c) => c.tag === '71000003').map((c) => c.motivo);
    expect(motivos).toHaveLength(4);
    expect(motivos[0]).toMatch(/2023-01 no es un número: no cuenta para el pagado hasta ni entra al historial/); // ilegible: una sola línea
    // Decimal y más de 120 son ilegibles desde 2026-12-22: tampoco cuentan para el pagado hasta.
    expect(motivos.slice(1)).toEqual([
      'La celda de 2023-02 no es un entero: no cuenta para el pagado hasta ni entra al historial.',
      'La celda de 2023-03 es negativo: no cuenta para el pagado hasta ni entra al historial.',
      'La celda de 2023-04 pasa de 120 meses: no cuenta para el pagado hasta ni entra al historial.',
    ]);
    expect(JSON.stringify(reporte.correcciones)).not.toMatch(/pagó|Sintetico/);
  });

  it('un mes anterior a marzo 2022 no entra al historial (lo cuenta el reporte) y la plantilla completa trae la hoja', async () => {
    const l = new ExcelJS.Workbook();
    const r = l.addWorksheet('RESIDENTES');
    r.addRow(['NOMBRE', 'TELEFONO', 'CALLE', 'TAG', '2022-02', '2022-03']);
    r.addRow(['Seis Sintetico', '8719990006', 'Calle Sintetica', '72000001', 1, 1]);
    const { plantilla, reporte } = await convertir(Buffer.from(await l.xlsx.writeBuffer()));
    expect(reporte.historial).toMatchObject({ filas: 1, anterioresA2022: 1 });
    const w = new ExcelJS.Workbook();
    await w.xlsx.load(plantilla as unknown as ArrayBuffer);
    expect(w.worksheets.map((x) => x.name)).toEqual(['Calles', 'Titulares', 'Vehiculos', 'Tags', 'Historial']);
  });
});

/**
 * Celdas de mes con un valor por TAG (Excel R9, hoja proveedores: "1;1;1", "12;12", "2;2"). Antes `Number("1;1;1")` daba NaN
 * y la celda se perdía en silencio: 109 de 220 TAGs de proveedores salían sin pagado hasta. Datos ficticios.
 */
describe('celdas de mes con varios valores (2026-12-22)', () => {
  it('a;a;…;a vale a meses por TAG; un número (nativo o texto) vale ese número; valores distintos o texto son ilegibles', () => {
    expect(leerCeldaMeses('1;1;1')).toEqual({ meses: 1 });
    expect(leerCeldaMeses('12;12')).toEqual({ meses: 12 });
    expect(leerCeldaMeses('2;2;')).toEqual({ meses: 2 });
    expect(leerCeldaMeses(' 1 ; 1 ')).toEqual({ meses: 1 });
    expect(leerCeldaMeses('12')).toEqual({ meses: 12 });
    expect(leerCeldaMeses(3)).toEqual({ meses: 3 });
    expect(leerCeldaMeses({ formula: 'A1', result: 6 } as never)).toEqual({ meses: 6 });
    expect(leerCeldaMeses('1;2')).toEqual({ ilegible: expect.stringContaining('valores distintos') });
    expect(leerCeldaMeses('pagó')).toEqual({ ilegible: 'no es un número' });
    expect(leerCeldaMeses('1;;1')).toEqual({ ilegible: 'no es un número' });
    expect(leerCeldaMeses(-1)).toEqual({ ilegible: 'es negativo' });
    // Decimales y más de 120 (antes daban "2026-1.5" o "5859-04" sin aviso).
    expect(leerCeldaMeses(1.5)).toEqual({ ilegible: 'no es un entero' });
    expect(leerCeldaMeses('1.5;1.5')).toEqual({ ilegible: 'no es un entero' });
    expect(leerCeldaMeses(46000)).toEqual({ ilegible: 'pasa de 120 meses' });
    expect(leerCeldaMeses('121;121')).toEqual({ ilegible: 'pasa de 120 meses' });
    expect(leerCeldaMeses('120')).toEqual({ meses: 120 });
    // Errores de Excel (antes se leían como celda vacía).
    expect(leerCeldaMeses({ error: '#N/A' } as never)).toEqual({ ilegible: 'trae un error de Excel' });
    expect(leerCeldaMeses({ formula: 'A1', result: { error: '#REF!' } } as never)).toEqual({ ilegible: 'trae un error de Excel' });
    expect(leerCeldaMeses({ formula: 'A1' } as never)).toEqual({ ilegible: 'es una fórmula sin resultado guardado' });
    expect(leerCeldaMeses({ sharedFormula: 'F2', result: 2 } as never)).toEqual({ meses: 2 });
    expect(leerCeldaMeses({ formula: 'A1', result: '' } as never)).toBeNull();
    for (const vacia of [null, undefined, '', '  ', 0, '0', '0;0', '-']) expect(leerCeldaMeses(vacia)).toBeNull();
  });

  async function libro(): Promise<Buffer> {
    const l = new ExcelJS.Workbook();
    const p = l.addWorksheet('proveedores');
    p.addRow(['NOMBRE', 'TELEFONO', 'CALLE', 'TAG', 'ESTATUS', '2026-01', '2026-02', '2026-03']);
    p.addRow(['Prov Uno', '8710000101', 'Calle Uno', '80000001;80000002;80000003', 'OK', '1;1;1', '1;1;1', null]);
    p.addRow(['Prov Dos', '8710000102', 'Calle Uno', '80000004 / 80000005', 'OK', '12;12', null, null]);
    p.addRow(['Prov Tres', '8710000103', 'Calle Uno', '80000006;80000007', 'OK', '2;2;', null, null]);
    p.addRow(['Prov Cuatro', '8710000104', 'Calle Uno', '80000008', 'OK', ' 1 ; 1 ', null, null]);
    p.addRow(['Prov Cinco', '8710000105', 'Calle Uno', '80000009/80000010', 'OK', '1;2', null, null]);
    p.addRow(['Prov Seis', '8710000106', 'Calle Uno', '80000011', 'OK', '12', null, null]);
    p.addRow(['Prov Siete', '8710000107', 'Calle Uno', '80000012', 'OK', 3, null, null]);
    p.addRow(['Prov Ocho', '8710000108', 'Calle Uno', '80000013;80000014', 'OK', 1, '1;1', '1;2']); // fila mixta
    p.addRow(['Prov Nueve', '8710000109', 'Calle Uno', '80000015', 'OK', null, null, null]);
    const r = l.addWorksheet('RESIDENTES');
    r.addRow(['NOMBRE', 'TELEFONO', 'CALLE', 'TAG', 'ESTATUS', '2026-01', '2026-02']);
    r.addRow(['Resi Uno', '8710000201', 'Calle Uno', '80000101/80000102', 'OK', '1;1', 'x']);
    const e = l.addWorksheet('ESCOLAR 2026');
    e.addRow(['NOMBRE', 'TELEFONO', 'TAG', 'STATUS']);
    e.addRow(['Esco Uno', '8710000301', '80000201', 'OK']);
    e.addRow(['Esco Dos', '8710000302', '80000202', 'CANCELAR']);
    const c = l.addWorksheet('CARGA PANEL VIGENTE');
    c.getCell('I2').value = 'FECHA ACTUALIZACIÓN';
    c.getRow(7).values = ['*Person ID', '*Organization', '*Person Name', '*Gender', 'Contact', 'Email', 'Effective Time', 'Expiry Time', 'Card No.', 'Room No.'];
    c.getRow(8).values = [1, 'Org', 'Persona', 1, null, null, null, null, '80000001;80000009;80000015', 1];
    c.getRow(9).values = [2, 'Org', 'Persona', 1, null, null, null, null, '80000101;99999999;1234567890', 1];
    return Buffer.from(await l.xlsx.writeBuffer());
  }

  it('proveedores y residentes: el pagado hasta sale de las celdas a;a;a; lo ilegible avisa y corrige sin datos personales', async () => {
    const { plantilla, reporte } = await convertir(await libro());
    const tablas = await leerArchivo(plantilla, 'p.xlsx');
    const pagado = Object.fromEntries(tablas.filter((f) => f.hoja === 'Tags').map((f) => [f.v.numero, f.v.pagado_hasta]));
    expect(pagado).toEqual({
      80000001: '2026-02', 80000002: '2026-02', 80000003: '2026-02', // "1;1;1" en dos meses
      80000004: '2026-12', 80000005: '2026-12', // "12;12"
      80000006: '2026-02', 80000007: '2026-02', // "2;2;"
      80000008: '2026-01', // " 1 ; 1 "
      80000009: '', 80000010: '', // "1;2": ilegible
      80000011: '2026-12', // "12" en texto
      80000012: '2026-03', // número nativo
      80000013: '2026-02', 80000014: '2026-02', // mixta: 1 + "1;1"; el "1;2" no cuenta
      80000015: '', // sin celdas de mes
      80000101: '2026-01', 80000102: '2026-01', // RESIDENTES "1;1"; la "x" no cuenta
      80000201: '', 80000202: '',
    });
    // Historial (spec 015) usa la misma lectura: "1;1" entra como 1 a cada TAG.
    expect(tablas.filter((f) => f.hoja === 'Historial').map((f) => [f.v.tag, f.v.mes, f.v.meses_pagados])).toEqual([['80000101', '2026-01', '1'], ['80000102', '2026-01', '1']]);

    const ilegibles = reporte.correcciones.filter((c) => /no cuenta para el pagado hasta/.test(c.motivo));
    expect(ilegibles.map((c) => [c.hoja, c.fila, c.tag])).toEqual([
      ['RESIDENTES', 2, '80000101/80000102'], ['proveedores', 6, '80000009/80000010'], ['proveedores', 9, '80000013/80000014'],
    ]);
    expect(ilegibles[1].motivo).toBe('La celda de 2026-01 trae valores distintos por TAG: no cuenta para el pagado hasta.');
    expect(reporte.advertencias.filter((a) => /no cuenta para el pagado hasta/.test(a.motivo))).toHaveLength(3);
    expect(reporte.celdasMesIlegibles).toBe(3);
    expect(reporte.historial.celdasInvalidas).toBe(1);
    const csv = csvCorrecciones(reporte.correcciones);
    expect(csv).not.toMatch(/Prov |Resi |Esco |87100|1;2/);
  });

  it('reporte obligatorio: TAGs sin pagado hasta por hoja y motivo, y cruce con CARGA PANEL VIGENTE (solo conteos)', async () => {
    const { reporte } = await convertir(await libro());
    expect(reporte.sinPago).toEqual({
      residentes: {},
      proveedores: { celdasIlegibles: 2, sinMeses: 1 },
      escolares: { escolarSinCicloFin: 1, escolarCancelado: 1 },
    });
    expect(reporte.conCeldasIlegibles).toEqual({ residentes: 2, proveedores: 2, escolares: 0 });
    expect(reporte.cargaPanel).toEqual({ tarjetas: 5, noLeidas: 1, sinPago: { residentes: 0, proveedores: 2, escolares: 0 }, sinCobro: 0, noConvertidas: 1 });
    // Sin la hoja no hay cruce.
    expect((await convertir(readFileSync(FIXTURE), { cicloFin: '2027-07' })).reporte.cargaPanel).toBeNull();
  });

  it('decimales, más de 120 y errores de Excel en el libro: la celda no cuenta y va a correcciones', async () => {
    const l = new ExcelJS.Workbook();
    const p = l.addWorksheet('proveedores');
    p.addRow(['NOMBRE', 'TELEFONO', 'CALLE', 'TAG', 'ESTATUS', '2026-01', '2026-02']);
    p.addRow(['Prov Diez', '8710000110', 'Calle Uno', '80000301', 'OK', 1.5, '1.5;1.5']);
    p.addRow(['Prov Once', '8710000111', 'Calle Uno', '80000302', 'OK', 46000, null]);
    p.addRow(['Prov Doce', '8710000112', 'Calle Uno', '80000303', 'OK', { error: '#N/A' }, { formula: 'Z1', result: { error: '#REF!' } }]);
    p.addRow(['Prov Trece', '8710000113', 'Calle Uno', '80000304', 'OK', { formula: 'Z2' }, 2]);
    const { plantilla, reporte } = await convertir(Buffer.from(await l.xlsx.writeBuffer()));
    const pagado = Object.fromEntries((await leerArchivo(plantilla, 'p.xlsx')).filter((f) => f.hoja === 'Tags').map((f) => [f.v.numero, f.v.pagado_hasta]));
    expect(pagado).toEqual({ 80000301: '', 80000302: '', 80000303: '', 80000304: '2026-03' });
    expect(reporte.correcciones.map((c) => [c.fila, c.motivo.replace(/: no cuenta.*/, ''), c.tag])).toEqual([
      [2, 'La celda de 2026-01 no es un entero', '80000301'], [2, 'La celda de 2026-02 no es un entero', '80000301'],
      [3, 'La celda de 2026-01 pasa de 120 meses', '80000302'],
      [4, 'La celda de 2026-01 trae un error de Excel', '80000303'], [4, 'La celda de 2026-02 trae un error de Excel', '80000303'],
      [5, 'La celda de 2026-01 es una fórmula sin resultado guardado', '80000304'],
    ]);
    expect(reporte.sinPago.proveedores).toEqual({ celdasIlegibles: 3 });
    expect(reporte.conCeldasIlegibles.proveedores).toBe(1);
  });

  it('si CARGA PANEL VIGENTE no trae la columna Card No., avisa en lugar de dar el cruce en ceros', async () => {
    const l = new ExcelJS.Workbook();
    l.addWorksheet('RESIDENTES').addRow(['NOMBRE', 'TELEFONO', 'CALLE', 'TAG']);
    l.addWorksheet('CARGA PANEL VIGENTE').addRow(['*Person ID', 'Tarjeta']);
    const { reporte } = await convertir(Buffer.from(await l.xlsx.writeBuffer()));
    expect(reporte.cargaPanel).toEqual({ sinColumnaCardNo: true });
    expect(reporte.advertencias).toEqual([{ hoja: 'CARGA PANEL VIGENTE', fila: 0, motivo: expect.stringContaining('No se encontró la columna Card No.') }]);
  });
});

describe('personal especial en proveedores (--especiales, 2026-12-22)', () => {
  /** `orden`: las filas pueden cambiar de lugar entre versiones del Excel. */
  async function libro(orden: number[] = [0, 1, 2, 3]): Promise<Buffer> {
    const l = new ExcelJS.Workbook();
    const p = l.addWorksheet('proveedores');
    p.addRow(['NOMBRE', 'TELEFONO', 'CALLE', 'TAG', 'ESTATUS', '2026-01']);
    const filas = [
      ['Servicio Demo', '8710000401', 'Calle Uno', '81000001;81000002', 'OK', null],
      ['Sin Meses Demo', '8710000402', 'Calle Uno', '81000003', 'OK', null], // tampoco trae meses, pero nadie la marcó
      ['Paga Demo', '8710000403', 'Calle Uno', '81000004', 'OK', 1],
      ['Servicio Con Mes Demo', '8710000404', 'Calle Uno', '81000005', 'OK', 2],
    ];
    orden.forEach((i) => p.addRow(filas[i]));
    const c = l.addWorksheet('CARGA PANEL VIGENTE');
    c.addRow(['Card No.']);
    c.addRow(['81000001;81000003;81000004']);
    return Buffer.from(await l.xlsx.writeBuffer());
  }
  const tiposPorTag = async (plantilla: Buffer): Promise<Record<string, string>> => {
    const filas = await leerArchivo(plantilla, 'p.xlsx');
    const tipo = Object.fromEntries(filas.filter((f) => f.hoja === 'Titulares').map((f) => [f.v.clave_externa, f.v.tipo]));
    return Object.fromEntries(filas.filter((f) => f.hoja === 'Tags').map((f) => [f.v.numero, tipo[f.v.titular]]));
  };

  it('sin la lista nada se infiere; con ella salen como personal especial, en `sinCobro` y no en `sinPago`, aunque cambien de fila', async () => {
    const sin = await convertir(await libro());
    expect(new Set(Object.values(await tiposPorTag(sin.plantilla)))).toEqual(new Set(['proveedor']));
    expect(sin.reporte).toMatchObject({ filasSinPagos: 2, sinPago: { proveedores: { sinMeses: 3 } }, sinCobro: { titulares: 0, tags: 0 }, cargaPanel: { sinPago: { proveedores: 2 }, sinCobro: 0 } });

    for (const orden of [[0, 1, 2, 3], [3, 2, 1, 0]]) {
      const { plantilla, reporte } = await convertir(await libro(orden), { especiales: ['81000001', '81000002'] });
      expect(await tiposPorTag(plantilla)).toEqual({ 81000001: 'personal_especial', 81000002: 'personal_especial', 81000003: 'proveedor', 81000004: 'proveedor', 81000005: 'proveedor' });
      expect(reporte.filasSinPagos).toBe(1);
      expect(reporte.sinPago.proveedores).toEqual({ sinMeses: 1 });
      expect(reporte.sinCobro).toEqual({ titulares: 1, tags: 2, tagsConMeses: 0, tagsNoEncontrados: 0 });
      expect(reporte.cargaPanel).toMatchObject({ sinPago: { proveedores: 1 }, sinCobro: 1 });
    }
  });

  it('conserva la clave externa del proveedor, para que reimportar reconozca al titular', async () => {
    const { plantilla } = await convertir(await libro(), { especiales: ['81000001', '81000002'] });
    expect((await leerArchivo(plantilla, 'p.xlsx')).find((f) => f.v.nombre === 'Servicio Demo')?.v).toMatchObject({ tipo: 'personal_especial', clave_externa: claveExterna('P', 'Servicio Demo', '8710000401') });
  });

  it('una lista con solo parte de los TAGs del titular aborta con la fila, sin números de TAG', async () => {
    await expect(convertir(await libro(), { especiales: ['81000001'] })).rejects.toThrow('--especiales no trae todos los TAGs del titular en proveedores, fila 2: agrega los que faltan o quita los que sobran.');
  });

  it('cuenta los TAGs que no están en proveedores y advierte si el marcado trae meses pagados', async () => {
    const { reporte } = await convertir(await libro(), { especiales: ['81000005', '89999999'] });
    expect(reporte.sinCobro).toEqual({ titulares: 1, tags: 1, tagsConMeses: 1, tagsNoEncontrados: 1 });
    expect(reporte.advertencias).toContainEqual({ hoja: 'proveedores', fila: 5, motivo: expect.stringContaining('trae celdas de mes') });
  });

  it('el archivo de la lista: 8 dígitos con cualquier separador; vacío o con otro valor es error', () => {
    expect(leerEspeciales('﻿81000001, 81000002\r\n81000003;\n')).toEqual(['81000001', '81000002', '81000003']);
    expect(() => leerEspeciales('81000001 17')).toThrow('1 valores no son un TAG de 8 dígitos');
    expect(() => leerEspeciales('\n')).toThrow('no trae TAGs');
  });
});
