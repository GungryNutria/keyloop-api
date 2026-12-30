import { Client } from 'pg';
import { escenarioHttp } from './arnes';
import { cerrarViejo, conCajaInicial, sinCongelar } from './escenarios/corte';

/**
 * Spec 053 (T1): el corte por billetes y monedas. Días de noviembre de 2026 de Demo Norte (America/Mexico_City), con cierres sin desglose (como
 * los de antes de contar por denominación, `cerrarViejo`) y con desglose, mezclados. Datos inventados. Las pruebas van en orden: cada una parte de lo que dejó la anterior.
 */
describe('corte por denominación (spec 053: AC-1 a AC-6)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  const V = '/api/v1';
  const TZ = 'America/Mexico_City';
  let norte: string;
  let folio = 80_000;

  const p = (pesos: number, cantidad: number) => ({ denominacionCentavos: pesos * 100, cantidad });
  const ticket = (local: string, total: number) =>
    db.query(
      `INSERT INTO tickets (empresa_id, privada_id, folio, estado, titular_id, cajero_id, tarifa_id, metodo, subtotal_centavos, extras_centavos, base_iva_centavos, iva_centavos, total_centavos, idempotency_key, creado_en)
       SELECT $1, $2, $3, 'vigente', $4, $5, t.id, 'efectivo', $6, 0, $6, 0, $6, gen_random_uuid()::text, ($7::timestamp AT TIME ZONE $8) FROM tarifas t WHERE t.privada_id = $2 LIMIT 1`,
      [e.ids.empresas.innovaccess, norte, ++folio, e.ids.titulares.ana, e.ids.usuarios['caja.norte'], total, local, TZ],
    );
  const gasto = (local: string, monto: number) =>
    db.query(
      `INSERT INTO gastos (empresa_id, privada_id, folio, monto_centavos, concepto, usuario_id, idempotency_key, creado_en)
       VALUES ($1, $2, $3, $4, 'Gasto de prueba', $5, gen_random_uuid()::text, ($6::timestamp AT TIME ZONE $7))`,
      [e.ids.empresas.innovaccess, norte, ++folio, monto, e.ids.usuarios['caja.norte'], local, TZ],
    );
  const dia = async (fecha: string) => (await e.api('super.norte').get(`${V}/cierres/dia?fecha=${fecha}`)).body;
  const cerrar = (u: string, cuerpo: object) => e.api(u).post(`${V}/cierres`, cuerpo);
  const ajustar = (u: string, id: string, cuerpo: object) => e.api(u).post(`${V}/cierres/${id}/ajuste`, { motivo: 'Prueba', ...cuerpo });
  const fila = async (fecha: string) => (await db.query('SELECT * FROM cierres_caja WHERE privada_id = $1 AND fecha = $2', [norte, fecha])).rows[0];
  const cuantos = async () => (await db.query('SELECT count(*)::int AS n FROM cierres_caja')).rows[0].n as number;

  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte']);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
    norte = e.ids.privadas.norte;
    await db.query('UPDATE privadas SET zona_horaria = $1 WHERE id = $2', [TZ, norte]);
    await ticket('2026-11-02 09:00', 10_000);
    await ticket('2026-11-03 09:00', 45_000);
    await ticket('2026-11-04 09:00', 10_000);
    await gasto('2026-11-04 10:00', 3_050);
    await ticket('2026-11-05 09:00', 163_050);
    await ticket('2026-11-07 09:00', 5_000);
  });
  afterAll(async () => {
    await db.end();
    await e.cerrar();
  });

  const REQUERIDO = {
    codigo: 'DESGLOSE_REQUERIDO', mensaje: 'La caja ahora se cuenta por billetes y monedas. Recarga la página para cerrar el día.', detalles: { campo: 'contadoDesglose' },
  };

  it('T4: sin desglose no se cierra: 422 con un mensaje para la pestaña vieja (sin `campos`, para que lo muestre) y no se guarda nada', async () => {
    // Lo que manda la web de antes de la spec 053, también en el primer cierre.
    const cuerpo = await conCajaInicial(db, norte, { fecha: '2026-11-02', saldoInicialCentavos: 50_000, esperadoCentavos: 60_000, contadoCentavos: 60_000, retiroBancoCentavos: 20_000 });
    for (const extra of [{}, { contadoDesglose: null }, { retiroDesglose: [p(200, 1)], retiroRecibe: 'Persona Prueba' }]) {
      const r = await cerrar('admin.demo', { ...cuerpo, ...extra });
      expect([r.status, r.body]).toEqual([422, REQUERIDO]);
    }
    // Una caja vacía sí se cuenta: `[]` es un desglose de $0.
    expect((await cerrar('admin.demo', { ...cuerpo, contadoCentavos: 0, retiroBancoCentavos: 0, contadoDesglose: [] })).body.codigo).toBe('OBSERVACIONES_REQUERIDAS');
    expect(await cuantos()).toBe(0);
  });

  it('AC-6: un cierre anterior, sin desglose, conserva su fórmula y va sin desglose', async () => {
    const r = await cerrarViejo(e.api('admin.demo'), db, await conCajaInicial(db, norte, { fecha: '2026-11-02', saldoInicialCentavos: 50_000, esperadoCentavos: 60_000, contadoCentavos: 55_000, retiroBancoCentavos: 20_000, observaciones: 'Faltaron 50 pesos' }));
    expect(r.status).toBe(200);
    // Esperado − retiro (40,000), no contado − retiro (35,000).
    expect(r.body.cierre).toMatchObject({
      diferenciaCentavos: -5_000, saldoCalculadoCentavos: 40_000, saldoAContinuarCentavos: 40_000,
      contadoDesglose: null, retiroDesglose: null, retiroRecibe: null, ajusteDesglose: null, saldoDesglose: null,
    });
    const f = await fila('2026-11-02');
    expect([f.contado_desglose, 'desglose' in f.resumen.cifras]).toEqual([null, false]);
    const caja = (await e.api('super.norte').get(`${V}/reportes/cierre?fecha=2026-11-02`)).body.efectivoEnCaja;
    expect([caja.saldoCalculadoCentavos, 'desglose' in caja]).toEqual([40_000, false]);
  });

  it('AC-1 y AC-4: 3 de $200 y 50 monedas de $5 son $850.00; cierra sin retiro; arrastra de un cierre anterior', async () => {
    expect(await dia('2026-11-03')).toMatchObject({ saldoInicial: { centavos: 40_000 }, esperadoCentavos: 85_000 });
    const base = { fecha: '2026-11-03', esperadoCentavos: 85_000, contadoCentavos: 85_000, retiroBancoCentavos: 0 };
    const mal = await cerrar('super.norte', { ...base, contadoDesglose: [p(200, 3), p(5, 49)] });
    expect([mal.status, mal.body.codigo, mal.body.detalles]).toEqual([422, 'DESGLOSE_NO_COINCIDE', { campo: 'contadoDesglose', desgloseCentavos: 84_500, declaradoCentavos: 85_000 }]);
    for (const [contadoDesglose, estado, codigo] of [
      [[p(200, 3), p(5, 50), p(5, 0)], 422, 'DESGLOSE_INVALIDO'],
      [[p(25, 34)], 400, 'VALIDACION'],
      [[p(200, 4.25)], 400, 'VALIDACION'],
      [[p(200, 5), p(5, -30)], 400, 'VALIDACION'],
    ] as const) {
      const r = await cerrar('super.norte', { ...base, contadoDesglose });
      expect([r.status, r.body.codigo]).toEqual([estado, codigo]);
    }
    const ok = await cerrar('super.norte', { ...base, contadoDesglose: [p(5, 50), p(200, 3), p(1000, 0)] });
    expect(ok.status).toBe(201);
    expect(ok.body.cierre).toMatchObject({
      contadoCentavos: 85_000, diferenciaCentavos: 0, saldoAContinuarCentavos: 85_000,
      contadoDesglose: [p(200, 3), p(5, 50)], retiroDesglose: null, retiroRecibe: null, saldoDesglose: [p(200, 3), p(5, 50)],
    });
  });

  it('AC-3 y AC-4: retirar más piezas de las contadas o sin nombre da 422 y no guarda nada', async () => {
    // Saldo inicial 85,000 + neto del 4 sin cerrar (10,000 − 3,050) + 163,050 = 255,000; se cuentan 5 de $500: faltan $50.
    expect(await dia('2026-11-05')).toMatchObject({ saldoInicial: { centavos: 91_950, diasSinCerrar: [{ fecha: '2026-11-04', netoCentavos: 6_950 }] }, esperadoCentavos: 255_000 });
    const base = { fecha: '2026-11-05', esperadoCentavos: 255_000, contadoCentavos: 250_000, contadoDesglose: [p(500, 4), p(200, 2), p(100, 1)], observaciones: 'Faltaron 50 pesos', retiroRecibe: 'Persona Prueba' };
    const antes = await cuantos();
    const cinco = { ...base, contadoDesglose: [p(500, 5)] };
    const seis = await cerrar('super.norte', { ...cinco, retiroBancoCentavos: 300_000, retiroDesglose: [p(500, 6)] });
    expect([seis.status, seis.body.codigo, seis.body.detalles.denominaciones]).toEqual([422, 'RETIRO_MAYOR_QUE_CONTADO', [{ denominacionCentavos: 50_000, contadas: 5, retiradas: 6 }]]);
    // El total sí alcanza (1,500 de 2,500), pero no hay billetes de $1000.
    const sinBillete = await cerrar('super.norte', { ...cinco, retiroBancoCentavos: 150_000, retiroDesglose: [p(1000, 1), p(500, 1)] });
    expect([sinBillete.status, sinBillete.body.codigo]).toEqual([422, 'RETIRO_MAYOR_QUE_CONTADO']);
    for (const [cambio, codigo] of [
      [{ retiroRecibe: '  ' }, 'RETIRO_SIN_RECIBE'],
      [{ retiroRecibe: undefined }, 'RETIRO_SIN_RECIBE'],
      [{ retiroDesglose: undefined }, 'DESGLOSE_REQUERIDO'],
      [{ retiroBancoCentavos: 0, retiroDesglose: [] }, 'RETIRO_SIN_MONTO'],
      [{ observaciones: undefined }, 'OBSERVACIONES_REQUERIDAS'],
    ] as const) {
      const r = await cerrar('super.norte', { ...cinco, retiroBancoCentavos: 100_000, retiroDesglose: [p(500, 2)], ...cambio });
      expect([JSON.stringify(cambio), r.status, r.body.codigo]).toEqual([JSON.stringify(cambio), 422, codigo]);
    }
    expect((await cerrar('super.norte', { ...cinco, retiroBancoCentavos: 100_000, retiroDesglose: [p(500, 2)], retiroRecibe: 'x'.repeat(81) })).status).toBe(400);
    expect(await cuantos()).toBe(antes);
  });

  it('AC-2: con faltante de $50 el corte lo muestra y el día siguiente arranca con lo contado; el reporte lo explica', async () => {
    const r = await cerrar('super.norte', {
      fecha: '2026-11-05', esperadoCentavos: 255_000, contadoCentavos: 250_000, contadoDesglose: [p(500, 5)], observaciones: 'Faltaron 50 pesos',
      retiroBancoCentavos: 100_000, retiroDesglose: [p(500, 2)], retiroRecibe: ' Persona Prueba ',
    });
    expect(r.status).toBe(201);
    expect(r.body.cierre).toMatchObject({
      diferenciaCentavos: -5_000, saldoCalculadoCentavos: 150_000, saldoAContinuarCentavos: 150_000,
      contadoDesglose: [p(500, 5)], retiroDesglose: [p(500, 2)], retiroRecibe: 'Persona Prueba', saldoDesglose: [p(500, 3)],
    });
    // Con la fórmula anterior serían 155,000 y el faltante saldría otra vez.
    expect(await dia('2026-11-06')).toMatchObject({ saldoInicial: { centavos: 150_000, desdeCierre: '2026-11-05' }, esperadoCentavos: 150_000 });
    // Y desde un día más adelante, con el 6 sin cerrar y sin movimientos.
    expect((await dia('2026-11-07')).saldoInicial).toMatchObject({ centavos: 150_000, diasSinCerrar: [] });
    const caja = (await e.api('super.norte').get(`${V}/reportes/cierre?fecha=2026-11-05`)).body.efectivoEnCaja;
    expect(caja.desglose).toEqual({ contado: [p(500, 5)], retiro: [p(500, 2)], retiroRecibe: 'Persona Prueba', ajuste: [], correccion: [], saldo: [p(500, 3)] });
    expect(caja.saldoInicialCentavos + caja.efectivoCobradoCentavos - caja.gastosEfectivoCentavos + caja.diferenciaCentavos - caja.retiroBancoCentavos).toBe(caja.saldoCalculadoCentavos);
  });

  it('R-3: el supervisor pide el ajuste por denominación, el administrador lo autoriza y el arrastre lo usa', async () => {
    const id = (await fila('2026-11-05')).id;
    for (const [cuerpo, codigo] of [
      [{ ajusteCentavos: 5_000 }, 'DESGLOSE_REQUERIDO'],
      [{ ajusteCentavos: 5_000, ajusteDesglose: [p(20, 1)] }, 'DESGLOSE_NO_COINCIDE'],
      [{ ajusteCentavos: -200_000, ajusteDesglose: [p(500, -4)] }, 'AJUSTE_MAYOR_QUE_SALDO'],
      [{ ajusteCentavos: 0, ajusteDesglose: [p(500, 1), p(1000, -0.5)] }, 'VALIDACION'],
      [{ ajusteCentavos: 0, ajusteDesglose: [] }, 'AJUSTE_SIN_CAMBIO'],
    ] as const) {
      expect([codigo, (await ajustar('super.norte', id, cuerpo)).body.codigo]).toEqual([codigo, codigo]);
    }
    const piezas = [p(500, -1), p(50, 11)];
    const pide = await ajustar('super.norte', id, { ajusteCentavos: 5_000, ajusteDesglose: piezas });
    expect([pide.status, pide.body.ajustePendiente.ajusteDesglose, pide.body.cierre.ajusteDesglose]).toEqual([201, piezas, null]);
    const sol = pide.body.ajustePendiente.solicitudId;
    const bandeja = (await e.api('admin.demo').get(`${V}/solicitudes?estado=pendiente`)).body.items.find((x: { id: string }) => x.id === sol);
    expect(bandeja.cierreAjuste).toMatchObject({ ajusteCentavos: 5_000, ajusteDesglose: piezas });
    expect((await e.api('admin.demo').post(`${V}/solicitudes/${sol}/aprobar`, {})).status).toBe(200);
    expect((await dia('2026-11-05')).cierre).toMatchObject({ saldoAContinuarCentavos: 155_000, ajusteDesglose: piezas, saldoDesglose: [p(500, 2), p(50, 11)] });

    // El mismo total en otras piezas sí es un cambio; repetirlo no; y dejarlo en 0 limpia el desglose.
    expect((await ajustar('admin.demo', id, { ajusteCentavos: 5_000, ajusteDesglose: [p(50, 1)], versionVista: 2 })).body.cierre.saldoDesglose).toEqual([p(500, 3), p(50, 1)]);
    expect((await ajustar('admin.demo', id, { ajusteCentavos: 5_000, ajusteDesglose: [p(50, 1)], versionVista: 3 })).body.codigo).toBe('AJUSTE_SIN_CAMBIO');
    const cero = await ajustar('admin.demo', id, { ajusteCentavos: 0, ajusteDesglose: [], versionVista: 3 });
    expect([cero.status, cero.body.cierre.saldoAContinuarCentavos, cero.body.cierre.ajusteDesglose]).toEqual([201, 150_000, null]);
    // Un supervisor también puede pedir que vuelva a 0 (la solicitud guarda `{}` y al autorizarla no se pide el desglose otra vez).
    await ajustar('admin.demo', id, { ajusteCentavos: 5_000, ajusteDesglose: [p(50, 1)], versionVista: 4 });
    const aCero = await ajustar('super.norte', id, { ajusteCentavos: 0, ajusteDesglose: [], versionVista: 5 });
    expect((await e.api('admin.demo').post(`${V}/solicitudes/${aCero.body.ajustePendiente.solicitudId}/aprobar`, {})).status).toBe(200);
    expect((await dia('2026-11-06')).saldoInicial.centavos).toBe(150_000);
  });

  it('AC-6: un cierre sin desglose después de uno con desglose usa su fórmula; su ajuste va solo en pesos', async () => {
    const r = await cerrarViejo(e.api('super.norte'), db, { fecha: '2026-11-06', esperadoCentavos: 150_000, contadoCentavos: 149_000, retiroBancoCentavos: 50_000, observaciones: 'Faltaron 10 pesos' });
    expect([r.status, r.body.cierre.saldoAContinuarCentavos, r.body.cierre.contadoDesglose]).toEqual([200, 100_000, null]);
    expect((await ajustar('admin.demo', r.body.cierre.id, { ajusteCentavos: -1_000, ajusteDesglose: [p(10, -1)] })).body.codigo).toBe('DESGLOSE_NO_APLICA');
    expect((await ajustar('admin.demo', r.body.cierre.id, { ajusteCentavos: -1_000 })).body.cierre.saldoAContinuarCentavos).toBe(99_000);
    // El primer cierre no cambió ni una cifra con todo lo que vino después.
    expect((await dia('2026-11-02')).cierre).toMatchObject({ contadoCentavos: 55_000, diferenciaCentavos: -5_000, saldoCalculadoCentavos: 40_000, saldoAContinuarCentavos: 40_000 });
  });

  it('dos cierres simultáneos del mismo día: uno cierra y los demás reciben 409 DIA_CERRADO', async () => {
    const cuerpo = { fecha: '2026-11-07', esperadoCentavos: 104_000, contadoCentavos: 104_000, contadoDesglose: [p(1000, 1), p(20, 2)], retiroBancoCentavos: 0 };
    const rs = await Promise.all(['admin.demo', 'super.norte', 'admin.demo', 'super.norte'].map((u) => cerrar(u, cuerpo)));
    expect(rs.map((r) => [r.status, r.body.codigo ?? null]).sort()).toEqual([[201, null], [409, 'DIA_CERRADO'], [409, 'DIA_CERRADO'], [409, 'DIA_CERRADO']]);
    const n = (await db.query("SELECT count(*)::int AS n FROM cierres_caja WHERE privada_id = $1 AND fecha = '2026-11-07'", [norte])).rows[0].n;
    expect(n).toBe(1);
  });

  it('los candados también están en la base (CHECK)', async () => {
    const cambia = (sql: string, valores: unknown[] = []) => sinCongelar(db, () => db.query(`UPDATE cierres_caja SET ${sql} WHERE privada_id = '${norte}' AND fecha = '2026-11-05'`, valores));
    const DESGLOSE = 'cierres_caja_desglose_ck';
    const casos: [string, unknown[], string][] = [
      [`contado_desglose = '{"50000": 4}'`, [], DESGLOSE], // no suma
      [`contado_desglose = '{"50000": 4, "25000": 2}'`, [], DESGLOSE], // fuera del catálogo
      [`contado_desglose = '{"100000": 2.5}'`, [], DESGLOSE],
      [`contado_desglose = '{"50000": 6, "10000": -5}'`, [], DESGLOSE],
      [`contado_desglose = '{"50000": "5"}'`, [], DESGLOSE],
      [`contado_desglose = 'null'`, [], DESGLOSE],
      ['retiro_recibe = NULL', [], DESGLOSE],
      ["retiro_recibe = ' '", [], DESGLOSE],
      ['retiro_recibe = $1', ['x'.repeat(81)], DESGLOSE],
      ['retiro_desglose = NULL', [], DESGLOSE],
      [`retiro_desglose = '{"100000": 1}'`, [], 'cierres_caja_desglose_saldo_ck'], // suma bien, pero no se contó ninguno de $1000
      // Lo mismo aunque un ajuste compense y lo que queda no sea negativo: retirar más de lo contado nunca pasa.
      [`retiro_desglose = '{"100000": 1}', ajuste_desglose = '{"100000": 1, "50000": -2}'`, [], 'cierres_caja_desglose_saldo_ck'],
      [`ajuste_desglose = '{"50000": -4, "100000": 2}'`, [], 'cierres_caja_desglose_saldo_ck'],
      [`ajuste_desglose = '{"50": 1}'`, [], DESGLOSE],
      ['observaciones = NULL', [], 'cierres_caja_observaciones_ck'],
      ['saldo_calculado_centavos = esperado_centavos - retiro_banco_centavos, saldo_a_continuar_centavos = esperado_centavos - retiro_banco_centavos + ajuste_saldo_centavos', [], 'cierres_caja_saldo_calculado_ck'],
    ];
    for (const [sql, valores, constraint] of casos) {
      const error = await cambia(sql, valores).then(() => null, (x: { code: string; constraint: string }) => [x.code, x.constraint]);
      expect([sql, error]).toEqual([sql, ['23514', constraint]]);
    }
    await expect(sinCongelar(db, () => db.query("UPDATE cierres_caja SET retiro_recibe = 'x' WHERE privada_id = $1 AND fecha = '2026-11-02'", [norte]))).rejects.toMatchObject({ code: '23514', constraint: DESGLOSE });
    await expect(db.query("UPDATE solicitudes SET ajuste_desglose = '{\"50\": 1}' WHERE tipo = 'cierre_ajuste'")).rejects.toMatchObject({ code: '23514', constraint: 'solicitudes_ajuste_desglose_ck' });
  });

  it('D8: una diferencia de 49 centavos se guarda y se muestra sin observaciones; de 50 en adelante se piden', async () => {
    await ticket('2026-11-08 09:00', 1_049);
    const cuerpo = { fecha: '2026-11-08', esperadoCentavos: 105_049, retiroBancoCentavos: 0 };
    const faltan = await cerrar('super.norte', { ...cuerpo, contadoCentavos: 104_950, contadoDesglose: [p(1000, 1), p(20, 2), p(5, 1), p(2, 2), p(0.5, 1)] });
    expect([faltan.status, faltan.body.codigo, faltan.body.detalles]).toEqual([422, 'OBSERVACIONES_REQUERIDAS', { diferencia: -99 }]);
    const ok = await cerrar('super.norte', { ...cuerpo, contadoCentavos: 105_000, contadoDesglose: [p(1000, 1), p(50, 1)] });
    expect([ok.status, ok.body.cierre.diferenciaCentavos, ok.body.cierre.observaciones, ok.body.cierre.saldoAContinuarCentavos]).toEqual([201, -49, null, 105_000]);
    expect((await dia('2026-11-09')).saldoInicial.centavos).toBe(105_000);

    // El mismo borde en la base: 49 pasa y 50 no, de más o de menos.
    const conDiferencia = async (n: number) => {
      await db.query('BEGIN');
      try {
        await db.query('SET LOCAL session_replication_role = replica'); // sin el trigger que congela el corte (spec 057); el CHECK sigue
        return await db.query("UPDATE cierres_caja SET efectivo_cobrado_centavos = efectivo_cobrado_centavos + $2, esperado_centavos = esperado_centavos + $2, diferencia_centavos = $3 WHERE privada_id = $1 AND fecha = '2026-11-08'", [norte, -49 - n, n])
          .then((r) => r.rowCount, (x: { constraint: string }) => x.constraint);
      } finally {
        await db.query('ROLLBACK');
      }
    };
    const pide = 'cierres_caja_observaciones_ck';
    expect([await conDiferencia(-49), await conDiferencia(49), await conDiferencia(-50), await conDiferencia(50)]).toEqual([1, 1, pide, pide]);
  });

  it('spec 054: Mes y Año suman lo mismo que los cortes de cada día, con y sin desglose y con diferencias de centavos', async () => {
    await ticket('2026-11-09 09:00', 970);
    const sobran30c = await cerrar('super.norte', { fecha: '2026-11-09', esperadoCentavos: 105_970, contadoCentavos: 106_000, contadoDesglose: [p(1000, 1), p(50, 1), p(10, 1)], retiroBancoCentavos: 0 });
    expect([sobran30c.status, sobran30c.body.cierre?.diferenciaCentavos, sobran30c.body.cierre?.observaciones]).toEqual([201, 30, null]);
    const sobran7 = await cerrar('super.norte', {
      fecha: '2026-11-10', esperadoCentavos: 106_000, contadoCentavos: 106_700, contadoDesglose: [p(1000, 1), p(50, 1), p(10, 1), p(5, 1), p(2, 1)], observaciones: 'Sobraron 7 pesos',
      retiroBancoCentavos: 100_000, retiroDesglose: [p(1000, 1)], retiroRecibe: 'Persona Prueba',
    });
    expect([sobran7.status, sobran7.body.cierre?.saldoAContinuarCentavos]).toEqual([201, 6_700]);

    const reporte = async (ruta: string) => (await e.api('super.norte').get(`${V}/reportes/${ruta}`)).body;
    const mes = await reporte('mes?mes=2026-11');
    // Retiros: 200 (sin desglose) + 1,000 + 500 (sin desglose) + 1,000. Faltó 50 + 50 + 10 + 0.49; sobró 0.30 + 7. El 4 quedó sin cerrar.
    const cortes = { diasCerrados: 8, diasSinCerrar: 1, retiroCentavos: 270_000, faltantesCentavos: 11_049, sobrantesCentavos: 730, diasConCambios: 0, efectoPosteriorCentavos: 0, cortesCorregidos: 0, faltantesAlCerrarCentavos: 11_049, sobrantesAlCerrarCentavos: 730, cambioDesdeAntes: false };
    expect(mes.cortes).toEqual(cortes);
    expect((await reporte('anio?anio=2026')).cortes).toMatchObject({ diasCerrados: 8, retiroCentavos: 270_000, faltantesCentavos: 11_049, sobrantesCentavos: 730, diasConCambios: 0 });

    // El oráculo es el reporte de cada día.
    let [retiro, faltantes, sobrantes, neto] = [0, 0, 0, 0];
    for (const f of mes.filas as { clave: string; netoCentavos: number }[]) {
      const d = await reporte(`cierre?fecha=${f.clave}`);
      expect([f.clave, f.netoCentavos]).toEqual([f.clave, d.resultados.dia.granTotal]);
      retiro += d.efectivoEnCaja?.retiroBancoCentavos ?? 0;
      faltantes += Math.max(0, -(d.efectivoEnCaja?.diferenciaCentavos ?? 0));
      sobrantes += Math.max(0, d.efectivoEnCaja?.diferenciaCentavos ?? 0);
      neto += f.netoCentavos;
    }
    expect([retiro, faltantes, sobrantes]).toEqual([cortes.retiroCentavos, cortes.faltantesCentavos, cortes.sobrantesCentavos]);
    // Las diferencias y los retiros van aparte: no cambian el neto del mes.
    expect(mes.resultados.granTotal).toBe(neto);
  });
});
