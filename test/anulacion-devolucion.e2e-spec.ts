import { Client } from 'pg';
import { CUERPO_PAGAR, conDesde, entrar, escenarioHttp, esperarBloqueo } from './arnes';
import { openpayFalso } from './openpay-falso';
import { R, piezas } from './pagos-piezas';

const V = '/api/v1';

/** Spec 043, D1: anular dice si se devuelve dinero, cuánto y cómo; los plazos de 48 horas y la anulación pendiente. Hoy 2026-12-05. */
describe('anular con devolución (spec 043, D1)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  let llave = 0;
  const tag = (n: string) => e.ids.tags[`norte:${n}`];
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte']);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
  });
  afterAll(async () => {
    await db.end();
    await e.cerrar();
  });

  type Dev = { montoCentavos: number; metodo?: string };
  const porta = () => ({ titularId: e.ids.titulares.ana, renglones: [], extras: { portaTag: 1 } });
  const mes = () => ({ titularId: e.ids.titulares.ana, renglones: [{ tagId: tag('10000003'), esquema: 'mensual', meses: 1 }] });
  const cobrar = async (borrador: object): Promise<{ id: string; folio: number; totalCentavos: number }> => {
    const p = await e.api('caja.norte').post(`${V}/cobro/vista-previa`, { metodo: 'efectivo', ...borrador });
    expect([p.status, p.body.codigo]).toEqual([200, undefined]);
    const r = await e.api('caja.norte').post(`${V}/tickets`, await conDesde(e.api('caja.norte'), { metodo: 'efectivo', totalEsperadoCentavos: p.body.totalCentavos, ...borrador })).set('Idempotency-Key', `ad-${++llave}`);
    expect([r.status, r.body.codigo]).toEqual([201, undefined]);
    return r.body;
  };
  const pedir = (u: string, id: string, devolucion?: Dev) => e.api(u).post(`${V}/tickets/${id}/solicitar-anulacion`, { motivo: 'se cobró mal', ...(devolucion ? { devolucion } : {}) });
  const aprobar = (id: string, devolucion?: Dev) => e.api('super.norte').post(`${V}/solicitudes/${id}/aprobar`, devolucion ? { devolucion } : {});
  const detalle = async (id: string) => (await e.api('caja.norte').get(`${V}/tickets/${id}`)).body;
  const devoluciones = async (id: string) =>
    (await db.query('SELECT tipo, monto_centavos::int AS monto, metodo, solicitado_por, autorizo_por FROM devoluciones_ticket WHERE ticket_id = $1 ORDER BY creado_en', [id])).rows;
  const envejecer = (id: string, horas: string) => db.query('UPDATE tickets SET creado_en = now() - $2::interval WHERE id = $1', [id, horas]);
  const conteos = async () => (await db.query("SELECT (SELECT count(*)::int FROM solicitudes) AS solicitudes, (SELECT count(*)::int FROM devoluciones_ticket) AS devoluciones, (SELECT count(*)::int FROM tickets WHERE estado = 'anulado') AS anulados, (SELECT count(*)::int FROM bitacora) AS bitacora")).rows[0];
  const usuario = (u: string) => e.ids.usuarios[u];

  it('el administrador anula directo: queda la devolución, el cobro se conserva y la bitácora y el historial lo dicen', async () => {
    const t = await cobrar(porta());
    const r = await pedir('admin.demo', t.id, { montoCentavos: 1000, metodo: 'efectivo' });
    expect([r.status, r.body.estado]).toEqual([201, 'aprobada']);
    expect(await devoluciones(t.id)).toEqual([{ tipo: 'anulacion', monto: 1000, metodo: 'efectivo', solicitado_por: usuario('admin.demo'), autorizo_por: usuario('admin.demo') }]);
    expect((await db.query('SELECT estado, conserva_cobro AS conserva FROM tickets WHERE id = $1', [t.id])).rows[0]).toEqual({ estado: 'anulado', conserva: true });
    const d = await detalle(t.id);
    expect(d).toMatchObject({ estado: 'anulado', devolucion: { montoCentavos: 1000, metodo: 'efectivo', en: expect.any(String) }, plazoAnular: null, anulacionPendiente: null, plazoCobrarDeNuevo: { vencido: false } });
    expect(Date.parse(d.plazoCobrarDeNuevo.hasta) - Date.parse(d.anuladoEn)).toBe(24 * 3_600_000); // spec 052: cobrar de nuevo, 24 h
    const [log] = (await e.api('super.norte').get(`${V}/bitacora?entidad=ticket&entidadId=${t.id}`)).body.items;
    expect(log).toMatchObject({ accion: 'anular', despues: { estado: 'anulado', devolucion: { montoCentavos: 1000, metodo: 'efectivo' } } });
    const [mov] = (await e.api('super.norte').get(`${V}/titulares/${e.ids.titulares.ana}/historial?tipo=tickets`)).body.items;
    expect(mov.frase).toBe(`Ticket ${t.folio} anulado, se devolvieron $10.00 en efectivo`);
  });

  it('la cajera pide y el supervisor aprueba: sin cambios vale lo pedido; si corrige el monto y la forma, vale lo suyo; la solicitud muestra las dos cosas', async () => {
    const igual = await cobrar(porta());
    const s1 = await pedir('caja.norte', igual.id, { montoCentavos: 500, metodo: 'transferencia' });
    expect([s1.status, s1.body.estado, await devoluciones(igual.id)]).toEqual([201, 'pendiente', []]);
    const a1 = await aprobar(s1.body.solicitudId);
    expect([a1.status, a1.body.devolucionPedida, a1.body.devolucionAprobada]).toEqual([200, { montoCentavos: 500, metodo: 'transferencia' }, { montoCentavos: 500, metodo: 'transferencia' }]);
    expect(await devoluciones(igual.id)).toEqual([{ tipo: 'anulacion', monto: 500, metodo: 'transferencia', solicitado_por: usuario('caja.norte'), autorizo_por: usuario('super.norte') }]);

    const otro = await cobrar(porta());
    const s2 = await pedir('caja.norte', otro.id, { montoCentavos: 500, metodo: 'transferencia' });
    const lista = (await e.api('super.norte').get(`${V}/solicitudes?estado=pendiente`)).body.items.find((x: { id: string }) => x.id === s2.body.solicitudId);
    expect([lista.devolucionPedida, lista.devolucionAprobada]).toEqual([{ montoCentavos: 500, metodo: 'transferencia' }, null]);
    const a2 = await aprobar(s2.body.solicitudId, { montoCentavos: 700, metodo: 'efectivo' });
    expect([a2.status, a2.body.devolucionPedida, a2.body.devolucionAprobada]).toEqual([200, { montoCentavos: 500, metodo: 'transferencia' }, { montoCentavos: 700, metodo: 'efectivo' }]);

    const nada = await cobrar(porta());
    const s3 = await pedir('caja.norte', nada.id, { montoCentavos: 0 });
    expect((await aprobar(s3.body.solicitudId)).body.devolucionAprobada).toEqual({ montoCentavos: 0, metodo: null });
    expect([await devoluciones(nada.id), (await detalle(nada.id)).devolucion]).toEqual([[], null]);
  });

  it('sin decidir, de más o sin método: se rechaza al pedir y al aprobar, y no se escribe nada', async () => {
    const t = await cobrar(porta());
    const casos: [Dev | undefined, number, string][] = [
      [undefined, 422, 'DEVOLUCION_REQUERIDA'], [{ montoCentavos: t.totalCentavos + 1, metodo: 'efectivo' }, 422, 'DEVOLUCION_EXCEDE'], [{ montoCentavos: 100 }, 422, 'METODO_REQUERIDO'],
      [{ montoCentavos: -1, metodo: 'efectivo' }, 400, 'VALIDACION'], [{ montoCentavos: 100, metodo: 'tarjeta' }, 400, 'VALIDACION'],
    ];
    let antes = await conteos();
    for (const u of ['caja.norte', 'admin.demo']) for (const [d, estado, codigo] of casos) {
      const r = await pedir(u, t.id, d);
      expect([u, d, r.status, r.body.codigo]).toEqual([u, d, estado, codigo]);
    }
    expect(await conteos()).toEqual(antes);
    const s = await pedir('caja.norte', t.id, { montoCentavos: 100, metodo: 'efectivo' });
    antes = await conteos();
    for (const [d, estado, codigo] of casos.slice(1)) expect([d, (await aprobar(s.body.solicitudId, d)).status, (await aprobar(s.body.solicitudId, d)).body.codigo]).toEqual([d, estado, codigo]);
    // `devolucion` solo aplica a una anulación; una pedida antes de la 043 no la trae y hay que decidirla al aprobar.
    await db.query('UPDATE solicitudes SET devolucion_centavos = NULL, devolucion_metodo = NULL WHERE id = $1', [s.body.solicitudId]);
    expect((await aprobar(s.body.solicitudId)).body.codigo).toBe('DEVOLUCION_REQUERIDA');
    expect(await conteos()).toEqual(antes);
    expect((await aprobar(s.body.solicitudId, { montoCentavos: 0 })).status).toBe(200);
  });

  it('plazo de 48 h desde la emisión para pedirla, en los tres roles (47:59 pasa, 48:01 no); aprobarla no vence', async () => {
    const aTiempo = await cobrar(porta());
    await envejecer(aTiempo.id, '47 hours 59 minutes');
    const s = await pedir('caja.norte', aTiempo.id, { montoCentavos: 0 });
    expect(s.status).toBe(201);
    await envejecer(aTiempo.id, '5 days');
    expect((await aprobar(s.body.solicitudId)).status).toBe(200);

    const tarde = await cobrar(porta());
    await envejecer(tarde.id, '48 hours 1 minute');
    const antes = await conteos();
    for (const u of ['caja.norte', 'super.norte', 'admin.demo']) {
      const r = await pedir(u, tarde.id, { montoCentavos: 0 });
      expect([u, r.status, r.body.codigo, r.body.detalles]).toEqual([u, 422, 'ANULACION_FUERA_DE_PLAZO', { folio: tarde.folio, hasta: expect.any(String) }]);
    }
    expect((await e.api('admin.demo').get(`${V}/tickets/${tarde.id}/regresos`)).body.codigo).toBe('ANULACION_FUERA_DE_PLAZO');
    expect(await conteos()).toEqual(antes);
    expect((await detalle(tarde.id)).plazoAnular).toEqual({ hasta: expect.any(String), vencido: true });
  });

  it('plazo de 24 h (spec 052) para cobrar el que sustituye, desde que se autorizó y no desde que se emitió (23:59 pasa, 24:01 no), en la vista previa y en el ticket', async () => {
    const t = await cobrar(porta());
    const s = await pedir('caja.norte', t.id, { montoCentavos: 0 });
    await envejecer(t.id, '6 days'); // se autoriza tarde: el plazo corre desde aquí
    expect((await aprobar(s.body.solicitudId)).status).toBe(200);
    const autorizado = (horas: string) => db.query('UPDATE tickets SET anulado_en = now() - $2::interval WHERE id = $1', [t.id, horas]);
    const previa = () => e.api('caja.norte').post(`${V}/cobro/vista-previa`, { metodo: 'efectivo', ...porta(), sustituyeTicketId: t.id });
    await autorizado('24 hours 1 minute');
    const real = await e.api('caja.norte').post(`${V}/tickets`, { metodo: 'efectivo', ...porta(), sustituyeTicketId: t.id, totalEsperadoCentavos: 3000 }).set('Idempotency-Key', 'ad-tarde');
    for (const r of [await previa(), real]) expect([r.status, r.body.codigo, r.body.detalles]).toEqual([422, 'SUSTITUCION_FUERA_DE_PLAZO', { folio: t.folio, hasta: expect.any(String) }]);
    expect((await detalle(t.id)).plazoCobrarDeNuevo).toEqual({ hasta: expect.any(String), vencido: true });
    await autorizado('23 hours 59 minutes');
    expect((await previa()).status).toBe(200);
  });

  it('con la caja de hoy cerrada no se devuelve dinero, en efectivo ni por transferencia (como los reembolsos de la 019); sin devolución sí se anula', async () => {
    const [t, sin] = [await cobrar(porta()), await cobrar(porta())];
    const s = await pedir('caja.norte', t.id, { montoCentavos: 100, metodo: 'efectivo' });
    await db.query(
      `INSERT INTO cierres_caja (empresa_id, privada_id, fecha, saldo_inicial_centavos, efectivo_cobrado_centavos, gastos_efectivo_centavos, esperado_centavos, contado_centavos, diferencia_centavos,
         retiro_banco_centavos, saldo_calculado_centavos, saldo_a_continuar_centavos, cerrado_por, resumen)
       SELECT empresa_id, id, (now() AT TIME ZONE zona_horaria)::date, 0, 0, 0, 0, 0, 0, 0, 0, 0, $2, '{"version": 1}' FROM privadas WHERE id = $1`, [e.ids.privadas.norte, usuario('admin.demo')],
    );
    const antes = await conteos();
    for (const r of [await aprobar(s.body.solicitudId), await aprobar(s.body.solicitudId, { montoCentavos: 100, metodo: 'transferencia' }), await pedir('admin.demo', sin.id, { montoCentavos: 100, metodo: 'transferencia' })]) {
      expect([r.status, r.body.codigo]).toEqual([409, 'DIA_CERRADO']);
    }
    expect(await conteos()).toEqual(antes);
    expect((await pedir('admin.demo', sin.id, { montoCentavos: 0 })).status).toBe(201);
    await db.query('DELETE FROM cierres_caja');
    expect((await aprobar(s.body.solicitudId)).status).toBe(200);
  });

  it('aprobar una devolución mientras se cierra el día espera al cierre y responde 409 DIA_CERRADO', async () => {
    const t = await cobrar(porta());
    const s = await pedir('caja.norte', t.id, { montoCentavos: 100, metodo: 'efectivo' });
    const tx = new Client({ connectionString: e.base.urlAdmin });
    await tx.connect();
    try {
      await tx.query('BEGIN');
      await tx.query("SELECT pg_advisory_xact_lock(hashtext('cierre:' || $1::text))", [e.ids.privadas.norte]);
      const pendiente = Promise.resolve(aprobar(s.body.solicitudId));
      await esperarBloqueo(db);
      await tx.query(
        `INSERT INTO cierres_caja (empresa_id, privada_id, fecha, saldo_inicial_centavos, efectivo_cobrado_centavos, gastos_efectivo_centavos, esperado_centavos, contado_centavos, diferencia_centavos,
           retiro_banco_centavos, saldo_calculado_centavos, saldo_a_continuar_centavos, cerrado_por, resumen)
         SELECT empresa_id, id, (now() AT TIME ZONE zona_horaria)::date, 0, 0, 0, 0, 0, 0, 0, 0, 0, $2, '{"version": 1}' FROM privadas WHERE id = $1`, [e.ids.privadas.norte, usuario('admin.demo')],
      );
      await tx.query('COMMIT');
      const r = await pendiente;
      expect([r.status, r.body.codigo, await devoluciones(t.id)]).toEqual([409, 'DIA_CERRADO', []]);
    } finally {
      await tx.end();
      await db.query('DELETE FROM cierres_caja');
    }
    expect((await aprobar(s.body.solicitudId)).status).toBe(200);
  });

  it('con una anulación pendiente el TAG no se cobra ni se repone y la propuesta dice por qué; los demás sí; rechazarla regresa todo', async () => {
    const propuesta = async () => (await e.api('caja.norte').get(`${V}/cobro/propuesta?titularId=${e.ids.titulares.ana}`)).body;
    const antes = await propuesta();
    const t = await cobrar(mes());
    const s = await pedir('caja.norte', t.id, { montoCentavos: 0 });
    const con = await propuesta();
    expect(con.renglones.map((r: { numero: string }) => r.numero)).not.toContain('10000003');
    expect(con.avisos).toContainEqual({ tagId: tag('10000003'), numero: '10000003', motivo: 'ANULACION_PENDIENTE', anulacion: { solicitudId: s.body.solicitudId, ticketId: t.id, folio: t.folio } });
    const repo = { titularId: e.ids.titulares.ana, renglones: [], extras: { reposicion: [{ tagAnteriorId: tag('10000003'), numeroNuevo: '10000701' }] } };
    for (const borrador of [mes(), repo]) {
      const r = await e.api('caja.norte').post(`${V}/cobro/vista-previa`, { metodo: 'efectivo', ...borrador });
      expect([r.status, r.body.codigo, r.body.detalles]).toEqual([409, 'ANULACION_PENDIENTE', { solicitudId: s.body.solicitudId, ticketId: t.id, folio: t.folio, tagId: tag('10000003'), numero: '10000003' }]);
      expect(r.body.mensaje).toBe(`El ticket ${t.folio} tiene una anulación por autorizar. El TAG 10000003 no se puede cobrar hasta que se resuelva.`);
    }
    const real = await e.api('caja.norte').post(`${V}/tickets`, { ...mes(), renglones: [{ ...mes().renglones[0], desde: '2027-02' }], metodo: 'efectivo', totalEsperadoCentavos: 9000 }).set('Idempotency-Key', 'ad-pend');
    expect([real.status, real.body.codigo]).toEqual([409, 'ANULACION_PENDIENTE']);
    expect((await detalle(t.id)).anulacionPendiente).toMatchObject({ solicitudId: s.body.solicitudId, solicitadaPor: { nombre: 'caja.norte' }, devolucion: { montoCentavos: 0, metodo: null } });
    await cobrar(porta()); // lo demás del titular se cobra normal

    expect((await e.api('super.norte').post(`${V}/solicitudes/${s.body.solicitudId}/rechazar`, { motivo: 'Está bien cobrado' })).status).toBe(200);
    const despues = await propuesta();
    expect([despues.avisos, despues.renglones.map((r: { numero: string }) => r.numero)]).toEqual([antes.avisos, antes.renglones.map((r: { numero: string }) => r.numero)]);
    expect((await e.api('caja.norte').post(`${V}/cobro/vista-previa`, { metodo: 'efectivo', ...mes() })).status).toBe(200);
  });

  it('pedir la anulación espera al cobro del mismo TAG que va en curso: no quedan los dos (la aprobación no se atora)', async () => {
    const t = await cobrar(mes());
    await db.query('BEGIN');
    await db.query('SELECT 1 FROM tags WHERE id = $1 FOR UPDATE', [tag('10000003')]);
    let enCurso: Promise<{ status: number; body: { codigo?: string } }>;
    try {
      enCurso = Promise.resolve(pedir('caja.norte', t.id, { montoCentavos: 0 }));
      await esperarBloqueo(db);
    } finally {
      await db.query('COMMIT');
    }
    expect((await enCurso).status).toBe(201);
  });
});

