import { Client } from 'pg';
import type { QueryRunner } from 'typeorm';
import { ConsentimientosWhatsapp1797281600000 } from '../src/db/migraciones/1797281600000-consentimientos-whatsapp';
import { escenarioHttp, esperarBloqueo } from './arnes';

/** SCRUM-85, etapa 8a: la migración corre como el dueño sobre consentimientos que ya existían; se siembra y se lee como superusuario. */
describe('migración consentimientos de WhatsApp (SCRUM-85, etapa 8a)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  let owner: Client;
  const migracion = new ConsentimientosWhatsapp1797281600000();
  const CUENTA = '00000000-0000-4000-8000-000000000085';
  const correr = async (sentido: 'up' | 'down') => {
    await owner.query('BEGIN');
    try {
      await migracion[sentido]({ query: (sql: string) => owner.query(sql) } as unknown as QueryRunner);
      await owner.query('COMMIT');
    } catch (x) {
      await owner.query('ROLLBACK');
      throw x;
    }
  };
  const historial = async (titular?: string) =>
    (await db.query('SELECT titular_id, celular, acepta, origen, usuario_id, cuenta_residente_id, en FROM consentimientos_whatsapp WHERE $1::uuid IS NULL OR titular_id = $1 ORDER BY numero', [titular ?? null])).rows;
  const avisos = async () => (await db.query('SELECT * FROM avisos_whatsapp ORDER BY actualizado_en, titular_id')).rows;
  /** Filas por tabla, sin la nueva ni `migrations`. */
  const conteos = async () => {
    const tablas = (await db.query("SELECT tablename AS t FROM pg_tables WHERE schemaname = 'public' AND tablename NOT IN ('consentimientos_whatsapp', 'migrations') ORDER BY 1")).rows;
    const res: Record<string, number> = {};
    for (const { t } of tablas) res[t] = (await db.query(`SELECT count(*)::int AS n FROM "${t}"`)).rows[0].n;
    return res;
  };
  const esquema = async () => (await db.query(
    `SELECT conname AS n, pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conrelid IN (to_regclass('avisos_whatsapp'), to_regclass('consentimientos_whatsapp'))
     UNION ALL SELECT tgname, pg_get_triggerdef(oid) FROM pg_trigger WHERE tgrelid IN (to_regclass('avisos_whatsapp'), to_regclass('consentimientos_whatsapp')) AND NOT tgisinternal
     UNION ALL SELECT policyname, tablename || cmd || permissive || coalesce(qual, '') || coalesce(with_check, '') FROM pg_policies WHERE tablename IN ('avisos_whatsapp', 'consentimientos_whatsapp')
     UNION ALL SELECT relname, relrowsecurity::text || relforcerowsecurity::text || coalesce(relacl::text, '') FROM pg_class WHERE relname IN ('avisos_whatsapp', 'consentimientos_whatsapp')
     UNION ALL SELECT proname, prosecdef::text FROM pg_proc WHERE proname IN ('avisos_whatsapp_historial', 'consentimientos_whatsapp_fija') ORDER BY 1, 2`,
  )).rows as { n: string; d: string }[];
  /** Como `guardarAviso`, pero con la fecha a mano. */
  const decidir = (c: Client, titular: string, acepta: boolean, en = 'clock_timestamp()') => c.query(
    `INSERT INTO avisos_whatsapp (empresa_id, privada_id, titular_id, celular, acepta, origen, actualizado_por, actualizado_en) VALUES ($1, $2, $3, '8710000001', $4, 'caja', $5, ${en})
     ON CONFLICT (titular_id) DO UPDATE SET acepta = EXCLUDED.acepta, origen = EXCLUDED.origen, cuenta_residente_id = NULL, actualizado_por = EXCLUDED.actualizado_por, actualizado_en = EXCLUDED.actualizado_en`,
    [e.ids.empresas.innovaccess, e.ids.privadas.norte, titular, acepta, e.ids.usuarios['caja.norte']],
  );

  beforeAll(async () => {
    e = await escenarioHttp([]);
    db = new Client({ connectionString: e.base.urlAdmin });
    owner = new Client({ connectionString: e.base.urlOwner });
    await db.connect();
    await owner.connect();
  });
  afterAll(async () => {
    await owner.end();
    await db.end();
    await e.cerrar();
  });

  it('relleno: una fila por decisión vigente con su fecha y autor; nada de lo anterior cambia; repetir up no agrega filas', async () => {
    const { titulares, empresas, privadas, usuarios } = e.ids;
    await correr('down');
    expect((await esquema()).filter((x) => /consentimientos|historial/.test(x.n))).toEqual([]);
    await decidir(db, titulares.maria, false, "'2026-11-02T10:00:00.123456-06:00'");
    await db.query(
      "INSERT INTO avisos_whatsapp (empresa_id, privada_id, titular_id, celular, acepta, origen, cuenta_residente_id, creado_en, actualizado_en) VALUES ($1, $2, $3, '8710000003', true, 'portal', $4, '2026-10-01', '2026-10-01')",
      [empresas.innovaccess, privadas.norte, titulares.ana, CUENTA],
    );
    const [avisosAntes, conteosAntes] = [await avisos(), await conteos()];
    await correr('up');
    const filas = await historial();
    expect(filas).toEqual([
      { titular_id: titulares.ana, celular: '8710000003', acepta: true, origen: 'portal', usuario_id: null, cuenta_residente_id: CUENTA, en: avisosAntes[0].actualizado_en },
      { titular_id: titulares.maria, celular: '8710000001', acepta: false, origen: 'caja', usuario_id: usuarios['caja.norte'], cuenta_residente_id: null, en: avisosAntes[1].actualizado_en },
    ]);
    const creado = await esquema();
    expect(creado.filter((x) => /SECURITY|true/.test(x.d) && /_fija$|historial$/.test(x.n) && !x.d.startsWith('CREATE'))).toEqual([]); // sin SECURITY DEFINER
    expect(creado.find((x) => x.n === 'consentimientos_whatsapp' && x.d.startsWith('truetrue'))?.d).toContain('keyloop_app=ar/');
    await correr('up');
    expect(await historial()).toEqual(filas);
    expect(await esquema()).toEqual(creado);
    expect([await avisos(), await conteos()]).toEqual([avisosAntes, conteosAntes]);
  });

  it('sin decisiones nuevas, down y up dejan lo mismo', async () => {
    const antes = [await historial(), await esquema(), await avisos()];
    await correr('down');
    await correr('up');
    expect([await historial(), await esquema(), await avisos()]).toEqual(antes);
  });

  it('un autor que no existe no detiene la migración y su fila se conserva; una decisión nueva con ese autor da 23503', async () => {
    const { titulares, empresas, privadas } = e.ids;
    const NADIE = '00000000-0000-4000-8000-000000000404';
    const decide = (titular: string) => db.query(
      "INSERT INTO avisos_whatsapp (empresa_id, privada_id, titular_id, celular, acepta, origen, actualizado_por) VALUES ($1, $2, $3, '8710000004', true, 'caja', $4)",
      [empresas.innovaccess, privadas.norte, titular, NADIE],
    );
    await correr('down');
    await decide(titulares.jose);
    await correr('up');
    await correr('up');
    expect(await historial(titulares.jose)).toEqual([expect.objectContaining({ acepta: true, origen: 'caja', usuario_id: NADIE })]);
    expect((await esquema()).find((x) => x.n === 'consentimientos_whatsapp_usuario_fk')?.d).toMatch(/NOT VALID$/);

    const antes = [await historial(), await avisos()];
    await expect(decide(titulares.jardines)).rejects.toMatchObject({ code: '23503', constraint: 'consentimientos_whatsapp_usuario_fk' });
    expect([await historial(), await avisos()]).toEqual(antes);
  });

  it('cada decisión agrega una fila; volver a escribir la misma (restaurar un respaldo) no', async () => {
    const maria = e.ids.titulares.maria;
    await decidir(db, maria, true);
    await decidir(db, maria, false);
    await decidir(db, maria, true);
    expect((await historial(maria)).map((x) => x.acepta)).toEqual([false, true, false, true]);
    const antes = await historial();
    await db.query('CREATE TEMP TABLE respaldo AS SELECT * FROM avisos_whatsapp');
    await db.query('DELETE FROM avisos_whatsapp');
    await db.query('INSERT INTO avisos_whatsapp SELECT * FROM respaldo');
    expect(await historial()).toEqual(antes);
  });

  it('dos decisiones a la vez: el historial y la fila vigente terminan en la misma', async () => {
    const maria = e.ids.titulares.maria;
    const [otro, mira] = [1, 2].map(() => new Client({ connectionString: e.base.urlAdmin }));
    await otro.connect();
    await mira.connect();
    try {
      await otro.query('BEGIN');
      await decidir(otro, maria, false);
      const segunda = decidir(db, maria, true);
      await esperarBloqueo(mira);
      await otro.query('COMMIT');
      await segunda;
    } finally {
      await otro.end();
      await mira.end();
    }
    expect((await historial(maria)).slice(-2).map((x) => x.acepta)).toEqual([false, true]);
    expect((await avisos()).find((x) => x.titular_id === maria).acepta).toBe(true);
  });

  it('una decisión no se cambia (42501, también el superusuario) y down con historia falla con 55000 sin tocar nada', async () => {
    await expect(db.query('UPDATE consentimientos_whatsapp SET acepta = true')).rejects.toMatchObject({ code: '42501' });
    const antes = [await historial(), await esquema(), await avisos()];
    await expect(correr('down')).rejects.toMatchObject({ code: '55000' });
    expect([await historial(), await esquema(), await avisos()]).toEqual(antes);
    // Una sola fila que ya no es la de `avisos_whatsapp` tampoco se puede reconstruir.
    await db.query('DELETE FROM consentimientos_whatsapp WHERE numero <> (SELECT min(numero) FROM consentimientos_whatsapp WHERE titular_id = $1)', [e.ids.titulares.maria]);
    await expect(correr('down')).rejects.toMatchObject({ code: '55000' });
  });
});
