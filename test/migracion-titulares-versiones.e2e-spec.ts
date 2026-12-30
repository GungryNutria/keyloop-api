import { Client } from 'pg';
import type { QueryRunner } from 'typeorm';
import { TitularesVersiones1797281800000 } from '../src/db/migraciones/1797281800000-titulares-versiones';
import { textoPdf } from './arnes';
import { prepararDevoluciones } from './escenarios/devoluciones';

/** SCRUM-85, etapa 5: la migración corre como el dueño, no cambia ni borra nada, los tickets de antes imprimen lo mismo y `down` no pierde versiones. */
describe('migración versiones del titular (SCRUM-85, etapa 5)', () => {
  let x: Awaited<ReturnType<typeof prepararDevoluciones>>;
  let owner: Client;
  const migracion = new TitularesVersiones1797281800000();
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
    `SELECT conname AS n, pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conrelid IN ('titulares'::regclass, 'tickets'::regclass)
     UNION ALL SELECT tgname, pg_get_triggerdef(oid) FROM pg_trigger WHERE tgrelid IN ('titulares'::regclass, 'tickets'::regclass, to_regclass('titulares_versiones')) AND NOT tgisinternal
     UNION ALL SELECT policyname, coalesce(qual, '') || coalesce(with_check, '') FROM pg_policies WHERE tablename = 'titulares_versiones'
     UNION ALL SELECT table_name || '.' || column_name, data_type || is_nullable FROM information_schema.columns WHERE table_name IN ('titulares', 'tickets', 'titulares_versiones')
     UNION ALL SELECT relname, relforcerowsecurity::text FROM pg_class WHERE relname IN ('titulares', 'tickets', 'titulares_versiones')
     UNION ALL SELECT proname, '' FROM pg_proc WHERE proname IN ('tickets_titular_version', 'titulares_version', 'titulares_versiones_fija') ORDER BY 1, 2`,
  )).rows;
  const filas = async () => (await x.db.query("SELECT to_jsonb(t) AS f FROM titulares t UNION ALL SELECT to_jsonb(k) - 'titular_version_id' FROM tickets k ORDER BY 1")).rows.map((r) => r.f);
  const pdfs = async (ids: string[]) => {
    const res: string[] = [];
    for (const id of ids) {
      for (const formato of ['80mm', 'carta']) {
        const r = await x.e.api('admin.demo').get(`${x.V}/tickets/${id}/pdf?formato=${formato}`).buffer(true).parse((s, cb) => {
          const trozos: Buffer[] = [];
          s.on('data', (c: Buffer) => trozos.push(c));
          s.on('end', () => cb(null, Buffer.concat(trozos)));
        });
        res.push(textoPdf(r.body as Buffer));
      }
    }
    return res;
  };

  beforeAll(async () => {
    x = await prepararDevoluciones();
    owner = new Client({ connectionString: x.e.base.urlOwner });
    await owner.connect();
  });
  afterAll(async () => {
    await owner.end();
    await x.cerrar();
  });

  it('AC-5.2: ida y vuelta; una versión por titular, y los tickets de antes imprimen lo mismo que sin versiones', async () => {
    const tickets: string[] = [];
    for (const t of ['ana', 'maria', 'jardines', 'luis']) tickets.push((await x.cobrar(30, 'efectivo', { titularId: x.e.ids.titulares[t] })).id);
    const [con, antes] = [await esquema(), await filas()];
    // Sin la liga, el PDF lee los datos de hoy, como antes de la migración.
    await x.db.query('UPDATE tickets SET titular_version_id = NULL');
    const impresos = await pdfs(tickets);
    await correr('down');
    expect((await x.db.query("SELECT to_jsonb(t) AS f FROM titulares t UNION ALL SELECT to_jsonb(k) FROM tickets k ORDER BY 1")).rows.map((r) => r.f)).toEqual(antes);
    expect((await x.db.query("SELECT to_regclass('titulares_versiones') AS t")).rows).toEqual([{ t: null }]);
    await correr('up');
    await correr('up'); // repetible
    expect([await esquema(), await filas()]).toEqual([con, antes]);
    const n = antes.length - tickets.length;
    expect((await x.db.query(
      `SELECT count(*)::int AS versiones, (SELECT count(*)::int FROM titulares) AS titulares, count(*) FILTER (WHERE (v.tipo, v.nombre, v.celular, v.razon_social, v.escuela, v.alumno, v.unidad_id, v.numero)
         IS DISTINCT FROM (t.tipo, t.nombre, t.celular, t.razon_social, t.escuela, t.alumno, t.unidad_id, 1))::int AS distintas, (SELECT count(*)::int FROM tickets WHERE titular_version_id IS NULL) AS sueltos
       FROM titulares_versiones v JOIN titulares t ON t.id = v.titular_id`)).rows).toEqual([{ versiones: n, titulares: n, distintas: 0, sueltos: 0 }]);
    expect(await pdfs(tickets)).toEqual(impresos);
  });

  it('down se niega con 55000 si algún titular ya tiene dos versiones, sin cambiar nada', async () => {
    await x.db.query("UPDATE titulares SET nombre = 'Ana Cambiada' WHERE id = $1", [x.e.ids.titulares.ana]);
    const antes = [await esquema(), await filas()];
    await expect(correr('down')).rejects.toMatchObject({ code: '55000' });
    expect([await esquema(), await filas()]).toEqual(antes);
  });
});
