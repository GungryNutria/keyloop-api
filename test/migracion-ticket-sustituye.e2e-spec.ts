import { Client } from 'pg';
import type { QueryRunner } from 'typeorm';
import { TicketSustituye1797279000000 } from '../src/db/migraciones/1797279000000-ticket-sustituye';
import { escenarioHttp } from './arnes';

/** Spec 040, parte B: la columna `tickets.sustituye_ticket_id` con su FK por privada, su CHECK y su único parcial; `up` y `down` repetibles. */
describe('migración ticket que sustituye a otro (spec 040)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  const qr = () => ({ query: (sql: string, params?: unknown[]) => db.query(sql, params) }) as unknown as QueryRunner;
  const migracion = new TicketSustituye1797279000000();
  const esquema = async () => ({
    columna: (await db.query("SELECT data_type AS t, is_nullable AS n FROM information_schema.columns WHERE table_name = 'tickets' AND column_name = 'sustituye_ticket_id'")).rows,
    restricciones: (await db.query("SELECT conname AS c, pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conname LIKE 'tickets_sustituye%' ORDER BY 1")).rows,
    indice: (await db.query("SELECT indexdef AS d FROM pg_indexes WHERE indexname = 'tickets_sustituye_uq'")).rows,
  });
  const nuevoTicket = async (privada: 'norte' | 'sur', folio: number, sustituye: string | null = null): Promise<string> =>
    (await db.query(
      `INSERT INTO tickets (empresa_id, privada_id, folio, estado, titular_id, cajero_id, tarifa_id, metodo, subtotal_centavos, extras_centavos, base_iva_centavos, iva_centavos, total_centavos, idempotency_key, sustituye_ticket_id)
       SELECT t.empresa_id, t.privada_id, $2::bigint, 'anulado', t.id, $3, (SELECT id FROM tarifas WHERE privada_id = $1 LIMIT 1), 'efectivo', 9000, 0, 9000, 0, 9000, 'mig-' || $2::bigint, $4
         FROM titulares t WHERE t.privada_id = $1 LIMIT 1 RETURNING id`,
      [e.ids.privadas[privada], folio, e.ids.usuarios['admin.demo'], sustituye],
    )).rows[0].id as string;
  const rechazo = (p: Promise<unknown>) => p.then(() => null, (x: { code: string; constraint: string }) => [x.code, x.constraint]);

  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo']);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
  });
  afterAll(async () => {
    await db.end();
    await e.cerrar();
  });

  it('un ticket no se sustituye a sí mismo, ni a uno de otra privada, ni dos sustituyen al mismo; muchos sin liga no chocan', async () => {
    const [a, , sur] = [await nuevoTicket('norte', 980001), await nuevoTicket('norte', 980002), await nuevoTicket('sur', 980003)];
    expect(await rechazo(db.query('UPDATE tickets SET sustituye_ticket_id = id WHERE id = $1', [a]))).toEqual(['23514', 'tickets_sustituye_ck']);
    expect(await rechazo(nuevoTicket('norte', 980004, sur))).toEqual(['23503', 'tickets_sustituye_fk']);
    const b = await nuevoTicket('norte', 980005, a);
    expect(await rechazo(nuevoTicket('norte', 980006, a))).toEqual(['23505', 'tickets_sustituye_uq']);
    await nuevoTicket('norte', 980007, b); // cadena
  });

  it('up es idempotente; down quita la columna sin perder tickets y up la recrea igual', async () => {
    const antes = await esquema();
    expect([antes.columna, antes.restricciones.map((x) => x.c), antes.indice.length]).toEqual([[{ t: 'uuid', n: 'YES' }], ['tickets_sustituye_ck', 'tickets_sustituye_fk'], 1]);
    await migracion.up(qr());
    expect(await esquema()).toEqual(antes);
    const n = async () => (await db.query('SELECT count(*)::int AS n FROM tickets')).rows[0].n as number;
    const tickets = await n();
    await migracion.down(qr());
    await migracion.down(qr());
    expect(await esquema()).toEqual({ columna: [], restricciones: [], indice: [] });
    await migracion.up(qr());
    expect([await esquema(), await n()]).toEqual([antes, tickets]);
  });
});
