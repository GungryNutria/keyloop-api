import { BarridoPagos } from '../src/modulos/pagos/barrido';
import { entrar, esperarBloqueo, textoPdf } from './arnes';
import { prepararDevoluciones } from './escenarios/devoluciones';
import { openpayFalso } from './openpay-falso';
import { piezas } from './pagos-piezas';
import { conCajaInicial, contando } from './escenarios/corte';

/**
 * Spec 052: «Anular y cobrar de nuevo». Un solo `POST /tickets` con `anulaTicketId` y `motivoAnulacion` anula el ticket sin solicitud ni
 * autorización y cobra el que lo sustituye, todo o nada. Montos en pesos; los cobros son de Ana (porta TAG + ajuste) y de hoy.
 */
describe('anular y cobrar de nuevo (spec 052)', () => {
  let x: Awaited<ReturnType<typeof prepararDevoluciones>>;
  beforeAll(async () => {
    x = await prepararDevoluciones();
  });
  beforeEach(() => x.limpiar());
  afterAll(() => x.cerrar());

  let llave = 0;
  const MOTIVO = 'Se cobró el mes equivocado';
  /** El borrador de un cobro de `pesos` a Ana que anula `anula`. */
  const borrador = (anula: string, pesos: number, metodo = 'efectivo', extra: object = {}) => ({
    titularId: x.e.ids.titulares.ana, renglones: [], extras: { portaTag: 1 }, metodo, ...(pesos > 30 ? { ajuste: { montoCentavos: pesos * 100 - 3000, motivo: 'monto de la prueba' } } : {}),
    anulaTicketId: anula, motivoAnulacion: MOTIVO, ...extra,
  });
  type Resp = { status: number; body: { id: string; folio: number; totalCentavos: number; codigo?: string; detalles?: Record<string, unknown> } };
  const mandar = (anula: string, pesos: number, metodo = 'efectivo', extra: object = {}, key = `ayc-${++llave}`, quien = 'caja.norte'): Promise<Resp> =>
    Promise.resolve(x.e.api(quien).post(`${x.V}/tickets`, { ...borrador(anula, pesos, metodo, extra), totalEsperadoCentavos: pesos * 100 }).set('Idempotency-Key', key));
  const fila = async (id: string) =>
    (await x.db.query('SELECT estado, conserva_cobro, anulacion_sin_autorizacion AS sin, anulado_autorizo_por AS autorizo, anulado_por AS por, anulado_motivo AS motivo FROM tickets WHERE id = $1', [id])).rows[0];
  const sustitutos = async (id: string) => (await x.db.query('SELECT count(*)::int AS n FROM tickets WHERE sustituye_ticket_id = $1', [id])).rows[0].n as number;
  const solicitudes = async () => (await x.db.query('SELECT count(*)::int AS n FROM solicitudes')).rows[0].n as number;
  const devoluciones = async (id: string) => (await x.db.query('SELECT tipo, metodo, monto_centavos::int AS m FROM devoluciones_ticket WHERE ticket_id = $1', [id])).rows;
  const usuario = async (u: string) => (await x.db.query('SELECT id, nombre FROM usuarios WHERE usuario = $1', [u])).rows[0] as { id: string; nombre: string };
  /** Nada cambió: vigente, sin marca, sin sustituto ni solicitud. */
  const intacto = async (id: string) => {
    expect(await fila(id)).toMatchObject({ estado: 'vigente', conserva_cobro: false, sin: false, por: null });
    expect([await sustitutos(id), await solicitudes()]).toEqual([0, 0]);
  };

  it('AC-6 y AC-2: pide motivo; sin solicitud ni autorización; pagó 500 y el nuevo es de 200: se devuelven 300; 500 → 700 cobra 200; corte y reporte con su sección y total por usuario', async () => {
    const t = await x.cobrar(500);
    for (const motivoAnulacion of [undefined, '   ']) {
      const r = await mandar(t.id, 200, 'efectivo', { motivoAnulacion, devolucionMetodo: 'efectivo' });
      expect([r.status, r.body.codigo]).toEqual([422, 'MOTIVO_REQUERIDO']);
    }
    await intacto(t.id);

    const r = await mandar(t.id, 200, 'efectivo', { devolucionMetodo: 'efectivo' });
    expect([r.status, r.body.codigo, r.body.totalCentavos]).toEqual([201, undefined, 20_000]);
    const caja = await usuario('caja.norte');
    expect(await fila(t.id)).toEqual({ estado: 'anulado', conserva_cobro: true, sin: true, autorizo: null, por: caja.id, motivo: MOTIVO });
    expect([await sustitutos(t.id), await solicitudes()]).toEqual([1, 0]);
    expect(await devoluciones(t.id)).toEqual([{ tipo: 'sobrante', metodo: 'efectivo', m: 30_000 }]);
    expect(await x.cifras(x.hoy)).toMatchObject({ efectivo: 500, devueltoEfectivo: 300, caja: 200 });
    expect(await x.invariante()).toEqual({ entroMenosDevuelto: 200, vigentes: 200, sinDevolver: 0 });
    // Bitácora: la anulación (sin quien autorizó) y la operación completa, en el anulado.
    const b = (await x.db.query("SELECT accion, autorizo_id, despues, motivo FROM bitacora WHERE entidad = 'ticket' AND entidad_id = $1 ORDER BY id", [t.id])).rows as { accion: string }[];
    expect(b.find((y) => y.accion === 'anular')).toMatchObject({ autorizo_id: null, motivo: MOTIVO, despues: expect.objectContaining({ sinAutorizacion: true }) });
    expect(b.find((y) => y.accion === 'anular_y_cobrar')).toMatchObject({
      motivo: MOTIVO, despues: expect.objectContaining({ ticketNuevo: expect.objectContaining({ ticketId: r.body.id, totalCentavos: 20_000 }), diferenciaCentavos: -30_000, diferenciaMetodo: 'efectivo' }),
    });
    expect((await x.e.api('admin.demo').get(`${x.V}/tickets/${t.id}`)).body).toMatchObject({ estado: 'anulado', anulacionSinAutorizacion: true, anuladoAutorizoPor: null });

    // 500 → 700 por otra caja: se cobran 200 más.
    const u = await x.cobrar(500, 'efectivo', {}, 'caja2.norte');
    const mas = await mandar(u.id, 700, 'efectivo', {}, undefined, 'caja2.norte');
    expect([mas.status, mas.body.totalCentavos]).toEqual([201, 70_000]);
    expect(await devoluciones(u.id)).toEqual([]);
    expect(await x.cifras(x.hoy)).toMatchObject({ efectivo: 1200, devueltoEfectivo: 300, caja: 900 });

    const caja2 = await usuario('caja2.norte');
    const op = (k: { id: string; folio: number }, n: { id: string; folio: number }, nuevoC: number, dif: number, quien: { id: string; nombre: string }) => ({
      en: expect.any(String), hora: expect.stringMatching(/^\d\d:\d\d$/), usuario: quien, motivo: MOTIVO,
      anulado: { ticketId: k.id, folio: k.folio, dia: x.hoy, totalCentavos: 50_000, metodo: 'efectivo' }, nuevo: { ticketId: n.id, folio: n.folio, totalCentavos: nuevoC },
      diferenciaCentavos: dif, diferenciaMetodo: 'efectivo',
    });
    const seccion = {
      filas: [op(t, r.body, 20_000, -30_000, caja), op(u, mas.body, 70_000, 20_000, caja2)],
      porUsuario: [
        { usuario: caja, veces: 1, devueltoCentavos: 30_000, cobradoCentavos: 0 },
        { usuario: caja2, veces: 1, devueltoCentavos: 0, cobradoCentavos: 20_000 },
      ].sort((a, c) => a.usuario.nombre.localeCompare(c.usuario.nombre) || a.usuario.id.localeCompare(c.usuario.id)),
      total: { veces: 2, devueltoCentavos: 30_000, cobradoCentavos: 20_000 },
    };
    expect((await x.corte(x.hoy)).anuladosSinAutorizacion).toEqual(seccion);
    expect((await x.reporte(x.hoy)).anuladosSinAutorizacion).toEqual(seccion);
    const pdf = await x.e.api('admin.demo').get(`${x.V}/reportes/cierre/pdf?fecha=${x.hoy}`).buffer(true).parse((res, cb) => {
      const trozos: Buffer[] = [];
      res.on('data', (c: Buffer) => trozos.push(c));
      res.on('end', () => cb(null, Buffer.concat(trozos)));
    });
    expect(pdf.status).toBe(200);
    const texto = textoPdf(pdf.body as Buffer);
    // El «−» del PDF no es latin1 y textoPdf no lo decodifica: se busca «$300.00».
    for (const y of ['Anulados y cobrados de nuevo sin autorización', 'Por usuario', MOTIVO, '$300.00', '+$200.00', 'No se suma aquí.']) expect([y, texto.includes(y)]).toEqual([y, true]);
    // No va al historial de solicitudes.
    expect((await x.e.api('admin.demo').get(`${x.V}/solicitudes/historial`)).body.items).toEqual([]);
  });

  it('AC-1: si el cobro falla no queda nada anulado (TOTAL_CAMBIO, DIA_CERRADO con sobrante); vista previa, propuesta y disponibilidad no escriben nada; con la caja cerrada y sin sobrante sí se puede', async () => {
    const t = await x.cobrar(500);
    const cambio = await x.e.api('caja.norte').post(`${x.V}/tickets`, { ...borrador(t.id, 200, 'efectivo', { devolucionMetodo: 'efectivo' }), totalEsperadoCentavos: 19_900 }).set('Idempotency-Key', 'ayc-cambio');
    expect([cambio.status, cambio.body.codigo]).toEqual([409, 'TOTAL_CAMBIO']);
    await intacto(t.id);

    const previa = await x.e.api('caja.norte').post(`${x.V}/cobro/vista-previa`, borrador(t.id, 200, 'efectivo', { devolucionMetodo: 'efectivo', motivoAnulacion: undefined }));
    expect([previa.status, previa.body]).toEqual([200, expect.objectContaining({ totalCentavos: 20_000, saldoAFavorCentavos: 50_000, porCobrarCentavos: 0, porDevolverCentavos: 30_000, saldoVenceEn: null })]);
    const propuesta = await x.e.api('caja.norte').get(`${x.V}/cobro/propuesta?titularId=${x.e.ids.titulares.ana}&anulaTicketId=${t.id}`);
    expect([propuesta.status, propuesta.body.tagsReutilizables]).toEqual([200, []]);
    const disp = await x.e.api('caja.norte').get(`${x.V}/tags/disponibilidad?numero=10000999&anulaTicketId=${t.id}`);
    expect(disp.status).toBe(200);
    await intacto(t.id);

    // Caja de hoy cerrada: si sobra dinero, 409 DIA_CERRADO y nada anulado; si falta, se cobra.
    const c = await x.corte(x.hoy);
    const cierre = await x.e.api('admin.demo').post(`${x.V}/cierres`, contando(await conCajaInicial(x.db, x.norte, { fecha: x.hoy, saldoInicialCentavos: 0, esperadoCentavos: c.efectivoCobradoCentavos, contadoCentavos: c.efectivoCobradoCentavos, retiroBancoCentavos: 0 })));
    expect(cierre.status).toBe(201);
    const cerrado = await mandar(t.id, 200, 'efectivo', { devolucionMetodo: 'efectivo' });
    expect([cerrado.status, cerrado.body.codigo]).toEqual([409, 'DIA_CERRADO']);
    await intacto(t.id);
    const falta = await mandar(t.id, 700, 'tarjeta');
    expect([falta.status, falta.body.codigo]).toEqual([201, undefined]);
    expect((await fila(t.id)).estado).toBe('anulado');
  });

  it('validaciones: motivo sin ticket, los dos ids, titular de otro ticket, 48 h desde la emisión y anulación pendiente', async () => {
    const t = await x.cobrar(500);
    const sinTicket = await x.e.api('caja.norte').post(`${x.V}/cobro/vista-previa`, { ...borrador(t.id, 200), anulaTicketId: undefined });
    expect(sinTicket.status).toBe(400);
    const ambos = await mandar(t.id, 200, 'efectivo', { sustituyeTicketId: t.id, devolucionMetodo: 'efectivo' });
    expect(ambos.status).toBe(400);
    const otro = await mandar(t.id, 200, 'efectivo', { titularId: x.e.ids.titulares.maria, devolucionMetodo: 'efectivo' });
    expect([otro.status, otro.body.codigo]).toEqual([422, 'TITULARES_DISTINTOS']);
    await intacto(t.id);

    await x.db.query("UPDATE tickets SET creado_en = now() - interval '48 hours 1 minute' WHERE id = $1", [t.id]);
    const tarde = await mandar(t.id, 500);
    expect([tarde.status, tarde.body.codigo]).toEqual([422, 'ANULACION_FUERA_DE_PLAZO']);
    await x.db.query("UPDATE tickets SET creado_en = now() - interval '47 hours 59 minutes' WHERE id = $1", [t.id]);

    const s = await x.e.api('caja.norte').post(`${x.V}/tickets/${t.id}/solicitar-anulacion`, { motivo: 'se cobró mal', devolucion: { montoCentavos: 0 } });
    expect([s.status, s.body.estado]).toEqual([201, 'pendiente']);
    const pendiente = await mandar(t.id, 500);
    expect([pendiente.status, pendiente.body.codigo]).toEqual([409, 'SOLICITUD_PENDIENTE']);
    expect(await sustitutos(t.id)).toBe(0);
  });

  it('AC-3 tarjeta: pagó 500 con tarjeta y el nuevo es de 300; los 200 se devuelven por transferencia', async () => {
    const t = await x.cobrar(500, 'tarjeta');
    const r = await mandar(t.id, 300, 'tarjeta', { devolucionMetodo: 'transferencia' });
    expect([r.status, r.body.codigo]).toEqual([201, undefined]);
    expect(await devoluciones(t.id)).toEqual([{ tipo: 'sobrante', metodo: 'transferencia', m: 20_000 }]);
    expect((await x.corte(x.hoy)).anuladosSinAutorizacion.filas).toEqual([expect.objectContaining({ anulado: expect.objectContaining({ metodo: 'tarjeta' }), diferenciaCentavos: -20_000, diferenciaMetodo: 'transferencia' })]);
  });

  it('migración: la base solo deja marcar sin autorización un anulado sin quien autorizó, y conservar un cobro en línea solo con esa marca', async () => {
    const t = await x.cobrar(500);
    const viola = async (sql: string) => {
      await x.db.query('SAVEPOINT ck');
      const e = await x.db.query(sql, [t.id]).then(() => null, (err: { code?: string; constraint?: string }) => [err.code, err.constraint]);
      await x.db.query('ROLLBACK TO SAVEPOINT ck');
      return e;
    };
    await x.db.query('BEGIN');
    try {
      // Sin los triggers de la tabla (p. ej. el que no deja cambiar el autor), para probar solo los CHECK.
      await x.db.query("SET LOCAL session_replication_role = 'replica'");
      expect(await viola('UPDATE tickets SET anulacion_sin_autorizacion = true WHERE id = $1')).toEqual(['23514', 'tickets_anulacion_sin_autorizacion_ck']);
      const anulado = "estado = 'anulado', anulado_en = now(), anulado_por = cajero_id, anulado_motivo = 'x'";
      expect(await viola(`UPDATE tickets SET ${anulado}, anulado_autorizo_por = cajero_id, anulacion_sin_autorizacion = true WHERE id = $1`)).toEqual(['23514', 'tickets_anulacion_sin_autorizacion_ck']);
      const enLinea = "metodo = 'en_linea', autor_sistema = 'pasarela', cajero_id = NULL, conserva_cobro = true";
      expect(await viola(`UPDATE tickets SET ${anulado}, anulado_autorizo_por = cajero_id, ${enLinea} WHERE id = $1`)).toEqual(['23514', 'tickets_conserva_cobro_ck']);
      expect(await viola(`UPDATE tickets SET ${anulado}, ${enLinea}, anulacion_sin_autorizacion = true WHERE id = $1`)).toBeNull();
    } finally {
      await x.db.query('ROLLBACK');
    }
  });

  it('AC-4: doble clic con la misma llave da el mismo ticket; otra llave, 409 TICKET_YA_SUSTITUIDO con el ticket ligado', async () => {
    const t = await x.cobrar(500);
    const [a, b] = [await mandar(t.id, 500, 'efectivo', {}, 'ayc-doble'), await mandar(t.id, 500, 'efectivo', {}, 'ayc-doble')];
    expect([a.status, b.status, b.body.id]).toEqual([201, 201, a.body.id]);
    const otra = await mandar(t.id, 500, 'efectivo', {}, 'ayc-otra');
    expect([otra.status, otra.body.codigo, otra.body.detalles?.sustituidoPor]).toEqual([409, 'TICKET_YA_SUSTITUIDO', expect.objectContaining({ id: a.body.id, folio: a.body.folio })]);
    expect(await sustitutos(t.id)).toBe(1);
  });

  it('AC-4: dos cajas a la vez sobre el mismo ticket: un 201 y un 409 TICKET_YA_SUSTITUIDO, sin 500', async () => {
    const t = await x.cobrar(500);
    await x.db.query('BEGIN');
    let enCurso: Promise<Resp>[] = [];
    try {
      await x.db.query('SELECT 1 FROM tickets WHERE id = $1 FOR UPDATE', [t.id]);
      enCurso = [mandar(t.id, 500, 'efectivo', {}, 'ayc-c1', 'caja.norte'), mandar(t.id, 500, 'efectivo', {}, 'ayc-c2', 'caja2.norte')];
      await esperarBloqueo(x.db, 2);
    } finally {
      await x.db.query('COMMIT');
    }
    const rs = await Promise.all(enCurso);
    expect(rs.map((r) => [r.status, r.body.codigo]).sort()).toEqual([[201, undefined], [409, 'TICKET_YA_SUSTITUIDO']]);
    expect([await sustitutos(t.id), (await fila(t.id)).estado]).toEqual([1, 'anulado']);
  });

  it('AC-4: a la vez que el cambio de tipo del titular: nunca un 500 (sin deadlock 40P01) y todo o nada', async () => {
    const ana = x.e.ids.titulares.ana;
    let tipo = 'residente';
    for (let i = 0; i < 6; i++) {
      const t = await x.cobrar(500);
      tipo = tipo === 'residente' ? 'personal_especial' : 'residente';
      const rs = await Promise.all([
        Promise.resolve(x.e.api('admin.demo').post(`${x.V}/titulares/${ana}/tipo`, { tipo, motivo: `Concurrencia ${i}` })),
        mandar(t.id, 500, 'efectivo', {}, `ayc-conv-${i}`),
      ]);
      expect([i, rs.map((r) => r.status).filter((s) => s >= 500)]).toEqual([i, []]);
      const [f, n] = [await fila(t.id), await sustitutos(t.id)];
      expect([i, f.estado, n]).toEqual([i, rs[1].status === 201 ? 'anulado' : 'vigente', rs[1].status === 201 ? 1 : 0]);
    }
  });
});

