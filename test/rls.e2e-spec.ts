import { DataSource } from 'typeorm';
import { conContexto } from '../src/db/contexto';
import { Bitacora, Empresa, Tag, Titular, Usuario } from '../src/db/entidades';
import { baseAislada, crearDs, dsApp, idsF1, probar } from './arnes';

describe('RLS y roles (AC-1, AC-3, RNF-8)', () => {
  let ds: DataSource;
  const ids = idsF1();
  const { innovaccess } = ids.empresas;
  const { norte, sur } = ids.privadas;

  beforeAll(async () => {
    ds = dsApp();
    await ds.initialize();
  });
  afterAll(() => ds.destroy());

  const numeros = (m: import('typeorm').EntityManager) => m.find(Tag, { order: { numero: 'ASC' } }).then((r) => r.map((t) => `${t.privadaId}:${t.numero}`));

  it('keyloop_app no es dueño ni puede saltarse RLS', async () => {
    const [rol] = await ds.query("SELECT rolbypassrls, rolsuper FROM pg_roles WHERE rolname = 'keyloop_app'");
    expect(rol).toEqual({ rolbypassrls: false, rolsuper: false });
  });

  it('sin contexto, todo SELECT devuelve 0 filas', async () => {
    const tablas: { tabla: string }[] = await ds.query(
      "SELECT c.relname AS tabla FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r' AND has_table_privilege('keyloop_app', c.oid, 'SELECT')",
    );
    expect(tablas.length).toBeGreaterThanOrEqual(25);
    for (const { tabla } of tablas) {
      const [{ n }] = await ds.query(`SELECT count(*)::int AS n FROM "${tabla}"`);
      expect([tabla, n]).toEqual([tabla, 0]);
    }
  });

  it('todas las tablas de negocio tienen RLS activo y forzado', async () => {
    const sin: { relname: string }[] = await ds.query(
      "SELECT relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r' AND relname NOT IN ('migrations', 'typeorm_metadata') AND NOT (relrowsecurity AND relforcerowsecurity)",
    );
    expect(sin).toEqual([]);
  });

  it('AC-3 (entre privadas): caja.sur solo ve Demo Sur; el administrador ve Norte y Sur', async () => {
    expect(await probar(ds, { empresaId: innovaccess, privadas: [sur], rol: 'cajero' }, numeros)).toEqual([`${sur}:10000001`]);
    expect(await probar(ds, { empresaId: innovaccess, privadas: [sur], rol: 'cajero' }, (m) => m.findOneBy(Titular, { id: ids.titulares.maria }))).toBeNull();
    const admin = await probar(ds, { empresaId: innovaccess, privadas: [norte, sur], rol: 'administrador' }, numeros);
    expect(admin).toHaveLength(9); // 8 de Demo Norte + 1 de Demo Sur
  });

  it('caja.ambas ve las dos privadas asignadas', async () => {
    expect(await probar(ds, { empresaId: innovaccess, privadas: [sur], rol: 'cajero' }, numeros)).toHaveLength(1);
    expect(await probar(ds, { empresaId: innovaccess, privadas: [norte, sur], rol: 'cajero' }, numeros)).toHaveLength(9);
  });

  it('no se puede escribir en una privada no asignada (WITH CHECK)', async () => {
    const intento = (empresaId: string, privadaId: string) =>
      probar(ds, { empresaId: innovaccess, privadas: [sur], rol: 'cajero' }, (m) =>
        m.insert(Titular, { empresaId, privadaId, tipo: 'proveedor', nombre: 'X', busqueda: 'x' }),
      );
    await expect(intento(innovaccess, norte)).rejects.toThrow(/row-level security/);
    await expect(intento(innovaccess, sur)).resolves.toBeDefined();
  });

  it('un administrador no ve otras empresas ni crea empresas', async () => {
    const ctx = { empresaId: innovaccess, privadas: [norte, sur], rol: 'administrador' } as const;
    expect(await probar(ds, ctx, (m) => m.count(Empresa))).toBe(1);
    await expect(probar(ds, ctx, (m) => m.insert(Empresa, { nombre: 'Intrusa' }))).rejects.toThrow(/row-level security/);
  });

  it('bitácora: solo inserción (UPDATE y DELETE fallan)', async () => {
    const ctx = { empresaId: innovaccess, privadas: [norte], rol: 'cajero' } as const;
    const fila = { empresaId: innovaccess, privadaId: norte, usuarioId: ids.usuarios['caja.norte'], entidad: 'tag', entidadId: 'x', accion: 'prueba' };
    await conContexto(ds, ctx, (m) => m.insert(Bitacora, fila));
    await expect(conContexto(ds, ctx, (m) => m.query("UPDATE bitacora SET accion = 'otra'"))).rejects.toThrow(/permission denied/);
    await expect(conContexto(ds, ctx, (m) => m.query('DELETE FROM bitacora'))).rejects.toThrow(/permission denied/);
    const [{ n }] = await ds.query("SELECT count(*)::int AS n FROM pg_trigger WHERE tgname = 'bitacora_solo_insercion' AND NOT tgisinternal");
    expect(n).toBe(1); // segunda barrera: el trigger lanza error en UPDATE y DELETE
    expect(await probar(ds, ctx, (m) => m.count(Bitacora))).toBeGreaterThanOrEqual(1);
  });

  it('el contexto no se filtra entre transacciones de un mismo pool de 1 conexión (RK-11)', async () => {
    const uno = dsApp(1);
    await uno.initialize();
    try {
      for (let i = 0; i < 4; i++) {
        const [privada, otra] = i % 2 === 0 ? [sur, norte] : [norte, sur];
        const vistos = await conContexto(uno, { empresaId: innovaccess, privadas: [privada], rol: 'cajero' }, (m) => m.find(Tag));
        expect(vistos.length).toBeGreaterThan(0);
        expect(vistos.every((t) => t.privadaId === privada && t.privadaId !== otra)).toBe(true);
        // fuera de transacción, la misma conexión no ve nada
        const [{ n }] = await uno.query('SELECT count(*)::int AS n FROM tags');
        expect(n).toBe(0);
      }
    } finally {
      await uno.destroy();
    }
  });
});

