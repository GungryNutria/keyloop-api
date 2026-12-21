import { Client } from 'pg';
import { CORREOS_F1R } from '../src/db/semillas-f1r';
import { entrar } from './arnes';
import { openpayFalso } from './openpay-falso';
import { R, piezas } from './pagos-piezas';
import { BarridoPagos } from '../src/modulos/pagos/barrido';

const V = '/api/v1';
const FALLA_4001 = () => ({ ok: false as const, motivo: 'http' as const, estado: 402, codigo: 4001 });

/**
 * Spec 020 F2, T-4: alertas del pago en línea (S19, S25, Q5), anulación de un ticket en línea con reembolso (Q4), la lista del panel, el
 * interruptor por privada, el trigger de `tickets.autor_sistema`, N5 (barrido ocupado) y N6 (GRANT por columnas). Con la pasarela falsa
 * (`test/openpay-falso.ts`) y el arnés común de la T-3 (`test/pagos-piezas.ts`).
 */
function armar() {
  const f = openpayFalso();
  const p = piezas(f);
  const sesiones: Record<string, ReturnType<typeof entrarPanel> extends Promise<infer T> ? T : never> = {};
  async function entrarPanel(usuario: string) {
    const s = await entrar(p.e.app, usuario);
    if (s.res.body.requiereElegirPrivada) await s.api.put(`${V}/sesion/privada`, { privadaId: p.e.ids.privadas.norte });
    return s.api;
  }
  return {
    f, p,
    async iniciar() {
      await p.iniciar();
      for (const u of ['caja.norte', 'super.norte', 'admin.demo']) sesiones[u] = await entrarPanel(u);
    },
    panel: (u: 'caja.norte' | 'super.norte' | 'admin.demo') => sesiones[u],
    barrido: () => p.e.app.get(BarridoPagos),
    alertasDe: async (pagoId: string) =>
      (await p.e.admin.query(
        'SELECT id, tipo, variante, detalle, resuelta_en IS NOT NULL AS resuelta, resuelta_por, resolucion FROM pagos_en_linea_alertas WHERE pago_id = $1 ORDER BY creada_en, tipo',
        [pagoId],
      )).rows,
    /** Un pago de María cobrado en Openpay y aplicado por el webhook; devuelve su id, su cargo (el objeto «en Openpay») y su ticket. */
    async aplicado(llave: string) {
      const id = await p.pagar(llave);
      const cargo = f.cobrar(id);
      expect((await p.webhook(p.evento(cargo.id, id))).status).toBe(200);
      const [ticket] = await p.ticketsDe(id);
      expect([(await p.pago(id)).estado, !!ticket]).toEqual(['aplicado', true]);
      return { id, cargo, ticket };
    },
    /** Q4: caja.norte solicita la anulación del ticket y super.norte la aprueba. */
    async anular(ticketId: string, motivo = 'Pagó dos veces') {
      const s = await sesiones['caja.norte'].post(`${V}/tickets/${ticketId}/solicitar-anulacion`, { motivo });
      expect(s.status).toBe(201);
      const ok = await sesiones['super.norte'].post(`${V}/solicitudes/${s.body.solicitudId}/aprobar`, {});
      expect([ok.status, ok.body.estado]).toEqual([200, 'aprobada']);
    },
    /** Pasa la espera del reembolso (2, 4, 8… min) moviendo `actualizado_en` atrás. */
    envejecer: (id: string) => p.e.admin.query("UPDATE pagos_en_linea SET actualizado_en = now() - interval '5 hours' WHERE id = $1", [id]),
  };
}

