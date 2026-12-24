import { Client } from 'pg';
import type { QueryRunner } from 'typeorm';
import { SolicitudSuspension1797276000000 } from '../src/db/migraciones/1797276000000-solicitud-suspension';
import { escenarioHttp } from './arnes';

/**
 * Spec 019 (T-0 complementario): la migración de la solicitud de suspensión es idempotente, sus CHECKs e índices hacen lo que dicen,
 * `reembolsos` nace con RLS completa y sin DELETE ni UPDATE, y `down` es simétrico (up → down → up) y se niega si perdería datos.
 */
describe('migración solicitud de suspensión (spec 019, T-0 complementario)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  const qr = () => ({ query: (sql: string, params?: unknown[]) => db.query(sql, params) }) as unknown as QueryRunner;
  const migracion = new SolicitudSuspension1797276000000();
  let empresa = '';
  let norte = '';
  let caja = '';
  let admin = '';

  const estructura = async () => {
    const columnas = (await db.query(
      "SELECT table_name || '.' || column_name AS c FROM information_schema.columns WHERE (table_name, column_name) IN (('solicitudes', 'unidad_id'), ('cierres_caja', 'reembolsos_efectivo_centavos')) ORDER BY 1",
    )).rows.map((f: { c: string }) => f.c);
    const indices = Number((await db.query("SELECT count(*) AS n FROM pg_indexes WHERE indexname IN ('solicitudes_suspension_tag_pendiente_uq', 'solicitudes_suspension_unidad_pendiente_uq')")).rows[0].n);
    const tabla = (await db.query(
      `SELECT c.relrowsecurity AS en, c.relforcerowsecurity AS forzada, (SELECT count(*)::int FROM pg_policies p WHERE p.tablename = 'reembolsos' AND p.policyname <> 'dos_personas_insert') AS politicas,
         (SELECT count(*)::int FROM pg_policies p WHERE p.tablename = 'reembolsos' AND p.permissive = 'RESTRICTIVE' AND p.policyname <> 'dos_personas_insert') AS restrictivas,
         has_table_privilege('keyloop_app', 'reembolsos', 'SELECT') AS lee, has_table_privilege('keyloop_app', 'reembolsos', 'INSERT') AS inserta,
         has_table_privilege('keyloop_app', 'reembolsos', 'UPDATE') AS edita, has_table_privilege('keyloop_app', 'reembolsos', 'DELETE') AS borra
       FROM pg_class c WHERE c.relname = 'reembolsos'`,
    )).rows[0] ?? null;
    const forzadas = (await db.query("SELECT relname, relforcerowsecurity AS f FROM pg_class WHERE relname IN ('solicitudes', 'cierres_caja') ORDER BY relname")).rows;
    return { columnas, indices, tabla, forzadas };
  };
  const COMPLETA = {
    columnas: ['cierres_caja.reembolsos_efectivo_centavos', 'solicitudes.unidad_id'],
    indices: 2,
    tabla: { en: true, forzada: true, politicas: 5, restrictivas: 4, lee: true, inserta: true, edita: false, borra: false },
    forzadas: [{ relname: 'cierres_caja', f: true }, { relname: 'solicitudes', f: true }],
  };
  const VACIA = { columnas: [], indices: 0, tabla: null, forzadas: COMPLETA.forzadas };
  const solicitud = (tag: string | null, unidad: string | null, extra = '') =>
    db.query(`INSERT INTO solicitudes (empresa_id, privada_id, tipo, tag_id, unidad_id, motivo, solicitada_por${extra ? ', ticket_id' : ''}) VALUES ($1, $2, 'suspension', $3, $4, 'x', $5${extra ? `, ${extra}` : ''}) RETURNING id`, [empresa, norte, tag, unidad, caja]);
  const cierre = (fecha: string, reembolsos: number, version: number) =>
    db.query(
      `INSERT INTO cierres_caja (empresa_id, privada_id, fecha, saldo_inicial_centavos, efectivo_cobrado_centavos, gastos_efectivo_centavos, reembolsos_efectivo_centavos, esperado_centavos,
         contado_centavos, diferencia_centavos, retiro_banco_centavos, saldo_calculado_centavos, saldo_a_continuar_centavos, cerrado_por, resumen)
       VALUES ($1, $2, $3, 1000, 0, 0, $4::bigint, 1000 - $4::bigint, 1000 - $4::bigint, 0, 0, 1000 - $4::bigint, 1000 - $4::bigint, $5, jsonb_build_object('version', $6::int))`,
      [empresa, norte, fecha, reembolsos, admin, version],
    );

  beforeAll(async () => {
    e = await escenarioHttp([]);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
    empresa = e.ids.empresas.innovaccess;
    norte = e.ids.privadas.norte;
    caja = e.ids.usuarios['caja.norte'];
    admin = e.ids.usuarios['admin.demo'];
  });
  afterAll(async () => {
    await db.end();
    await e.cerrar();
  });

  it('up deja columnas, índices, tabla con RLS completa y GRANT de solo SELECT e INSERT; up otra vez no falla', async () => {
    expect(await estructura()).toEqual(COMPLETA);
    await migracion.up(qr());
    expect(await estructura()).toEqual(COMPLETA);
  });

  it('CHECK por tipo: una suspensión lleva exactamente uno de TAG o casa, sin ticket; a lo más una pendiente por TAG y por casa', async () => {
    const tag = e.ids.tags['norte:10000001'];
    const casa = (await db.query("SELECT id FROM unidades WHERE clave = 'UNO-A-101'")).rows[0].id as string;
    await expect(solicitud(null, null)).rejects.toMatchObject({ code: '23514', constraint: 'solicitudes_suspension_ck' });
    await expect(solicitud(tag, casa)).rejects.toMatchObject({ code: '23514', constraint: 'solicitudes_suspension_ck' });
    await expect(solicitud(tag, null, 'gen_random_uuid()')).rejects.toMatchObject({ code: '23514', constraint: 'solicitudes_suspension_ck' });
    await expect(db.query("INSERT INTO solicitudes (empresa_id, privada_id, tipo, unidad_id, motivo, solicitada_por) VALUES ($1, $2, 'anulacion', $3, 'x', $4)", [empresa, norte, casa, caja]))
      .rejects.toMatchObject({ code: '23514', constraint: 'solicitudes_suspension_ck' });
    const uno = (await solicitud(tag, null)).rows[0].id as string;
    await expect(solicitud(tag, null)).rejects.toMatchObject({ code: '23505', constraint: 'solicitudes_suspension_tag_pendiente_uq' });
    await solicitud(null, casa);
    await expect(solicitud(null, casa)).rejects.toMatchObject({ code: '23505', constraint: 'solicitudes_suspension_unidad_pendiente_uq' });
    // Resuelta ya no cuenta como pendiente.
    await db.query("UPDATE solicitudes SET estado = 'rechazada', resuelta_por = $2, resuelta_en = now(), motivo_rechazo = 'x' WHERE id = $1", [uno, admin]);
    await solicitud(tag, null);
  });

  it('reembolsos: monto > 0 y ≤ sugerido, método, tickets y uno de TAG o casa; cierres: esperado resta los reembolsos y resumen v1 o v2', async () => {
    const tag = e.ids.tags['norte:10000001'];
    const sol = (await db.query("SELECT id FROM solicitudes WHERE tipo = 'suspension' AND tag_id = $1 AND estado = 'pendiente'", [tag])).rows[0].id as string;
    const reembolso = (cambios: Record<string, unknown> = {}) => {
      const v = { monto: 100, sugerido: 100, metodo: 'efectivo', tickets: '{00000000-0000-4000-8000-000000000001}', tag, unidad: null, solicito: caja, autorizo: admin, ...cambios };
      return db.query(
        `INSERT INTO reembolsos (empresa_id, privada_id, solicitud_id, tag_id, unidad_id, monto_centavos, sugerido_centavos, metodo, ticket_ids, desde_mes, hasta_mes, meses, solicitado_por, autorizo_por)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::uuid[], '2027-01-01', '2027-02-01', 2, $10, $11)`,
        [empresa, norte, sol, v.tag, v.unidad, v.monto, v.sugerido, v.metodo, v.tickets, v.solicito, v.autorizo],
      );
    };
    await expect(reembolso({ monto: 0 })).rejects.toMatchObject({ constraint: 'reembolsos_monto_ck' });
    await expect(reembolso({ monto: 101 })).rejects.toMatchObject({ constraint: 'reembolsos_monto_ck' });
    await expect(reembolso({ metodo: 'tarjeta' })).rejects.toMatchObject({ constraint: 'reembolsos_metodo_ck' });
    await expect(reembolso({ tickets: '{}' })).rejects.toMatchObject({ constraint: 'reembolsos_tickets_ck' });
    await expect(reembolso({ tag: null })).rejects.toMatchObject({ constraint: 'reembolsos_objetivo_ck' });
    // (Las políticas se cuentan sin `dos_personas_insert`: es de la 035 y este ciclo up/down de la 019 recrea la tabla sin ella.)
    // Spec 035: la regla de dos personas ya no es un CHECK de `reembolsos` (el administrador aprueba lo que pidió): la defiende la
    // política RESTRICTIVE `dos_personas_insert` de `reembolsos` para quien no es administrador (AC-3 de `autoaprobacion-admin.e2e-spec.ts`;
    // la FK `solicitud_id` solo exige que la solicitud exista). Aquí se inserta con el superusuario, que se salta el RLS.
    await expect(reembolso({ autorizo: caja })).resolves.toBeDefined();
    await db.query('DELETE FROM reembolsos WHERE solicitud_id = $1', [sol]);
    await expect(cierre('2026-10-01', 100, 1)).resolves.toBeDefined();
    await expect(cierre('2026-10-02', 0, 2)).resolves.toBeDefined();
    await expect(cierre('2026-10-03', 0, 3)).rejects.toMatchObject({ constraint: 'cierres_caja_resumen_ck' });
    await expect(cierre('2026-10-03', -1, 1)).rejects.toMatchObject({ code: '23514' });
    await expect(db.query(
      `INSERT INTO cierres_caja (empresa_id, privada_id, fecha, saldo_inicial_centavos, efectivo_cobrado_centavos, gastos_efectivo_centavos, reembolsos_efectivo_centavos, esperado_centavos,
         contado_centavos, diferencia_centavos, retiro_banco_centavos, saldo_calculado_centavos, saldo_a_continuar_centavos, cerrado_por, resumen)
       VALUES ($1, $2, '2026-10-04', 1000, 0, 0, 100, 1000, 1000, 0, 0, 1000, 1000, $3, '{"version": 1}')`,
      [empresa, norte, admin],
    )).rejects.toMatchObject({ constraint: 'cierres_caja_esperado_ck' });
  });

  it('down se niega mientras haya solicitudes de suspensión o cierres con reembolsos (y no deja el RLS sin forzar); sin ellos, down → down → up', async () => {
    await expect(migracion.down(qr())).rejects.toMatchObject({ code: '55000' });
    expect((await estructura()).forzadas).toEqual(COMPLETA.forzadas);
    await db.query("DELETE FROM solicitudes WHERE tipo = 'suspension'");
    await expect(migracion.down(qr())).rejects.toMatchObject({ code: '55000' }); // los cierres con reembolsos (o v2)
    await db.query("DELETE FROM cierres_caja WHERE fecha IN ('2026-10-01', '2026-10-02')");
    await migracion.down(qr());
    expect(await estructura()).toEqual(VACIA);
    await migracion.down(qr()); // idempotente
    expect(await estructura()).toEqual(VACIA);
    await migracion.up(qr());
    expect(await estructura()).toEqual(COMPLETA);
  });
});
