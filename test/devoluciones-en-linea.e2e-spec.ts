import { entrar } from './arnes';
import { openpayFalso } from './openpay-falso';
import { piezas } from './pagos-piezas';
import { BarridoPagos } from '../src/modulos/pagos/barrido';

const V = '/api/v1';
const FALLA_4001 = () => ({ ok: false as const, motivo: 'http' as const, estado: 402, codigo: 4001 });

/**
 * Spec 019, T-0 de devoluciones en línea (decisión del Chief del 2026-12-20): en la devolución por suspensión, lo pagado en línea vuelve a
 * la tarjeta por Openpay, nunca sale de la caja. Con la pasarela falsa (`test/openpay-falso.ts`) y el arnés de la F2 (`test/pagos-piezas.ts`):
 * María (F1-R, por TAG, 2026-12-05, H = 2026-12, $90.00 al mes) paga en línea sus dos TAGs ($360.00: 10000001 dic y 10000002 oct–dic); para
 * tener meses no usados se recorren 2 meses los renglones de ese ticket y el pagado hasta de sus TAGs (prepago sintético).
 * Bloques (en orden): (a) sugerido partido; (b) aprobar con dos montos; (c) barrido: GET antes del POST, `/refund` parcial y R5/R6 con el
 * `charge.refunded` propio en vuelo; (d) contracargo: retenida sin `/refund`; (e) ya reflejado y reembolso de fuera; (f) fallos y 48 h;
 * (g) tope por cargo; (h) anulación bloqueada, el 012 «Reembolsos · En línea», el panel y la inmutabilidad.
 */
function armar() {
  const f = openpayFalso();
  const p = piezas(f);
  const sesiones: Record<string, Awaited<ReturnType<typeof entrar>>['api']> = {};
  const t = {
    f, p,
    async iniciar() {
      await p.iniciar();
      for (const u of ['caja.norte', 'super.norte']) {
        const s = await entrar(p.e.app, u);
        if (s.res.body.requiereElegirPrivada) await s.api.put(`${V}/sesion/privada`, { privadaId: p.e.ids.privadas.norte });
        sesiones[u] = s.api;
      }
    },
    panel: (u: 'caja.norte' | 'super.norte') => sesiones[u],
    tag: (n: string) => p.e.ids.tags[`norte:${n}`] as string,
    barrido: () => p.e.app.get(BarridoPagos).correr(),
    /** Un pago de María cobrado en Openpay y aplicado por el webhook, con sus meses recorridos 2 meses adelante (prepago). */
    async aplicadoConPrepago(llave: string) {
      const id = await p.pagar(llave);
      const cargo = f.cobrar(id);
      expect((await p.webhook(p.evento(cargo.id, id))).status).toBe(200);
      const [ticket] = await p.ticketsDe(id);
      expect([(await p.pago(id)).estado, !!ticket]).toEqual(['aplicado', true]);
      await p.e.admin.query(
        "UPDATE ticket_renglones SET desde_mes = (desde_mes + interval '2 months')::date, hasta_mes = (hasta_mes + interval '2 months')::date WHERE ticket_id = $1",
        [ticket.id],
      );
      await p.e.admin.query("UPDATE tags SET pagado_hasta = (pagado_hasta + interval '2 months')::date, actualizado_en = now() WHERE id = ANY($1::uuid[])", [[t.tag('10000001'), t.tag('10000002')]]);
      return { id, cargo, ticket: ticket as { id: string; folio: string } };
    },
    devoluciones: async (pagoId: string) =>
      (await p.e.admin.query(
        `SELECT id, solicitud_id, ticket_id, monto_centavos::int AS monto, sugerido_centavos::int AS sugerido, estado, motivo, reembolso_id, intentos, error,
                hecha_en IS NOT NULL AS hecha, solicitado_por, autorizo_por FROM pagos_en_linea_devoluciones WHERE pago_id = $1 ORDER BY creado_en, id`,
        [pagoId],
      )).rows,
    alertasDe: async (pagoId: string) =>
      (await p.e.admin.query('SELECT tipo, variante, detalle FROM pagos_en_linea_alertas WHERE pago_id = $1 ORDER BY creada_en, tipo, variante', [pagoId])).rows as { tipo: string; variante: string; detalle: Record<string, unknown> }[],
    refunds: (cargoId: string) => f.reembolsos.filter((r) => r.cargoId === cargoId),
    /**
     * Una devolución sintética (superusuario) sobre el pago, con su propia solicitud de suspensión ya aprobada (sintética también): para
     * probar el barrido sin pasar por la aprobación.
     */
    async sintetica(pagoId: string, ticketId: string, monto: number, estado: 'pendiente' | 'hecha' = 'pendiente') {
      const { usuarios, empresas, privadas } = p.e.ids;
      const sol = (await p.e.admin.query(
        `INSERT INTO solicitudes (empresa_id, privada_id, tipo, estado, tag_id, motivo, solicitada_por, resuelta_por, resuelta_en)
         VALUES ($1, $2, 'suspension', 'aprobada', $3, 'Sintética', $4, $5, now()) RETURNING id`,
        [empresas.innovaccess, privadas.norte, t.tag('10000001'), usuarios['caja.norte'], usuarios['super.norte']],
      )).rows[0].id as string;
      return (await p.e.admin.query(
        `INSERT INTO pagos_en_linea_devoluciones (empresa_id, privada_id, solicitud_id, pago_id, ticket_id, monto_centavos, sugerido_centavos, estado, hecha_en, solicitado_por, autorizo_por)
         VALUES ($1, $2, $3, $4, $5, $6, $6, $7, CASE WHEN $7 = 'hecha' THEN now() END, $8, $9) RETURNING id`,
        [empresas.innovaccess, privadas.norte, sol, pagoId, ticketId, monto, estado, usuarios['caja.norte'], usuarios['super.norte']],
      )).rows[0].id as string;
    },
  };
  return t;
}

