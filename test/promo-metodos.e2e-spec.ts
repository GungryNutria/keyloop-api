import { Client } from 'pg';
import type { QueryRunner } from 'typeorm';
import { PromoMetodos1797280450000 } from '../src/db/migraciones/1797280450000-promo-metodos';
import { escenarioHttp } from './arnes';

/**
 * Métodos de pago por promo (decisión del Chief, 2026-12-29). Hoy 2026-12-05 (`KEYLOOP_HOY`). Precios de F1: mes $90, TAG nuevo $200,
 * porta TAG $30; la anualidad de Ana (10000003) vale $1,080.00 (12) o $990.00 (11, con el mes de regalo).
 * La migración corre como el dueño (`keyloop_owner`, sin BYPASSRLS); el superusuario (`db`) solo siembra y lee.
 */
const V = '/api/v1';
const PLASTICO = 20000;
const MES = 9000;
const PORTA = 3000;

describe('métodos de pago por promo', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  let owner: Client;
  let n = 0;
  const qr = () => ({ query: (sql: string, params?: unknown[]) => owner.query(sql, params) }) as unknown as QueryRunner;
  const migracion = new PromoMetodos1797280450000();
  const admin = () => e.api('admin.demo');
  const caja = () => e.api('caja.norte');
  const guardar = (tipo: string, cuerpo: object) => admin().put(`${V}/promos/${tipo}`, cuerpo);
  const listar = async () => (await admin().get(`${V}/promos`)).body.promos as { tipo: string; metodos: string[]; activa: boolean }[];
  const anual = async (metodo: string) =>
    (await caja().post(`${V}/cobro/vista-previa`, { titularId: e.ids.titulares.ana, metodo, renglones: [{ tagId: e.ids.tags['norte:10000003'], esquema: 'anual' }] })).body.totalCentavos;
  const altaConPorta = (metodo: string) => {
    const numero = `100008${String(++n).padStart(2, '0')}`;
    return caja().post(`${V}/cobro/vista-previa`, {
      titularId: e.ids.titulares.ana, metodo, alta: { tags: [{ numero }] }, renglones: [{ tagIndiceAlta: 0, esquema: 'mensual', meses: 1 }], extras: { nuevoTag: 1, portaTagNuevo: 1 },
    });
  };
  const bitacora = async () => (await admin().get(`${V}/bitacora?entidad=promo`)).body.items as { accion: string; antes: Record<string, unknown>; despues: Record<string, unknown> }[];
  const filas = async () => (await db.query('SELECT tipo, metodos FROM promos WHERE privada_id = $1 ORDER BY tipo', [e.ids.privadas.norte])).rows;

  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'caja.norte']);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
    owner = new Client({ connectionString: e.base.urlOwner });
    await owner.connect();
    const metodos = await admin().patch(`${V}/configuracion`, { metodosPago: { activos: ['efectivo', 'tarjeta', 'transferencia'], porOmision: 'efectivo' } });
    expect(metodos.status).toBe(200);
  });
  afterAll(async () => {
    await owner.end();
    await db.end();
    await e.cerrar();
  });

  it('sin fila: el mes de regalo sale con efectivo y transferencia, el porta TAG gratis con los tres', async () => {
    expect((await listar()).map((p) => [p.tipo, p.metodos])).toEqual([['mes_regalo', ['efectivo', 'transferencia']], ['porta_tag_gratis', ['efectivo', 'tarjeta', 'transferencia']]]);
  });

  it('el mes de regalo encendido sin metodos (web anterior) guarda los de omisión: con tarjeta la anualidad cobra 12', async () => {
    const r = await guardar('mes_regalo', { activa: true });
    expect([r.status, r.body.metodos]).toEqual([200, ['efectivo', 'transferencia']]);
    expect(await filas()).toEqual([{ tipo: 'mes_regalo', metodos: ['efectivo', 'transferencia'] }]);
    expect([await anual('efectivo'), await anual('transferencia'), await anual('tarjeta')]).toEqual([99000, 99000, 108000]);
  });

  it('cambiar solo los métodos deja promo/editar con antes y después, y un PUT sin metodos los conserva', async () => {
    const r = await guardar('mes_regalo', { activa: true, metodos: ['tarjeta'] });
    expect([r.status, r.body.metodos, r.body.aplicaHoy]).toEqual([200, ['tarjeta'], true]);
    expect([await anual('efectivo'), await anual('tarjeta')]).toEqual([108000, 99000]);
    expect((await bitacora())[0]).toMatchObject({ accion: 'editar', antes: { tipo: 'mes_regalo', metodos: ['efectivo', 'transferencia'] }, despues: { tipo: 'mes_regalo', metodos: ['tarjeta'] } });
    const cuantas = (await bitacora()).length;
    expect((await guardar('mes_regalo', { activa: true })).body.metodos).toEqual(['tarjeta']);
    expect(await bitacora()).toHaveLength(cuantas);
    // Vuelve a la decisión de hoy para lo que sigue.
    expect((await guardar('mes_regalo', { activa: true, metodos: ['transferencia', 'efectivo'] })).body.metodos).toEqual(['efectivo', 'transferencia']);
  });

  it('la cajera ve en GET /configuracion los métodos del mes de regalo de hoy y cambian al editar la promo', async () => {
    const ve = async () => (await caja().get(`${V}/configuracion`)).body.mesRegaloMetodos;
    expect(await ve()).toEqual(['efectivo', 'transferencia']);
    await guardar('mes_regalo', { activa: true, metodos: ['tarjeta', 'efectivo'] });
    expect(await ve()).toEqual(['efectivo', 'tarjeta']);
    await guardar('mes_regalo', { activa: false });
    expect(await ve()).toEqual([]);
    // Vuelve a la decisión de hoy para lo que sigue.
    expect((await guardar('mes_regalo', { activa: true, metodos: ['efectivo', 'transferencia'] })).body.metodos).toEqual(['efectivo', 'transferencia']);
    expect(await ve()).toEqual(['efectivo', 'transferencia']);
  });

  it('validación: sin métodos, con en_linea, con uno desconocido o repetido es 400 en metodos y no escribe', async () => {
    const cuantas = (await bitacora()).length;
    for (const metodos of [[], ['en_linea'], ['cheque'], ['efectivo', 'efectivo'], 'efectivo']) {
      const r = await guardar('mes_regalo', { activa: true, metodos });
      expect([JSON.stringify(metodos), r.status, [...new Set(r.body.campos?.map((c: { campo: string }) => c.campo))]]).toEqual([JSON.stringify(metodos), 400, ['metodos']]);
    }
    expect(await bitacora()).toHaveLength(cuantas);
    expect((await listar())[0].metodos).toEqual(['efectivo', 'transferencia']);
  });

  it('el porta TAG gratis solo aplica con sus métodos: con otro se cobra completo; la configuración y la vista previa lo dicen', async () => {
    expect((await guardar('porta_tag_gratis', { activa: true, metodos: ['efectivo'] })).body.metodos).toEqual(['efectivo']);
    const conf = (await caja().get(`${V}/configuracion`)).body;
    expect([conf.portaTagGratis, conf.portaTagGratisMetodos]).toEqual([true, ['efectivo']]);
    const efectivo = await altaConPorta('efectivo');
    const tarjeta = await altaConPorta('tarjeta');
    expect([efectivo.status, efectivo.body.totalCentavos, efectivo.body.portaTagGratis]).toEqual([200, PLASTICO + MES, true]);
    expect([tarjeta.status, tarjeta.body.totalCentavos, tarjeta.body.portaTagGratis]).toEqual([200, PLASTICO + MES + PORTA, false]);
    // Apagada: la configuración ya no trae métodos.
    await guardar('porta_tag_gratis', { activa: false });
    expect((await caja().get(`${V}/configuracion`)).body.portaTagGratisMetodos).toEqual([]);
  });

  it('migración: up deja el mes de regalo sin tarjeta y el porta TAG con los tres; down quita la columna; CHECK de al menos uno y solo de caja', async () => {
    await migracion.down(qr());
    expect((await db.query("SELECT 1 FROM information_schema.columns WHERE table_name = 'promos' AND column_name = 'metodos'")).rowCount).toBe(0);
    // Filas como las de antes de la migración (las dos promos existen en Norte).
    await migracion.up(qr());
    expect(await filas()).toEqual([
      { tipo: 'mes_regalo', metodos: ['efectivo', 'transferencia'] },
      { tipo: 'porta_tag_gratis', metodos: ['efectivo', 'tarjeta', 'transferencia'] },
    ]);
    expect((await db.query("SELECT relforcerowsecurity AS f FROM pg_class WHERE relname = 'promos'")).rows[0].f).toBe(true);
    const poner = (metodos: string) => db.query("UPDATE promos SET metodos = $2::text[] WHERE privada_id = $1 AND tipo = 'mes_regalo'", [e.ids.privadas.norte, metodos]);
    await expect(poner('{}')).rejects.toMatchObject({ code: '23514', constraint: 'promos_metodos_ck' });
    await expect(poner('{en_linea}')).rejects.toMatchObject({ code: '23514', constraint: 'promos_metodos_ck' });
    // La app sigue leyendo y cobrando con la columna recién creada.
    expect([await anual('efectivo'), await anual('tarjeta')]).toEqual([99000, 108000]);
  });
});
