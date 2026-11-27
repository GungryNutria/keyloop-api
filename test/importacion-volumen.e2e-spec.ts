import ExcelJS from 'exceljs';
import { escenarioHttp } from './arnes';

/** RNF-16: importar el Excel convertido de INOVACCESS (unos 6,500 TAGs y 3,500 titulares) en 15 minutos o menos, y repetirlo sin duplicar. */
describe('importación de volumen (RNF-16)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  const V = '/api/v1';
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'caja.norte']);
  });
  afterAll(() => e.cerrar());

  async function libro(): Promise<Buffer> {
    const wb = new ExcelJS.Workbook();
    const calles = wb.addWorksheet('Calles');
    calles.addRow(['nombre', 'clave_corta']);
    calles.addRow(['Calle Masiva', 'MAS']);
    const tit = wb.addWorksheet('Titulares');
    tit.addRow(['clave_externa', 'tipo', 'nombre', 'celular', 'calle', 'edificio', 'interior', 'tenencia']);
    for (let i = 1; i <= 3500; i++) tit.addRow([`M-${i}`, 'residente', `Masivo Sintetico ${i}`, `87${String(i).padStart(8, '0')}`, 'Calle Masiva', '', String(i), 'propietario']);
    const veh = wb.addWorksheet('Vehiculos');
    veh.addRow(['titular', 'marca_modelo', 'placas']);
    for (let i = 1; i <= 3500; i++) veh.addRow([`M-${i}`, 'Auto Sintetico', `MAS-${i}`]);
    const tags = wb.addWorksheet('Tags');
    tags.addRow(['numero', 'titular', 'placas', 'pagado_hasta', 'estatus']);
    for (let n = 0; n < 6500; n++) tags.addRow([String(60000000 + n), `M-${1 + (n % 3500)}`, n < 3500 ? `MAS-${n + 1}` : '', `2026-${String(1 + (n % 12)).padStart(2, '0')}`, ['OK', 'MOROSO', 'SUSPENDER', 'AVISAR'][n % 4]]);
    return Buffer.from(await wb.xlsx.writeBuffer());
  }

  it('importa 3,500 titulares y 6,500 TAGs en minutos y la segunda corrida no cambia nada', async () => {
    const archivo = await libro();
    const t0 = Date.now();
    const previa = await e.api('admin.demo').enviarArchivo(`${V}/importaciones`, archivo, 'masivo.xlsx');
    expect(previa.status).toBe(201);
    expect(previa.body.errores).toEqual([]);
    expect(previa.body.conteos).toEqual({ nuevas: 1 + 3500 + 3500 + 6500, actualizadas: 0, sinCambios: 0, conError: 0, conAdvertencia: 0, conservados: 0 });
    const ok = await e.api('admin.demo').post(`${V}/importaciones/${previa.body.id}/confirmar`);
    const ms = Date.now() - t0;
    expect(ok.status).toBe(200);
    expect(ms).toBeLessThan(15 * 60_000);
    console.log(`Importación de 6,500 TAGs y 3,500 titulares: ${(ms / 1000).toFixed(1)} s (vista previa y confirmación)`);

    const otra = await e.api('admin.demo').enviarArchivo(`${V}/importaciones`, archivo, 'masivo.xlsx');
    expect(otra.body.conteos).toEqual({ nuevas: 0, actualizadas: 0, sinCambios: 1 + 3500 + 3500 + 6500, conError: 0, conAdvertencia: 0, conservados: 0 });
    expect((await e.api('admin.demo').post(`${V}/importaciones/${otra.body.id}/confirmar`)).status).toBe(200);

    const r = await e.api('caja.norte').get(`${V}/busqueda?q=60006499`);
    expect(r.body.resultados[0]).toMatchObject({ tipo: 'tag', titulo: 'TAG 60006499' });
    const total = (await e.api('admin.demo').get(`${V}/importaciones`)).body;
    expect(total).toHaveLength(2);
  }, 900_000);
});