describe('devolución por suspensión: lo pagado en línea vuelve a la tarjeta (T-0 019, flujo completo)', () => {
  const t = armar();
  let pago = '';
  let cargo: ReturnType<typeof t.f.cobrar>;
  let ticket: { id: string; folio: string };
  let efectivo: { id: string; folio: number };
  let solicitud = '';
  beforeAll(async () => {
    await t.iniciar();
    ({ id: pago, cargo, ticket } = await t.aplicadoConPrepago('dev-a'));
    // 10000002: en línea hasta 2027-02 (dic–feb) y, en efectivo, mar–abr 2027.
    const r = await t.panel('caja.norte')
      .post(`${V}/tickets`, { metodo: 'efectivo', totalEsperadoCentavos: 18_000, titularId: t.p.e.ids.titulares.maria, renglones: [{ tagId: t.tag('10000002'), esquema: 'mensual', meses: 2 }] })
      .set('Idempotency-Key', 'dev-a-caja');
    expect([r.status, r.body.codigo]).toEqual([201, undefined]);
    efectivo = r.body;
  });
  afterAll(async () => {
    await t.p.e?.cerrar();
  });

  it('(a) el sugerido se parte: caja (efectivo) y en línea; centavos es la suma; el desglose lleva método y retenido; la bandeja igual', async () => {
    const r = await t.panel('caja.norte').post(`${V}/tags/${t.tag('10000002')}/solicitar-suspension`, { motivo: 'Se muda' });
    expect(r.status).toBe(201);
    solicitud = r.body.solicitudId;
    expect(r.body.sugerido).toMatchObject({
      desde: '2027-01', hasta: '2027-04', meses: 4, mesesSinTicket: 0, centavos: 36_000, cajaCentavos: 18_000, enLineaCentavos: 18_000,
      desglose: [
        { ticketId: ticket.id, metodo: 'en_linea', retenido: false, motivoRetenido: null, desde: '2027-01', hasta: '2027-02', meses: 2, porMesCentavos: 9_000, subtotalCentavos: 18_000 },
        { ticketId: efectivo.id, metodo: 'efectivo', retenido: false, motivoRetenido: null, desde: '2027-03', hasta: '2027-04', meses: 2, porMesCentavos: 9_000, subtotalCentavos: 18_000 },
      ],
    });
    const item = (await t.panel('super.norte').get(`${V}/solicitudes?estado=pendiente`)).body.items.find((s: { id: string }) => s.id === solicitud);
    expect(item).toMatchObject({ devolucionesEnLinea: [], suspension: { sugerido: { centavos: 36_000, cajaCentavos: 18_000, enLineaCentavos: 18_000 } } });
  });

  it('(b) aprobar: la parte en línea es obligatoria y con su tope; la caja nunca cubre lo pagado en línea; nada se escribe si falla', async () => {
    const aprobar = (reembolso: object) => t.panel('super.norte').post(`${V}/solicitudes/${solicitud}/aprobar`, { reembolso });
    const sinEnLinea = await aprobar({ montoCentavos: 18_000, metodo: 'efectivo', sugeridoCentavos: 36_000 });
    expect([sinEnLinea.status, sinEnLinea.body.codigo, sinEnLinea.body.detalles]).toEqual([422, 'REEMBOLSO_REQUERIDO', { sugeridoCentavos: 36_000, cajaCentavos: 18_000, enLineaCentavos: 18_000 }]);
    const excede = await aprobar({ montoCentavos: 0, sugeridoCentavos: 36_000, enLineaCentavos: 18_001 });
    expect([excede.status, excede.body.codigo, excede.body.detalles]).toEqual([422, 'REEMBOLSO_EXCEDE', { parte: 'en_linea', maximoCentavos: 18_000 }]);
    // Discriminante del T-0: todo en efectivo (como antes) ya no se puede: la caja topa en su parte.
    const todoEnCaja = await aprobar({ montoCentavos: 36_000, metodo: 'efectivo', sugeridoCentavos: 36_000, enLineaCentavos: 0 });
    expect([todoEnCaja.status, todoEnCaja.body.codigo, todoEnCaja.body.detalles]).toEqual([422, 'REEMBOLSO_EXCEDE', { maximoCentavos: 18_000 }]);
    expect(await t.devoluciones(pago)).toEqual([]);
    expect((await t.p.e.admin.query('SELECT count(*)::int AS n FROM reembolsos')).rows[0].n).toBe(0);
  });

  it('(b) aprobar con la caja completa y la tarjeta menor: reembolso en caja solo del ticket en efectivo y una devolución pendiente; sin /refund todavía', async () => {
    const r = await t.panel('super.norte').post(`${V}/solicitudes/${solicitud}/aprobar`, { reembolso: { montoCentavos: 18_000, metodo: 'efectivo', sugeridoCentavos: 36_000, enLineaCentavos: 10_000 } });
    expect([r.status, r.body.codigo]).toEqual([200, undefined]);
    expect(r.body.reembolso).toMatchObject({ montoCentavos: 18_000, sugeridoCentavos: 18_000, metodo: 'efectivo', ticketIds: [efectivo.id] });
    expect(r.body.devolucionesEnLinea).toEqual([
      { id: expect.any(String), pagoId: pago, ticketId: ticket.id, ticketFolio: Number(ticket.folio), montoCentavos: 10_000, sugeridoCentavos: 18_000, estado: 'pendiente', motivo: null, en: expect.any(String), hechaEn: null },
    ]);
    const { usuarios } = t.p.e.ids;
    expect(await t.devoluciones(pago)).toEqual([expect.objectContaining({
      solicitud_id: solicitud, ticket_id: ticket.id, monto: 10_000, sugerido: 18_000, estado: 'pendiente', intentos: 0, hecha: false, solicitado_por: usuarios['caja.norte'], autorizo_por: usuarios['super.norte'],
    })]);
    const devolver = (await t.p.e.admin.query("SELECT usuario_id, autorizo_id, despues FROM bitacora WHERE entidad = 'pago' AND entidad_id = $1 AND accion = 'devolver'", [pago])).rows;
    expect(devolver).toEqual([{ usuario_id: usuarios['caja.norte'], autorizo_id: usuarios['super.norte'], despues: expect.objectContaining({ solicitudId: solicitud, montoCentavos: 10_000 }) }]);
    const aprobar = (await t.p.e.admin.query("SELECT despues FROM bitacora WHERE entidad = 'solicitud' AND entidad_id = $1 AND accion = 'aprobar'", [solicitud])).rows[0].despues;
    expect(aprobar).toMatchObject({ reembolsoCentavos: 18_000, devolucionEnLineaCentavos: 10_000 });
    expect(t.refunds(cargo.id)).toHaveLength(0);
    expect((await t.p.e.admin.query("SELECT to_char(suspendido_desde, 'YYYY-MM') AS s FROM tags WHERE id = $1", [t.tag('10000002')])).rows[0].s).toBe('2026-12');
  });

  it('(c) el barrido: GET antes del POST, /refund parcial con el monto, hecha; el charge.refunded propio en vuelo no alerta (R5/R6); no se repite', async () => {
    const ops: string[] = [];
    const sonda = t.f.durante;
    let enVuelo = true;
    t.f.durante = async (op, id) => {
      await sonda?.(op, id);
      if (id === cargo.id) ops.push(op);
      if (op !== 'reembolsar' || id !== cargo.id || !enVuelo) return;
      enVuelo = false;
      // Openpay ya hizo el parcial y manda el webhook antes de que el barrido guarde la respuesta: la devolución sigue pendiente.
      Object.assign(cargo, { reembolsado: true, reembolsadoCentavos: 10_000 });
      t.f.responderReembolso = () => ({ ok: true, valor: { id: 'trr-dev-a' } });
      await t.p.soltarFreno(pago);
      expect((await t.p.webhook(t.p.evento(cargo.id, pago, 'charge.refunded'))).status).toBe(200);
    };
    try {
      expect(await t.barrido()).toMatchObject({ devolucion_hecha: 1 });
    } finally {
      t.f.durante = sonda;
    }
    expect(ops.indexOf('reembolsar')).toBeGreaterThan(-1);
    expect(ops.indexOf('consultar')).toBeLessThan(ops.indexOf('reembolsar'));
    expect(t.refunds(cargo.id)).toEqual([{ cargoId: cargo.id, descripcion: 'Devolucion por suspension Keyloop', importeCentavos: 10_000 }]);
    expect(await t.devoluciones(pago)).toEqual([expect.objectContaining({ estado: 'hecha', reembolso_id: 'trr-dev-a', hecha: true })]);
    // Mutante «quitar `pendiente` de lo propio»: la alerta REEMBOLSADO_FUERA aparecería aquí.
    expect((await t.alertasDe(pago)).map((a) => a.tipo)).toEqual([]);
    expect((await t.p.pago(pago)).estado).toBe('aplicado');
    await t.barrido();
    expect(t.refunds(cargo.id)).toHaveLength(1);
    // H6: ninguna llamada a Openpay con una transacción de la app abierta.
    expect(t.p.sondas.filter((s) => s.enTransaccion > 0)).toEqual([]);
  });

  it('(h) el ticket en línea con devolución no se anula; el panel la muestra; el 012 la suma como «En línea» (la caja no)', async () => {
    const an = await t.panel('caja.norte').post(`${V}/tickets/${ticket.id}/solicitar-anulacion`, { motivo: 'Prueba' });
    expect([an.status, an.body.codigo, Object.keys(an.body.detalles ?? {})]).toEqual([409, 'TICKET_CON_REEMBOLSO', ['devolucionId']]);

    const lista = await t.panel('super.norte').get(`${V}/pagos-en-linea`);
    expect(lista.status).toBe(200);
    const item = lista.body.items.find((x: { id: string }) => x.id === pago);
    expect(item.devoluciones).toEqual([expect.objectContaining({ solicitudId: solicitud, ticketId: ticket.id, ticketFolio: Number(ticket.folio), montoCentavos: 10_000, estado: 'hecha', motivo: null, intentos: 0 })]);

    // El reembolso en caja y la devolución, al 2026-12-05 12:00 local (el «hoy» de la app); la devolución ya no cambia: sin el trigger.
    const local = "('2026-12-05 12:00'::timestamp AT TIME ZONE (SELECT zona_horaria FROM privadas WHERE id = $2))";
    await t.p.sinTrigger(`UPDATE reembolsos SET creado_en = ${local} WHERE solicitud_id = $1`, [solicitud, t.p.e.ids.privadas.norte]);
    await t.p.sinTrigger(`UPDATE pagos_en_linea_devoluciones SET hecha_en = ${local} WHERE solicitud_id = $1`, [solicitud, t.p.e.ids.privadas.norte]);
    const rep = await t.panel('super.norte').get(`${V}/reportes/cierre?fecha=2026-12-05`);
    expect(rep.status).toBe(200);
    expect(rep.body.resultados.dia.reembolsos).toEqual({ totalCentavos: -28_000, porMetodo: [{ metodo: 'efectivo', centavos: -18_000 }, { metodo: 'en_linea', centavos: -10_000 }] });
    expect(rep.body.reembolsosDelDia.map((x: { metodo: string; montoCentavos: number }) => [x.metodo, x.montoCentavos])).toEqual([['efectivo', 18_000]]);
  });

  it('(g) tope por cargo: con lo ya devuelto, el sugerido en línea topa en total − devuelto (mutante: quitar el tope)', async () => {
    // Otra devolución hecha de 200.00 sobre el mismo cargo: devuelto 300.00 de 360.00 ⇒ quedan 60.00 (el renglón de feb vale 90.00).
    await t.sintetica(pago, ticket.id, 20_000, 'hecha');
    const r = await t.panel('caja.norte').post(`${V}/tags/${t.tag('10000001')}/solicitar-suspension`, { motivo: 'Pausa' });
    expect(r.status).toBe(201);
    solicitud = r.body.solicitudId;
    expect(r.body.sugerido).toMatchObject({ meses: 2, mesesSinTicket: 1, cajaCentavos: 0, enLineaCentavos: 6_000, centavos: 6_000, desglose: [{ metodo: 'en_linea', retenido: false, subtotalCentavos: 9_000 }] });
    // Solo en línea: sin método ni candado de la caja.
    const a = await t.panel('super.norte').post(`${V}/solicitudes/${solicitud}/aprobar`, { reembolso: { montoCentavos: 0, sugeridoCentavos: 6_000, enLineaCentavos: 6_000 } });
    expect([a.status, a.body.codigo, a.body.reembolso, a.body.devolucionesEnLinea.map((d: { montoCentavos: number }) => d.montoCentavos)]).toEqual([200, undefined, null, [6_000]]);
  });

  it('(d) con contracargo el barrido nunca manda /refund: la devolución queda retenida con alerta CONTRACARGO (mutante: quitar el chequeo)', async () => {
    // Openpay cuadra con lo hecho (100 + 200): sin el chequeo de contracargo, el barrido mandaría el /refund de 60.00.
    Object.assign(cargo, { estado: 'chargeback_pending', reembolsado: true, reembolsadoCentavos: 30_000 });
    expect(await t.barrido()).toMatchObject({ devolucion_retenida: 1 });
    expect(t.refunds(cargo.id)).toHaveLength(1);
    const ultima = (await t.devoluciones(pago)).at(-1);
    expect(ultima).toMatchObject({ solicitud_id: solicitud, monto: 6_000, estado: 'retenida', motivo: 'CONTRACARGO', hecha: false });
    expect((await t.alertasDe(pago)).map((a) => `${a.tipo}/${a.variante}`)).toEqual(['CONTRACARGO/chargeback_pending']);
    // Otra corrida no la toca.
    await t.barrido();
    expect(t.refunds(cargo.id)).toHaveLength(1);
  });

  it('(h) inmutabilidad: una devolución terminada no cambia ni se borra (42501, también el dueño)', async () => {
    const [d] = await t.devoluciones(pago);
    await expect(t.p.e.admin.query("UPDATE pagos_en_linea_devoluciones SET motivo = 'x' WHERE id = $1", [d.id])).rejects.toMatchObject({ code: '42501' });
    await expect(t.p.e.admin.query('DELETE FROM pagos_en_linea_devoluciones WHERE id = $1', [d.id])).rejects.toMatchObject({ code: '42501' });
  });
});