/**
 * Capa técnica que se conserva (ADR 0004): el producto ya no ofrece varias empresas, pero la RLS por empresa sigue
 * protegiendo si alguien inserta una segunda por SQL. Base propia, porque aquí se escribe y se confirma.
 */
describe('RLS entre empresas: una segunda empresa creada por SQL no se ve (ADR 0004)', () => {
  const ids = idsF1();
  const { innovaccess } = ids.empresas;
  const { norte, sur } = ids.privadas;
  const otra = { empresa: '00000000-0000-4000-8000-0000000000e1', privada: '00000000-0000-4000-8000-0000000000e2' };
  const ctxOtra = { empresaId: otra.empresa, privadas: [otra.privada], rol: 'administrador' } as const;
  let base: Awaited<ReturnType<typeof baseAislada>>;
  let ds: DataSource;

  beforeAll(async () => {
    base = await baseAislada();
    ds = crearDs(base.urlApp, 2);
    await ds.initialize();
    await conContexto(ds, ctxOtra, async (m) => {
      await m.query("INSERT INTO empresas (id, nombre) VALUES ($1, 'Empresa Técnica Demo')", [otra.empresa]);
      await m.query("INSERT INTO privadas (id, empresa_id, nombre, organizacion_carga) VALUES ($1, $2, 'Privada Técnica', 'TECNICA')", [otra.privada, otra.empresa]);
      await m.query("INSERT INTO titulares (id, empresa_id, privada_id, tipo, nombre, busqueda) VALUES ('00000000-0000-4000-8000-0000000000e3', $1, $2, 'proveedor', 'Titular Técnico', 'titular tecnico')", [otra.empresa, otra.privada]);
      await m.query("INSERT INTO tags (empresa_id, privada_id, numero, titular_id) VALUES ($1, $2, '10000001', '00000000-0000-4000-8000-0000000000e3')", [otra.empresa, otra.privada]);
    });
  });
  afterAll(async () => {
    await ds.destroy();
    await base.destruir();
  });

  const numeros = (m: import('typeorm').EntityManager) => m.find(Tag).then((r) => r.map((t) => `${t.privadaId}:${t.numero}`));

  it('el administrador de InnovAccess no ve la empresa, sus privadas ni sus TAGs', async () => {
    const admin = { empresaId: innovaccess, privadas: [norte, sur], rol: 'administrador' } as const;
    expect(await probar(ds, admin, (m) => m.count(Empresa))).toBe(1);
    expect((await probar(ds, admin, numeros)).some((x) => x.startsWith(otra.privada))).toBe(false);
    expect(await probar(ds, admin, (m) => m.findOneBy(Titular, { id: '00000000-0000-4000-8000-0000000000e3' }))).toBeNull();
  });

  it('la otra empresa solo ve lo suyo y no ve a María', async () => {
    expect(await probar(ds, ctxOtra, numeros)).toEqual([`${otra.privada}:10000001`]);
    expect(await probar(ds, ctxOtra, (m) => m.findOneBy(Titular, { id: ids.titulares.maria }))).toBeNull(); // igual que un identificador inexistente
    expect(await probar(ds, ctxOtra, (m) => m.count(Usuario))).toBe(0);
  });

  it('no se escribe en la otra empresa ni en su bitácora (WITH CHECK)', async () => {
    const ctx = { empresaId: innovaccess, privadas: [sur], rol: 'cajero' } as const;
    await expect(probar(ds, ctx, (m) => m.insert(Titular, { empresaId: otra.empresa, privadaId: otra.privada, tipo: 'proveedor', nombre: 'X', busqueda: 'x' }))).rejects.toThrow(/row-level security/);
    const fila = { empresaId: otra.empresa, privadaId: norte, usuarioId: ids.usuarios['caja.norte'], entidad: 'tag', entidadId: 'x', accion: 'prueba' };
    await expect(probar(ds, ctx, (m) => m.insert(Bitacora, fila))).rejects.toThrow(/row-level security/);
    expect(await probar(ds, { empresaId: otra.empresa, privadas: [otra.privada], rol: 'cajero' }, (m) => m.count(Bitacora))).toBe(0);
  });

  it('el contexto no se filtra entre empresas en un pool de 1 conexión (RK-11)', async () => {
    const uno = crearDs(base.urlApp, 1);
    await uno.initialize();
    try {
      for (let i = 0; i < 4; i++) {
        const [empresaId, privada] = i % 2 === 0 ? [innovaccess, sur] : [otra.empresa, otra.privada];
        const vistos = await conContexto(uno, { empresaId, privadas: [privada], rol: 'cajero' }, (m) => m.find(Tag));
        expect(vistos).toHaveLength(1);
        expect(vistos.every((t) => t.privadaId === privada)).toBe(true);
        expect((await uno.query('SELECT count(*)::int AS n FROM tags'))[0].n).toBe(0);
      }
    } finally {
      await uno.destroy();
    }
  });
});
