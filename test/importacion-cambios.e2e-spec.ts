import { Logger } from '@nestjs/common';
import ExcelJS from 'exceljs';
import { Client } from 'pg';
import { escenarioHttp } from './arnes';

type Fila = (string | number)[];
const V = '/api/v1';
const COLUMNAS: Fila = ['clave_externa', 'tipo', 'nombre', 'celular', 'calle', 'edificio', 'interior', 'tenencia', 'razon_social'];

async function xlsx(hojas: Record<string, Fila[]>): Promise<Buffer> {
  const libro = new ExcelJS.Workbook();
  for (const [nombre, filas] of Object.entries(hojas)) {
    const ws = libro.addWorksheet(nombre);
    filas.forEach((f) => ws.addRow(f));
  }
  return Buffer.from(await libro.xlsx.writeBuffer());
}

/** Spec 046: la vista previa dice a qué personas que ya existen les cambiarían los datos. Solo avisa: la importación sigue igual. Datos ficticios. */
describe('importar avisa los cambios a personas que ya existen (spec 046)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  let casa: Fila;
  const logs: string[] = [];
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo']);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
    const [u] = (await db.query('SELECT c.nombre AS calle, u.edificio, u.interior FROM titulares t JOIN unidades u ON u.id = t.unidad_id JOIN calles c ON c.id = u.calle_id WHERE t.id = $1', [e.ids.titulares.ana])).rows;
    casa = [u.calle, u.edificio ?? '', u.interior, 'propietario'];
    for (const nivel of ['log', 'warn', 'error', 'debug'] as const) jest.spyOn(Logger.prototype, nivel).mockImplementation((...x: unknown[]) => void logs.push(x.map(String).join(' ')));
  });
  beforeEach(() => db.query("UPDATE titulares SET nombre = 'Ana Prueba', celular = '8710000091', razon_social = NULL, clave_externa = NULL WHERE id = $1", [e.ids.titulares.ana]));
  afterAll(async () => {
    jest.restoreAllMocks();
    await db.end();
    await e.cerrar();
  });

  const previa = async (titulares: Fila[], tags: Fila[] = []) => {
    const r = await e.api('admin.demo').enviarArchivo(`${V}/importaciones`, await xlsx({ Titulares: [COLUMNAS, ...titulares], Tags: [['numero', 'titular'], ...tags] }), 'personas.xlsx');
    expect([r.status, r.body.codigo]).toEqual([201, undefined]);
    return r.body;
  };
  const deNombre = (r: { advertencias: { columna: string; motivo: string }[] }) => r.advertencias.filter((a) => a.columna === 'nombre');
  const ana = async () => (await db.query('SELECT nombre, celular, razon_social, clave_externa FROM titulares WHERE id = $1', [e.ids.titulares.ana])).rows[0];

  it('una clave desconocida con el TAG de Ana: dice que Ana pasará a llamarse de otro modo, con sus datos de antes y después', async () => {
    const r = await previa([['X-9', 'residente', 'Importada Nueve', '8710000999', ...casa, 'Razón Nueve SA']], [['10000003', 'X-9']]);
    expect(r.errores).toEqual([]);
    expect(deNombre(r)).toEqual([{ hoja: 'Titulares', fila: 2, columna: 'nombre', motivo: 'El TAG 10000003 es de Ana Prueba. Al importar, esa persona pasará a llamarse Importada Nueve.' }]);
    expect(r.titularesQueCambian).toEqual({
      total: 1, otraPersona: 1,
      lista: [{
        titularId: e.ids.titulares.ana, fila: 2, reconocidoPor: 'tag', tag: '10000003', otraPersona: true, campos: ['nombre', 'celular', 'razonSocial', 'claveExterna'],
        antes: { nombre: 'Ana Prueba', celular: '8710000091', razonSocial: null, claveExterna: null }, despues: { nombre: 'Importada Nueve', celular: '8710000999', razonSocial: 'Razón Nueve SA', claveExterna: 'X-9' },
      }],
    });
    // Lo mismo al volver a abrirla, y la vista previa no cambió nada.
    expect((await e.api('admin.demo').get(`${V}/importaciones/${r.id}`)).body.titularesQueCambian).toEqual(r.titularesQueCambian);
    expect(await ana()).toEqual({ nombre: 'Ana Prueba', celular: '8710000091', razon_social: null, clave_externa: null });
    // Por ahora solo avisa: confirmar sigue haciendo exactamente lo que se anunció.
    expect((await e.api('admin.demo').post(`${V}/importaciones/${r.id}/confirmar`)).status).toBe(200);
    const { nombre, celular, razonSocial, claveExterna } = r.titularesQueCambian.lista[0].despues;
    expect(await ana()).toEqual({ nombre, celular, razon_social: razonSocial, clave_externa: claveExterna });
  });

  it('mayúsculas, acentos y espacios no son otra persona: sale el cambio, sin advertencia', async () => {
    for (const nombre of ['ANA PRUEBA', 'Ána  Prueba', ' ana prueba ']) {
      const r = await previa([['X-9', 'residente', nombre, '', ...casa, '']], [['10000003', 'X-9']]);
      expect([nombre, deNombre(r)]).toEqual([nombre, []]);
      expect(r.titularesQueCambian).toMatchObject({ total: 1, otraPersona: 0, lista: [{ reconocidoPor: 'tag', otraPersona: false }] });
    }
  });

  it('por su clave también se ve lo que cambia; lo vacío del archivo no borra, y quien queda igual o es nuevo no sale', async () => {
    await db.query("UPDATE titulares SET clave_externa = 'A-1', razon_social = 'Ana SA' WHERE id = $1", [e.ids.titulares.ana]);
    const igual = await previa([['A-1', 'residente', 'Ana Prueba', '', ...casa, ''], ['N-1', 'residente', 'Persona Nueva', '8710000777', ...casa, '']]);
    expect([igual.titularesQueCambian, igual.titularesNuevos]).toEqual([{ total: 0, otraPersona: 0, lista: [] }, 1]);
    const r = await previa([['A-1', 'residente', 'Ana Prueba Gómez', '', ...casa, '']]);
    expect(deNombre(r)).toEqual([]); // el archivo dice con su clave que es ella
    expect(r.titularesQueCambian).toEqual({
      total: 1, otraPersona: 0,
      lista: [{
        titularId: e.ids.titulares.ana, fila: 2, reconocidoPor: 'clave', tag: null, otraPersona: false, campos: ['nombre'],
        antes: { nombre: 'Ana Prueba', celular: '8710000091', razonSocial: 'Ana SA', claveExterna: 'A-1' }, despues: { nombre: 'Ana Prueba Gómez', celular: '8710000091', razonSocial: 'Ana SA', claveExterna: 'A-1' },
      }],
    });
  });

  it('el teléfono provisional nunca se muestra', async () => {
    await db.query("UPDATE titulares SET celular = '0000000000' WHERE id = $1", [e.ids.titulares.ana]);
    const r = await previa([['X-9', 'residente', 'Importada Nueve', '', ...casa, '']], [['10000003', 'X-9']]);
    expect(r.titularesQueCambian.lista[0]).toMatchObject({ antes: { celular: null }, despues: { celular: null }, campos: ['nombre', 'claveExterna'] });
    expect(JSON.stringify(r)).not.toContain('0000000000');
  });

  it('una fila con error no se importa: no sale como cambio', async () => {
    const r = await previa([['X-9', 'residente', 'Importada Nueve', '', 'Calle Que No Existe', '', '1', 'propietario', '']], [['10000003', 'X-9']]);
    expect([r.conteos.conError > 0, deNombre(r), r.titularesQueCambian.total]).toEqual([true, [], 0]);
  });

  it('ni el log ni la bitácora llevan nombres ni teléfonos', async () => {
    const bitacora = JSON.stringify((await db.query("SELECT * FROM bitacora WHERE entidad = 'importacion'")).rows);
    expect(bitacora).toContain('vista_previa');
    for (const x of ['Ana Prueba', 'Importada Nueve', '8710000091', '8710000999']) expect([x, logs.join('\n').includes(x), bitacora.includes(x)]).toEqual([x, false, false]);
  });
});
