import { Client } from 'pg';
import type { QueryRunner } from 'typeorm';
import { CalendarioCobro1797282200000 } from '../src/db/migraciones/1797282200000-calendario-cobro';
import { baseAislada, idsF1 } from './arnes';

/** SCRUM-92: `up` y `down` como el dueño. `down` se niega si hay calendarios; la ida y vuelta deja el esquema y `copiar_configuracion` iguales. */
describe('migración calendario de cobro (SCRUM-92)', () => {
  let base: Awaited<ReturnType<typeof baseAislada>>;
  let owner: Client;
  let db: Client;
  const migracion = new CalendarioCobro1797282200000();
  const correr = async (sentido: 'up' | 'down') => {
    await owner.query('BEGIN');
    try {
      await migracion[sentido]({ query: async (sql: string) => (await owner.query(sql)).rows } as unknown as QueryRunner);
      await owner.query('COMMIT');
    } catch (y) {
      await owner.query('ROLLBACK');
      throw y;
    }
  };
  const TABLAS = "('calendarios_cobro', 'calendario_dias')";
  const esquema = async () => (await db.query(
    `SELECT conrelid::regclass || '.' || conname AS n, pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conrelid::regclass::text IN ${TABLAS}
     UNION ALL SELECT tablename || '.' || policyname, cmd || permissive || coalesce(qual, '') || coalesce(with_check, '') FROM pg_policies WHERE tablename IN ${TABLAS}
     UNION ALL SELECT indexname, indexdef FROM pg_indexes WHERE tablename IN ${TABLAS}
     UNION ALL SELECT relname, relrowsecurity::text || relforcerowsecurity::text FROM pg_class WHERE relname IN ${TABLAS}
     UNION ALL SELECT table_name || '.' || column_name || '.' || privilege_type, '' FROM information_schema.column_privileges WHERE grantee = 'keyloop_app' AND table_name IN ${TABLAS} ORDER BY 1, 2`,
  )).rows;
  const copia = async () => (await db.query("SELECT pg_get_functiondef('copiar_configuracion(uuid, uuid)'::regprocedure) AS d")).rows[0].d as string;
  const datos = async () => (await db.query('SELECT (SELECT count(*)::int FROM tags) AS tags, (SELECT md5(string_agg(p::text, $$|$$ ORDER BY id)) FROM privadas p) AS privadas')).rows;

  beforeAll(async () => {
    base = await baseAislada();
    owner = new Client({ connectionString: base.urlOwner });
    db = new Client({ connectionString: base.urlAdmin });
    await owner.connect();
    await db.connect();
  });
  afterAll(async () => {
    await owner.end();
    await db.end();
    await base.destruir();
  });

  it('ida y vuelta: el esquema, la copia de configuración y los datos quedan iguales; sin ella no queda rastro', async () => {
    const antes = [await esquema(), await copia(), await datos()];
    expect(antes[1]).toContain('calendario_dias');
    await correr('down');
    expect(await esquema()).toEqual([]);
    expect(await copia()).not.toMatch(/calendarios_cobro|calendario_dias/);
    expect(await datos()).toEqual(antes[2]);
    await correr('up');
    expect([await esquema(), await copia(), await datos()]).toEqual(antes);
  });

  it('con un calendario guardado, down falla con 55000 y no toca nada; la base no admite domingos ni el mismo día dos veces', async () => {
    const norte = idsF1().privadas.norte;
    await db.query('INSERT INTO calendarios_cobro (empresa_id, privada_id) SELECT empresa_id, id FROM privadas WHERE id = $1', [norte]);
    const antes = [await esquema(), await copia()];
    await expect(correr('down')).rejects.toMatchObject({ code: '55000' });
    expect([await esquema(), await copia()]).toEqual(antes);
    const dia = (fecha: string) => db.query('INSERT INTO calendario_dias (empresa_id, privada_id, fecha) SELECT empresa_id, id, $2 FROM privadas WHERE id = $1', [norte, fecha]);
    await expect(dia('2027-02-28')).rejects.toMatchObject({ code: '23514' });
    await dia('2027-03-01');
    await expect(dia('2027-03-01')).rejects.toMatchObject({ code: '23505' });
    await expect(db.query("UPDATE calendario_dias SET tipo = 'otro'")).rejects.toMatchObject({ code: '23514' });
    await expect(db.query("INSERT INTO calendario_dias (empresa_id, privada_id, fecha, tipo) SELECT empresa_id, id, '2027-03-05', 'posponer' FROM privadas WHERE id = $1", [norte])).rejects.toMatchObject({ code: '23514', constraint: 'calendario_dias_posponer_ck' });
    await expect(db.query("UPDATE calendarios_cobro SET aplica_desde = '2027-02-02'")).rejects.toMatchObject({ code: '23514' });
  });
});
