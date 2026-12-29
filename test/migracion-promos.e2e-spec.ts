import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import type { QueryRunner } from 'typeorm';
import { Promos1797277500000 } from '../src/db/migraciones/1797277500000-promos';
import { PromoMetodos1797280450000 } from '../src/db/migraciones/1797280450000-promo-metodos';
import { escenarioHttp } from './arnes';

/**
 * Spec 024 (T-0, Q1/Q2/Q6): migración promos. Se baja (vuelve `tarifas.anualidad_meses_cobrados`), se dejan tarifas con 10, 11 y 12 en
 * versiones vigentes, viejas y futuras, y se sube otra vez. Las fechas de las tarifas son relativas al reloj de la base: la migración
 * decide la vigente con `now()` en la zona de cada privada. `up`/`down` corren como el dueño (`keyloop_owner`, sin BYPASSRLS), igual que
 * las migraciones reales: con FORCE el dueño no ve filas, así que sin los `NO FORCE` la migración no vería las tarifas ni las privadas y
 * no activaría ninguna promo. El superusuario (`db`) solo siembra y lee (como `migracion-gastos`).
 */
const V = '/api/v1';

describe('migración promos (spec 024)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  let owner: Client;
  const qr = () => ({ query: (sql: string, params?: unknown[]) => owner.query(sql, params) }) as unknown as QueryRunner;
  const migracion = new Promos1797277500000();
  const metodos = new PromoMetodos1797280450000();
  const tercera = randomUUID();
  const cuarta = randomUUID();
  const tarifa = (privada: string, desde: string, meses: number) =>
    db.query(
      `INSERT INTO tarifas (empresa_id, privada_id, vigente_desde, mensual_residente, mensual_proveedor, mensual_personal_especial, ciclo_escolar, nuevo_tag, reposicion, porta_tag, anualidad_meses_cobrados, iva_bp)
       SELECT empresa_id, id, $2, 9000, 11500, 0, 20000, 20000, 15000, 3000, $3, 1600 FROM privadas WHERE id = $1`,
      [privada, desde, meses],
    );
  const promos = async () =>
    (await db.query("SELECT privada_id, tipo, activa, inicio, fin FROM promos ORDER BY privada_id")).rows as { privada_id: string; tipo: string; activa: boolean; inicio: string | null; fin: string | null }[];
  const deMigracion = async () =>
    (await db.query("SELECT privada_id, entidad, accion, usuario_id, antes, despues FROM bitacora WHERE autor_sistema = 'migracion' AND entidad = 'promo' ORDER BY privada_id")).rows;
  const tieneColumna = async () =>
    (await db.query("SELECT 1 FROM information_schema.columns WHERE table_name = 'tarifas' AND column_name = 'anualidad_meses_cobrados'")).rowCount === 1;

  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'caja.norte']);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
    owner = new Client({ connectionString: e.base.urlOwner });
    await owner.connect();
    const { norte, sur } = e.ids.privadas;
    // La columna `promos.metodos` (1797280450000) es posterior: se quita antes de borrar la tabla y vuelve al final (la entidad la mapea).
    await metodos.down(qr());
    await migracion.down(qr());
    for (const id of [tercera, cuarta]) {
      await db.query("INSERT INTO privadas (id, empresa_id, nombre, organizacion_carga) SELECT $1, empresa_id, $2, 'DEMO' FROM privadas WHERE id = $3", [id, `Demo Promo ${id.slice(0, 4)}`, norte]);
    }
    // Norte: la vigente (F1, 2026-01-01) pasa a 10 (Q2: 10 o menos también queda con la promo); una vieja con 12.
    await db.query("UPDATE tarifas SET anualidad_meses_cobrados = 10 WHERE privada_id = $1 AND vigente_desde = '2026-01-01'", [norte]);
    await tarifa(norte, '2025-01-01', 12);
    // Sur: la vigente con 12; una vieja con 11 y una futura con 11 no cuentan.
    await tarifa(sur, '2025-01-01', 11);
    await tarifa(sur, '2099-01-01', 11);
    // Tercera: la vigente con 11 (Q1).
    await tarifa(tercera, '2026-01-01', 11);
    await migracion.up(qr());
    await metodos.up(qr());
  });
  afterAll(async () => {
    await owner.end();
    await db.end();
    await e.cerrar();
  });

  it('(j) Q1/Q2: la promo queda activa y sin fechas solo donde la tarifa vigente cobraba menos de 12, con su bitácora de autor migracion', async () => {
    const { norte } = e.ids.privadas;
    expect(await promos()).toEqual(
      [norte, tercera].sort().map((privada_id) => ({ privada_id, tipo: 'mes_regalo', activa: true, inicio: null, fin: null })),
    );
    expect(await deMigracion()).toEqual(
      [
        { privada_id: norte, meses: 10 },
        { privada_id: tercera, meses: 11 },
      ]
        .sort((a, b) => a.privada_id.localeCompare(b.privada_id))
        .map(({ privada_id, meses }) => ({
          privada_id, entidad: 'promo', accion: 'activar', usuario_id: null,
          antes: { tipo: 'mes_regalo', anualidadMesesCobrados: meses }, despues: { tipo: 'mes_regalo', activa: true, inicio: null, fin: null },
        })),
    );
    expect(await tieneColumna()).toBe(false);
  });

  it('(j) la tabla queda con RLS forzada, sus 4 restrictivas de residente y sin DELETE para la app', async () => {
    const t = (await db.query("SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = 'promos'")).rows[0];
    expect(t).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
    const pol = (await db.query("SELECT policyname, permissive FROM pg_policies WHERE tablename = 'promos' ORDER BY policyname")).rows;
    expect(pol).toEqual([
      { policyname: 'aislamiento', permissive: 'PERMISSIVE' },
      ...['residente_delete', 'residente_insert', 'residente_select', 'residente_update'].map((policyname) => ({ policyname, permissive: 'RESTRICTIVE' })),
    ]);
    expect((await db.query("SELECT has_table_privilege('keyloop_app', 'promos', 'DELETE') AS d, has_table_privilege('keyloop_app', 'promos', 'UPDATE') AS u")).rows[0]).toEqual({ d: false, u: true });
    // La fila no se puede duplicar por privada y tipo, ni tener otro tipo ni fechas al revés.
    const { norte } = e.ids.privadas;
    const insertar = (tipo: string, inicio: string | null, fin: string | null) =>
      db.query("INSERT INTO promos (empresa_id, privada_id, tipo, activa, inicio, fin, metodos) SELECT empresa_id, id, $2, true, $3, $4, '{efectivo}' FROM privadas WHERE id = $1", [cuarta, tipo, inicio, fin]);
    await expect(db.query("INSERT INTO promos (empresa_id, privada_id, tipo, metodos) SELECT empresa_id, id, 'mes_regalo', '{efectivo}' FROM privadas WHERE id = $1", [norte])).rejects.toMatchObject({ code: '23505', constraint: 'promos_privada_tipo_uq' });
    await expect(insertar('dos_por_uno', null, null)).rejects.toMatchObject({ code: '23514', constraint: 'promos_tipo_ck' });
    await expect(insertar('mes_regalo', '2027-01-02', '2027-01-01')).rejects.toMatchObject({ code: '23514', constraint: 'promos_fechas_ck' });
  });

  it('(j) el DROP COLUMN no deja la tarifa sin CHECK: tarifas_montos_ck se vuelve a crear sin la columna', async () => {
    const def = (await db.query("SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conname = 'tarifas_montos_ck'")).rows;
    expect(def).toHaveLength(1);
    expect(def[0].d).not.toContain('anualidad');
    // Discriminante: sin volver a crearlo, este INSERT pasaría.
    await expect(
      db.query(
        `INSERT INTO tarifas (empresa_id, privada_id, vigente_desde, mensual_residente, mensual_proveedor, mensual_personal_especial, ciclo_escolar, nuevo_tag, reposicion, porta_tag, iva_bp)
         SELECT empresa_id, id, '2030-01-01', -1, 0, 0, 0, 0, 0, 0, 1600 FROM privadas WHERE id = $1`,
        [cuarta],
      ),
    ).rejects.toMatchObject({ code: '23514', constraint: 'tarifas_montos_ck' });
  });

  it('(j) copiar_configuracion sigue funcionando sin la columna y no copia la promo (Q6)', async () => {
    // Discriminante: con la función anterior, el INSERT de la tarifa falla con 42703 (la columna ya no existe).
    await db.query('SELECT copiar_configuracion($1, $2)', [e.ids.privadas.norte, cuarta]);
    expect(Number((await db.query('SELECT count(*) AS n FROM tarifas WHERE privada_id = $1', [cuarta])).rows[0].n)).toBe(1);
    expect((await db.query('SELECT 1 FROM promos WHERE privada_id = $1', [cuarta])).rowCount).toBe(0);
  });

  it('la API ve la promo migrada: GET /promos la da activa y la caja cobra la anualidad en 11', async () => {
    expect((await e.api('admin.demo').get(`${V}/promos`)).body.promos[0]).toMatchObject({ tipo: 'mes_regalo', activa: true, aplicaHoy: true });
    const previa = await e.api('caja.norte').post(`${V}/cobro/vista-previa`, {
      titularId: e.ids.titulares.ana, metodo: 'efectivo', renglones: [{ tagId: e.ids.tags['norte:10000003'], esquema: 'anual' }],
    });
    // La tarifa de Norte decía 10, pero la promo es de un mes: la anualidad cobra 11.
    expect([previa.status, previa.body.totalCentavos, previa.body.renglones[0].mesesRegalo]).toEqual([200, 99000, 1]);
  });

  it('down: la columna vuelve con 12, y 11 en las privadas con la promo activa; el CHECK vuelve a pedir 1..12; up otra vez', async () => {
    const { norte, sur } = e.ids.privadas;
    await metodos.down(qr());
    await migracion.down(qr());
    expect(await tieneColumna()).toBe(true);
    expect((await db.query("SELECT 1 FROM information_schema.tables WHERE table_name = 'promos'")).rowCount).toBe(0);
    const meses = async (privada: string) =>
      (await db.query('SELECT DISTINCT anualidad_meses_cobrados AS m FROM tarifas WHERE privada_id = $1', [privada])).rows.map((r) => r.m);
    expect([await meses(norte), await meses(sur), await meses(tercera), await meses(cuarta)]).toEqual([[11], [12], [11], [12]]);
    await expect(db.query('UPDATE tarifas SET anualidad_meses_cobrados = 13 WHERE privada_id = $1', [sur])).rejects.toMatchObject({ code: '23514', constraint: 'tarifas_montos_ck' });
    // La función anterior copia la columna otra vez (de Sur, con 12: no cambia qué privadas tendrán la promo al subir).
    const quinta = randomUUID();
    await db.query("INSERT INTO privadas (id, empresa_id, nombre, organizacion_carga) SELECT $1, empresa_id, 'Demo Promo Quinta', 'DEMO' FROM privadas WHERE id = $2", [quinta, norte]);
    await db.query('SELECT copiar_configuracion($1, $2)', [sur, quinta]);
    expect(await meses(quinta)).toEqual([12]);

    await migracion.up(qr());
    await metodos.up(qr());
    expect((await promos()).map((p) => p.privada_id).sort()).toEqual([norte, tercera].sort());
    expect(await tieneColumna()).toBe(false);
  });
});
