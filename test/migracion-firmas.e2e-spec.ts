import { Client } from 'pg';
import type { QueryRunner } from 'typeorm';
import { AltasEnEspera1797280100000 } from '../src/db/migraciones/1797280100000-altas-en-espera';
import { FirmasEnAlta1797280700000 } from '../src/db/migraciones/1797280700000-firmas-en-alta';
import { PreRegistro1797280800000 } from '../src/db/migraciones/1797280800000-pre-registro';
import { EnlacesFirma1797279800000 } from '../src/db/migraciones/1797279800000-enlaces-firma';
import { Firmas1797279700000 } from '../src/db/migraciones/1797279700000-firmas';
import { escenarioHttp } from './arnes';

/** Spec 045 (G3): tablas, candados y RLS de las firmas, y los datos por privada; `down` se niega si ya se imprimió o firmó algo. Corre con el dueño. */
describe('migración firmas (spec 045)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let owner: Client;
  let db: Client;
  const qr = () => ({ query: (sql: string, params?: unknown[]) => owner.query(sql, params) }) as unknown as QueryRunner;
  const migracion = new Firmas1797279700000();
  const TABLAS = ['firmas_impresiones', 'firmas_titular'];
  const esquema = async () => ({
    tablas: (await db.query(
      `SELECT c.relname AS t, c.relforcerowsecurity AS forzada, (SELECT count(*)::int FROM pg_policies p WHERE p.tablename = c.relname) AS politicas, has_table_privilege('keyloop_app', c.oid, 'UPDATE') AS edita, has_table_privilege('keyloop_app', c.oid, 'DELETE') AS borra,
         (SELECT count(*)::int FROM pg_trigger g WHERE g.tgrelid = c.oid AND NOT g.tgisinternal) AS triggers FROM pg_class c WHERE c.relname = ANY($1) ORDER BY 1`, [TABLAS])).rows,
    restricciones: (await db.query("SELECT conrelid::regclass::text || ' ' || conname || ' ' || pg_get_constraintdef(oid) AS c FROM pg_constraint WHERE conrelid::regclass::text = ANY($1) ORDER BY 1", [[...TABLAS, 'documentos_titular', 'privadas']])).rows.map((r) => r.c),
    indices: (await db.query("SELECT indexdef FROM pg_indexes WHERE indexname IN ('documentos_titular_activo_uq', 'firmas_titular_una_uq') ORDER BY 1")).rows,
    columnas: (await db.query("SELECT column_name FROM information_schema.columns WHERE table_name = 'privadas' AND (column_name LIKE 'caseta%' OR column_name IN ('fraccionamiento_nombre', 'asociacion_colonos')) ORDER BY 1")).rows.map((r) => r.column_name),
  });
  const fallo = (sql: string, params: unknown[] = []): Promise<[string, string] | null> => db.query(sql, params).then(() => null, (x: { code: string; constraint: string }) => [x.code, x.constraint]);

  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo']);
    owner = new Client({ connectionString: e.base.urlOwner });
    db = new Client({ connectionString: e.base.urlAdmin });
    await owner.connect();
    await db.connect();
    // Las siguientes cambian estas tablas: primero se quitan, como al revertir de verdad.
    await owner.query('BEGIN');
    await new PreRegistro1797280800000().down(qr());
    await new FirmasEnAlta1797280700000().down(qr());
    await new AltasEnEspera1797280100000().down(qr());
    await new EnlacesFirma1797279800000().down(qr());
    await owner.query('COMMIT');
  });
  afterAll(async () => {
    await owner.end();
    await db.end();
    await e.cerrar();
  });

  it('up y down repetibles; la evidencia no se edita ni con permisos', async () => {
    const antes = await esquema();
    expect(antes.tablas).toEqual(TABLAS.map((t) => ({ t, forzada: true, politicas: 5, edita: false, borra: false, triggers: 2 })));
    expect(antes.columnas).toEqual(['asociacion_colonos', 'caseta_residentes', 'caseta_visitas', 'fraccionamiento_nombre']);
    await migracion.up(qr());
    expect(await esquema()).toEqual(antes);
    await migracion.down(qr());
    await migracion.down(qr());
    expect(await esquema()).toMatchObject({ tablas: [], columnas: [] });
    await migracion.up(qr());
    expect(await esquema()).toEqual(antes);
  });

  it('los datos de la privada: nulos o de 1 a 120 letras', async () => {
    const poner = (v: string | null) => fallo('UPDATE privadas SET caseta_visitas = $2 WHERE id = $1', [e.ids.privadas.norte, v]);
    expect([await poner('Caseta Sur'), await poner(null)]).toEqual([null, null]);
    for (const mal of ['', '  ', 'a'.repeat(121)]) expect([mal, await poner(mal)]).toEqual([mal, ['23514', 'privadas_datos_firma_ck']]);
  });

  it('una firma por persona, documento y versión, cada medio con lo suyo; `down` se niega con 55000 si hay algo', async () => {
    const quien = [e.ids.privadas.norte, e.ids.usuarios['admin.demo'], e.ids.titulares.ana];
    let n = 0;
    const documento = async (): Promise<string> =>
      (await db.query(
        `INSERT INTO documentos_titular (empresa_id, privada_id, creado_por, titular_id, clase, estado, clave, huella, origen, bytes, activo_en) SELECT empresa_id, id, $2, $3, 'reglamento', 'activo', 'k-' || $4::int, 'h', 'firma', 10, now() FROM privadas WHERE id = $1 RETURNING id`, [...quien, ++n],
      )).rows[0].id;
    const comunes = "'reglamento', 'residente', '1', 'h', 'h', '{}'";
    const [{ id: impresion }] = (await db.query(`INSERT INTO firmas_impresiones (empresa_id, privada_id, creado_por, titular_id, clase, tipo_persona, version, huella_original, huella_texto, datos_privada, impreso) SELECT empresa_id, id, $2, $3, ${comunes}, '{}' FROM privadas WHERE id = $1 RETURNING id`, quien)).rows;
    const firma = async (x: { medio: string; trazo?: string; impreso?: string; impresion?: string; reemplaza?: string }) =>
      fallo(
        `INSERT INTO firmas_titular (empresa_id, privada_id, creado_por, titular_id, clase, tipo_persona, version, huella_original, huella_texto, datos_privada, documento_id, medio, atendio_por, firmado_en, huella_firmado, trazo, impreso, impresion_id, reemplaza_a)
         SELECT empresa_id, id, $2::uuid, $3, ${comunes}, $4, $5, $2::uuid, now(), 'h', $6, $7, $8, $9 FROM privadas WHERE id = $1`,
        [...quien, await documento(), x.medio, x.trazo ?? null, x.impreso ?? null, x.impresion ?? null, x.reemplaza ?? null],
      );
    // Dos firmados activos de la misma clase conviven: el candado de «uno activo» es solo de lo que se sube.
    const pantalla = { medio: 'caja', trazo: '{}', impreso: '{}' };
    for (const mal of [{ medio: 'caja' }, { ...pantalla, impresion }, { medio: 'papel' }, { medio: 'papel', impresion }, { medio: 'papel', impresion, impreso: '{}', trazo: '{}' }, { ...pantalla, medio: 'correo' }]) expect([mal, await firma(mal)]).toEqual([mal, ['23514', 'firmas_titular_medio_ck']]);
    const papel = { medio: 'papel', impresion, impreso: '{}' };
    expect(await firma(papel)).toBeNull();
    expect(await firma(pantalla)).toEqual(['23505', 'firmas_titular_una_uq']);
    const [{ id }] = (await db.query('SELECT id FROM firmas_titular')).rows;
    expect([await firma({ ...papel, reemplaza: id }), await firma({ ...papel, reemplaza: id })]).toEqual([null, ['23505', 'firmas_titular_reemplaza_uq']]);

    const antes = await esquema();
    await expect(migracion.down(qr())).rejects.toMatchObject({ code: '55000' });
    expect(await esquema()).toEqual(antes);
  });
});
