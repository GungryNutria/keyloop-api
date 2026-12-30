import { Client } from 'pg';
import { escenarioHttp, esperarBloqueo, conDesde } from './arnes';
import { conCajaInicial, contando } from './escenarios/corte';

/**
 * Spec 019, T-0 complementario: solicitud de suspensión con reembolso (PR-A). F1 al 2026-12-05 (D = 1, gracia 1, H = 2026-12,
 * mensual residente 9,000): María 10000001 pagado hasta 2026-11 y 10000002 hasta 2026-09; Ana 10000003 hasta 2026-12; José 10000004
 * hasta 2026-07. Los meses no usados son (H, P] (el mes en curso cuenta como usado). Las pruebas de cada bloque van en orden.
 */
const V = '/api/v1';

async function preparar() {
  const e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte']);
  const db = new Client({ connectionString: e.base.urlAdmin });
  await db.connect();
  let llave = 0;
  const tag = (n: string) => e.ids.tags[`norte:${n}`];
  const cobrar = async (borrador: object, total: number) => {
    const r = await e.api('caja.norte').post(`${V}/tickets`, await conDesde(e.api('caja.norte'), { metodo: 'efectivo', totalEsperadoCentavos: total, ...borrador })).set('Idempotency-Key', `ss-${++llave}`);
    expect([r.status, r.body.codigo]).toEqual([201, undefined]);
    return r.body as { id: string; folio: number };
  };
  const mensual = (titular: string, numero: string, meses: number) => cobrar({ titularId: titular, renglones: [{ tagId: tag(numero), esquema: 'mensual', meses }] }, 9_000 * meses);
  const solicitar = (u: string, id: string, motivo?: string, ruta = 'tags') => e.api(u).post(`${V}/${ruta}/${id}/solicitar-suspension`, { motivo });
  const aprobar = (u: string, id: string, cuerpo: object = {}) => e.api(u).post(`${V}/solicitudes/${id}/aprobar`, cuerpo);
  const reembolso = (montoCentavos: number, sugeridoCentavos: number, metodo?: string) => ({ reembolso: { montoCentavos, sugeridoCentavos, ...(metodo ? { metodo } : {}) } });
  const fila = async (numero: string) =>
    (await db.query("SELECT to_char(pagado_hasta, 'YYYY-MM') AS p, to_char(suspendido_desde, 'YYYY-MM') AS s FROM tags WHERE id = $1", [tag(numero)])).rows[0] as { p: string | null; s: string | null };
  const reembolsos = async () =>
    (await db.query('SELECT solicitud_id, tag_id, unidad_id, monto_centavos::int AS monto, sugerido_centavos::int AS sugerido, metodo, ticket_ids, solicitado_por, autorizo_por FROM reembolsos ORDER BY creado_en')).rows;
  const bitacora = async (id: string, acciones: string[]) =>
    (await db.query('SELECT accion, usuario_id, autorizo_id, despues, motivo FROM bitacora WHERE entidad_id = $1 AND accion = ANY ($2) ORDER BY id', [id, acciones])).rows as
      { accion: string; usuario_id: string; autorizo_id: string | null; despues: Record<string, unknown>; motivo: string }[];
  const frases = async (titular: string) => ((await e.api('super.norte').get(`${V}/titulares/${titular}/historial`)).body.items as { frase: string }[]).map((h) => h.frase);
  return { e, db, tag, cobrar, mensual, solicitar, aprobar, reembolso, fila, reembolsos, bitacora, frases };
}

