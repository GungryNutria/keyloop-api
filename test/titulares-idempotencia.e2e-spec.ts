import { Client } from 'pg';
import type { QueryRunner } from 'typeorm';
import { TitularIdempotencia1797278900000 } from '../src/db/migraciones/1797278900000-titular-idempotencia';
import { escenarioHttp } from './arnes';

/**
 * Alta de titular idempotente (spec 038, fix 2; A1 a A5). `POST /titulares` con `Idempotency-Key` opcional (patrón de gastos): la misma llave
 * en la misma privada devuelve la ficha ya creada; sin cabecera, como siempre; más de 100 caracteres (o vacía), 400.
 */
const V = '/api/v1';

let serie = 0;
/** SCRUM-84: dentro de la privada un celular lo usa un solo titular activo. */
const cel = () => `87123${String(++serie).padStart(5, '0')}`;

describe('POST /titulares con Idempotency-Key (spec 038 A1 a A5)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte', 'caja.sur']);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
  });
  afterAll(async () => {
    await db.end();
    await e.cerrar();
  });

  const alta = (u: string, llave: string | null, cuerpo: object) => {
    const p = e.api(u).post(`${V}/titulares`);
    return (llave === null ? p : p.set('Idempotency-Key', llave)).send(cuerpo);
  };
  const proveedor = (nombre: string) => ({ tipo: 'proveedor', nombre, celular: cel(), razonSocial: `${nombre} SA` });
  const titulares = async (nombre: string) => (await db.query('SELECT id, privada_id, idempotency_key FROM titulares WHERE nombre = $1', [nombre])).rows;
  const bitacora = async (id: string) => Number((await db.query("SELECT count(*) AS n FROM bitacora WHERE entidad = 'titular' AND entidad_id = $1 AND accion = 'crear'", [id])).rows[0].n);

  it('A1: la misma llave en serie devuelve la misma ficha: un titular y una entrada de bitácora', async () => {
    const a = await alta('caja.norte', 'alta-a1', proveedor('Idem Uno'));
    const b = await alta('caja.norte', 'alta-a1', proveedor('Idem Uno'));
    expect([a.status, b.status]).toEqual([201, 201]);
    expect(b.body.id).toBe(a.body.id);
    const filas = await titulares('Idem Uno');
    expect(filas).toHaveLength(1);
    expect(filas[0].idempotency_key).toBe('alta-a1');
    expect(await bitacora(a.body.id)).toBe(1);
  });

  it('A2: dos altas simultáneas con la misma llave dejan una sola fila y nunca un 500 (la que pierde es 201 con la misma ficha o 409 SOLICITUD_EN_CURSO)', async () => {
    for (const ronda of [1, 2, 3, 4]) {
      const nombre = `Idem Carrera ${ronda}`;
      const rs = await Promise.all([alta('caja.norte', `alta-a2-${ronda}`, proveedor(nombre)), alta('caja.norte', `alta-a2-${ronda}`, proveedor(nombre))]);
      for (const r of rs) expect([201, 409]).toContain(r.status);
      expect(rs.some((r) => r.status === 201)).toBe(true);
      for (const r of rs.filter((x) => x.status === 409)) expect(r.body.codigo).toBe('SOLICITUD_EN_CURSO');
      expect(await titulares(nombre)).toHaveLength(1);
    }
  });

  it('A3: la llave se busca antes de validar: un alta con TAG repetida con la misma llave devuelve la ficha, no TAG_DUPLICADO', async () => {
    const cuerpo = { tipo: 'personal_especial', nombre: 'Idem Con TAG', celular: cel(), dependenciaMotivo: 'Vigilancia Demo', tags: [{ numero: '10000081' }] };
    const a = await alta('super.norte', 'alta-a3', cuerpo);
    expect([a.status, a.body.tags.map((t: { numero: string }) => t.numero)]).toEqual([201, ['10000081']]);
    const b = await alta('super.norte', 'alta-a3', cuerpo);
    expect([b.status, b.body.id, b.body.tags.map((t: { numero: string }) => t.numero)]).toEqual([201, a.body.id, ['10000081']]);
    // Con otra llave el mismo TAG sí es duplicado (la defensa de siempre sigue en pie).
    const c = await alta('super.norte', 'alta-a3-otra', cuerpo);
    expect([c.status, c.body.codigo]).toEqual([409, 'TAG_DUPLICADO']);
    expect(await titulares('Idem Con TAG')).toHaveLength(1);
  });

  it('A4: sin cabecera funciona como hoy (cada alta es otro titular, sin llave); más de 100 caracteres o vacía es 400 y no escribe', async () => {
    const a = await alta('caja.norte', null, proveedor('Idem Sin Llave'));
    const b = await alta('caja.norte', null, proveedor('Idem Sin Llave'));
    expect([a.status, b.status]).toEqual([201, 201]);
    expect(a.body.id).not.toBe(b.body.id);
    expect((await titulares('Idem Sin Llave')).map((f) => f.idempotency_key)).toEqual([null, null]);
    const justa = 'x'.repeat(100);
    expect((await alta('caja.norte', justa, proveedor('Idem Cien'))).status).toBe(201);
    for (const llave of ['x'.repeat(101), '   ']) {
      const r = await alta('caja.norte', llave, proveedor('Idem Larga'));
      expect([r.status, r.body.codigo, r.body.campos?.map((c: { campo: string }) => c.campo)]).toEqual([400, 'VALIDACION', ['Idempotency-Key']]);
    }
    expect(await titulares('Idem Larga')).toHaveLength(0);
  });

  it('A5: la misma llave en otra privada crea otro titular', async () => {
    const a = await alta('caja.norte', 'alta-a5', proveedor('Idem Privada'));
    const b = await alta('caja.sur', 'alta-a5', proveedor('Idem Privada'));
    expect([a.status, b.status]).toEqual([201, 201]);
    expect(b.body.id).not.toBe(a.body.id);
    const filas = await titulares('Idem Privada');
    expect(new Set(filas.map((f) => f.privada_id)).size).toBe(2);
  });

  it('una alta con cuerpo inválido y llave nueva sigue dando 400 y no guarda la llave', async () => {
    const r = await alta('caja.norte', 'alta-invalida', { tipo: 'proveedor', nombre: ' ', celular: cel() });
    expect([r.status, r.body.codigo]).toEqual([400, 'VALIDACION']);
    expect((await db.query("SELECT 1 FROM titulares WHERE idempotency_key = 'alta-invalida'")).rowCount).toBe(0);
  });
});

