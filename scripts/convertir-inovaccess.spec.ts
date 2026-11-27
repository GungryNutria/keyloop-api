import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { leerArchivo } from '../src/modulos/importacion/plantilla';
import { convertir } from './convertir-inovaccess';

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
