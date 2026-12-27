import { Client } from 'pg';
import type { QueryRunner } from 'typeorm';
import { AnulacionDevolucion1797279400000 } from '../src/db/migraciones/1797279400000-anulacion-devolucion';
import { escenarioHttp } from './arnes';

/** Spec 043: columnas, CHECKs y tabla `devoluciones_ticket`; `down` se niega si ya hay anulaciones de estas. Corre con el dueño. */
describe('migración anulación con devolución (spec 043)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let owner: Client;
  let db: Client;
  const qr = () => ({ query: (sql: string, params?: unknown[]) => owner.query(sql, params) }) as unknown as QueryRunner;
  const migracion = new AnulacionDevolucion1797279400000();
  const esquema = async () => ({
    columnas: (await db.query("SELECT table_name || '.' || column_name AS c FROM information_schema.columns WHERE column_name IN ('conserva_cobro', 'saldo_aplicado_centavos', 'devolucion_centavos', 'devolucion_metodo') ORDER BY 1")).rows.map((r) => r.c),
    checks: (await db.query("SELECT conname AS c FROM pg_constraint WHERE conname IN ('tickets_conserva_cobro_ck', 'tickets_saldo_aplicado_ck', 'solicitudes_devolucion_ck') ORDER BY 1")).rows.map((r) => r.c),
    tabla: (await db.query(
      `SELECT c.relrowsecurity AS rls, c.relforcerowsecurity AS forzada, (SELECT count(*)::int FROM pg_policies p WHERE p.tablename = 'devoluciones_ticket') AS politicas,
         has_table_privilege('keyloop_app', 'devoluciones_ticket', 'INSERT') AS inserta, has_table_privilege('keyloop_app', 'devoluciones_ticket', 'UPDATE') AS edita, has_table_privilege('keyloop_app', 'devoluciones_ticket', 'DELETE') AS borra
       FROM pg_class c WHERE c.relname = 'devoluciones_ticket'`)).rows,
  });
  const ticket = async (folio: number, columnas: string, valores: string): Promise<[string, string] | null> =>
    db.query(
      `INSERT INTO tickets (empresa_id, privada_id, folio, titular_id, cajero_id, tarifa_id, metodo, subtotal_centavos, extras_centavos, base_iva_centavos, iva_centavos, total_centavos, idempotency_key, ${columnas})
       SELECT empresa_id, privada_id, $2, id, $3, (SELECT id FROM tarifas t WHERE t.privada_id = titulares.privada_id LIMIT 1), 'efectivo', 9000, 0, 9000, 0, 9000, 'mig-' || $2::bigint, ${valores} FROM titulares WHERE id = $1`,
      [e.ids.titulares.ana, folio, e.ids.usuarios['caja.norte']],
    ).then(() => null, (x: { code: string; constraint: string }) => [x.code, x.constraint]);

  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo']);
    owner = new Client({ connectionString: e.base.urlOwner });
    db = new Client({ connectionString: e.base.urlAdmin });
    await owner.connect();
    await db.connect();
  });
  afterAll(async () => {
    await owner.end();
    await db.end();
    await e.cerrar();
  });

  it('solo un anulado de caja conserva su cobro y solo el que sustituye a otro lleva saldo, sin pasar del total', async () => {
    expect(await ticket(970001, 'conserva_cobro', 'true')).toEqual(['23514', 'tickets_conserva_cobro_ck']);
    expect(await ticket(970002, 'saldo_aplicado_centavos', '100')).toEqual(['23514', 'tickets_saldo_aplicado_ck']);
    expect(await ticket(970003, 'estado', "'vigente'")).toBeNull();
    const origen = "(SELECT id FROM tickets WHERE folio = 970003)";
    expect(await ticket(970004, 'sustituye_ticket_id, saldo_aplicado_centavos', `${origen}, 9001`)).toEqual(['23514', 'tickets_saldo_aplicado_ck']);
  });

  it('up y down repetibles, con la tabla de solo SELECT e INSERT y su RLS', async () => {
    const antes = await esquema();
    expect(antes).toEqual({
      columnas: ['solicitudes.devolucion_centavos', 'solicitudes.devolucion_metodo', 'tickets.conserva_cobro', 'tickets.saldo_aplicado_centavos'],
      checks: ['solicitudes_devolucion_ck', 'tickets_conserva_cobro_ck', 'tickets_saldo_aplicado_ck'],
      tabla: [{ rls: true, forzada: true, politicas: 5, inserta: true, edita: false, borra: false }],
    });
    await migracion.up(qr());
    expect(await esquema()).toEqual(antes);
    await migracion.down(qr());
    await migracion.down(qr());
    expect([(await db.query("SELECT to_regclass('devoluciones_ticket') AS t")).rows[0].t, (await db.query("SELECT 1 FROM information_schema.columns WHERE column_name = 'conserva_cobro'")).rowCount]).toEqual([null, 0]);
    await migracion.up(qr());
    expect(await esquema()).toEqual(antes);
  });

  it('down se niega con 55000 si ya hay un anulado que conserva su cobro', async () => {
    await db.query("UPDATE tickets SET estado = 'anulado', conserva_cobro = true, anulado_en = now() WHERE folio = 970003");
    const antes = await esquema();
    await expect(migracion.down(qr())).rejects.toMatchObject({ code: '55000' });
    expect(await esquema()).toEqual(antes);
  });
});