describe('pago en línea: anulación de un ticket en línea y alertas de dinero (spec 020 F2, T-4)', () => {
  const t = armar();
  beforeAll(() => t.iniciar());
  afterAll(async () => {
    await t.p.e?.cerrar();
  });

  it('Q4 (discriminante): anular el ticket en línea pasa el pago a por_reembolsar (TICKET_ANULADO) con alerta y bitácora; el barrido hace 1 /refund y no lo repite', async () => {
    const { id, cargo, ticket } = await t.aplicado('q4-1');
    const s = await t.panel('caja.norte').post(`${V}/tickets/${ticket.id}/solicitar-anulacion`, { motivo: 'Pagó dos veces' });
    expect(s.status).toBe(201);
    const ok = await t.panel('super.norte').post(`${V}/solicitudes/${s.body.solicitudId}/aprobar`, {});
    expect([ok.status, ok.body.estado]).toEqual([200, 'aprobada']);
    expect((await t.p.e.admin.query('SELECT estado FROM tickets WHERE id = $1', [ticket.id])).rows[0].estado).toBe('anulado');
    expect(await t.p.pago(id)).toMatchObject({ estado: 'por_reembolsar', motivo: 'TICKET_ANULADO', ticket_id: ticket.id });
    // El /refund no sale en la transacción de la anulación (H6): lo hace el barrido.
    expect(t.f.reembolsos.filter((r) => r.cargoId === cargo.id)).toHaveLength(0);
    expect((await t.alertasDe(id)).map((a) => [a.tipo, a.resuelta, a.detalle.folio])).toEqual([['TICKET_ANULADO', false, Number(ticket.folio)]]);
    const { usuarios } = t.p.e.ids;
    const noAplica = (await t.p.e.admin.query("SELECT usuario_id, autorizo_id, motivo, despues FROM bitacora WHERE entidad = 'pago' AND entidad_id = $1 AND accion = 'no_aplica'", [id])).rows;
    expect(noAplica).toEqual([expect.objectContaining({ usuario_id: usuarios['caja.norte'], autorizo_id: usuarios['super.norte'], motivo: 'Pagó dos veces' })]);
    expect(noAplica[0].despues).toMatchObject({ motivo: 'TICKET_ANULADO', ticketId: ticket.id });

    await t.envejecer(id);
    await t.barrido().correr();
    expect(t.f.reembolsos.filter((r) => r.cargoId === cargo.id)).toHaveLength(1);
    expect((await t.p.pago(id)).estado).toBe('reembolsado');
    // Otra corrida (y un webhook charge.refunded) no repiten el /refund.
    await t.envejecer(id);
    await t.barrido().correr();
    await t.p.soltarFreno(id);
    expect((await t.p.webhook(t.p.evento(cargo.id, id, 'charge.refunded'))).status).toBe(200);
    expect(t.f.reembolsos.filter((r) => r.cargoId === cargo.id)).toHaveLength(1);
    // El residente ve el desenlace con su motivo, nunca las alertas.
    const r = await t.p.web().get(`${R}/pagos/${id}`);
    expect([r.status, r.body.estado, r.body.motivo, 'alertas' in r.body]).toEqual([200, 'reembolsado', 'TICKET_ANULADO', false]);
  });

  it('B1 (review #95, discriminante): anular un ticket cuyo cargo está en contracargo no manda /refund: alerta CONTRACARGO, sigue por_reembolsar y se consulta a lo más una vez al día', async () => {
    const { id, cargo, ticket } = await t.aplicado('b1-1');
    // El banco ya devolvió el dinero al tarjetahabiente (sin webhook todavía); la oficina anula el ticket.
    Object.assign(cargo, { estado: 'chargeback_accepted' });
    await t.anular(ticket.id);
    expect((await t.p.pago(id)).estado).toBe('por_reembolsar');
    await t.envejecer(id);
    await t.barrido().correr();
    const refunds = () => t.f.reembolsos.filter((r) => r.cargoId === cargo.id).length;
    expect(refunds()).toBe(0);
    expect((await t.p.pago(id)).estado).toBe('por_reembolsar');
    const alertas = async () => (await t.alertasDe(id)).map((a) => `${a.tipo}/${a.variante}`).sort();
    expect(await alertas()).toEqual(['CONTRACARGO/chargeback_accepted', 'TICKET_ANULADO/']);
    // Retenido: la siguiente corrida (pasada la espera del reembolso) ni siquiera consulta; a las 25 h, una consulta y sigue sin /refund.
    const consultas = t.p.consultasDe(cargo.id);
    await t.envejecer(id);
    await t.barrido().correr();
    expect([t.p.consultasDe(cargo.id), refunds()]).toEqual([consultas, 0]);
    await t.p.e.admin.query("UPDATE pagos_en_linea SET consultado_en = now() - interval '25 hours', actualizado_en = now() - interval '25 hours' WHERE id = $1", [id]);
    await t.barrido().correr();
    expect([t.p.consultasDe(cargo.id), refunds(), await alertas()]).toEqual([consultas + 1, 0, ['CONTRACARGO/chargeback_accepted', 'TICKET_ANULADO/']]);
  });

  it('R4 / R5 (review #95): S25 y luego la anulación: reembolsado en el dashboard por el total se cierra sin /refund; uno parcial alerta y no se cierra', async () => {
    const total = await t.aplicado('r4-1');
    Object.assign(total.cargo, { estado: 'refunded', reembolsado: true });
    await t.p.soltarFreno(total.id);
    expect((await t.p.webhook(t.p.evento(total.cargo.id, total.id, 'charge.refunded'))).status).toBe(200);
    await t.anular(total.ticket.id);
    await t.envejecer(total.id);
    await t.barrido().correr();
    expect([(await t.p.pago(total.id)).estado, t.f.reembolsos.filter((r) => r.cargoId === total.cargo.id).length]).toEqual(['reembolsado', 0]);

    const parcial = await t.aplicado('r4-2');
    Object.assign(parcial.cargo, { reembolsado: true, reembolsadoCentavos: 10000 });
    await t.anular(parcial.ticket.id);
    await t.envejecer(parcial.id);
    await t.barrido().correr();
    expect([(await t.p.pago(parcial.id)).estado, t.f.reembolsos.filter((r) => r.cargoId === parcial.cargo.id).length]).toEqual(['por_reembolsar', 0]);
    const alerta = (await t.alertasDe(parcial.id)).find((a) => a.tipo === 'REEMBOLSADO_FUERA');
    expect([alerta?.variante, alerta?.detalle.reembolsadoCentavos, alerta?.detalle.totalCentavos]).toEqual(['parcial', 10000, 36000]);
  });

  it('S19 / S22: monto distinto lleva alerta MONTO_DISTINTO; si el reembolso falla, la alerta REEMBOLSO_FALLIDO sale al 3.er intento y una sola vez', async () => {
    const id = await t.p.pagar('m-1');
    t.f.responderReembolso = FALLA_4001;
    const cargo = t.f.cobrar(id, { importeCentavos: 1 });
    expect((await t.p.webhook(t.p.evento(cargo.id, id))).status).toBe(200);
    expect(await t.p.pago(id)).toMatchObject({ estado: 'por_reembolsar', motivo: 'MONTO_DISTINTO', reembolso_intentos: 1 });
    expect((await t.alertasDe(id)).map((a) => a.tipo)).toEqual(['MONTO_DISTINTO']);
    for (const intentos of [2, 3, 4]) {
      await t.envejecer(id);
      t.f.responderReembolso = FALLA_4001;
      await t.barrido().correr();
      expect([intentos, (await t.p.pago(id)).reembolso_intentos]).toEqual([intentos, intentos]);
      const tipos = (await t.alertasDe(id)).map((a) => a.tipo).sort();
      expect([intentos, tipos]).toEqual([intentos, intentos < 3 ? ['MONTO_DISTINTO'] : ['MONTO_DISTINTO', 'REEMBOLSO_FALLIDO']]);
    }
    const fallido = (await t.alertasDe(id)).find((a) => a.tipo === 'REEMBOLSO_FALLIDO');
    expect(fallido.detalle).toMatchObject({ intentos: 3, error: '402 (openpay 4001)', cargoId: cargo.id });
    // Con saldo, sale y el pago se cierra; las alertas siguen ahí hasta que alguien las resuelva.
    await t.envejecer(id);
    await t.barrido().correr();
    expect((await t.p.pago(id)).estado).toBe('reembolsado');
  });
});

