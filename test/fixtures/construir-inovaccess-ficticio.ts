/**
 * Construye `inovaccess-ficticio.xlsx`: un Excel que imita las hojas y columnas del análisis del Excel de INOVACCESS
 * (RESIDENTES con encabezado en la fila 6, proveedores y ESCOLAR 2026) con datos totalmente inventados.
 * Nunca se usa el archivo real. Uso: npx ts-node test/fixtures/construir-inovaccess-ficticio.ts
 */
import ExcelJS from 'exceljs';
import { join } from 'node:path';

const MESES = ['2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12'];

async function construir(): Promise<void> {
  const libro = new ExcelJS.Workbook();

  const res = libro.addWorksheet('RESIDENTES');
  res.addRow(['CONTROL DE RESIDENTES (ficticio)']);
  res.addRow(['Datos inventados para pruebas']);
  [3, 4, 5].forEach(() => res.addRow([]));
  res.addRow(['LLAVES', 'NOMBRE', 'CORREO', 'TARJETA', 'Vehiculo(s)', 'CALLE', 'EDIFICIO', 'DEPTO/CASA', 'TELEFONO', 'TAG', 'TAGS INACTIVOS', 'MESES ANTERIOR', 'MESES', ...MESES, 'ESTATUS', 'REVISIÓN', 'DIF MESES']);
  const fila = (n: Record<string, string | number>) => [
    '', n.nombre, n.correo ?? '', 1, n.vehiculo ?? '', n.calle, n.edificio ?? '', n.depto, n.tel, n.tag, '', n.anterior ?? '', '', ...MESES.map((m) => n[m] ?? ''), n.estatus ?? '', n.revision ?? '', n.dif ?? '',
  ];
  res.addRow(fila({ nombre: 'María Ejemplo', correo: 'maria@ejemplo.test', vehiculo: 'Auto Demo ABC-123-A', calle: 'Calle Uno', edificio: 'Torre B', depto: '0204', tel: '871 000 0001', tag: '50000001', '2026-01': 3, '2026-04': 5, estatus: 'SUSPENDER', revision: 'REVISAR', dif: 2 }));
  res.addRow(fila({ nombre: 'MARÍA EJEMPLO', calle: 'calle uno', edificio: 'torre b', depto: '204', tel: '8710000001', tag: '50000002', '2026-09': 1, '2026-10': 1, '2026-11': 1, estatus: 'MOROSO', anterior: 2 }));
  res.addRow(fila({ nombre: 'Ana Prueba', vehiculo: 'Moto Demo MOT-123; Auto Demo2 ZZZ-999-Z', calle: 'Calle Uno', edificio: 'Torre A', depto: '101', tel: '871 000 0003', tag: '50000003', '2026-12': 1, estatus: 'AVISAR' }));
  res.addRow(fila({ nombre: 'José Muestra', calle: 'Calle Dos', depto: '12', tel: '871 000 0004', tag: '50000004', estatus: 'SACAR' }));
  res.addRow(fila({ nombre: 'Sin Tag Demo', calle: 'Calle Dos', depto: '13', tel: '871 000 0005', tag: '', estatus: 'OK' }));
  res.addRow(fila({ nombre: 'Repetido Demo', calle: 'Calle Dos', depto: '14', tel: 'no tiene', tag: '50000003', estatus: 'OK' }));
  res.addRow(fila({ nombre: 'Sin Calle Demo', calle: '', depto: '15', tel: '871 000 0006', tag: '50000006', '2026-02': 2, estatus: 'OK' }));

  const prov = libro.addWorksheet('proveedores');
  prov.addRow(['llave', 'GAP', 'NOMBRE', 'EMAIL', 'TARJETA', 'Vehiculo(s)', 'CALLE/FRACCIONAMIENTO', 'EDIFICIO', 'DEPTO/CASA', 'TELEFONO', 'TAG', 'TAGS INACTIVOS', 'MESES DE SERVICIO', ...MESES, 'FACTURACION', 'TARJETAS PERDIDAS', 'ESTATUS']);
  prov.addRow(['', 'Jardines Demo SA de CV', 'Jardines Demo', 'jardines@demo.test', 2, 'Camioneta Demo PRV-001', 'Calle Uno', '', 'Local 1', '871 000 0010', '50000010; 50000011', '', '', ...MESES.map((m) => (m === '2026-11' ? 1 : '')), 'CON FACTURA', '', 'OK']);

  const esc = libro.addWorksheet('ESCOLAR 2026');
  esc.addRow(['ESCUELA', 'NOMBRE', 'PUESTO', 'Vehiculo(s)', 'DIRECCIÓN', 'TELEFONO', 'MARBETE', 'TAG', 'REACTIVACIONES PEND', 'TAGS INACTIVOS', 'TARJETAS PERDIDAS', 'STATUS', 'EMAIL', 'TARJETA', 'CALLE', 'EDIFICIO', 'DEPTO/CASA', 'ALUMNO', 'NIVEL']);
  esc.addRow(['Escuela Demo', 'Luis Ficticio', 'PADRE DE FAMILIA', 'Auto Demo XYZ-987-B', '', '871 000 0020', '018', '50000020', '', '', '', 'OK', '', 1, 'Calle Dos', '', '30', 'Alumno Ficticio', 'Primaria']);
  esc.addRow(['Escuela Demo', 'Docente Demo', 'DOCENTE', '', '', '871 000 0021', '', '50000021', '', '', '', 'CANCELAR', '', 1, 'Calle Dos', '', '31', 'Alumno Dos', 'Secundaria']);

  await libro.xlsx.writeFile(join(__dirname, 'inovaccess-ficticio.xlsx'));
}

void construir();