describe('devolución por suspensión: el barrido con lo que diga Openpay (T-0 019)', () => {
  const t = armar();
  let pago = '';
  let cargo: ReturnType<typeof t.f.cobrar>;
  let ticket: { id: string; folio: string };
  const estado = async (id: string) => (await t.p.e.admin.query('SELECT estado, motivo, reembolso_id, intentos, error FROM pagos_en_linea_devoluciones WHERE id = $1', [id])).rows[0];
  beforeAll(async () => {
    await t.iniciar();
    ({ id: pago, cargo, ticket } = await t.aplicadoConPrepago('dev-b'));
  });
  afterAll(async () => {
    await t.p.e?.cerrar();
  });

  it('(f) fallos sin devoluciones hechas: reintenta con espera; al 3.º alerta REEMBOLSO_FALLIDO (variante = id, una vez); a las 48 h, SIN_CONCILIAR/devolucion:<id>', async () => {
    const d = await t.sintetica(pago, ticket.id, 1_000);
    const envejecer = () => t.p.e.admin.query("UPDATE pagos_en_linea_devoluciones SET actualizado_en = now() - interval '5 hours' WHERE id = $1", [d]);
    for (let i = 0; i < 4; i++) {
      t.f.responderReembolso = FALLA_4001;
      expect(await t.barrido()).toMatchObject({ devolucion_pendiente: 1 });
      await envejecer();
    }
    expect(await estado(d)).toEqual({ estado: 'pendiente', motivo: null, reembolso_id: null, intentos: 4, error: '402 (openpay 4001)' });
    expect((await t.alertasDe(pago)).map((a) => [a.tipo, a.variante, a.detalle.devolucionId])).toEqual([['REEMBOLSO_FALLIDO', d, d]]);
    // Dentro de la espera, ni GET ni POST.
    await t.p.e.admin.query('UPDATE pagos_en_linea_devoluciones SET actualizado_en = now() WHERE id = $1', [d]);
    const consultas = t.p.consultasDe(cargo.id);
    expect(await t.barrido()).toMatchObject({ devolucion_en_espera: 1 });
    expect(t.p.consultasDe(cargo.id)).toBe(consultas);
    // 49 h pendiente: alerta SIN_CONCILIAR (variante devolucion:<id>) y, esta vez, el /refund sale.
    await t.p.e.admin.query("UPDATE pagos_en_linea_devoluciones SET estado_desde = now() - interval '49 hours', actualizado_en = now() - interval '5 hours' WHERE id = $1", [d]);
    expect(await t.barrido()).toMatchObject({ devolucion_hecha: 1 });
    expect((await t.alertasDe(pago)).map((a) => `${a.tipo}/${a.variante}`).sort()).toEqual([`REEMBOLSO_FALLIDO/${d}`, `SIN_CONCILIAR/devolucion:${d}`]);
    expect([(await estado(d)).estado, t.refunds(cargo.id).map((r) => r.importeCentavos), cargo.reembolsadoCentavos]).toEqual(['hecha', [1_000, 1_000, 1_000, 1_000, 1_000], 1_000]);
  });

  it('(e) si el GET ya refleja la devolución (un /refund anterior respondió tarde), hecha sin otro POST', async () => {
    const d = await t.sintetica(pago, ticket.id, 2_000);
    const antes = t.refunds(cargo.id).length;
    Object.assign(cargo, { reembolsadoCentavos: 3_000 });
    expect(await t.barrido()).toMatchObject({ devolucion_hecha: 1 });
    expect([await estado(d), t.refunds(cargo.id).length]).toEqual([{ estado: 'hecha', motivo: null, reembolso_id: null, intentos: 0, error: null }, antes]);
  });

  it('(c) sin novedad en Openpay: POST /refund con el monto de esta devolución', async () => {
    const d = await t.sintetica(pago, ticket.id, 2_000);
    expect(await t.barrido()).toMatchObject({ devolucion_hecha: 1 });
    expect(t.refunds(cargo.id).at(-1)).toEqual({ cargoId: cargo.id, descripcion: 'Devolucion por suspension Keyloop', importeCentavos: 2_000 });
    expect((await estado(d)).estado).toBe('hecha');
    expect(cargo.reembolsadoCentavos).toBe(5_000);
  });

  it('RC-1 (review #96): con devoluciones hechas, un /refund fallido (o con timeout) no se reintenta: retenida con REEMBOLSO_FALLIDO, sin otro POST', async () => {
    const d = await t.sintetica(pago, ticket.id, 1_000);
    t.f.responderReembolso = FALLA_4001;
    expect(await t.barrido()).toMatchObject({ devolucion_pendiente: 1 });
    const posts = t.refunds(cargo.id).length;
    await t.p.e.admin.query("UPDATE pagos_en_linea_devoluciones SET actualizado_en = now() - interval '5 hours' WHERE id = $1", [d]);
    expect(await t.barrido()).toMatchObject({ devolucion_retenida: 1 });
    expect([await estado(d), t.refunds(cargo.id).length]).toEqual([{ estado: 'retenida', motivo: 'REEMBOLSO_FALLIDO', reembolso_id: null, intentos: 1, error: '402 (openpay 4001)' }, posts]);
    expect((await t.alertasDe(pago)).map((a) => `${a.tipo}/${a.variante}`)).toContain(`REEMBOLSO_FALLIDO/${d}`);
  });

  it('(e) un reembolso de fuera (Openpay no cuadra con lo hecho): retenida con REEMBOLSADO_FUERA/devolucion:<id>, sin POST; RC-2: cada devolución alerta aparte', async () => {
    const antes = t.refunds(cargo.id).length;
    Object.assign(cargo, { reembolsadoCentavos: 20_000 });
    const ids: string[] = [];
    for (const monto of [3_000, 2_500]) {
      const d = await t.sintetica(pago, ticket.id, monto);
      ids.push(d);
      expect(await t.barrido()).toMatchObject({ devolucion_retenida: 1 });
      expect([await estado(d), t.refunds(cargo.id).length]).toEqual([{ estado: 'retenida', motivo: 'REEMBOLSADO_FUERA', reembolso_id: null, intentos: 0, error: null }, antes]);
      // La oficina resuelve la alerta antes de la siguiente: aun resuelta, la de otra devolución no se pierde (variante distinta).
      await t.p.e.admin.query("UPDATE pagos_en_linea_alertas SET resuelta_en = now(), resuelta_por = $2, resolucion = 'Prueba' WHERE pago_id = $1 AND resuelta_en IS NULL", [pago, t.p.e.ids.usuarios['super.norte']]);
    }
    const fuera = (await t.alertasDe(pago)).filter((a) => a.tipo === 'REEMBOLSADO_FUERA').map((a) => a.variante).sort();
    expect(fuera).toEqual(ids.map((d) => `devolucion:${d}`).sort());
  });

  it('(a) Q3/Q4: con el cargo retenido, la parte en línea del sugerido vale 0 y se marca retenida; se aprueba sin devolución', async () => {
    const r = await t.panel('caja.norte').post(`${V}/tags/${t.tag('10000002')}/solicitar-suspension`, { motivo: 'Se muda' });
    expect(r.status).toBe(201);
    expect(r.body.sugerido).toMatchObject({ meses: 2, cajaCentavos: 0, enLineaCentavos: 0, centavos: 0, desglose: [{ ticketId: ticket.id, metodo: 'en_linea', retenido: true, motivoRetenido: 'reembolsado_fuera', subtotalCentavos: 18_000 }] });
    const a = await t.panel('super.norte').post(`${V}/solicitudes/${r.body.solicitudId}/aprobar`, {});
    expect([a.status, a.body.estado, a.body.reembolso, a.body.devolucionesEnLinea]).toEqual([200, 'aprobada', null, []]);
  });
});

