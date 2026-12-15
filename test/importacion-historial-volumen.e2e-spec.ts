import ExcelJS from 'exceljs';
import { Client } from 'pg';
import { celdasVolumen, libroHistorial, tagsVolumen } from '../perf/historial-volumen';
import { escenarioHttp } from './arnes';

/**
 * Spec 015, AC-11: ~6,000 TAGs × 46 meses dispersos (~167k celdas sintéticas, `perf/historial-volumen.ts`): vista previa ≤ 20 s y
 * confirmación ≤ 30 s en una sola transacción, sin 40P01 contra una transferencia de calle simultánea, y reimportar no cambia nada.
 * El límite de 384 MB de la API se mide aparte (`perf/historial-volumen.ts --medir`; CI no limita la memoria).
 */
describe('importación del historial: volumen (spec 015, AC-11)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  const V = '/api/v1';
  const TAGS = tagsVolumen(6000);
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo']);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
  });
  afterAll(async () => {
    await db.end();
    await e.cerrar();
  });

  /** Los 6,000 TAGs sintéticos (sin cobro: visitas programadas, sin domicilio). */
  async function base(): Promise<Buffer> {
    const wb = new ExcelJS.Workbook();
    const tit = wb.addWorksheet('Titulares');
    tit.addRow(['clave_externa', 'tipo', 'nombre']);
    for (let i = 1; i <= 600; i++) tit.addRow([`HV-${i}`, 'visita_programada', `Historial Sintetico ${i}`]);
    const tags = wb.addWorksheet('Tags');
    tags.addRow(['numero', 'titular']);
    TAGS.forEach((n, i) => tags.addRow([n, `HV-${1 + (i % 600)}`]));
    return Buffer.from(await wb.xlsx.writeBuffer());
  }

  it('vista previa ≤ 20 s y confirmación ≤ 30 s; una transferencia simultánea no da 40P01; reimportar deja la tabla igual', async () => {
    const admin = e.api('admin.demo');
    const b = await admin.enviarArchivo(`${V}/importaciones`, await base(), 'base.xlsx');
    expect((await admin.post(`${V}/importaciones/${b.body.id}/confirmar`)).status).toBe(200);

    const celdas = celdasVolumen(TAGS);
    expect(celdas.length).toBeGreaterThan(140_000);
    const archivo = await libroHistorial(celdas);
    let t = Date.now();
    const previa = await admin.enviarArchivo(`${V}/importaciones`, archivo, 'historial.xlsx');
    const msPrevia = Date.now() - t;
    expect(previa.status).toBe(201);
    expect(previa.body.historial).toMatchObject({ nuevas: celdas.length, omitidas: { tagInexistente: 0, valorInvalido: 0 } });
    expect(JSON.stringify(previa.body).length).toBeLessThan(200 * 1024); // AC-14 (sin la lista de TAGs de Tags: archivo solo Historial)

    const calle = (await admin.post(`${V}/calles`, { nombre: 'Calle Volumen Origen', claveCorta: 'VOLO' })).body.id;
    const destino = (await admin.post(`${V}/calles`, { nombre: 'Calle Volumen Destino', claveCorta: 'VOLD' })).body.id;
    t = Date.now();
    const [ok, transferencia] = await Promise.all([
      admin.post(`${V}/importaciones/${previa.body.id}/confirmar`),
      admin.post(`${V}/calles/${calle}/transferir`, { calleDestinoId: destino }),
    ]);
    const msConfirmar = Date.now() - t;
    expect(ok.status).toBe(200);
    expect(transferencia.body.codigo).not.toBe('CONFLICTO');
    expect(JSON.stringify(transferencia.body)).not.toMatch(/40P01|deadlock/i);
    console.log(`Historial de ${celdas.length} celdas: vista previa ${(msPrevia / 1000).toFixed(1)} s, confirmación ${(msConfirmar / 1000).toFixed(1)} s`);
    expect(msPrevia).toBeLessThan(20_000);
    expect(msConfirmar).toBeLessThan(30_000);

    const contar = async () => (await db.query('SELECT count(*)::int AS n, sum(meses_pagados)::int AS s FROM historial_pagos_importado')).rows[0];
    const antes = await contar();
    expect(antes.n).toBe(celdas.length);
    const otra = await admin.enviarArchivo(`${V}/importaciones`, archivo, 'historial.xlsx');
    expect(otra.body.historial).toMatchObject({ nuevas: 0, actualizadas: 0, aCero: 0, sinCambios: celdas.length });
    expect((await admin.post(`${V}/importaciones/${otra.body.id}/confirmar`)).status).toBe(200);
    expect(await contar()).toEqual(antes);
  }, 900_000);
});
