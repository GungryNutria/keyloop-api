import ExcelJS from 'exceljs';
import { TELEFONO_PROVISIONAL } from '../src/core/contacto';
import { textoPdf } from './arnes';
import { prepararDevoluciones } from './escenarios/devoluciones';
import { openpayFalso } from './openpay-falso';
import { piezas, R } from './pagos-piezas';

/** SCRUM-85, etapa 5: el ticket se reimprime con los datos que la persona tenía al cobrar. Datos ficticios. */
const V = '/api/v1';
const FORMATOS = ['80mm', 'carta'];
type Peticion = ReturnType<ReturnType<Awaited<ReturnType<typeof prepararDevoluciones>>['e']['api']>['get']>;
const texto = async (r: Peticion) => textoPdf((await r.buffer(true).parse((res, cb) => {
  const trozos: Buffer[] = [];
  res.on('data', (c: Buffer) => trozos.push(c));
  res.on('end', () => cb(null, Buffer.concat(trozos)));
})).body as Buffer);

describe('versiones del titular (SCRUM-85, etapa 5)', () => {
  let x: Awaited<ReturnType<typeof prepararDevoluciones>>;
  let e: Awaited<ReturnType<typeof prepararDevoluciones>>['e'];
  let ana = '';
  let llave = 0;
  beforeAll(async () => {
    x = await prepararDevoluciones();
    e = x.e;
    ana = e.ids.titulares.ana;
    await x.db.query("UPDATE titulares SET celular = '8710000003' WHERE id = $1", [ana]); // con el provisional no se deja editar: es su versión 2
  });
  afterAll(() => x.cerrar());

  const pdf = async (id: string) => (await Promise.all(FORMATOS.map((f) => texto(e.api('admin.demo').get(`${V}/tickets/${id}/pdf?formato=${f}`))))).join('\n');
  const editar = async (id: string, d: object) => {
    const r = await e.api('super.norte').patch(`${V}/titulares/${id}`, d);
    expect([r.status, r.body.codigo]).toEqual([200, undefined]);
  };
  const versiones = async (id: string) => (await x.db.query('SELECT numero, tipo, nombre, celular, razon_social, unidad_id, creado_por FROM titulares_versiones WHERE titular_id = $1 ORDER BY numero', [id])).rows;
  const cobrar = (titularId = ana) => x.cobrar(30, 'efectivo', { titularId });

  it('AC-5.1: tras cambiar nombre y casa, el ticket viejo sale como ese día y uno nuevo con lo actual; el nombre corregido de la calle sí sale', async () => {
    const viejo = await cobrar();
    const antes = await pdf(viejo.id);
    expect(antes).toMatch(/Ana Prueba.*Calle Uno/s);
    const [{ unidad_id: casa }] = await versiones(ana);
    const otra = (await x.db.query('SELECT unidad_id FROM titulares WHERE id = $1', [e.ids.titulares.maria])).rows[0].unidad_id;
    expect(otra).not.toBe(casa);
    await editar(ana, { nombre: 'Ana Cambiada', unidadId: otra });
    expect(await pdf(viejo.id)).toBe(antes);
    expect((await versiones(ana)).map((v) => [v.numero, v.nombre, v.unidad_id, v.creado_por])).toEqual([[1, 'Ana Prueba', casa, null], [2, 'Ana Prueba', casa, null], [3, 'Ana Cambiada', otra, e.ids.usuarios['super.norte']]]);
    const nuevo = await pdf((await cobrar()).id);
    expect([nuevo.includes('Ana Cambiada'), nuevo.includes('Ana Prueba'), nuevo.includes('Int.101'), antes.includes('Int.204')]).toEqual([true, false, true, true]);
    await x.db.query("UPDATE calles SET nombre = 'Calle Corregida' WHERE nombre = 'Calle Uno'");
    expect(await pdf(viejo.id)).toContain('Calle Corregida');
    await x.db.query("UPDATE calles SET nombre = 'Calle Uno' WHERE nombre = 'Calle Corregida'");
    // De regreso a los datos de antes: el nuevo sigue con los suyos y el siguiente dice lo mismo que el viejo.
    await editar(ana, { nombre: 'Ana Prueba', unidadId: casa });
    expect(await pdf((await cobrar()).id)).toMatch(/Ana Prueba.*Int\.204/s);
  });

  it('AC-5.3: la nota, el correo y los comentarios no crean versión; guardar lo mismo tampoco', async () => {
    const antes = await versiones(ana);
    await editar(ana, { correo: 'ana@ejemplo.test', comentarios: 'prueba', nombre: antes[antes.length - 1].nombre });
    expect((await e.api('caja.norte').put(`${V}/titulares/${ana}/nota`, { nota: 'prueba' })).status).toBe(200);
    expect(await versiones(ana)).toEqual(antes);
  });

  it('AC-5.5: el teléfono provisional queda en la versión y nunca se imprime', async () => {
    const jose = e.ids.titulares.jose;
    const t = await cobrar(jose);
    expect((await versiones(jose))[0].celular).toBe(TELEFONO_PROVISIONAL);
    const sin = await pdf(t.id);
    expect(sin).not.toContain(TELEFONO_PROVISIONAL);
    await editar(jose, { celular: '8710000777', nombre: 'José Cambiado' });
    expect(await pdf(t.id)).toBe(sin);
    expect((await versiones(jose)).map((v) => v.celular)).toEqual([TELEFONO_PROVISIONAL, '8710000777']);
  });

  it('la conversión de tipo no cambia el ticket viejo, y un alta dentro del ticket liga su primera versión', async () => {
    const jardines = e.ids.titulares.jardines;
    const t = await cobrar(jardines);
    const antes = await pdf(t.id);
    const unidadId = (await versiones(e.ids.titulares.maria))[0].unidad_id;
    const c = await e.api('admin.demo').post(`${V}/titulares/${jardines}/tipo`, { tipo: 'residente', unidadId, tenencia: 'propietario', motivo: 'prueba' });
    expect([c.status, c.body.codigo]).toEqual([200, undefined]);
    expect((await versiones(jardines)).map((v) => v.tipo)).toEqual(['proveedor', 'residente']);
    expect(await pdf(t.id)).toBe(antes);

    const alta = await e.api('caja.norte').post(`${V}/tickets`, {
      renglones: [{ tagIndiceAlta: 0, esquema: 'mensual', meses: 1 }], extras: { nuevoTag: 1 }, metodo: 'efectivo', totalEsperadoCentavos: 31_500,
      alta: { titular: { tipo: 'proveedor', nombre: 'Proveedor Nuevo', celular: '8710000601', razonSocial: 'Demo Servicios' }, tags: [{ numero: '10000401' }] },
    }).set('Idempotency-Key', `tv-${++llave}`);
    expect([alta.status, alta.body.codigo]).toEqual([201, undefined]);
    const liga = (await x.db.query('SELECT v.numero, v.nombre, v.creado_por FROM tickets t JOIN titulares_versiones v ON v.id = t.titular_version_id WHERE t.id = $1', [alta.body.id])).rows;
    expect(liga).toEqual([{ numero: 1, nombre: 'Proveedor Nuevo', creado_por: e.ids.usuarios['caja.norte'] }]);
  });

  it('tres ediciones y tres cobros a la vez: versiones seguidas, sin repetir número, y todos los tickets ligados', async () => {
    const n = (await versiones(ana)).length;
    const rs = await Promise.all([...['Ana Uno', 'Ana Dos', 'Ana Tres'].map((nombre) => e.api('super.norte').patch(`${V}/titulares/${ana}`, { nombre })), ...[1, 2, 3].map(() => x.enviar(30, 'efectivo', {}, `tv-c${++llave}`))]);
    expect(rs.map((r) => r.status)).toEqual([200, 200, 200, 201, 201, 201]);
    const v = await versiones(ana);
    expect(v.map((y) => y.numero)).toEqual(Array.from({ length: n + 3 }, (_, i) => i + 1));
    expect(v[v.length - 1].nombre).toBe((await x.db.query('SELECT nombre FROM titulares WHERE id = $1', [ana])).rows[0].nombre);
    expect((await x.db.query('SELECT count(*)::int AS n FROM tickets WHERE titular_version_id IS NULL')).rows).toEqual([{ n: 0 }]);
  });

  it('sin versión se cobra igual y el PDF usa los datos de hoy; un duplicado de otra tabla no dice «ya se está registrando»', async () => {
    const maria = e.ids.titulares.maria;
    await x.db.query('UPDATE tickets SET titular_version_id = NULL WHERE titular_id = $1', [maria]);
    await x.db.query('DELETE FROM titulares_versiones WHERE titular_id = $1', [maria]);
    const t = await cobrar(maria);
    expect((await x.db.query('SELECT titular_version_id AS v FROM tickets WHERE id = $1', [t.id])).rows).toEqual([{ v: null }]);
    expect(await pdf(t.id)).toContain('María Ejemplo');
    await editar(maria, { nombre: 'María Editada' });
    expect([(await versiones(maria)).map((v) => v.numero), (await pdf(t.id)).includes('María Editada')]).toEqual([[1], true]);

    // Un trigger de `tickets` que choca en otra tabla: error interno, no una invitación a reintentar.
    await x.db.query(`CREATE FUNCTION choca() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      INSERT INTO titulares_versiones (empresa_id, privada_id, titular_id, numero, tipo, nombre) SELECT empresa_id, privada_id, titular_id, numero, tipo, nombre FROM titulares_versiones WHERE id = NEW.titular_version_id; RETURN NULL; END $$`);
    await x.db.query('CREATE TRIGGER choca AFTER INSERT ON tickets FOR EACH ROW EXECUTE FUNCTION choca()');
    try {
      const r = await x.enviar(30, 'efectivo', { titularId: maria }, `tv-${++llave}`);
      expect([r.status, r.body.codigo === 'SOLICITUD_EN_CURSO']).toEqual([500, false]);
    } finally {
      await x.db.query('DROP TRIGGER choca ON tickets');
      await x.db.query('DROP FUNCTION choca()');
    }
  });

  it('AC-5.4: importar el mismo Excel crea 0 versiones; con un nombre cambiado, 1', async () => {
    const importar = async (nombre: string, comentario = '') => {
      const libro = new ExcelJS.Workbook();
      const t = libro.addWorksheet('Titulares');
      t.addRow(['clave_externa', 'tipo', 'nombre', 'celular', 'calle', 'edificio', 'interior', 'tenencia', 'comentarios']);
      t.addRow(['V-1', 'residente', nombre, '8710000881', 'Calle Uno', 'A', '101', 'propietario', comentario]);
      t.addRow(['V-2', 'residente', 'Importado Dos', '8710000882', 'Calle Uno', 'A', '101', 'propietario', '']);
      const g = libro.addWorksheet('Tags');
      g.addRow(['numero', 'titular']);
      g.addRow(['10000881', 'V-1']);
      const r = await e.api('admin.demo').enviarArchivo(`${V}/importaciones`, Buffer.from(await libro.xlsx.writeBuffer()), 'versiones.xlsx');
      expect([r.status, r.body.errores]).toEqual([201, []]);
      expect((await e.api('admin.demo').post(`${V}/importaciones/${r.body.id}/confirmar`)).status).toBe(200);
      return (await x.db.query('SELECT count(*)::int AS n FROM titulares_versiones')).rows[0].n as number;
    };
    const n = await importar('Importado Uno');
    expect(await importar('Importado Uno')).toBe(n);
    // La fila se actualiza por el `ON CONFLICT`, pero nada de lo que se imprime cambió.
    expect(await importar('Importado Uno', 'otro comentario')).toBe(n);
    expect(await importar('Importado Cambiado', 'otro comentario')).toBe(n + 1);
    const id = (await x.db.query("SELECT id FROM titulares WHERE clave_externa = 'V-1'")).rows[0].id;
    expect((await versiones(id)).map((v) => [v.nombre, v.creado_por])).toEqual([['Importado Uno', e.ids.usuarios['admin.demo']], ['Importado Cambiado', e.ids.usuarios['admin.demo']]]);
  });

  it('una versión no se cambia, y un ticket no puede ligar la de otra persona', async () => {
    const falla = (sql: string, p: unknown[] = []) => x.db.query(sql, p).then(() => null, (y: { code: string; constraint?: string }) => [y.code, y.constraint]);
    expect(await falla("UPDATE titulares_versiones SET nombre = 'X' WHERE titular_id = $1", [ana])).toEqual(['42501', undefined]);
    expect(await falla('UPDATE tickets SET titular_version_id = (SELECT id FROM titulares_versiones WHERE titular_id = $2 LIMIT 1) WHERE titular_id = $1', [ana, e.ids.titulares.jose])).toEqual(['23503', 'tickets_titular_version_fk']);
  });
});