describe('solicitud de suspensión con reembolso (spec 019, T-0 complementario: privada por TAG)', () => {
  let x: Awaited<ReturnType<typeof preparar>>;
  let caja = '';
  let supervisor = '';
  let t1: { id: string; folio: number };
  let t2: { id: string; folio: number };
  let solAna = '';
  let anulacionT2 = '';
  beforeAll(async () => {
    x = await preparar();
    caja = x.e.ids.usuarios['caja.norte'];
    supervisor = x.e.ids.usuarios['super.norte'];
  });
  afterAll(async () => {
    await x.db.end();
    await x.e.cerrar();
  });

  it('AC-2: el cajero la solicita con justificación (mismas reglas que suspender); responde el sugerido; una pendiente por TAG; aún no suspende', async () => {
    t1 = await x.mensual(x.e.ids.titulares.ana, '10000003', 4); // 2027-01..2027-04
    const sinMotivo = await x.solicitar('caja.norte', x.tag('10000003'), '  ');
    expect([sinMotivo.status, sinMotivo.body.codigo]).toEqual([422, 'MOTIVO_REQUERIDO']);
    const debe = await x.solicitar('caja.norte', x.tag('10000002'), 'x');
    expect([debe.status, debe.body.codigo]).toEqual([422, 'TIENE_ADEUDO']);
    const r = await x.solicitar('caja.norte', x.tag('10000003'), ' Se mudó a otra ciudad ');
    expect(r.status).toBe(201);
    solAna = r.body.solicitudId;
    expect(r.body.sugerido).toEqual({
      desde: '2027-01', hasta: '2027-04', meses: 4, mesesSinTicket: 0, centavos: 36_000, cajaCentavos: 36_000, enLineaCentavos: 0,
      desglose: [{ ticketId: t1.id, folio: t1.folio, en: expect.any(String), tipo: 'mensual', metodo: 'efectivo', retenido: false, motivoRetenido: null, desde: '2027-01', hasta: '2027-04', meses: 4, porMesCentavos: 9_000, subtotalCentavos: 36_000 }],
    });
    const otra = await x.solicitar('super.norte', x.tag('10000003'), 'otra');
    expect([otra.status, otra.body.codigo]).toEqual([409, 'SOLICITUD_PENDIENTE']);
    expect(await x.fila('10000003')).toEqual({ p: '2027-04', s: null });
    const sol = (await x.db.query('SELECT tipo, estado, tag_id, unidad_id, motivo, solicitada_por, registro_dinero_por FROM solicitudes WHERE id = $1', [solAna])).rows[0];
    expect(sol).toEqual({ tipo: 'suspension', estado: 'pendiente', tag_id: x.tag('10000003'), unidad_id: null, motivo: 'Se mudó a otra ciudad', solicitada_por: caja, registro_dinero_por: null });
    expect(await x.bitacora(x.tag('10000003'), ['solicitar_suspension'])).toEqual([
      { accion: 'solicitar_suspension', usuario_id: caja, autorizo_id: null, despues: { solicitudId: solAna }, motivo: 'Se mudó a otra ciudad' },
    ]);
    expect(await x.frases(x.e.ids.titulares.ana)).toContain('TAG 10000003: suspensión solicitada');
  });

  it('AC-2: la bandeja trae el TAG, el titular y el sugerido de ahora; el cajero ve la suya pero no la autoriza', async () => {
    const item = (await x.e.api('super.norte').get(`${V}/solicitudes?estado=pendiente`)).body.items.find((s: { id: string }) => s.id === solAna);
    const ana = (await x.db.query('SELECT nombre FROM titulares WHERE id = $1', [x.e.ids.titulares.ana])).rows[0].nombre;
    expect(item).toMatchObject({
      tipo: 'suspension', estado: 'pendiente', motivo: 'Se mudó a otra ciudad', tagNumero: '10000003', autorizable: true, reembolso: null,
      suspension: { objetivo: 'tag', tagId: x.tag('10000003'), tagNumero: '10000003', unidadId: null, titularId: x.e.ids.titulares.ana, titularNombre: ana, pagadoHasta: '2027-04', periodoEnCurso: '2026-12', sugerido: { centavos: 36_000, meses: 4 } },
    });
    const propia = (await x.e.api('caja.norte').get(`${V}/solicitudes`)).body.items.find((s: { id: string }) => s.id === solAna);
    expect(propia).toMatchObject({ autorizable: false, suspension: { sugerido: { centavos: 36_000 } } });
  });

  it('AC-3: suspender directo es 422 SUSPENDER_CON_SOLICITUD (TAG y casa); reanudar sigue directo', async () => {
    const r = await x.e.api('super.norte').post(`${V}/tags/${x.tag('10000003')}/estado`, { accion: 'suspender', motivo: 'x' });
    expect([r.status, r.body.codigo]).toEqual([422, 'SUSPENDER_CON_SOLICITUD']);
    const casa = (await x.db.query("SELECT id FROM unidades WHERE clave = 'UNO-A-101'")).rows[0].id;
    const c = await x.e.api('admin.demo').post(`${V}/unidades/${casa}/estado`, { accion: 'suspender', motivo: 'x' });
    expect([c.status, c.body.codigo]).toEqual([422, 'SUSPENDER_CON_SOLICITUD']);
    expect(await x.fila('10000003')).toEqual({ p: '2027-04', s: null });
  });

  it('AC-4 y AC-9: nadie aprueba lo que pidió (P1) y el cajero no aprueba; rechazar no cambia nada y libera el TAG', async () => {
    const r = await x.solicitar('super.norte', x.tag('10000001'), 'Pausa');
    expect([r.status, r.body.sugerido.centavos]).toEqual([201, 0]);
    const propia = await x.aprobar('super.norte', r.body.solicitudId);
    expect([propia.status, propia.body.codigo]).toEqual([422, 'AUTORIZADOR_INVALIDO']);
    expect((await x.aprobar('caja.norte', r.body.solicitudId)).status).toBe(403);
    const rechazada = await x.e.api('admin.demo').post(`${V}/solicitudes/${r.body.solicitudId}/rechazar`, { motivo: 'No procede' });
    expect([rechazada.status, rechazada.body.estado, rechazada.body.suspension?.sugerido, rechazada.body.reembolso]).toEqual([200, 'rechazada', null, null]);
    expect(await x.fila('10000001')).toEqual({ p: '2026-11', s: null });
    expect(await x.bitacora(x.tag('10000001'), ['suspender'])).toEqual([]);
    // Review PR #72 (N3): el rechazo también queda en el TAG, con quien pidió y quien rechazó, y sale en el historial.
    expect(await x.bitacora(x.tag('10000001'), ['rechazar_suspension'])).toEqual([
      { accion: 'rechazar_suspension', usuario_id: supervisor, autorizo_id: x.e.ids.usuarios['admin.demo'], despues: { solicitudId: r.body.solicitudId }, motivo: 'No procede' },
    ]);
    expect(await x.frases(x.e.ids.titulares.maria)).toContain('TAG 10000001: solicitud de suspensión rechazada');
    // discriminante: ya sin pendiente, se puede volver a pedir
    expect((await x.solicitar('caja.norte', x.tag('10000001'), 'Ahora sí')).status).toBe(201);
  });

  it('AC-5: con sugerido > 0 hay que decidir (REEMBOLSO_REQUERIDO); tope en el sugerido (REEMBOLSO_EXCEDE); método obligatorio; no escribe nada', async () => {
    const sin = await x.aprobar('super.norte', solAna);
    expect([sin.status, sin.body.codigo, sin.body.detalles]).toEqual([422, 'REEMBOLSO_REQUERIDO', { sugeridoCentavos: 36_000, cajaCentavos: 36_000, enLineaCentavos: 0 }]);
    const excede = await x.aprobar('super.norte', solAna, x.reembolso(36_001, 36_000, 'efectivo'));
    expect([excede.status, excede.body.codigo, excede.body.detalles]).toEqual([422, 'REEMBOLSO_EXCEDE', { maximoCentavos: 36_000 }]);
    const sinMetodo = await x.aprobar('super.norte', solAna, x.reembolso(1_000, 36_000));
    expect([sinMetodo.status, sinMetodo.body.codigo]).toEqual([422, 'METODO_REQUERIDO']);
    expect((await x.aprobar('super.norte', solAna, x.reembolso(1_000, 36_000, 'tarjeta'))).status).toBe(400);
    expect(await x.fila('10000003')).toEqual({ p: '2027-04', s: null });
    expect(await x.reembolsos()).toEqual([]);
  });

  it('AC-5: si el sugerido cambió mientras revisaba (se cobró otro mes), 409 SUGERIDO_CAMBIO con el nuevo', async () => {
    t2 = await x.mensual(x.e.ids.titulares.ana, '10000003', 1); // 2027-05
    anulacionT2 = (await x.e.api('caja.norte').post(`${V}/tickets/${t2.id}/solicitar-anulacion`, { motivo: 'Cobro duplicado', devolucion: { montoCentavos: 0 } })).body.solicitudId;
    const r = await x.aprobar('super.norte', solAna, x.reembolso(36_000, 36_000, 'efectivo'));
    expect([r.status, r.body.codigo, r.body.detalles]).toEqual([409, 'SUGERIDO_CAMBIO', { sugeridoCentavos: 45_000, declaradoCentavos: 36_000 }]);
    expect(await x.reembolsos()).toEqual([]);
  });

  it('AC-5: aprobar con reembolso suspende hoy (pagado hasta intacto) y registra el reembolso, con bitácora y frases de quien pidió y quien autorizó', async () => {
    const r = await x.aprobar('super.norte', solAna, x.reembolso(40_000, 45_000, 'efectivo'));
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      estado: 'aprobada', resueltaPor: { id: supervisor }, suspension: { objetivo: 'tag', pagadoHasta: '2027-05', sugerido: null },
      reembolso: { montoCentavos: 40_000, sugeridoCentavos: 45_000, metodo: 'efectivo', desde: '2027-01', hasta: '2027-05', meses: 5 },
    });
    expect([...r.body.reembolso.ticketIds].sort()).toEqual([t1.id, t2.id].sort());
    expect(await x.fila('10000003')).toEqual({ p: '2027-05', s: '2026-12' });
    expect(await x.reembolsos()).toEqual([{
      solicitud_id: solAna, tag_id: x.tag('10000003'), unidad_id: null, monto: 40_000, sugerido: 45_000, metodo: 'efectivo', ticket_ids: [t1.id, t2.id], solicitado_por: caja, autorizo_por: supervisor,
    }]);
    const b = await x.bitacora(x.tag('10000003'), ['reembolsar', 'suspender']);
    expect(b.map((y) => [y.accion, y.usuario_id, y.autorizo_id, y.motivo])).toEqual([
      ['reembolsar', caja, supervisor, 'Se mudó a otra ciudad'], ['suspender', caja, supervisor, 'Se mudó a otra ciudad'],
    ]);
    expect(b[0].despues).toMatchObject({ montoCentavos: 40_000, metodo: 'efectivo', sugeridoCentavos: 45_000, desde: '2027-01', hasta: '2027-05', meses: 5, concepto: 'Suspensión del TAG 10000003' });
    expect(await x.frases(x.e.ids.titulares.ana)).toEqual(expect.arrayContaining(['TAG 10000003: reembolso de $400.00 en efectivo', 'TAG 10000003: suspendido']));
    // otra vez: ya está resuelta
    expect((await x.aprobar('admin.demo', solAna, x.reembolso(1, 45_000, 'efectivo'))).body.codigo).toBe('SOLICITUD_RESUELTA');
  });

  it('AC-8: un ticket incluido en un reembolso no se anula: 409 TICKET_CON_REEMBOLSO al solicitar y al aprobar una anulación que ya estaba pendiente', async () => {
    const pedir = await x.e.api('caja.norte').post(`${V}/tickets/${t1.id}/solicitar-anulacion`, { motivo: 'x', devolucion: { montoCentavos: 0 } });
    expect([pedir.status, pedir.body.codigo]).toEqual([409, 'TICKET_CON_REEMBOLSO']);
    // `reembolso` solo aplica a una suspensión
    const otroTipo = await x.aprobar('super.norte', anulacionT2, x.reembolso(1, 1, 'efectivo'));
    expect([otroTipo.status, otroTipo.body.campos?.[0]?.campo]).toEqual([400, 'reembolso']);
    const aprobar = await x.aprobar('super.norte', anulacionT2);
    expect([aprobar.status, aprobar.body.codigo]).toEqual([409, 'TICKET_CON_REEMBOLSO']);
    expect((await x.db.query('SELECT estado FROM tickets WHERE id = $1', [t2.id])).rows[0].estado).toBe('vigente');
    expect(await x.fila('10000003')).toEqual({ p: '2027-05', s: '2026-12' });
  });

  it('AC-5: negar el reembolso = aprobar con monto 0: suspende y no registra dinero', async () => {
    await x.mensual(x.e.ids.titulares.maria, '10000001', 2); // 2026-12..2027-01: sugerido = 2027-01
    const sol = (await x.db.query("SELECT id FROM solicitudes WHERE tipo = 'suspension' AND estado = 'pendiente' AND tag_id = $1", [x.tag('10000001')])).rows[0].id;
    const r = await x.aprobar('super.norte', sol, x.reembolso(0, 9_000));
    expect([r.status, r.body.estado, r.body.reembolso]).toEqual([200, 'aprobada', null]);
    expect(await x.fila('10000001')).toEqual({ p: '2027-01', s: '2026-12' });
    expect(await x.reembolsos()).toHaveLength(1);
    expect(await x.bitacora(x.tag('10000001'), ['reembolsar'])).toEqual([]);
  });

  /**
   * Review PR #72 (B1): un reembolso que se confirma mientras la anulación espera el candado del TAG. La anulación revisa antes de los
   * candados (aún no hay reembolso) y vuelve a revisar después de bloquear el TAG: con la segunda revisión responde 409, no anula.
   */
  it('AC-8 (carrera): la anulación que esperaba el TAG ve el reembolso que se confirmó mientras tanto y responde 409 TICKET_CON_REEMBOLSO', async () => {
    const t = await x.mensual(x.e.ids.titulares.maria, '10000002', 6); // 2026-10..2027-03
    const anulacion = (await x.e.api('caja.norte').post(`${V}/tickets/${t.id}/solicitar-anulacion`, { motivo: 'Cobro duplicado', devolucion: { montoCentavos: 0 } })).body.solicitudId as string;
    expect(anulacion).toEqual(expect.any(String));
    const tx = new Client({ connectionString: x.e.base.urlAdmin });
    await tx.connect();
    try {
      await tx.query('BEGIN');
      await tx.query('SELECT id FROM tags WHERE id = $1 FOR UPDATE', [x.tag('10000002')]); // lo que toma la aprobación de la suspensión
      const pendiente = x.aprobar('super.norte', anulacion).then((r) => r);
      await esperarBloqueo(x.db);
      const empresa = x.e.ids.empresas.innovaccess;
      const norte = x.e.ids.privadas.norte;
      const [{ id: sol }] = (await tx.query(
        "INSERT INTO solicitudes (empresa_id, privada_id, tipo, tag_id, motivo, solicitada_por) VALUES ($1, $2, 'suspension', $3, 'Se va', $4) RETURNING id",
        [empresa, norte, x.tag('10000002'), caja],
      )).rows;
      await tx.query(
        `INSERT INTO reembolsos (empresa_id, privada_id, solicitud_id, tag_id, monto_centavos, sugerido_centavos, metodo, ticket_ids, desde_mes, hasta_mes, meses, solicitado_por, autorizo_por)
         VALUES ($1, $2, $3, $4, 27000, 27000, 'efectivo', ARRAY[$5]::uuid[], '2027-01-01', '2027-03-01', 3, $6, $7)`,
        [empresa, norte, sol, x.tag('10000002'), t.id, caja, x.e.ids.usuarios['admin.demo']],
      );
      await tx.query('COMMIT');
      const r = await pendiente;
      expect([r.status, r.body.codigo]).toEqual([409, 'TICKET_CON_REEMBOLSO']);
      expect((await x.db.query('SELECT estado FROM tickets WHERE id = $1', [t.id])).rows[0].estado).toBe('vigente');
      expect((await x.db.query('SELECT estado FROM solicitudes WHERE id = $1', [anulacion])).rows[0].estado).toBe('pendiente');
      expect(await x.fila('10000002')).toEqual({ p: '2027-03', s: null });
    } finally {
      await tx.end();
    }
  });

  it('AC-7: con la caja de hoy cerrada, aprobar con reembolso es 409 DIA_CERRADO y no escribe; sin reembolso sí se aprueba', async () => {
    await x.mensual(x.e.ids.titulares.jose, '10000004', 6); // 2026-08..2027-01
    const sol = (await x.solicitar('caja.norte', x.tag('10000004'), 'Viaje')).body;
    expect(sol.sugerido.centavos).toBe(9_000);
    const norte = x.e.ids.privadas.norte;
    const hoy = (await x.db.query('SELECT ((now() AT TIME ZONE zona_horaria)::date)::text AS d FROM privadas WHERE id = $1', [norte])).rows[0].d;
    await x.db.query(
      `INSERT INTO cierres_caja (empresa_id, privada_id, fecha, saldo_inicial_centavos, efectivo_cobrado_centavos, gastos_efectivo_centavos, esperado_centavos,
         contado_centavos, diferencia_centavos, retiro_banco_centavos, saldo_calculado_centavos, saldo_a_continuar_centavos, cerrado_por, resumen)
       VALUES ($1, $2, $3, 0, 0, 0, 0, 0, 0, 0, 0, 0, $4, '{"version": 1, "tickets": [], "gastos": []}')`,
      [x.e.ids.empresas.innovaccess, norte, hoy, x.e.ids.usuarios['admin.demo']],
    );
    const r = await x.aprobar('super.norte', sol.solicitudId, x.reembolso(9_000, 9_000, 'transferencia'));
    expect([r.status, r.body.codigo, r.body.detalles]).toEqual([409, 'DIA_CERRADO', { dia: hoy }]);
    expect(await x.fila('10000004')).toEqual({ p: '2027-01', s: null });
    expect(await x.reembolsos()).toHaveLength(2); // el de Ana y el de la carrera; este no se escribió
    const ok = await x.aprobar('super.norte', sol.solicitudId, x.reembolso(0, 9_000));
    expect([ok.status, ok.body.estado]).toEqual([200, 'aprobada']);
    expect(await x.fila('10000004')).toEqual({ p: '2027-01', s: '2026-12' });
  });
});

