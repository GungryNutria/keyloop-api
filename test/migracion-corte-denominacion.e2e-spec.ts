import { Client } from 'pg';
import type { QueryRunner } from 'typeorm';
import { DENOMINACIONES } from '../src/core/denominaciones';
import { CorteDenominacion1797280500000 } from '../src/db/migraciones/1797280500000-corte-denominacion';
import { CorregirCortes1797281100000 } from '../src/db/migraciones/1797281100000-corregir-cortes';
import { CajaInicial1797281300000 } from '../src/db/migraciones/1797281300000-caja-inicial';
import { escenarioHttp } from './arnes';

/**
 * Spec 053, AC-6: `down`/`up` como el dueño (con FORCE no ve filas, igual que las migraciones reales) sobre un cierre anterior con faltante,
 * retiro y ajuste; la API lo muestra con las cifras de antes y `down` se niega si ya hay cortes con desglose.
 */
describe('migración corte por denominación (spec 053)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  let owner: Client;
  const migracion = new CorteDenominacion1797280500000();
  const posteriores = [new CorregirCortes1797281100000(), new CajaInicial1797281300000()];
  /** En el orden real: las que se apoyan en esta (spec 057 y SCRUM-82) se quitan antes y se ponen después. */
  const correr = async (sentido: 'up' | 'down') => {
    const qr = { query: (sql: string) => owner.query(sql) } as unknown as QueryRunner;
    await owner.query('BEGIN');
    try {
      for (const m of sentido === 'up' ? [migracion, ...posteriores] : [...[...posteriores].reverse(), migracion]) await m[sentido](qr);
      await owner.query('COMMIT');
    } catch (x) {
      await owner.query('ROLLBACK');
      throw x;
    }
  };
  const filas = async () => (await db.query('SELECT to_jsonb(c) AS c FROM cierres_caja c ORDER BY fecha')).rows.map((x) => x.c);
  const forzadas = async () => (await db.query("SELECT relforcerowsecurity AS f FROM pg_class WHERE relname IN ('cierres_caja', 'solicitudes') AND relkind = 'r'")).rows.map((x) => x.f);
  const NUEVAS = { contado_desglose: null, retiro_desglose: null, retiro_recibe: null, ajuste_desglose: null, version: 1, correccion_centavos: 0, correccion_desglose: null, saldo_inicial_correccion_centavos: 0 };

  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo']);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
    await db.query('DELETE FROM cajas_iniciales'); // la de la semilla: con una, su `down` se niega
    owner = new Client({ connectionString: e.base.urlOwner });
    await owner.connect();
  });
  afterAll(async () => {
    await owner.end();
    await db.end();
    await e.cerrar();
  });

  it('AC-6: up no toca ni una cifra de un cierre anterior; el corte y el reporte lo muestran igual', async () => {
    await correr('down');
    const admin = e.ids.usuarios['admin.demo'];
    // Esperado 100,000; contado 95,000; retiro 30,000; ajuste −1,000 ⇒ 70,000 y 69,000 (contado − retiro daría 65,000).
    await db.query(
      `INSERT INTO cierres_caja (empresa_id, privada_id, fecha, saldo_inicial_centavos, efectivo_cobrado_centavos, gastos_efectivo_centavos, esperado_centavos, contado_centavos, diferencia_centavos,
         retiro_banco_centavos, saldo_calculado_centavos, ajuste_saldo_centavos, saldo_a_continuar_centavos, observaciones, motivo_ajuste, ajuste_solicitado_por, ajuste_autorizo_por, ajustado_en, cerrado_por, resumen)
       VALUES ($1, $2, '2026-11-02', 100000, 0, 0, 100000, 95000, -5000, 30000, 70000, -1000, 69000, 'Faltaron 50 pesos', 'Prueba', $3, $3, now(), $3, $4)`,
      [e.ids.empresas.innovaccess, e.ids.privadas.norte, admin, JSON.stringify({
        version: 1, fecha: '2026-11-02', saldoInicial: { centavos: 100_000, origen: 'captura', desdeCierre: null, diasSinCerrar: [] }, tickets: [], gastos: [],
        porMetodo: { efectivo: { tickets: 0, centavos: 0 }, tarjeta: { tickets: 0, centavos: 0 }, transferencia: { tickets: 0, centavos: 0 } },
      })],
    );
    const antes = await filas();
    await correr('up');
    expect(await filas()).toEqual(antes.map((c) => ({ ...c, ...NUEVAS })));
    expect(await forzadas()).toEqual([true, true]);

    const corte = (await e.api('admin.demo').get('/api/v1/cierres/dia?fecha=2026-11-02')).body.cierre;
    expect(corte).toMatchObject({ contadoCentavos: 95_000, diferenciaCentavos: -5_000, retiroBancoCentavos: 30_000, saldoCalculadoCentavos: 70_000, ajusteSaldoCentavos: -1_000, saldoAContinuarCentavos: 69_000, contadoDesglose: null });
    const caja = (await e.api('admin.demo').get('/api/v1/reportes/cierre?fecha=2026-11-02')).body.efectivoEnCaja;
    expect(caja).toMatchObject({ contadoCentavos: 95_000, diferenciaCentavos: -5_000, saldoCalculadoCentavos: 70_000, saldoAContinuarCentavos: 69_000 });
    expect('desglose' in caja).toBe(false);
    expect((await e.api('admin.demo').get('/api/v1/cierres/dia?fecha=2026-11-03')).body.saldoInicial.centavos).toBe(69_000);

    // Ida y vuelta con el cierre anterior: queda como estaba.
    await correr('down');
    expect([await filas(), await forzadas()]).toEqual([antes, [true, true]]);
    await correr('up');
  });

  it('suma_desglose conoce el mismo catálogo que core/denominaciones', async () => {
    const todas = Object.fromEntries(DENOMINACIONES.map((d) => [d, 1]));
    const suma = async (d: object, signo = false) => Number((await db.query('SELECT suma_desglose($1, $2)::text AS s', [d, signo])).rows[0].s ?? NaN);
    expect(await suma(todas)).toBe(DENOMINACIONES.reduce((s, d) => s + d, 0));
    expect([await suma({ 20000: 3, 500: 50 }), await suma({ 500: -1 }, true), await suma({ 500: -1 }), await suma({ 2500: 1 })]).toEqual([85_000, -500, NaN, NaN]);
  });

  it('con un corte contado por denominación, down falla y no borra nada', async () => {
    const r = await e.api('admin.demo').post('/api/v1/cierres', {
      fecha: '2026-11-03', esperadoCentavos: 69_000, contadoCentavos: 69_000, retiroBancoCentavos: 0,
      contadoDesglose: [{ denominacionCentavos: 50_000, cantidad: 1 }, { denominacionCentavos: 1_000, cantidad: 19 }],
    });
    expect(r.status).toBe(201);
    const antes = await filas();
    await expect(correr('down')).rejects.toMatchObject({ code: '55000' });
    expect([await filas(), await forzadas()]).toEqual([antes, [true, true]]);
  });
});
