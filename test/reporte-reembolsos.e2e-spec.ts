import { Client } from 'pg';
import { escenarioHttp, paginasPdf, conDesde } from './arnes';
import { conCajaInicial, contando } from './escenarios/corte';

/**
 * Spec 019 (PR-B) sobre el reporte de cierre 012: la fila "− Reembolsos" por método en DÍA/MTD/YTD (el Total la descuenta), los
 * reembolsos del día y, en "Efectivo en caja", los reembolsos en efectivo del snapshot v2 (N1: saldo inicial + efectivo − gastos −
 * reembolsos − retiro = saldo calculado). F1 al 2026-12-05; los tickets y reembolsos se mueven a noviembre en hora local de Demo Norte.
 * Las pruebas van en orden.
 */
const V = '/api/v1';
const TZ = 'America/Mexico_City';

describe('reporte de cierre con reembolsos (spec 019, PR-B)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  let llave = 0;
  const folios: number[] = [];
  const tag = (n: string) => e.ids.tags[`norte:${n}`];
  const reporte = (fecha: string) => e.api('super.norte').get(`${V}/reportes/cierre?fecha=${fecha}`);
  const pdf = (fecha: string) => e.api('super.norte').get(`${V}/reportes/cierre/pdf?fecha=${fecha}`).buffer(true).parse((res, cb) => {
    const trozos: Buffer[] = [];
    res.on('data', (c: Buffer) => trozos.push(c));
    res.on('end', () => cb(null, Buffer.concat(trozos)));
  });

  /** Cobra `meses` del TAG en efectivo, pide y aprueba su suspensión con reembolso, y mueve el ticket y el reembolso a `local`. */
  const suspenderConReembolso = async (titular: string, numero: string, meses: number, monto: number, metodo: string, local: string) => {
    const t = await e.api('caja.norte').post(`${V}/tickets`, await conDesde(e.api('caja.norte'), {
      metodo: 'efectivo', totalEsperadoCentavos: 9_000 * meses, titularId: titular, renglones: [{ tagId: tag(numero), esquema: 'mensual', meses }],
    })).set('Idempotency-Key', `rr-${++llave}`);
    expect([t.status, t.body.codigo]).toEqual([201, undefined]);
    folios.push(t.body.folio);
    const s = await e.api('caja.norte').post(`${V}/tags/${tag(numero)}/solicitar-suspension`, { motivo: 'Se va' });
    expect(s.status).toBe(201);
    const a = await e.api('super.norte').post(`${V}/solicitudes/${s.body.solicitudId}/aprobar`, { reembolso: { montoCentavos: monto, sugeridoCentavos: s.body.sugerido.centavos, metodo } });
    expect([a.status, a.body.codigo]).toEqual([200, undefined]);
    await db.query('UPDATE tickets SET creado_en = ($2::timestamp AT TIME ZONE $3) WHERE id = $1', [t.body.id, local, TZ]);
    await db.query("UPDATE reembolsos SET creado_en = ($2::timestamp AT TIME ZONE $3) + interval '1 minute' WHERE solicitud_id = $1", [s.body.solicitudId, local, TZ]);
  };

  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte']);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
    await db.query('UPDATE privadas SET zona_horaria = $1 WHERE id = $2', [TZ, e.ids.privadas.norte]);
    await suspenderConReembolso(e.ids.titulares.ana, '10000003', 4, 30_000, 'efectivo', '2026-11-20 10:00'); // sugerido 36,000
    await suspenderConReembolso(e.ids.titulares.maria, '10000001', 3, 18_000, 'transferencia', '2026-11-20 11:00'); // sugerido 18,000
    await suspenderConReembolso(e.ids.titulares.jose, '10000004', 6, 9_000, 'efectivo', '2026-11-22 12:00'); // sugerido 9,000
  });
  afterAll(async () => {
    await db.end();
    await e.cerrar();
  });

  it('día sin reembolsos en el año: la tabla es la de siempre (sin la fila) y no hay reembolsos del día', async () => {
    const r = (await reporte('2026-11-19')).body;
    expect(['reembolsos' in r.resultados.dia, 'reembolsos' in r.resultados.ytd, r.reembolsosDelDia]).toEqual([false, false, []]);
    expect(r.resultados.dia.granTotal).toBe(r.resultados.dia.totalesColumna.reduce((s: number, x: number) => s + x, 0));
  });

  it('día abierto: la fila "− Reembolsos" por método en DÍA y MTD; el neto de cada método no cambia y el Total los descuenta', async () => {
    const r = (await reporte('2026-11-22')).body;
    expect([r.estado, r.efectivoEnCaja]).toEqual(['abierto', null]);
    const { dia, mtd } = r.resultados;
    expect(dia.reembolsos).toEqual({ totalCentavos: -9_000, porMetodo: [{ metodo: 'efectivo', centavos: -9_000 }, { metodo: 'transferencia', centavos: 0 }] });
    expect(mtd.reembolsos).toEqual({ totalCentavos: -57_000, porMetodo: [{ metodo: 'efectivo', centavos: -39_000 }, { metodo: 'transferencia', centavos: -18_000 }] });
    expect(dia.filas.find((f: { etiqueta: string }) => f.etiqueta === 'efectivo')).toEqual({ etiqueta: 'efectivo', valores: [54_000, 0], total: 54_000 });
    expect([dia.totalesColumna, dia.granTotal]).toEqual([[54_000, 0], 54_000 - 9_000]);
    expect(mtd.granTotal).toBe(mtd.totalesColumna[0] + mtd.totalesColumna[1] - 57_000);
    // Forma de pago (ingresos) no cambia: no resta reembolsos.
    expect(r.formaDePago.dia.granTotalCentavos).toBe(54_000);
    expect(r.reembolsosDelDia.map((x: { concepto: string; metodo: string; montoCentavos: number }) => [x.concepto, x.metodo, x.montoCentavos])).toEqual([['Suspensión del TAG 10000004', 'efectivo', 9_000]]);
  });

  it('día cerrado: "Efectivo en caja" trae los reembolsos en efectivo del snapshot v2 y cuadra; los reembolsos del día van con su método', async () => {
    const cierre = await e.api('admin.demo').post(`${V}/cierres`, contando(await conCajaInicial(db, e.ids.privadas.norte, { fecha: '2026-11-20', saldoInicialCentavos: 10_000, esperadoCentavos: 43_000, contadoCentavos: 43_000, retiroBancoCentavos: 5_000 })));
    expect([cierre.status, cierre.body.codigo]).toEqual([201, undefined]);
    const r = (await reporte('2026-11-20')).body;
    const c = r.efectivoEnCaja;
    expect(c).toMatchObject({ saldoInicialCentavos: 10_000, efectivoCobradoCentavos: 63_000, gastosEfectivoCentavos: 0, reembolsosEfectivoCentavos: 30_000, retiroBancoCentavos: 5_000, saldoCalculadoCentavos: 38_000 });
    expect(c.saldoInicialCentavos + c.efectivoCobradoCentavos - c.gastosEfectivoCentavos - c.reembolsosEfectivoCentavos - c.retiroBancoCentavos).toBe(c.saldoCalculadoCentavos);
    expect(r.resultados.dia.reembolsos).toEqual({ totalCentavos: -48_000, porMetodo: [{ metodo: 'efectivo', centavos: -30_000 }, { metodo: 'transferencia', centavos: -18_000 }] });
    expect(r.reembolsosDelDia.map((x: Record<string, unknown>) => [x.hora, x.concepto, x.metodo, x.montoCentavos, x.ticketFolios])).toEqual([
      ['10:01', 'Suspensión del TAG 10000003', 'efectivo', 30_000, [folios[0]]],
      ['11:01', 'Suspensión del TAG 10000001', 'transferencia', 18_000, [folios[1]]],
    ]);
  });

  it('PDF: la fila "– Reembolsos" con su desglose y la línea de reembolsos en efectivo en caja', async () => {
    const r = await pdf('2026-11-20');
    expect(r.status).toBe(200);
    const texto = paginasPdf(r.body as Buffer).map((p) => p.texto).join('\n');
    for (const t of ['– Devoluciones', '-$480.00', '-$300.00', '-$180.00', '– Devoluciones en efectivo', '$300.00']) expect([t, texto.includes(t)]).toEqual([t, true]);
  });

  it('spec 037 (R-6, AC-5): el PDF trae «Devoluciones del día» con sus conceptos y folios, y los reembolsos NO salen en Ajustes (ni en pantalla ni en el PDF)', async () => {
    const paginas = paginasPdf((await pdf('2026-11-20')).body as Buffer);
    const lineas = paginas.flatMap((p) => p.lineas.map((l) => l.texto));
    expect(lineas).toContain('Devoluciones del día');
    expect(lineas.filter((t) => t.startsWith('Suspensión del TAG 10000003')).length).toBe(1);
    expect(lineas).toContain('Suspensión del TAG 10000001 · ' + (await reporte('2026-11-20')).body.reembolsosDelDia[1].titularNombre);
    expect(lineas).toContain(String(folios[0]));
    expect(lineas).toContain('Transferencia');
    expect(lineas).toContain('Sin ajustes ni cancelaciones en el mes.');
    expect((await reporte('2026-11-20')).body.ajustes).toEqual([]);
    // Un día sin reembolsos no lleva el bloque.
    const sin = paginasPdf((await pdf('2026-11-19')).body as Buffer).flatMap((p) => p.lineas.map((l) => l.texto));
    expect(sin.some((t) => t.startsWith('Devoluciones del día'))).toBe(false);
  });
});