describe('solicitud de suspensión de una casa (spec 019, T-0 complementario: privada por casa)', () => {
  let x: Awaited<ReturnType<typeof preparar>>;
  let casa = '';
  beforeAll(async () => {
    x = await preparar();
    const t = await x.e.api('admin.demo').post(`${V}/tarifas`, {
      mensualResidente: 9000, mensualProveedor: 11500, mensualPersonalEspecial: 0, cicloEscolar: 20000, nuevoTag: 20000, reposicion: 15000, portaTag: 3000,
      ivaBp: 1600, mensualUnidad: 25000,
    });
    expect(t.status).toBe(201);
    expect((await x.e.api('admin.demo').patch(`${V}/configuracion`, { modalidadCobro: 'por_unidad' })).status).toBe(200);
    casa = (await x.db.query("SELECT id FROM unidades WHERE clave = 'UNO-A-101'")).rows[0].id;
  });
  afterAll(async () => {
    await x.db.end();
    await x.e.cerrar();
  });

  it('AC-11: un TAG cubierto se pide en la casa (SUSPENDER_POR_CASA); la casa da el sugerido de sus cuotas', async () => {
    const porTag = await x.solicitar('caja.norte', x.tag('10000001'), 'x');
    expect([porTag.status, porTag.body.codigo, porTag.body.detalles]).toEqual([422, 'SUSPENDER_POR_CASA', { unidadId: casa }]);
    const cuota = await x.cobrar({ titularId: x.e.ids.titulares.maria, renglones: [], cuotaCasa: { meses: 3 } }, 75_000); // 2026-12..2027-02
    const r = await x.solicitar('caja.norte', casa, 'Casa en venta', 'unidades');
    expect(r.status).toBe(201);
    expect(r.body.sugerido).toMatchObject({ desde: '2027-01', hasta: '2027-02', meses: 2, centavos: 50_000, desglose: [{ ticketId: cuota.id, tipo: 'cuota_unidad', meses: 2, porMesCentavos: 25_000 }] });
    const item = (await x.e.api('super.norte').get(`${V}/solicitudes?estado=pendiente`)).body.items.find((s: { id: string }) => s.id === r.body.solicitudId);
    expect(item).toMatchObject({ tipo: 'suspension', tagId: null, suspension: { objetivo: 'casa', unidadId: casa, unidadClave: 'UNO-A-101', titularId: null, pagadoHasta: '2027-02', sugerido: { centavos: 50_000 } } });
    expect((await x.bitacora(x.tag('10000001'), ['solicitar_suspension']))[0].despues).toEqual({ solicitudId: r.body.solicitudId, unidadId: casa, clave: 'UNO-A-101' });
    expect(await x.frases(x.e.ids.titulares.maria)).toContain('TAG 10000001: suspensión solicitada (casa UNO-A-101)');
  });

  it('AC-11: aprobar la casa con reembolso por transferencia: la casa y sus TAGs se suspenden; el reembolso queda en la casa y en el historial de cada TAG', async () => {
    const sol = (await x.db.query("SELECT id FROM solicitudes WHERE tipo = 'suspension' AND unidad_id = $1", [casa])).rows[0].id;
    const r = await x.aprobar('super.norte', sol, x.reembolso(50_000, 50_000, 'transferencia'));
    expect([r.status, r.body.reembolso?.montoCentavos, r.body.reembolso?.metodo]).toEqual([200, 50_000, 'transferencia']);
    expect((await x.db.query("SELECT to_char(suspendida_desde, 'YYYY-MM') AS s, to_char(pagado_hasta, 'YYYY-MM') AS p FROM unidades WHERE id = $1", [casa])).rows[0]).toEqual({ s: '2026-12', p: '2027-02' });
    expect([(await x.fila('10000001')).s, (await x.fila('10000002')).s]).toEqual(['2026-12', '2026-12']);
    expect(await x.reembolsos()).toMatchObject([{ solicitud_id: sol, tag_id: null, unidad_id: casa, monto: 50_000, metodo: 'transferencia' }]);
    expect((await x.bitacora(casa, ['reembolsar', 'suspender'])).map((b) => b.accion)).toEqual(['reembolsar', 'suspender']);
    expect(await x.frases(x.e.ids.titulares.maria)).toEqual(expect.arrayContaining([
      'TAG 10000001: reembolso de $500.00 en transferencia (casa UNO-A-101)', 'TAG 10000002: reembolso de $500.00 en transferencia (casa UNO-A-101)', 'TAG 10000001: suspendido (casa UNO-A-101)',
    ]));
  });
});

