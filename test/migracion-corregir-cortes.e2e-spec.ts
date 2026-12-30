import { Client } from 'pg';
import type { QueryRunner } from 'typeorm';
import { CorregirCortes1797281100000 } from '../src/db/migraciones/1797281100000-corregir-cortes';
import { prepararCorreccion } from './escenarios/correccion';
import { cerrarViejo, conCajaInicial } from './escenarios/corte';

/** Spec 057, AC-8: `down`/`up` como el dueño sobre cortes con y sin desglose, con ajuste y con diferencia; ninguna cifra cambia, y `down` se niega si hay correcciones. */
const V = '/api/v1';

describe('migración corregir cortes (spec 057)', () => {
  let x: Awaited<ReturnType<typeof prepararCorreccion>>;
  let owner: Client;
  const migracion = new CorregirCortes1797281100000();
  const correr = async (sentido: 'up' | 'down') => {
    await owner.query('BEGIN');
    try {
      await migracion[sentido]({ query: (sql: string) => owner.query(sql) } as unknown as QueryRunner);
      await owner.query('COMMIT');
    } catch (y) {
      await owner.query('ROLLBACK');
      throw y;
    }
  };
  /** Las cifras por la base, sin lo que agrega la migración. */
  const filas = async () => (await x.db.query("SELECT to_jsonb(c) - ARRAY['version', 'correccion_centavos', 'correccion_desglose', 'saldo_inicial_correccion_centavos'] AS c FROM cierres_caja c ORDER BY fecha")).rows.map((r) => r.c);
  const esquema = async () => (await x.db.query(
    `SELECT conname AS n, pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conrelid = 'cierres_caja'::regclass
     UNION ALL SELECT tgname, tgenabled::text FROM pg_trigger WHERE tgrelid = 'cierres_caja'::regclass AND NOT tgisinternal
     UNION ALL SELECT column_name, data_type FROM information_schema.columns WHERE table_name = 'cierres_caja'
     UNION ALL SELECT proname || pg_get_function_identity_arguments(oid), '' FROM pg_proc WHERE proname IN ('desglose_alcanza', 'cierres_caja_congelado', 'cierres_correcciones_fija')
     UNION ALL SELECT relname, relforcerowsecurity::text FROM pg_class WHERE relname IN ('cierres_caja', 'cierres_correcciones') ORDER BY 1, 2`,
  )).rows;
  const pantallas = async () => {
    const api = x.e.api('admin.demo');
    return Promise.all(['cierres/dia?fecha=2026-12-01', 'cierres/dia?fecha=2026-12-02', 'cierres/dia?fecha=2026-12-05', 'reportes/cierre?fecha=2026-12-02', 'reportes/mes?mes=2026-12', 'reportes/anio?anio=2026'].map(async (r) => (await api.get(`${V}/${r}`)).body));
  };

  beforeAll(async () => {
    x = await prepararCorreccion();
    owner = new Client({ connectionString: x.e.base.urlOwner });
    await owner.connect();
    await cerrarViejo(x.e.api('admin.demo'), x.db, await conCajaInicial(x.db, x.norte, { fecha: '2026-12-01', saldoInicialCentavos: 200_000, esperadoCentavos: 200_000, contadoCentavos: 190_000, retiroBancoCentavos: 50_000, observaciones: 'Faltaron 100 pesos' }));
    await x.ticket('2026-12-02', 30_000);
    const dos = await x.cierra('2026-12-02', 170_000, 50_000);
    expect((await x.ajusta(dos, 5_000)).status).toBe(201);
  });
  afterAll(async () => {
    await owner.end();
    await x.cerrarTodo();
  });

  it('AC-8: ida y vuelta sin correcciones: las filas, las pantallas y el esquema quedan iguales', async () => {
    const antes = [await filas(), await pantallas(), await esquema()];
    await correr('down');
    expect(await filas()).toEqual(antes[0]);
    const sinMigrar = await esquema();
    expect(sinMigrar.filter((r) => /correc|congelado|^version$/.test(r.n))).toEqual([]);
    await correr('up');
    const despues = [await filas(), await pantallas(), await esquema()];
    expect(despues[0]).toEqual(antes[0]);
    expect(despues[2]).toEqual(antes[2]);
    // Las columnas nacen de nuevo: la versión vuelve a 1. Lo demás de las pantallas, idéntico.
    const sinVersion = (p: unknown) => JSON.parse(JSON.stringify(p, (k, v) => (k === 'version' ? undefined : v)));
    expect(sinVersion(despues[1])).toEqual(sinVersion(antes[1]));
    expect(await x.db.query('SELECT DISTINCT version, correccion_centavos::int AS c, saldo_inicial_correccion_centavos::int AS s FROM cierres_caja').then((r) => r.rows)).toEqual([{ version: 1, c: 0, s: 0 }]);
    await correr('up'); // otra vez: no falla ni cambia nada
    expect([await filas(), await esquema()]).toEqual([antes[0], antes[2]]);
  });

  it('con una corrección, down falla con 55000 y no toca nada', async () => {
    const dos = (await x.dia('2026-12-02')).cierre.id;
    expect((await x.corrige(dos, 10_000)).status).toBe(201);
    const antes = [await x.foto(), await esquema()];
    await expect(correr('down')).rejects.toMatchObject({ code: '55000' });
    expect([await x.foto(), await esquema()]).toEqual(antes);
  });
});
