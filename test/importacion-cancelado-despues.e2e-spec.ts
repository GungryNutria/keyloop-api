import ExcelJS from 'exceljs';
import { Client } from 'pg';
import { escenarioHttp } from './arnes';

type Fila = (string | number)[];
const V = '/api/v1';
const OMITIDO = [{ numero: '10000003', motivo: 'Se canceló después de la vista previa.' }];

/** Un TAG que se cancela entre la vista previa y la confirmación (perdido, robado) no se reactiva sin que nadie lo haya visto (specs 041 y 046). Datos ficticios. */
describe('confirmar una importación con un TAG que se canceló después de la vista previa', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  let casa: Fila;
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte']);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
    const [u] = (await db.query('SELECT c.nombre AS calle, u.edificio, u.interior FROM titulares t JOIN unidades u ON u.id = t.unidad_id JOIN calles c ON c.id = u.calle_id WHERE t.id = $1', [e.ids.titulares.ana])).rows;
    casa = [u.calle, u.edificio ?? '', u.interior, 'propietario'];
  });
  afterAll(async () => {
    await db.end();
    await e.cerrar();
  });
  beforeEach(() => db.query("UPDATE tags SET estado_admin = 'activo', motivo_estado = NULL, pagado_hasta = '2026-11-01', estatus_excel = NULL WHERE id = $1", [e.ids.tags['norte:10000003']]));

  const previa = async (pagado: string, estatus: string, historial: Fila[] = []) => {
    const libro = new ExcelJS.Workbook();
    const hoja = (nombre: string, filas: Fila[]) => {
      const ws = libro.addWorksheet(nombre);
      filas.forEach((f) => ws.addRow(f));
    };
    hoja('Titulares', [['clave_externa', 'tipo', 'nombre', 'celular', 'calle', 'edificio', 'interior', 'tenencia'], ['K-ANA', 'residente', 'Ana Prueba', '', ...casa]]);
    hoja('Tags', [['numero', 'titular', 'pagado_hasta', 'estatus'], ['10000003', 'K-ANA', pagado, estatus]]);
    if (historial.length > 0) hoja('Historial', [['tag', 'mes', 'meses_pagados'], ...historial]);
    const r = await e.api('admin.demo').enviarArchivo(`${V}/importaciones`, Buffer.from(await libro.xlsx.writeBuffer()), 'cancelado.xlsx');
    expect([r.status, r.body.codigo, r.body.errores]).toEqual([201, undefined, []]);
    return r.body as { id: string; conteos: Record<string, number> };
  };
  const confirmar = async (id: string) => {
    const r = await e.api('admin.demo').post(`${V}/importaciones/${id}/confirmar`);
    expect([r.status, r.body.codigo]).toEqual([200, undefined]);
    return r.body as { conteos: Record<string, number>; omitidos: { numero: string; motivo: string }[] };
  };
  const cancelar = async () => expect((await e.api('super.norte').post(`${V}/tags/${e.ids.tags['norte:10000003']}/estado`, { accion: 'cancelar', motivo: 'robado' })).status).toBeLessThan(300);
  const tag = async () => (await db.query("SELECT estado_admin AS estado, motivo_estado AS motivo, to_char(pagado_hasta, 'YYYY-MM') AS pagado FROM tags WHERE id = $1", [e.ids.tags['norte:10000003']])).rows[0];

  it('sigue cancelado, con su motivo y su pagado hasta, y la respuesta y la bitácora lo dicen', async () => {
    const p = await previa('2026-12', 'OK');
    expect(p.conteos.actualizadas).toBeGreaterThan(0);
    await cancelar();
    const r = await confirmar(p.id);
    expect(r.omitidos).toEqual(OMITIDO);
    expect([r.conteos.sinCambios, r.conteos.conservados]).toEqual([p.conteos.sinCambios + 1, 0]);
    expect(await tag()).toEqual({ estado: 'cancelado', motivo: 'robado', pagado: '2026-11' });
    const [b] = (await db.query("SELECT despues FROM bitacora WHERE entidad = 'importacion' AND entidad_id = $1 AND accion = 'confirmar'", [p.id])).rows;
    expect(b.despues.omitidos).toEqual(OMITIDO);
  });

  it('su historial de pagos sí se guarda: la asignación es la misma y esos pagos son suyos', async () => {
    const p = await previa('2026-12', 'OK', [['10000003', '2025-05', 1], ['10000003', '2025-06', 2]]);
    await cancelar();
    expect((await confirmar(p.id)).omitidos).toEqual(OMITIDO);
    expect(await tag()).toEqual({ estado: 'cancelado', motivo: 'robado', pagado: '2026-11' });
    const { rows } = await db.query("SELECT to_char(mes, 'YYYY-MM') AS mes, meses_pagados AS meses FROM historial_pagos_importado WHERE tag_id = $1 ORDER BY 1", [e.ids.tags['norte:10000003']]);
    expect(rows).toEqual([{ mes: '2025-05', meses: 1 }, { mes: '2025-06', meses: 2 }]);
    const [b] = (await db.query("SELECT despues FROM bitacora WHERE entidad = 'importacion' AND entidad_id = $1 AND accion = 'confirmar'", [p.id])).rows;
    expect(b.despues.historial).toMatchObject({ nuevas: 2, tagsSinAlta: 0 });
  });

  it('también sin estatus en el archivo, y cuando la vista previa no veía cambios', async () => {
    const sinEstatus = await previa('2026-12', '');
    await cancelar();
    expect((await confirmar(sinEstatus.id)).omitidos).toEqual(OMITIDO);
    expect((await tag()).estado).toBe('cancelado');
    await db.query("UPDATE tags SET estado_admin = 'activo', motivo_estado = NULL WHERE id = $1", [e.ids.tags['norte:10000003']]);
    const igual = await previa('2026-11', '');
    await cancelar();
    expect((await confirmar(igual.id)).omitidos).toEqual(OMITIDO);
    expect(await tag()).toEqual({ estado: 'cancelado', motivo: 'robado', pagado: '2026-11' });
  });

  it('si ya estaba cancelado en la vista previa, que lo avisa, vuelve a servir como siempre', async () => {
    await cancelar();
    const p = await previa('2026-12', 'OK');
    expect((await confirmar(p.id)).omitidos).toEqual([]);
    expect(await tag()).toEqual({ estado: 'activo', motivo: null, pagado: '2026-12' });
  });

  it('una vista previa de antes de este cambio no guardó el dato: ante la duda, no lo reactiva', async () => {
    await cancelar();
    const p = await previa('2026-12', 'OK');
    const { rowCount } = await db.query(
      `UPDATE importaciones SET resultado = jsonb_set(resultado, '{plan,tags}', (SELECT jsonb_agg(t - 'reactiva') FROM jsonb_array_elements(resultado #> '{plan,tags}') t)) WHERE id = $1`, [p.id]);
    expect(rowCount).toBe(1);
    expect((await confirmar(p.id)).omitidos).toEqual(OMITIDO);
    expect((await tag()).estado).toBe('cancelado');
  });

  it('si el archivo también lo cancela, no hay nada que omitir', async () => {
    const p = await previa('2026-12', 'CANCELAR');
    await cancelar();
    expect((await confirmar(p.id)).omitidos).toEqual([]);
    expect(await tag()).toEqual({ estado: 'cancelado', motivo: 'robado', pagado: '2026-12' });
  });
});
