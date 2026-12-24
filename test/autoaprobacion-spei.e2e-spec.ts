import { entrar } from './arnes';
import { openpayFalso } from './openpay-falso';
import { piezas } from './pagos-piezas';
import { BarridoPagos } from '../src/modulos/pagos/barrido';

const V = '/api/v1';

/**
 * Spec 035 con la 025 (SPEI): lo que el administrador aprueba al pedirlo con un pago en línea por transferencia deja la devolución como
 * MANUAL con su alerta `DEVOLUCION_MANUAL` (Openpay no devuelve SPEI): nunca un /refund, ni del barrido, ni repetida con el doble clic.
 * María (F1-R, por TAG) paga 10000001 y 10000002 ($360.00 + $6.00 de cargo); hoy = 2026-12-05.
 */
describe('aprobación automática del administrador sobre un pago SPEI (spec 035 + 025)', () => {
  const f = openpayFalso();
  const p = piezas(f, 'spei');
  let admin: Awaited<ReturnType<typeof entrar>>['api'];
  const tag = (n: string) => p.e.ids.tags[`norte:${n}`] as string;
  const barrido = () => p.e.app.get(BarridoPagos).correr();
  const alertas = async (pagoId: string) =>
    (await p.e.admin.query('SELECT tipo, variante, detalle FROM pagos_en_linea_alertas WHERE pago_id = $1 ORDER BY tipo, variante', [pagoId])).rows as
      { tipo: string; variante: string; detalle: Record<string, unknown> }[];
  /** El SPEI pagado y aplicado (María, 2 TAGs); devuelve el pago, su cargo y el ticket. */
  const transferido = async (llave: string) => {
    const pago = await p.pagar(llave);
    const cargo = f.cobrar(pago);
    await p.soltarFreno(pago);
    expect((await p.webhook(p.evento(cargo.id, pago))).status).toBe(200);
    const [ticket] = await p.ticketsDe(pago);
    return { pago, cargo, ticket: ticket as { id: string; folio: string } };
  };

  beforeAll(async () => {
    await p.iniciar();
    const s = await entrar(p.e.app, 'admin.demo');
    if (s.res.body.requiereElegirPrivada) await s.api.put(`${V}/sesion/privada`, { privadaId: p.e.ids.privadas.norte });
    admin = s.api;
  });
  afterAll(async () => {
    await p.e?.cerrar();
  });

  it('anular el ticket de un SPEI: se aprueba sola y el pago pasa a por_reembolsar con TICKET_ANULADO y DEVOLUCION_MANUAL por el total más los $6, sin /refund', async () => {
    const { pago, cargo, ticket } = await transferido('as-2');
    const previa = await admin.get(`${V}/tickets/${ticket.id}/regresos`);
    expect(previa.status).toBe(200);
    const r = await admin.post(`${V}/tickets/${ticket.id}/solicitar-anulacion`, { motivo: 'Pagó dos veces' });
    expect([r.status, r.body.estado]).toEqual([201, 'aprobada']);
    const fila = (await p.e.admin.query('SELECT estado, motivo, recibido_centavos::int AS recibido FROM pagos_en_linea WHERE id = $1', [pago])).rows[0];
    expect(fila).toEqual({ estado: 'por_reembolsar', motivo: 'TICKET_ANULADO', recibido: 36_600 });
    const a = await alertas(pago);
    expect(a.map((x) => x.tipo).sort()).toEqual(['DEVOLUCION_MANUAL', 'TICKET_ANULADO']);
    expect(a.find((x) => x.tipo === 'DEVOLUCION_MANUAL')?.detalle).toMatchObject({ motivo: 'TICKET_ANULADO', ticketId: ticket.id, importeCentavos: 36_600, aDevolverCentavos: 36_600 });
    const otra = await admin.post(`${V}/tickets/${ticket.id}/solicitar-anulacion`, { motivo: 'otra vez' });
    expect([otra.status, otra.body.codigo]).toEqual([422, 'TICKET_NO_ANULABLE']);
    expect((await alertas(pago)).length).toBe(2);
    await p.e.admin.query("UPDATE pagos_en_linea SET actualizado_en = now() - interval '5 hours' WHERE id = $1", [pago]);
    await barrido();
    expect([f.reembolsos.filter((x) => x.cargoId === cargo.id), (await p.e.admin.query('SELECT estado FROM pagos_en_linea WHERE id = $1', [pago])).rows[0].estado]).toEqual([[], 'por_reembolsar']);
  });

  it('suspender con un SPEI pagado: se aprueba sola y la devolución en línea queda manual, con su alerta y sin /refund; el doble clic no repite nada', async () => {
    const { pago, cargo, ticket } = await transferido('as-1');
    // Dos meses ya pagados por adelantado (prepago sintético): hay algo que devolver al suspender.
    await p.e.admin.query(
      "UPDATE ticket_renglones SET desde_mes = (desde_mes + interval '2 months')::date, hasta_mes = (hasta_mes + interval '2 months')::date WHERE ticket_id = $1",
      [ticket.id],
    );
    await p.e.admin.query("UPDATE tags SET pagado_hasta = (pagado_hasta + interval '2 months')::date, actualizado_en = now() WHERE id = ANY($1::uuid[])", [[tag('10000001'), tag('10000002')]]);
    const sug = (await admin.get(`${V}/tags/${tag('10000002')}/reembolso-sugerido`)).body;
    expect([sug.cajaCentavos, sug.enLineaCentavos]).toEqual([0, 18_000]);
    const cuerpo = { motivo: 'Se muda', reembolso: { montoCentavos: 0, sugeridoCentavos: sug.centavos, enLineaCentavos: 18_000 } };
    const r = await admin.post(`${V}/tags/${tag('10000002')}/solicitar-suspension`, cuerpo);
    expect([r.status, r.body.estado, r.body.codigo]).toEqual([201, 'aprobada', undefined]);
    const devoluciones = (await p.e.admin.query('SELECT id, forma, estado, monto_centavos::int AS monto, clave_rastreo, solicitado_por, autorizo_por FROM pagos_en_linea_devoluciones WHERE pago_id = $1', [pago])).rows;
    const yo = p.e.ids.usuarios['admin.demo'];
    expect(devoluciones).toEqual([{ id: expect.any(String), forma: 'manual', estado: 'pendiente', monto: 18_000, clave_rastreo: null, solicitado_por: yo, autorizo_por: yo }]);
    expect((await alertas(pago)).map((x) => [x.tipo, x.variante, x.detalle.aDevolverCentavos, x.detalle.devolucionId])).toEqual([['DEVOLUCION_MANUAL', `devolucion:${devoluciones[0].id}`, 18_000, devoluciones[0].id]]);
    // el segundo clic: ya está suspendido; ni otra devolución ni otra alerta
    const otra = await admin.post(`${V}/tags/${tag('10000002')}/solicitar-suspension`, cuerpo);
    expect([otra.status, otra.body.codigo]).toEqual([422, 'TRANSICION_INVALIDA']);
    expect([(await p.e.admin.query('SELECT count(*)::int AS n FROM pagos_en_linea_devoluciones WHERE pago_id = $1', [pago])).rows[0].n, (await alertas(pago)).length]).toEqual([1, 1]);
    // El barrido no manda el /refund sobre un cargo SPEI.
    const consultas = p.consultasDe(cargo.id);
    await barrido();
    expect([f.reembolsos.filter((x) => x.cargoId === cargo.id), p.consultasDe(cargo.id) - consultas]).toEqual([[], 0]);
    expect((await p.e.admin.query('SELECT estado FROM pagos_en_linea_devoluciones WHERE pago_id = $1', [pago])).rows[0].estado).toBe('pendiente');
  });
});
