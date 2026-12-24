import { CUERPO_PAGAR, entrar } from './arnes';
import { openpayFalso } from './openpay-falso';
import { R, piezas } from './pagos-piezas';

const V = '/api/v1';

/**
 * Spec 035, T-1: la aprobación automática del administrador con dinero que pasó por Openpay (AC-4 y AC-8). F1-R al 2026-12-05
 * (H = 2026-12, $90.00 al mes): María paga en línea sus dos TAGs ($360.00) y, para tener meses no usados, se recorren 2 meses los
 * renglones de ese ticket y el pagado hasta de sus TAGs (prepago sintético, como `devoluciones-en-linea`). Pasarela falsa.
 */
function armar(medio: 'tarjeta' | 'spei') {
  const f = openpayFalso();
  const p = piezas(f, medio);
  let admin: Awaited<ReturnType<typeof entrar>>['api'];
  let caja: Awaited<ReturnType<typeof entrar>>['api'];
  const t = {
    f, p,
    async iniciar() {
      await p.iniciar();
      const sesion = async (u: string) => {
        const s = await entrar(p.e.app, u);
        if (s.res.body.requiereElegirPrivada) await s.api.put(`${V}/sesion/privada`, { privadaId: p.e.ids.privadas.norte });
        return s.api;
      };
      admin = await sesion('admin.demo');
      caja = await sesion('caja.norte');
    },
    admin: () => admin,
    caja: () => caja,
    tag: (n: string) => p.e.ids.tags[`norte:${n}`] as string,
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
    conteos: async () =>
      (await p.e.admin.query(
        `SELECT (SELECT count(*) FROM solicitudes)::int AS solicitudes, (SELECT count(*) FROM reembolsos)::int AS reembolsos,
                (SELECT count(*) FROM pagos_en_linea_devoluciones)::int AS devoluciones, (SELECT count(*) FROM bitacora)::int AS bitacora`,
      )).rows[0] as Record<string, number>,
  };
  return t;
}

describe('aprobación automática con un pago en línea aplicado (spec 035: AC-8 y la anulación)', () => {
  const t = armar('tarjeta');
  beforeAll(() => t.iniciar());
  afterAll(async () => {
    await t.p.e?.cerrar();
  });

  it('anular el ticket en línea: el administrador lo anula en una llamada y el pago pasa a por_reembolsar (TICKET_ANULADO) con su alerta; el segundo clic no repite nada', async () => {
    const { id: pago, ticket } = await t.aplicadoConPrepago('al-1');
    const r = await t.admin().post(`${V}/tickets/${ticket.id}/solicitar-anulacion`, { motivo: 'El residente pagó dos veces' });
    expect([r.status, r.body.estado]).toEqual([201, 'aprobada']);
    expect((await t.p.pago(pago)).estado).toBe('por_reembolsar');
    const alertas = (await t.p.e.admin.query("SELECT tipo FROM pagos_en_linea_alertas WHERE pago_id = $1 ORDER BY tipo", [pago])).rows.map((x) => x.tipo);
    expect(alertas).toEqual(['TICKET_ANULADO']);
    const sol = (await t.p.e.admin.query('SELECT estado, solicitada_por, resuelta_por FROM solicitudes WHERE id = $1', [r.body.solicitudId])).rows[0];
    expect(sol).toEqual({ estado: 'aprobada', solicitada_por: t.p.e.ids.usuarios['admin.demo'], resuelta_por: t.p.e.ids.usuarios['admin.demo'] });
    const otra = await t.admin().post(`${V}/tickets/${ticket.id}/solicitar-anulacion`, { motivo: 'otra vez' });
    expect([otra.status, otra.body.codigo]).toEqual([422, 'TICKET_NO_ANULABLE']);
    expect((await t.p.e.admin.query("SELECT count(*)::int AS n FROM pagos_en_linea_alertas WHERE pago_id = $1", [pago])).rows[0].n).toBe(1);
  });

  it('AC-8: suspensión con parte en caja y parte en línea: un reembolso en caja, su devolución pendiente a la tarjeta y el TAG suspendido, todo de una llamada', async () => {
    const { id: pago, ticket } = await t.aplicadoConPrepago('al-2');
    // 10000002: en línea hasta 2027-02 (dic–feb) y, en efectivo, mar–abr 2027.
    const efectivo = await t.caja()
      .post(`${V}/tickets`, { metodo: 'efectivo', totalEsperadoCentavos: 18_000, titularId: t.p.e.ids.titulares.maria, renglones: [{ tagId: t.tag('10000002'), esquema: 'mensual', desde: '2027-03', meses: 2 }] })
      .set('Idempotency-Key', 'al-2-caja');
    expect([efectivo.status, efectivo.body.codigo]).toEqual([201, undefined]);
    const sug = await t.admin().get(`${V}/tags/${t.tag('10000002')}/reembolso-sugerido`);
    expect([sug.status, sug.body.centavos, sug.body.cajaCentavos, sug.body.enLineaCentavos]).toEqual([200, 36_000, 18_000, 18_000]);

    const antes = await t.conteos();
    // sin la parte en línea: 422, y no queda nada
    const sinLinea = await t.admin().post(`${V}/tags/${t.tag('10000002')}/solicitar-suspension`, { motivo: 'Se muda', reembolso: { montoCentavos: 18_000, metodo: 'efectivo', sugeridoCentavos: 36_000 } });
    expect([sinLinea.status, sinLinea.body.codigo]).toEqual([422, 'REEMBOLSO_REQUERIDO']);
    expect(await t.conteos()).toEqual(antes);

    const r = await t.admin().post(`${V}/tags/${t.tag('10000002')}/solicitar-suspension`, {
      motivo: 'Se muda', reembolso: { montoCentavos: 18_000, metodo: 'efectivo', sugeridoCentavos: 36_000, enLineaCentavos: 10_000 },
    });
    expect([r.status, r.body.estado]).toEqual([201, 'aprobada']);
    const { usuarios } = t.p.e.ids;
    const admin = usuarios['admin.demo'];
    expect((await t.p.e.admin.query('SELECT monto_centavos::int AS monto, ticket_ids, solicitado_por, autorizo_por FROM reembolsos WHERE solicitud_id = $1', [r.body.solicitudId])).rows)
      .toEqual([{ monto: 18_000, ticket_ids: [efectivo.body.id], solicitado_por: admin, autorizo_por: admin }]);
    expect((await t.p.e.admin.query('SELECT pago_id, ticket_id, monto_centavos::int AS monto, estado, solicitado_por, autorizo_por FROM pagos_en_linea_devoluciones WHERE solicitud_id = $1', [r.body.solicitudId])).rows)
      .toEqual([{ pago_id: pago, ticket_id: ticket.id, monto: 10_000, estado: 'pendiente', solicitado_por: admin, autorizo_por: admin }]);
    expect((await t.p.e.admin.query("SELECT to_char(suspendido_desde, 'YYYY-MM') AS s FROM tags WHERE id = $1", [t.tag('10000002')])).rows[0].s).toBe('2026-12');
    expect(t.f.reembolsos.filter((x) => x.cargoId)).toHaveLength(0); // el /refund lo hace el barrido, nunca dentro de la petición
    const despues = (await t.p.e.admin.query("SELECT despues FROM bitacora WHERE entidad = 'solicitud' AND entidad_id = $1 AND accion = 'aprobar'", [r.body.solicitudId])).rows[0].despues;
    expect(despues).toMatchObject({ automatica: true, reembolsoCentavos: 18_000, devolucionEnLineaCentavos: 10_000 });
    // el segundo clic: ya está suspendido; ni otro reembolso ni otra devolución
    const otra = await t.admin().post(`${V}/tags/${t.tag('10000002')}/solicitar-suspension`, { motivo: 'otra', reembolso: { montoCentavos: 0, sugeridoCentavos: 0, enLineaCentavos: 0 } });
    expect([otra.status, otra.body.codigo]).toEqual([422, 'TRANSICION_INVALIDA']);
    expect((await t.conteos()).reembolsos).toBe(antes.reembolsos + 1);
    expect((await t.conteos()).devoluciones).toBe(antes.devoluciones + 1);
  });
});

