import { Client } from 'pg';
import type { QueryRunner } from 'typeorm';
import { ReanudarAlCobrar1797278700000 } from '../src/db/migraciones/1797278700000-reanudar-al-cobrar';
import { escenarioHttp } from './arnes';

/** Spec 036 (T2): la migración es idempotente, su CHECK protege lo que guarda y `down` quita las columnas sin tocar los tickets (ni sus renglones) de una base con datos. */
describe('migración reanudar al cobrar (spec 036)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  const qr = () => ({ query: (sql: string, params?: unknown[]) => db.query(sql, params) }) as unknown as QueryRunner;
  const migracion = new ReanudarAlCobrar1797278700000();
  const columnas = async () =>
    (await db.query("SELECT column_name AS c FROM information_schema.columns WHERE table_name = 'ticket_renglones' AND column_name IN ('suspendido_desde_anterior', 'pagado_hasta_suspendido') ORDER BY 1")).rows.map((f: { c: string }) => f.c);
  const COLUMNAS = ['pagado_hasta_suspendido', 'suspendido_desde_anterior'];
  const renglones = async () => (await db.query('SELECT id, ticket_id, tipo, importe_centavos, pagado_hasta_anterior::text AS p FROM ticket_renglones ORDER BY id')).rows;
  let ticketReanudado = '';

  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'caja.norte']);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
    // Datos: un ticket que reactiva a Ana (su renglón guarda las dos columnas) y otro de María sin reanudar.
    await db.query("UPDATE tags SET pagado_hasta = '2026-08-01', suspendido_desde = '2026-10-01' WHERE id = $1", [e.ids.tags['norte:10000003']]);
    const r = await e.api('caja.norte').post('/api/v1/tickets', {
      metodo: 'efectivo', totalEsperadoCentavos: 18000, titularId: e.ids.titulares.ana,
      renglones: [{ tagId: e.ids.tags['norte:10000003'], esquema: 'mensual', desde: '2026-11', meses: 2, reanudar: { motivo: 'Regresó' } }],
    }).set('Idempotency-Key', 'mig-036-a');
    expect(r.status).toBe(201);
    ticketReanudado = r.body.id;
    const m = await e.api('caja.norte').post('/api/v1/tickets', {
      metodo: 'efectivo', totalEsperadoCentavos: 9000, titularId: e.ids.titulares.maria,
      renglones: [{ tagId: e.ids.tags['norte:10000001'], esquema: 'mensual', desde: '2026-12', meses: 1 }],
    }).set('Idempotency-Key', 'mig-036-b');
    expect(m.status).toBe(201);
  });
  afterAll(async () => {
    await db.end();
    await e.cerrar();
  });

  it('up deja las columnas y el CHECK; up otra vez no falla y no toca lo guardado', async () => {
    expect(await columnas()).toEqual(COLUMNAS);
    const antes = (await db.query("SELECT suspendido_desde_anterior::text AS s, pagado_hasta_suspendido::text AS p FROM ticket_renglones WHERE ticket_id = $1", [ticketReanudado])).rows;
    expect(antes).toEqual([{ s: '2026-10-01', p: '2026-08-01' }]);
    await migracion.up(qr());
    expect(await columnas()).toEqual(COLUMNAS);
    expect((await db.query("SELECT suspendido_desde_anterior::text AS s, pagado_hasta_suspendido::text AS p FROM ticket_renglones WHERE ticket_id = $1", [ticketReanudado])).rows).toEqual(antes);
  });

  it('el CHECK rechaza día distinto de 1, un tipo que no es de servicio y un pagado suspendido sin su S0', async () => {
    const id = (await db.query("SELECT id FROM ticket_renglones WHERE ticket_id = $1", [ticketReanudado])).rows[0].id;
    const intentar = (set: string) => db.query(`UPDATE ticket_renglones SET ${set} WHERE id = $1`, [id]);
    await expect(intentar("suspendido_desde_anterior = '2026-10-15'")).rejects.toThrow(/ticket_renglones_reanudo_ck/);
    await expect(intentar("pagado_hasta_suspendido = '2026-08-20'")).rejects.toThrow(/ticket_renglones_reanudo_ck/);
    await expect(intentar("suspendido_desde_anterior = NULL")).rejects.toThrow(/ticket_renglones_reanudo_ck/);
    await expect(intentar("tipo = 'porta_tag'")).rejects.toThrow();
  });

  it('down quita las columnas y deja intactos los tickets y sus renglones; up las vuelve a crear (en nulo)', async () => {
    const tickets = (await db.query('SELECT id, folio, total_centavos FROM tickets ORDER BY id')).rows;
    const antes = await renglones();
    await migracion.down(qr());
    expect(await columnas()).toEqual([]);
    await migracion.down(qr()); // idempotente
    expect(await renglones()).toEqual(antes);
    expect((await db.query('SELECT id, folio, total_centavos FROM tickets ORDER BY id')).rows).toEqual(tickets);
    await migracion.up(qr());
    expect(await columnas()).toEqual(COLUMNAS);
    expect(await renglones()).toEqual(antes);
    expect((await db.query('SELECT count(*)::int AS n FROM ticket_renglones WHERE suspendido_desde_anterior IS NOT NULL')).rows[0].n).toBe(0);
    // Con los renglones de antes en nulo, el CHECK deja escribir de nuevo.
    await db.query("UPDATE ticket_renglones SET suspendido_desde_anterior = '2026-10-01', pagado_hasta_suspendido = NULL WHERE ticket_id = $1", [ticketReanudado]);
  });
});