/** AC-3: un ticket pagado en línea se anula y se cobra de nuevo en la caja; la diferencia sale de la caja y el pago no vuelve por Openpay. */
describe('anular y cobrar de nuevo un ticket en línea (spec 052)', () => {
  const f = openpayFalso();
  const p = piezas(f);
  beforeAll(async () => {
    await p.iniciar();
  });
  afterAll(async () => {
    await p.e?.cerrar();
  });

  it('el cobro en línea queda de saldo; lo que sobra se devuelve en efectivo; el pago sigue aplicado y el barrido no pide reembolso', async () => {
    const s = await entrar(p.e.app, 'caja.norte');
    if (s.res.body.requiereElegirPrivada) await s.api.put('/api/v1/sesion/privada', { privadaId: p.e.ids.privadas.norte });
    const pago = await p.pagar('ayc-linea');
    const cargo = f.cobrar(pago);
    expect((await p.webhook(p.evento(cargo.id, pago))).status).toBe(200);
    const [enLinea] = await p.ticketsDe(pago);
    const r = await s.api.post('/api/v1/tickets', {
      titularId: p.e.ids.titulares.maria, renglones: [], extras: { portaTag: 1 }, metodo: 'efectivo', totalEsperadoCentavos: 3000,
      anulaTicketId: enLinea.id, motivoAnulacion: 'Se pagó el TAG equivocado', devolucionMetodo: 'efectivo',
    }).set('Idempotency-Key', 'ayc-linea-caja');
    expect([r.status, r.body.codigo]).toEqual([201, undefined]);
    expect((await p.e.admin.query('SELECT estado, conserva_cobro, anulacion_sin_autorizacion AS sin FROM tickets WHERE id = $1', [enLinea.id])).rows[0]).toEqual({ estado: 'anulado', conserva_cobro: true, sin: true });
    expect((await p.e.admin.query('SELECT tipo, metodo, monto_centavos::int AS m FROM devoluciones_ticket WHERE ticket_id = $1', [enLinea.id])).rows).toEqual([{ tipo: 'sobrante', metodo: 'efectivo', m: enLinea.total - 3000 }]);
    await p.e.app.get(BarridoPagos).correr();
    expect([(await p.pago(pago)).estado, f.reembolsos.length]).toEqual(['aplicado', 0]);
  });

  it('con contracargo, 409 PAGO_EN_LINEA_RETENIDO y nada anulado: ese dinero ya no está para usarlo de saldo', async () => {
    const s = await entrar(p.e.app, 'caja.norte');
    if (s.res.body.requiereElegirPrivada) await s.api.put('/api/v1/sesion/privada', { privadaId: p.e.ids.privadas.norte });
    const pago = await p.pagar('ayc-contracargo');
    const cargo = f.cobrar(pago);
    expect((await p.webhook(p.evento(cargo.id, pago))).status).toBe(200);
    const [enLinea] = await p.ticketsDe(pago);
    Object.assign(cargo, { estado: 'chargeback_accepted' });
    await p.soltarFreno(pago);
    expect((await p.webhook(p.evento(cargo.id, pago, 'chargeback.created'))).status).toBe(200);
    expect((await p.e.admin.query('SELECT tipo FROM pagos_en_linea_alertas WHERE pago_id = $1', [pago])).rows.map((a: { tipo: string }) => a.tipo)).toContain('CONTRACARGO');
    const r = await s.api.post('/api/v1/tickets', {
      titularId: p.e.ids.titulares.maria, renglones: [], extras: { portaTag: 1 }, metodo: 'efectivo', totalEsperadoCentavos: 3000,
      anulaTicketId: enLinea.id, motivoAnulacion: 'Se pagó el TAG equivocado', devolucionMetodo: 'efectivo',
    }).set('Idempotency-Key', 'ayc-contracargo-caja');
    expect([r.status, r.body.codigo, r.body.detalles]).toEqual([409, 'PAGO_EN_LINEA_RETENIDO', { folio: Number(enLinea.folio), causa: 'CONTRACARGO' }]);
    const t = (await p.e.admin.query('SELECT estado, conserva_cobro, anulacion_sin_autorizacion AS sin, anulado_por FROM tickets WHERE id = $1', [enLinea.id])).rows[0];
    expect(t).toEqual({ estado: 'vigente', conserva_cobro: false, sin: false, anulado_por: null });
    const n = (await p.e.admin.query('SELECT (SELECT count(*)::int FROM tickets WHERE sustituye_ticket_id = $1) AS sustitutos, (SELECT count(*)::int FROM devoluciones_ticket WHERE ticket_id = $1) AS devoluciones', [enLinea.id])).rows[0];
    expect(n).toEqual({ sustitutos: 0, devoluciones: 0 });
  });
});