describe('aprobación automática con un pago en línea abierto (spec 035, AC-4)', () => {
  const t = armar('spei');
  beforeAll(async () => {
    await t.iniciar();
    await t.p.e.admin.query("UPDATE tags SET pagado_hasta = '2026-12-01', actualizado_en = now() WHERE id = ANY($1::uuid[])", [[t.tag('10000001'), t.tag('10000002'), t.tag('10000003')]]);
  });
  afterAll(async () => {
    await t.p.e?.cerrar();
  });

  it('con el TAG en un pago pendiente, la suspensión del administrador es 409 PAGO_EN_CURSO y no cambia ni un conteo; cerrado el pago, procede', async () => {
    await t.p.liberarLimite();
    const pago = await t.p.web().post(`${R}/pagos`, CUERPO_PAGAR).set('Idempotency-Key', 'al-3');
    expect([pago.status, pago.body.estado]).toEqual([201, 'pendiente']);
    const antes = await t.conteos();
    const r = await t.admin().post(`${V}/tags/${t.tag('10000001')}/solicitar-suspension`, { motivo: 'Se muda', reembolso: { montoCentavos: 0, sugeridoCentavos: 0 } });
    expect([r.status, r.body.codigo]).toEqual([409, 'PAGO_EN_CURSO']);
    expect(await t.conteos()).toEqual(antes);
    expect((await t.p.e.admin.query('SELECT suspendido_desde IS NOT NULL AS s FROM tags WHERE id = $1', [t.tag('10000001')])).rows[0].s).toBe(false);
    await t.p.e.admin.query("UPDATE pagos_en_linea SET estado = 'rechazado', actualizado_en = now() WHERE estado IN ('creando', 'pendiente')");
    const ok = await t.admin().post(`${V}/tags/${t.tag('10000001')}/solicitar-suspension`, { motivo: 'Se muda', reembolso: { montoCentavos: 0, sugeridoCentavos: 0 } });
    expect([ok.status, ok.body.estado]).toEqual([201, 'aprobada']);
  });
});
