import { entrar } from './arnes';
import { openpayFalso } from './openpay-falso';
import { R, piezas } from './pagos-piezas';
import { BarridoPagos } from '../src/modulos/pagos/barrido';

const V = '/api/v1';
type Sesion = Awaited<ReturnType<typeof entrar>>['api'];

/**
 * Spec 025, T-3 (ADR 0008 §6; Q-4 de los mockups; M7 del review #102): la devolución manual de SPEI, de punta a punta con el falso de
 * Openpay. Openpay no devuelve SPEI: todo SPEI que pasa a `por_reembolsar` (monto distinto, ya no aplica, ticket anulado, llegada tras
 * vencer o cancelar) lleva la alerta `DEVOLUCION_MANUAL` y nunca un `/refund`; la devolución por suspensión de la 019 sobre un cargo SPEI
 * es `manual`. La oficina la registra con `POST /pagos-en-linea/:id/devolucion-manual` y la clave de rastreo (la CLABE no se guarda).
 * María (F1-R, por TAG) debe 10000001 (dic) y 10000002 (oct–dic): $360.00 + $6.00 de cargo; hoy = 2026-12-05.
 */
function armar() {
  const f = openpayFalso();
  const p = piezas(f, 'spei');
  const sesiones: Record<string, Sesion> = {};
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
    /** Openpay cobra el cargo del pago (con `cambios`, p. ej. otro monto) y avisa por webhook. */
    async transferir(id: string, cambios: Parameters<typeof f.cobrar>[1] = {}) {
      const cargo = f.cobrar(id, cambios);
      await p.soltarFreno(id);
      expect((await p.webhook(p.evento(cargo.id, id))).status).toBe(200);
      return cargo;
    },
    fila: async (id: string) =>
      (await p.e.admin.query(
        'SELECT estado, motivo, ticket_id, recibido_centavos::int AS recibido, clave_rastreo, devuelto_por, reembolsado_en IS NOT NULL AS reembolsado FROM pagos_en_linea WHERE id = $1',
        [id],
      )).rows[0],
    alertasDe: async (pagoId: string) =>
      (await p.e.admin.query(
        'SELECT tipo, variante, detalle, resuelta_en IS NOT NULL AS resuelta, resuelta_por, resolucion FROM pagos_en_linea_alertas WHERE pago_id = $1 ORDER BY creada_en, tipo, variante',
        [pagoId],
      )).rows as { tipo: string; variante: string; detalle: Record<string, unknown>; resuelta: boolean; resuelta_por: string | null; resolucion: string | null }[],
    refunds: (cargoId: string) => f.reembolsos.filter((r) => r.cargoId === cargoId),
    item: async (pagoId: string) => (await sesiones['super.norte'].get(`${V}/pagos-en-linea`)).body.items.find((x: { id: string }) => x.id === pagoId),
    devolver: (u: 'caja.norte' | 'super.norte', pagoId: string, cuerpo: object) => sesiones[u].post(`${V}/pagos-en-linea/${pagoId}/devolucion-manual`, cuerpo),
    celularMaria: async () => (await p.e.admin.query('SELECT celular FROM titulares WHERE id = $1', [p.e.ids.titulares.maria])).rows[0].celular as string,
    bitacora: async (pagoId: string) =>
      (await p.e.admin.query("SELECT usuario_id, despues FROM bitacora WHERE entidad = 'pago' AND entidad_id = $1 AND accion = 'devolucion_manual' ORDER BY id", [pagoId])).rows,
  };
  return t;
}