describe('pago en línea: S25, contracargo, 48 h, latido y panel (spec 020 F2, T-4)', () => {
  const t = armar();
  let s25 = '';
  beforeAll(() => t.iniciar());
  afterAll(async () => {
    await t.p.e?.cerrar();
  });

  it('S19: sin corrida el panel marca el barrido atrasado; una corrida completa late; pasados 45 min vuelve a estar atrasado', async () => {
    const antes = await t.panel('super.norte').get(`${V}/pagos-en-linea`);
    expect([antes.status, antes.body.barrido]).toEqual([200, { ultimaCorridaEn: null, atrasado: true, umbralMin: 45 }]);
    await t.barrido().correr();
    const despues = (await t.panel('super.norte').get(`${V}/pagos-en-linea`)).body.barrido;
    expect([despues.atrasado, typeof despues.ultimaCorridaEn]).toEqual([false, 'string']);
    await t.p.e.admin.query("UPDATE pagos_barrido_latido SET corrida_en = now() - interval '46 minutes'");
    expect((await t.panel('super.norte').get(`${V}/pagos-en-linea`)).body.barrido.atrasado).toBe(true);
    await t.p.e.admin.query("UPDATE pagos_barrido_latido SET corrida_en = now() - interval '44 minutes'");
    expect((await t.panel('super.norte').get(`${V}/pagos-en-linea`)).body.barrido.atrasado).toBe(false);
  });

  it('N5: con otra corrida en curso (el candado tomado) el barrido sale ocupado: no consulta a Openpay ni late', async () => {
    const id = await t.p.pagar('n5-1');
    const cargo = t.f.cargoDe(id).id;
    await t.p.e.admin.query("UPDATE pagos_barrido_latido SET corrida_en = now() - interval '10 minutes'");
    const latido = async () => (await t.p.e.admin.query('SELECT corrida_en FROM pagos_barrido_latido')).rows[0].corrida_en.getTime() as number;
    const antes = await latido();
    await t.p.e.admin.query("SELECT pg_advisory_lock(hashtext('keyloop:pagos-barrido'))");
    try {
      expect(await t.barrido().correr()).toBe('ocupado');
      expect([t.p.consultasDe(cargo), await latido()]).toEqual([0, antes]);
    } finally {
      await t.p.e.admin.query("SELECT pg_advisory_unlock(hashtext('keyloop:pagos-barrido'))");
    }
    expect(typeof (await t.barrido().correr())).toBe('object');
    expect(t.p.consultasDe(cargo)).toBe(1);
    expect(await latido()).toBeGreaterThan(antes);
  });

  it('S25 (discriminante): un aplicado que Openpay da por reembolsado (dashboard) lleva alerta; el pago sigue aplicado, el ticket vigente y no hay /refund', async () => {
    const { id, cargo, ticket } = await t.aplicado('s25-1');
    s25 = id;
    Object.assign(cargo, { estado: 'refunded', reembolsado: true });
    await t.p.soltarFreno(id);
    expect((await t.p.webhook(t.p.evento(cargo.id, id, 'charge.refunded'))).status).toBe(200);
    expect((await t.p.pago(id)).estado).toBe('aplicado');
    expect((await t.p.e.admin.query('SELECT estado FROM tickets WHERE id = $1', [ticket.id])).rows[0].estado).toBe('vigente');
    expect(t.f.reembolsos.filter((r) => r.cargoId === cargo.id)).toHaveLength(0);
    expect((await t.alertasDe(id)).map((a) => [a.tipo, a.variante, a.resuelta, a.detalle.ticketId])).toEqual([['REEMBOLSADO_FUERA', '', false, ticket.id]]);
    expect((await t.p.bitacoraDe(id)).filter((b) => b.accion === 'alerta').map((b) => [b.autor_sistema, b.despues.tipo])).toEqual([['pasarela', 'REEMBOLSADO_FUERA']]);
    // Openpay reintenta el webhook: no se duplica.
    await t.p.soltarFreno(id);
    await t.p.webhook(t.p.evento(cargo.id, id, 'charge.refunded'));
    expect(await t.alertasDe(id)).toHaveLength(1);
  });

  it('Q5: contracargo sobre un aplicado: alerta CONTRACARGO con el estado del cargo; el pago y el ticket no cambian', async () => {
    const { id, cargo, ticket } = await t.aplicado('q5-1');
    Object.assign(cargo, { estado: 'chargeback_pending' });
    await t.p.soltarFreno(id);
    expect((await t.p.webhook(t.p.evento(cargo.id, id, 'chargeback.created'))).status).toBe(200);
    expect((await t.alertasDe(id)).map((a) => [a.tipo, a.variante])).toEqual([['CONTRACARGO', 'chargeback_pending']]);
    expect((await t.p.pago(id)).estado).toBe('aplicado');
    expect((await t.p.e.admin.query('SELECT estado FROM tickets WHERE id = $1', [ticket.id])).rows[0].estado).toBe('vigente');
  });

  it('S19: un pendiente quieto 49 h lleva alerta SIN_CONCILIAR en el barrido, una sola vez aunque se resuelva; uno de 47 h no', async () => {
    const viejo = await t.p.pagar('sc-1');
    // Fuera de la ventana del barrido (48 h por `creado_en`, congelado: como superusuario sin trigger) y quieto 49 h.
    await t.p.sinTrigger("UPDATE pagos_en_linea SET creado_en = creado_en - interval '49 hours', estado_desde = now() - interval '49 hours' WHERE id = $1", [viejo]);
    await t.barrido().correr();
    const [alerta] = await t.alertasDe(viejo);
    expect([alerta?.tipo, alerta?.detalle.estado, alerta?.resuelta]).toEqual(['SIN_CONCILIAR', 'pendiente', false]);
    const r = await t.panel('super.norte').post(`${V}/pagos-en-linea/alertas/${alerta.id}/resolver`, { motivo: 'Openpay no tiene el cargo cobrado' });
    expect(r.status).toBe(200);
    await t.barrido().correr();
    expect((await t.alertasDe(viejo)).map((a) => [a.tipo, a.resuelta])).toEqual([['SIN_CONCILIAR', true]]);

    const reciente = await t.p.pagar('sc-2');
    await t.p.sinTrigger("UPDATE pagos_en_linea SET creado_en = creado_en - interval '49 hours', estado_desde = now() - interval '47 hours' WHERE id = $1", [reciente]);
    await t.barrido().correr();
    expect(await t.alertasDe(reciente)).toEqual([]);
  });

  it('GET /pagos-en-linea: supervisor y administrador; filtros por estado, días, privada y «con alerta»; sin datos de la tarjeta, IP ni URL', async () => {
    expect((await t.panel('caja.norte').get(`${V}/pagos-en-linea`)).status).toBe(403);
    // `pagar` saca del último día los pagos anteriores de María (límite Q11): este es el único de hoy.
    const deHoyId = await t.p.pagar('hoy-1');
    const todo = await t.panel('super.norte').get(`${V}/pagos-en-linea`);
    expect(todo.status).toBe(200);
    expect(todo.body.total).toBe(6); // n5, s25, q5, sc-1, sc-2 y hoy-1
    const pago = todo.body.items.find((x: { id: string }) => x.id === s25);
    expect(pago).toMatchObject({ estado: 'aplicado', totalCentavos: 36000, privadaId: t.p.e.ids.privadas.norte, ticket: { estado: 'vigente' } });
    expect(pago.alertas.map((a: { tipo: string; resolucion: unknown }) => [a.tipo, a.resolucion])).toEqual([['REEMBOLSADO_FUERA', null]]);
    expect(todo.body.alertasAbiertas).toBe(2); // S25 y el contracargo (la de 48 h ya se resolvió)
    expect(todo.body.privadas).toEqual([{ privadaId: t.p.e.ids.privadas.norte, nombre: expect.any(String), activo: true }]);
    // S16: nada de la tarjeta (el webhook del falso trae card_number y holder_name), ni la IP del residente, ni la URL del formulario.
    const texto = JSON.stringify(todo.body);
    for (const prohibido of ['411111', 'card_number', 'holder_name', '198.51.100.60', 'card_capture', 'ipCliente', 'urlPago', 'borrador']) expect([prohibido, texto.includes(prohibido)]).toEqual([prohibido, false]);
    // Tampoco la IP ni el correo bajo cualquier clave (mutante 4 del tester), ni el correo sembrado de María (su titular) ni su celular.
    const { rows: [{ correo, celular }] } = await t.p.e.admin.query('SELECT t.correo, t.celular FROM pagos_en_linea p JOIN titulares t ON t.id = p.titular_id WHERE p.id = $1', [s25]);
    expect([correo, CORREOS_F1R.maria]).toEqual([CORREOS_F1R.maria, CORREOS_F1R.maria]);
    for (const prohibido of ['"ip"', '"ip_cliente"', '"correo"', '"email"', '"celular"', CORREOS_F1R.maria, ...(typeof celular === 'string' ? [celular] : [])]) expect([prohibido, texto.toLowerCase().includes(String(prohibido).toLowerCase())]).toEqual([prohibido, false]);

    const conAlerta = (await t.panel('super.norte').get(`${V}/pagos-en-linea?conAlerta=true`)).body;
    expect(conAlerta.items.length).toBe(2);
    expect(conAlerta.items.every((x: { alertas: { resolucion: unknown }[] }) => x.alertas.some((a) => a.resolucion === null))).toBe(true);
    const sinAlerta = (await t.panel('super.norte').get(`${V}/pagos-en-linea?conAlerta=false`)).body;
    expect(sinAlerta.total + conAlerta.total).toBe(todo.body.total);
    const aplicados = (await t.panel('super.norte').get(`${V}/pagos-en-linea?estado=aplicado`)).body;
    expect([aplicados.total, aplicados.items.every((x: { estado: string }) => x.estado === 'aplicado')]).toEqual([2, true]);
    const { rows: [{ hoy }] } = await t.p.e.admin.query("SELECT (now() AT TIME ZONE zona_horaria)::date::text AS hoy FROM privadas WHERE id = $1", [t.p.e.ids.privadas.norte]);
    const deHoy = (await t.panel('super.norte').get(`${V}/pagos-en-linea?desde=${hoy}&hasta=${hoy}`)).body;
    expect(deHoy.items.map((x: { id: string }) => x.id)).toEqual([deHoyId]);
    expect((await t.panel('super.norte').get(`${V}/pagos-en-linea?hasta=${hoy}`)).body.total).toBe(todo.body.total);
    expect((await t.panel('super.norte').get(`${V}/pagos-en-linea?hasta=2026-01-01`)).body.total).toBe(0);
    expect((await t.panel('super.norte').get(`${V}/pagos-en-linea?desde=ayer`)).status).toBe(400);
    // Una privada que no es de la sesión: 403; el administrador sí la consulta (sin pagos).
    expect((await t.panel('super.norte').get(`${V}/pagos-en-linea?privadaId=${t.p.e.ids.privadas.sur}`)).status).toBe(403);
    const sur = await t.panel('admin.demo').get(`${V}/pagos-en-linea?privadaId=${t.p.e.ids.privadas.sur}`);
    expect([sur.status, sur.body.total, sur.body.alertasAbiertas]).toEqual([200, 0, 0]);
  });

  it('resolver una alerta: con motivo, a nombre de quien la resuelve y en la bitácora; dos veces 409; sin motivo 400; el cajero 403', async () => {
    const [alerta] = await t.alertasDe(s25);
    const url = `${V}/pagos-en-linea/alertas/${alerta.id}/resolver`;
    expect((await t.panel('caja.norte').post(url, { motivo: 'Lo revisé' })).status).toBe(403);
    expect((await t.panel('super.norte').post(url, { motivo: '  ' })).status).toBe(400);
    expect((await t.panel('super.norte').post(url, {})).status).toBe(400);
    const r = await t.panel('super.norte').post(url, { motivo: ' Se anulará el ticket ' });
    expect([r.status, r.body.tipo, r.body.resolucion?.motivo, r.body.resolucion?.usuarioId]).toEqual([200, 'REEMBOLSADO_FUERA', 'Se anulará el ticket', t.p.e.ids.usuarios['super.norte']]);
    expect([(await t.panel('admin.demo').post(url, { motivo: 'Otra vez' })).status]).toEqual([409]);
    expect((await t.panel('super.norte').post(`${V}/pagos-en-linea/alertas/00000000-0000-4000-8000-000000000009/resolver`, { motivo: 'xyz' })).status).toBe(404);
    const bit = (await t.p.e.admin.query("SELECT usuario_id, motivo, despues FROM bitacora WHERE entidad = 'pago' AND entidad_id = $1 AND accion = 'resolver_alerta'", [s25])).rows;
    expect(bit).toEqual([{ usuario_id: t.p.e.ids.usuarios['super.norte'], motivo: 'Se anulará el ticket', despues: { alertaId: alerta.id, tipo: 'REEMBOLSADO_FUERA', variante: null } }]);
    // Resuelta, no se reabre ni se cambia, ni siquiera el dueño; tampoco se borra.
    await expect(t.p.e.admin.query("UPDATE pagos_en_linea_alertas SET resolucion = 'x' WHERE id = $1", [alerta.id])).rejects.toMatchObject({ code: '42501' });
    await expect(t.p.e.admin.query('DELETE FROM pagos_en_linea_alertas WHERE id = $1', [alerta.id])).rejects.toMatchObject({ code: '42501' });
  });

  it('R3 (review #95): un pago y su alerta de sur no los ve super.norte (solo tiene norte) y al resolver recibe 404; el administrador sí los ve', async () => {
    const { privadas, titulares } = t.p.e.ids;
    const { rows: [{ id: pagoSur }] } = await t.p.e.admin.query(
      `INSERT INTO pagos_en_linea (empresa_id, privada_id, titular_id, creado_por_cuenta, llave, estado, borrador, total_centavos, periodo, expira_en)
       SELECT empresa_id, $2, $3, creado_por_cuenta, 'r3-sur', 'rechazado', borrador, total_centavos, periodo, expira_en FROM pagos_en_linea WHERE id = $1 RETURNING id`,
      [s25, privadas.sur, titulares.sur],
    );
    const { rows: [{ id: alertaSur }] } = await t.p.e.admin.query(
      "INSERT INTO pagos_en_linea_alertas (empresa_id, privada_id, pago_id, tipo, variante) SELECT empresa_id, privada_id, id, 'ATORADO', 'r3' FROM pagos_en_linea WHERE id = $1 RETURNING id",
      [pagoSur],
    );
    const norte = (await t.panel('super.norte').get(`${V}/pagos-en-linea?tamano=100`)).body;
    expect([norte.items.some((x: { id: string }) => x.id === pagoSur), JSON.stringify(norte).includes(alertaSur)]).toEqual([false, false]);
    const r = await t.panel('super.norte').post(`${V}/pagos-en-linea/alertas/${alertaSur}/resolver`, { motivo: 'No es mía' });
    expect([r.status, r.body.codigo]).toEqual([404, 'NO_ENCONTRADO']);
    expect((await t.p.e.admin.query('SELECT resuelta_en FROM pagos_en_linea_alertas WHERE id = $1', [alertaSur])).rows[0].resuelta_en).toBeNull();
    const sur = (await t.panel('admin.demo').get(`${V}/pagos-en-linea?privadaId=${privadas.sur}`)).body;
    expect([sur.total, sur.items[0]?.id, sur.alertasAbiertas]).toEqual([1, pagoSur, 1]);
    // Mutante 3 del tester: la RLS del administrador sí deja ver sur, así que solo el filtro por privada del SQL saca a sur de la lista de norte.
    const soloNorte = (await t.panel('admin.demo').get(`${V}/pagos-en-linea?privadaId=${privadas.norte}&tamano=100`)).body;
    expect([soloNorte.items.some((x: { id: string }) => x.id === pagoSur), soloNorte.items.every((x: { privadaId: string }) => x.privadaId === privadas.norte)]).toEqual([false, true]);
    expect(soloNorte.alertasAbiertas).toBe(norte.alertasAbiertas);
  });

  it('solo la pasarela crea alertas; el panel solo resuelve (GRANT por columnas); el residente no las ve', async () => {
    const app = new Client({ connectionString: t.p.e.base.urlApp });
    await app.connect();
    const { empresas, privadas, titulares } = t.p.e.ids;
    const como = async (rol: string, sql: string, params: unknown[]) => {
      await app.query('BEGIN');
      try {
        await app.query(
          "SELECT set_config('app.empresa_id', $1, true), set_config('app.privadas', $2, true), set_config('app.privada_id', $3, true), set_config('app.rol', $4, true), set_config('app.titular_id', $5, true)",
          [empresas.innovaccess, `{${privadas.norte}}`, privadas.norte, rol, rol === 'residente' ? titulares.maria : ''],
        );
        return (await app.query(sql, params)).rowCount;
      } catch (x) {
        return (x as { code?: string }).code;
      } finally {
        await app.query('ROLLBACK');
      }
    };
    try {
      const insertar = "INSERT INTO pagos_en_linea_alertas (empresa_id, privada_id, pago_id, tipo, variante) VALUES ($1, $2, $3, 'ATORADO', 'prueba')";
      for (const rol of ['supervisor', 'administrador', 'residente']) expect([rol, await como(rol, insertar, [empresas.innovaccess, privadas.norte, s25])]).toEqual([rol, '42501']);
      expect(await como('pasarela', insertar, [empresas.innovaccess, privadas.norte, s25])).toBe(1);
      expect(await como('supervisor', "UPDATE pagos_en_linea_alertas SET detalle = '{}' WHERE pago_id = $1", [s25])).toBe('42501');
      expect(await como('residente', 'SELECT * FROM pagos_en_linea_alertas WHERE pago_id = $1', [s25])).toBe(0);
    } finally {
      await app.end();
    }
  });

  it('activación por privada: el administrador enciende y apaga el Pagar con bitácora; sin cambio, sin bitácora; el supervisor 403', async () => {
    const norte = t.p.e.ids.privadas.norte;
    const activo = async () => (await t.p.e.admin.query('SELECT pagos_en_linea_activo AS a FROM privadas WHERE id = $1', [norte])).rows[0].a;
    const bitacora = async () => (await t.p.e.admin.query("SELECT usuario_id, antes, despues, motivo FROM bitacora WHERE entidad = 'privada' AND entidad_id = $1 AND accion = 'pagos_en_linea' ORDER BY id", [norte])).rows;
    expect((await t.panel('super.norte').put(`${V}/pagos-en-linea/activacion`, { activo: false })).status).toBe(403);
    expect((await t.panel('admin.demo').put(`${V}/pagos-en-linea/activacion`, {})).status).toBe(400);
    const apagar = await t.panel('admin.demo').put(`${V}/pagos-en-linea/activacion`, { activo: false, motivo: 'Fin del piloto' });
    expect([apagar.status, apagar.body]).toEqual([200, { privadaId: norte, activo: false, pagarDisponible: true }]);
    expect(await activo()).toBe(false);
    // Es la misma bandera que ya apaga el Pagar del portal (T-2, `PagosDb.pagarActivo`); las confirmaciones siguen (S1, T-3).
    expect((await t.panel('admin.demo').put(`${V}/pagos-en-linea/activacion`, { activo: false })).status).toBe(200);
    expect((await t.panel('admin.demo').put(`${V}/pagos-en-linea/activacion`, { activo: true })).body.activo).toBe(true);
    expect(await activo()).toBe(true);
    expect(await bitacora()).toEqual([
      { usuario_id: t.p.e.ids.usuarios['admin.demo'], antes: { activo: true }, despues: { activo: false }, motivo: 'Fin del piloto' },
      { usuario_id: t.p.e.ids.usuarios['admin.demo'], antes: { activo: false }, despues: { activo: true }, motivo: null },
    ]);
  });

  it('tickets.autor_sistema no cambia en un UPDATE (42501), ni para el dueño; lo demás del ticket sí', async () => {
    const [enLinea] = await t.p.ticketsDe(s25);
    await expect(t.p.e.admin.query('UPDATE tickets SET autor_sistema = NULL, cajero_id = $2 WHERE id = $1', [enLinea.id, t.p.e.ids.usuarios['caja.norte']])).rejects.toMatchObject({ code: '42501' });
    expect((await t.p.e.admin.query('UPDATE tickets SET actualizado_en = now() WHERE id = $1', [enLinea.id])).rowCount).toBe(1);
  });

  it('N6: keyloop_acceso lee de pagos_en_linea solo lo que usan sus funciones; keyloop_app no actualiza lo congelado', async () => {
    const col = async (rol: string, tabla: string, columna: string, priv: string) =>
      (await t.p.e.admin.query('SELECT has_column_privilege($1, $2, $3, $4) AS x', [rol, tabla, columna, priv])).rows[0].x as boolean;
    const tabla = async (rol: string, nombre: string, priv: string) => (await t.p.e.admin.query('SELECT has_table_privilege($1, $2, $3) AS x', [rol, nombre, priv])).rows[0].x as boolean;
    expect(await tabla('keyloop_acceso', 'pagos_en_linea', 'SELECT')).toBe(false);
    for (const c of ['ip_cliente', 'borrador', 'creado_por_cuenta', 'url_pago', 'llave', 'titular_id']) expect([c, await col('keyloop_acceso', 'pagos_en_linea', c, 'SELECT')]).toEqual([c, false]);
    for (const c of ['id', 'cargo_id', 'estado', 'estado_desde']) expect([c, await col('keyloop_acceso', 'pagos_en_linea', c, 'SELECT')]).toEqual([c, true]);
    expect(await tabla('keyloop_app', 'pagos_en_linea', 'UPDATE')).toBe(false);
    for (const c of ['total_centavos', 'borrador', 'titular_id', 'creado_en', 'expira_en']) expect([c, await col('keyloop_app', 'pagos_en_linea', c, 'UPDATE')]).toEqual([c, false]);
    for (const c of ['estado', 'motivo', 'ip_cliente']) expect([c, await col('keyloop_app', 'pagos_en_linea', c, 'UPDATE')]).toEqual([c, true]);
    expect([await tabla('keyloop_app', 'pagos_en_linea_alertas', 'UPDATE'), await tabla('keyloop_app', 'pagos_en_linea_alertas', 'DELETE')]).toEqual([false, false]);
    expect([await col('keyloop_app', 'pagos_en_linea_alertas', 'resolucion', 'UPDATE'), await col('keyloop_app', 'pagos_en_linea_alertas', 'detalle', 'UPDATE')]).toEqual([true, false]);
    // Y la conciliación sigue funcionando con esas columnas (las funciones de keyloop_acceso).
    expect((await t.p.e.admin.query('SELECT count(*)::int AS n FROM pagos_por_conciliar(2, 48, 96)')).rows[0].n).toBeGreaterThanOrEqual(0);
  });
});
