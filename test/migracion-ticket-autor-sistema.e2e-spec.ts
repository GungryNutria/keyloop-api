import { Client } from 'pg';
import type { QueryRunner } from 'typeorm';
import { TicketAutorSistema1797276800000 } from '../src/db/migraciones/1797276800000-ticket-autor-sistema';
import { PagosEnLinea1797276900000 } from '../src/db/migraciones/1797276900000-pagos-en-linea';
import { PagosTerminos1797277200000 } from '../src/db/migraciones/1797277200000-pagos-terminos';
import { PagosAlertas1797277300000 } from '../src/db/migraciones/1797277300000-pagos-alertas';
import { DevolucionesEnLinea1797277400000 } from '../src/db/migraciones/1797277400000-devoluciones-en-linea';
import { PagosSpei1797277600000 } from '../src/db/migraciones/1797277600000-pagos-spei';
import { DevolucionManual1797277800000 } from '../src/db/migraciones/1797277800000-devolucion-manual';
import { baseAislada, idsF1 } from './arnes';

/**
 * Migración `1797276800000-ticket-autor-sistema` (spec 020 F2, T-1): con un ticket `en_linea` o una bitácora de la pasarela, `down` falla
 * con 55000 y no cambia nada (no inventa un cajero ni otro autor); sin ellos, `down` y `up` regresan al mismo esquema. Corre con el dueño
 * (`keyloop_owner`) en una transacción que siempre se revierte, como `migrar.js`.
 */
