import { textoPdf } from './arnes';
import { type Cifras, prepararDevoluciones } from './escenarios/devoluciones';
import { cerrarViejo, conCajaInicial, contando } from './escenarios/corte';

/**
 * Spec 043, D2: el cobro se queda en su día y la devolución sale el día en que se entrega, igual en el corte, el arrastre y el reporte. Montos
 * en pesos; «lunes» es hace 47 horas y «miércoles», hoy.
 */
const dia = (x: Partial<Cifras>): Cifras => ({ efectivo: 0, devueltoEfectivo: 0, caja: 0, ingresos: {}, devoluciones: {}, granTotal: 0, ingresosDelDia: 0, ...x });

describe('corte y reporte con devoluciones (spec 043, D2)', () => {
  let x: Awaited<ReturnType<typeof prepararDevoluciones>>;
  beforeAll(async () => {
    x = await prepararDevoluciones();
  });
  beforeEach(() => x.limpiar());
  afterAll(() => x.cerrar());

  const lunes540 = dia({ efectivo: 540, caja: 540, ingresos: { efectivo: 540 }, granTotal: 540, ingresosDelDia: 540 });
  it.each<[string, string, number, string | undefined, Cifras, Cifras, number]>([
    ['devuelve todo', 'efectivo', 540, 'efectivo', lunes540, dia({ devueltoEfectivo: 540, caja: -540, devoluciones: { efectivo: -540 }, granTotal: -540 }), 0],
    ['devuelve $40, sin ticket nuevo', 'efectivo', 40, 'efectivo', lunes540, dia({ devueltoEfectivo: 40, caja: -40, devoluciones: { efectivo: -40 }, granTotal: -40 }), 500],
    ['no devuelve nada', 'efectivo', 0, undefined, lunes540, dia({}), 540],
    ['tarjeta, devuelve $540 por transferencia', 'tarjeta', 540, 'transferencia', dia({ ingresos: { tarjeta: 540 }, granTotal: 540, ingresosDelDia: 540 }), dia({ devoluciones: { transferencia: -540 }, granTotal: -540 }), 0],
    ['tarjeta, devuelve $40 en efectivo', 'tarjeta', 40, 'efectivo', dia({ ingresos: { tarjeta: 540 }, granTotal: 540, ingresosDelDia: 540 }), dia({ devueltoEfectivo: 40, caja: -40, devoluciones: { efectivo: -40 }, granTotal: -40 }), 500],
  ])('%s', async (nombre, metodo, devuelve, forma, esperadoLunes, esperadoHoy, queda) => {
    const t = await x.cobrar(540, metodo);
    await x.alLunes(t.id);
    const antes = await x.cifras(x.lunes);
    await x.anular(t.id, devuelve, forma);
    const [l, h, i] = [await x.cifras(x.lunes), await x.cifras(x.hoy), await x.invariante()];
    console.log(JSON.stringify({ caso: nombre, lunes: l, hoy: h, invariante: i }));
    expect([l, h]).toEqual([esperadoLunes, esperadoHoy]);
    expect(l).toEqual(antes); // anular no cambia el día del cobro
    expect(i).toEqual({ entroMenosDevuelto: queda, vigentes: 0, sinDevolver: queda });
  });

  it('lunes cerrado y anulado el miércoles: el lunes no cambia ni tiene movimientos posteriores; el reporte del lunes solo cambia la marca y Ajustes', async () => {
    const t = await x.cobrar(540);
    await x.alLunes(t.id);
    const cierre = await x.e.api('admin.demo').post(`${x.V}/cierres`, contando(await conCajaInicial(x.db, x.norte, { fecha: x.lunes, saldoInicialCentavos: 100_000, esperadoCentavos: 154_000, contadoCentavos: 154_000, retiroBancoCentavos: 0 })));
    expect(cierre.status).toBe(201);
    const [corteAntes, reporteAntes] = [await x.corte(x.lunes), await x.reporte(x.lunes)];
    await x.anular(t.id, 40, 'efectivo');
    expect(await x.corte(x.lunes)).toEqual(corteAntes);
    expect([corteAntes.movimientosPosteriores, corteAntes.efectoPosteriorCentavos, corteAntes.saldoConMovimientosCentavos]).toEqual([[], 0, 154_000]);

    const despues = await x.reporte(x.lunes);
    expect(despues.ingresosDelDia.tickets).toEqual([{ ...reporteAntes.ingresosDelDia.tickets[0], anulado: true }]);
    const mismos = (r: Record<string, unknown>) => ({ ...r, ajustes: null, ingresosDelDia: null });
    expect(mismos(despues)).toEqual(mismos(reporteAntes));

    // El miércoles arrastra $1,540.00 y le salen $40.00, con de qué ticket y cuándo se cobró.
    const hoy = await x.corte(x.hoy);
    expect(hoy).toMatchObject({ saldoInicial: { centavos: 154_000, diasSinCerrar: [] }, efectivoCobradoCentavos: 0, reembolsosEfectivoCentavos: 4_000, esperadoCentavos: 150_000 });
    expect(hoy.reembolsos).toEqual([expect.objectContaining({ tipo: 'anulacion', concepto: `Anulación del ticket ${t.folio}`, titularNombre: 'Ana Prueba', metodo: 'efectivo', montoCentavos: 4_000, ticketFolios: [t.folio], ticketFecha: x.lunes, autorizoPor: expect.objectContaining({ nombre: 'admin.demo' }) })]);
    const ajustes = (await x.reporte(x.hoy)).ajustes.filter((a: { folio: number }) => a.folio === t.folio);
    expect(ajustes).toEqual([expect.objectContaining({ tipo: 'ticket_anulado', fechaOperacion: x.lunes, fechaAjuste: x.hoy, anteriorCentavos: 54_000, nuevoCentavos: 50_000, diferenciaCentavos: -4_000 })]);
    // Y se puede cerrar con la devolución dentro del snapshot.
    const cerrado = await x.e.api('admin.demo').post(`${x.V}/cierres`, contando({ fecha: x.hoy, esperadoCentavos: 150_000, contadoCentavos: 150_000, retiroBancoCentavos: 0 }));
    expect([cerrado.status, cerrado.body.reembolsosEfectivoCentavos, cerrado.body.cierre?.saldoAContinuarCentavos]).toEqual([201, 4_000, 150_000]);
  });

  it('lunes sin cerrar: el arrastre del miércoles cuadra con el cobro del lunes, y la devolución de hoy resta aparte', async () => {
    const previo = new Date(Date.parse(`${x.lunes}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
    expect((await x.e.api('admin.demo').post(`${x.V}/cierres`, contando(await conCajaInicial(x.db, x.norte, { fecha: previo, saldoInicialCentavos: 100_000, esperadoCentavos: 100_000, contadoCentavos: 100_000, retiroBancoCentavos: 0 })))).status).toBe(201);
    const t = await x.cobrar(540);
    await x.alLunes(t.id);
    await x.anular(t.id, 540, 'efectivo');
    const hoy = await x.corte(x.hoy);
    expect(hoy.saldoInicial).toMatchObject({ centavos: 154_000, diasSinCerrar: [{ fecha: x.lunes, efectivoCentavos: 54_000, gastosCentavos: 0, netoCentavos: 54_000 }] });
    expect([hoy.reembolsosEfectivoCentavos, hoy.esperadoCentavos]).toEqual([54_000, 100_000]);
  });

  it('un anulado de antes de la 043 se cuenta como siempre: sale de su día, es movimiento posterior de un cierre y no tiene saldo', async () => {
    const t = await x.cobrar(540);
    await x.alLunes(t.id);
    expect((await cerrarViejo(x.e.api('admin.demo'), x.db, await conCajaInicial(x.db, x.norte, { fecha: x.lunes, saldoInicialCentavos: 0, esperadoCentavos: 54_000, contadoCentavos: 54_000, retiroBancoCentavos: 0 }))).status).toBe(200);
    await x.db.query("UPDATE tickets SET estado = 'anulado', anulado_en = now(), anulado_por = cajero_id, anulado_autorizo_por = $2, anulado_motivo = 'viejo' WHERE id = $1", [t.id, x.e.ids.usuarios['admin.demo']]);
    const c = await x.corte(x.lunes);
    expect([c.movimientosPosteriores.map((m: { tipo: string; efectoCentavos: number }) => [m.tipo, m.efectoCentavos]), c.saldoConMovimientosCentavos, c.dineroRetenido]).toEqual([[['ticket_anulado', -54_000]], 0, []]);
    const r = await x.reporte(x.lunes);
    expect([r.resultados.dia.granTotal, r.ingresosDelDia.tickets, r.ajustes[0].nuevoCentavos]).toEqual([0, [], 0]);
    expect((await x.corte(x.hoy)).reembolsos).toEqual([]);
  });

  it('«Dinero que se quedó»: sale el día en que se perdió, no antes ni sumado; con todo devuelto no sale', async () => {
    const [t, todo] = [await x.cobrar(540), await x.cobrar(100)];
    for (const y of [t, todo]) await x.alLunes(y.id);
    await x.anular(t.id, 40, 'efectivo');
    await x.anular(todo.id, 100, 'efectivo');
    expect((await x.corte(x.hoy)).dineroRetenido).toEqual([]); // en plazo: aún no se pierde
    const suma = await x.cifras(x.hoy);
    await x.db.query("UPDATE tickets SET anulado_en = now() - interval '24 hours 1 second' WHERE id = ANY ($1::uuid[])", [[t.id, todo.id]]);
    const fila = { folio: t.folio, cobradoEl: x.lunes, cobradoCentavos: 54_000, devueltoCentavos: 4_000, quedoCentavos: 50_000, destino: 'perdido', folioNuevo: null };
    expect([(await x.corte(x.hoy)).dineroRetenido, (await x.reporte(x.hoy)).dineroRetenido]).toEqual([[fila], [fila]]);
    expect(await x.cifras(x.hoy)).toEqual(suma);
    const pdf = await x.e.api('admin.demo').get(`${x.V}/reportes/cierre/pdf?fecha=${x.hoy}`).buffer(true).parse((res, cb) => {
      const trozos: Buffer[] = [];
      res.on('data', (c: Buffer) => trozos.push(c));
      res.on('end', () => cb(null, Buffer.concat(trozos)));
    });
    const texto = textoPdf(pdf.body as Buffer);
    for (const s of ['Devoluciones del día', `Anulación del ticket ${t.folio}`, 'Dinero que se quedó de tickets anulados', 'Se perdieron el', '$500.00', 'No se suma aquí.']) expect([s, texto.includes(s)]).toEqual([s, true]);
  });
});
