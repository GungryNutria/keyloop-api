import { hash } from '@node-rs/argon2';
import { randomBytes } from 'node:crypto';
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import { appHttp, crearDs, entrar, PASSWORD } from './arnes';
import { Acceso1795716600000 } from '../src/db/migraciones/1795716600000-acceso';
import { Anualidad1795733300000 } from '../src/db/migraciones/1795733300000-anualidad';
import { CamposOpcionales1795733600000 } from '../src/db/migraciones/1795733600000-campos-opcionales';
import { Contrasena1795733500000 } from '../src/db/migraciones/1795733500000-contrasena';
import { EmpresaUnica1795734000000 } from '../src/db/migraciones/1795734000000-empresa-unica';
import { Operador1795733400000 } from '../src/db/migraciones/1795733400000-operador';
import { Residentes1795733700000 } from '../src/db/migraciones/1795733700000-residentes';
import { ResidentesEndurecer1795733800000 } from '../src/db/migraciones/1795733800000-residentes-endurecer';
import { Restricciones1795716400000 } from '../src/db/migraciones/1795716400000-restricciones';
import { Seguridad1795716500000 } from '../src/db/migraciones/1795716500000-seguridad';
import { Tablas1795716301415 } from '../src/db/migraciones/1795716301415-tablas';
import { Vigencia1795733061174 } from '../src/db/migraciones/1795733061174-vigencia';

/** Las migraciones hasta `1795733800000` (la última antes de la empresa única). */
const ANTES = [
  Tablas1795716301415, Restricciones1795716400000, Seguridad1795716500000, Acceso1795716600000, Vigencia1795733061174, Anualidad1795733300000,
  Operador1795733400000, Contrasena1795733500000, CamposOpcionales1795733600000, Residentes1795733700000, ResidentesEndurecer1795733800000,
];

const T = {
  empresa: '00000000-0000-4000-8000-0000000a0001', otraEmpresa: '00000000-0000-4000-8000-0000000a0002',
  norte: '00000000-0000-4000-8000-0000000b0001', sur: '00000000-0000-4000-8000-0000000b0002', otraPrivada: '00000000-0000-4000-8000-0000000b0003',
  operador: '00000000-0000-4000-8000-0000000c0001', admin: '00000000-0000-4000-8000-0000000c0002', cajaNorte: '00000000-0000-4000-8000-0000000c0003', cajaSur: '00000000-0000-4000-8000-0000000c0004',
  unidad: '00000000-0000-4000-8000-0000000d0001', calle: '00000000-0000-4000-8000-0000000d0002', maria: '00000000-0000-4000-8000-0000000e0001', jardines: '00000000-0000-4000-8000-0000000e0002',
  vehiculo: '00000000-0000-4000-8000-0000000f0001',
};

/** Tablas cuyos conteos no deben cambiar con la migración (AC-4). */
const CONTEOS = ['privadas', 'usuarios', 'usuario_privadas', 'titulares', 'unidades', 'vehiculos', 'tags', 'tickets', 'series_folio', 'tarifas', 'ciclos_escolares', 'descuentos'];

