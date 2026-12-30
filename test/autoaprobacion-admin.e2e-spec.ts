import { Client } from 'pg';
import { crearDs, escenarioHttp, probar, conDesde } from './arnes';
import { conCajaInicial, contando, enPiezas } from './escenarios/corte';

/**
 * Spec 035, T-1: lo que solicita un administrador nace aprobado (AC-1 a AC-8; AC-9 en `migracion-autoaprobacion-admin`, lo pagado en
 * línea en `autoaprobacion-linea`). F1 al 2026-12-05 (H = 2026-12, mensual 9,000). Las pruebas van en orden: cada una parte del estado
 * que dejó la anterior. Datos sintéticos.
 */
const V = '/api/v1';

describe('aprobación automática del administrador (spec 035)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  let llave = 0;
  const tag = (n: string) => e.ids.tags[`norte:${n}`];
  const usuario = (u: string) => e.ids.usuarios[u];
  const cobrar = async (u: string, borrador: object, total: number, extra: object = {}, k = `aa-${++llave}`) => {
    const r = await e.api(u).post(`${V}/tickets`, await conDesde(e.api(u), { metodo: 'efectivo', totalEsperadoCentavos: total, ...borrador, ...extra })).set('Idempotency-Key', k);
    expect([r.status, r.body.codigo]).toEqual([201, undefined]);
    return r.body as { id: string; folio: number; solicitudDescuentoId: string | null; solicitudDescuentoEstado: string | null };
  };
  const mensual = (u: string, titular: string, numero: string, meses: number) =>
    cobrar(u, { titularId: titular, renglones: [{ tagId: tag(numero), esquema: 'mensual', meses }] }, 9_000 * meses);
  const anular = (u: string, id: string, motivo = 'Error de captura') => e.api(u).post(`${V}/tickets/${id}/solicitar-anulacion`, { motivo, devolucion: { montoCentavos: 0 } });
  const suspender = (u: string, ruta: string, id: string, cuerpo: object = { motivo: 'Se muda' }) => e.api(u).post(`${V}/${ruta}/${id}/solicitar-suspension`, cuerpo);
  const aprobar = (u: string, id: string, cuerpo: object = {}) => e.api(u).post(`${V}/solicitudes/${id}/aprobar`, cuerpo);
  const solicitud = async (id: string) =>
    (await db.query('SELECT tipo, estado, solicitada_por, resuelta_por, resuelta_en IS NOT NULL AS resuelta FROM solicitudes WHERE id = $1', [id])).rows[0] as
      { tipo: string; estado: string; solicitada_por: string; resuelta_por: string | null; resuelta: boolean };
  const conteos = async () =>
    (await db.query(
      `SELECT (SELECT count(*) FROM solicitudes)::int AS solicitudes, (SELECT count(*) FROM reembolsos)::int AS reembolsos,
              (SELECT count(*) FROM pagos_en_linea_devoluciones)::int AS devoluciones, (SELECT count(*) FROM bitacora)::int AS bitacora`,
    )).rows[0] as Record<string, number>;
  const bitacora = async (id: string) =>
    (await db.query("SELECT accion, usuario_id, autorizo_id, despues FROM bitacora WHERE entidad = 'solicitud' AND entidad_id = $1 ORDER BY id", [id])).rows as
      { accion: string; usuario_id: string; autorizo_id: string; despues: Record<string, unknown> }[];
  /** Lo que firma una aprobación automática: pidió y autorizó el mismo administrador, y la entrada `aprobar` lleva `automatica: true`. */
  const esAutomatica = async (id: string, solicitar: string | null) => {
    const log = await bitacora(id);
    // la suspensión deja su `solicitar_suspension` en el TAG o la casa, no en la solicitud
    expect(log.map((x) => x.accion)).toEqual(solicitar ? [solicitar, 'aprobar'] : ['aprobar']);
    expect(log[log.length - 1]).toMatchObject({ usuario_id: usuario('admin.demo'), autorizo_id: usuario('admin.demo'), despues: { estado: 'aprobada', automatica: true } });
  };
  const fila = async (numero: string) =>
    (await db.query("SELECT to_char(pagado_hasta, 'YYYY-MM') AS p, to_char(suspendido_desde, 'YYYY-MM') AS s, estado_admin FROM tags WHERE id = $1", [tag(numero)])).rows[0] as { p: string | null; s: string | null; estado_admin: string };
  /** Dos peticiones a la vez: ninguna da 500 (AC-5). */
  const juntas = async <T extends { status: number }>(...ps: Promise<T>[]) => {
    const rs = await Promise.all(ps);
    expect(rs.map((r) => r.status).filter((s) => s >= 500)).toEqual([]);
    return rs;
  };

  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte', 'caja2.norte']);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
  });
  afterAll(async () => {
    await db.end();
    await e.cerrar();
  });

  // --- AC-1: los cinco tipos vivos, en una sola llamada ---

  it('AC-1 anulación: el administrador anula en una llamada; la solicitud nace aprobada y resuelta por él; los TAGs regresan; la vista previa dice lo mismo', async () => {
    const t = await cobrar('caja.norte', { titularId: e.ids.titulares.maria, renglones: [{ tagId: tag('10000001'), esquema: 'mensual', meses: 1 }, { tagId: tag('10000002'), esquema: 'mensual', meses: 3 }] }, 36_000);
    const previa = await e.api('admin.demo').get(`${V}/tickets/${t.id}/regresos`);
    expect(previa.status).toBe(200);
    // Spec 036: la vista previa es de los tres roles (`ticket.anular`), para que la web muestre el efecto real.
    expect((await e.api('super.norte').get(`${V}/tickets/${t.id}/regresos`)).status).toBe(200);
    expect((await e.api('caja.norte').get(`${V}/tickets/${t.id}/regresos`)).status).toBe(200);
    const r = await anular('admin.demo', t.id);
    expect([r.status, r.body.estado]).toEqual([201, 'aprobada']);
    expect(r.body.regresos).toEqual(previa.body.regresos);
    expect(r.body.regresos.map((x: { numero: string; pagadoHasta: string }) => [x.numero, x.pagadoHasta])).toEqual([['10000001', '2026-11'], ['10000002', '2026-09']]);
    expect(await solicitud(r.body.solicitudId)).toEqual({ tipo: 'anulacion', estado: 'aprobada', solicitada_por: usuario('admin.demo'), resuelta_por: usuario('admin.demo'), resuelta: true });
    const ticket = (await e.api('admin.demo').get(`${V}/tickets/${t.id}`)).body;
    expect([ticket.estado, ticket.anuladoMotivo, ticket.anuladoPor.nombre, ticket.anuladoAutorizoPor.nombre]).toEqual(['anulado', 'Error de captura', 'admin.demo', 'admin.demo']);
    expect([(await fila('10000001')).p, (await fila('10000002')).p]).toEqual(['2026-11', '2026-09']);
    await esAutomatica(r.body.solicitudId, 'solicitar_anulacion');
    // El Historial la marca; la bandeja de pendientes ya no la tiene.
    const item = (await e.api('admin.demo').get(`${V}/solicitudes?estado=aprobada`)).body.items.find((x: { id: string }) => x.id === r.body.solicitudId);
    expect(item).toMatchObject({ autoaprobada: true, autorizable: false, ticketTotalCentavos: 36_000, ticketEstado: 'anulado' });
    // Un segundo intento tras perder la conexión nunca repite el efecto.
    const otra = await anular('admin.demo', t.id);
    expect([otra.status, otra.body.codigo]).toEqual([422, 'TICKET_NO_ANULABLE']);
  });

  it('GET /tickets/:id/regresos: 404, 422 si ya no está vigente, 409 con un posterior; no escribe nada', async () => {
    const uno = await mensual('caja.norte', e.ids.titulares.ana, '10000003', 1);
    const dos = await mensual('caja.norte', e.ids.titulares.ana, '10000003', 1);
    const antes = await conteos();
    expect((await e.api('admin.demo').get(`${V}/tickets/00000000-0000-4000-8000-000000000001/regresos`)).status).toBe(404);
    const posterior = await e.api('admin.demo').get(`${V}/tickets/${uno.id}/regresos`);
    expect([posterior.status, posterior.body.codigo, posterior.body.detalles.folioPosterior]).toEqual([409, 'ANULAR_POSTERIOR_PRIMERO', dos.folio]);
    // Con el posterior vigente el administrador tampoco anula el primero: nada queda a medias.
    const intento = await anular('admin.demo', uno.id);
    expect([intento.status, intento.body.codigo]).toEqual([409, 'ANULAR_POSTERIOR_PRIMERO']);
    expect(await conteos()).toEqual(antes);
    expect((await anular('admin.demo', dos.id)).body.estado).toBe('aprobada');
    expect((await anular('admin.demo', uno.id)).body.estado).toBe('aprobada');
    const anulado = await e.api('admin.demo').get(`${V}/tickets/${uno.id}/regresos`);
    expect([anulado.status, anulado.body.codigo]).toEqual([422, 'TICKET_NO_ANULABLE']);
  });

  it('AC-1 gasto: la cancelación del administrador nace aprobada y cancela; el gasto del cajero, también', async () => {
    const g = (await e.api('caja.norte').post(`${V}/gastos`, { montoCentavos: 4_200, concepto: 'Garrafones' }).set('Idempotency-Key', 'aa-gasto-1')).body;
    const r = await e.api('admin.demo').post(`${V}/gastos/${g.id}/solicitar-cancelacion`, { motivo: 'Capturado dos veces' });
    expect([r.status, r.body.estado]).toEqual([201, 'aprobada']);
    expect(await solicitud(r.body.solicitudId)).toMatchObject({ tipo: 'gasto_cancelacion', estado: 'aprobada', solicitada_por: usuario('admin.demo'), resuelta_por: usuario('admin.demo') });
    expect((await db.query('SELECT estado, cancelado_por, cancelado_autorizo_por FROM gastos WHERE id = $1', [g.id])).rows[0]).toEqual({ estado: 'cancelado', cancelado_por: usuario('admin.demo'), cancelado_autorizo_por: usuario('admin.demo') });
    await esAutomatica(r.body.solicitudId, 'solicitar_cancelacion_gasto');
    const otra = await e.api('admin.demo').post(`${V}/gastos/${g.id}/solicitar-cancelacion`, { motivo: 'otra vez' });
    expect([otra.status, otra.body.codigo]).toEqual([422, 'GASTO_NO_CANCELABLE']);
    // Con una pendiente de otra persona, el administrador no la rebasa: se aprueba en Solicitudes (409 como hoy).
    const g2 = (await e.api('caja.norte').post(`${V}/gastos`, { montoCentavos: 100, concepto: 'Tinta' }).set('Idempotency-Key', 'aa-gasto-2')).body;
    const pendiente = await e.api('caja.norte').post(`${V}/gastos/${g2.id}/solicitar-cancelacion`, { motivo: 'x' });
    expect([pendiente.status, pendiente.body.estado]).toEqual([201, 'pendiente']);
    const choca = await e.api('admin.demo').post(`${V}/gastos/${g2.id}/solicitar-cancelacion`, { motivo: 'yo' });
    expect([choca.status, choca.body.codigo]).toEqual([409, 'SOLICITUD_PENDIENTE']);
  });

  it('AC-1 descuento y AC-7: el cobro del administrador con descuento deja su solicitud aprobada; el reintento con la misma llave devuelve el mismo ticket y la misma solicitud', async () => {
    const cuerpo = { titularId: e.ids.titulares.jose, renglones: [{ tagId: tag('10000004'), esquema: 'mensual', meses: 1 }], descuento: { alcance: 'total', montoCentavos: 500, motivo: 'Cortesía' } };
    const a = await cobrar('admin.demo', cuerpo, 8_500, {}, 'aa-desc');
    const b = await cobrar('admin.demo', cuerpo, 8_500, {}, 'aa-desc');
    expect([b.id, b.solicitudDescuentoId, a.solicitudDescuentoEstado, b.solicitudDescuentoEstado]).toEqual([a.id, a.solicitudDescuentoId, 'aprobada', 'aprobada']);
    expect((await db.query("SELECT count(*)::int AS n FROM solicitudes WHERE ticket_id = $1", [a.id])).rows[0].n).toBe(1);
    expect(await solicitud(a.solicitudDescuentoId as string)).toMatchObject({ tipo: 'descuento_libre', estado: 'aprobada', resuelta_por: usuario('admin.demo') });
    const log = await bitacora(a.solicitudDescuentoId as string);
    expect(log.map((x) => x.accion)).toEqual(['solicitar_descuento', 'aprobar']);
    expect(log[1].despues).toMatchObject({ automatica: true });
  });

  it('AC-1 ajuste del corte: el ajuste directo del administrador deja además su solicitud aprobada (para el Historial); el segundo clic da CIFRAS_CAMBIARON y, con la versión nueva, AJUSTE_SIN_CAMBIO', async () => {
    // Un día sin movimientos, cerrado por la API (el snapshot lo arma ella).
    const cerrado = await e.api('admin.demo').post(`${V}/cierres`, contando(await conCajaInicial(db, e.ids.privadas.norte, { fecha: '2026-11-30', esperadoCentavos: 0, contadoCentavos: 0, retiroBancoCentavos: 0, saldoInicialCentavos: 0 })));
    expect([cerrado.status, cerrado.body.codigo]).toEqual([201, undefined]);
    const cierre = (await db.query("SELECT id FROM cierres_caja WHERE fecha = '2026-11-30'")).rows[0].id as string;
    const r = await e.api('admin.demo').post(`${V}/cierres/${cierre}/ajuste`, { ajusteCentavos: 700, ajusteDesglose: enPiezas(700), motivo: 'Movimientos posteriores' });
    expect(r.status).toBe(201);
    const [s] = (await db.query("SELECT id, estado, monto_centavos::int AS monto, resuelta_por FROM solicitudes WHERE cierre_id = $1", [cierre])).rows;
    expect(s).toMatchObject({ estado: 'aprobada', monto: 700, resuelta_por: usuario('admin.demo') });
    expect((await db.query('SELECT ajuste_saldo_centavos::int AS a FROM cierres_caja WHERE id = $1', [cierre])).rows[0].a).toBe(700);
    await esAutomatica(s.id, 'solicitar_ajuste_cierre');
    const [a, b] = await juntas(
      e.api('admin.demo').post(`${V}/cierres/${cierre}/ajuste`, { ajusteCentavos: 900, ajusteDesglose: enPiezas(900), motivo: 'otro', versionVista: 2 }),
      e.api('admin.demo').post(`${V}/cierres/${cierre}/ajuste`, { ajusteCentavos: 900, ajusteDesglose: enPiezas(900), motivo: 'otro', versionVista: 2 }),
    );
    // SCRUM-91: los dos clics llevan la misma versión, y el primero la movió.
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    expect([a, b].find((x) => x.status === 409)?.body.codigo).toBe('CIFRAS_CAMBIARON');
    const igual = await e.api('admin.demo').post(`${V}/cierres/${cierre}/ajuste`, { ajusteCentavos: 900, ajusteDesglose: enPiezas(900), motivo: 'otro', versionVista: 3 });
    expect([igual.status, igual.body.codigo]).toEqual([422, 'AJUSTE_SIN_CAMBIO']);
    expect((await db.query("SELECT count(*)::int AS n FROM solicitudes WHERE cierre_id = $1", [cierre])).rows[0].n).toBe(2);
  });

  it('AC-1 suspensión y AC-4: el sugerido se consulta antes; sin la decisión del reembolso, 422 y no queda nada; con ella, un reembolso y el TAG suspendido', async () => {
    await mensual('caja.norte', e.ids.titulares.ana, '10000003', 4); // pagado hasta 2027-04 (los dos de antes, anulados)
    const id = tag('10000003');
    const sug = await e.api('admin.demo').get(`${V}/tags/${id}/reembolso-sugerido`);
    expect([sug.status, sug.body.centavos, sug.body.cajaCentavos, sug.body.enLineaCentavos, sug.body.meses]).toEqual([200, 36_000, 36_000, 0, 4]);
    expect((await e.api('super.norte').get(`${V}/tags/${id}/reembolso-sugerido`)).status).toBe(200);
    expect((await e.api('caja.norte').get(`${V}/tags/${id}/reembolso-sugerido`)).status).toBe(403);
    expect((await e.api('admin.demo').get(`${V}/tags/00000000-0000-4000-8000-000000000001/reembolso-sugerido`)).status).toBe(404);

    const antes = await conteos();
    const sin = await suspender('admin.demo', 'tags', id);
    expect([sin.status, sin.body.codigo]).toEqual([422, 'REEMBOLSO_REQUERIDO']);
    const cambio = await suspender('admin.demo', 'tags', id, { motivo: 'Se muda', reembolso: { montoCentavos: 36_000, metodo: 'efectivo', sugeridoCentavos: 1 } });
    expect([cambio.status, cambio.body.codigo]).toEqual([409, 'SUGERIDO_CAMBIO']);
    const sinMotivo = await suspender('admin.demo', 'tags', id, { motivo: ' ', reembolso: { montoCentavos: 0, sugeridoCentavos: 36_000 } });
    expect([sinMotivo.status, sinMotivo.body.codigo]).toEqual([422, 'MOTIVO_REQUERIDO']);
    expect(await conteos()).toEqual(antes);
    expect(await fila('10000003')).toMatchObject({ s: null });

    const ok = await suspender('admin.demo', 'tags', id, { motivo: ' Se muda ', reembolso: { montoCentavos: 30_000, metodo: 'efectivo', sugeridoCentavos: sug.body.centavos } });
    expect([ok.status, ok.body.estado, ok.body.sugerido.centavos]).toEqual([201, 'aprobada', 36_000]);
    expect(await solicitud(ok.body.solicitudId)).toMatchObject({ tipo: 'suspension', estado: 'aprobada', solicitada_por: usuario('admin.demo'), resuelta_por: usuario('admin.demo') });
    expect(await fila('10000003')).toEqual({ p: '2027-04', s: '2026-12', estado_admin: 'activo' });
    const reembolsos = (await db.query('SELECT monto_centavos::int AS monto, sugerido_centavos::int AS sugerido, metodo, solicitado_por, autorizo_por FROM reembolsos WHERE solicitud_id = $1', [ok.body.solicitudId])).rows;
    expect(reembolsos).toEqual([{ monto: 30_000, sugerido: 36_000, metodo: 'efectivo', solicitado_por: usuario('admin.demo'), autorizo_por: usuario('admin.demo') }]);
    await esAutomatica(ok.body.solicitudId, null);
    expect((await bitacora(ok.body.solicitudId))[0].despues).toMatchObject({ reembolsoCentavos: 30_000, tagId: id });
    // Segundo clic: ya está suspendido; ni otro reembolso ni otra solicitud.
    const otra = await suspender('admin.demo', 'tags', id, { motivo: 'otra', reembolso: { montoCentavos: 0, sugeridoCentavos: 0 } });
    expect([otra.status, otra.body.codigo]).toEqual([422, 'TRANSICION_INVALIDA']);
    expect((await db.query('SELECT count(*)::int AS n FROM reembolsos')).rows[0].n).toBe(1);
  });

  // --- AC-2: supervisor y cajero siguen igual ---

  it('AC-2: supervisor y cajero crean pendiente y no aprueban lo suyo (422 / 403); el reembolso solo lo manda un administrador (400)', async () => {
    const t = await cobrar('super.norte', { titularId: e.ids.titulares.jardines, renglones: [{ tagId: tag('10000010'), esquema: 'mensual', meses: 1 }] }, 11_500);
    const delSup = await anular('super.norte', t.id);
    expect([delSup.status, delSup.body.estado]).toEqual([201, 'pendiente']);
    const propia = await aprobar('super.norte', delSup.body.solicitudId);
    expect([propia.status, propia.body.codigo]).toEqual([422, 'AUTORIZADOR_INVALIDO']);
    expect((await e.api('super.norte').post(`${V}/solicitudes/${delSup.body.solicitudId}/rechazar`, { motivo: 'x' })).body.codigo).toBe('AUTORIZADOR_INVALIDO');
    expect((await solicitud(delSup.body.solicitudId)).estado).toBe('pendiente');

    const delCajero = await anular('caja.norte', t.id);
    expect([delCajero.status, delCajero.body.codigo]).toEqual([409, 'SOLICITUD_PENDIENTE']);
    // Spec 043: mientras siga pendiente, ese TAG no se cobra; otra persona la rechaza y vuelve a cobrarse (AC-4).
    expect((await e.api('admin.demo').post(`${V}/solicitudes/${delSup.body.solicitudId}/rechazar`, { motivo: 'x' })).status).toBe(200);
    const g = (await e.api('caja.norte').post(`${V}/gastos`, { montoCentavos: 300, concepto: 'Cinta' }).set('Idempotency-Key', 'aa-gasto-3')).body;
    const gc = await e.api('caja.norte').post(`${V}/gastos/${g.id}/solicitar-cancelacion`, { motivo: 'x' });
    expect([gc.status, gc.body.estado]).toEqual([201, 'pendiente']);
    expect((await aprobar('caja.norte', gc.body.solicitudId)).status).toBe(403);
    expect((await e.api('caja.norte').get(`${V}/solicitudes`)).body.items.find((x: { id: string }) => x.id === gc.body.solicitudId)).toMatchObject({ autorizable: false, autoaprobada: false });
    // un supervisor pide la suspensión; el administrador la aprueba (otra persona) y decide ahí el reembolso, como antes
    const s = await suspender('super.norte', 'tags', tag('10000001'));
    expect([s.status, s.body.estado]).toEqual([201, 'pendiente']);
    expect((await aprobar('super.norte', s.body.solicitudId)).body.codigo).toBe('AUTORIZADOR_INVALIDO');
    for (const u of ['super.norte', 'caja.norte']) {
      const r = await suspender(u, 'tags', tag('10000001'), { motivo: 'x', reembolso: { montoCentavos: 0, sugeridoCentavos: 0 } });
      expect([u, r.status, r.body.codigo, r.body.campos[0].campo]).toEqual([u, 400, 'VALIDACION', 'reembolso']);
    }
    expect((await aprobar('admin.demo', s.body.solicitudId)).body.estado).toBe('aprobada');
  });

  // --- AC-3: también en la base ---

  it('AC-3: con el rol supervisor en la base, un INSERT o UPDATE autoaprobado falla con 42501; con administrador pasa', async () => {
    const ds = crearDs(e.base.urlApp);
    await ds.initialize();
    try {
      const { empresas, privadas } = e.ids;
      const ctx = (rol: 'supervisor' | 'cajero' | 'administrador' | 'pasarela' | 'tarea') => ({ empresaId: empresas.innovaccess, privadas: [privadas.norte], privadaId: privadas.norte, rol: rol as never });
      const insertar = (resuelta: string | null, registro: string | null = null) => (m: import('typeorm').EntityManager) =>
        m.query(
          `INSERT INTO solicitudes (empresa_id, privada_id, tipo, estado, motivo, solicitada_por, registro_dinero_por, resuelta_por, resuelta_en)
           VALUES ($1, $2, 'anulacion', $3, 'prueba', $4, $5, $6, CASE WHEN $6::uuid IS NULL THEN NULL ELSE now() END)`,
          [empresas.innovaccess, privadas.norte, resuelta ? 'aprobada' : 'pendiente', usuario('super.norte'), registro, resuelta],
        );
      for (const rol of ['supervisor', 'cajero'] as const) {
        await expect(probar(ds, ctx(rol), insertar(usuario('super.norte')))).rejects.toMatchObject({ code: '42501' }); // la que pidió
        await expect(probar(ds, ctx(rol), insertar(usuario('caja.norte'), usuario('caja.norte')))).rejects.toMatchObject({ code: '42501' }); // la que cobró
        await expect(probar(ds, ctx(rol), insertar(null))).resolves.toBeDefined(); // una pendiente normal
        await expect(probar(ds, ctx(rol), insertar(usuario('admin.demo')))).resolves.toBeDefined(); // otra persona
      }
      await expect(probar(ds, ctx('administrador'), insertar(usuario('super.norte')))).resolves.toBeDefined();
      // Los roles de sistema tampoco autoaprueban (no son el administrador): se frenan, por esta política o por las demás de la tabla.
      for (const rol of ['pasarela', 'tarea'] as const) {
        await expect(probar(ds, ctx(rol), insertar(usuario('super.norte')))).rejects.toMatchObject({ code: '42501' });
        await expect(probar(ds, ctx(rol), insertar(usuario('caja.norte'), usuario('caja.norte')))).rejects.toMatchObject({ code: '42501' });
      }
      // `reembolsos` tiene su propia política: la FK `solicitud_id` solo exige que la solicitud exista, no que otra persona la aprobara.
      const solSusp = (await db.query(
        `INSERT INTO solicitudes (empresa_id, privada_id, tipo, estado, tag_id, motivo, solicitada_por, resuelta_por, resuelta_en)
         VALUES ($1, $2, 'suspension', 'aprobada', $3, 'prueba', $4, $5, now()) RETURNING id`,
        [empresas.innovaccess, privadas.norte, e.ids.tags['norte:10000001'], usuario('caja.norte'), usuario('admin.demo')],
      )).rows[0].id as string;
      const reembolsar = (solicito: string, autorizo: string) => (m: import('typeorm').EntityManager) =>
        m.query(
          `INSERT INTO reembolsos (empresa_id, privada_id, solicitud_id, tag_id, monto_centavos, sugerido_centavos, metodo, ticket_ids, desde_mes, hasta_mes, meses, solicitado_por, autorizo_por)
           VALUES ($1, $2, $3, $4, 100, 100, 'efectivo', '{00000000-0000-4000-8000-000000000001}'::uuid[], '2027-01-01', '2027-01-01', 1, $5, $6)`,
          [empresas.innovaccess, privadas.norte, solSusp, e.ids.tags['norte:10000001'], solicito, autorizo],
        );
      for (const rol of ['supervisor', 'cajero', 'pasarela', 'tarea'] as const) {
        await expect(probar(ds, ctx(rol), reembolsar(usuario('caja.norte'), usuario('caja.norte')))).rejects.toMatchObject({ code: '42501' });
      }
      await expect(probar(ds, ctx('supervisor'), reembolsar(usuario('caja.norte'), usuario('super.norte')))).resolves.toBeDefined(); // otra persona
      await expect(probar(ds, ctx('administrador'), reembolsar(usuario('admin.demo'), usuario('admin.demo')))).resolves.toBeDefined(); // el administrador, lo suyo
      // UPDATE: resolver la propia pendiente
      const pendiente = (await db.query(
        `INSERT INTO solicitudes (empresa_id, privada_id, tipo, estado, motivo, solicitada_por) VALUES ($1, $2, 'anulacion', 'pendiente', 'prueba', $3) RETURNING id`,
        [empresas.innovaccess, privadas.norte, usuario('super.norte')],
      )).rows[0].id as string;
      const resolver = (m: import('typeorm').EntityManager) =>
        m.query("UPDATE solicitudes SET estado = 'aprobada', resuelta_por = solicitada_por, resuelta_en = now() WHERE id = $1", [pendiente]);
      for (const rol of ['supervisor', 'cajero'] as const) await expect(probar(ds, ctx(rol), resolver)).rejects.toMatchObject({ code: '42501' });
      await expect(probar(ds, ctx('administrador'), resolver)).resolves.toBeDefined(); // probar() hace rollback
    } finally {
      await ds.destroy();
    }
  });

  // --- AC-5: dos peticiones a la vez, un solo efecto y ningún 500 ---

  it('AC-5 anulación: dos clics simultáneos del administrador: uno anula, el otro da 422 TICKET_NO_ANULABLE, sin deadlock', async () => {
    const t = await mensual('caja.norte', e.ids.titulares.jose, '10000004', 1);
    const antes = (await fila('10000004')).p;
    const [a, b] = await juntas(anular('admin.demo', t.id, 'doble clic'), anular('admin.demo', t.id, 'doble clic'));
    expect([a.status, b.status].sort()).toEqual([201, 422]);
    expect([a, b].find((x) => x.status === 422)?.body.codigo).toBe('TICKET_NO_ANULABLE');
    expect((await db.query("SELECT count(*)::int AS n FROM solicitudes WHERE ticket_id = $1 AND tipo = 'anulacion'", [t.id])).rows[0].n).toBe(1);
    expect((await db.query("SELECT count(*)::int AS n FROM bitacora WHERE entidad = 'ticket' AND entidad_id = $1 AND accion = 'anular'", [t.id])).rows[0].n).toBe(1);
    expect((await fila('10000004')).p).not.toBe(antes); // regresó una sola vez
  });

  it('AC-5 gasto: dos clics simultáneos: una cancelación y un 422 GASTO_NO_CANCELABLE', async () => {
    const g = (await e.api('caja.norte').post(`${V}/gastos`, { montoCentavos: 250, concepto: 'Papel' }).set('Idempotency-Key', 'aa-gasto-4')).body;
    const pedir = () => e.api('admin.demo').post(`${V}/gastos/${g.id}/solicitar-cancelacion`, { motivo: 'doble clic' });
    const [a, b] = await juntas(pedir(), pedir());
    expect([a.status, b.status].sort()).toEqual([201, 422]);
    expect([a, b].find((x) => x.status === 422)?.body.codigo).toBe('GASTO_NO_CANCELABLE');
    expect((await db.query("SELECT count(*)::int AS n FROM solicitudes WHERE gasto_id = $1", [g.id])).rows[0].n).toBe(1);
  });

  it('AC-5 suspensión: dos clics simultáneos: una suspensión y un 422 TRANSICION_INVALIDA; con la anulación y la suspensión del mismo TAG a la vez, tampoco hay 500', async () => {
    await db.query("UPDATE tags SET pagado_hasta = '2026-12-01', actualizado_en = now() WHERE id = $1", [tag('10000002')]);
    const pedir = () => suspender('admin.demo', 'tags', tag('10000002'), { motivo: 'doble clic', reembolso: { montoCentavos: 0, sugeridoCentavos: 0 } });
    const [a, b] = await juntas(pedir(), pedir());
    expect([a.status, b.status].sort()).toEqual([201, 422]);
    expect([a, b].find((x) => x.status === 422)?.body.codigo).toBe('TRANSICION_INVALIDA');
    expect((await db.query("SELECT count(*)::int AS n FROM solicitudes WHERE tag_id = $1 AND tipo = 'suspension'", [tag('10000002')])).rows[0].n).toBe(1);
    expect((await fila('10000002')).s).toBe('2026-12');
  });

  /** Deja el TAG listo para una carrera: sin suspensión, con un ticket nuevo de 3 meses y el sugerido real (con parte en caja) ya consultado. */
  const prepararCarrera = async (numero: string) => {
    await db.query("UPDATE tags SET pagado_hasta = '2026-12-01', suspendido_desde = NULL, estado_admin = 'activo', actualizado_en = now() WHERE id = $1", [tag(numero)]);
    const t = await mensual('caja.norte', e.ids.titulares.jose, numero, 3);
    const sug = (await e.api('admin.demo').get(`${V}/tags/${tag(numero)}/reembolso-sugerido`)).body;
    expect(sug.cajaCentavos).toBeGreaterThan(0);
    const reembolso = { montoCentavos: sug.cajaCentavos, metodo: 'efectivo', sugeridoCentavos: sug.centavos, ...(sug.enLineaCentavos > 0 ? { enLineaCentavos: sug.enLineaCentavos } : {}) };
    return { t, sug, reembolso };
  };
  const reembolsosDe = async (ticketId: string) =>
    Number((await db.query('SELECT count(*) AS n FROM reembolsos WHERE $1::uuid = ANY(ticket_ids)', [ticketId])).rows[0].n);

  it('AC-5 suspensión contra anulación del último ticket del mismo TAG, a la vez, con el sugerido real y reembolso en caja: nunca el ticket anulado y a la vez reembolsado', async () => {
    const { t, sug, reembolso } = await prepararCarrera('10000004');
    expect(sug.centavos).toBeGreaterThan(18_000); // el sugerido real incluye los 3 meses del ticket, no un monto inventado
    const [s, a] = await juntas(
      suspender('admin.demo', 'tags', tag('10000004'), { motivo: 'a la vez', reembolso }),
      anular('admin.demo', t.id, 'a la vez'),
    );
    // Gane quien gane: una sola de las dos, la otra revalida (409 sugerido/ticket con reembolso, o 422) y no deja nada.
    expect([s.status, a.status].filter((x) => x === 201)).toHaveLength(1);
    const anulado = (await db.query("SELECT count(*)::int AS n FROM solicitudes WHERE ticket_id = $1 AND tipo = 'anulacion' AND estado = 'aprobada'", [t.id])).rows[0].n;
    const reembolsados = await reembolsosDe(t.id);
    expect(anulado === 1 && reembolsados > 0).toBe(false); // nunca las dos
    expect(anulado + (s.status === 201 ? 1 : 0)).toBe(1);
    expect((await db.query("SELECT count(*)::int AS n FROM solicitudes WHERE estado = 'pendiente' AND (tag_id = $1 OR ticket_id = $2)", [tag('10000004'), t.id])).rows[0].n).toBe(0);
  });

  it('AC-5 suspensión con reembolso en caja: dos clics simultáneos dan un solo reembolso, una sola suspensión y un 422', async () => {
    const { t, reembolso } = await prepararCarrera('10000004');
    const antes = await conteos();
    const pedir = () => suspender('admin.demo', 'tags', tag('10000004'), { motivo: 'doble clic', reembolso });
    const [a, b] = await juntas(pedir(), pedir());
    expect([a.status, b.status].sort()).toEqual([201, 422]);
    expect([a, b].find((x) => x.status === 422)?.body.codigo).toBe('TRANSICION_INVALIDA');
    const despues = await conteos();
    expect([despues.reembolsos - antes.reembolsos, despues.solicitudes - antes.solicitudes]).toEqual([1, 1]);
    expect(await reembolsosDe(t.id)).toBe(1);
    expect((await fila('10000004')).s).toBe('2026-12');
  });

  // --- AC-4: sin parte en caja si el día está cerrado ---

  it('AC-4: con la caja de hoy cerrada, el reembolso en caja es 409 DIA_CERRADO sin dejar nada; sin parte en caja procede', async () => {
    await cobrar('caja.norte', { titularId: e.ids.titulares.jardines, renglones: [{ tagId: tag('10000010'), esquema: 'mensual', meses: 3 }] }, 34_500);
    await db.query(
      `INSERT INTO cierres_caja (empresa_id, privada_id, fecha, saldo_inicial_centavos, efectivo_cobrado_centavos, gastos_efectivo_centavos, esperado_centavos, contado_centavos,
         diferencia_centavos, retiro_banco_centavos, saldo_calculado_centavos, saldo_a_continuar_centavos, cerrado_por, resumen)
       SELECT $1, id, (now() AT TIME ZONE zona_horaria)::date, 0, 0, 0, 0, 0, 0, 0, 0, 0, $2, '{"version": 1}' FROM privadas WHERE id = $3`,
      [e.ids.empresas.innovaccess, usuario('admin.demo'), e.ids.privadas.norte],
    );
    const sug = (await e.api('admin.demo').get(`${V}/tags/${tag('10000010')}/reembolso-sugerido`)).body;
    expect(sug.cajaCentavos).toBeGreaterThan(0);
    const antes = await conteos();
    const cerrado = await suspender('admin.demo', 'tags', tag('10000010'), { motivo: 'Se muda', reembolso: { montoCentavos: sug.cajaCentavos, metodo: 'efectivo', sugeridoCentavos: sug.centavos } });
    expect([cerrado.status, cerrado.body.codigo]).toEqual([409, 'DIA_CERRADO']);
    expect(await conteos()).toEqual(antes);
    expect((await fila('10000010')).s).toBeNull();
    const sinCaja = await suspender('admin.demo', 'tags', tag('10000010'), { motivo: 'Se muda', reembolso: { montoCentavos: 0, sugeridoCentavos: sug.centavos } });
    expect([sinCaja.status, sinCaja.body.estado]).toEqual([201, 'aprobada']);
    expect((await fila('10000010')).s).toBe('2026-12');
    expect((await conteos()).reembolsos).toBe(antes.reembolsos); // sin parte en caja no hay reembolso
  });

  // --- AC-6: las pendientes de antes ---

  it('AC-6: una pendiente previa de un administrador sigue pendiente y la aprueba él mismo (200); un administrador degradado ya no (422); el rol cuenta el de ahora', async () => {
    // La pendiente nace como la de antes de la 035: insertada por la base, de super.norte (aún supervisor), y luego ese usuario sube a administrador.
    const nueva = async (por: string, ticket: string) =>
      (await db.query(
        `INSERT INTO solicitudes (empresa_id, privada_id, tipo, estado, ticket_id, motivo, solicitada_por, registro_dinero_por) VALUES ($1, $2, 'anulacion', 'pendiente', $3, 'previa', $4, NULL) RETURNING id`,
        [e.ids.empresas.innovaccess, e.ids.privadas.norte, ticket, por],
      )).rows[0].id as string;
    const portaTag = () => cobrar('caja.norte', { titularId: e.ids.titulares.ana, extras: { portaTag: 1 }, renglones: [] }, 3_000);
    const t = await portaTag();
    const previa = await nueva(usuario('super.norte'), t.id);
    expect((await aprobar('super.norte', previa)).body.codigo).toBe('AUTORIZADOR_INVALIDO');
    await db.query("UPDATE usuarios SET rol = 'administrador' WHERE id = $1", [usuario('super.norte')]);
    try {
      expect((await solicitud(previa)).estado).toBe('pendiente');
      const lista = (await e.api('super.norte').get(`${V}/solicitudes?estado=pendiente`)).body.items.find((x: { id: string }) => x.id === previa);
      expect(lista).toMatchObject({ autorizable: true, autoaprobada: false });
      // Spec 043: la pendiente de antes no dice cuánto se devuelve: quien aprueba lo decide.
      expect((await aprobar('super.norte', previa)).body.codigo).toBe('DEVOLUCION_REQUERIDA');
      expect((await solicitud(previa)).estado).toBe('pendiente');
      const ok = await aprobar('super.norte', previa, { devolucion: { montoCentavos: 0 } });
      expect([ok.status, ok.body.estado, ok.body.resueltaPor.nombre, ok.body.autoaprobada]).toEqual([200, 'aprobada', 'super.norte', true]);
      expect((await e.api('caja.norte').get(`${V}/tickets/${t.id}`)).body.estado).toBe('anulado');
    } finally {
      await db.query("UPDATE usuarios SET rol = 'supervisor' WHERE id = $1", [usuario('super.norte')]);
    }
    // degradado: lo que pidió siendo administrador ya no lo aprueba
    const suya = await nueva(usuario('super.norte'), (await portaTag()).id);
    const degradado = await aprobar('super.norte', suya);
    expect([degradado.status, degradado.body.codigo]).toEqual([422, 'AUTORIZADOR_INVALIDO']);
    expect((await solicitud(suya)).estado).toBe('pendiente');
  });
});

