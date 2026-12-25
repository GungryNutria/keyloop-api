import request from 'supertest';
import { CONTRASENA_F1R, escenarioResidente } from './arnes';

const R = '/api/v1/residente';
const MARIA = '8710000001';
const ANA = '8710000003';

describe('residente: mis TAGs, detalle, vehículos y perfil (REQ-R7 a REQ-R10, AC-R8)', () => {
  let e: Awaited<ReturnType<typeof escenarioResidente>>;
  let maria: string;
  let ana: string;
  const api = (token: string) => e.api(token);

  beforeAll(async () => {
    e = await escenarioResidente();
    maria = (await e.api().post(`${R}/sesion`, { celular: MARIA, contrasena: CONTRASENA_F1R })).body.token;
    ana = (await e.activar(ANA)).token;
  });
  afterAll(() => e.cerrar());

  /** Un ticket vigente (o anulado) con su renglón mensual de ese mes para un TAG, como el panel. */
  const pago = async (tagId: string, titularId: string, folio: number, mes: string, estado = 'vigente') => {
    const t = await e.admin.query(
      `INSERT INTO tickets (empresa_id, privada_id, folio, estado, titular_id, cajero_id, tarifa_id, metodo, subtotal_centavos, extras_centavos, base_iva_centavos, iva_centavos, total_centavos, idempotency_key, anulado_en, anulado_por, anulado_motivo, anulado_autorizo_por)
       SELECT $1, $2, $3, $6::text, $4, $5, t.id, 'efectivo', 9000, 0, 9000, 0, 9000, gen_random_uuid()::text,
              CASE WHEN $6::text = 'anulado' THEN now() END, CASE WHEN $6::text = 'anulado' THEN $5::uuid END, CASE WHEN $6::text = 'anulado' THEN 'prueba' END, CASE WHEN $6::text = 'anulado' THEN $7::uuid END
       FROM tarifas t WHERE t.privada_id = $2 RETURNING id`,
      [e.ids.empresas.innovaccess, e.ids.privadas.norte, folio, titularId, e.ids.usuarios['caja.norte'], estado, e.ids.usuarios['super.norte']],
    );
    await e.admin.query(
      `INSERT INTO ticket_renglones (empresa_id, privada_id, ticket_id, tag_id, tipo, desde_mes, hasta_mes, meses_cubiertos, meses_cobrados, cantidad, precio_unitario_centavos, importe_centavos)
       VALUES ($1, $2, $3, $4, 'mensual', $5, $5, 1, 1, 1, 9000, 9000)`,
      [e.ids.empresas.innovaccess, e.ids.privadas.norte, t.rows[0].id, tagId, `${mes}-01`],
    );
  };

  it('AC-R8: con hoy 2026-12-05 María ve Suspendido, Vencido (se suspende el 2027-01-02, spec 007 D-8) y Sin pago, en ese orden', async () => {
    const { status, body } = await api(maria).get(`${R}/inicio`);
    expect(status).toBe(200);
    expect(body).toMatchObject({ nombre: 'María Ejemplo', privada: { nombre: 'Demo Norte', tieneLogo: false }, faltantes: [] });
    expect(body.tags.map((t: { numero: string; estadoCobranza: string }) => [t.numero, t.estadoCobranza])).toEqual([
      ['10000002', 'SUSPENDER'], ['10000001', 'MOROSO'], ['10000006', 'SIN_PAGO'],
    ]);
    const [suspendido, vencido, sinPago] = body.tags;
    expect(suspendido).toMatchObject({ pagadoHasta: '2026-09', venceEl: null, suspendeEl: null, estadoAdmin: 'activo', vehiculo: null });
    expect(vencido).toMatchObject({ pagadoHasta: '2026-11', venceEl: null, suspendeEl: '2027-01-02', vehiculo: { marcaModelo: 'Auto Demo', placas: 'ABC-123-A' } });
    expect(sinPago).toMatchObject({ pagadoHasta: null, estadoAdmin: 'pendiente_activar', venceEl: null, suspendeEl: null });
  });

  it('spec 036 (M1): el portal no recibe `pagadoAlReanudar` de un TAG suspendido con el mes en curso pagado (la ficha del personal sí)', async () => {
    await e.admin.query("UPDATE tags SET suspendido_desde = '2026-12-01' WHERE privada_id = $1 AND numero = '10000003'", [e.ids.privadas.norte]);
    try {
      const { body } = await api(ana).get(`${R}/inicio`);
      const t = body.tags.find((x: { numero: string }) => x.numero === '10000003');
      expect(t.suspendido).toMatchObject({ desde: '2026-12', vigente: true });
      expect(Object.keys(t.suspendido)).not.toContain('pagadoAlReanudar');
    } finally {
      await e.admin.query("UPDATE tags SET suspendido_desde = NULL WHERE privada_id = $1 AND numero = '10000003'", [e.ids.privadas.norte]);
    }
  });

  it('AC-R8: Ana ve Por vencer (vence el 2027-01-01, spec 007 D-8) y Al corriente, y 2 datos faltantes (su celular es su identidad, spec 020)', async () => {
    const { body } = await api(ana).get(`${R}/inicio`);
    expect(body.tags).toEqual([
      expect.objectContaining({ numero: '10000003', estadoCobranza: 'AVISAR', pagadoHasta: '2026-12', venceEl: '2027-01-01', suspendeEl: null, vehiculo: null }),
      expect.objectContaining({ numero: '10000005', estadoCobranza: 'OK', pagadoHasta: '2027-03', venceEl: '2027-04-01', suspendeEl: null, vehiculo: expect.objectContaining({ marcaModelo: 'Sedán Demo', placas: null }) }),
    ]);
    expect(body.faltantes).toEqual([
      { campo: 'tenencia' }, { campo: 'placas', vehiculoId: expect.any(String), vehiculo: 'Sedán Demo' },
    ]);
  });

  it('un TAG cancelado no sale en la lista ni en el detalle (spec 017: ya no hay sacados)', async () => {
    const r = await e.admin.query("UPDATE tags SET estado_admin = 'cancelado' WHERE numero = '10000006' RETURNING id");
    const { body } = await api(maria).get(`${R}/inicio`);
    expect(body.tags.map((t: { numero: string }) => t.numero)).toEqual(['10000002', '10000001']);
    expect(body.tags.map((t: { estadoAdmin: string }) => t.estadoAdmin)).toEqual(['activo', 'activo']);
    expect((await api(maria).get(`${R}/tags/${r.rows[0].id}`)).status).toBe(404);
  });

  it('detalle: unidad, estado y los 3 últimos pagos de tickets vigentes, sin montos', async () => {
    const tag = e.ids.tags['norte:10000003'];
    await pago(tag, e.ids.titulares.ana, 60001, '2026-09');
    await pago(tag, e.ids.titulares.ana, 60002, '2026-10');
    await pago(tag, e.ids.titulares.ana, 60003, '2026-11');
    await pago(tag, e.ids.titulares.ana, 60004, '2026-12');
    await pago(tag, e.ids.titulares.ana, 60005, '2027-01', 'anulado');
    const { status, body } = await api(ana).get(`${R}/tags/${tag}`);
    expect(status).toBe(200);
    expect(body).toMatchObject({ numero: '10000003', estadoCobranza: 'AVISAR', unidad: 'UNO-B-204', venceEl: '2027-01-01' });
    expect(body.ultimosPagos).toEqual([
      { mes: '2026-12', folio: 60004, fecha: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) },
      { mes: '2026-11', folio: 60003, fecha: expect.any(String) },
      { mes: '2026-10', folio: 60002, fecha: expect.any(String) },
    ]);
    expect(JSON.stringify(body)).not.toMatch(/centavos|total|monto|9000/);
    expect((await api(ana).get(`${R}/tags/no-es-uuid`)).status).toBe(400);
  });

  it('mis vehículos: marca, placas, marbete solo si existe y los TAGs ligados', async () => {
    expect((await api(maria).get(`${R}/vehiculos`)).body).toEqual([
      { id: expect.any(String), marcaModelo: 'Auto Demo', placas: 'ABC-123-A', marbete: null, tags: [{ id: e.ids.tags['norte:10000001'], numero: '10000001' }] },
    ]);
    await e.admin.query("UPDATE marbetes SET vehiculo_id = (SELECT id FROM vehiculos WHERE placas = 'ABC-123-A'), estado = 'asignado' WHERE folio = '019'");
    expect((await api(maria).get(`${R}/vehiculos`)).body[0].marbete).toEqual({ folio: '019' });
    expect((await api(ana).get(`${R}/vehiculos`)).body).toEqual([
      expect.objectContaining({ marcaModelo: 'Sedán Demo', placas: null, marbete: null, tags: [expect.objectContaining({ numero: '10000005' })] }),
    ]);
  });

  it('perfil y logo: nombre, correo y celular de solo lectura, unidad, tenencia, privada; el logo es el de la privada o el de la empresa', async () => {
    expect((await api(ana).get(`${R}/perfil`)).body).toEqual({ nombre: 'Ana Prueba', correo: 'ana.prueba@example.com', celular: ANA, unidad: 'UNO-B-204', tenencia: null, privada: { nombre: 'Demo Norte' } });
    expect((await api(maria).get(`${R}/perfil`)).body).toMatchObject({ correo: 'maria.ejemplo@example.com', celular: MARIA, tenencia: 'propietario', unidad: 'UNO-A-101' });
    expect((await api(maria).get(`${R}/logo`)).status).toBe(404);
    await e.admin.query("INSERT INTO logos (empresa_id, privada_id, logo_color, logo_mono, tipo_original) VALUES ($1, NULL, 'color'::bytea, 'mono'::bytea, 'png')", [e.ids.empresas.innovaccess]);
    const logo = await api(maria).get(`${R}/logo`);
    expect([logo.status, logo.headers['content-type']]).toEqual([200, 'image/png']);
    expect((await api(maria).get(`${R}/inicio`)).body.privada.tieneLogo).toBe(true);
    const igual = await request(e.app.getHttpServer()).get(`${R}/logo`).set('Authorization', `Bearer ${maria}`).set('If-None-Match', logo.headers.etag);
    expect(igual.status).toBe(304);
  });

  it('sin Bearer, o con uno inválido, ninguna ruta de datos responde', async () => {
    for (const ruta of ['inicio', 'vehiculos', 'perfil', 'logo', `tags/${e.ids.tags['norte:10000001']}`]) {
      expect([ruta, (await e.api().get(`${R}/${ruta}`)).status]).toEqual([ruta, 401]);
      expect([ruta, (await api('inventado').get(`${R}/${ruta}`)).status]).toEqual([ruta, 401]);
    }
  });

  it('spec 019: un TAG reanudado pasado el corte se ve en la ventana de pago (MOROSO, sin etiqueta) y se suspende al iniciar el periodo siguiente', async () => {
    const id = e.ids.tags['norte:10000002'];
    // Gracia 0 y pagado hasta 2026-11: el 2026-12-05 ya es SUSPENDER; reanudado en 2026-12 cuenta como MOROSO.
    await e.admin.query('UPDATE privadas SET meses_gracia = 0 WHERE id = $1', [e.ids.privadas.norte]);
    await e.admin.query("UPDATE tags SET pagado_hasta = '2026-11-01', reanudado_periodo = '2026-12-01' WHERE id = $1", [id]);
    const tag = async () => ((await api(maria).get(`${R}/inicio`)).body.tags as { numero: string }[]).find((t) => t.numero === '10000002');
    try {
      expect(await tag()).toMatchObject({ estadoCobranza: 'MOROSO', suspension: null, suspendeEl: '2027-01-01' });
      await e.admin.query('UPDATE tags SET reanudado_periodo = NULL WHERE id = $1', [id]);
      expect(await tag()).toMatchObject({ estadoCobranza: 'SUSPENDER', suspension: 'SUSPENDIDO' }); // discriminante
    } finally {
      await e.admin.query("UPDATE tags SET pagado_hasta = '2026-09-01', reanudado_periodo = NULL WHERE id = $1", [id]);
      await e.admin.query('UPDATE privadas SET meses_gracia = 1 WHERE id = $1', [e.ids.privadas.norte]);
    }
  });
});
