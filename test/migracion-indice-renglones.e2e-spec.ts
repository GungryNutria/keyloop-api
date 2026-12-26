import { Client } from 'pg';
import type { QueryRunner } from 'typeorm';
import { IndiceRenglonesTicket1797278800000 } from '../src/db/migraciones/1797278800000-indice-renglones-ticket';
import { escenarioHttp } from './arnes';

/** Seguimiento de la spec 037: el índice `renglones_ticket` existe tras las migraciones, `up` es idempotente y `down` quita solo ese índice (y vuelve a crearse). */
describe('migración índice de renglones por ticket', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  const qr = () => ({ query: (sql: string, params?: unknown[]) => db.query(sql, params) }) as unknown as QueryRunner;
  const migracion = new IndiceRenglonesTicket1797278800000();
  const indices = async () =>
    (await db.query("SELECT indexname AS i, indexdef AS d FROM pg_indexes WHERE tablename = 'ticket_renglones' AND indexname LIKE 'renglones_%' ORDER BY 1")).rows as { i: string; d: string }[];

  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo']);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
  });
  afterAll(async () => {
    await db.end();
    await e.cerrar();
  });

  it('queda creado con (privada_id, ticket_id); up otra vez no falla', async () => {
    const antes = (await indices()).find((x) => x.i === 'renglones_ticket');
    expect(antes?.d).toContain('(privada_id, ticket_id)');
    await migracion.up(qr());
    expect((await indices()).find((x) => x.i === 'renglones_ticket')).toEqual(antes);
  });

  it('down quita solo renglones_ticket (los índices por TAG y por casa siguen) y up lo recrea', async () => {
    await migracion.down(qr());
    expect((await indices()).map((x) => x.i)).toEqual(['renglones_tag_hasta', 'renglones_unidad_hasta']);
    await migracion.down(qr());
    await migracion.up(qr());
    expect((await indices()).map((x) => x.i)).toEqual(['renglones_tag_hasta', 'renglones_ticket', 'renglones_unidad_hasta']);
  });
});
