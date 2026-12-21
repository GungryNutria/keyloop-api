import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import type { QueryRunner } from 'typeorm';
import { DevolucionManual1797277800000 } from '../src/db/migraciones/1797277800000-devolucion-manual';
import { baseAislada, idsF1 } from './arnes';

/**
 * Migración `1797277800000-devolucion-manual` (spec 025, T-3). `up`/`down` corren como el dueño (`keyloop_owner`, sin BYPASSRLS), igual que
 * las migraciones reales: con FORCE el dueño no ve filas, así que el relleno de `recibido_centavos` y el `down` deben quitarlo ellos mismos.
 * El superusuario solo siembra y lee.
 */
describe('migración devolución manual de SPEI (spec 025, T-3)', () => {
  let base: Awaited<ReturnType<typeof baseAislada>>;
  let db: Client;
  let owner: Client;
  const qr = () => ({ query: (sql: string, params?: unknown[]) => owner.query(sql, params).then((r) => r.rows) }) as unknown as QueryRunner;
  const migracion = new DevolucionManual1797277800000();
  const { empresas, privadas, titulares, usuarios } = idsF1();
  const PAGO = ['recibido_centavos', 'clave_rastreo', 'devuelto_por'];
  const DEV = ['forma', 'clave_rastreo', 'registrada_por'];

  const columnas = async (t: string, cuales: string[]) =>
    (await db.query('SELECT column_name AS c FROM information_schema.columns WHERE table_name = $1 AND column_name = ANY($2) ORDER BY 1', [t, cuales])).rows.map((r: { c: string }) => r.c) as string[];
  const porHacer = async () => (await db.query("SELECT prosrc FROM pg_proc WHERE proname = 'pagos_devoluciones_por_hacer'")).rows[0].prosrc as string;
  const tipoCk = async () => (await db.query("SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conname = 'pagos_en_linea_alertas_tipo_ck'")).rows[0].d as string;
  const codigo = (p: Promise<unknown>) => p.then(() => null, (x: { code?: string; constraint?: string }) => [x.code, x.constraint ?? null]);
  const pago = async (medio: 'tarjeta' | 'spei') =>
    (await db.query(
      `INSERT INTO pagos_en_linea (empresa_id, privada_id, titular_id, creado_por_cuenta, llave, borrador, total_centavos, periodo, expira_en, medio, cargo_servicio_centavos, estado, motivo, cargo_id)
       VALUES ($1, $2, $3, $4, $5, '{}', 36000, '2027-01-01', now(), $6, $7, 'por_reembolsar', 'MONTO_DISTINTO', $8) RETURNING id`,
      [empresas.innovaccess, privadas.norte, titulares.ana, randomUUID(), `k-${randomUUID()}`, medio, medio === 'spei' ? 600 : 0, `tr${randomUUID().slice(0, 8)}`],
    )).rows[0].id as string;
  const alerta = (pagoId: string, tipo: string, detalle: object) =>
    db.query('INSERT INTO pagos_en_linea_alertas (empresa_id, privada_id, pago_id, tipo, detalle) VALUES ($1, $2, $3, $4, $5)', [empresas.innovaccess, privadas.norte, pagoId, tipo, JSON.stringify(detalle)]);
  const recibido = async (id: string) => (await db.query('SELECT recibido_centavos::int AS r FROM pagos_en_linea WHERE id = $1', [id])).rows[0].r as number | null;
  // Sembrados ya `por_reembolsar` (no abiertos: `pagos_en_linea_abierto_titular_uq` admite uno solo por titular).
  /** Borra lo sembrado: los triggers impiden DELETE, también al superusuario; con `replica` no corren. */
  const borrar = async (ids: string[]) => {
    await db.query('BEGIN');
    await db.query('SET LOCAL session_replication_role = replica');
    await db.query('DELETE FROM pagos_en_linea_alertas WHERE pago_id = ANY($1::uuid[])', [ids]);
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

  it('down sin datos quita lo de la T-3; up (dos veces) rellena lo que llegó de los SPEI con monto distinto y deja los GRANT y los CHECKs', async () => {
    await migracion.down(qr());
    expect([await columnas('pagos_en_linea', PAGO), await columnas('pagos_en_linea_devoluciones', DEV)]).toEqual([[], []]);
    expect(await tipoCk()).not.toContain('DEVOLUCION_MANUAL');
    expect(await porHacer()).not.toContain('forma');

    const spei = await pago('spei');
    const tarjeta = await pago('tarjeta');
    const sinMonto = await pago('spei');
    await alerta(spei, 'MONTO_DISTINTO', { medio: 'spei', cobradoCentavos: 50_000 });
    await alerta(tarjeta, 'MONTO_DISTINTO', { medio: 'tarjeta', cobradoCentavos: 1_000 });
    await alerta(sinMonto, 'CARGO_DISTINTO', { medio: 'spei', cobradoCentavos: null });
    await migracion.up(qr());
    await migracion.up(qr());

    expect([await columnas('pagos_en_linea', PAGO), await columnas('pagos_en_linea_devoluciones', DEV)]).toEqual([['clave_rastreo', 'devuelto_por', 'recibido_centavos'], ['clave_rastreo', 'forma', 'registrada_por']]);
    // Solo los SPEI con un monto válido en su alerta (la tarjeta la devuelve Openpay).
    expect([await recibido(spei), await recibido(tarjeta), await recibido(sinMonto)]).toEqual([50_000, null, null]);
    expect(await tipoCk()).toContain('DEVOLUCION_MANUAL');
    expect(await porHacer()).toContain("d.forma = 'openpay'");
    // FORCE sigue en las tres tablas (el relleno y el `down` lo quitan y lo regresan).
    expect((await db.query("SELECT relname FROM pg_class WHERE relname IN ('pagos_en_linea', 'pagos_en_linea_devoluciones', 'pagos_en_linea_alertas') AND NOT relforcerowsecurity")).rows).toEqual([]);

    const col = async (rol: string, t: string, c: string, priv: string) => (await db.query('SELECT has_column_privilege($1, $2, $3, $4) AS x', [rol, t, c, priv])).rows[0].x as boolean;
    for (const c of PAGO) expect([c, await col('keyloop_app', 'pagos_en_linea', c, 'UPDATE')]).toEqual([c, true]);
    for (const c of ['clave_rastreo', 'registrada_por']) expect([c, await col('keyloop_app', 'pagos_en_linea_devoluciones', c, 'UPDATE')]).toEqual([c, true]);
    expect([await col('keyloop_app', 'pagos_en_linea_devoluciones', 'forma', 'UPDATE'), await col('keyloop_acceso', 'pagos_en_linea_devoluciones', 'forma', 'SELECT')]).toEqual([false, true]);

    // Lo que llegó se fija una vez (trigger, también para el superusuario); la clave solo en un SPEI reembolsado, alfanumérica.
    expect(await codigo(db.query('UPDATE pagos_en_linea SET recibido_centavos = 1 WHERE id = $1', [spei]))).toEqual(['42501', null]);
    expect(await codigo(db.query("UPDATE pagos_en_linea SET clave_rastreo = 'ABC1', devuelto_por = $2 WHERE id = $1", [spei, usuarios['super.norte']]))).toEqual(['23514', 'pagos_en_linea_clave_rastreo_ck']);
    expect(await codigo(db.query("UPDATE pagos_en_linea SET estado = 'reembolsado', clave_rastreo = 'ABC-1', devuelto_por = $2 WHERE id = $1", [spei, usuarios['super.norte']]))).toEqual(['23514', 'pagos_en_linea_clave_rastreo_ck']);
    expect(await codigo(db.query("UPDATE pagos_en_linea SET estado = 'reembolsado', clave_rastreo = 'ABC1' WHERE id = $1", [spei]))).toEqual(['23514', 'pagos_en_linea_devuelto_por_ck']);
    expect(await codigo(db.query("UPDATE pagos_en_linea SET estado = 'reembolsado', clave_rastreo = 'ABC1', devuelto_por = $2 WHERE id = $1", [tarjeta, usuarios['super.norte']]))).toEqual(['23514', 'pagos_en_linea_clave_rastreo_ck']);
    await borrar([spei, tarjeta, sinMonto]);
  });

  it('down con una alerta DEVOLUCION_MANUAL falla con 55000 y no cambia nada', async () => {
    const spei = await pago('spei');
    await alerta(spei, 'DEVOLUCION_MANUAL', { aDevolverCentavos: 36_600 });
    const antes = [await columnas('pagos_en_linea', PAGO), await columnas('pagos_en_linea_devoluciones', DEV), await tipoCk(), await porHacer()];
    expect(await codigo(migracion.down(qr()))).toEqual(['55000', null]);
    expect([await columnas('pagos_en_linea', PAGO), await columnas('pagos_en_linea_devoluciones', DEV), await tipoCk(), await porHacer()]).toEqual(antes);
    expect((await db.query("SELECT relname FROM pg_class WHERE relname IN ('pagos_en_linea', 'pagos_en_linea_devoluciones', 'pagos_en_linea_alertas') AND NOT relforcerowsecurity")).rows).toEqual([]);
    await borrar([spei]);
  });
});
