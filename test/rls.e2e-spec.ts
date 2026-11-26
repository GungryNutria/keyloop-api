import { DataSource } from 'typeorm';
import { conContexto } from '../src/db/contexto';
import { Bitacora, Empresa, Tag, Titular, Usuario } from '../src/db/entidades';
import { dsApp, idsF1, probar } from './arnes';

describe('RLS y roles (AC-1, AC-2, RNF-8)', () => {
  let ds: DataSource;
  const ids = idsF1();
  const { accesosDemo, otraEmpresaDemo } = ids.empresas;
  const { norte, sur, poniente } = ids.privadas;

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

  it('AC-1 entre empresas: caja.poniente solo ve el TAG de Demo Poniente', async () => {
    const vistos = await probar(ds, { empresaId: otraEmpresaDemo, privadas: [poniente], rol: 'cajero' }, numeros);
    expect(vistos).toEqual([`${poniente}:10000001`]);
    const maria = await probar(ds, { empresaId: otraEmpresaDemo, privadas: [poniente], rol: 'cajero' }, (m) => m.findOneBy(Titular, { id: ids.titulares.maria }));
    expect(maria).toBeNull(); // igual que un identificador inexistente
  });

  it('AC-1 dentro de la empresa: caja.sur solo ve Demo Sur; el administrador ve Norte y Sur', async () => {
    expect(await probar(ds, { empresaId: accesosDemo, privadas: [sur], rol: 'cajero' }, numeros)).toEqual([`${sur}:10000001`]);
    expect(await probar(ds, { empresaId: accesosDemo, privadas: [sur], rol: 'cajero' }, (m) => m.findOneBy(Titular, { id: ids.titulares.maria }))).toBeNull();
    const admin = await probar(ds, { empresaId: accesosDemo, privadas: [norte, sur], rol: 'administrador' }, numeros);
    expect(admin).toHaveLength(9); // 8 de Demo Norte + 1 de Demo Sur
    expect(admin.some((x) => x.startsWith(poniente))).toBe(false);
  });

  it('caja.ambas ve las dos privadas asignadas, no una tercera', async () => {
    expect(await probar(ds, { empresaId: accesosDemo, privadas: [sur], rol: 'cajero' }, numeros)).toHaveLength(1);
    expect(await probar(ds, { empresaId: accesosDemo, privadas: [norte, sur], rol: 'cajero' }, numeros)).toHaveLength(9);
  });

  it('no se puede escribir en otra privada ni en otra empresa (WITH CHECK)', async () => {
    const intento = (empresaId: string, privadaId: string) =>
      probar(ds, { empresaId: accesosDemo, privadas: [sur], rol: 'cajero' }, (m) =>
        m.insert(Titular, { empresaId, privadaId, tipo: 'proveedor', nombre: 'X', busqueda: 'x' }),
      );
    await expect(intento(accesosDemo, norte)).rejects.toThrow(/row-level security/);
    await expect(intento(otraEmpresaDemo, poniente)).rejects.toThrow(/row-level security/);
    await expect(intento(accesosDemo, sur)).resolves.toBeDefined();
  });

  it('AC-2: el operador ve y crea empresas, pero no ve titulares, TAGs ni tickets', async () => {
    const op = { empresaId: null, privadas: [], rol: 'operador' } as const;
    expect(await probar(ds, op, (m) => m.count(Empresa))).toBe(2);
    expect(await probar(ds, op, (m) => m.count(Titular))).toBe(0);
    expect(await probar(ds, op, (m) => m.count(Tag))).toBe(0);
    expect(await probar(ds, op, (m) => m.count(Usuario))).toBe(3); // operador y los dos administradores
    await expect(probar(ds, op, (m) => m.insert(Empresa, { nombre: 'Accesos Oriente Demo' }))).resolves.toBeDefined();
    await expect(probar(ds, op, (m) => m.insert(Titular, { empresaId: accesosDemo, privadaId: norte, tipo: 'proveedor', nombre: 'X', busqueda: 'x' }))).rejects.toThrow(/row-level security/);
  });

  it('un administrador no ve otras empresas ni crea empresas', async () => {
    const ctx = { empresaId: accesosDemo, privadas: [norte, sur], rol: 'administrador' } as const;
    expect(await probar(ds, ctx, (m) => m.count(Empresa))).toBe(1);
    await expect(probar(ds, ctx, (m) => m.insert(Empresa, { nombre: 'Intrusa' }))).rejects.toThrow(/row-level security/);
  });

  it('bitácora: solo inserción (UPDATE y DELETE fallan) y solo ve su empresa', async () => {
    const ctx = { empresaId: accesosDemo, privadas: [norte], rol: 'cajero' } as const;
    const fila = { empresaId: accesosDemo, privadaId: norte, usuarioId: ids.usuarios['caja.norte'], entidad: 'tag', entidadId: 'x', accion: 'prueba' };
    await conContexto(ds, ctx, (m) => m.insert(Bitacora, fila));
    await expect(conContexto(ds, ctx, (m) => m.query("UPDATE bitacora SET accion = 'otra'"))).rejects.toThrow(/permission denied/);
    await expect(conContexto(ds, ctx, (m) => m.query('DELETE FROM bitacora'))).rejects.toThrow(/permission denied/);
    const [{ n }] = await ds.query("SELECT count(*)::int AS n FROM pg_trigger WHERE tgname = 'bitacora_solo_insercion' AND NOT tgisinternal");
    expect(n).toBe(1); // segunda barrera: el trigger lanza error en UPDATE y DELETE
    expect(await probar(ds, ctx, (m) => m.count(Bitacora))).toBeGreaterThanOrEqual(1);
    expect(await probar(ds, { empresaId: otraEmpresaDemo, privadas: [poniente], rol: 'cajero' }, (m) => m.count(Bitacora))).toBe(0);
    await expect(probar(ds, ctx, (m) => m.insert(Bitacora, { ...fila, empresaId: otraEmpresaDemo }))).rejects.toThrow(/row-level security/);
  });

  it('el contexto no se filtra entre transacciones de un mismo pool de 1 conexión (RK-11)', async () => {
    const uno = dsApp(1);
    await uno.initialize();
    try {
      for (let i = 0; i < 4; i++) {
        const [empresaId, privada, esperado] = i % 2 === 0 ? [accesosDemo, sur, 1] : [otraEmpresaDemo, poniente, 1];
        const vistos = await conContexto(uno, { empresaId, privadas: [privada], rol: 'cajero' }, (m) => m.find(Tag));
        expect(vistos).toHaveLength(esperado);
        expect(vistos.every((t) => t.privadaId === privada)).toBe(true);
        // fuera de transacción, la misma conexión no ve nada
        const [{ n }] = await uno.query('SELECT count(*)::int AS n FROM tags');
        expect(n).toBe(0);
      }
    } finally {
      await uno.destroy();
    }
  });
});
