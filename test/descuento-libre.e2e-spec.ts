import { Client } from 'pg';
import { entrar, escenarioHttp, textoPdf, conDesde } from './arnes';

/**
 * Spec 006: descuento libre en el cobro (AC-2, AC-3, AC-7, AC-8; B-1 a B-7). El cobro con descuento siempre deja una
 * solicitud `descuento_libre` pendiente; aprobarla o rechazarla no cambia el ticket.
 */
describe('descuento libre en el cobro (spec 006: AC-2, AC-3, AC-7, AC-8)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  let super2: Awaited<ReturnType<typeof entrar>>['api'];
  const V = '/api/v1';
  let llave = 0;
  const tag = (n: string) => e.ids.tags[`norte:${n}`];
  const motivo = 'cliente frecuente';

  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte']);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
    // Un segundo supervisor, para la regla "lo cobrado por un supervisor lo autoriza un administrador".
    const alta = await e.api('admin.demo').post(`${V}/usuarios`, { usuario: 'super2.norte', nombre: 'Super Dos', rol: 'supervisor', privadaIds: [e.ids.privadas.norte], contrasena: 'demo-f1-no-real-9' });
    expect(alta.status).toBe(201);
    const s = await entrar(e.app, 'super2.norte', 'demo-f1-no-real-9');
    if (s.res.body.requiereElegirPrivada) await s.api.put(`${V}/sesion/privada`, { privadaId: e.ids.privadas.norte });
    super2 = s.api;
  });
  afterAll(async () => {
    await db.end();
    await e.cerrar();
  });

  const api = (u: string) => (u === 'super2.norte' ? super2 : e.api(u));
  const previa = (u: string, borrador: object) => api(u).post(`${V}/cobro/vista-previa`, { metodo: 'efectivo', ...borrador });
  const ticket = async (u: string, borrador: object, total: number, key = `dl-${++llave}`) =>
    api(u).post(`${V}/tickets`, await conDesde(api(u), { metodo: 'efectivo', totalEsperadoCentavos: total, ...borrador })).set('Idempotency-Key', key);
  const aprobar = (u: string, id: string) => api(u).post(`${V}/solicitudes/${id}/aprobar`, {});
  const rechazar = (u: string, id: string, m = 'no procede') => api(u).post(`${V}/solicitudes/${id}/rechazar`, { motivo: m });
  const conteo = async () => (await db.query("SELECT (SELECT count(*) FROM tickets)::int AS tickets, (SELECT count(*) FROM solicitudes WHERE tipo = 'descuento_libre')::int AS solicitudes")).rows[0];
  /** Lo que la aprobación o el rechazo no deben tocar: total, estado y pagado hasta de sus TAGs. */
  const foto = async (ticketId: string) =>
    (await db.query(
      `SELECT t.total_centavos::int AS total, t.estado, t.descuento_centavos::int AS descuento,
              (SELECT array_agg(g.numero || '=' || g.pagado_hasta::text ORDER BY g.numero) FROM tags g JOIN ticket_renglones r ON r.tag_id = g.id WHERE r.ticket_id = t.id) AS tags
       FROM tickets t WHERE t.id = $1`,
      [ticketId],
    )).rows[0];

  let sinDescuentoId: string;
  const cobros: Record<'caja' | 'super' | 'admin', { id: string; solicitudDescuentoId: string }> = {} as never;

  it('AC-2: cajero, supervisor y administrador cobran con descuento: 201 y una solicitud por ticket con el monto del descuento (pendiente; la del administrador, aprobada)', async () => {
    const antes = await conteo();
    const porTag = { titularId: e.ids.titulares.maria, renglones: [{ tagId: tag('10000001'), esquema: 'mensual', meses: 1 }, { tagId: tag('10000002'), esquema: 'mensual', meses: 3 }] };
    const descuentoTags = { alcance: 'tags', tags: [{ tagId: tag('10000001'), montoCentavos: 1000 }, { tagId: tag('10000002'), montoCentavos: 2000 }], motivo };
    const p = await previa('caja.norte', { ...porTag, descuento: descuentoTags });
    expect([p.status, p.body.descuentoCentavos, p.body.totalCentavos]).toEqual([200, 3000, 33000]);
    expect(await conteo()).toEqual(antes); // la vista previa no escribe

    const caja = await ticket('caja.norte', { ...porTag, descuento: descuentoTags }, 33000);
    const sup = await ticket('super.norte', { titularId: e.ids.titulares.jardines, renglones: [{ tagId: tag('10000010'), esquema: 'mensual', meses: 1 }], descuento: { alcance: 'total', montoCentavos: 1500, motivo } }, 10000);
    const adm = await ticket('admin.demo', { titularId: e.ids.titulares.ana, renglones: [{ tagId: tag('10000003'), esquema: 'mensual', meses: 1 }], descuento: { alcance: 'total', montoCentavos: 500, motivo: `  ${motivo}  ` } }, 8500);
    for (const [r, total, descuento] of [[caja, 33000, 3000], [sup, 10000, 1500], [adm, 8500, 500]] as const) {
      expect([r.status, r.body.totalCentavos, r.body.descuentoCentavos, typeof r.body.solicitudDescuentoId]).toEqual([201, total, descuento, 'string']);
    }
    Object.assign(cobros, { caja: caja.body, super: sup.body, admin: adm.body });
    expect(caja.body.descuento).toEqual({ alcance: 'tags', motivo, tags: [{ tagId: tag('10000001'), numero: '10000001', montoCentavos: 1000 }, { tagId: tag('10000002'), numero: '10000002', montoCentavos: 2000 }] });
    expect((await e.api('admin.demo').get(`${V}/tickets/${adm.body.id}`)).body.descuento).toEqual({ alcance: 'total', motivo, tags: [] });

    const filas = (await db.query(
      `SELECT t.id, t.descuento_centavos::int AS descuento, t.descuento_id, t.descuento_motivo, t.descuento_detalle, t.cajero_id,
              count(s.id)::int AS solicitudes, min(s.monto_centavos)::int AS monto, min(s.estado) AS estado, min(s.solicitada_por::text) AS solicito,
              min(s.registro_dinero_por::text) AS cobro, min(s.id::text) AS solicitud_id
       FROM tickets t LEFT JOIN solicitudes s ON s.ticket_id = t.id AND s.tipo = 'descuento_libre'
       WHERE t.id = ANY ($1::uuid[]) GROUP BY t.id`,
      [[caja.body.id, sup.body.id, adm.body.id]],
    )).rows;
    expect(filas).toHaveLength(3);
    for (const f of filas) {
      // Spec 035: la del administrador nace aprobada; las de cajero y supervisor siguen pendientes.
      const estado = f.id === adm.body.id ? 'aprobada' : 'pendiente';
      expect([f.solicitudes, f.monto, f.estado, f.descuento_id, f.solicito, f.cobro]).toEqual([1, f.descuento, estado, null, f.cajero_id, f.cajero_id]);
    }
    expect([caja.body.solicitudDescuentoEstado, sup.body.solicitudDescuentoEstado, adm.body.solicitudDescuentoEstado]).toEqual(['pendiente', 'pendiente', 'aprobada']);
    const de = (id: string) => filas.find((f: { id: string }) => f.id === id);
    expect(de(caja.body.id).descuento_detalle).toEqual({ alcance: 'tags', tags: [{ tagId: tag('10000001'), centavos: 1000 }, { tagId: tag('10000002'), centavos: 2000 }] });
    expect([de(adm.body.id).descuento_detalle, de(adm.body.id).descuento_motivo, de(adm.body.id).solicitud_id]).toEqual([{ alcance: 'total' }, motivo, adm.body.solicitudDescuentoId]);
    const log = await e.api('super.norte').get(`${V}/bitacora?entidad=solicitud&entidadId=${caja.body.solicitudDescuentoId}`);
    expect(log.body.items[0]).toMatchObject({ accion: 'solicitar_descuento', usuarioId: e.ids.usuarios['caja.norte'], motivo, despues: { ticketId: caja.body.id, montoCentavos: 3000, alcance: 'tags' } });
    // Un cobro sin descuento no crea solicitud.
    const sin = await ticket('caja.norte', { titularId: e.ids.titulares.luis, renglones: [{ tagId: tag('10000020'), esquema: 'ciclo', vigenteHasta: '2028-07-31' }] }, 20000);
    expect([sin.status, sin.body.solicitudDescuentoId]).toEqual([201, null]);
    sinDescuentoId = sin.body.id;
  });

  it('AC-2 y R-3: pasarse del tope o no justificar es 422; TOTAL_CAMBIO no deja ticket ni solicitud', async () => {
    const jose = { titularId: e.ids.titulares.jose, renglones: [{ tagId: tag('10000004'), esquema: 'mensual', meses: 1 }] };
    const total = await previa('caja.norte', { ...jose, descuento: { alcance: 'total', montoCentavos: 9000, motivo } });
    expect([total.status, total.body.codigo, total.body.detalles]).toEqual([422, 'DESCUENTO_EXCEDE', { maximoCentavos: 8999 }]);
    const porTag = await previa('caja.norte', { ...jose, descuento: { alcance: 'tags', tags: [{ tagId: tag('10000004'), montoCentavos: 9001 }], motivo } });
    expect([porTag.status, porTag.body.codigo, porTag.body.detalles]).toEqual([422, 'DESCUENTO_EXCEDE', { tagId: tag('10000004'), maximoCentavos: 9000 }]);
    const ajeno = await previa('caja.norte', { ...jose, descuento: { alcance: 'tags', tags: [{ tagId: tag('10000003'), montoCentavos: 100 }], motivo } });
    expect([ajeno.status, ajeno.body.codigo]).toEqual([422, 'DESCUENTO_TAG_INVALIDO']);
    const sinMotivo = await previa('caja.norte', { ...jose, descuento: { alcance: 'total', montoCentavos: 100 } });
    expect([sinMotivo.status, sinMotivo.body.codigo]).toEqual([422, 'MOTIVO_REQUERIDO']);
    const largo = await previa('caja.norte', { ...jose, descuento: { alcance: 'total', montoCentavos: 100, motivo: 'x'.repeat(301) } });
    expect([largo.status, largo.body.codigo]).toEqual([400, 'VALIDACION']);

    const antes = await conteo();
    const cambio = await ticket('caja.norte', { ...jose, descuento: { alcance: 'total', montoCentavos: 1000, motivo } }, 9000);
    expect([cambio.status, cambio.body.codigo, cambio.body.detalles.vistaPrevia.totalCentavos]).toEqual([409, 'TOTAL_CAMBIO', 8000]);
    // La vista previa ya dijo DESCUENTO_EXCEDE: aquí el `desde` va a mano (10000004 sigue pagado hasta jul 2026).
    const excede = await ticket('caja.norte', { ...jose, renglones: [{ ...jose.renglones[0], desde: '2026-08' }], descuento: { alcance: 'total', montoCentavos: 9000, motivo } }, 1);
    expect([excede.status, excede.body.codigo]).toEqual([422, 'DESCUENTO_EXCEDE']);
    expect(await conteo()).toEqual(antes);
    expect((await db.query('SELECT pagado_hasta::text AS p FROM tags WHERE id = $1', [tag('10000004')])).rows[0].p).toBe('2026-07-01');
  });

  it('descuento por TAG sobre un TAG del alta: se refiere con `tagIndiceAlta`, los errores lo devuelven así (nunca `alta:<i>`) y se guarda con el id creado', async () => {
    const borrador = (tags: object[]) => ({
      titularId: e.ids.titulares.maria, alta: { tags: [{ numero: '10000071' }] }, renglones: [{ tagIndiceAlta: 0, esquema: 'mensual', meses: 1 }], extras: { nuevoTag: 1 },
      descuento: { alcance: 'tags', tags, motivo },
    }); // $90.00 del mes + $200.00 del TAG nuevo
    const antes = await conteo();
    const p = await previa('caja.norte', borrador([{ tagIndiceAlta: 0, montoCentavos: 9001 }]));
    expect([p.status, p.body.codigo, p.body.detalles]).toEqual([422, 'DESCUENTO_EXCEDE', { tagIndiceAlta: 0, maximoCentavos: 9000 }]);
    // En el cobro real el TAG ya tiene id (se revierte con el error): tampoco sale.
    const real = await ticket('caja.norte', borrador([{ tagIndiceAlta: 0, montoCentavos: 9001 }]), 1);
    expect([real.status, real.body.codigo, real.body.detalles]).toEqual([422, 'DESCUENTO_EXCEDE', { tagIndiceAlta: 0, maximoCentavos: 9000 }]);
    expect(JSON.stringify([p.body, real.body])).not.toContain('alta:');
    const fuera = await previa('caja.norte', borrador([{ tagIndiceAlta: 1, montoCentavos: 100 }]));
    expect([fuera.status, fuera.body.codigo, fuera.body.campos?.[0]?.campo]).toEqual([400, 'VALIDACION', 'descuento.tags.0.tagId']);
    expect(await conteo()).toEqual(antes);

    const ok = await ticket('caja.norte', borrador([{ tagIndiceAlta: 0, montoCentavos: 1000 }]), 28000);
    expect([ok.status, ok.body.totalCentavos, ok.body.descuentoCentavos]).toEqual([201, 28000, 1000]);
    const creado = ok.body.tagsCreados[0].tagId as string;
    expect(ok.body.descuento.tags).toEqual([{ tagId: creado, numero: '10000071', montoCentavos: 1000 }]);
    const detalle = (await db.query('SELECT descuento_detalle FROM tickets WHERE id = $1', [ok.body.id])).rows[0].descuento_detalle;
    expect(detalle).toEqual({ alcance: 'tags', tags: [{ tagId: creado, centavos: 1000 }] });
  });

  let joseTicket: { id: string; solicitudDescuentoId: string };

  it('AC-2 y B-5: la misma Idempotency-Key devuelve el mismo ticket con una sola solicitud; un segundo INSERT choca con el índice único', async () => {
    const borrador = { titularId: e.ids.titulares.jose, renglones: [{ tagId: tag('10000004'), esquema: 'mensual', meses: 1 }], descuento: { alcance: 'total', montoCentavos: 1000, motivo } };
    const a = await ticket('caja.norte', borrador, 8000, 'dl-misma');
    const b = await ticket('caja.norte', borrador, 8000, 'dl-misma');
    expect([a.status, b.status, b.body.id, b.body.solicitudDescuentoId]).toEqual([201, 201, a.body.id, a.body.solicitudDescuentoId]);
    joseTicket = a.body;
    const n = (await db.query("SELECT count(*)::int AS n FROM solicitudes WHERE ticket_id = $1 AND tipo = 'descuento_libre'", [a.body.id])).rows[0].n;
    expect(n).toBe(1);
    const otro = db.query(
      `INSERT INTO solicitudes (empresa_id, privada_id, tipo, estado, ticket_id, monto_centavos, motivo, solicitada_por, registro_dinero_por)
       SELECT empresa_id, privada_id, 'descuento_libre', 'pendiente', ticket_id, monto_centavos, 'otra', solicitada_por, registro_dinero_por FROM solicitudes WHERE id = $1`,
      [a.body.solicitudDescuentoId],
    );
    await expect(otro).rejects.toMatchObject({ code: '23505', constraint: 'solicitudes_descuento_libre_ticket_uq' });
  });

  it('AC-3: aprobar no cambia total, estado ni pagado hasta; el cajero no autoriza (403) y el administrador no tiene nada que aprobar de lo suyo (409)', async () => {
    const id = cobros.caja.solicitudDescuentoId;
    const antes = await foto(cobros.caja.id);
    const cajero = await aprobar('caja.norte', id);
    expect([cajero.status, cajero.body.codigo]).toEqual([403, 'SIN_PERMISO']);
    const pendiente = (await e.api('super.norte').get(`${V}/solicitudes?estado=pendiente`)).body.items.find((x: { id: string }) => x.id === id);
    expect(pendiente).toMatchObject({
      tipo: 'descuento_libre', montoCentavos: 3000, motivo, ticketEstado: 'vigente', autorizable: true, regresos: [],
      descuento: { alcance: 'tags', tags: [{ tagId: tag('10000001'), numero: '10000001', montoCentavos: 1000 }, { tagId: tag('10000002'), numero: '10000002', montoCentavos: 2000 }] },
    });
    const ok = await aprobar('super.norte', id);
    expect([ok.status, ok.body.id, ok.body.estado, ok.body.resueltaPor.nombre, ok.body.montoCentavos]).toEqual([200, id, 'aprobada', 'super.norte', 3000]);
    expect(await foto(cobros.caja.id)).toEqual(antes);
    expect(antes).toMatchObject({ total: 33000, estado: 'vigente', descuento: 3000, tags: ['10000001=2026-12-01', '10000002=2026-12-01'] });
    const log = await e.api('super.norte').get(`${V}/bitacora?entidad=solicitud&entidadId=${id}`);
    expect(log.body.items.map((x: { accion: string }) => x.accion)).toEqual(expect.arrayContaining(['solicitar_descuento', 'aprobar']));
    expect((await aprobar('admin.demo', id)).body.codigo).toBe('SOLICITUD_RESUELTA');

    // Spec 035: lo que cobró el administrador nace aprobado (no hay nada que aprobar ni que rechazar) y no cambia el ticket.
    const adm = cobros.admin.solicitudDescuentoId;
    const antesAdm = await foto(cobros.admin.id);
    for (const u of ['admin.demo', 'super.norte']) {
      const r = await aprobar(u, adm);
      expect([u, r.status, r.body.codigo]).toEqual([u, 409, 'SOLICITUD_RESUELTA']);
    }
    expect((await rechazar('super.norte', adm, 'sin autorización previa')).body.codigo).toBe('SOLICITUD_RESUELTA');
    expect(await foto(cobros.admin.id)).toEqual(antesAdm);
    expect((await e.api('admin.demo').get(`${V}/solicitudes?estado=aprobada`)).body.items.find((x: { id: string }) => x.id === adm)).toMatchObject({ autoaprobada: true });
  });

  it('AC-3 y B-7: lo cobrado por un supervisor no lo autoriza él ni otro supervisor (422): solo el administrador', async () => {
    const id = cobros.super.solicitudDescuentoId;
    const antes = await foto(cobros.super.id);
    for (const u of ['super.norte', 'super2.norte']) {
      const r = await aprobar(u, id);
      expect([u, r.status, r.body.codigo]).toEqual([u, 422, 'AUTORIZADOR_INVALIDO']);
    }
    const ok = await aprobar('admin.demo', id);
    expect([ok.status, ok.body.estado, ok.body.resueltaPor.nombre]).toEqual([200, 'aprobada', 'admin.demo']);
    expect(await foto(cobros.super.id)).toEqual(antes);
  });

  it('AC-3 y B-4: la solicitud pendiente no bloquea la anulación; sigue pendiente con el ticket anulado y aprobarla no lo revive', async () => {
    const pedida = await e.api('caja.norte').post(`${V}/tickets/${joseTicket.id}/solicitar-anulacion`, { motivo: 'cobro duplicado', devolucion: { montoCentavos: 0 } });
    expect(pedida.status).toBe(201);
    expect((await aprobar('super.norte', pedida.body.solicitudId)).status).toBe(200);
    expect((await db.query('SELECT pagado_hasta::text AS p FROM tags WHERE id = $1', [tag('10000004')])).rows[0].p).toBe('2026-07-01');
    const item = (await e.api('super.norte').get(`${V}/solicitudes?estado=pendiente`)).body.items.find((x: { id: string }) => x.id === joseTicket.solicitudDescuentoId);
    expect(item).toMatchObject({ tipo: 'descuento_libre', estado: 'pendiente', ticketEstado: 'anulado', montoCentavos: 1000, descuento: { alcance: 'total', tags: [] }, autorizable: true });
    const antes = await foto(joseTicket.id);
    const ok = await aprobar('super.norte', joseTicket.solicitudDescuentoId);
    expect([ok.status, ok.body.estado, ok.body.ticketEstado]).toEqual([200, 'aprobada', 'anulado']);
    expect(await foto(joseTicket.id)).toEqual(antes);
  });

  it('Spec 035: rechazar un descuento ya cobrado de un cajero (lo rechaza el supervisor, 200) no cambia el ticket: la misma foto antes y después', async () => {
    const t = await ticket('caja.norte', { titularId: e.ids.titulares.jose, renglones: [{ tagId: tag('10000004'), esquema: 'mensual', meses: 1 }], descuento: { alcance: 'total', montoCentavos: 500, motivo } }, 8500);
    expect([t.status, t.body.solicitudDescuentoEstado]).toEqual([201, 'pendiente']);
    const antes = await foto(t.body.id);
    expect(antes).toMatchObject({ total: 8500, descuento: 500 });
    const r = await rechazar('super.norte', t.body.solicitudDescuentoId, 'No autorizado');
    expect([r.status, r.body.estado, r.body.motivoRechazo]).toEqual([200, 'rechazada', 'No autorizado']);
    expect(await foto(t.body.id)).toEqual(antes);
  });

  it('AC-8 y B-1: un ticket viejo con descuento de catálogo conserva su descuento, su total y la línea "Descuento" del PDF', async () => {
    const t = { body: { id: sinDescuentoId } }; // el ciclo de Luis ($200.00), cobrado sin descuento en AC-2
    // Fixture como lo dejó el cobro con catálogo (antes de la spec 006): descuento_id del catálogo, sin detalle ni solicitud.
    await db.query(
      `UPDATE tickets SET descuento_id = (SELECT id FROM descuentos WHERE nombre = 'Demo 10 %' AND privada_id = $2), descuento_centavos = 2000,
              subtotal_centavos = 18000, base_iva_centavos = 18000, total_centavos = 18000 WHERE id = $1`,
      [t.body.id, e.ids.privadas.norte],
    );
    const d = (await e.api('caja.norte').get(`${V}/tickets/${t.body.id}`)).body;
    expect([d.descuentoCentavos, d.subtotalCentavos, d.totalCentavos, d.descuento]).toEqual([2000, 18000, 18000, null]);
    const pdf = await e.api('caja.norte').get(`${V}/tickets/${t.body.id}/pdf`).buffer(true).parse((res, cb) => {
      const trozos: Buffer[] = [];
      res.on('data', (c: Buffer) => trozos.push(c));
      res.on('end', () => cb(null, Buffer.concat(trozos)));
    });
    const texto = textoPdf(pdf.body as Buffer);
    expect(['Descuento', '-$20.00', '$180.00'].filter((x) => !texto.includes(x))).toEqual([]);
    expect((await db.query('SELECT count(*)::int AS n FROM solicitudes WHERE ticket_id = $1', [t.body.id])).rows[0].n).toBe(0);
    // El CHECK de la migración: un descuento libre (con detalle) no convive con un descuento de catálogo.
    await expect(db.query(`UPDATE tickets SET descuento_detalle = '{"alcance":"total"}', descuento_motivo = 'x' WHERE id = $1`, [t.body.id]))
      .rejects.toMatchObject({ code: '23514', constraint: 'tickets_descuento_libre_ck' });
  });

  it('AC-7: aprobar devuelve la solicitud correcta aunque haya más de 200 solicitudes más recientes', async () => {
    const t = await ticket('caja.norte', { titularId: e.ids.titulares.jardines, renglones: [{ tagId: tag('10000010'), esquema: 'mensual', meses: 1 }], descuento: { alcance: 'total', montoCentavos: 100, motivo } }, 11400);
    expect(t.status).toBe(201);
    await db.query(
      `INSERT INTO solicitudes (empresa_id, privada_id, tipo, estado, ticket_id, motivo, solicitada_por, registro_dinero_por, resuelta_por, resuelta_en, creado_en)
       SELECT empresa_id, privada_id, 'anulacion', 'rechazada', ticket_id, 'relleno', solicitada_por, registro_dinero_por, $2, now(), now() + make_interval(secs => g)
       FROM solicitudes, generate_series(1, 205) g WHERE id = $1`,
      [t.body.solicitudDescuentoId, e.ids.usuarios['admin.demo']],
    );
    const recientes = (await e.api('super.norte').get(`${V}/solicitudes?tamano=200`)).body.items as { id: string }[];
    expect(recientes.some((x) => x.id === t.body.solicitudDescuentoId)).toBe(false); // fuera de las 200 más recientes
    const ok = await aprobar('super.norte', t.body.solicitudDescuentoId);
    expect([ok.status, ok.body.id, ok.body.estado, ok.body.tipo, ok.body.montoCentavos]).toEqual([200, t.body.solicitudDescuentoId, 'aprobada', 'descuento_libre', 100]);
  });
});