/**
 * Review #96 (tester): objetivo casa (privada `por_unidad`, cuota de casa) con un pago en línea, y la aprobación solo en línea con la caja
 * de hoy ya cerrada: la devolución a la tarjeta no toca la caja, así que no hay `DIA_CERRADO`. María vive sola en UNO-A-101.
 */
describe('devolución por suspensión: casa pagada en línea y caja cerrada (T-0 019)', () => {
  const t = armar();
  let casa = '';
  let pago = '';
  let ticket: { id: string };
  beforeAll(async () => {
    await t.iniciar();
    const { e } = t.p;
    const admin = await entrar(e.app, 'admin.demo');
    if (admin.res.body.requiereElegirPrivada) await admin.api.put(`${V}/sesion/privada`, { privadaId: e.ids.privadas.norte });
    const tarifa = await admin.api.post(`${V}/tarifas`, {
      mensualResidente: 9000, mensualProveedor: 11500, mensualPersonalEspecial: 0, cicloEscolar: 20000, nuevoTag: 20000, reposicion: 15000, portaTag: 3000,
      anualidadMesesCobrados: 12, ivaBp: 1600, mensualUnidad: 25000,
    });
    expect(tarifa.status).toBe(201);
    expect((await admin.api.patch(`${V}/configuracion`, { modalidadCobro: 'por_unidad' })).status).toBe(200);
    casa = (await e.admin.query("SELECT id FROM unidades WHERE clave = 'UNO-A-101'")).rows[0].id;
    await e.admin.query("UPDATE unidades SET pagado_hasta = '2026-11-01' WHERE id = $1", [casa]);
    pago = await t.p.pagar('dev-casa');
    const cargo = t.f.cobrar(pago);
    expect((await t.p.webhook(t.p.evento(cargo.id, pago))).status).toBe(200);
    [ticket] = await t.p.ticketsDe(pago);
    expect([(await t.p.pago(pago)).estado, !!ticket]).toEqual(['aplicado', true]);
    // Prepago sintético: la cuota de dic pasa a feb 2027 (ene queda sin ticket) y la casa (y sus TAGs, su espejo) queda pagada hasta feb.
    await e.admin.query(
      "UPDATE ticket_renglones SET desde_mes = (desde_mes + interval '2 months')::date, hasta_mes = (hasta_mes + interval '2 months')::date WHERE ticket_id = $1",
      [ticket.id],
    );
    await e.admin.query("UPDATE unidades SET pagado_hasta = '2027-02-01' WHERE id = $1", [casa]);
    await e.admin.query("UPDATE tags SET pagado_hasta = '2027-02-01', actualizado_en = now() WHERE titular_id = $1 AND NOT sin_cobro AND estado_admin <> 'cancelado'", [e.ids.titulares.maria]);
  });
  afterAll(async () => {
    await t.p.e?.cerrar();
  });

  it('la casa da el sugerido en línea de su cuota; con la caja de hoy cerrada, aprobar solo en línea es 200 y deja la devolución pendiente', async () => {
    const r = await t.panel('caja.norte').post(`${V}/unidades/${casa}/solicitar-suspension`, { motivo: 'Casa en venta' });
    expect([r.status, r.body.codigo]).toEqual([201, undefined]);
    const s = r.body.sugerido;
    expect(s).toMatchObject({ desde: '2027-01', hasta: '2027-02', meses: 2, mesesSinTicket: 1, cajaCentavos: 0, desglose: [{ ticketId: ticket.id, metodo: 'en_linea', retenido: false, motivoRetenido: null, tipo: 'cuota_unidad' }] });
    expect([s.enLineaCentavos > 0, s.enLineaCentavos, s.centavos]).toEqual([true, s.desglose[0].subtotalCentavos, s.enLineaCentavos]);

    const { e } = t.p;
    const norte = e.ids.privadas.norte;
    const hoy = (await e.admin.query('SELECT ((now() AT TIME ZONE zona_horaria)::date)::text AS d FROM privadas WHERE id = $1', [norte])).rows[0].d;
    await e.admin.query(
      `INSERT INTO cierres_caja (empresa_id, privada_id, fecha, saldo_inicial_centavos, efectivo_cobrado_centavos, gastos_efectivo_centavos, esperado_centavos,
         contado_centavos, diferencia_centavos, retiro_banco_centavos, saldo_calculado_centavos, saldo_a_continuar_centavos, cerrado_por, resumen)
       VALUES ($1, $2, $3, 0, 0, 0, 0, 0, 0, 0, 0, 0, $4, '{"version": 1, "tickets": [], "gastos": []}')`,
      [e.ids.empresas.innovaccess, norte, hoy, e.ids.usuarios['admin.demo']],
    );
    const a = await t.panel('super.norte').post(`${V}/solicitudes/${r.body.solicitudId}/aprobar`, { reembolso: { montoCentavos: 0, sugeridoCentavos: s.centavos, enLineaCentavos: s.enLineaCentavos } });
    expect([a.status, a.body.codigo, a.body.reembolso]).toEqual([200, undefined, null]);
    expect(await t.devoluciones(pago)).toEqual([expect.objectContaining({ solicitud_id: r.body.solicitudId, ticket_id: ticket.id, monto: s.enLineaCentavos, estado: 'pendiente' })]);
    expect((await e.admin.query("SELECT to_char(suspendida_desde, 'YYYY-MM') AS s FROM unidades WHERE id = $1", [casa])).rows[0].s).toBe('2026-12');
    expect((await e.admin.query('SELECT count(*)::int AS n FROM reembolsos')).rows[0].n).toBe(0);
  });
});
