import ExcelJS from 'exceljs';
import { Client } from 'pg';
import { PLANTILLA } from '../src/modulos/importacion/plantilla';
import { escenarioHttp } from './arnes';

/** Los topes de `lector-xlsx.ts` mandan a dividir el archivo: aquí se prueba que hacerlo como dice el mensaje conserva el historial. */
describe('importación: topes y cómo dividir un archivo grande', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  const V = '/api/v1';
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo']);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
  });
  afterAll(async () => {
    await db.end();
    await e.cerrar();
  });

  type Fila = [string, string, number];
  const TAGS = ['10000001', '10000002', '10000004'];
  const MESES = ['2023-01', '2023-02', '2023-03', '2023-04', '2023-05', '2023-06'];
  const TODO: Fila[] = TAGS.flatMap((t) => MESES.map((m): Fila => [t, m, 1]));

  const importar = async (filas: Fila[]) => {
    const csv = Buffer.from(['tag,mes,meses_pagados', ...filas.map((f) => f.join(','))].join('\n'));
    const previa = await e.api('admin.demo').enviarArchivo(`${V}/importaciones`, csv, 'historial.csv');
    expect(previa.status).toBe(201);
    expect((await e.api('admin.demo').post(`${V}/importaciones/${previa.body.id}/confirmar`)).status).toBe(200);
  };
  /** Los meses que siguen guardados después de importar esos archivos, uno tras otro, sobre el historial completo. */
  const trasImportar = async (...archivos: Fila[][]): Promise<string[]> => {
    await importar(TODO);
    for (const a of archivos) await importar(a);
    const { rows } = await db.query(
      `SELECT g.numero || ' ' || to_char(h.mes, 'YYYY-MM') AS x FROM historial_pagos_importado h JOIN tags g ON g.id = h.tag_id
       WHERE h.privada_id = $1 AND h.meses_pagados > 0 ORDER BY 1`,
      [e.ids.privadas.norte],
    );
    return rows.map((r) => r.x as string);
  };
  const COMPLETO = TODO.map(([t, m]) => `${t} ${m}`);
  const conMeses = (meses: string[]) => TODO.filter(([, m]) => meses.includes(m));

  it('por bloques de meses seguidos sin repetir, o con cada TAG entero en un archivo: no se pierde nada, en cualquier orden', async () => {
    const primeros = conMeses(MESES.slice(0, 3));
    const ultimos = conMeses(MESES.slice(3));
    expect(await trasImportar(primeros, ultimos)).toEqual(COMPLETO);
    expect(await trasImportar(ultimos, primeros)).toEqual(COMPLETO);
    const unos = TODO.filter(([t]) => t === TAGS[0]);
    const otros = TODO.filter(([t]) => t !== TAGS[0]);
    expect(await trasImportar(unos, otros)).toEqual(COMPLETO);
    expect(await trasImportar(otros, unos)).toEqual(COMPLETO);
  });

  it('cortado en cualquier renglón, o con meses salteados, sí se pierden meses guardados: por eso el mensaje dice cómo', async () => {
    // El corte cae a la mitad del segundo TAG; el otro archivo trae el tercero completo, así que su rango cubre los 6 meses.
    expect(await trasImportar(TODO.slice(0, 9), TODO.slice(9))).toEqual(COMPLETO.filter((x) => !MESES.slice(0, 3).some((m) => x === `${TAGS[1]} ${m}`)));
    const salteados = [0, 1].map((r) => conMeses(MESES.filter((_, i) => i % 2 === r)));
    expect((await trasImportar(...salteados)).length).toBeLessThan(COMPLETO.length);
  });

  it('un texto enorme repetido en miles de filas se rechaza en la vista previa, sin guardar nada', async () => {
    const libro = new ExcelJS.Workbook();
    const hoja = libro.addWorksheet('Titulares');
    hoja.addRow(PLANTILLA.Titulares.columnas);
    const nombre = 'nombre '.repeat(30_000); // el libro lo guarda una sola vez, como texto compartido
    for (let i = 0; i < 3000; i++) hoja.addRow([`R-${i}`, 'proveedor', nombre]);
    const contar = async () => (await db.query('SELECT count(*)::int AS n FROM importaciones')).rows[0].n as number;
    const antes = await contar();
    const r = await e.api('admin.demo').enviarArchivo(`${V}/importaciones`, Buffer.from(await libro.xlsx.writeBuffer()), 'repetido.xlsx');
    expect([r.status, r.body.codigo]).toEqual([400, 'ARCHIVO_INVALIDO']);
    expect(r.body.mensaje).toMatch(/demasiado grande.*bloques de meses seguidos/);
    expect(await contar()).toBe(antes);
  });
});