describe('migración ticket con autor de sistema (spec 020 F2, T-1)', () => {
  let base: Awaited<ReturnType<typeof baseAislada>>;
  let db: Client;
  const qr = () => ({ query: (sql: string, params?: unknown[]) => db.query(sql, params).then((r) => r.rows) }) as unknown as QueryRunner;
  const migracion = new TicketAutorSistema1797276800000();
  /** La T-2 (`1797276900000-pagos-en-linea`) pone políticas sobre `autor_sistema`: se revierte antes, dentro de la misma transacción. */
  const siguiente = new PagosEnLinea1797276900000();
  /** T-2b: su política usa `app_es_pasarela()`, que borra el `down` de la T-2: se revierte antes que ella. */
  const terminos = new PagosTerminos1797277200000();
  /** T-4: su trigger usa `tickets.autor_sistema` y sus alertas apuntan a `pagos_en_linea`: se revierte antes que todas. */
  const alertas = new PagosAlertas1797277300000();
  /** T-0 019: las devoluciones a la tarjeta apuntan a `pagos_en_linea` y usan `app_es_pasarela()`: se revierten antes que la T-4. */
  const devoluciones = new DevolucionesEnLinea1797277400000();
  /** Spec 025: el medio, la referencia y el cargo por servicio viven en `pagos_en_linea` y `tickets`: se revierte antes que todas. */
  const spei = new PagosSpei1797277600000();
  /** Spec 025, T-3: la devolución manual usa el `medio` de `pagos_en_linea` y extiende sus devoluciones y alertas: se revierte antes que SPEI. */
  const manual = new DevolucionManual1797277800000();
  const { empresas, privadas, titulares } = idsF1();

  const estado = async () => ({
    checks: (await db.query(
      "SELECT conname AS c, pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE connamespace = 'public'::regnamespace AND (conname LIKE 'tickets\\_%\\_ck' OR conname = 'bitacora_autor_sistema_ck') ORDER BY 1",
    )).rows,
    columnas: (await db.query("SELECT column_name AS c, is_nullable AS n FROM information_schema.columns WHERE table_name = 'tickets' AND column_name IN ('cajero_id', 'autor_sistema') ORDER BY 1")).rows,
    tickets: (await db.query("SELECT count(*)::int AS n FROM tickets WHERE metodo = 'en_linea'")).rows[0].n as number,
    bitacora: (await db.query("SELECT count(*)::int AS n FROM bitacora WHERE autor_sistema = 'pasarela'")).rows[0].n as number,
  });
  /**
   * Con FORCE el dueño no ve ni escribe filas (no tiene política): para sembrar y contar se quita dentro de la transacción (que siempre se
   * revierte), y se regresa antes del `down`, que debe quitarlo él mismo para ver los datos.
   */
  const force = async (on: boolean) => {
    for (const t of ['tickets', 'bitacora', 'tarifas']) await db.query(`ALTER TABLE ${t} ${on ? '' : 'NO '}FORCE ROW LEVEL SECURITY`);
  };
  const ticketEnLinea = () => db.query(
    `INSERT INTO tickets (empresa_id, privada_id, folio, estado, titular_id, cajero_id, autor_sistema, tarifa_id, metodo, subtotal_centavos, extras_centavos, base_iva_centavos, iva_centavos, total_centavos, idempotency_key)
     SELECT $1, $2, 990001, 'vigente', $3, NULL, 'pasarela', t.id, 'en_linea', 9000, 0, 9000, 0, 9000, 'en_linea:prueba' FROM tarifas t WHERE t.privada_id = $2 LIMIT 1`,
    [empresas.innovaccess, privadas.norte, titulares.ana],
  );
  const bitacoraPasarela = () => db.query(
    "INSERT INTO bitacora (empresa_id, privada_id, usuario_id, autor_sistema, entidad, entidad_id, accion) VALUES ($1, $2, NULL, 'pasarela', 'ticket', 'x', 'crear')",
    [empresas.innovaccess, privadas.norte],
  );
  /** Siembra, intenta `down` en un savepoint y devuelve el error y el estado después de revertir solo el `down`. */
  const downCon = async (sembrar: () => Promise<unknown>) => {
    await db.query('BEGIN');
    try {
      await manual.down(qr());
      await spei.down(qr());
      await devoluciones.down(qr());
      await alertas.down(qr());
      await terminos.down(qr());
      await siguiente.down(qr());
      await force(false);
      await sembrar();
      const antes = await estado();
      await force(true);
      await db.query('SAVEPOINT down');
      const error = await migracion.down(qr()).then(() => null, (x: { code?: string }) => x);
      await db.query('ROLLBACK TO SAVEPOINT down');
      await force(false);
      return { error, antes, despues: await estado() };
    } finally {
      await db.query('ROLLBACK');
    }
  };

  beforeAll(async () => {
    base = await baseAislada();
    db = new Client({ connectionString: base.urlOwner });
    await db.connect();
  });
  afterAll(async () => {
    await db?.end();
    await base?.destruir();
  });

  it.each([
    ['un ticket en_linea', ticketEnLinea],
    ['una bitácora de la pasarela', bitacoraPasarela],
  ])('R1: con %s, down falla con 55000 y nada cambia', async (_, sembrar) => {
    const { error, antes, despues } = await downCon(sembrar);
    expect(error).toMatchObject({ code: '55000' });
    expect(antes.tickets + antes.bitacora).toBe(1);
    expect(despues).toEqual(antes);
    expect(antes.columnas).toEqual([{ c: 'autor_sistema', n: 'YES' }, { c: 'cajero_id', n: 'YES' }]);
    expect(antes.checks.map((x: { c: string }) => x.c)).toEqual(expect.arrayContaining(['tickets_autor_ck', 'tickets_en_linea_ck', 'tickets_autor_sistema_ck']));
  });

  it('sin datos de la pasarela, down regresa al esquema anterior y up lo deja igual que antes (idempotente)', async () => {
    await db.query('BEGIN');
    try {
      await manual.down(qr());
      await spei.down(qr());
      await devoluciones.down(qr());
      await alertas.down(qr());
      await terminos.down(qr());
      await siguiente.down(qr());
      await migracion.up(qr()); // la 045 (G6) agrega el autor `documentos`: se parte de lo que deja esta migración
      const antes = await estado();
      await migracion.down(qr());
      const abajo = await estado();
      expect(abajo.columnas).toEqual([{ c: 'cajero_id', n: 'NO' }]);
      expect(abajo.checks.map((x: { c: string }) => x.c)).not.toContain('tickets_autor_ck');
      expect(abajo.checks.find((x: { c: string }) => x.c === 'bitacora_autor_sistema_ck')?.d).not.toContain('pasarela');
      await migracion.up(qr());
      await migracion.up(qr());
      expect(await estado()).toEqual(antes);
    } finally {
      await db.query('ROLLBACK');
    }
  });
});
