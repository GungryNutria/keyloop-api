import { Client } from 'pg';
import type { QueryRunner } from 'typeorm';
import { MovimientoAjuste1797282100000 } from '../src/db/migraciones/1797282100000-movimiento-ajuste';
import { prepararCorreccion } from './escenarios/correccion';
import { cerrarViejo, conCajaInicial } from './escenarios/corte';

/** SCRUM-91: cada solicitud de ajuste guarda lo que metió o quitó, además del acumulado que se aplica. Datos inventados. */
const V = '/api/v1';
const D1 = '2026-12-01';
const p = (pesos: number, cantidad: number) => ({ denominacionCentavos: pesos * 100, cantidad });

describe('el movimiento de cada ajuste del corte (SCRUM-91)', () => {
  let x: Awaited<ReturnType<typeof prepararCorreccion>>;
  let owner: Client;
  beforeEach(async () => {
    x = await prepararCorreccion();
    owner = new Client({ connectionString: x.e.base.urlOwner });
    await owner.connect();
  });
  afterEach(async () => {
    await owner.end();
    await x.cerrarTodo();
  });

  /** Lo que se ve en Solicitudes y su Historial, de la primera a la última. */
  const historial = async (u = 'admin.demo') =>
    (await x.e.api(u).get(`${V}/solicitudes`)).body.items.filter((i: { tipo: string }) => i.tipo === 'cierre_ajuste')
      .sort((a: { creadaEn: string }, b: { creadaEn: string }) => a.creadaEn.localeCompare(b.creadaEn)).map((i: { cierreAjuste: object }) => i.cierreAjuste);
  const aprobar = (id: string) => x.e.api('admin.demo').post(`${V}/solicitudes/${id}/aprobar`, {});

  it('meter $500, quitar $2,000, meter $400, volver a $0 y cambiar billetes: cada renglón trae lo suyo', async () => {
    const id = await x.cierra(D1, 300_000, 0, 300_000);
    const pasos = [
      { acumulado: 50_000, piezas: [p(500, 1)], movimiento: 50_000, movidas: [p(500, 1)] },
      { acumulado: -150_000, piezas: [p(1000, -2), p(500, 1)], movimiento: -200_000, movidas: [p(1000, -2)] },
      { acumulado: -110_000, piezas: [p(1000, -2), p(500, 1), p(200, 2)], movimiento: 40_000, movidas: [p(200, 2)] },
      { acumulado: 0, piezas: [], movimiento: 110_000, movidas: [p(1000, 2), p(500, -1), p(200, -2)] },
      { acumulado: 0, piezas: [p(1000, -1), p(500, 2)], movimiento: 0, movidas: [p(1000, -1), p(500, 2)] },
    ];
    for (const [i, y] of pasos.entries()) {
      const r = await x.ajusta(id, y.acumulado, 'admin.demo', { ajusteDesglose: y.piezas, versionVista: i + 1 });
      expect([r.status, r.body.cierre?.saldoAContinuarCentavos]).toEqual([201, 300_000 + y.acumulado]);
      expect(r.body.cierre.ajuste).toMatchObject({ movimientoCentavos: y.movimiento, movimientoDesglose: y.movidas });
    }
    expect(await historial()).toMatchObject(pasos.map((y) => ({ ajusteCentavos: y.acumulado, movimientoCentavos: y.movimiento, movimientoDesglose: y.movidas })));
  });

  it('la solicitud del supervisor trae su movimiento mientras espera y ya autorizada; se aplica el acumulado', async () => {
    const id = await x.cierra(D1, 200_000, 0, 200_000);
    expect((await x.ajusta(id, 50_000)).status).toBe(201);
    const pide = await x.ajusta(id, 20_000, 'super.norte', { versionVista: 2 });
    const suyo = { movimientoCentavos: -30_000, movimientoDesglose: [p(500, -1), p(200, 1)] };
    expect(pide.body.ajustePendiente).toMatchObject({ ajusteCentavos: 20_000, ...suyo });
    expect(pide.body.cierre.ajuste).toMatchObject({ movimientoCentavos: 50_000 }); // el vigente sigue siendo el otro
    expect((await historial('super.norte'))[1]).toMatchObject({ ajusteCentavos: 20_000, ...suyo });
    const ok = await aprobar(pide.body.ajustePendiente.solicitudId);
    expect([ok.status, ok.body.cierreAjuste]).toEqual([200, expect.objectContaining({ ajusteCentavos: 20_000, ...suyo })]);
    expect((await x.dia(D1)).cierre).toMatchObject({ ajusteSaldoCentavos: 20_000, saldoAContinuarCentavos: 220_000, ajuste: suyo });
  });

  it('en un corte sin desglose el movimiento va solo en pesos, también al volver a $0', async () => {
    const c = (await cerrarViejo(x.e.api('admin.demo'), x.db, await conCajaInicial(x.db, x.norte, { fecha: D1, saldoInicialCentavos: 200_000, esperadoCentavos: 200_000, contadoCentavos: 200_000, retiroBancoCentavos: 0 }))).body.cierre;
    let versionVista = c.version;
    for (const [acumulado, movimientoCentavos] of [[-60_000, -60_000], [10_000, 70_000], [0, -10_000]]) {
      const r = await x.ajusta(c.id, acumulado, 'admin.demo', { ajusteDesglose: undefined, versionVista: versionVista++ });
      expect([r.status, r.body.cierre?.ajuste]).toEqual([201, expect.objectContaining({ movimientoCentavos, movimientoDesglose: null })]);
    }
    expect((await historial()).map((y: { movimientoCentavos: number; movimientoDesglose: null }) => [y.movimientoCentavos, y.movimientoDesglose])).toEqual([[-60_000, null], [70_000, null], [-10_000, null]]);
  });

  it('una solicitud de antes sale vacía, se autoriza igual y no se adivina', async () => {
    const id = await x.cierra(D1, 200_000, 0, 200_000);
    const s = (await x.ajusta(id, 50_000, 'super.norte')).body.ajustePendiente.solicitudId;
    // Como la deja la versión anterior de la API, que no conoce las columnas.
    await x.db.query('UPDATE solicitudes SET movimiento_centavos = NULL, movimiento_desglose = NULL WHERE id = $1', [s]);
    const vacio = { ajusteCentavos: 50_000, movimientoCentavos: null, movimientoDesglose: null };
    expect((await x.dia(D1)).ajustePendiente).toMatchObject(vacio);
    expect((await aprobar(s)).status).toBe(200);
    expect(await historial()).toEqual([expect.objectContaining(vacio)]);
    expect((await x.dia(D1)).cierre).toMatchObject({ saldoAContinuarCentavos: 250_000, ajuste: { movimientoCentavos: null, movimientoDesglose: null } });
  });

  it('de quitar todas las piezas a meter el tope: el movimiento pasa del tope de una captura y se guarda', async () => {
    const TOPE = 99_999;
    const r = await x.cerrar(await conCajaInicial(x.db, x.norte, { fecha: D1, saldoInicialCentavos: TOPE * 50, esperadoCentavos: TOPE * 50, contadoCentavos: TOPE * 50, contadoDesglose: [p(0.5, TOPE)], retiroBancoCentavos: 0 }));
    const id = r.body.cierre.id;
    expect((await x.ajusta(id, -TOPE * 50, 'admin.demo', { ajusteDesglose: [p(0.5, -TOPE)] })).status).toBe(201);
    const sube = await x.ajusta(id, TOPE * 50, 'admin.demo', { ajusteDesglose: [p(0.5, TOPE)], versionVista: 2 });
    expect([sube.status, sube.body.cierre?.ajuste.movimientoDesglose]).toEqual([201, [p(0.5, 2 * TOPE)]]);
  });

  it('migración: el CHECK, las filas de antes en NULL y down, que se niega si perdería un movimiento', async () => {
    const correr = async (sentido: 'up' | 'down') => {
      await owner.query('BEGIN');
      try {
        await new MovimientoAjuste1797282100000()[sentido]({ query: (sql: string) => owner.query(sql) } as unknown as QueryRunner);
        await owner.query('COMMIT');
      } catch (y) {
        await owner.query('ROLLBACK');
        throw y;
      }
    };
    const filas = async () => (await x.db.query("SELECT to_jsonb(s) - ARRAY['movimiento_centavos', 'movimiento_desglose'] AS s FROM solicitudes s ORDER BY id")).rows;
    const esquema = async () => (await x.db.query(
      `SELECT conname AS n, pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conrelid = 'solicitudes'::regclass
       UNION ALL SELECT column_name, data_type FROM information_schema.columns WHERE table_name = 'solicitudes'
       UNION ALL SELECT relname, relforcerowsecurity::text FROM pg_class WHERE relname = 'solicitudes' ORDER BY 1, 2`,
    )).rows;
    const id = await x.cierra(D1, 200_000, 0, 200_000);
    expect((await x.ajusta(id, 50_000)).status).toBe(201);
    const antes = [await filas(), await esquema()];
    await expect(correr('down')).rejects.toMatchObject({ code: '55000' });
    expect([await filas(), await esquema()]).toEqual(antes);

    const pone = (centavos: number | null, desglose: string | null, tipo = 'cierre_ajuste') => x.db.query('UPDATE solicitudes SET movimiento_centavos = $1, movimiento_desglose = $2 WHERE tipo = $3', [centavos, desglose, tipo]);
    for (const [c, d] of [[null, '{"50000": 1}'], [1, '{"50000": 1}'], [0, '{}'], [0, null], [50_000, '{"50000": 1, "2500": 1}'], [0, '[]']] as const) {
      await expect(pone(c, d)).rejects.toMatchObject({ code: '23514', constraint: 'solicitudes_movimiento_ck' });
    }
    await expect(x.db.query("INSERT INTO solicitudes (empresa_id, privada_id, tipo, motivo, solicitada_por, movimiento_centavos) SELECT empresa_id, privada_id, 'anulacion', 'x', solicitada_por, 1 FROM solicitudes LIMIT 1"))
      .rejects.toMatchObject({ code: '23514' });

    await pone(null, null);
    await correr('down');
    expect((await esquema()).filter((r) => r.n.includes('movimiento'))).toEqual([]);
    await correr('up');
    expect([await filas(), await esquema()]).toEqual(antes);
    expect((await x.db.query('SELECT count(*)::int AS n FROM solicitudes WHERE movimiento_centavos IS NOT NULL')).rows[0].n).toBe(0);
  });
});