/** El pago en línea que ya estaba abierto cuando se pidió la anulación (pregunta del coordinador): su dinero nunca se pierde. */
describe('pago en línea abierto con una anulación pendiente (spec 043)', () => {
  const f = openpayFalso();
  const p = piezas(f);
  let admin: Awaited<ReturnType<typeof entrar>>['api'];
  let caja: Awaited<ReturnType<typeof entrar>>['api'];
  beforeAll(async () => {
    await p.iniciar();
    const sesion = async (u: string) => {
      const s = await entrar(p.e.app, u);
      if (s.res.body.requiereElegirPrivada) await s.api.put(`${V}/sesion/privada`, { privadaId: p.e.ids.privadas.norte });
      return s.api;
    };
    [admin, caja] = [await sesion('admin.demo'), await sesion('caja.norte')];
  });
  afterAll(async () => {
    await p.e?.cerrar();
  });
  const tag = (n: string) => p.e.ids.tags[`norte:${n}`] as string;
  const cobrar = async (numero: string, desde: string, llave: string) => {
    const r = await caja.post(`${V}/tickets`, { metodo: 'efectivo', totalEsperadoCentavos: 9000, titularId: p.e.ids.titulares.maria, renglones: [{ tagId: tag(numero), esquema: 'mensual', desde, meses: 1 }] }).set('Idempotency-Key', llave);
    expect([r.status, r.body.codigo]).toEqual([201, undefined]);
    return r.body as { id: string; folio: number };
  };

  it('el pago se confirma y emite su ticket; la anulación pendiente queda atorada con 409 hasta anular antes el ticket en línea, que se devuelve por Openpay', async () => {
    // María paga en efectivo oct 2026 de 10000002; abre un pago en línea con lo que falta y, con él abierto, se pide anular lo de la caja.
    const ticket = await cobrar('10000002', '2026-10', 'pl-1');
    await p.liberarLimite();
    const abierto = await p.web().post(`${R}/pagos`, CUERPO_PAGAR).set('Idempotency-Key', 'pl-pago');
    expect(abierto.status).toBe(201);
    const s = await caja.post(`${V}/tickets/${ticket.id}/solicitar-anulacion`, { motivo: 'se cobró mal', devolucion: { montoCentavos: 9000, metodo: 'efectivo' } });
    expect([s.status, s.body.estado]).toEqual([201, 'pendiente']);
    // En el portal, el adeudo ya no ofrece ese TAG y dice por qué.
    const adeudo = (await p.web().get(`${R}/adeudo`)).body;
    expect(adeudo.conceptos.map((c: { numero: string }) => c.numero)).not.toContain('10000002');
    expect(adeudo.enRevision).toEqual([{ numero: '10000002', unidad: null, motivo: 'ANULACION_PENDIENTE' }]);

    const cargo = f.cobrar(abierto.body.id);
    expect((await p.webhook(p.evento(cargo.id, abierto.body.id))).status).toBe(200);
    const [enLinea] = await p.ticketsDe(abierto.body.id);
    expect([(await p.pago(abierto.body.id)).estado, !!enLinea]).toEqual(['aplicado', true]);
    const atorada = await admin.post(`${V}/solicitudes/${s.body.solicitudId}/aprobar`, {});
    expect([atorada.status, atorada.body.codigo, atorada.body.detalles.folioPosterior]).toEqual([409, 'ANULAR_POSTERIOR_PRIMERO', Number(enLinea.folio)]);
    // Un ticket en línea no lleva plazo ni pregunta por devolución: Openpay devuelve todo.
    const conDevolucion = await admin.post(`${V}/tickets/${enLinea.id}/solicitar-anulacion`, { motivo: 'x', devolucion: { montoCentavos: 1, metodo: 'efectivo' } });
    expect([conDevolucion.status, conDevolucion.body.codigo]).toEqual([422, 'DEVOLUCION_NO_APLICA']);
    await p.e.admin.query("UPDATE tickets SET creado_en = now() - interval '10 days' WHERE id = $1", [enLinea.id]);
    expect((await admin.post(`${V}/tickets/${enLinea.id}/solicitar-anulacion`, { motivo: 'se anula primero' })).body.estado).toBe('aprobada');
    expect((await p.pago(abierto.body.id)).estado).toBe('por_reembolsar');
    expect((await p.e.admin.query('SELECT conserva_cobro AS c FROM tickets WHERE id = $1', [enLinea.id])).rows[0].c).toBe(false);
    const ok = await admin.post(`${V}/solicitudes/${s.body.solicitudId}/aprobar`, {});
    expect([ok.status, ok.body.devolucionAprobada]).toEqual([200, { montoCentavos: 9000, metodo: 'efectivo' }]);
  });

  it('contracargo (diciembre en línea, enero y febrero en caja, contracargo el 20 de enero): los de caja que estorban se anulan aunque pasaron 48 h; los demás siguen vencidos', async () => {
    const cobro = await p.pagar('cc-pago');
    const cargo = f.cobrar(cobro);
    expect((await p.webhook(p.evento(cargo.id, cobro))).status).toBe(200);
    const [enLinea] = await p.ticketsDe(cobro);
    const enCaja = async (borrador: object, total: number, llave: string) => {
      const r = await caja.post(`${V}/tickets`, await conDesde(caja, { metodo: 'efectivo', totalEsperadoCentavos: total, ...borrador })).set('Idempotency-Key', llave);
      expect([r.status, r.body.codigo]).toEqual([201, undefined]);
      return r.body as { id: string; folio: number };
    };
    const mes = { titularId: p.e.ids.titulares.maria, renglones: [{ tagId: tag('10000001'), esquema: 'mensual', meses: 1 }] };
    const enero = await enCaja(mes, 9000, 'cc-enero');
    const febrero = await enCaja(mes, 9000, 'cc-febrero');
    const suelto = await enCaja({ titularId: p.e.ids.titulares.maria, renglones: [], extras: { portaTag: 1 } }, 3000, 'cc-suelto'); // posterior, pero no estorba
    await p.e.admin.query("UPDATE tickets SET creado_en = now() - interval '18 days' WHERE id = ANY ($1::uuid[])", [[enero.id, febrero.id, suelto.id]]);
    const anular = async (id: string, devolucion?: object) => {
      const r = await admin.post(`${V}/tickets/${id}/solicitar-anulacion`, { motivo: 'contracargo', ...(devolucion ? { devolucion } : {}) });
      return [r.status, r.body.codigo ?? r.body.estado];
    };
    const nada = { montoCentavos: 0 };
    const plazo = async (id: string) => (await caja.get(`${V}/tickets/${id}`)).body.plazoAnular;

    // Sin contracargo todos están vencidos, y el de línea no se puede anular por los posteriores.
    for (const t of [enero, febrero, suelto]) expect([await anular(t.id, nada), (await plazo(t.id)).vencido]).toEqual([[422, 'ANULACION_FUERA_DE_PLAZO'], true]);
    expect(await anular(enLinea.id)).toEqual([409, 'ANULAR_POSTERIOR_PRIMERO']);

    Object.assign(cargo, { estado: 'chargeback_accepted' });
    await p.soltarFreno(cobro);
    expect((await p.webhook(p.evento(cargo.id, cobro, 'chargeback.created'))).status).toBe(200);
    expect(await anular(suelto.id, nada)).toEqual([422, 'ANULACION_FUERA_DE_PLAZO']);
    expect([await plazo(enero.id), await plazo(febrero.id)]).toEqual([{ hasta: null, vencido: false }, { hasta: null, vencido: false }]);
    expect(await anular(enero.id, nada)).toEqual([409, 'ANULAR_POSTERIOR_PRIMERO']); // el orden no cambia
    // La cajera también lo puede pedir.
    const s = await caja.post(`${V}/tickets/${febrero.id}/solicitar-anulacion`, { motivo: 'contracargo', devolucion: nada });
    expect([s.status, (await admin.post(`${V}/solicitudes/${s.body.solicitudId}/aprobar`, {})).status]).toEqual([201, 200]);
    expect(await anular(enero.id, nada)).toEqual([201, 'aprobada']);
    expect(await anular(enLinea.id)).toEqual([201, 'aprobada']);
  });
});
