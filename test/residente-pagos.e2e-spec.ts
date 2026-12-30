import { DataSource } from 'typeorm';
import { CONTRASENA_F1R, cookieResidente, entrar, escenarioResidente, textoPdf } from './arnes';
import { conContexto } from '../src/db/contexto';
import { ContextoSolicitud } from '../src/db/contexto-solicitud';
import { CELULARES_F1R } from '../src/db/semillas-f1r';

const V = '/api/v1';
const R = `${V}/residente`;
/** El motivo interno de la anulación: lo ve la caja, nunca el residente. */
const MOTIVO = 'Error de captura en caja';

/** Spec 020, F1 (T-5): adeudo en pesos, tickets propios y su PDF, el bloque `suspendido` y el contexto de sistema de solo lectura. */
describe('residente: adeudo, tickets y PDF (spec 020, AC-18 a AC-21)', () => {
  let e: Awaited<ReturnType<typeof escenarioResidente>>;
  let maria: string;
  let ana: string;
  const tag = (n: string) => e.ids.tags[`norte:${n}`];

  beforeAll(async () => {
    e = await escenarioResidente();
    maria = (await e.api().post(`${R}/sesion`, { celular: CELULARES_F1R.maria, contrasena: CONTRASENA_F1R })).body.token;
    ana = (await e.activar(CELULARES_F1R.ana)).token;
  });
  afterAll(() => e.cerrar());

  /** Sesión del panel con Demo Norte activa. */
  const panel = async (usuario: string) => {
    const s = await entrar(e.app, usuario);
    if (s.res.body.requiereElegirPrivada) await s.api.put(`${V}/sesion/privada`, { privadaId: e.ids.privadas.norte });
    return s.api;
  };

  /** Un ticket con un renglón mensual, como el panel (mismo INSERT que `residente-tags`). */
  const ticket = async (titularId: string, tagId: string, folio: number, estado = 'vigente') => {
    const t = await e.admin.query(
      `INSERT INTO tickets (empresa_id, privada_id, folio, estado, titular_id, cajero_id, tarifa_id, metodo, subtotal_centavos, extras_centavos, base_iva_centavos, iva_centavos, total_centavos, idempotency_key, anulado_en, anulado_por, anulado_motivo, anulado_autorizo_por)
       SELECT $1, $2, $3, $6::text, $4, $5, t.id, 'efectivo', 9000, 0, 9000, 0, 9000, gen_random_uuid()::text,
              CASE WHEN $6::text = 'anulado' THEN now() END, CASE WHEN $6::text = 'anulado' THEN $5::uuid END, CASE WHEN $6::text = 'anulado' THEN $8 END, CASE WHEN $6::text = 'anulado' THEN $7::uuid END
       FROM tarifas t WHERE t.privada_id = $2 ORDER BY t.vigente_desde DESC LIMIT 1 RETURNING id`,
      [e.ids.empresas.innovaccess, e.ids.privadas.norte, folio, titularId, e.ids.usuarios['caja.norte'], estado, e.ids.usuarios['super.norte'], MOTIVO],
    );
    const id = t.rows[0].id as string;
    await e.admin.query(
      `INSERT INTO ticket_renglones (empresa_id, privada_id, ticket_id, tag_id, tipo, desde_mes, hasta_mes, meses_cubiertos, meses_cobrados, cantidad, precio_unitario_centavos, importe_centavos)
       VALUES ($1, $2, $3, $4, 'mensual', '2026-12-01', '2026-12-01', 1, 1, 1, 9000, 9000)`,
      [e.ids.empresas.innovaccess, e.ids.privadas.norte, id, tagId],
    );
    return id;
  };

  it('AC-18 / D1: el adeudo es la cuenta de la caja para MOROSO (con su fecha límite, la misma de `suspendeEl`) y SUSPENDER (10000006 está pendiente de activar), solo mensual', async () => {
    const { status, body } = await e.api(maria).get(`${R}/adeudo`);
    expect(status).toBe(200);
    expect(body.conceptos).toEqual([
      expect.objectContaining({ tipo: 'mensual', tagId: tag('10000001'), numero: '10000001', unidad: null, desdeMes: '2026-12', hastaMes: '2026-12', meses: 1, importeCentavos: 9000, estadoCobranza: 'MOROSO', ultimoDiaPago: '2027-01-01' }),
      expect.objectContaining({ tipo: 'mensual', tagId: tag('10000002'), numero: '10000002', desdeMes: '2026-10', hastaMes: '2026-12', meses: 3, importeCentavos: 27000, estadoCobranza: 'SUSPENDER', ultimoDiaPago: null }),
    ]);
    expect(body.totalCentavos).toBe(36000);
    // Discriminante: la misma vista previa en la caja da el mismo total.
    const previa = await (await panel('caja.norte')).post(`${V}/cobro/vista-previa`, {
      titularId: e.ids.titulares.maria, metodo: 'efectivo',
      renglones: [{ tagId: tag('10000001'), esquema: 'mensual', meses: 1 }, { tagId: tag('10000002'), esquema: 'mensual', meses: 3 }],
    });
    expect(previa.body.totalCentavos).toBe(body.totalCentavos);
  });

  it('AC-18: al corriente (Ana: AVISAR y OK) no debe nada; el método es el de omisión aunque efectivo esté inactivo', async () => {
    expect((await e.api(ana).get(`${R}/adeudo`)).body).toEqual({ conceptos: [], subtotalCentavos: 0, ivaCentavos: 0, totalCentavos: 0 });
    const [antes] = (await e.admin.query('SELECT metodos_pago_activos, metodo_pago_omision FROM privadas WHERE id = $1', [e.ids.privadas.norte])).rows;
    await e.admin.query("UPDATE privadas SET metodos_pago_activos = '{transferencia}', metodo_pago_omision = 'transferencia' WHERE id = $1", [e.ids.privadas.norte]);
    try {
      const r = await e.api(maria).get(`${R}/adeudo`);
      expect([r.status, r.body.totalCentavos]).toEqual([200, 36000]);
    } finally {
      await e.admin.query('UPDATE privadas SET metodos_pago_activos = $2, metodo_pago_omision = $3 WHERE id = $1', [e.ids.privadas.norte, antes.metodos_pago_activos, antes.metodo_pago_omision]);
    }
  });

  it('AC-18 / H2: un TAG con suspensión vigente no entra al adeudo y se ve con su bloque `suspendido`, sin etiqueta de SUSPENDER y al final', async () => {
    await e.admin.query("UPDATE tags SET suspendido_desde = '2026-12-01' WHERE id = $1", [tag('10000002')]);
    try {
      const adeudo = (await e.api(maria).get(`${R}/adeudo`)).body;
      expect(adeudo.conceptos.map((c: { numero: string }) => c.numero)).toEqual(['10000001']);
      expect(adeudo.totalCentavos).toBe(9000);
      const inicio = (await e.api(maria).get(`${R}/inicio`)).body;
      expect(inicio.tags.map((t: { numero: string }) => t.numero)).toEqual(['10000001', '10000006', '10000002']);
      const suspendido = inicio.tags[2];
      expect(suspendido).toMatchObject({ suspension: null, suspendeEl: null, suspendido: { desde: '2026-12', vigente: true, adeudoPrevio: { desde: '2026-10', hasta: '2026-11', meses: 2 } } });
      expect((await e.api(maria).get(`${R}/tags/${tag('10000002')}`)).body).toMatchObject({ suspension: null, suspendido: { desde: '2026-12', vigente: true } });
      expect(inicio.tags[0].suspendido).toBeNull();
    } finally {
      await e.admin.query('UPDATE tags SET suspendido_desde = NULL WHERE id = $1', [tag('10000002')]);
    }
    // Discriminante: sin la suspensión vuelve a la cabeza como SUSPENDER con su etiqueta.
    expect((await e.api(maria).get(`${R}/inicio`)).body.tags[0]).toMatchObject({ numero: '10000002', estadoCobranza: 'SUSPENDER', suspension: 'MOROSO', suspendido: null });
  });

  it('AC-19: tickets propios vigentes y anulados, del más reciente al más antiguo, paginados y sin el cajero', async () => {
    const vigente = await ticket(e.ids.titulares.maria, tag('10000001'), 70001);
    const anulado = await ticket(e.ids.titulares.maria, tag('10000001'), 70002, 'anulado');
    await ticket(e.ids.titulares.maria, tag('10000001'), 70003, 'descartado');
    await ticket(e.ids.titulares.ana, tag('10000003'), 70004);
    const { status, body } = await e.api(maria).get(`${R}/tickets`);
    expect(status).toBe(200);
    expect(body).toMatchObject({ cantidad: 2, pagina: 1, tamano: 20 });
    const filas = body.items.map((t: { id: string; folio: number; estado: string }) => [t.id, t.folio, t.estado] as const);
    expect([...filas].sort((x, y) => x[1] - y[1])).toEqual([[vigente, 70001, 'vigente'], [anulado, 70002, 'anulado']]);
    expect(body.items[0]).toEqual({ id: expect.any(String), folio: expect.any(Number), estado: expect.any(String), fecha: expect.any(String), metodo: 'efectivo', totalCentavos: 9000, cargoServicioCentavos: 0, medio: null });
    expect(JSON.stringify(body)).not.toMatch(/cajero/i);
    const pag = (await e.api(maria).get(`${R}/tickets?tamano=1&pagina=2`)).body;
    expect([pag.cantidad, pag.items.length, pag.tamano]).toEqual([2, 1, 1]);
    expect((await e.api(maria).get(`${R}/tickets?tamano=51`)).status).toBe(400);
    expect((await e.api(ana).get(`${R}/tickets`)).body.items.map((t: { folio: number }) => t.folio)).toEqual([70004]);
  });

  const binario = (r: ReturnType<ReturnType<typeof e.api>['get']>) => r.buffer(true).parse((res, cb) => {
    const trozos: Buffer[] = [];
    res.on('data', (c: Buffer) => trozos.push(c));
    res.on('end', () => cb(null, Buffer.concat(trozos)));
  });

  it('AC-20: el PDF de un ticket propio es el de la caja sin el cajero; uno ajeno, descartado o inexistente responde 404', async () => {
    const propio = await ticket(e.ids.titulares.maria, tag('10000001'), 70101);
    const ajeno = await ticket(e.ids.titulares.ana, tag('10000003'), 70102);
    const descartado = await ticket(e.ids.titulares.maria, tag('10000001'), 70103, 'descartado');
    const suyo = await binario(e.api(maria).get(`${R}/tickets/${propio}/pdf`));
    expect([suyo.status, suyo.headers['content-type']]).toEqual([200, 'application/pdf']);
    const deCaja = await binario((await panel('super.norte')).get(`${V}/tickets/${propio}/pdf`));
    expect(deCaja.status).toBe(200);
    const texto = textoPdf(suyo.body as Buffer);
    const textoCaja = textoPdf(deCaja.body as Buffer);
    expect(texto).toContain('70101');
    // Decisión del Chief: el residente no ve el nombre del cajero; la caja sí. Fuera del pie, es el mismo ticket.
    expect(textoCaja).toContain('Cajero: caja.norte');
    expect(texto).not.toMatch(/caja\.norte|Cajero/);
    expect(texto.replace(/\s+/g, ' ')).toBe(textoCaja.replace('Cajero: caja.norte · ', '').replace(/\s+/g, ' '));
    const carta = await binario(e.api(maria).get(`${R}/tickets/${propio}/pdf?formato=carta`));
    expect(carta.status).toBe(200);
    expect(textoPdf(carta.body as Buffer)).not.toContain('caja.norte');
    for (const id of [ajeno, descartado, '00000000-0000-4000-8000-000000000000']) expect([id, (await e.api(maria).get(`${R}/tickets/${id}/pdf`)).status]).toEqual([id, 404]);
    expect((await e.api(maria).get(`${R}/tickets/no-es-uuid/pdf`)).status).toBe(400);
  });

  it('AC-20 / decisión del Chief: un anulado sale ANULADO en el PDF del residente, sin el motivo interno; el de la caja trae el motivo', async () => {
    const anulado = await ticket(e.ids.titulares.maria, tag('10000001'), 70201, 'anulado');
    for (const formato of ['80mm', 'carta']) {
      const suyo = textoPdf((await binario(e.api(maria).get(`${R}/tickets/${anulado}/pdf?formato=${formato}`))).body as Buffer);
      const deCaja = textoPdf((await binario((await panel('super.norte')).get(`${V}/tickets/${anulado}/pdf?formato=${formato}`))).body as Buffer);
      expect([formato, deCaja.includes(MOTIVO), deCaja.includes('caja.norte')]).toEqual([formato, true, true]);
      expect([formato, suyo.includes('ANULADO'), suyo.includes(MOTIVO), /Motivo/.test(suyo), suyo.includes('caja.norte')]).toEqual([formato, true, false, false, false]);
    }
  });

  it('canal web: con la cookie del residente `GET /adeudo` y el PDF responden igual que con Bearer', async () => {
    const login = await e.web(undefined, '203.0.113.140').post(`${R}/sesion`, { celular: CELULARES_F1R.maria, contrasena: CONTRASENA_F1R });
    const cookie = cookieResidente(login) as string;
    expect(cookie).toEqual(expect.any(String));
    const adeudo = await e.web(cookie).get(`${R}/adeudo`);
    expect(adeudo.status).toBe(200);
    expect(adeudo.body).toEqual((await e.api(maria).get(`${R}/adeudo`)).body);
    expect(adeudo.body.conceptos[0]).toMatchObject({ estadoCobranza: 'MOROSO', ultimoDiaPago: '2027-01-01' });
    const propio = await ticket(e.ids.titulares.maria, tag('10000001'), 70301);
    const pdf = await binario(e.web(cookie).get(`${R}/tickets/${propio}/pdf`) as unknown as ReturnType<ReturnType<typeof e.api>['get']>);
    expect([pdf.status, pdf.headers['content-type']]).toEqual([200, 'application/pdf']);
    const texto = textoPdf(pdf.body as Buffer);
    expect([texto.includes('70301'), texto.includes('caja.norte')]).toEqual([true, false]);
    expect((await e.web().get(`${R}/adeudo`)).status).toBe(401);
  });

  it('AC-21: con el rol residente `tarifas` da 0 filas; el contexto de sistema las ve, no escribe y al salir regresa al residente en solo lectura', async () => {
    const ds = e.app.get(DataSource);
    const contexto = e.app.get(ContextoSolicitud);
    const norte = e.ids.privadas.norte;
    const comoMaria = { empresaId: e.ids.empresas.innovaccess, privadas: [norte], privadaId: norte, rol: 'residente' as const, titularId: e.ids.titulares.maria };
    const tarifas = async (m: { query: (q: string) => Promise<{ n: number }[]> }) => (await m.query('SELECT count(*)::int AS n FROM tarifas'))[0].n;
    const insertar = "INSERT INTO tarifas (empresa_id, privada_id, vigente_desde, mensual_residente, mensual_proveedor, mensual_personal_especial, ciclo_escolar, nuevo_tag, reposicion, porta_tag) VALUES ($1, $2, '2030-01-01', 1, 1, 1, 1, 1, 1, 1)";

    await conContexto(ds, comoMaria, async (m) => {
      expect(await tarifas(m)).toBe(0);
      const dentro = await contexto.ejecutarSistema(m, { empresaId: e.ids.empresas.innovaccess, privadaId: norte }, () => tarifas(m));
      expect(dentro).toBeGreaterThan(0);
      expect(await tarifas(m)).toBe(0); // regresó al residente
    });
    await expect(conContexto(ds, comoMaria, (m) => contexto.ejecutarSistema(m, { empresaId: e.ids.empresas.innovaccess, privadaId: norte }, () => m.query(insertar, [e.ids.empresas.innovaccess, norte]))))
      .rejects.toThrow(/read-only transaction/);
    // Después del tramo de sistema la transacción sigue en solo lectura: el residente tampoco puede escribir.
    await expect(conContexto(ds, comoMaria, async (m) => {
      await contexto.ejecutarSistema(m, { empresaId: e.ids.empresas.innovaccess, privadaId: norte }, async () => undefined);
      await m.query("UPDATE titulares SET tenencia = 'inquilino' WHERE id = $1", [e.ids.titulares.maria]);
    })).rejects.toThrow(/read-only transaction/);
    expect((await e.admin.query("SELECT count(*)::int AS n FROM tarifas WHERE vigente_desde = '2030-01-01'")).rows[0].n).toBe(0);
  });

  it('sin Bearer las rutas nuevas responden 401', async () => {
    for (const ruta of ['adeudo', 'tickets', `tickets/${tag('10000001')}/pdf`]) expect([ruta, (await e.api().get(`${R}/${ruta}`)).status]).toEqual([ruta, 401]);
  });
});
