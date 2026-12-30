import { Client } from 'pg';
import type { QueryRunner } from 'typeorm';
import { CajaInicial1797281300000 } from '../src/db/migraciones/1797281300000-caja-inicial';
import { prepararCorreccion } from './escenarios/correccion';

/** SCRUM-82, AC-6: `down`/`up` como el dueño; los cortes que ya existen no cambian ni reciben fila, y `down` se niega si hay una caja configurada. */
const V = '/api/v1';

describe('migración caja inicial (SCRUM-82)', () => {
  let x: Awaited<ReturnType<typeof prepararCorreccion>>;
  let owner: Client;
  const migracion = new CajaInicial1797281300000();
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
  const esquema = async () => (await x.db.query(
    `SELECT conname AS n, pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conrelid = to_regclass('cajas_iniciales')
     UNION ALL SELECT policyname, cmd || permissive || coalesce(qual, '') || coalesce(with_check, '') FROM pg_policies WHERE tablename = 'cajas_iniciales'
     UNION ALL SELECT tgname, tgenabled::text FROM pg_trigger WHERE tgrelid = to_regclass('cajas_iniciales') AND NOT tgisinternal
     UNION ALL SELECT proname, '' FROM pg_proc WHERE proname = 'cajas_iniciales_abierta'
     UNION ALL SELECT relname, relforcerowsecurity::text FROM pg_class WHERE relname = 'cajas_iniciales' ORDER BY 1, 2`,
  )).rows;
  const cajas = async () => (await x.db.query('SELECT count(*)::int AS n FROM cajas_iniciales')).rows[0].n as number;
  const pantallas = async () => Promise.all(['cierres/dia?fecha=2026-12-01', 'cierres/dia?fecha=2026-12-05', 'reportes/cierre?fecha=2026-12-01', 'reportes/mes?mes=2026-12'].map(async (r) => (await x.e.api('admin.demo').get(`${V}/${r}`)).body));

  beforeAll(async () => {
    x = await prepararCorreccion();
    owner = new Client({ connectionString: x.e.base.urlOwner });
    await owner.connect();
  });
  afterAll(async () => {
    await owner.end();
    await x.cerrarTodo();
  });

  it('con una caja configurada, down falla con 55000 y no toca nada', async () => {
    const antes = [await esquema(), await cajas()];
    expect(antes[1]).toBe(2); // las de la semilla
    await expect(correr('down')).rejects.toMatchObject({ code: '55000' });
    expect([await esquema(), await cajas()]).toEqual(antes);
  });

  it('ida y vuelta con cortes: las pantallas y el esquema quedan iguales, sin fila; repetir up no cambia nada', async () => {
    await x.ticket('2026-12-01', 30_000);
    await x.cierra('2026-12-01', 80_000, 0, 50_000);
    await x.db.query('DELETE FROM cajas_iniciales');
    const antes = [await pantallas(), await esquema()];
    await correr('down');
    expect(await esquema()).toEqual([]);
    for (let i = 0; i < 2; i++) {
      await correr('up');
      expect([await pantallas(), await esquema(), await cajas()]).toEqual([...antes, 0]);
    }
    expect((await x.db.query("SELECT has_table_privilege('keyloop_app', 'cajas_iniciales', 'DELETE') AS borra, has_table_privilege('keyloop_app', 'cajas_iniciales', 'UPDATE') AS cambia")).rows[0]).toEqual({ borra: false, cambia: true });
  });
});