describe('migración titular idempotencia (spec 038)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  const qr = () => ({ query: (sql: string, params?: unknown[]) => db.query(sql, params) }) as unknown as QueryRunner;
  const migracion = new TitularIdempotencia1797278900000();
  const existe = async () => ({
    columna: (await db.query("SELECT 1 FROM information_schema.columns WHERE table_name = 'titulares' AND column_name = 'idempotency_key'")).rowCount === 1,
    indice: (await db.query("SELECT 1 FROM pg_indexes WHERE indexname = 'titulares_idempotencia_uq'")).rowCount === 1,
  });
  beforeAll(async () => {
    e = await escenarioHttp(['caja.norte']);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
  });
  afterAll(async () => {
    await db.end();
    await e.cerrar();
  });

  it('up es idempotente, el índice no estorba a los nulos y down la revierte sin perder titulares', async () => {
    expect(await existe()).toEqual({ columna: true, indice: true });
    await migracion.up(qr());
    expect(await existe()).toEqual({ columna: true, indice: true });
    const antes = Number((await db.query('SELECT count(*) AS n FROM titulares')).rows[0].n);
    // Los de antes (y los del ticket) tienen la llave nula: muchos nulos en la misma privada no chocan.
    expect(Number((await db.query('SELECT count(*) AS n FROM titulares WHERE idempotency_key IS NULL')).rows[0].n)).toBe(antes);
    await migracion.down(qr());
    expect(await existe()).toEqual({ columna: false, indice: false });
    expect(Number((await db.query('SELECT count(*) AS n FROM titulares')).rows[0].n)).toBe(antes);
    await migracion.down(qr());
    await migracion.up(qr());
    expect(await existe()).toEqual({ columna: true, indice: true });
  });
});