describe('reembolsos en el cierre de caja (spec 019, T-0 complementario + spec 011)', () => {
  let x: Awaited<ReturnType<typeof preparar>>;
  const TZ = 'America/Mexico_City';
  const folios: number[] = [];
  /** Mueve un ticket y el reembolso de su solicitud a una hora local (para fijar el día del corte). */
  const mover = async (ticket: string, solicitud: string, local: string) => {
    await x.db.query('UPDATE tickets SET creado_en = ($2::timestamp AT TIME ZONE $3) WHERE id = $1', [ticket, local, TZ]);
    await x.db.query("UPDATE reembolsos SET creado_en = ($2::timestamp AT TIME ZONE $3) + interval '1 minute' WHERE solicitud_id = $1", [solicitud, local, TZ]);
  };
  const suspenderConReembolso = async (titular: string, numero: string, meses: number, monto: number, metodo: string, local: string) => {
    const t = await x.mensual(titular, numero, meses);
    folios.push(t.folio);
    const s = (await x.solicitar('caja.norte', x.tag(numero), 'Se va')).body;
    const a = await x.aprobar('super.norte', s.solicitudId, x.reembolso(monto, s.sugerido.centavos, metodo));
    expect(a.status).toBe(200);
    await mover(t.id, s.solicitudId, local);
  };
  const dia = (fecha: string) => x.e.api('super.norte').get(`${V}/cierres/dia?fecha=${fecha}`);

  beforeAll(async () => {
    x = await preparar();
    await x.db.query('UPDATE privadas SET zona_horaria = $1 WHERE id = $2', [TZ, x.e.ids.privadas.norte]);
    await suspenderConReembolso(x.e.ids.titulares.ana, '10000003', 4, 30_000, 'efectivo', '2026-11-20 10:00'); // sugerido 36,000
    await suspenderConReembolso(x.e.ids.titulares.maria, '10000001', 3, 18_000, 'transferencia', '2026-11-20 11:00'); // sugerido 18,000
    await suspenderConReembolso(x.e.ids.titulares.jose, '10000004', 6, 9_000, 'efectivo', '2026-11-22 12:00'); // sugerido 9,000
  });
  afterAll(async () => {
    await x.db.end();
    await x.e.cerrar();
  });

  it('AC-6: el corte del día lista los reembolsos (efectivo y transferencia) y solo el efectivo resta del esperado', async () => {
    const r = await dia('2026-11-20');
    expect(r.body).toMatchObject({ estado: 'abierto', efectivoCobradoCentavos: 63_000, reembolsosEfectivoCentavos: 30_000 });
    const ana = (await x.db.query('SELECT nombre FROM titulares WHERE id = $1', [x.e.ids.titulares.ana])).rows[0].nombre;
    expect(r.body.reembolsos.map((y: Record<string, unknown>) => [y.hora, y.concepto, y.titularNombre, y.metodo, y.montoCentavos, y.ticketFolios, (y.autorizoPor as { id: string }).id])).toEqual([
      ['10:01', 'Suspensión del TAG 10000003', ana, 'efectivo', 30_000, [folios[0]], x.e.ids.usuarios['super.norte']],
      ['11:01', 'Suspensión del TAG 10000001', 'María Ejemplo', 'transferencia', 18_000, [folios[1]], x.e.ids.usuarios['super.norte']],
    ]);
  });

  it('AC-6: al cerrar, esperado = saldo + efectivo − gastos − reembolsos en efectivo; snapshot v2 con los reembolsos', async () => {
    const base = contando(await conCajaInicial(x.db, x.e.ids.privadas.norte, { fecha: '2026-11-20', saldoInicialCentavos: 10_000, contadoCentavos: 43_000, retiroBancoCentavos: 0 }));
    // discriminante: sin restar el reembolso, el esperado no cuadra
    const sinRestar = await x.e.api('admin.demo').post(`${V}/cierres`, { ...base, esperadoCentavos: 73_000 });
    expect([sinRestar.status, sinRestar.body.codigo, sinRestar.body.detalles]).toEqual([409, 'CIFRAS_CAMBIARON', { esperadoCentavos: 43_000, declaradoCentavos: 73_000 }]);
    const ok = await x.e.api('admin.demo').post(`${V}/cierres`, { ...base, esperadoCentavos: 43_000 });
    expect([ok.status, ok.body.estado, ok.body.esperadoCentavos, ok.body.reembolsosEfectivoCentavos, ok.body.reembolsos.length]).toEqual([201, 'cerrado', 43_000, 30_000, 2]);
    const f = (await x.db.query("SELECT * FROM cierres_caja WHERE privada_id = $1 AND fecha = '2026-11-20'", [x.e.ids.privadas.norte])).rows[0];
    expect([Number(f.reembolsos_efectivo_centavos), Number(f.esperado_centavos), Number(f.saldo_a_continuar_centavos), f.resumen.version, f.resumen.cifras.reembolsosEfectivo]).toEqual([30_000, 43_000, 43_000, 2, 30_000]);
    expect(f.resumen.reembolsos.map((y: { metodo: string; montoCentavos: number; concepto: string }) => [y.metodo, y.montoCentavos, y.concepto])).toEqual([
      ['efectivo', 30_000, 'Suspensión del TAG 10000003'], ['transferencia', 18_000, 'Suspensión del TAG 10000001'],
    ]);
  });

  it('AC-6: el arrastre de un día sin cerrar resta sus reembolsos en efectivo', async () => {
    const r = await dia('2026-11-23');
    expect(r.body.saldoInicial).toEqual({
      centavos: 43_000 + 54_000 - 9_000, origen: 'arrastre', desdeCierre: '2026-11-20',
      diasSinCerrar: [{ fecha: '2026-11-22', efectivoCentavos: 54_000, gastosCentavos: 0, reembolsosCentavos: 9_000, netoCentavos: 45_000 }],
    });
  });
});
