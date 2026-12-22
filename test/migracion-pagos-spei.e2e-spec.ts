import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import type { QueryRunner } from 'typeorm';
import { PagosSpei1797277600000 } from '../src/db/migraciones/1797277600000-pagos-spei';
import { DevolucionManual1797277800000 } from '../src/db/migraciones/1797277800000-devolucion-manual';
import { baseAislada, idsF1 } from './arnes';

/**
 * Migración `1797277600000-pagos-spei` (spec 025, T-1). `up`/`down` corren como el dueño (`keyloop_owner`, sin BYPASSRLS), igual que las
 * migraciones reales: con FORCE el dueño no ve filas, así que el `down` debe quitarlo él mismo para comprobar que no hay pagos SPEI. El
 * superusuario solo siembra y lee.
 */
describe('migración pagos SPEI (spec 025, T-1)', () => {
  let base: Awaited<ReturnType<typeof baseAislada>>;
  let db: Client;
  let owner: Client;
  const qr = () => ({ query: (sql: string, params?: unknown[]) => owner.query(sql, params).then((r) => r.rows) }) as unknown as QueryRunner;
  const migracion = new PagosSpei1797277600000();
  const { empresas, privadas, titulares } = idsF1();
  const NUEVAS = ['medio', 'spei_clabe', 'spei_banco', 'spei_referencia', 'spei_convenio', 'cargo_servicio_centavos', 'desglose'];

  /** Un pago con tarjeta de antes de la 025 (solo las columnas de la F2). */
  const pagoTarjeta = async () =>
    (await db.query(
      `INSERT INTO pagos_en_linea (empresa_id, privada_id, titular_id, creado_por_cuenta, llave, estado, borrador, total_centavos, periodo, expira_en, cargo_id)
       VALUES ($1, $2, $3, $4, $5, 'rechazado', '{"metodo":"en_linea"}', 36000, '2027-01-01', now() + interval '30 minutes', $6) RETURNING id`,
      [empresas.innovaccess, privadas.norte, titulares.ana, randomUUID(), `vieja-${randomUUID()}`, `trvieja${Date.now()}`],
    )).rows[0].id as string;
  const columnas = async (t: string) =>
    (await db.query('SELECT column_name AS c FROM information_schema.columns WHERE table_name = $1 ORDER BY 1', [t])).rows.map((r: { c: string }) => r.c) as string[];
  const fila = async (id: string) => (await db.query('SELECT to_jsonb(p) AS j FROM pagos_en_linea p WHERE id = $1', [id])).rows[0].j as Record<string, unknown>;
  const funciones = async () =>
    (await db.query("SELECT pronargs::int AS n FROM pg_proc WHERE proname = 'pagos_por_conciliar' ORDER BY 1")).rows.map((r: { n: number }) => r.n);
  const codigo = (p: Promise<unknown>) => p.then(() => null, (x: { code?: string; constraint?: string }) => [x.code, x.constraint ?? null]);
  /** Borra los pagos de la prueba: el trigger impide DELETE, también al superusuario; con `replica` no corre. */
  const borrar = async (ids: string[]) => {
    await db.query('BEGIN');
    await db.query('SET LOCAL session_replication_role = replica');
    await db.query('DELETE FROM pagos_en_linea WHERE id = ANY($1::uuid[])', [ids]);
    await db.query('COMMIT');
  };

  beforeAll(async () => {
    base = await baseAislada();
    db = new Client({ connectionString: base.urlAdmin });
    await db.connect();
    owner = new Client({ connectionString: base.urlOwner });
    await owner.connect();
  });
  afterAll(async () => {
    await owner?.end();
    await db?.end();
    await base?.destruir();
  });

  it('down sin pagos SPEI quita lo de la 025; up (dos veces) deja la fila con tarjeta igual, en medio tarjeta y sin cargo', async () => {
    // La T-3 (devolución manual) se apoya en el `medio`: se revierte antes, como en dev y producción.
    await new DevolucionManual1797277800000().down(qr());
    await migracion.down(qr());
    expect((await columnas('pagos_en_linea')).filter((c) => NUEVAS.includes(c))).toEqual([]);
    expect(await columnas('tickets')).not.toContain('cargo_servicio_centavos');
    expect(await funciones()).toEqual([2]);

    const id = await pagoTarjeta();
    const antes = await fila(id);
    const ticketsAntes = (await db.query('SELECT count(*)::int AS n FROM tickets')).rows[0].n;
    await migracion.up(qr());
    await migracion.up(qr());

    const despues = await fila(id);
    // Las columnas de la F2 no cambian; las nuevas quedan en tarjeta, sin cargo, sin referencia y sin desglose.
    expect(Object.fromEntries(Object.entries(despues).filter(([k]) => !NUEVAS.includes(k)))).toEqual(antes);
    expect(Object.fromEntries(NUEVAS.map((k) => [k, despues[k]]))).toEqual({
      medio: 'tarjeta', spei_clabe: null, spei_banco: null, spei_referencia: null, spei_convenio: null, cargo_servicio_centavos: 0, desglose: null,
    });
    expect((await db.query('SELECT count(*)::int AS n, count(*) FILTER (WHERE cargo_servicio_centavos = 0)::int AS sin FROM tickets')).rows[0]).toEqual({ n: ticketsAntes, sin: ticketsAntes });
    // N3: la de dos argumentos sigue, como envoltura (la api anterior durante el rollout).
    expect(await funciones()).toEqual([2, 3]);
    expect((await db.query('SELECT count(*)::int AS n FROM pagos_por_conciliar(2, 48)')).rows[0].n).toBe((await db.query('SELECT count(*)::int AS n FROM pagos_por_conciliar(2, 48, 96)')).rows[0].n);
    // FORCE sigue en las dos tablas (el `down` lo quita y lo regresa).
    expect((await db.query("SELECT relname FROM pg_class WHERE relname IN ('pagos_en_linea', 'tickets') AND NOT relforcerowsecurity")).rows).toEqual([]);

    // GRANT por columnas: la app fija la referencia (con el cargo) y nada más de lo nuevo; keyloop_acceso lee el medio para el barrido.
    const col = async (rol: string, c: string, priv: string) => (await db.query('SELECT has_column_privilege($1, $2, $3, $4) AS x', [rol, 'pagos_en_linea', c, priv])).rows[0].x as boolean;
    for (const c of ['spei_clabe', 'spei_banco', 'spei_referencia', 'spei_convenio']) expect([c, await col('keyloop_app', c, 'UPDATE')]).toEqual([c, true]);
    for (const c of ['medio', 'cargo_servicio_centavos', 'desglose']) expect([c, await col('keyloop_app', c, 'UPDATE')]).toEqual([c, false]);
    expect(await col('keyloop_acceso', 'medio', 'SELECT')).toBe(true);

    // Lo congelado: el medio, el cargo y el desglose no cambian (trigger, también para el superusuario).
    for (const set of ["medio = 'spei'", 'cargo_servicio_centavos = 600', "desglose = '{}'::jsonb"]) {
      expect([set, await codigo(db.query(`UPDATE pagos_en_linea SET ${set} WHERE id = $1`, [id]))]).toEqual([set, ['42501', null]]);
    }
    // CHECKs: medio válido, la referencia solo en SPEI, cargo no negativo; en tickets, el cargo solo en `en_linea`.
    const otro = (cols: string, vals: string) =>
      db.query(
        `INSERT INTO pagos_en_linea (empresa_id, privada_id, titular_id, creado_por_cuenta, llave, borrador, total_centavos, periodo, expira_en, ${cols})
         VALUES ($1, $2, $3, $4, $5, '{}', 100, '2027-01-01', now(), ${vals})`,
        [empresas.innovaccess, privadas.norte, titulares.ana, randomUUID(), `k-${randomUUID()}`],
      );
    expect(await codigo(otro('medio', "'paypal'"))).toEqual(['23514', 'pagos_en_linea_medio_ck']);
    expect(await codigo(otro('medio, spei_clabe', "'tarjeta', '646180109400000001'"))).toEqual(['23514', 'pagos_en_linea_spei_ck']);
    expect(await codigo(otro('medio, cargo_servicio_centavos', "'spei', -1"))).toEqual(['23514', 'pagos_en_linea_cargo_servicio_ck']);
    // N2: el cargo solo con SPEI.
    expect(await codigo(otro('medio, cargo_servicio_centavos', "'tarjeta', 600"))).toEqual(['23514', 'pagos_en_linea_cargo_servicio_ck']);
    const ticket = (cargo: number) =>
      db.query(
        `INSERT INTO tickets (empresa_id, privada_id, folio, estado, titular_id, cajero_id, autor_sistema, tarifa_id, metodo, subtotal_centavos, extras_centavos, base_iva_centavos, iva_centavos, total_centavos, idempotency_key, cargo_servicio_centavos)
         SELECT $1, $2, 990001, 'vigente', $3, NULL, 'pasarela', t.id, 'en_linea', 9000, 0, 9000, 0, 9000, 'en_linea:prueba-025', $4 FROM tarifas t WHERE t.privada_id = $2 LIMIT 1`,
        [empresas.innovaccess, privadas.norte, titulares.ana, cargo],
      );
    expect(await codigo(ticket(-1))).toEqual(['23514', 'tickets_cargo_servicio_ck']);
    // N1: un ticket de la caja (efectivo, con cajero; los demás CHECKs se cumplen) no puede llevar el cargo.
    const efectivo = db.query(
      `INSERT INTO tickets (empresa_id, privada_id, folio, estado, titular_id, cajero_id, autor_sistema, tarifa_id, metodo, subtotal_centavos, extras_centavos, base_iva_centavos, iva_centavos, total_centavos, idempotency_key, cargo_servicio_centavos)
       SELECT $1, $2, 990002, 'vigente', $3, (SELECT u.id FROM usuarios u WHERE u.empresa_id = $1 ORDER BY u.id LIMIT 1), NULL, t.id, 'efectivo', 9000, 0, 9000, 0, 9000, 'caja:prueba-025', 600
         FROM tarifas t WHERE t.privada_id = $2 LIMIT 1`,
      [empresas.innovaccess, privadas.norte, titulares.ana],
    );
    expect(await codigo(efectivo)).toEqual(['23514', 'tickets_cargo_servicio_ck']);
    // Un ticket en línea sí lo lleva (se revierte); el CHECK lo limita a `en_linea`.
    await db.query('BEGIN');
    expect((await ticket(600)).rowCount).toBe(1);
    await db.query('ROLLBACK');
    const [{ d }] = (await db.query("SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conname = 'tickets_cargo_servicio_ck'")).rows;
    expect(d).toMatch(/cargo_servicio_centavos >= 0.*cargo_servicio_centavos = 0.*metodo = 'en_linea'/);
    await borrar([id]);
  });

  it('down con un pago SPEI falla con 55000 y no cambia nada', async () => {
    const [{ id }] = (await db.query(
      `INSERT INTO pagos_en_linea (empresa_id, privada_id, titular_id, creado_por_cuenta, llave, borrador, total_centavos, periodo, expira_en, medio, cargo_servicio_centavos)
       VALUES ($1, $2, $3, $4, $5, '{}', 36000, '2027-01-01', now(), 'spei', 600) RETURNING id`,
      [empresas.innovaccess, privadas.norte, titulares.ana, randomUUID(), `k-${randomUUID()}`],
    )).rows;
    const antes = [await columnas('pagos_en_linea'), await columnas('tickets'), await funciones()];
    expect(await codigo(migracion.down(qr()))).toEqual(['55000', null]);
    expect([await columnas('pagos_en_linea'), await columnas('tickets'), await funciones()]).toEqual(antes);
    expect((await db.query("SELECT relname FROM pg_class WHERE relname IN ('pagos_en_linea', 'tickets') AND NOT relforcerowsecurity")).rows).toEqual([]);
    await borrar([id]);
  });
});
