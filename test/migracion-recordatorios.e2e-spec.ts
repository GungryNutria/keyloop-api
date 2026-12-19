import { Client } from 'pg';
import type { QueryRunner } from 'typeorm';
import { Recordatorios1797276300000 } from '../src/db/migraciones/1797276300000-recordatorios';
import { escenarioHttp } from './arnes';

/**
 * Spec 021 (T-2, AC-1): la migración de recordatorios es idempotente, deja los valores por omisión de la privada, sus CHECKs hacen lo
 * que dicen, las tres tablas nacen con RLS completa y sin DELETE, y `down` es simétrico y se niega si ya hay envíos.
 */
describe('migración recordatorios (spec 021, T-2)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  const qr = () => ({ query: (sql: string, params?: unknown[]) => db.query(sql, params) }) as unknown as QueryRunner;
  const migracion = new Recordatorios1797276300000();
  const TABLAS = ['avisos_whatsapp', 'recordatorios_corridas', 'recordatorios_envios'];
  let empresa = '';
  let norte = '';
  let maria = '';
  let caja = '';

  const estructura = async () => {
    const columnas = (await db.query(
      "SELECT column_name AS c FROM information_schema.columns WHERE table_name = 'privadas' AND column_name IN ('recordatorios_activos', 'recordatorios_hora', 'aviso_vence_dias', 'aviso_plazo_activo', 'aviso_plazo_dias') ORDER BY 1",
    )).rows.map((f: { c: string }) => f.c);
    const tablas = (await db.query(
      `SELECT c.relname AS tabla, c.relrowsecurity AS en, c.relforcerowsecurity AS forzada,
         (SELECT count(*)::int FROM pg_policies p WHERE p.tablename = c.relname) AS politicas,
         (SELECT count(*)::int FROM pg_policies p WHERE p.tablename = c.relname AND p.permissive = 'RESTRICTIVE') AS restrictivas,
         has_table_privilege('keyloop_app', c.relname, 'SELECT') AS lee, has_table_privilege('keyloop_app', c.relname, 'INSERT') AS inserta,
         has_table_privilege('keyloop_app', c.relname, 'UPDATE') AS edita, has_table_privilege('keyloop_app', c.relname, 'DELETE') AS borra
       FROM pg_class c WHERE c.relname = ANY($1) ORDER BY c.relname`,
      [TABLAS],
    )).rows;
    const [{ autor }] = (await db.query("SELECT pg_get_constraintdef(oid) AS autor FROM pg_constraint WHERE conname = 'bitacora_autor_sistema_ck'")).rows;
    const forzadas = (await db.query("SELECT relname, relforcerowsecurity AS f FROM pg_class WHERE relname IN ('bitacora', 'privadas') ORDER BY relname")).rows;
    return { columnas, tablas, recordatorios: (autor as string).includes("'recordatorios'"), forzadas };
  };
  const tabla = (t: string) => ({ tabla: t, en: true, forzada: true, politicas: 5, restrictivas: 4, lee: true, inserta: true, edita: true, borra: false });
  const COMPLETA = {
    columnas: ['aviso_plazo_activo', 'aviso_plazo_dias', 'aviso_vence_dias', 'recordatorios_activos', 'recordatorios_hora'],
    tablas: TABLAS.map(tabla),
    recordatorios: true,
    forzadas: [{ relname: 'bitacora', f: true }, { relname: 'privadas', f: true }],
  };
  const VACIA = { columnas: [], tablas: [], recordatorios: false, forzadas: COMPLETA.forzadas };

  const envio = (cambios: Record<string, unknown> = {}) => {
    const v = { tipo: 'vence', periodo: '2026-12-01', celular: '8710000001', estado: 'enviado', enviado: 'now()', intentos: 1, ...cambios };
    return db.query(
      `INSERT INTO recordatorios_envios (empresa_id, privada_id, titular_id, tipo, periodo, celular, estado, intentos, enviado_en)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, ${v.enviado === null ? 'NULL' : 'now()'})`,
      [empresa, norte, maria, v.tipo, v.periodo, v.celular, v.estado, v.intentos],
    );
  };

  beforeAll(async () => {
    e = await escenarioHttp([]);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
    empresa = e.ids.empresas.innovaccess;
    norte = e.ids.privadas.norte;
    maria = e.ids.titulares.maria;
    caja = e.ids.usuarios['caja.norte'];
  });
  afterAll(async () => {
    await db.end();
    await e.cerrar();
  });

  it('up deja columnas, tablas con RLS completa y GRANT sin DELETE, y la bitácora acepta el autor recordatorios; up otra vez no falla', async () => {
    expect(await estructura()).toEqual(COMPLETA);
    await migracion.up(qr());
    expect(await estructura()).toEqual(COMPLETA);
  });

  it('AC-1: toda privada queda con recordatorios apagados, a las 9, aviso 1 a 3 días y aviso 2 apagado a 2 días; los rangos se cumplen', async () => {
    const filas = (await db.query('SELECT DISTINCT recordatorios_activos, recordatorios_hora, aviso_vence_dias, aviso_plazo_activo, aviso_plazo_dias FROM privadas')).rows;
    expect(filas).toEqual([{ recordatorios_activos: false, recordatorios_hora: 9, aviso_vence_dias: 3, aviso_plazo_activo: false, aviso_plazo_dias: 2 }]);
    for (const [cambio, ck] of [
      ['recordatorios_hora = 5', 'privadas_recordatorios_hora_ck'], ['recordatorios_hora = 21', 'privadas_recordatorios_hora_ck'],
      ['aviso_vence_dias = 16', 'privadas_aviso_vence_dias_ck'], ['aviso_plazo_dias = -1', 'privadas_aviso_plazo_dias_ck'],
    ]) {
      await expect(db.query(`UPDATE privadas SET ${cambio} WHERE id = $1`, [norte])).rejects.toMatchObject({ code: '23514', constraint: ck });
    }
    await db.query('UPDATE privadas SET recordatorios_hora = 20, aviso_vence_dias = 0, aviso_plazo_dias = 15 WHERE id = $1', [norte]);
  });

  it('avisos_whatsapp: uno por titular, celular de 10 dígitos, origen caja o portal y el portal lleva la cuenta', async () => {
    const aviso = (celular: string, origen: string, cuenta: string | null) =>
      db.query('INSERT INTO avisos_whatsapp (empresa_id, privada_id, titular_id, celular, acepta, origen, cuenta_residente_id, actualizado_por) VALUES ($1, $2, $3, $4, true, $5, $6, $7)', [empresa, norte, maria, celular, origen, cuenta, caja]);
    await expect(aviso('871', 'caja', null)).rejects.toMatchObject({ constraint: 'avisos_whatsapp_celular_ck' });
    await expect(aviso('8710000001', 'correo', null)).rejects.toMatchObject({ constraint: 'avisos_whatsapp_origen_ck' });
    await expect(aviso('8710000001', 'portal', null)).rejects.toMatchObject({ constraint: 'avisos_whatsapp_autor_ck' });
    await expect(aviso('8710000001', 'caja', '00000000-0000-4000-8000-000000000001')).rejects.toMatchObject({ constraint: 'avisos_whatsapp_autor_ck' });
    await aviso('8710000001', 'caja', null);
    await expect(aviso('8710000001', 'caja', null)).rejects.toMatchObject({ code: '23505', constraint: 'avisos_whatsapp_pk' });
  });

  it('recordatorios_corridas: una por privada y día local; conteos no negativos', async () => {
    const corrida = (fecha: string, enviados = 0) => db.query('INSERT INTO recordatorios_corridas (empresa_id, privada_id, fecha, enviados) VALUES ($1, $2, $3, $4)', [empresa, norte, fecha, enviados]);
    await corrida('2026-12-05');
    await expect(corrida('2026-12-05')).rejects.toMatchObject({ code: '23505', constraint: 'recordatorios_corridas_privada_fecha_uq' });
    await corrida('2026-12-06');
    await db.query('INSERT INTO recordatorios_corridas (empresa_id, privada_id, fecha) VALUES ($1, $2, $3)', [empresa, e.ids.privadas.sur, '2026-12-05']);
    await expect(corrida('2026-12-07', -1)).rejects.toMatchObject({ constraint: 'recordatorios_corridas_conteos_ck' });
  });

  it('recordatorios_envios: uno por titular, periodo y tipo; tipo, periodo día 1, estado, intentos y enviado_en solo si se envió', async () => {
    await expect(envio({ tipo: 'otro' })).rejects.toMatchObject({ constraint: 'recordatorios_envios_tipo_ck' });
    await expect(envio({ periodo: '2026-12-05' })).rejects.toMatchObject({ constraint: 'recordatorios_envios_periodo_ck' });
    await expect(envio({ estado: 'perdido', enviado: null })).rejects.toMatchObject({ constraint: 'recordatorios_envios_estado_ck' });
    await expect(envio({ intentos: 0 })).rejects.toMatchObject({ constraint: 'recordatorios_envios_intentos_ck' });
    await expect(envio({ estado: 'enviado', enviado: null })).rejects.toMatchObject({ constraint: 'recordatorios_envios_enviado_ck' });
    await expect(envio({ estado: 'fallido' })).rejects.toMatchObject({ constraint: 'recordatorios_envios_enviado_ck' });
    await envio();
    await expect(envio({ estado: 'incierto', enviado: null })).rejects.toMatchObject({ code: '23505', constraint: 'recordatorios_envios_uq' });
    await envio({ tipo: 'plazo', estado: 'incierto', enviado: null });
    await envio({ periodo: '2027-01-01', estado: 'enviando', enviado: null });
  });

  it('down se niega mientras haya envíos (y no deja el RLS sin forzar); sin ellos, down → down → up', async () => {
    await expect(migracion.down(qr())).rejects.toMatchObject({ code: '55000' });
    expect((await estructura()).tablas).toEqual(COMPLETA.tablas);
    await db.query('DELETE FROM recordatorios_envios');
    await migracion.down(qr());
    expect(await estructura()).toEqual(VACIA);
    await migracion.down(qr()); // idempotente
    expect(await estructura()).toEqual(VACIA);
    await migracion.up(qr());
    expect(await estructura()).toEqual(COMPLETA);
  });
});
