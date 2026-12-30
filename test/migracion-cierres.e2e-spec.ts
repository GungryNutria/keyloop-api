import { Client } from 'pg';
import type { QueryRunner } from 'typeorm';
import { CierresCaja1797275400000 } from '../src/db/migraciones/1797275400000-cierres-caja';
import { CorregirCortes1797281100000 } from '../src/db/migraciones/1797281100000-corregir-cortes';
import { escenarioHttp } from './arnes';

/**
 * Spec 011, AC-1: `down`/`up` de la migración de cierres (como el dueño, igual que `migracion-gastos`); `down` se niega si ya hay cierres;
 * y la consulta del día usa el índice `tickets_creado` (D-9, con `enable_seqscan = off`: con pocas filas el planificador preferiría
 * recorrer la tabla, y lo que se prueba es que el índice sirve a la consulta).
 */
describe('migración cierres de caja (spec 011)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  let owner: Client;
  const qr = () => ({ query: (sql: string) => owner.query(sql) }) as unknown as QueryRunner;
  const existe = async (): Promise<boolean> => (await owner.query("SELECT to_regclass('public.cierres_caja') IS NOT NULL AS x")).rows[0].x;
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo']);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
    owner = new Client({ connectionString: e.base.urlOwner });
    await owner.connect();
  });
  afterAll(async () => {
    await owner.end();
    await db.end();
    await e.cerrar();
  });

  it('AC-1: la consulta del día local usa tickets_creado (EXPLAIN con enable_seqscan = off)', async () => {
    await db.query('BEGIN');
    try {
      await db.query('SET LOCAL enable_seqscan = off');
      // La misma forma que `ticketsVigentesDelDia` (src/modulos/cierres/movimientos.ts): límites del día con la zona.
      const plan = (await db.query(
        `EXPLAIN SELECT id, folio, metodo, total_centavos FROM tickets
         WHERE privada_id = $1 AND estado = 'vigente'
           AND creado_en >= (CAST($2 AS date)::timestamp AT TIME ZONE $3) AND creado_en < ((CAST($2 AS date) + 1)::timestamp AT TIME ZONE $3)`,
        [e.ids.privadas.norte, '2026-12-05', 'America/Monterrey'],
      )).rows.map((x) => x['QUERY PLAN'] as string).join('\n');
      expect(plan).toContain('tickets_creado');
    } finally {
      await db.query('ROLLBACK');
    }
  });

  it('AC-1: sin cierres, down quita tabla, índice, columna y tipo; up los regresa con RLS, políticas y GRANT sin DELETE', async () => {
    const migracion = new CierresCaja1797275400000();
    const indice = async () => (await owner.query("SELECT to_regclass('public.tickets_creado') IS NOT NULL AS x")).rows[0].x;
    await owner.query('BEGIN');
    try {
      await new CorregirCortes1797281100000().down(qr()); // spec 057: su tabla referencia los cierres
      await migracion.down(qr());
      expect([await existe(), await indice()]).toEqual([false, false]);
      expect((await owner.query("SELECT count(*)::int AS n FROM information_schema.columns WHERE table_name = 'solicitudes' AND column_name = 'cierre_id'")).rows[0].n).toBe(0);
      await migracion.up(qr());
      expect([await existe(), await indice()]).toEqual([true, true]);
      const politicas = (await owner.query("SELECT policyname FROM pg_policies WHERE tablename = 'cierres_caja' ORDER BY policyname")).rows.map((x) => x.policyname);
      expect(politicas).toEqual(['aislamiento', 'residente_delete', 'residente_insert', 'residente_select', 'residente_update']);
      const rls = (await owner.query("SELECT relrowsecurity AS en, relforcerowsecurity AS forzada, has_table_privilege('keyloop_app', 'cierres_caja', 'DELETE') AS borra FROM pg_class WHERE relname = 'cierres_caja'")).rows[0];
      expect(rls).toEqual({ en: true, forzada: true, borra: false });
    } finally {
      await owner.query('ROLLBACK');
    }
  });

  it('AC-1: con un cierre, down falla y no borra nada', async () => {
    await db.query(
      `INSERT INTO cierres_caja (empresa_id, privada_id, fecha, saldo_inicial_centavos, efectivo_cobrado_centavos, gastos_efectivo_centavos, esperado_centavos,
         contado_centavos, diferencia_centavos, retiro_banco_centavos, saldo_calculado_centavos, saldo_a_continuar_centavos, cerrado_por, resumen)
       VALUES ($1, $2, '2026-11-01', 0, 0, 0, 0, 0, 0, 0, 0, 0, $3, '{"version": 1}')`,
      [e.ids.empresas.innovaccess, e.ids.privadas.norte, e.ids.usuarios['admin.demo']],
    );
    await owner.query('BEGIN');
    try {
      await expect(new CierresCaja1797275400000().down(qr())).rejects.toMatchObject({ code: '55000' });
    } finally {
      await owner.query('ROLLBACK');
    }
    expect((await db.query('SELECT count(*)::int AS n FROM cierres_caja')).rows[0].n).toBe(1);
    expect(await existe()).toBe(true);
  });
});