describe('devolución manual de SPEI: el pago entero (spec 025, T-3)', () => {
  const t = armar();
  beforeAll(() => t.iniciar());
  afterAll(async () => {
    await t.p.e?.cerrar();
  });

  let distinto = '';

  it('MONTO_DISTINTO: por_reembolsar con DEVOLUCION_MANUAL por lo que llegó, sin /refund (ni del barrido); el panel da lo de la llamada', async () => {
    distinto = await t.p.pagar('dm-1');
    const cargo = await t.transferir(distinto, { importeCentavos: 50_000 });
    expect(await t.fila(distinto)).toMatchObject({ estado: 'por_reembolsar', motivo: 'MONTO_DISTINTO', ticket_id: null, recibido: 50_000 });
    const alertas = await t.alertasDe(distinto);
    expect(alertas.map((a) => [a.tipo, a.variante, a.resuelta])).toEqual([['DEVOLUCION_MANUAL', '', false], ['MONTO_DISTINTO', '', false]]);
    expect(alertas[0].detalle).toEqual({
      cargoId: cargo.id, motivo: 'MONTO_DISTINTO', totalCentavos: 36_000, importeCentavos: 36_600, recibidoCentavos: 50_000, aDevolverCentavos: 50_000,
    });
    await t.p.e.admin.query("UPDATE pagos_en_linea SET actualizado_en = now() - interval '1 day' WHERE id = $1", [distinto]);
    await t.barrido();
    expect([t.refunds(cargo.id), (await t.fila(distinto)).estado, (await t.alertasDe(distinto)).length]).toEqual([[], 'por_reembolsar', 2]);

    // Frames 18 y 19: medio, referencia, cargo, vencimiento, lo que llegó, lo que hay que devolver y el celular para pedir la CLABE.
    const item = await t.item(distinto);
    expect(item).toMatchObject({
      medio: 'spei', referencia: `REF${cargo.id}`, cargoServicioCentavos: 600, expiraEn: expect.any(String), recibidoCentavos: 50_000, aDevolverCentavos: 50_000,
      titularCelular: await t.celularMaria(), claveRastreo: null,
    });
    // El residente (frame 14) ve lo que llegó y lo que se le devuelve; nunca las alertas.
    const r = await t.p.web().get(`${R}/pagos/${distinto}`);
    expect([r.status, r.body.motivo, r.body.recibidoCentavos, r.body.aDevolverCentavos, 'alertas' in r.body]).toEqual([200, 'MONTO_DISTINTO', 50_000, 50_000, false]);
    // Frame 14 (seguimiento de la 025): también cuándo llegó la transferencia, aunque el pago no se aplicó.
    expect(r.body.recibidoEn).toEqual(expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/));
  });

  it('POST devolución manual: el cajero 403; la clave es alfanumérica de 1 a 30; la CLABE no se acepta; nada cambia', async () => {
    expect((await t.devolver('caja.norte', distinto, { claveRastreo: 'ABC123' })).status).toBe(403);
    for (const cuerpo of [{}, { claveRastreo: '' }, { claveRastreo: 'ABC-123' }, { claveRastreo: 'A B' }, { claveRastreo: 'a'.repeat(31) }, { claveRastreo: 12345 }]) {
      const r = await t.devolver('super.norte', distinto, cuerpo);
      expect([JSON.stringify(cuerpo), r.status, r.body.codigo, r.body.campos?.[0]?.campo]).toEqual([JSON.stringify(cuerpo), 400, 'VALIDACION', 'claveRastreo']);
    }
    // La CLABE del residente se pide por teléfono y no se guarda: el cuerpo no la admite.
    const clabe = await t.devolver('super.norte', distinto, { claveRastreo: 'ABC123', clabe: '012180001234567891' });
    expect([clabe.status, clabe.body.codigo]).toEqual([400, 'VALIDACION']);
    expect(await t.fila(distinto)).toMatchObject({ estado: 'por_reembolsar', clave_rastreo: null });
    // Un pago que no existe (o de otra privada): 404.
    expect((await t.devolver('super.norte', '00000000-0000-4000-8000-000000000001', { claveRastreo: 'ABC123' })).status).toBe(404);
  });

  it('B2 (review #105, discriminante): la alerta DEVOLUCION_MANUAL no se resuelve a mano: 409 USAR_DEVOLUCION_MANUAL y sigue abierta', async () => {
    const [{ id: alertaId }] = (await t.p.e.admin.query("SELECT id FROM pagos_en_linea_alertas WHERE pago_id = $1 AND tipo = 'DEVOLUCION_MANUAL'", [distinto])).rows;
    const r = await t.panel('super.norte').post(`${V}/pagos-en-linea/alertas/${alertaId}/resolver`, { motivo: 'Ya se le devolvió' });
    expect([r.status, r.body.codigo, r.body.detalles]).toEqual([409, 'USAR_DEVOLUCION_MANUAL', { pagoId: distinto, devolucionId: null }]);
    expect((await t.alertasDe(distinto)).map((a) => [a.tipo, a.resuelta])).toEqual([['DEVOLUCION_MANUAL', false], ['MONTO_DISTINTO', false]]);
  });

  it('un pago SPEI real de otra privada (sur) es 404 para super.norte y no cambia', async () => {
    const { privadas, titulares } = t.p.e.ids;
    const { rows: [{ id: sur }] } = await t.p.e.admin.query(
      `INSERT INTO pagos_en_linea (empresa_id, privada_id, titular_id, creado_por_cuenta, llave, estado, motivo, borrador, total_centavos, periodo, expira_en, medio, cargo_servicio_centavos, cargo_id)
       SELECT empresa_id, $2, $3, creado_por_cuenta, 'dm-sur', 'por_reembolsar', 'MONTO_DISTINTO', borrador, total_centavos, periodo, expira_en, 'spei', 600, 'trdmsur'
         FROM pagos_en_linea WHERE id = $1 RETURNING id`,
      [distinto, privadas.sur, titulares.sur],
    );
    const r = await t.devolver('super.norte', sur, { claveRastreo: 'SUR1' });
    expect([r.status, r.body.codigo]).toEqual([404, 'NO_ENCONTRADO']);
    expect(await t.fila(sur)).toMatchObject({ estado: 'por_reembolsar', clave_rastreo: null, devuelto_por: null });
  });

  it('el supervisor la registra: reembolsado con la clave y quién, alertas del pago resueltas, bitácora; repetirla es idempotente; otra clave 409; no entra al 012', async () => {
    const { usuarios } = t.p.e.ids;
    const r = await t.devolver('super.norte', distinto, { claveRastreo: ' MBAN01002612210012345678 ' });
    expect([r.status, r.body]).toEqual([200, {
      pagoId: distinto, devolucionId: null, montoCentavos: 50_000, claveRastreo: 'MBAN01002612210012345678', registradaEn: expect.any(String), usuarioId: usuarios['super.norte'],
      alertasResueltas: [expect.any(String), expect.any(String)],
    }]);
    expect(await t.fila(distinto)).toMatchObject({ estado: 'reembolsado', clave_rastreo: 'MBAN01002612210012345678', devuelto_por: usuarios['super.norte'], reembolsado: true });
    const alertas = await t.alertasDe(distinto);
    // M1: también la MONTO_DISTINTO del pago, con la misma resolución.
    expect(alertas.map((a) => [a.tipo, a.resuelta, a.resuelta_por])).toEqual([['DEVOLUCION_MANUAL', true, usuarios['super.norte']], ['MONTO_DISTINTO', true, usuarios['super.norte']]]);
    expect(alertas.map((a) => a.resolucion)).toEqual([alertas[0].resolucion, alertas[0].resolucion]);
    expect(alertas[0].resolucion).toContain('MBAN01002612210012345678');
    expect(await t.bitacora(distinto)).toEqual([{
      usuario_id: usuarios['super.norte'],
      despues: expect.objectContaining({ estado: 'reembolsado', montoCentavos: 50_000, claveRastreo: 'MBAN01002612210012345678', registradaEn: r.body.registradaEn }),
    }]);
    // Ya devuelto: el panel muestra la clave y ya no el celular.
    expect(await t.item(distinto)).toMatchObject({ estado: 'reembolsado', claveRastreo: 'MBAN01002612210012345678', aDevolverCentavos: 50_000, titularCelular: null });
    // M3: el residente ve la clave de rastreo (frame 14).
    expect((await t.p.web().get(`${R}/pagos/${distinto}`)).body).toMatchObject({ estado: 'reembolsado', claveRastreo: 'MBAN01002612210012345678', aDevolverCentavos: 50_000 });
    // M4: el mismo POST con la misma clave (un doble clic, un reintento): 200 con lo registrado, sin otra bitácora.
    const otraVez = await t.devolver('super.norte', distinto, { claveRastreo: 'MBAN01002612210012345678' });
    expect([otraVez.status, otraVez.body]).toEqual([200, r.body]);
    expect(await t.bitacora(distinto)).toHaveLength(1);
    const otra = await t.devolver('super.norte', distinto, { claveRastreo: 'OTRA1' });
    expect([otra.status, otra.body.codigo, otra.body.detalles]).toEqual([409, 'PAGO_NO_POR_REEMBOLSAR', { estado: 'reembolsado' }]);
    // La clave no cambia (trigger, también para el superusuario).
    await expect(t.p.e.admin.query("UPDATE pagos_en_linea SET clave_rastreo = 'X1' WHERE id = $1", [distinto])).rejects.toMatchObject({ code: '42501' });
    // Ese dinero nunca fue ingreso (no hubo ticket): el 012 de hoy no lleva reembolsos.
    const rep = await t.panel('super.norte').get(`${V}/reportes/cierre?fecha=2026-12-05`);
    expect([rep.status, rep.body.resultados.dia.reembolsos ?? null, rep.body.reembolsosDelDia]).toEqual([200, null, []]);
  });

  it('TICKET_ANULADO: anular el ticket SPEI lleva DEVOLUCION_MANUAL por el total más los $6 y nunca /refund', async () => {
    const id = await t.p.pagar('dm-3');
    const cargo = await t.transferir(id);
    const [ticket] = await t.p.ticketsDe(id);
    const s = await t.panel('caja.norte').post(`${V}/tickets/${ticket.id}/solicitar-anulacion`, { motivo: 'Pagó dos veces' });
    expect(s.status).toBe(201);
    expect((await t.panel('super.norte').post(`${V}/solicitudes/${s.body.solicitudId}/aprobar`, {})).status).toBe(200);
    expect(await t.fila(id)).toMatchObject({ estado: 'por_reembolsar', motivo: 'TICKET_ANULADO', recibido: 36_600 });
    const alertas = await t.alertasDe(id);
    expect(alertas.map((a) => a.tipo).sort()).toEqual(['DEVOLUCION_MANUAL', 'TICKET_ANULADO']);
    expect(alertas.find((a) => a.tipo === 'DEVOLUCION_MANUAL')?.detalle).toMatchObject({ motivo: 'TICKET_ANULADO', ticketId: ticket.id, importeCentavos: 36_600, aDevolverCentavos: 36_600 });
    // Con el código anterior el barrido mandaba aquí el /refund de un SPEI.
    await t.p.e.admin.query("UPDATE pagos_en_linea SET actualizado_en = now() - interval '5 hours' WHERE id = $1", [id]);
    await t.barrido();
    expect([t.refunds(cargo.id), (await t.fila(id)).estado]).toEqual([[], 'por_reembolsar']);
    expect((await t.item(id)).aDevolverCentavos).toBe(36_600);
    const r = await t.devolver('super.norte', id, { claveRastreo: 'ANUL1' });
    expect([r.status, r.body.montoCentavos, (await t.fila(id)).estado]).toEqual([200, 36_600, 'reembolsado']);
    expect((await t.alertasDe(id)).map((a) => [a.tipo, a.resuelta]).sort()).toEqual([['DEVOLUCION_MANUAL', true], ['TICKET_ANULADO', true]]);
  });

  it('la transferencia llega después de vencer y ya no procede: por_reembolsar con DEVOLUCION_MANUAL (total + $6), sin /refund', async () => {
    const id = await t.p.pagar('dm-4');
    // Vence la referencia (24 h) y el barrido la marca expirada.
    await t.p.e.admin.query("UPDATE pagos_en_linea SET expira_en = now() - interval '1 minute' WHERE id = $1", [id]);
    await t.barrido();
    expect((await t.fila(id)).estado).toBe('expirado');
    // Mientras tanto la caja cobró esos meses; después llega la transferencia.
    await t.p.e.admin.query("UPDATE tags SET pagado_hasta = '2026-12-01', actualizado_en = now() WHERE id = ANY($1::uuid[])", [[t.tag('10000001'), t.tag('10000002')]]);
    const cargo = await t.transferir(id);
    expect(await t.fila(id)).toMatchObject({ estado: 'por_reembolsar', motivo: 'PAGO_YA_NO_APLICA:MES_YA_PAGADO', recibido: 36_600 });
    expect((await t.alertasDe(id)).map((a) => [a.tipo, a.detalle.aDevolverCentavos])).toEqual([['DEVOLUCION_MANUAL', 36_600]]);
    await t.p.e.admin.query("UPDATE pagos_en_linea SET actualizado_en = now() - interval '5 hours' WHERE id = $1", [id]);
    await t.barrido();
    expect(t.refunds(cargo.id)).toEqual([]);
    await t.p.restaurarAdeudo();
  });

  it('un SPEI por_reembolsar sin su alerta (lo dejó una api anterior) la recibe en el barrido, una sola vez', async () => {
    const id = await t.p.pagar('dm-5');
    await t.transferir(id, { importeCentavos: 1_000 });
    // Como lo dejaba la T-2: sin DEVOLUCION_MANUAL (las alertas no se borran: con `replica` no corre su trigger).
    await t.p.sinTrigger("DELETE FROM pagos_en_linea_alertas WHERE pago_id = $1 AND tipo = 'DEVOLUCION_MANUAL'", [id]);
    expect((await t.alertasDe(id)).map((a) => a.tipo)).toEqual(['MONTO_DISTINTO']);
    await t.barrido();
    await t.barrido();
    const manual = (await t.alertasDe(id)).filter((a) => a.tipo === 'DEVOLUCION_MANUAL');
    expect(manual.map((a) => [a.variante, a.detalle.aDevolverCentavos])).toEqual([['', 1_000]]);
  });

  it('dos POST a la vez: con claves distintas uno 200 y otro 409; con la misma clave los dos 200 (idempotente); una sola bitácora', async () => {
    for (const [llave, claves, esperado] of [['dm-6', ['PAR1', 'PAR2'], [200, 409]], ['dm-7', ['MISMA1', 'MISMA1'], [200, 200]]] as const) {
      const id = await t.p.pagar(llave);
      await t.transferir(id, { importeCentavos: 2_000 });
      expect((await t.fila(id)).estado).toBe('por_reembolsar');
      const rs = await Promise.all(claves.map((c) => t.devolver('super.norte', id, { claveRastreo: c })));
      expect([llave, rs.map((x) => x.status).sort()]).toEqual([llave, esperado]);
      const ok = rs.find((x) => x.status === 200);
      expect(await t.fila(id)).toMatchObject({ estado: 'reembolsado', clave_rastreo: ok?.body.claveRastreo });
      expect(await t.bitacora(id)).toHaveLength(1);
      if (esperado[1] === 409) expect(rs.find((x) => x.status === 409)?.body.codigo).toBe('PAGO_NO_POR_REEMBOLSAR');
      else expect(rs[0].body).toEqual(rs[1].body);
    }
  });

  // Al final: su ticket vigente impediría anular los de las pruebas anteriores (ANULAR_POSTERIOR_PRIMERO).
  it('un pago aplicado (o que no está por devolver) es 409 PAGO_NO_POR_REEMBOLSAR', async () => {
    const id = await t.p.pagar('dm-2');
    await t.transferir(id);
    expect((await t.fila(id)).estado).toBe('aplicado');
    const r = await t.devolver('super.norte', id, { claveRastreo: 'ABC123' });
    expect([r.status, r.body.codigo, r.body.detalles]).toEqual([409, 'PAGO_NO_POR_REEMBOLSAR', { estado: 'aplicado' }]);
  });
});

