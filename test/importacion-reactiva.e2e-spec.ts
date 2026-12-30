import ExcelJS from 'exceljs';
import { Client } from 'pg';
import { conDesde, escenarioHttp } from './arnes';

type Fila = (string | number)[];
const V = '/api/v1';

/** Un TAG cancelado puede estar perdido o ser robado: si el archivo lo trae como vigente, la vista previa dice que volverá a servir. Solo avisa. Datos ficticios. */
describe('importar avisa si un TAG cancelado vuelve a servir (spec 046)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  let casas: Record<string, Fila>;
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte']);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
    casas = {};
    for (const t of ['ana', 'jose', 'maria']) {
      const [u] = (await db.query('SELECT c.nombre AS calle, u.edificio, u.interior FROM titulares t JOIN unidades u ON u.id = t.unidad_id JOIN calles c ON c.id = u.calle_id WHERE t.id = $1', [e.ids.titulares[t]])).rows;
      casas[t] = [u.calle, u.edificio ?? '', u.interior, 'propietario'];
    }
  });
  afterAll(async () => {
    await db.end();
    await e.cerrar();
  });

  const NOMBRE: Record<string, string> = { ana: 'Ana Prueba', jose: 'José Muestra', maria: 'María Ejemplo' };
  const previa = async (t: string, tags: Fila[]) => {
    const libro = new ExcelJS.Workbook();
    const hoja = (nombre: string, filas: Fila[]) => {
      const ws = libro.addWorksheet(nombre);
      filas.forEach((f) => ws.addRow(f));
    };
    hoja('Titulares', [['clave_externa', 'tipo', 'nombre', 'celular', 'calle', 'edificio', 'interior', 'tenencia'], [`K-${t}`, 'residente', NOMBRE[t], '', ...casas[t]]]);
    hoja('Tags', [['numero', 'titular', 'pagado_hasta', 'estatus'], ...tags]);
    const r = await e.api('admin.demo').enviarArchivo(`${V}/importaciones`, Buffer.from(await libro.xlsx.writeBuffer()), 'tags.xlsx');
    expect([r.status, r.body.codigo, r.body.errores]).toEqual([201, undefined, []]);
    return r.body as { id: string; advertencias: { hoja: string; fila: number; columna: string; motivo: string }[]; tags: { accion: string }[]; tagsQueNoSeMueven: { lista: object[] } };
  };
  const avisos = (r: Awaited<ReturnType<typeof previa>>) => r.advertencias.filter((a) => a.columna === 'estatus');
  const confirmar = async (id: string) => expect((await e.api('admin.demo').post(`${V}/importaciones/${id}/confirmar`)).status).toBe(200);
  const tag = async (numero: string) => (await db.query('SELECT estado_admin AS estado, motivo_estado AS motivo, suspendido_desde::text AS suspendido FROM tags WHERE numero = $1 AND privada_id = $2 AND asignacion_actual', [numero, e.ids.privadas.norte])).rows[0];
  const cancelar = (numero: string, motivo: string | null) => db.query("UPDATE tags SET estado_admin = 'cancelado', motivo_estado = $2, suspendido_desde = NULL WHERE id = $1", [e.ids.tags[`norte:${numero}`], motivo]);

  it('cancelado por robo y el archivo dice OK: avisa con su motivo, aunque sea de la misma persona, y al confirmar vuelve a servir', async () => {
    await cancelar('10000003', 'robado');
    const r = await previa('ana', [['10000003', 'K-ana', '2026-12', 'OK']]);
    expect(avisos(r)).toEqual([{ hoja: 'Tags', fila: 2, columna: 'estatus', motivo: 'El TAG 10000003 de Ana Prueba está cancelado (robado). Al importar, vuelve a servir.' }]);
    expect((await tag('10000003')).estado).toBe('cancelado'); // la vista previa no cambia nada
    await confirmar(r.id);
    expect(await tag('10000003')).toMatchObject({ estado: 'activo', motivo: null });
    // Ya activo no hay de qué avisar.
    expect(avisos(await previa('ana', [['10000003', 'K-ana', '2026-12', 'OK']]))).toEqual([]);
  });

  it('avisa con cualquier estatus que lo da por vigente, y sin motivo si no lo tiene; vacío, SACAR y CANCELAR lo dejan cancelado y no avisan', async () => {
    await cancelar('10000003', null);
    for (const estatus of ['OK', 'AVISAR', 'MOROSO', 'SUSPENDER']) expect([estatus, avisos(await previa('ana', [['10000003', 'K-ana', '2026-12', estatus]])).map((a) => a.motivo)]).toEqual([estatus, ['El TAG 10000003 de Ana Prueba está cancelado. Al importar, vuelve a servir.']]);
    for (const estatus of ['', 'SACAR', 'CANCELAR']) {
      const r = await previa('ana', [['10000003', 'K-ana', '2026-12', estatus]]);
      expect([estatus, avisos(r)]).toEqual([estatus, []]);
      await confirmar(r.id);
      expect([estatus, (await tag('10000003')).estado]).toEqual([estatus, 'cancelado']);
    }
  });

  it('uno que ya se repuso no vuelve a servir: la fila se rechaza con el motivo (decisión del Chief, spec 047)', async () => {
    await cancelar('10000004', 'reposición');
    await db.query("INSERT INTO tags (empresa_id, privada_id, numero, titular_id, unidad_id, pagado_hasta, repone_a_tag_id) SELECT empresa_id, privada_id, '10000905', titular_id, unidad_id, pagado_hasta, id FROM tags WHERE id = $1", [e.ids.tags['norte:10000004']]);
    const r = await previa('jose', [['10000004', 'K-jose', '2026-12', 'OK']]);
    expect(r.tagsQueNoSeMueven.lista).toEqual([{ fila: 2, numero: '10000004', loTiene: 'José Muestra', loTuvo: null, enElArchivo: 'José Muestra', motivo: 'REPUESTO', bloqueo: null, repuestoPor: '10000905' }]);
    expect([avisos(r), r.tags]).toEqual([[], []]);
    await confirmar(r.id);
    expect([(await tag('10000004')).estado, (await tag('10000905')).estado]).toEqual(['cancelado', 'activo']);
  });

  it('uno suspendido sigue suspendido: importar no lo reanuda, así que no avisa', async () => {
    await db.query("UPDATE tags SET estado_admin = 'activo', motivo_estado = NULL, pagado_hasta = '2026-11-01', suspendido_desde = '2026-12-01' WHERE id = $1", [e.ids.tags['norte:10000003']]);
    const r = await previa('ana', [['10000003', 'K-ana', '2026-11', 'OK']]);
    expect(avisos(r)).toEqual([]);
    await confirmar(r.id);
    expect(await tag('10000003')).toMatchObject({ estado: 'activo', suspendido: '2026-12-01' });
  });

  it('con un cobro vigente en el sistema se conserva cancelado: no avisa', async () => {
    const api = e.api('caja.norte');
    const cobro = await conDesde(api, { titularId: e.ids.titulares.maria, metodo: 'efectivo', renglones: [{ tagId: e.ids.tags['norte:10000001'], esquema: 'mensual', meses: 1 }], totalEsperadoCentavos: 9_000 });
    expect((await api.post(`${V}/tickets`, cobro).set('Idempotency-Key', 'reactiva-1')).status).toBe(201);
    await cancelar('10000001', 'perdido');
    const r = await previa('maria', [['10000001', 'K-maria', '2026-12', 'OK']]);
    expect([avisos(r), r.tags[0].accion]).toEqual([[], 'conservado']);
    await confirmar(r.id);
    expect(await tag('10000001')).toMatchObject({ estado: 'cancelado', motivo: 'perdido' });
  });
});
