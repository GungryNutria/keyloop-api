import ExcelJS from 'exceljs';
import { Client } from 'pg';
import { escenarioHttp } from './arnes';

type Fila = (string | number)[];
const V = '/api/v1';

/**
 * Specs 041 y 046 juntas: un archivo con un TAG que es de otra persona, uno bloqueado y dos devueltos. Cada regla sigue valiendo y ninguna tapa el aviso
 * de a quién le cambiarán los datos. Datos ficticios.
 */
describe('importar con TAGs ajenos, bloqueados y devueltos (specs 041 y 046)', () => {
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

  const previa = async (titulares: Fila[], tags: Fila[]) => {
    const libro = new ExcelJS.Workbook();
    const hoja = (nombre: string, filas: Fila[]) => {
      const ws = libro.addWorksheet(nombre);
      filas.forEach((f) => ws.addRow(f));
    };
    hoja('Titulares', [['clave_externa', 'tipo', 'nombre', 'celular', 'calle', 'edificio', 'interior', 'tenencia'], ...titulares]);
    hoja('Tags', [['numero', 'titular', 'estatus'], ...tags]);
    const r = await e.api('admin.demo').enviarArchivo(`${V}/importaciones`, Buffer.from(await libro.xlsx.writeBuffer()), 'mezcla.xlsx');
    expect([r.status, r.body.codigo]).toEqual([201, undefined]);
    return r.body as { id: string; conteos: Conteos; errores: Aviso[]; advertencias: Aviso[]; tagsQueCambianDePersona: { lista: { numero: string; loTiene: string; pasaA: string }[] }; tagsQueNoSeMueven: object; titularesQueCambian: { total: number; otraPersona: number; lista: { titularId: string }[] } };
  };
  type Conteos = { nuevas: number; conservados: number };
  type Aviso = { hoja: string; fila: number; columna: string; motivo: string };
  const confirmar = async (id: string) => {
    const r = await e.api('admin.demo').post(`${V}/importaciones/${id}/confirmar`);
    expect([r.status, r.body.codigo]).toEqual([200, undefined]);
    return r.body as { conteos: Conteos; omitidos: { numero: string; motivo: string }[] };
  };
  const estado = async (numero: string, cuerpo: object) => expect((await e.api('super.norte').post(`${V}/inventario/tags/${numero}/estado`, cuerpo)).status).toBe(200);
  const quienTiene = async (numero: string) => (await db.query('SELECT t.nombre FROM tags g JOIN titulares t ON t.id = g.titular_id WHERE g.numero = $1 AND g.privada_id = $2 AND g.asignacion_actual', [numero, e.ids.privadas.norte])).rows.map((f) => f.nombre as string);

  it('cada TAG con su regla, y los avisos de otra persona; al confirmar, lo bloqueado después de la vista previa no se escribe', async () => {
    // Ana y Persona Uno devolvieron un TAG cada una; otro está bloqueado.
    await confirmar((await previa([['A-1', 'residente', 'Ana Prueba', '', ...casa], ['P-1', 'visita_programada', 'Persona Uno', '']], [['10000003', 'A-1', ''], ['82000001', 'A-1', 'CANCELAR'], ['82000003', 'A-1', 'CANCELAR'], ['82000002', 'P-1', 'CANCELAR']])).id);
    for (const n of ['82000001', '82000002']) await estado(n, { accion: 'devolver' });
    await estado('10000420', { accion: 'bloquear', motivo: 'danado' });

    const r = await previa(
      [['X-9', 'residente', 'Importada Nueve', '', ...casa], ['P-1', 'visita_programada', 'Persona Distinta', '']],
      [['10000003', 'X-9', ''], ['10000420', 'X-9', ''], ['82000001', 'X-9', ''], ['82000002', 'X-9', ''], ['10000001', 'P-1', ''], ['82000003', 'X-9', 'CANCELAR']],
    );
    expect([r.errores, r.tagsQueNoSeMueven]).toEqual([[], { total: 1, lista: [expect.objectContaining({ fila: 3, motivo: 'BLOQUEADO', bloqueo: 'danado', enElArchivo: 'Importada Nueve' })] }]);
    expect(r.advertencias.filter((a) => a.columna === 'nombre').map((a) => a.motivo)).toEqual([
      'La clave P-1 es de Persona Uno y el TAG 10000001 es de María Ejemplo. Al importar, Persona Uno pasará a llamarse Persona Distinta.',
    ]);
    expect(r.advertencias.filter((a) => a.columna === 'numero').map((a) => a.motivo)).toEqual([
      'El TAG 82000001 lo tuvo Ana Prueba y se devolvió: al importarlo queda asignado a esta persona.', 'El TAG 82000002 lo tuvo Persona Uno y se devolvió: al importarlo queda asignado a esta persona.',
    ]);
    expect(r.tagsQueCambianDePersona.lista.map((t) => [t.numero, t.loTiene, t.pasaA])).toEqual([['10000003', 'Ana Prueba', 'Importada Nueve'], ['82000003', 'Ana Prueba', 'Importada Nueve'], ['10000001', 'María Ejemplo', 'Persona Distinta']]);
    // Spec 047: a Ana no le cambia nada; solo a quien su clave conocida le trae otro nombre.
    expect(r.titularesQueCambian).toMatchObject({ total: 1, otraPersona: 1 });

    // Entre la vista previa y confirmar, uno se bloquea y otro se devuelve: no se escriben y se dice por qué. El 82000001 ya estaba devuelto
    // antes y era de Ana, así que entra con quien dice el archivo.
    await estado('82000002', { accion: 'bloquear', motivo: 'perdido' });
    await estado('82000003', { accion: 'devolver' });
    const hecha = await confirmar(r.id);
    expect(hecha.omitidos).toEqual([{ numero: '82000002', motivo: 'Está bloqueado (perdido). Quita el bloqueo en Inventario.' }, { numero: '82000003', motivo: 'Cambió después de la vista previa: vuelve a subir el archivo.' }]);
    const [{ despues }] = (await db.query("SELECT despues FROM bitacora WHERE entidad = 'importacion' AND entidad_id = $1 AND accion = 'confirmar'", [r.id])).rows;
    expect(despues.omitidos).toEqual(hecha.omitidos);
    // El bloqueado, que era nuevo, y el que iba a cambiar de persona cuentan como conservados.
    expect([hecha.conteos.nuevas, hecha.conteos.conservados]).toEqual([r.conteos.nuevas - 1, r.conteos.conservados + 2]);
    expect((await db.query("SELECT numero, estado FROM inventario_tags WHERE numero IN ('82000001', '82000003') AND privada_id = $1 ORDER BY numero", [e.ids.privadas.norte])).rows.map((x) => x.estado)).toEqual(['entregado', 'libre']);
    expect(await Promise.all(['10000003', '10000001', '10000420', '82000001', '82000002', '82000003'].map(quienTiene))).toEqual([['Importada Nueve'], ['Persona Distinta'], [], ['Importada Nueve'], [], []]);
    expect((await db.query("SELECT nombre FROM titulares WHERE clave_externa IN ('X-9', 'P-1') ORDER BY nombre")).rows).toEqual([{ nombre: 'Importada Nueve' }, { nombre: 'Persona Distinta' }]);
  });

  it('un TAG devuelto ya no identifica a quien lo tuvo: con una clave nueva entra otra persona y nadie cambia de nombre', async () => {
    const r = await previa([['N-1', 'visita_programada', 'Persona Nueva', '']], [['82000003', 'N-1', '']]);
    expect([r.errores, r.titularesQueCambian.total]).toEqual([[], 0]);
    expect(r.advertencias.map((a) => a.motivo)).toEqual(['El TAG 82000003 lo tuvo Ana Prueba y se devolvió: al importarlo queda asignado a esta persona.']);
    await confirmar(r.id);
    expect(await quienTiene('82000003')).toEqual(['Persona Nueva']);
  });
});
