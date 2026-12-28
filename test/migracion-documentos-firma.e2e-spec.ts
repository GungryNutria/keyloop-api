import { Client } from 'pg';
import type { QueryRunner } from 'typeorm';
import { DocumentosFirma1797279700000 } from '../src/db/migraciones/1797279700000-documentos-firma';
import { escenarioHttp } from './arnes';

/** Spec 045 (G3): tablas, candados y RLS de los documentos para firmar; `down` se niega si ya se publicó algo. Corre con el dueño. */
describe('migración documentos para firmar (spec 045)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let owner: Client;
  let db: Client;
  const qr = () => ({ query: (sql: string, params?: unknown[]) => owner.query(sql, params) }) as unknown as QueryRunner;
  const migracion = new DocumentosFirma1797279700000();
  const TABLAS = ['documentos_firma', 'firmas_impresiones', 'firmas_titular'];
  const esquema = async () => ({
    tablas: (await db.query(
      `SELECT c.relname AS t, c.relforcerowsecurity AS forzada, (SELECT count(*)::int FROM pg_policies p WHERE p.tablename = c.relname) AS politicas, has_table_privilege('keyloop_app', c.oid, 'UPDATE') AS edita, has_table_privilege('keyloop_app', c.oid, 'DELETE') AS borra,
         (SELECT count(*)::int FROM pg_trigger g WHERE g.tgrelid = c.oid AND NOT g.tgisinternal) AS triggers FROM pg_class c WHERE c.relname = ANY($1) ORDER BY 1`, [TABLAS])).rows,
    restricciones: (await db.query("SELECT conrelid::regclass::text || ' ' || conname || ' ' || pg_get_constraintdef(oid) AS c FROM pg_constraint WHERE conrelid::regclass::text = ANY($1) ORDER BY 1", [[...TABLAS, 'documentos_titular']])).rows.map((r) => r.c),
    unico: (await db.query("SELECT indexdef FROM pg_indexes WHERE indexname = 'documentos_titular_activo_uq'")).rows,
  });
  let n = 0;
  const version = (v: Record<string, string>): Promise<[string, string] | null> => {
    const f: Record<string, string> = { clase: "'reglamento'", tipo_persona: "'residente'", estado: "'borrador'", ...v };
    return db.query(
      `INSERT INTO documentos_firma (empresa_id, creado_por, clave, huella, bytes, paginas, hojas, ${Object.keys(f).join(', ')}) SELECT empresa_id, id, 'k-' || $2::int, 'h', 10, 1, '[]', ${Object.values(f).join(', ')} FROM usuarios WHERE id = $1`, [e.ids.usuarios['admin.demo'], ++n],
    ).then(() => null, (x: { code: string; constraint: string }) => [x.code, x.constraint]);
  };
  const publicada = (v: number) => ({ estado: "'vigente'", version: String(v), publicada_en: 'now()', publicada_por: 'id' });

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

  it('up y down repetibles; la evidencia no se edita ni con permisos', async () => {
    const antes = await esquema();
    expect(antes.tablas).toEqual([
      { t: 'documentos_firma', forzada: true, politicas: 5, edita: true, borra: false, triggers: 2 }, { t: 'firmas_impresiones', forzada: true, politicas: 5, edita: false, borra: false, triggers: 2 },
      { t: 'firmas_titular', forzada: true, politicas: 5, edita: false, borra: false, triggers: 2 },
    ]);
    await migracion.up(qr());
    expect(await esquema()).toEqual(antes);
    await migracion.down(qr());
    await migracion.down(qr());
    expect((await esquema()).tablas).toEqual([]);
    await migracion.up(qr());
    expect(await esquema()).toEqual(antes);
  });

  it('un borrador y una vigente por documento, y cada clase con lo suyo', async () => {
    expect(await version({})).toBeNull();
    expect(await version({})).toEqual(['23505', 'documentos_firma_borrador_uq']);
    expect(await version({ tipo_persona: "'proveedor'" })).toBeNull();
    for (const mal of [{ tipo_persona: "'visita_programada'" }, { tipo_persona: 'NULL' }, { clase: "'aviso_privacidad'" }, { clase: "'ine'" }] as Record<string, string>[]) expect([mal, await version(mal)]).toEqual([mal, ['23514', 'documentos_firma_clase_ck']]);
    expect(await version({ estado: "'vigente'" })).toEqual(['23514', 'documentos_firma_estado_ck']);
    expect(await version(publicada(1))).toBeNull();
    expect(await version(publicada(2))).toEqual(['23505', 'documentos_firma_vigente_uq']);
  });

  it('down se niega con 55000 si ya hay algo publicado, sin cambiar nada', async () => {
    const antes = await esquema();
    await expect(migracion.down(qr())).rejects.toMatchObject({ code: '55000' });
    expect(await esquema()).toEqual(antes);
  });
});