describe('aprobación automática de la suspensión de una casa (spec 035, privada por casa)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'caja.norte']);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
  });
  afterAll(async () => {
    await db.end();
    await e.cerrar();
  });

  it('el administrador suspende la casa con su reembolso en una llamada: la casa y sus TAGs quedan suspendidos y el reembolso nace de la solicitud aprobada', async () => {
    const t = await e.api('admin.demo').post(`${V}/tarifas`, {
      mensualResidente: 9000, mensualProveedor: 11500, mensualPersonalEspecial: 0, cicloEscolar: 20000, nuevoTag: 20000, reposicion: 15000, portaTag: 3000, ivaBp: 1600, mensualUnidad: 25000,
    });
    expect(t.status).toBe(201);
    expect((await e.api('admin.demo').patch(`${V}/configuracion`, { modalidadCobro: 'por_unidad' })).status).toBe(200);
    const casa = (await db.query("SELECT id FROM unidades WHERE clave = 'UNO-A-101'")).rows[0].id as string;
    const cuota = await e.api('caja.norte').post(`${V}/tickets`, await conDesde(e.api('caja.norte'), { metodo: 'efectivo', totalEsperadoCentavos: 75_000, titularId: e.ids.titulares.maria, renglones: [], cuotaCasa: { meses: 3 } })).set('Idempotency-Key', 'aa-casa-1');
    expect(cuota.status).toBe(201);
    const sug = await e.api('admin.demo').get(`${V}/unidades/${casa}/reembolso-sugerido`);
    expect([sug.status, sug.body.centavos]).toEqual([200, 50_000]);
    const sin = await e.api('admin.demo').post(`${V}/unidades/${casa}/solicitar-suspension`, { motivo: 'Casa en venta' });
    expect([sin.status, sin.body.codigo]).toEqual([422, 'REEMBOLSO_REQUERIDO']);
    const r = await e.api('admin.demo').post(`${V}/unidades/${casa}/solicitar-suspension`, { motivo: 'Casa en venta', reembolso: { montoCentavos: 50_000, metodo: 'transferencia', sugeridoCentavos: 50_000 } });
    expect([r.status, r.body.estado]).toEqual([201, 'aprobada']);
    expect((await db.query("SELECT to_char(suspendida_desde, 'YYYY-MM') AS s FROM unidades WHERE id = $1", [casa])).rows[0].s).toBe('2026-12');
    expect((await db.query("SELECT count(*)::int AS n FROM tags WHERE suspendido_desde IS NOT NULL AND titular_id = $1", [e.ids.titulares.maria])).rows[0].n).toBeGreaterThan(0);
    expect((await db.query('SELECT unidad_id, monto_centavos::int AS monto, metodo, solicitado_por, autorizo_por FROM reembolsos WHERE solicitud_id = $1', [r.body.solicitudId])).rows).toEqual([
      { unidad_id: casa, monto: 50_000, metodo: 'transferencia', solicitado_por: e.ids.usuarios['admin.demo'], autorizo_por: e.ids.usuarios['admin.demo'] },
    ]);
    const otra = await e.api('admin.demo').post(`${V}/unidades/${casa}/solicitar-suspension`, { motivo: 'otra', reembolso: { montoCentavos: 0, sugeridoCentavos: 0 } });
    expect([otra.status, otra.body.codigo]).toEqual([422, 'TRANSICION_INVALIDA']);
  });
});
