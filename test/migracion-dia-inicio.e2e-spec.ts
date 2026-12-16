import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import type { QueryRunner } from 'typeorm';
import { DiaInicioPeriodo1797275000000 } from '../src/db/migraciones/1797275000000-dia-inicio-periodo';
import { DiasParaPagar1797275700000 } from '../src/db/migraciones/1797275700000-dias-para-pagar';
import { escenarioHttp } from './arnes';

/** Spec 007, AC-7 (R-1, R-4, B-4): la migración deja todas las privadas en día 1 sin tocar lo pagado ni los tickets. */
describe('migración dia-inicio-periodo (spec 007)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  const qr = () => ({ query: (sql: string) => db.query(sql) }) as unknown as QueryRunner;
  beforeAll(async () => {
    e = await escenarioHttp(['caja.norte']);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
    // F1 no trae tickets: uno real para que el conteo y el hash de tickets signifiquen algo.
    const cuerpo = { metodo: 'efectivo', titularId: e.ids.titulares.maria, renglones: [{ tagId: e.ids.tags['norte:10000001'], esquema: 'mensual', desde: '2026-12', meses: 1 }] };
    const previa = await e.api('caja.norte').post('/api/v1/cobro/vista-previa', cuerpo);
    const r = await e.api('caja.norte').post('/api/v1/tickets', { ...cuerpo, totalEsperadoCentavos: previa.body.totalCentavos }).set('Idempotency-Key', 'mig-007');
    expect(r.status).toBe(201);
  });
  afterAll(async () => {
    await db.end();
    await e.cerrar();
  });

  const hashPagado = async (): Promise<string> =>
    (await db.query("SELECT md5(string_agg(id::text || ':' || coalesce(pagado_hasta::text, '-'), ',' ORDER BY id)) AS h FROM tags")).rows[0].h;
  const hashTickets = async (): Promise<{ n: number; h: string }> =>
    (await db.query("SELECT count(*)::int AS n, md5(coalesce(string_agg(id::text || ':' || total_centavos || ':' || estado, ',' ORDER BY id), '')) AS h FROM tickets")).rows[0];

  it('AC-7: privadas y tickets en 1; hash de `pagado_hasta` y tickets iguales; la sobrecarga con GRANT a keyloop_app', async () => {
    const migracion = new DiaInicioPeriodo1797275000000();
    // La sobrecarga de 7 de la spec 017 envuelve a la de 6 (LANGUAGE sql no registra la dependencia): se revierte en orden inverso.
    const diasParaPagar = new DiasParaPagar1797275700000();
    await db.query('BEGIN');
    try {
      await db.query('UPDATE privadas SET dia_inicio_periodo = 15'); // lo que hubiera antes no cuenta: down borra la columna
      await diasParaPagar.down(qr());
      await migracion.down(qr());
      const [pagado, tickets] = [await hashPagado(), await hashTickets()];
      expect((await db.query("SELECT count(*)::int AS n FROM pg_proc WHERE proname = 'estado_cobranza'")).rows[0].n).toBe(1);
      await migracion.up(qr());
      await diasParaPagar.up(qr());
      expect([await hashPagado(), await hashTickets()]).toEqual([pagado, tickets]);
      expect(tickets.n).toBeGreaterThan(0);
      expect((await db.query('SELECT DISTINCT dia_inicio_periodo AS d FROM privadas')).rows).toEqual([{ d: 1 }]);
      expect((await db.query('SELECT DISTINCT dia_inicio_periodo AS d FROM tickets')).rows).toEqual([{ d: 1 }]);
      expect((await db.query("SELECT has_function_privilege('keyloop_app', 'estado_cobranza(date, boolean, date, integer, integer, integer)', 'EXECUTE') AS p")).rows[0].p).toBe(true);
      expect((await db.query("SELECT estado_cobranza('2026-11-01', false, '2026-12-10', 0, 7, 15) AS d15, estado_cobranza('2026-11-01', false, '2026-12-10', 0, 7, 1) AS d1")).rows[0]).toEqual({ d15: 'AVISAR', d1: 'SUSPENDER' });
    } finally {
      await db.query('ROLLBACK');
    }
  });

  it('AC-7: el CHECK rechaza 0 y 29 en privadas y tickets', async () => {
    for (const [tabla, dia] of [['privadas', 29], ['privadas', 0], ['tickets', 29]] as const) {
      await expect(db.query(`UPDATE ${tabla} SET dia_inicio_periodo = $1`, [dia])).rejects.toMatchObject({ code: '23514', constraint: `${tabla}_dia_inicio_periodo_ck` });
    }
    await db.query('BEGIN');
    try {
      await db.query('UPDATE privadas SET dia_inicio_periodo = 28 WHERE id = $1', [e.ids.privadas.norte]);
    } finally {
      await db.query('ROLLBACK');
    }
  });

  it('AC-7: copiar_configuracion copia el día de inicio', async () => {
    const nueva = randomUUID();
    await db.query('BEGIN');
    try {
      await db.query('UPDATE privadas SET dia_inicio_periodo = 15 WHERE id = $1', [e.ids.privadas.norte]);
      await db.query("INSERT INTO privadas (id, empresa_id, nombre, organizacion_carga) VALUES ($1, (SELECT empresa_id FROM privadas WHERE id = $2), 'Demo Oriente', 'ORIENTE')", [nueva, e.ids.privadas.norte]);
      expect((await db.query('SELECT dia_inicio_periodo AS d FROM privadas WHERE id = $1', [nueva])).rows[0].d).toBe(1);
      await db.query('SELECT copiar_configuracion($1, $2)', [e.ids.privadas.norte, nueva]);
      expect((await db.query('SELECT dia_inicio_periodo AS d FROM privadas WHERE id = $1', [nueva])).rows[0].d).toBe(15);
    } finally {
      await db.query('ROLLBACK');
    }
  });
});