/**
 * M7 (review #102): la devolución por suspensión (019) sobre un cargo SPEI es `manual`: sin `/refund`, con su alerta y registrada por la
 * oficina; en el 012 es un reembolso en línea (M2 del review) el día en que se registró, sin tocar el efectivo en caja. Como en
 * `devoluciones-en-linea`: el ticket en línea se recorre 2 meses (prepago) para tener meses no usados.
 */
describe('devolución manual de SPEI: la devolución por suspensión (spec 025, T-3, M7)', () => {
  const t = armar();
  let pago = '';
  let cargoId = '';
  let ticket: { id: string; folio: string };
  let devolucion = '';
  beforeAll(async () => {
    await t.iniciar();
    pago = await t.p.pagar('dm-s');
    cargoId = (await t.transferir(pago)).id;
    [ticket] = await t.p.ticketsDe(pago);
    expect((await t.fila(pago)).estado).toBe('aplicado');
    await t.p.e.admin.query(
      "UPDATE ticket_renglones SET desde_mes = (desde_mes + interval '2 months')::date, hasta_mes = (hasta_mes + interval '2 months')::date WHERE ticket_id = $1",
      [ticket.id],
    );
    await t.p.e.admin.query("UPDATE tags SET pagado_hasta = (pagado_hasta + interval '2 months')::date, actualizado_en = now() WHERE id = ANY($1::uuid[])", [[t.tag('10000001'), t.tag('10000002')]]);
  });
  afterAll(async () => {
    await t.p.e?.cerrar();
  });

  it('aprobar la suspensión: la devolución del cargo SPEI es manual (lo aprobado, sin los $6), con DEVOLUCION_MANUAL; el barrido no la toca', async () => {
    const s = await t.panel('caja.norte').post(`${V}/tags/${t.tag('10000002')}/solicitar-suspension`, { motivo: 'Se muda' });
    expect(s.status).toBe(201);
    const sug = s.body.sugerido;
    expect([sug.cajaCentavos, sug.enLineaCentavos]).toEqual([0, 18_000]);
    const a = await t.panel('super.norte').post(`${V}/solicitudes/${s.body.solicitudId}/aprobar`, { reembolso: { montoCentavos: 0, sugeridoCentavos: sug.centavos, enLineaCentavos: 18_000 } });
    expect([a.status, a.body.codigo]).toEqual([200, undefined]);
    const [d] = (await t.p.e.admin.query('SELECT id, forma, estado, monto_centavos::int AS monto, clave_rastreo FROM pagos_en_linea_devoluciones WHERE pago_id = $1', [pago])).rows;
    devolucion = d.id;
    expect(d).toEqual({ id: devolucion, forma: 'manual', estado: 'pendiente', monto: 18_000, clave_rastreo: null });
    expect((await t.alertasDe(pago)).map((x) => [x.tipo, x.variante, x.detalle.aDevolverCentavos, x.detalle.devolucionId])).toEqual([['DEVOLUCION_MANUAL', `devolucion:${devolucion}`, 18_000, devolucion]]);
    const devolver = (await t.p.e.admin.query("SELECT despues FROM bitacora WHERE entidad = 'pago' AND entidad_id = $1 AND accion = 'devolver'", [pago])).rows;
    expect(devolver.map((b: { despues: { forma: string } }) => b.despues.forma)).toEqual(['manual']);

    // Con el código anterior el barrido mandaba el /refund parcial sobre el cargo SPEI.
    const consultas = t.p.consultasDe(cargoId);
    expect((await t.p.e.admin.query('SELECT count(*)::int AS n FROM pagos_devoluciones_por_hacer()')).rows[0].n).toBe(0);
    await t.barrido();
    expect([t.refunds(cargoId), t.p.consultasDe(cargoId) - consultas]).toEqual([[], 0]);
    expect((await t.p.e.admin.query('SELECT estado FROM pagos_en_linea_devoluciones WHERE id = $1', [devolucion])).rows[0].estado).toBe('pendiente');

    const item = await t.item(pago);
    expect(item).toMatchObject({ estado: 'aplicado', medio: 'spei', aDevolverCentavos: null, titularCelular: await t.celularMaria() });
    expect(item.devoluciones).toEqual([expect.objectContaining({ id: devolucion, forma: 'manual', claveRastreo: null, montoCentavos: 18_000, estado: 'pendiente' })]);
  });

  it('se registra con la devolución: hecha con su clave, alerta resuelta, bitácora; sin devolucionId el pago aplicado es 409', async () => {
    const { usuarios } = t.p.e.ids;
    const [{ id: alertaId }] = (await t.p.e.admin.query("SELECT id FROM pagos_en_linea_alertas WHERE pago_id = $1 AND tipo = 'DEVOLUCION_MANUAL'", [pago])).rows;
    const aMano = await t.panel('super.norte').post(`${V}/pagos-en-linea/alertas/${alertaId}/resolver`, { motivo: 'Ya se le devolvió' });
    expect([aMano.status, aMano.body.codigo, aMano.body.detalles]).toEqual([409, 'USAR_DEVOLUCION_MANUAL', { pagoId: pago, devolucionId: devolucion }]);
    const sin = await t.devolver('super.norte', pago, { claveRastreo: 'SUSP1' });
    expect([sin.status, sin.body.codigo]).toEqual([409, 'PAGO_NO_POR_REEMBOLSAR']);
    const ajena = await t.devolver('super.norte', pago, { claveRastreo: 'SUSP1', devolucionId: '00000000-0000-4000-8000-000000000001' });
    expect([ajena.status, ajena.body.codigo]).toEqual([404, 'NO_ENCONTRADO']);

    const r = await t.devolver('super.norte', pago, { claveRastreo: 'SUSP1', devolucionId: devolucion });
    expect([r.status, r.body.devolucionId, r.body.montoCentavos, r.body.claveRastreo]).toEqual([200, devolucion, 18_000, 'SUSP1']);
    const [d] = (await t.p.e.admin.query('SELECT estado, clave_rastreo, registrada_por, hecha_en IS NOT NULL AS hecha FROM pagos_en_linea_devoluciones WHERE id = $1', [devolucion])).rows;
    expect(d).toEqual({ estado: 'hecha', clave_rastreo: 'SUSP1', registrada_por: usuarios['super.norte'], hecha: true });
    expect((await t.alertasDe(pago)).map((a) => [a.tipo, a.resuelta])).toEqual([['DEVOLUCION_MANUAL', true]]);
    expect((await t.bitacora(pago)).map((b: { usuario_id: string; despues: { devolucionId: string } }) => [b.usuario_id, b.despues.devolucionId])).toEqual([[usuarios['super.norte'], devolucion]]);
    expect((await t.fila(pago)).estado).toBe('aplicado');
    const otra = await t.devolver('super.norte', pago, { claveRastreo: 'SUSP2', devolucionId: devolucion });
    expect([otra.status, otra.body.codigo]).toEqual([409, 'DEVOLUCION_NO_PENDIENTE']);
    expect((await t.item(pago)).titularCelular).toBeNull();
  });

  it('el 012 la cuenta como reembolso en línea el día en que se registró; no resta del efectivo en caja', async () => {
    const local = "('2026-12-05 12:00'::timestamp AT TIME ZONE (SELECT zona_horaria FROM privadas WHERE id = $2))";
    await t.p.sinTrigger(`UPDATE pagos_en_linea_devoluciones SET hecha_en = ${local} WHERE id = $1`, [devolucion, t.p.e.ids.privadas.norte]);
    const rep = await t.panel('super.norte').get(`${V}/reportes/cierre?fecha=2026-12-05`);
    expect(rep.status).toBe(200);
    // M2 (review #105): sale de la cuenta de InnovAccess, no de la caja: «Reembolsos · En línea».
    expect(rep.body.resultados.dia.reembolsos).toEqual({ totalCentavos: -18_000, porMetodo: [{ metodo: 'en_linea', centavos: -18_000 }] });
    // La caja no la ve: ni en sus reembolsos del día ni en el efectivo.
    expect([rep.body.reembolsosDelDia, rep.body.efectivoEnCaja?.reembolsosEfectivoCentavos ?? null]).toEqual([[], null]);
  });

  it('la forma la decide la base por el medio del pago (también con un INSERT que diga otra) y no cambia', async () => {
    const { usuarios, empresas, privadas } = t.p.e.ids;
    const sol = (await t.p.e.admin.query(
      `INSERT INTO solicitudes (empresa_id, privada_id, tipo, estado, tag_id, motivo, solicitada_por, resuelta_por, resuelta_en)
       VALUES ($1, $2, 'suspension', 'aprobada', $3, 'Sintética', $4, $5, now()) RETURNING id`,
      [empresas.innovaccess, privadas.norte, t.tag('10000001'), usuarios['caja.norte'], usuarios['super.norte']],
    )).rows[0].id as string;
    const [d] = (await t.p.e.admin.query(
      `INSERT INTO pagos_en_linea_devoluciones (empresa_id, privada_id, solicitud_id, pago_id, ticket_id, monto_centavos, sugerido_centavos, forma, solicitado_por, autorizo_por)
       VALUES ($1, $2, $3, $4, $5, 100, 100, 'openpay', $6, $7) RETURNING id, forma`,
      [empresas.innovaccess, privadas.norte, sol, pago, ticket.id, usuarios['caja.norte'], usuarios['super.norte']],
    )).rows;
    expect(d.forma).toBe('manual');
    await expect(t.p.e.admin.query("UPDATE pagos_en_linea_devoluciones SET forma = 'openpay' WHERE id = $1", [d.id])).rejects.toMatchObject({ code: '42501' });
    // Una manual no se marca hecha sin clave de rastreo (CHECK).
    await expect(t.p.e.admin.query("UPDATE pagos_en_linea_devoluciones SET estado = 'hecha', hecha_en = now() WHERE id = $1", [d.id])).rejects.toMatchObject({ code: '23514' });
  });
});
