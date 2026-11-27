import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { leerArchivo } from '../src/modulos/importacion/plantilla';
import ExcelJS from 'exceljs';
import { convertir } from './convertir-inovaccess';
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
    ws.addRow(['Dani Ejemplo', '8710000004', 'Calle Uno', '50000104', 'Vehiculo raro JKL-012-D; Sin placas Honda', 'OK']);
    const { plantilla, reporte } = await convertir(Buffer.from(await libro.xlsx.writeBuffer()));

    expect(reporte).toMatchObject({ vehiculos: 4, vehiculosConMarca: 2, vehiculosMarcaInferida: 1, vehiculosModeloIgualMarca: 1, vehiculosSinIdentificar: 1 });
    expect(reporte.advertencias.map((a) => a.motivo)).toEqual(expect.arrayContaining([
      expect.stringContaining('No se identificó la marca del vehículo "Vehiculo raro"'),
      expect.stringContaining('no trae placas reconocibles'),
    ]));
    const filas = await leerArchivo(plantilla, 'p.xlsx');
    expect(filas.filter((f) => f.hoja === 'Vehiculos').map((f) => [f.v.marca_modelo, f.v.placas])).toEqual([
      ['Nissan Versa', 'ABC-123-A'], ['Nissan Tsuru', 'DEF-456-B'], ['Toyota', 'GHI-789-C'], ['SIN IDENTIFICAR', 'JKL-012-D'],
    ]);
  });
});
