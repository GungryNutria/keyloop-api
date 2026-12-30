import { Client } from 'pg';
import { escenarioHttp } from './arnes';
import { cerrarViejo, contando, enPiezas, ponerCajaInicial, type CuerpoCierre } from './escenarios/corte';

/**
 * Spec 011: cierre de caja (AC-1 a AC-5). Hoy = 2026-12-05 (KEYLOOP_HOY de F1); los movimientos se fechan en noviembre con SQL para
 * fijar el día local. Zona de Demo Norte: America/Mexico_City (UTC−6), así 23:30 locales caen al día siguiente en UTC (D-T2).
 * Datos sintéticos (nada del Excel). Las pruebas van en orden: cada una parte del estado que dejó la anterior.
 * Los cierres quedan sin desglose (`cerrarViejo`), como los de antes de la spec 053: se leen, se arrastran y se ajustan igual que siempre.
 */
describe('cierres de caja (spec 011: AC-1 a AC-5)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  const V = '/api/v1';
  const TZ = 'America/Mexico_City';
  let folio = 70_000;
  let folioGasto = 9_000;
  let norte: string;
  let empresa: string;
  /** El ticket en efectivo y el gasto del 2026-11-05 que entran al snapshot (AC-5 los anula y cancela después del cierre). */
  let ticket5: string;
  let gasto5: string;

  /** Un ticket con `creado_en` en la hora local indicada (AAAA-MM-DD HH:MM). */
  const ticket = async (local: string, metodo: string, total: number, estado = 'vigente'): Promise<string> => {
    const r = await db.query(
      `INSERT INTO tickets (empresa_id, privada_id, folio, estado, titular_id, cajero_id, tarifa_id, metodo, subtotal_centavos, extras_centavos, base_iva_centavos, iva_centavos, total_centavos, idempotency_key, creado_en,
                            anulado_en, anulado_por, anulado_motivo, anulado_autorizo_por)
       SELECT $1, $2, CASE WHEN $3::text = 'en_espera' THEN NULL ELSE $4::bigint END, $3::text, $5, $6, t.id, $7, $8, 0, $8, 0, $8, gen_random_uuid()::text, ($9::timestamp AT TIME ZONE $10),
              CASE WHEN $3::text = 'anulado' THEN ($9::timestamp AT TIME ZONE $10) + interval '5 minutes' END, CASE WHEN $3::text = 'anulado' THEN $6::uuid END,
              CASE WHEN $3::text = 'anulado' THEN 'prueba' END, CASE WHEN $3::text = 'anulado' THEN $11::uuid END
       FROM tarifas t WHERE t.privada_id = $2 LIMIT 1 RETURNING id`,
      [empresa, norte, estado, ++folio, e.ids.titulares.ana, e.ids.usuarios['caja.norte'], metodo, total, local, TZ, e.ids.usuarios['super.norte']],
    );
    return r.rows[0].id;
  };
  const gasto = async (local: string, monto: number, estado = 'registrado'): Promise<string> => {
    const cancelado = estado === 'cancelado';
    const r = await db.query(
      `INSERT INTO gastos (empresa_id, privada_id, folio, monto_centavos, concepto, usuario_id, idempotency_key, creado_en, estado, cancelado_en, cancelado_por, cancelado_motivo, cancelado_autorizo_por)
       VALUES ($1, $2, $3, $4, 'Gasto de prueba', $5, gen_random_uuid()::text, ($6::timestamp AT TIME ZONE $7), $8,
               CASE WHEN $9 THEN now() END, CASE WHEN $9 THEN $5::uuid END, CASE WHEN $9 THEN 'prueba' END, CASE WHEN $9 THEN $10::uuid END) RETURNING id`,
      [empresa, norte, ++folioGasto, monto, e.ids.usuarios['caja.norte'], local, TZ, estado, cancelado, e.ids.usuarios['super.norte']],
    );
    return r.rows[0].id;
  };
  const dia = (u: string, fecha: string) => e.api(u).get(`${V}/cierres/dia?fecha=${fecha}`);
  const cerrar = (u: string, cuerpo: CuerpoCierre) => e.api(u).post(`${V}/cierres`, contando(cuerpo));
  const ajustar = (u: string, id: string, cuerpo: object) => e.api(u).post(`${V}/cierres/${id}/ajuste`, cuerpo);
  const fila = async (fecha: string) => (await db.query('SELECT * FROM cierres_caja WHERE privada_id = $1 AND fecha = $2', [norte, fecha])).rows[0];
  const cuantos = async () => (await db.query('SELECT count(*)::int AS n FROM cierres_caja')).rows[0].n as number;

  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte']);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
    norte = e.ids.privadas.norte;
    empresa = e.ids.empresas.innovaccess;
    await db.query('UPDATE privadas SET zona_horaria = $1 WHERE id = $2', [TZ, norte]);
    // 2026-11-01 20:00 local = 11-02 02:00 UTC (con UTC caería el 02); 2026-11-02 23:30 local = 11-03 05:30 UTC (con UTC caería el 03).
    await ticket('2026-11-01 20:00', 'efectivo', 99_900);
    await ticket('2026-11-02 09:00', 'efectivo', 10_000);
    await ticket('2026-11-02 23:30', 'efectivo', 5_000);
    await ticket('2026-11-02 12:00', 'tarjeta', 7_500);
    await ticket('2026-11-02 13:00', 'efectivo', 2_000, 'anulado');
    await ticket('2026-11-02 14:00', 'efectivo', 3_000, 'en_espera');
    await gasto('2026-11-02 10:00', 1_500);
    await gasto('2026-11-02 11:00', 700, 'cancelado');
  });
  afterAll(async () => {
    await db.end();
    await e.cerrar();
  });

  it('AC-4: el cajero recibe 403 en un día que no es hoy (spec 053, D9) y al ajustar', async () => {
    expect((await dia('caja.norte', '2026-11-02')).body.codigo).toBe('SOLO_DIA_DE_HOY');
    expect((await cerrar('caja.norte', { fecha: '2026-11-02', esperadoCentavos: 0, contadoCentavos: 0, retiroBancoCentavos: 0 })).status).toBe(403);
    expect((await ajustar('caja.norte', '00000000-0000-4000-8000-000000000001', { ajusteCentavos: 1, motivo: 'x' })).status).toBe(403);
  });

  it('AC-3: el día abierto usa el día local (límites con zona), solo efectivo vigente y gastos registrados; primer cierre sin saldo', async () => {
    await db.query('DELETE FROM cajas_iniciales');
    const r = await dia('super.norte', '2026-11-02');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      fecha: '2026-11-02', hoy: '2026-12-05', estado: 'abierto', cajaConfigurada: false, saldoInicial: null,
      efectivoCobradoCentavos: 15_000, gastosEfectivoCentavos: 1_500, esperadoCentavos: null,
      ticketsEfectivo: 2, gastosRegistrados: 1, gastosCancelados: 1, cierre: null, movimientosPosteriores: [], ajustePendiente: null,
      ultimoCierreFecha: null, primerCierreFecha: null,
    });
    // El ticket de las 20:00 del 1 (02:00 UTC del 2) es del día 1.
    expect((await dia('super.norte', '2026-11-01')).body.efectivoCobradoCentavos).toBe(99_900);
    expect((await dia('super.norte', '2026-12-06')).body.codigo).toBe('FECHA_FUTURA');
    expect((await dia('super.norte', '2026-02-30')).status).toBe(400);
  });

  it('AC-2: primer cierre: con la caja configurada; 409 CIFRAS_CAMBIARON, 422 de retiro, observaciones y fecha futura', async () => {
    const base = { fecha: '2026-11-02', esperadoCentavos: 63_500, contadoCentavos: 63_000, retiroBancoCentavos: 40_000, observaciones: 'Faltaron 5 pesos' };
    // Sin la caja configurada (SCRUM-82) no cierra nadie, tampoco el administrador.
    await db.query('DELETE FROM cajas_iniciales');
    for (const u of ['super.norte', 'admin.demo']) {
      const r = await cerrar(u, base);
      expect([u, r.status, r.body.codigo, r.body.mensaje]).toEqual([u, 422, 'CAJA_SIN_CONFIGURAR', expect.stringContaining('Configuración › Caja')]);
    }
    await ponerCajaInicial(db, e.ids.privadas.norte, '2026-11-02', 50_000);
    const casos: [object, number, string][] = [
      [{ esperadoCentavos: 63_000 }, 409, 'CIFRAS_CAMBIARON'],
      [{ observaciones: '  ' }, 422, 'OBSERVACIONES_REQUERIDAS'],
      [{ fecha: '2026-12-06' }, 422, 'FECHA_FUTURA'],
    ];
    for (const [cambio, estado, codigo] of casos) {
      const r = await cerrar('admin.demo', { ...base, ...cambio });
      expect([JSON.stringify(cambio), r.status, r.body.codigo]).toEqual([JSON.stringify(cambio), estado, codigo]);
    }
    const crudo = async (cambio: object) => (await e.api('admin.demo').post(`${V}/cierres`, { ...contando(base), ...cambio })).body.codigo;
    expect(await crudo({ retiroBancoCentavos: 63_050, retiroDesglose: enPiezas(63_050) })).toBe('RETIRO_MAYOR_QUE_CONTADO');
    expect(await crudo({ contadoCentavos: -1 })).toBe('VALIDACION');
    expect((await cerrar('admin.demo', { ...base, esperadoCentavos: 1 })).body.detalles).toEqual({ esperadoCentavos: 63_500, declaradoCentavos: 1 });
    expect(await cuantos()).toBe(0);

    const ok = await cerrarViejo(e.api('admin.demo'), db, base);
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({
      estado: 'cerrado', esUltimoCierre: true, saldoInicial: { centavos: 50_000, origen: 'configuracion', desdeCierre: null, diasSinCerrar: [] },
      esperadoCentavos: 63_500, ticketsEfectivo: 2, gastosRegistrados: 1, gastosCancelados: 1,
      cierre: { fecha: '2026-11-02', contadoCentavos: 63_000, diferenciaCentavos: -500, retiroBancoCentavos: 40_000, saldoCalculadoCentavos: 23_500, ajusteSaldoCentavos: 0, saldoAContinuarCentavos: 23_500, observaciones: 'Faltaron 5 pesos', cerradoPor: { id: e.ids.usuarios['admin.demo'] }, ajuste: null },
      movimientosPosteriores: [], efectoPosteriorCentavos: 0, saldoConMovimientosCentavos: 23_500,
    });
    // D-1: saldo calculado = esperado − retiro (23,500), no contado − retiro (23,000).
    const f = await fila('2026-11-02');
    expect([Number(f.saldo_calculado_centavos), Number(f.saldo_a_continuar_centavos), f.resumen.version, f.resumen.porMetodo]).toEqual([
      23_500, 23_500, 1, { efectivo: { tickets: 2, centavos: 15_000 }, tarjeta: { tickets: 1, centavos: 7_500 }, transferencia: { tickets: 0, centavos: 0 } },
    ]);
    expect((await db.query("SELECT accion FROM bitacora WHERE entidad = 'cierre' AND entidad_id = $1", [f.id])).rows).toEqual([{ accion: 'cerrar' }]);

    const otra = await cerrar('admin.demo', { ...base });
    expect([otra.status, otra.body.codigo]).toEqual([409, 'DIA_CERRADO']);
  });

  it('AC-2: arrastre con un día sin cerrar (D-2); sin saldo inicial capturado; fuera de orden y anterior al primer cierre', async () => {
    await ticket('2026-11-03 10:00', 'efectivo', 6_000);
    await gasto('2026-11-03 11:00', 2_200);
    ticket5 = await ticket('2026-11-05 09:00', 'efectivo', 1_000);
    gasto5 = await gasto('2026-11-05 09:30', 500);
    const r = await dia('super.norte', '2026-11-05');
    // 23,500 + (6,000 − 2,200) del 3 (el ticket de las 23:30 del 2 no entra) = 27,300; 11-04 sin movimientos.
    expect(r.body).toMatchObject({
      estado: 'abierto', cajaConfigurada: true, ultimoCierreFecha: '2026-11-02', primerCierreFecha: '2026-11-02',
      saldoInicial: { centavos: 27_300, origen: 'arrastre', desdeCierre: '2026-11-02', diasSinCerrar: [{ fecha: '2026-11-03', efectivoCentavos: 6_000, gastosCentavos: 2_200, netoCentavos: 3_800 }] },
      efectivoCobradoCentavos: 1_000, gastosEfectivoCentavos: 500, esperadoCentavos: 27_800,
    });
    const cuerpo = { fecha: '2026-11-05', esperadoCentavos: 27_800, contadoCentavos: 27_800, retiroBancoCentavos: 0 };
    const ok = await cerrarViejo(e.api('super.norte'), db, cuerpo);
    expect([ok.status, ok.body.cierre.diferenciaCentavos, ok.body.cierre.observaciones, ok.body.cierre.saldoAContinuarCentavos]).toEqual([200, 0, null, 27_800]);
    expect((await dia('super.norte', '2026-11-02')).body.esUltimoCierre).toBe(false);

    const fuera = await cerrar('super.norte', { ...cuerpo, fecha: '2026-11-03', esperadoCentavos: 27_300 });
    expect([fuera.status, fuera.body.codigo]).toEqual([409, 'CIERRE_FUERA_DE_ORDEN']);
    const d3 = (await dia('super.norte', '2026-11-03')).body;
    expect([d3.estado, d3.saldoInicial.centavos, d3.esperadoCentavos]).toEqual(['fueraDeOrden', 23_500, 27_300]);
    const d1 = (await dia('super.norte', '2026-11-01')).body;
    expect([d1.estado, d1.saldoInicial, d1.cajaConfigurada]).toEqual(['fueraDeOrden', null, true]);
  });

  it('AC-5: el snapshot no cambia; anulaciones, cancelaciones y cobros después del cierre salen como movimientos posteriores (D-12)', async () => {
    const antes = (await fila('2026-11-05')).resumen;
    await db.query("UPDATE tickets SET estado = 'anulado', anulado_en = ('2026-11-05 20:00'::timestamp AT TIME ZONE $2), anulado_por = $3, anulado_motivo = 'x', anulado_autorizo_por = $4 WHERE id = $1",
      [ticket5, TZ, e.ids.usuarios['caja.norte'], e.ids.usuarios['super.norte']]);
    await db.query("UPDATE gastos SET estado = 'cancelado', cancelado_en = ('2026-11-05 20:10'::timestamp AT TIME ZONE $2), cancelado_por = $3, cancelado_motivo = 'x', cancelado_autorizo_por = $4 WHERE id = $1",
      [gasto5, TZ, e.ids.usuarios['caja.norte'], e.ids.usuarios['super.norte']]);
    await ticket('2026-11-05 22:00', 'efectivo', 2_000);
    await ticket('2026-11-05 22:05', 'tarjeta', 3_000);

    const r = (await dia('super.norte', '2026-11-05')).body;
    // Snapshot intacto: con recálculo en vivo el efectivo sería 2,000 y los gastos 0.
    expect([r.estado, r.efectivoCobradoCentavos, r.gastosEfectivoCentavos, r.esperadoCentavos]).toEqual(['cerrado', 1_000, 500, 27_800]);
    expect(r.movimientosPosteriores.map((x: { tipo: string; metodo: string | null; hora: string; efectoCentavos: number }) => [x.tipo, x.metodo, x.hora, x.efectoCentavos])).toEqual([
      ['ticket_anulado', 'efectivo', '20:00', -1_000],
      ['gasto_cancelado', null, '20:10', 500],
      ['ticket_cobrado', 'efectivo', '22:00', 2_000],
      ['ticket_cobrado', 'tarjeta', '22:05', 0],
    ]);
    expect([r.efectoPosteriorCentavos, r.saldoConMovimientosCentavos, r.gastosCancelados]).toEqual([1_500, 29_300, 0]);
    expect((await fila('2026-11-05')).resumen).toEqual(antes);
  });

  it('AC-4: ajuste: sin motivo 422; solo el último cierre; el supervisor solicita y solo un admin autoriza; bloquea el día siguiente', async () => {
    const c5 = (await fila('2026-11-05')).id;
    const c2 = (await fila('2026-11-02')).id;
    expect((await ajustar('super.norte', c5, { ajusteCentavos: 1_500 })).body.codigo).toBe('MOTIVO_REQUERIDO');
    expect((await ajustar('super.norte', c5, { ajusteCentavos: 1_500, motivo: '   ' })).status).toBe(422);
    expect((await ajustar('super.norte', c2, { ajusteCentavos: 1_500, motivo: 'x' })).body.codigo).toBe('NO_ES_ULTIMO_CIERRE');
    expect((await ajustar('super.norte', '00000000-0000-4000-8000-000000000009', { ajusteCentavos: 1, motivo: 'x' })).status).toBe(404);

    const pide = await ajustar('super.norte', c5, { ajusteCentavos: 1_500, motivo: '  Movimientos posteriores  ' });
    expect([pide.status, pide.body.ajustePendiente?.ajusteCentavos, pide.body.cierre.ajusteSaldoCentavos]).toEqual([201, 1_500, 0]);
    const sol = (await db.query("SELECT id, motivo, monto_centavos::int AS monto, registro_dinero_por FROM solicitudes WHERE tipo = 'cierre_ajuste' AND cierre_id = $1", [c5])).rows;
    expect(sol).toEqual([{ id: pide.body.ajustePendiente.solicitudId, motivo: 'Movimientos posteriores', monto: 1_500, registro_dinero_por: null }]);
    expect(Number((await fila('2026-11-05')).saldo_a_continuar_centavos)).toBe(27_800);
    expect((await ajustar('super.norte', c5, { ajusteCentavos: 1_000, motivo: 'otra' })).body.codigo).toBe('SOLICITUD_PENDIENTE');

    // D-6: con el ajuste pendiente no se cierra el día siguiente.
    const d6 = (await dia('super.norte', '2026-11-06')).body;
    expect(d6.ajustePendiente).toEqual({ solicitudId: sol[0].id, cierreId: c5, cierreFecha: '2026-11-05', ajusteCentavos: 1_500, movimientoCentavos: 1_500, movimientoDesglose: null });
    const bloqueado = await cerrar('super.norte', { fecha: '2026-11-06', esperadoCentavos: d6.esperadoCentavos, contadoCentavos: d6.esperadoCentavos, retiroBancoCentavos: 0 });
    expect([bloqueado.status, bloqueado.body.codigo]).toEqual([409, 'AJUSTE_PENDIENTE']);

    // API-4 y D-T5: en la bandeja con su cierre; el supervisor (solicitud.autorizar sí, cierre.modificar solo solicita) no autoriza.
    const bandeja = await e.api('admin.demo').get(`${V}/solicitudes?estado=pendiente`);
    expect(bandeja.body.items.find((x: { id: string }) => x.id === sol[0].id)).toMatchObject({
      tipo: 'cierre_ajuste', autorizable: true, montoCentavos: 1_500, motivo: 'Movimientos posteriores',
      cierreAjuste: { cierreId: c5, cierreFecha: '2026-11-05', saldoCalculadoCentavos: 27_800, ajusteCentavos: 1_500 },
    });
    expect((await e.api('super.norte').post(`${V}/solicitudes/${sol[0].id}/aprobar`, {})).body.codigo).toBe('AUTORIZADOR_INVALIDO');
    const ok = await e.api('admin.demo').post(`${V}/solicitudes/${sol[0].id}/aprobar`, {});
    expect([ok.status, ok.body.estado]).toEqual([200, 'aprobada']);
    const f = await fila('2026-11-05');
    expect([Number(f.ajuste_saldo_centavos), Number(f.saldo_a_continuar_centavos), f.motivo_ajuste, f.ajuste_solicitado_por, f.ajuste_autorizo_por]).toEqual([
      1_500, 29_300, 'Movimientos posteriores', e.ids.usuarios['super.norte'], e.ids.usuarios['admin.demo'],
    ]);
    // El arrastre lee la columna (D-13): el día 6 arranca con 29,300.
    expect((await dia('super.norte', '2026-11-06')).body).toMatchObject({ ajustePendiente: null, saldoInicial: { centavos: 29_300, desdeCierre: '2026-11-05' } });

    // El administrador ajusta directo; volver a 0 es un cambio válido; repetir el mismo ajuste no.
    const directo = await ajustar('admin.demo', c5, { ajusteCentavos: 0, motivo: ' Se revisó: no hacía falta ', versionVista: 2 });
    expect([directo.status, directo.body.cierre.saldoAContinuarCentavos, directo.body.cierre.ajuste.motivo, directo.body.ajustePendiente]).toEqual([201, 27_800, 'Se revisó: no hacía falta', null]);
    expect((await ajustar('admin.demo', c5, { ajusteCentavos: 0, motivo: 'otra vez', versionVista: 3 })).body.codigo).toBe('AJUSTE_SIN_CAMBIO');
    expect((await db.query("SELECT accion FROM bitacora WHERE entidad = 'cierre' AND entidad_id = $1 ORDER BY en, id", [c5])).rows.map((x) => x.accion)).toEqual(['cerrar', 'ajustar_saldo', 'ajustar_saldo']);
  });

  it('AC-1: CHECKs de fórmulas, UNIQUE (privada, fecha), RLS forzado y GRANT sin DELETE', async () => {
    const admin = e.ids.usuarios['admin.demo'];
    const inserta = (fecha: string, c: Record<string, number>, observaciones: string | null = null) =>
      db.query(
        `INSERT INTO cierres_caja (empresa_id, privada_id, fecha, saldo_inicial_centavos, efectivo_cobrado_centavos, gastos_efectivo_centavos, esperado_centavos,
           contado_centavos, diferencia_centavos, retiro_banco_centavos, saldo_calculado_centavos, saldo_a_continuar_centavos, observaciones, cerrado_por, resumen)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, '{"version": 1}')`,
        [empresa, norte, fecha, c.si ?? 0, c.ef ?? 0, c.ga ?? 0, c.es ?? 0, c.co ?? 0, c.di ?? 0, c.re ?? 0, c.sc ?? 0, c.sa ?? 0, observaciones, admin],
      );
    await expect(inserta('2026-10-01', { si: 100 })).rejects.toMatchObject({ code: '23514', constraint: 'cierres_caja_esperado_ck' });
    await expect(inserta('2026-10-01', { co: 100, di: 0, sc: 0 })).rejects.toMatchObject({ code: '23514', constraint: 'cierres_caja_diferencia_ck' });
    await expect(inserta('2026-10-01', { co: 100, di: 100, re: 50, sc: 0 }, 'x')).rejects.toMatchObject({ code: '23514', constraint: 'cierres_caja_saldo_calculado_ck' });
    await expect(inserta('2026-10-01', { sa: 1 })).rejects.toMatchObject({ code: '23514', constraint: 'cierres_caja_saldo_a_continuar_ck' });
    await expect(inserta('2026-10-01', { co: 100, di: 100, sc: 0 })).rejects.toMatchObject({ code: '23514', constraint: 'cierres_caja_observaciones_ck' });
    await expect(inserta('2026-10-01', { co: 10, di: 10, re: 20, sc: -20, sa: -20 }, 'x')).rejects.toMatchObject({ code: '23514', constraint: 'cierres_caja_montos_ck' });
    await expect(inserta('2026-11-02', {})).rejects.toMatchObject({ code: '23505', constraint: 'cierres_caja_fecha_uq' });
    await expect(db.query("UPDATE cierres_caja SET motivo_ajuste = 'x' WHERE privada_id = $1 AND fecha = '2026-11-02'", [norte])).rejects.toMatchObject({ code: '23514', constraint: 'cierres_caja_ajuste_ck' });
    await expect(db.query("INSERT INTO solicitudes (empresa_id, privada_id, tipo, motivo, solicitada_por) VALUES ($1, $2, 'cierre_ajuste', 'x', $3)", [empresa, norte, admin]))
      .rejects.toMatchObject({ code: '23514', constraint: 'solicitudes_cierre_ck' });
    const t = (await db.query(`SELECT relrowsecurity AS en, relforcerowsecurity AS forzada, has_table_privilege('keyloop_app', 'cierres_caja', 'DELETE') AS borra,
      has_table_privilege('keyloop_app', 'cierres_caja', 'UPDATE') AS edita FROM pg_class WHERE relname = 'cierres_caja'`)).rows[0];
    expect(t).toEqual({ en: true, forzada: true, borra: false, edita: true });
  });

  it('N-5 (review 010): un gasto en un día ya cerrado da 409 DIA_CERRADO y no se escribe', async () => {
    // El alta usa el día de `now()` en la zona de la privada: se cierra ese día (el de la base, no KEYLOOP_HOY).
    const hoy = (await db.query('SELECT ((now() AT TIME ZONE zona_horaria)::date)::text AS d FROM privadas WHERE id = $1', [norte])).rows[0].d;
    const antes = (await db.query('SELECT count(*)::int AS n FROM gastos')).rows[0].n;
    const primero = await e.api('caja.norte').post(`${V}/gastos`).set('Idempotency-Key', 'n5-a').send({ montoCentavos: 100, concepto: 'Antes del cierre' });
    expect(primero.status).toBe(201);
    await db.query(
      `INSERT INTO cierres_caja (empresa_id, privada_id, fecha, saldo_inicial_centavos, efectivo_cobrado_centavos, gastos_efectivo_centavos, esperado_centavos,
         contado_centavos, diferencia_centavos, retiro_banco_centavos, saldo_calculado_centavos, saldo_a_continuar_centavos, cerrado_por, resumen)
       VALUES ($1, $2, $3, 0, 0, 0, 0, 0, 0, 0, 0, 0, $4, '{"version": 1, "tickets": [], "gastos": []}')`,
      [empresa, norte, hoy, e.ids.usuarios['admin.demo']],
    );
    const r = await e.api('caja.norte').post(`${V}/gastos`).set('Idempotency-Key', 'n5-b').send({ montoCentavos: 100, concepto: 'Después del cierre' });
    expect([r.status, r.body.codigo, r.body.detalles]).toEqual([409, 'DIA_CERRADO', { dia: hoy }]);
    expect((await db.query('SELECT count(*)::int AS n FROM gastos')).rows[0].n).toBe(antes + 1);
  });
});
