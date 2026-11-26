import { createHash } from 'node:crypto';
import { DataSource } from 'typeorm';
import { baseAislada, crearDs, idsF1 } from './arnes';

const sha = (x: string) => createHash('sha256').update(x).digest('hex');

describe('funciones SECURITY DEFINER de acceso: no exponen datos de otra empresa', () => {
  let base: Awaited<ReturnType<typeof baseAislada>>;
  let ds: DataSource;
  const ids = idsF1();
  const { norte, sur, poniente } = ids.privadas;

  const q = <T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> => ds.query(sql, params);

  beforeAll(async () => {
    base = await baseAislada();
    ds = crearDs(base.urlApp, 2);
    await ds.initialize();
  });
  afterAll(async () => {
    await ds.destroy();
    await base.destruir();
  });

  it('keyloop_app no lee usuarios, sesiones ni intentos directamente', async () => {
    expect(await q('SELECT 1 FROM usuarios')).toEqual([]);
    expect(await q('SELECT 1 FROM sesiones')).toEqual([]);
    await expect(q('SELECT 1 FROM intentos_acceso')).rejects.toThrow(/permission denied/);
    await expect(q('SELECT acceso_privadas_permitidas($1)', [ids.usuarios['caja.norte']])).rejects.toThrow(/permission denied/);
  });

  it('buscar_usuario devuelve solo la fila del nombre exacto', async () => {
    const [caja] = await q<{ empresa_id: string; rol: string; privadas: string[] }>("SELECT * FROM acceso_buscar_usuario('CAJA.norte')");
    expect(caja).toMatchObject({ empresa_id: ids.empresas.accesosDemo, rol: 'cajero', privadas: [norte] });
    expect(await q("SELECT * FROM acceso_buscar_usuario('no.existe')")).toEqual([]);
    expect(await q("SELECT * FROM acceso_buscar_usuario('%')")).toEqual([]);
    expect(await q("SELECT * FROM acceso_buscar_usuario($1)", ["x' OR '1'='1"])).toEqual([]);
    const [ponCaja] = await q<{ privadas: string[] }>("SELECT * FROM acceso_buscar_usuario('caja.poniente')");
    expect(ponCaja.privadas).toEqual([poniente]);
  });

  it('las privadas permitidas salen de la empresa y de las asignaciones', async () => {
    const privadas = async (u: string) => ((await q<{ privadas: string[] }>('SELECT * FROM acceso_buscar_usuario($1)', [u]))[0].privadas ?? []).sort();
    expect(await privadas('admin.demo')).toEqual([norte, sur].sort());
    expect(await privadas('caja.ambas')).toEqual([norte, sur].sort());
    expect(await privadas('caja.sur')).toEqual([sur]);
    expect(await privadas('admin.poniente')).toEqual([poniente]);
    expect(await privadas('operador')).toEqual([]);
  });

  it('una sesión de otra empresa no resuelve ni cambia a privadas ajenas', async () => {
    await q("SELECT acceso_crear_sesion($1, $2, $3, interval '1 hour')", [ids.usuarios['caja.poniente'], sha('t-poniente'), poniente]);
    await q("SELECT acceso_crear_sesion($1, $2, $3, interval '1 hour')", [ids.usuarios['caja.norte'], sha('t-norte'), norte]);

    const [s] = await q<{ empresa_id: string; privadas: string[]; privada_activa_id: string }>('SELECT * FROM acceso_resolver_sesion($1, interval \'4 hours\')', [sha('t-poniente')]);
    expect(s).toMatchObject({ empresa_id: ids.empresas.otraEmpresaDemo, privadas: [poniente], privada_activa_id: poniente });
    expect(await q("SELECT * FROM acceso_resolver_sesion('token-inventado', interval '4 hours')")).toEqual([]);

    const fijar = async (t: string, p: string) => (await q<{ ok: boolean }>('SELECT acceso_fijar_privada($1, $2) AS ok', [sha(t), p]))[0].ok;
    expect(await fijar('t-poniente', norte)).toBe(false); // otra empresa
    expect(await fijar('t-norte', poniente)).toBe(false);
    expect(await fijar('t-norte', sur)).toBe(false); // de su empresa, pero no asignada
    expect(await fijar('t-norte', norte)).toBe(true);
    expect(await fijar('t-inventado', norte)).toBe(false);
  });

  it('no se crea una sesión con una privada de otra empresa', async () => {
    await expect(q("SELECT acceso_crear_sesion($1, $2, $3, interval '1 hour')", [ids.usuarios['caja.poniente'], sha('x'), norte])).rejects.toThrow(/no permitida/);
  });

  it('inactividad y vida máxima: una sesión pasada no resuelve', async () => {
    await q("SELECT acceso_crear_sesion($1, $2, $3, interval '1 hour')", [ids.usuarios['caja.sur'], sha('t-sur'), sur]);
    expect(await q("SELECT * FROM acceso_resolver_sesion($1, interval '0 seconds')", [sha('t-sur')])).toEqual([]);
    await q("SELECT acceso_crear_sesion($1, $2, $3, interval '0 seconds')", [ids.usuarios['caja.sur'], sha('t-vencida'), sur]);
    expect(await q("SELECT * FROM acceso_resolver_sesion($1, interval '4 hours')", [sha('t-vencida')])).toEqual([]);
  });

  it('cerrar una sesión solo borra la del token dado', async () => {
    await q('SELECT acceso_cerrar_sesion($1)', [sha('t-norte')]);
    expect(await q("SELECT * FROM acceso_resolver_sesion($1, interval '4 hours')", [sha('t-norte')])).toEqual([]);
    expect(await q("SELECT * FROM acceso_resolver_sesion($1, interval '4 hours')", [sha('t-poniente')])).toHaveLength(1);
  });

  it('los intentos fallidos se cuentan por usuario y un acceso exitoso los reinicia', async () => {
    const fallidos = async (u: string) => (await q<{ fallidos: number }>("SELECT * FROM acceso_bloqueo($1, interval '15 minutes')", [u]))[0].fallidos;
    for (let i = 0; i < 3; i++) await q('SELECT acceso_registrar_intento($1, false)', ['caja.norte']);
    expect(await fallidos('caja.norte')).toBe(3);
    expect(await fallidos('caja.sur')).toBe(0);
    await q('SELECT acceso_registrar_intento($1, true)', ['caja.norte']);
    expect(await fallidos('caja.norte')).toBe(0);
  });
});