describe('versiones del titular: pago en línea y portal (AC-5.6)', () => {
  const f = openpayFalso();
  const p = piezas(f);
  beforeAll(() => p.iniciar());
  afterAll(() => p.e?.cerrar());

  it('el ticket del pago en línea liga su versión, y el residente lo lee con ella aunque la persona cambie', async () => {
    const id = await p.pagar('tv-1');
    await p.soltarFreno(id);
    f.cobrar(id);
    expect((await p.webhook(p.evento(f.cargoDe(id).id, id))).status).toBe(200);
    const [ticket] = await p.ticketsDe(id);
    const leer = async () => (await Promise.all(FORMATOS.map((y) => texto(p.web().get(`${R}/tickets/${ticket.id}/pdf?formato=${y}`) as unknown as Peticion)))).join('\n');
    const antes = await leer();
    expect(antes).toContain('María Ejemplo');
    await p.e.admin.query("UPDATE titulares SET nombre = 'María Cambiada' WHERE id = $1", [p.e.ids.titulares.maria]);
    expect(await leer()).toBe(antes);
    expect((await p.e.admin.query('SELECT v.numero, v.nombre FROM tickets t JOIN titulares_versiones v ON v.id = t.titular_version_id WHERE t.id = $1', [ticket.id])).rows).toEqual([{ numero: 1, nombre: 'María Ejemplo' }]);
  });
});
