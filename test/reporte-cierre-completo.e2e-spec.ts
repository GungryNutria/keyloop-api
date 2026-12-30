import { Client } from 'pg';
import { escenarioHttp, paginasPdf } from './arnes';
import { conCajaInicial, contando, enPiezas } from './escenarios/corte';

/**
 * Spec 037 (T-2): reporte de cierre completo, datos y PDF contra Postgres. Hoy = 2026-12-14 (KEYLOOP_HOY), Demo Norte en America/Mexico_City.
 * Todo sintético: titulares «Titular Completo n», folios y montos inventados. Se siembra con SQL en hora local; el saldo del corte se ajusta
 * por la API (bitácora real). AC-1 (cuadre con 4 métodos, descuento, IVA y cargo SPEI), AC-3 (clientes por hora), AC-4 (ajustes), AC-5 (el
 * reembolso no es un ajuste; su bloque en el PDF está en `reporte-reembolsos.e2e-spec.ts`), AC-6 (23:30 locales) y AC-7 (roles y aislamiento).
 * Las pruebas van en orden.
 */
const V = '/api/v1';
const TZ = 'America/Mexico_City';
const FECHA = '2026-12-14';

describe('reporte de cierre completo (spec 037)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  let norte: string;
  let empresa: string;
  const tit: string[] = [];
  const reporte = (u: string, fecha?: string) => e.api(u).get(`${V}/reportes/cierre${fecha ? `?fecha=${fecha}` : ''}`);
  const pdf = (u: string, fecha: string) => e.api(u).get(`${V}/reportes/cierre/pdf?fecha=${fecha}`).buffer(true).parse((res, cb) => {
    const trozos: Buffer[] = [];
    res.on('data', (c: Buffer) => trozos.push(c));
    res.on('end', () => cb(null, Buffer.concat(trozos)));
  });

  interface Renglon { tipo: 'mensual' | 'anual' | 'ciclo' | 'nuevo_tag' | 'porta_tag' | 'reposicion'; desde?: string; hasta?: string; importe: number }
  interface OpcionesTicket { folio: number; local: string; metodo: 'efectivo' | 'tarjeta' | 'transferencia' | 'en_linea'; total: number; titular: number; renglones?: Renglon[]; iva?: number; cargo?: number; anulado?: string }
  /** Un ticket con sus renglones; `anulado` es la hora local de la anulación. El pago en línea no lleva cajero (`tickets_autor_ck`). */
  const ticket = async (o: OpcionesTicket) => {
    const enLinea = o.metodo === 'en_linea';
    const base = o.total - (o.iva ?? 0);
    const r = await db.query(
      `INSERT INTO tickets (empresa_id, privada_id, folio, estado, titular_id, cajero_id, autor_sistema, tarifa_id, metodo, subtotal_centavos, extras_centavos, base_iva_centavos, iva_centavos, total_centavos,
                            cargo_servicio_centavos, idempotency_key, creado_en, anulado_en, anulado_por, anulado_motivo, anulado_autorizo_por)
       SELECT $1, $2, $3, $4, $5, $6, $7, t.id, $8, $9, 0, $9, $10, $11, $12, gen_random_uuid()::text, ($13::timestamp AT TIME ZONE $14),
              CASE WHEN $15::text IS NOT NULL THEN ($15::timestamp AT TIME ZONE $14) END, CASE WHEN $15::text IS NOT NULL THEN $6::uuid END, CASE WHEN $15::text IS NOT NULL THEN 'Prueba de anulación' END,
              CASE WHEN $15::text IS NOT NULL THEN $16::uuid END
       FROM tarifas t WHERE t.privada_id = $2 LIMIT 1 RETURNING id`,
      [empresa, norte, o.folio, o.anulado ? 'anulado' : 'vigente', tit[o.titular], enLinea ? null : e.ids.usuarios['caja.norte'], enLinea ? 'pasarela' : null, o.metodo, base, o.iva ?? 0, o.total, o.cargo ?? 0, o.local, TZ, o.anulado ?? null, e.ids.usuarios['super.norte']],
    );
    for (const g of o.renglones ?? []) {
      await db.query(
        `INSERT INTO ticket_renglones (empresa_id, privada_id, ticket_id, tipo, desde_mes, hasta_mes, meses_cubiertos, cantidad, precio_unitario_centavos, importe_centavos)
         VALUES ($1, $2, $3, $4, $5::date, $6::date, $7, 1, $8, $8)`,
        [empresa, norte, r.rows[0].id, g.tipo, g.desde ? `${g.desde}-01` : null, g.hasta ? `${g.hasta}-01` : null, g.desde && g.hasta ? 1 : null, g.importe],
      );
    }
  };
  const gasto = (folio: number, local: string, monto: number, cancelado?: string) =>
    db.query(
      `INSERT INTO gastos (empresa_id, privada_id, folio, monto_centavos, concepto, autorizo, usuario_id, idempotency_key, creado_en, estado, cancelado_en, cancelado_por, cancelado_motivo, cancelado_autorizo_por)
       VALUES ($1, $2, $3, $4, $5, 'Administración', $6, gen_random_uuid()::text, ($7::timestamp AT TIME ZONE $8), $9,
               CASE WHEN $10::text IS NOT NULL THEN ($10::timestamp AT TIME ZONE $8) END, CASE WHEN $10::text IS NOT NULL THEN $6::uuid END, CASE WHEN $10::text IS NOT NULL THEN 'Prueba de cancelación' END,
               CASE WHEN $10::text IS NOT NULL THEN $11::uuid END)`,
      [empresa, norte, folio, monto, `Gasto sintético ${folio}`, e.ids.usuarios['caja.norte'], local, TZ, cancelado ? 'cancelado' : 'registrado', cancelado ?? null, e.ids.usuarios['super.norte']],
    );

  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte'], { hoy: FECHA });
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
    norte = e.ids.privadas.norte;
    empresa = e.ids.empresas.innovaccess;
    await db.query('UPDATE privadas SET zona_horaria = $1 WHERE id = $2', [TZ, norte]);
    for (let i = 0; i < 5; i++) {
      const r = await db.query(`INSERT INTO titulares (empresa_id, privada_id, tipo, nombre, busqueda, celular) VALUES ($1, $2, 'proveedor', $3, $4, $5) RETURNING id`, [empresa, norte, `Titular Completo ${i}`, `titular completo ${i}`, `87199100${String(i).padStart(2, '0')}`]);
      tit.push(r.rows[0].id);
    }
    // Primer cierre de la privada (02 dic, sin movimientos) para poder ajustar su saldo por la API.
    const c = await e.api('admin.demo').post(`${V}/cierres`, contando(await conCajaInicial(db, norte, { fecha: '2026-12-02', esperadoCentavos: 10_000, contadoCentavos: 10_000, retiroBancoCentavos: 0, saldoInicialCentavos: 10_000 })));
    expect([c.status, c.body.estado]).toEqual([201, 'cerrado']);
    const idCierre = (await db.query('SELECT id FROM cierres_caja WHERE privada_id = $1', [norte])).rows[0].id;
    for (const [ajusteCentavos, versionVista] of [[1_500, 1], [4_000, 2]]) {
      const a = await e.api('admin.demo').post(`${V}/cierres/${idCierre}/ajuste`, { ajusteCentavos, ajusteDesglose: enPiezas(ajusteCentavos), motivo: `Ajuste de saldo a ${ajusteCentavos}`, versionVista });
      expect(a.status).toBe(201);
    }

    // El día del reporte (14): 4 métodos. El titular 0 paga a las 10 y a las 17 (AC-3); el 17:20 trae descuento y IVA; el pago en línea de las 3:15, cargo SPEI (solo los pagos en línea lo llevan).
    await ticket({ folio: 100, local: `${FECHA} 10:05`, metodo: 'efectivo', total: 50_000, titular: 0, renglones: [{ tipo: 'mensual', desde: '2027-01', hasta: '2027-01', importe: 50_000 }] });
    await ticket({
      folio: 101, local: `${FECHA} 17:20`, metodo: 'tarjeta', total: 85_000, iva: 11_724, titular: 0,
      renglones: [{ tipo: 'mensual', desde: '2026-12', hasta: '2026-12', importe: 60_000 }, { tipo: 'anual', desde: '2026-12', hasta: '2027-03', importe: 40_000 }, { tipo: 'nuevo_tag', importe: 25_000 }],
    });
    await ticket({ folio: 102, local: `${FECHA} 23:30`, metodo: 'transferencia', total: 30_000, titular: 1, renglones: [{ tipo: 'porta_tag', importe: 30_000 }] });
    await ticket({ folio: 103, local: `${FECHA} 03:15`, metodo: 'en_linea', total: 20_000, titular: 2, cargo: 1_500, renglones: [{ tipo: 'mensual', desde: '2027-02', hasta: '2027-02', importe: 20_000 }] });
    await ticket({ folio: 104, local: `${FECHA} 09:00`, metodo: 'efectivo', total: 10_000, titular: 3, renglones: [{ tipo: 'mensual', desde: '2026-10', hasta: '2026-10', importe: 5_000 }, { tipo: 'mensual', desde: '2026-12', hasta: '2026-12', importe: 5_000 }, { tipo: 'reposicion', importe: 0 }] });
    await ticket({ folio: 105, local: `${FECHA} 08:00`, metodo: 'efectivo', total: 60_000, titular: 4, anulado: `${FECHA} 22:00`, renglones: [{ tipo: 'mensual', desde: '2027-01', hasta: '2027-01', importe: 60_000 }] });
    // Un ticket del 13 a las 23:30 locales (05:30 UTC del 14): es del día 13 (AC-6), y se anula HOY (14) a las 11:00 (AC-4).
    await ticket({ folio: 99, local: '2026-12-13 23:30', metodo: 'efectivo', total: 70_000, titular: 0, anulado: `${FECHA} 11:00`, renglones: [{ tipo: 'mensual', desde: '2027-01', hasta: '2027-01', importe: 70_000 }] });
    await ticket({ folio: 98, local: '2026-12-12 12:00', metodo: 'tarjeta', total: 40_000, titular: 4 });
    // Anulados fuera del periodo (nov 20 → nov 25) y dentro por la fecha del ajuste (nov 28 → dic 5).
    await ticket({ folio: 90, local: '2026-11-20 10:00', metodo: 'efectivo', total: 11_000, titular: 4, anulado: '2026-11-25 10:00' });
    await ticket({ folio: 91, local: '2026-11-28 10:00', metodo: 'efectivo', total: 22_000, titular: 4, anulado: '2026-12-05 09:30' });
    // Gastos: del día, cancelado en el mes (dic 10 → dic 11), cancelado fuera del mes (nov 1 → nov 2).
    await gasto(10, `${FECHA} 09:15`, 18_000);
    await gasto(11, `${FECHA} 13:30`, 32_000);
    await gasto(7, '2026-12-10 10:00', 5_000, '2026-12-11 10:00');
    await gasto(8, '2026-11-01 10:00', 9_000, '2026-11-02 10:00');
    await gasto(9, '2026-12-03 10:00', 12_000);
  });
  afterAll(async () => {
    await db.end();
    await e.cerrar();
  });

  it('AC-7: el cajero recibe 403 en datos y PDF; supervisor y administrador ven los campos nuevos', async () => {
    for (const r of [await reporte('caja.norte', FECHA), await e.api('caja.norte').get(`${V}/reportes/cierre/pdf?fecha=${FECHA}`)]) expect([r.status, r.body.codigo]).toEqual([403, 'SIN_PERMISO']);
    for (const u of ['super.norte', 'admin.demo']) {
      const r = await reporte(u, FECHA);
      expect([u, r.status, Array.isArray(r.body.ingresosDelDia?.tickets), Array.isArray(r.body.ajustes), Array.isArray(r.body.gastoDiario?.dias)]).toEqual([u, 200, true, true, true]);
    }
  });

  it('R-3: un renglón por ticket vigente, por folio, con los meses unidos (TAG nuevo junto a sus meses) e importe del ticket', async () => {
    const r = (await reporte('super.norte', FECHA)).body;
    type T = { folio: number; hora: string; titularNombre: string; periodos: { desde: string; hasta: string }[]; conceptos: string[]; metodo: string; totalCentavos: number };
    const t = (r.ingresosDelDia.tickets as T[]).map((x) => [x.folio, x.hora, x.titularNombre, x.periodos, x.conceptos, x.metodo, x.totalCentavos]);
    expect(t).toEqual([
      [100, '10:05', 'Titular Completo 0', [{ desde: '2027-01', hasta: '2027-01' }], [], 'efectivo', 50_000],
      // TAG A dic 2026 y TAG B dic 2026-mar 2027 son un solo tramo, y el TAG nuevo va aparte; el importe es el del ticket (con descuento), no la suma de renglones.
      [101, '17:20', 'Titular Completo 0', [{ desde: '2026-12', hasta: '2027-03' }], ['nuevo_tag'], 'tarjeta', 85_000],
      [102, '23:30', 'Titular Completo 1', [], ['porta_tag'], 'transferencia', 30_000],
      [103, '03:15', 'Titular Completo 2', [{ desde: '2027-02', hasta: '2027-02' }], [], 'en_linea', 20_000],
      [104, '09:00', 'Titular Completo 3', [{ desde: '2026-10', hasta: '2026-10' }, { desde: '2026-12', hasta: '2026-12' }], ['reposicion'], 'efectivo', 10_000],
    ].sort((a, b) => (a[0] as number) - (b[0] as number)));
    expect(r.ingresosDelDia.tickets.map((x: T) => x.folio)).not.toContain(105); // anulado el mismo día: está en Ajustes
  });

  it('AC-1: el total de Ingresos del día cuadra con DÍA, forma de pago, productividad y el último día de la recaudación; el cargo SPEI queda fuera', async () => {
    const r = (await reporte('super.norte', FECHA)).body;
    const total = 50_000 + 85_000 + 30_000 + 20_000 + 10_000;
    const suma = r.ingresosDelDia.tickets.reduce((s: number, x: { totalCentavos: number }) => s + x.totalCentavos, 0);
    expect([suma, r.ingresosDelDia.totalCentavos, r.resultados.dia.totalesColumna[0], r.formaDePago.dia.granTotalCentavos, r.productividad.totalCentavos, r.recaudacionDiaria.dias.at(-1).totalCentavos]).toEqual(Array(6).fill(total));
    expect(r.metodos).toEqual(['efectivo', 'tarjeta', 'transferencia', 'en_linea']);
    expect(r.resultados.dia.cargoServicio).toEqual({ centavos: 1_500 });
    // Gasto: del mes = Σ gastoDiario = −neto MTD = el mes actual de gastosYtdPorMes; los cancelados no cuentan.
    const gastoMes = 12_000 + 18_000 + 32_000;
    expect([r.gastoDiario.totalCentavos, -r.resultados.mtd.totalesColumna[1], r.gastosYtdPorMes.meses.find((m: { mes: string }) => m.mes === '2026-12').centavos, r.gastoDiario.dias.reduce((s: number, d: { centavos: number }) => s + d.centavos, 0)]).toEqual(Array(4).fill(gastoMes));
    expect(r.gastoDiario.dias).toHaveLength(14);
    expect(r.gastoDiario.dias[13]).toMatchObject({ dia: 14, fecha: FECHA, centavos: 50_000 });
    expect(r.gastoDiario.dias[6]).toMatchObject({ dia: 7, centavos: 0 }); // el gasto 7 está cancelado
    // Contra la base: la misma suma de tickets vigentes y gastos registrados del día.
    const [{ t, g }] = (await db.query(`SELECT (SELECT sum(total_centavos) FROM tickets WHERE privada_id = $1 AND estado = 'vigente' AND creado_en >= ('${FECHA}'::timestamp AT TIME ZONE $2) AND creado_en < ('2026-12-15'::timestamp AT TIME ZONE $2))::bigint AS t,
                                              (SELECT sum(monto_centavos) FROM gastos WHERE privada_id = $1 AND estado = 'registrado' AND creado_en >= ('${FECHA}'::timestamp AT TIME ZONE $2) AND creado_en < ('2026-12-15'::timestamp AT TIME ZONE $2))::bigint AS g`, [norte, TZ])).rows;
    expect([Number(t), Number(g)]).toEqual([total, 50_000]);
  });

  it('AC-3 y spec 037 (promedio por hora): clientes por hora sin sumarse; el rango son solo los cobros en caja y el pago en línea de las 3:00 sale en su hora', async () => {
    const p = (await reporte('super.norte', FECHA)).body.productividad;
    // El titular 0 pagó a las 10 y a las 17: 1 cliente en cada hora y 1 en el día. Titulares: 0, 1, 2 (en línea), 3.
    expect(p.clientesAtendidos).toBe(4);
    const por = (h: number) => p.horas.find((x: { hora: number }) => x.hora === h);
    expect([por(10).clientes, por(17).clientes, por(10).tickets, por(17).tickets]).toEqual([1, 1, 1, 1]);
    expect(p.horas.reduce((s: number, x: { clientes: number }) => s + x.clientes, 0)).toBe(5);
    // Cobros en caja: 9, 10, 17 y 23 → de las 9 a las 23 son 15 horas de reloj; el pago en línea de las 3 no fija el rango ni cuenta en el numerador.
    expect([p.primeraHora, p.ultimaHora, p.horasDeReloj, p.ticketsEnCaja, p.tickets, p.horasConActividad]).toEqual([9, 23, 15, 4, 5, 5]);
    expect(p.ticketsPorHoraDecimas).toBe(Math.round((4 * 10) / 15));
    expect(p.horas.map((h: { hora: number }) => h.hora)).toEqual([3, ...Array.from({ length: 15 }, (_, i) => 9 + i)]);
    expect(por(3)).toMatchObject({ tickets: 1, clientes: 1, totalCentavos: 20_000 });
    expect(por(12)).toEqual({ hora: 12, tickets: 0, clientes: 0, totalCentavos: 0, ticketPromedioCentavos: 0 });
  });

  it('AC-6: un cobro a las 23:30 locales cae en su día y hora local; anulado hoy sale del Ingresos de ayer', async () => {
    const d13 = (await reporte('super.norte', '2026-12-13')).body;
    expect(d13.ingresosDelDia.tickets).toEqual([]); // el 99 (23:30 del 13) está anulado
    expect(d13.productividad.horas).toEqual([]);
    const d12 = (await reporte('super.norte', '2026-12-12')).body;
    expect(d12.ingresosDelDia.tickets.map((t: { folio: number; hora: string }) => [t.folio, t.hora])).toEqual([[98, '12:00']]);
  });

  it('AC-4 / R-5: ajustes del mes (hechos en el mes o de operaciones del mes), por fecha y hora del ajuste; dos ajustes de saldo seguidos dan dos renglones', async () => {
    const hoyReal = new Date().toLocaleDateString('en-CA', { timeZone: TZ });
    const r = (await reporte('super.norte', FECHA)).body;
    type A = { tipo: string; folio: number | null; fechaOperacion: string; fechaAjuste: string; horaAjuste: string; anteriorCentavos: number; nuevoCentavos: number; diferenciaCentavos: number; motivo: string | null };
    const a = r.ajustes as A[];
    const resumen = a.map((x) => [x.tipo, x.folio, x.fechaOperacion, x.fechaAjuste, x.horaAjuste, x.anteriorCentavos, x.nuevoCentavos, x.diferenciaCentavos]);
    // Entran: 91 (operación de nov, anulado el 5 dic), 7 (gasto cancelado el 11), 99 (de ayer, anulado hoy 11:00), 105 (anulado hoy 22:00) y los dos saldos del corte del 2 dic.
    // Salen: 90 (operación y anulación de noviembre) y el gasto 8 (operación y cancelación de noviembre).
    expect(resumen.filter((x) => x[0] !== 'saldo_ajustado')).toEqual([
      ['ticket_anulado', 91, '2026-11-28', '2026-12-05', '09:30', 22_000, 0, -22_000],
      ['gasto_cancelado', 7, '2026-12-10', '2026-12-11', '10:00', 5_000, 0, -5_000],
      ['ticket_anulado', 99, '2026-12-13', FECHA, '11:00', 70_000, 0, -70_000],
      ['ticket_anulado', 105, FECHA, FECHA, '22:00', 60_000, 0, -60_000],
    ]);
    const saldos = a.filter((x) => x.tipo === 'saldo_ajustado');
    expect(saldos.map((x) => [x.folio, x.fechaOperacion, x.fechaAjuste, x.anteriorCentavos, x.nuevoCentavos, x.diferenciaCentavos, x.motivo])).toEqual([
      [null, '2026-12-02', hoyReal, 10_000, 11_500, 1_500, 'Ajuste de saldo a 1500'],
      [null, '2026-12-02', hoyReal, 11_500, 14_000, 2_500, 'Ajuste de saldo a 4000'],
    ]);
    expect(a.find((x) => x.folio === 99)?.motivo).toBe('Prueba de anulación');
    // Orden por fecha y hora del ajuste, ascendente; los saldos (ajustados "hoy" en la vida real) van al final.
    const claves = a.map((x) => `${x.fechaAjuste} ${x.horaAjuste}`);
    expect(claves).toEqual([...claves].sort());
    // El ticket de ayer anulado hoy sale del Ingresos de ayer y está en Ajustes de ambos días (el reporte de ayer no ve ajustes posteriores a ayer… pero sí es operación del mes).
    const ayer = (await reporte('super.norte', '2026-12-13')).body;
    expect(ayer.ajustes.map((x: A) => x.folio)).toEqual(expect.arrayContaining([99, 91, 7]));
    expect(ayer.ajustes.map((x: A) => x.folio)).not.toContain(105); // operación del 14: posterior al día del reporte
    // Un día sin nada del mes: el 1 de diciembre solo ve lo hecho ese día o sobre operaciones de ese día (nada).
    expect((await reporte('super.norte', '2026-12-01')).body.ajustes).toEqual([]);
  });

  it('AC-7: otra privada no ve tickets, gastos ni ajustes de Demo Norte', async () => {
    const admin = e.api('admin.demo');
    expect((await admin.put(`${V}/sesion/privada`, { privadaId: e.ids.privadas.sur })).status).toBeLessThan(300);
    const r = (await reporte('admin.demo', FECHA)).body;
    expect([r.ingresosDelDia, r.ajustes, r.gastoDiario.totalCentavos, r.productividad.horas]).toEqual([{ tickets: [], totalCentavos: 0 }, [], 0, []]);
    await admin.put(`${V}/sesion/privada`, { privadaId: norte });
  });

  it('PDF: trae los folios del día, los ajustes con su motivo y «Hecho este día», y la gráfica antes de la tabla', async () => {
    const r = await pdf('super.norte', FECHA);
    expect(r.status).toBe(200);
    const paginas = paginasPdf(r.body as Buffer);
    const lineas = paginas.flatMap((p) => p.lineas.map((l) => l.texto));
    for (const f of ['100', '101', '102', '103', '104']) expect([f, lineas.includes(f)]).toEqual([f, true]);
    expect(lineas).toContain('dic 2026 a mar 2027 · TAG nuevo');
    expect(lineas).toContain('oct 2026, dic 2026 · Reposición');
    expect(lineas).toContain('Porta TAG');
    expect(lineas).toContain('Total del día · 5 tickets');
    expect(lineas).toContain('Ticket 105');
    expect(lineas).toContain('Saldo del corte');
    expect(lineas.some((t) => t.startsWith('Hecho este día. Prueba de anulación'))).toBe(true);
    expect(lineas.indexOf('Recaudación por día y forma de pago · dic 2026')).toBeLessThan(lineas.indexOf('Recaudación diaria MTD · dic 2026'));
    expect(lineas.some((t) => t.startsWith('Devoluciones del día'))).toBe(false);
    // 4 cobros en caja de 9 a 23 → 15 horas, y 4 tickets ÷ 15 = 0.3.
    expect(lineas).toContain('15');
    const todo = paginas.map((p) => p.texto).join(' ').replace(/\s+/g, ' ');
    expect(todo).toContain('Ese día hubo 4 tickets en caja y 1 en línea.');
    expect(todo).toContain('Aparte se cobraron $15.00 de cargo por servicio en línea; no es ingreso de la privada.');
    expect(lineas).toContain('0.3');
  });
});