describe('migración empresa-unica (T-11, AC-4 y AC-5)', () => {
  const bases: string[] = [];
  const clientes: Client[] = [];
  let admin: Client; // superusuario del clúster de pruebas: ve y escribe todo (RLS no le aplica)

  beforeAll(async () => {
    admin = new Client({ connectionString: process.env.TEST_PG_ADMIN_URL_USADA });
    await admin.connect();
  });
  afterAll(async () => {
    for (const c of clientes) await c.end().catch(() => undefined);
    for (const b of bases) await admin.query(`DROP DATABASE IF EXISTS ${b} WITH (FORCE)`);
    await admin.end();
  });

  const url = (nombre: string, rol: string) => (process.env.TEST_DB_APP_URL as string).replace('keyloop_app:app', rol).replace(/\/keyloop_test$/, `/${nombre}`);
  const ownerDs = (nombre: string, migraciones: unknown[]): DataSource => {
    const ds = crearDs(url(nombre, 'keyloop_owner:owner'), 1);
    Object.assign(ds.options, { migrations: migraciones });
    return ds;
  };

  /** Base nueva con las migraciones previas aplicadas, como producción antes de este cambio. */
  async function baseAntes() {
    const nombre = `keyloop_m_${randomBytes(5).toString('hex')}`;
    bases.push(nombre);
    await admin.query(`CREATE DATABASE ${nombre} OWNER keyloop_owner`);
    const owner = ownerDs(nombre, ANTES);
    await owner.initialize();
    await owner.runMigrations({ transaction: 'each' });
    await owner.destroy();
    const sql = new Client({ connectionString: url(nombre, 'postgres:postgres') });
    await sql.connect();
    sql.on('error', () => undefined);
    clientes.push(sql);
    return { nombre, sql };
  }

  const migrarTodo = async (nombre: string) => {
    const ds = ownerDs(nombre, [...ANTES, EmpresaUnica1795734000000]);
    await ds.initialize();
    try {
      return await ds.runMigrations({ transaction: 'each' });
    } finally {
      await ds.destroy();
    }
  };

  const conteos = async (sql: Client): Promise<Record<string, number>> => {
    const r: Record<string, number> = {};
    for (const t of [...CONTEOS, 'empresas', 'sesiones', 'bitacora']) r[t] = (await sql.query(`SELECT count(*)::int AS n FROM ${t}`)).rows[0].n;
    return r;
  };

  /** El estado "antes" de F1-I: una empresa con Norte y Sur, el operador y un administrador, cajas, un ticket y la bitácora del alta del operador. */
  async function sembrarAntes(sql: Client, empresaNombre = 'Accesos Demo') {
    const h = await hash(PASSWORD);
    const q = (texto: string, p: unknown[] = []) => sql.query(texto, p);
    await q('INSERT INTO empresas (id, nombre) VALUES ($1, $2)', [T.empresa, empresaNombre]);
    for (const [id, nombre] of [[T.norte, 'Demo Norte'], [T.sur, 'Demo Sur']]) {
      await q("INSERT INTO privadas (id, empresa_id, nombre, organizacion_carga) VALUES ($1, $2, $3, 'DEMO')", [id, T.empresa, nombre]);
    }
    await q("INSERT INTO series_folio (empresa_id, privada_id, serie, siguiente) VALUES ($1, $2, 'ticket', 40249), ($1, $3, 'ticket', 1000)", [T.empresa, T.norte, T.sur]);
    await q(`INSERT INTO tarifas (empresa_id, privada_id, vigente_desde, mensual_residente, mensual_proveedor, mensual_personal_especial, ciclo_escolar, nuevo_tag, reposicion, porta_tag, anualidad_meses_cobrados, iva_bp)
             VALUES ($1, $2, '2026-01-01', 9000, 11500, 0, 20000, 20000, 15000, 3000, 12, 1600)`, [T.empresa, T.norte]);
    await q("INSERT INTO ciclos_escolares (empresa_id, privada_id, nombre, inicio, fin) VALUES ($1, $2, '2026-2027', '2026-08-01', '2027-07-31')", [T.empresa, T.norte]);
    await q("INSERT INTO descuentos (empresa_id, privada_id, nombre, tipo, valor, aplica_a) VALUES ($1, $2, 'Demo 10 %', 'porcentaje', 1000, 'mensualidades')", [T.empresa, T.norte]);
    // Usuarios: el operador no tiene empresa (regla `rol_empresa`).
    await q("INSERT INTO usuarios (id, empresa_id, usuario, nombre, rol, hash) VALUES ($1, NULL, 'operador', 'Operador MEJ', 'operador', $2)", [T.operador, h]);
    await q("INSERT INTO usuarios (id, empresa_id, usuario, nombre, rol, hash) VALUES ($1, $4, 'admin.demo', 'Admin Demo', 'administrador', $5), ($2, $4, 'caja.norte', 'Caja Norte', 'cajero', $5), ($3, $4, 'caja.sur', 'Caja Sur', 'cajero', $5)", [T.admin, T.cajaNorte, T.cajaSur, T.empresa, h]);
    await q('INSERT INTO usuario_privadas (empresa_id, usuario_id, privada_id) VALUES ($1, $2, $3), ($1, $4, $5)', [T.empresa, T.cajaNorte, T.norte, T.cajaSur, T.sur]);
    await q("INSERT INTO calles (id, empresa_id, privada_id, nombre, nombre_norm, clave_corta) VALUES ($1, $2, $3, 'Calle Uno', 'calle uno', 'UNO')", [T.calle, T.empresa, T.norte]);
    await q("INSERT INTO unidades (id, empresa_id, privada_id, calle_id, edificio, interior, clave, busqueda) VALUES ($1, $2, $3, $4, 'A', '101', 'UNO-A-101', 'calle uno a 101')", [T.unidad, T.empresa, T.norte, T.calle]);
    await q("INSERT INTO titulares (id, empresa_id, privada_id, tipo, nombre, busqueda, unidad_id, tenencia, celular) VALUES ($1, $2, $3, 'residente', 'María Ejemplo', 'maria ejemplo', $4, 'propietario', '8710000001')", [T.maria, T.empresa, T.norte, T.unidad]);
    await q("INSERT INTO titulares (id, empresa_id, privada_id, tipo, nombre, busqueda) VALUES ($1, $2, $3, 'proveedor', 'Jardines Demo', 'jardines demo')", [T.jardines, T.empresa, T.norte]);
    await q("INSERT INTO vehiculos (id, empresa_id, privada_id, titular_id, marca_modelo, placas, placas_norm) VALUES ($1, $2, $3, $4, 'Auto Demo', 'ABC-123-A', 'abc123a')", [T.vehiculo, T.empresa, T.norte, T.maria]);
    await q("INSERT INTO tags (empresa_id, privada_id, numero, titular_id, unidad_id, vehiculo_id, pagado_hasta) VALUES ($1, $2, '10000001', $3, $4, $5, '2026-11-01'), ($1, $2, '10000010', $6, NULL, NULL, '2026-11-01')", [T.empresa, T.norte, T.maria, T.unidad, T.vehiculo, T.jardines]);
    await q(
      `INSERT INTO tickets (empresa_id, privada_id, folio, titular_id, cajero_id, tarifa_id, metodo, subtotal_centavos, extras_centavos, base_iva_centavos, iva_centavos, total_centavos, idempotency_key)
       SELECT $1, $2, 40248, $3, $4, t.id, 'efectivo', 9000, 0, 9000, 0, 9000, 'antes-1' FROM tarifas t WHERE t.privada_id = $2`,
      [T.empresa, T.norte, T.maria, T.cajaNorte],
    );
    // Sesiones: la del operador no tiene empresa; la de caja.norte sí.
    await q("INSERT INTO sesiones (empresa_id, usuario_id, token_sha256, expira_en) VALUES (NULL, $1, 'tok-operador', now() + interval '1 hour'), ($2, $3, 'tok-caja', now() + interval '1 hour')", [T.operador, T.empresa, T.cajaNorte]);
    // Bitácora: lo que dejó `crear-operador` (sin empresa) y un evento de la operación.
    await q("INSERT INTO bitacora (empresa_id, privada_id, usuario_id, entidad, entidad_id, accion, despues) VALUES (NULL, NULL, $1::uuid, 'usuario', $1::text, 'crear_operador', '{\"rol\":\"operador\"}'), ($2, $3, $4, 'tag', 'x', 'crear', '{}')", [T.operador, T.empresa, T.norte, T.cajaNorte]);
  }

  it('AC-4: con una empresa y un operador, los conteos no cambian, el operador pasa a administrador y la empresa se llama InnovAccess', async () => {
    const { nombre, sql } = await baseAntes();
    await sembrarAntes(sql);
    const antes = await conteos(sql);
    expect(antes).toMatchObject({ usuarios: 4, sesiones: 2, bitacora: 2, tags: 2, tickets: 1 });

    const aplicadas = await migrarTodo(nombre);
    expect(aplicadas.map((m) => m.name)).toEqual(['EmpresaUnica1795734000000']);

    const despues = await conteos(sql);
    expect(despues).toEqual({ ...antes, sesiones: 1, bitacora: antes.bitacora + 1 }); // sin la sesión del operador y con el registro de la migración
    expect((await sql.query("SELECT siguiente FROM series_folio WHERE privada_id = $1 AND serie = 'ticket'", [T.norte])).rows[0].siguiente).toBe('40249');
    expect((await sql.query('SELECT nombre FROM empresas')).rows).toEqual([{ nombre: 'InnovAccess' }]);
    expect((await sql.query("SELECT rol, empresa_id, activo FROM usuarios WHERE usuario = 'operador'")).rows).toEqual([{ rol: 'administrador', empresa_id: T.empresa, activo: true }]);
    expect((await sql.query("SELECT usuario FROM sesiones s JOIN usuarios u ON u.id = s.usuario_id")).rows).toEqual([{ usuario: 'caja.norte' }]);

    // El historial del operador sigue en la bitácora y la migración deja su registro.
    expect((await sql.query("SELECT empresa_id FROM bitacora WHERE accion = 'crear_operador' AND usuario_id = $1", [T.operador])).rows).toEqual([{ empresa_id: null }]);
    const [reg] = (await sql.query("SELECT empresa_id, usuario_id, entidad, despues FROM bitacora WHERE accion = 'migracion_empresa_unica'")).rows;
    expect(reg).toEqual({ empresa_id: T.empresa, usuario_id: T.operador, entidad: 'empresa', despues: { administradoresConvertidos: 1, sesionesCerradas: 1 } });

    // Lo del operador ya no existe y el aislamiento por empresa sigue forzado.
    expect((await sql.query("SELECT 1 FROM pg_proc WHERE proname IN ('app_es_operador', 'acceso_crear_operador')")).rows).toEqual([]);
    expect((await sql.query("SELECT polname FROM pg_policy WHERE polname LIKE 'operador%'")).rows).toEqual([]);
    // Se conserva lo que usa `acceso_cambiar_contrasena` para dejar bitácora con el rol keyloop_acceso.
    expect((await sql.query("SELECT polname FROM pg_policy WHERE polname = 'acceso_operador'")).rows).toEqual([{ polname: 'acceso_operador' }]);
    expect((await sql.query("SELECT has_table_privilege('keyloop_acceso', 'bitacora', 'INSERT') AS bit, has_table_privilege('keyloop_acceso', 'usuarios', 'INSERT') AS usu")).rows).toEqual([{ bit: true, usu: false }]);
    expect((await sql.query("SELECT relname FROM pg_class WHERE relname IN ('empresas','usuarios','sesiones','bitacora') AND NOT relforcerowsecurity")).rows).toEqual([]);
    await expect(sql.query("INSERT INTO usuarios (empresa_id, usuario, nombre, rol, hash) VALUES ($1, 'x', 'x', 'operador', 'x')", [T.empresa])).rejects.toThrow(/usuarios_rol_ck/);
    await expect(sql.query("INSERT INTO usuarios (empresa_id, usuario, nombre, rol, hash) VALUES (NULL, 'y', 'y', 'cajero', 'x')")).rejects.toThrow(/null value/);

    // La cuenta convertida entra, ve Norte y Sur y la bitácora de la empresa muestra el registro de la migración.
    // La app de hoy mapea `bitacora.autor_sistema` (spec 017, migración 1797275800000, muy posterior a esta base): se agrega a
    // mano para que la entidad lea la bitácora; no cambia lo que se prueba.
    await sql.query('ALTER TABLE bitacora ADD COLUMN IF NOT EXISTS autor_sistema text NULL');
    const app = await appHttp(url(nombre, 'keyloop_app:app'));
    try {
      const { res, api } = await entrar(app, 'operador');
      expect([res.status, res.body.usuario.rol, res.body.requiereElegirPrivada]).toEqual([200, 'administrador', true]);
      expect(res.body.empresa.nombre).toBe('InnovAccess');
      expect((await api.get('/api/v1/privadas')).body.map((p: { nombre: string }) => p.nombre)).toEqual(['Demo Norte', 'Demo Sur']);
      await api.put('/api/v1/sesion/privada', { privadaId: T.norte });
      const bitacora = await api.get('/api/v1/bitacora?entidad=empresa');
      expect(bitacora.body.items.map((e: { accion: string }) => e.accion)).toEqual(['migracion_empresa_unica']);
    } finally {
      await app.close();
    }
  });

  it('down y de nuevo up: regresa al esquema con operador y se puede volver a aplicar', async () => {
    const { nombre, sql } = await baseAntes();
    await sembrarAntes(sql);
    const politicas = "SELECT count(*)::int AS n FROM pg_policy WHERE polname LIKE 'operador%'";
    const conOperador = (await sql.query(politicas)).rows[0].n;
    expect(conOperador).toBe(18);
    await migrarTodo(nombre);
    expect((await sql.query(politicas)).rows[0].n).toBe(0);

    const ds = ownerDs(nombre, [...ANTES, EmpresaUnica1795734000000]);
    await ds.initialize();
    try {
      await ds.undoLastMigration({ transaction: 'each' });
      expect((await sql.query("SELECT proname FROM pg_proc WHERE proname IN ('app_es_operador', 'acceso_crear_operador') ORDER BY 1")).rows).toEqual([{ proname: 'acceso_crear_operador' }, { proname: 'app_es_operador' }]);
      expect((await sql.query(politicas)).rows[0].n).toBe(conOperador);
      expect((await sql.query("SELECT count(*)::int AS n FROM pg_policy WHERE polname = 'acceso_operador'")).rows[0].n).toBe(1);
      expect((await sql.query("SELECT relname FROM pg_class WHERE relname IN ('empresas','usuarios','sesiones','bitacora') AND NOT relforcerowsecurity")).rows).toEqual([]);
      await expect(sql.query("INSERT INTO usuarios (empresa_id, usuario, nombre, rol, hash) VALUES (NULL, 'op2', 'Op', 'operador', 'x')")).resolves.toBeDefined();
      await sql.query("DELETE FROM usuarios WHERE usuario = 'op2'");
      expect((await ds.runMigrations({ transaction: 'each' })).map((m) => m.name)).toEqual(['EmpresaUnica1795734000000']);
    } finally {
      await ds.destroy();
    }
  });

  it('AC-5: con una segunda empresa se detiene sin cambiar nada y explica por qué', async () => {
    const { nombre, sql } = await baseAntes();
    await sembrarAntes(sql);
    await sql.query("INSERT INTO empresas (id, nombre) VALUES ($1, 'Otra Empresa Demo')", [T.otraEmpresa]);
    const antes = await conteos(sql);
    const nombres = (await sql.query('SELECT nombre FROM empresas ORDER BY nombre')).rows;
    const roles = (await sql.query('SELECT usuario, rol, empresa_id FROM usuarios ORDER BY usuario')).rows;

    await expect(migrarTodo(nombre)).rejects.toThrow('Hay 2 empresas; la 003 solo admite una (InnovAccess). No se cambió nada.');

    expect(await conteos(sql)).toEqual(antes);
    expect((await sql.query('SELECT nombre FROM empresas ORDER BY nombre')).rows).toEqual(nombres);
    expect((await sql.query('SELECT usuario, rol, empresa_id FROM usuarios ORDER BY usuario')).rows).toEqual(roles);
    expect((await sql.query("SELECT 1 FROM pg_proc WHERE proname = 'app_es_operador'")).rows).toHaveLength(1);
    expect((await sql.query("SELECT 1 FROM migrations WHERE name = 'EmpresaUnica1795734000000'")).rows).toEqual([]);
  });

  it('con operadores y ninguna empresa se detiene sin cambiar nada y explica por qué', async () => {
    const { nombre, sql } = await baseAntes();
    await sql.query("INSERT INTO usuarios (id, empresa_id, usuario, nombre, rol, hash) VALUES ($1, NULL, 'operador', 'Operador MEJ', 'operador', 'x')", [T.operador]);
    const antes = await conteos(sql);

    await expect(migrarTodo(nombre)).rejects.toThrow('Hay operadores sin empresa; no se cambió nada.');

    expect(await conteos(sql)).toEqual(antes);
    expect((await sql.query('SELECT usuario, rol FROM usuarios')).rows).toEqual([{ usuario: 'operador', rol: 'operador' }]);
    expect((await sql.query("SELECT 1 FROM migrations WHERE name = 'EmpresaUnica1795734000000'")).rows).toEqual([]);
  });

  it('base nueva sin empresas: solo cambia el esquema', async () => {
    const { nombre, sql } = await baseAntes();
    await migrarTodo(nombre);
    expect(await conteos(sql)).toEqual(Object.fromEntries([...CONTEOS, 'empresas', 'sesiones', 'bitacora'].map((t) => [t, 0])));
  });
});
