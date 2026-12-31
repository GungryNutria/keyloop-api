import { randomUUID } from 'node:crypto';
import { DataSource, EntityManager } from 'typeorm';
import { dsApp, escenarioResidente, idsF1, probar } from './arnes';

/**
 * ADR 0003, AC-R1, AC-UX-R17 (parte SQL): con el rol de contexto `residente` la base solo deja ver al titular
 * elegido, aunque la consulta no filtre. Todo corre como `keyloop_app` y dentro de una transacción que se revierte.
 */
describe('residente: aislamiento en la base (AC-R1, AC-UX-R17)', () => {
  let ds: DataSource;
  const ids = idsF1();
  const { innovaccess } = ids.empresas;
  const { norte } = ids.privadas;
  const cuenta = randomUUID();
  const admin = { empresaId: innovaccess, privadas: [norte], privadaId: norte, rol: 'administrador' } as const;

  /** Pasa la transacción actual al rol residente de ese titular (como hace el interceptor). */
  const comoResidente = (m: EntityManager, titularId: string) =>
    m.query("SELECT set_config('app.rol', 'residente', true), set_config('app.titular_id', $1, true), set_config('app.cuenta_id', $2, true)", [titularId, cuenta]);
  const probarResidente = <T>(titularId: string, fn: (m: EntityManager) => Promise<T>) =>
    probar(ds, { empresaId: innovaccess, privadas: [norte], privadaId: norte, rol: 'residente', titularId, cuentaId: cuenta }, fn);
  const numeros = async (m: EntityManager) => (await m.query('SELECT numero FROM tags ORDER BY numero')).map((f: { numero: string }) => f.numero);
  const cuantas = async (m: EntityManager, tabla: string) => (await m.query(`SELECT count(*)::int AS n FROM ${tabla}`))[0].n as number;

  /** Un ticket con un renglón para cada titular (como admin; la transacción se revierte). */
  const ticketDe = async (m: EntityManager, titularId: string, tagId: string, folio: number) => {
    const [{ id }] = await m.query(
      `INSERT INTO tickets (empresa_id, privada_id, folio, titular_id, cajero_id, tarifa_id, metodo, subtotal_centavos, extras_centavos, base_iva_centavos, iva_centavos, total_centavos, idempotency_key)
       SELECT $1, $2, $3, $4, $5, t.id, 'efectivo', 9000, 0, 9000, 0, 9000, gen_random_uuid()::text FROM tarifas t WHERE t.privada_id = $2 RETURNING id`,
      [innovaccess, norte, folio, titularId, ids.usuarios['caja.norte']],
    );
    await m.query(
      `INSERT INTO ticket_renglones (empresa_id, privada_id, ticket_id, tag_id, tipo, cantidad, precio_unitario_centavos, importe_centavos) VALUES ($1, $2, $3, $4, 'mensual', 1, 9000, 9000)`,
      [innovaccess, norte, id, tagId],
    );
  };

  beforeAll(async () => {
    ds = dsApp();
    await ds.initialize();
  });
  afterAll(() => ds.destroy());

  it('AC-UX-R17 (SQL): SELECT sin WHERE en TAGs devuelve solo los del titular, aunque José comparta unidad con Ana', async () => {
    expect(await probarResidente(ids.titulares.ana, numeros)).toEqual(['10000003']);
    expect(await probarResidente(ids.titulares.jose, numeros)).toEqual(['10000004']);
    expect(await probarResidente(ids.titulares.maria, numeros)).toEqual(['10000001', '10000002']);
    // Sin titular elegido, nada
    expect(await probarResidente('', numeros)).toEqual([]);
    // El panel sigue viendo todo
    expect((await probar(ds, admin, numeros)).length).toBe(8);
  });

  it('AC-R1: titulares, vehículos, tickets, renglones, unidades, calles y marbetes solo traen lo del titular', async () => {
    await probar(ds, admin, async (m) => {
      await ticketDe(m, ids.titulares.ana, ids.tags['norte:10000003'], 50001);
      await ticketDe(m, ids.titulares.jose, ids.tags['norte:10000004'], 50002);
      const [{ id: marbete }] = await m.query("SELECT id FROM marbetes WHERE folio = '018' AND privada_id = $1", [norte]);
      expect(marbete).toBeDefined();

      await comoResidente(m, ids.titulares.ana);
      expect(await m.query('SELECT nombre FROM titulares')).toEqual([{ nombre: 'Ana Prueba' }]);
      expect(await cuantas(m, 'tickets')).toBe(1);
      expect(await m.query('SELECT t.numero FROM ticket_renglones r JOIN tags t ON t.id = r.tag_id')).toEqual([{ numero: '10000003' }]);
      expect(await m.query('SELECT clave FROM unidades')).toEqual([{ clave: 'UNO-B-204' }]);
      expect(await m.query('SELECT nombre FROM calles')).toEqual([{ nombre: 'Calle Uno' }]);
      expect(await cuantas(m, 'vehiculos')).toBe(0);
      expect(await cuantas(m, 'marbetes')).toBe(0);
      expect(await m.query('SELECT nombre FROM privadas')).toEqual([{ nombre: 'Demo Norte' }]);

      // María tiene un auto: lo ve, y no ve el de Luis (escolar con marbete 018)
      await comoResidente(m, ids.titulares.maria);
      expect(await m.query('SELECT placas FROM vehiculos')).toEqual([{ placas: 'ABC-123-A' }]);
      expect(await cuantas(m, 'marbetes')).toBe(0);
      expect(await m.query('SELECT clave FROM unidades')).toEqual([{ clave: 'UNO-A-101' }]);
      expect(await cuantas(m, 'ticket_renglones')).toBe(0);
    });
    // Luis (escolar, aquí solo para comprobar la regla de marbetes: ve el suyo)
    expect(await probarResidente(ids.titulares.luis, (m) => m.query('SELECT folio FROM marbetes'))).toEqual([{ folio: '018' }]);
  });

  it('AC-R1: tarifas, usuarios, bitácora, cargas, importaciones y demás tablas de caja dan cero filas', async () => {
    const vacias = [
      'empresas', 'usuarios', 'usuario_privadas', 'sesiones', 'tarifas', 'ciclos_escolares', 'descuentos', 'series_folio', 'datos_fiscales',
      'solicitudes', 'turnos', 'solicitudes_factura', 'panel_personas', 'cargas_panel', 'carga_panel_tags', 'importaciones', 'marbete_asignaciones',
      'bitacora', 'gastos', 'cajas_iniciales', 'cierres_caja', 'cierres_correcciones', 'historial_pagos_importado', 'proyecciones_historial', 'reembolsos', 'devoluciones_ticket',
      'avisos_whatsapp', 'consentimientos_whatsapp', 'recordatorios_envios', 'recordatorios_corridas', 'pagos_en_linea', 'pagos_terminos_aceptaciones',
      'pagos_en_linea_alertas', 'pagos_barrido_latido', 'pagos_en_linea_devoluciones', 'promos', 'inventario_tags', 'inventario_bloques', 'documentos_titular', 'documentos_borrado_latido', 'firmas_impresiones', 'firmas_titular', 'enlaces_firma', 'altas_en_espera', 'enlaces_pre_registro', 'frases_dia', 'avisos_equipo', 'avisos_equipo_vistos',
    ];
    await probar(ds, admin, async (m) => {
      await m.query("INSERT INTO bitacora (empresa_id, privada_id, usuario_id, entidad, entidad_id, accion) VALUES ($1, $2, $3, 'titular', 'x', 'prueba')", [innovaccess, norte, ids.usuarios['caja.norte']]);
      // Spec 010 (D-T1): un gasto, para que `gastos` tenga filas que el residente no debe ver.
      await m.query("INSERT INTO gastos (empresa_id, privada_id, folio, monto_centavos, concepto, usuario_id, idempotency_key) VALUES ($1, $2, 1, 100, 'Prueba', $3, 'res-1')", [innovaccess, norte, ids.usuarios['caja.norte']]);
      // Spec 011 (D-T1): un cierre, para que `cierres_caja` tenga filas que el residente no debe ver.
      await m.query(
        `INSERT INTO cierres_caja (empresa_id, privada_id, fecha, saldo_inicial_centavos, efectivo_cobrado_centavos, gastos_efectivo_centavos, esperado_centavos,
           contado_centavos, diferencia_centavos, retiro_banco_centavos, saldo_calculado_centavos, saldo_a_continuar_centavos, cerrado_por, resumen)
         VALUES ($1, $2, '2026-01-01', 0, 0, 0, 0, 0, 0, 0, 0, 0, $3, '{"version": 1}')`,
        [innovaccess, norte, ids.usuarios['super.norte']],
      );
      // Spec 057: una corrección de ese cierre.
      await m.query(
        `INSERT INTO cierres_correcciones (empresa_id, privada_id, cierre_id, monto_centavos, desglose, motivo, antes, idempotency_key, creado_por)
         SELECT empresa_id, privada_id, id, 100, '{"100": 1}', 'Prueba', '{}', 'res-1', $1 FROM cierres_caja WHERE fecha = '2026-01-01'`, [ids.usuarios['admin.demo']],
      );
      // Spec 015 (D-1): una celda del historial importado del TAG de la propia Ana, que el residente tampoco debe ver.
      const [{ id: imp }] = await m.query("INSERT INTO importaciones (empresa_id, privada_id, archivo_nombre, archivo_sha256, creada_por) VALUES ($1, $2, 'h.xlsx', 'x', $3) RETURNING id", [innovaccess, norte, ids.usuarios['admin.demo']]);
      await m.query("INSERT INTO historial_pagos_importado (empresa_id, privada_id, tag_id, mes, meses_pagados, importacion_id) VALUES ($1, $2, $3, '2023-01-01', 1, $4)", [innovaccess, norte, ids.tags['norte:10000003'], imp]);
      // Spec 014 (D-13): una fila del histórico de proyecciones, que el residente tampoco debe ver.
      await m.query(
        `INSERT INTO proyecciones_historial (empresa_id, privada_id, corrida_id, fecha_corrida, mes_objetivo, horizonte, x_centavos, y_centavos, z_centavos,
           probable_centavos, rango_min_centavos, rango_max_centavos, confianza_decimas, conteos, mezcla, parametros)
         VALUES ($1, $2, gen_random_uuid(), '2026-12-05', '2026-12-01', 1, 9000, 0, 9000, 8000, 7000, 9000, 500, '{}', '{}', '{"version": 1}')`,
        [innovaccess, norte],
      );
      // Spec 019 (T-0 complementario): un reembolso de una suspensión del TAG de la propia Ana, que el residente tampoco debe ver.
      const [{ id: sol }] = await m.query(
        "INSERT INTO solicitudes (empresa_id, privada_id, tipo, tag_id, motivo, solicitada_por) VALUES ($1, $2, 'suspension', $3, 'Prueba', $4) RETURNING id",
        [innovaccess, norte, ids.tags['norte:10000003'], ids.usuarios['caja.norte']],
      );
      await ticketDe(m, ids.titulares.ana, ids.tags['norte:10000003'], 50101);
      const [{ id: tk }] = await m.query('SELECT id FROM tickets WHERE privada_id = $1 AND folio = 50101', [norte]);
      await m.query(
        `INSERT INTO reembolsos (empresa_id, privada_id, solicitud_id, tag_id, monto_centavos, sugerido_centavos, metodo, ticket_ids, desde_mes, hasta_mes, meses, solicitado_por, autorizo_por)
         VALUES ($1, $2, $3, $4, 100, 100, 'efectivo', ARRAY[$5]::uuid[], '2027-01-01', '2027-01-01', 1, $6, $7)`,
        [innovaccess, norte, sol, ids.tags['norte:10000003'], tk, ids.usuarios['caja.norte'], ids.usuarios['super.norte']],
      );
      // Spec 043: una devolución de un ticket de la propia Ana, que el residente tampoco debe ver.
      await m.query(
        `INSERT INTO devoluciones_ticket (empresa_id, privada_id, ticket_id, tipo, ticket_nuevo_id, monto_centavos, metodo, solicitado_por, autorizo_por)
         VALUES ($1, $2, $3, 'sobrante', $3, 100, 'efectivo', $4, $4)`, [innovaccess, norte, tk, ids.usuarios['caja.norte']],
      );
      // Spec 021: el consentimiento de María (Ana solo ve el suyo y no tiene) y una corrida con un envío a la propia Ana.
      await m.query("INSERT INTO avisos_whatsapp (empresa_id, privada_id, titular_id, celular, acepta, origen, actualizado_por) VALUES ($1, $2, $3, '8710000001', true, 'caja', $4)", [innovaccess, norte, ids.titulares.maria, ids.usuarios['caja.norte']]);
      const [{ id: corrida }] = await m.query("INSERT INTO recordatorios_corridas (empresa_id, privada_id, fecha, enviados) VALUES ($1, $2, '2026-12-05', 1) RETURNING id", [innovaccess, norte]);
      await m.query(
        "INSERT INTO recordatorios_envios (empresa_id, privada_id, titular_id, corrida_id, tipo, periodo, celular, estado, enviado_en) VALUES ($1, $2, $3, $4, 'vence', '2026-12-01', '8710000003', 'enviado', now())",
        [innovaccess, norte, ids.titulares.ana, corrida],
      );
      // Spec 056 (E5): la frase del día es del panel; el residente tampoco la lee.
      await m.query("SELECT * FROM frase_registrar('Una frase inventada para la prueba.')");
      // Spec 020 F2: un pago en línea de María (solo lo escribe la pasarela); Ana no lo ve.
      await m.query("SELECT set_config('app.rol', 'pasarela', true)");
      await m.query(
        `INSERT INTO pagos_en_linea (empresa_id, privada_id, titular_id, creado_por_cuenta, llave, borrador, total_centavos, periodo, expira_en)
         VALUES ($1, $2, $3, gen_random_uuid(), 'aislamiento', '{}', 9000, '2027-01-01', now() + interval '30 minutes')`,
        [innovaccess, norte, ids.titulares.maria],
      );
      // T-2b: la evidencia de los términos de ese pago (también solo la escribe la pasarela); el residente no la ve, ni la suya.
      await m.query(
        `INSERT INTO pagos_terminos_aceptaciones (empresa_id, privada_id, pago_id, cuenta_id, version, texto_sha256, ip)
         SELECT $1, $2, id, creado_por_cuenta, '2026-12-19', $3, '203.0.113.9' FROM pagos_en_linea WHERE llave = 'aislamiento'`,
        [innovaccess, norte, 'a'.repeat(64)],
      );
      await m.query("SELECT set_config('app.rol', 'administrador', true)");
      // Spec 024: la promo del mes de regalo de la privada de Ana, que el residente tampoco debe ver.
      await m.query("INSERT INTO promos (empresa_id, privada_id, tipo, activa, metodos) VALUES ($1, $2, 'mes_regalo', true, '{efectivo,transferencia}')", [innovaccess, norte]);
      // Spec 050: un alta en espera de la caja, que el residente tampoco debe ver.
      await m.query("INSERT INTO altas_en_espera (id, empresa_id, privada_id, creado_por, tipo, nombre, expira_en) VALUES (gen_random_uuid(), $1, $2, $3, 'residente', 'Persona Ficticia', now() + interval '24 hours')", [innovaccess, norte, ids.usuarios['caja.norte']]);
      // Spec 056: un aviso al equipo, que el residente tampoco debe ver.
      await m.query("INSERT INTO avisos_equipo (empresa_id, privada_id, creado_por, titulo, texto, roles, inicio, fin, idempotency_key) VALUES ($1, $2, $3, 'Aviso ficticio', 'Texto', '{administrador}', now(), now() + interval '1 day', 'aislamiento')", [innovaccess, norte, ids.usuarios['admin.demo']]);
      // Con el panel hay datos en esas tablas (si no, la prueba no probaría nada)
      for (const t of ['empresas', 'usuarios', 'tarifas', 'series_folio', 'datos_fiscales', 'bitacora', 'marbete_asignaciones', 'gastos', 'cajas_iniciales', 'cierres_caja', 'cierres_correcciones', 'historial_pagos_importado', 'proyecciones_historial', 'solicitudes', 'reembolsos', 'devoluciones_ticket', 'avisos_whatsapp', 'consentimientos_whatsapp', 'recordatorios_envios', 'recordatorios_corridas', 'pagos_en_linea', 'pagos_terminos_aceptaciones', 'promos', 'inventario_tags', 'inventario_bloques', 'altas_en_espera', 'avisos_equipo']) expect(await cuantas(m, t)).toBeGreaterThan(0);
      await comoResidente(m, ids.titulares.ana);
      for (const t of vacias) expect([t, await cuantas(m, t)]).toEqual([t, 0]);
    });
  });

  it('AC-R1: el residente solo actualiza su titular y sus vehículos; no inserta ni borra nada más', async () => {
    await probar(ds, admin, async (m) => {
      await comoResidente(m, ids.titulares.ana);
      const cambia = async (sql: string, args: unknown[] = []) => (await m.query(sql, args))[1] as number;
      expect(await cambia('UPDATE titulares SET celular = $1 WHERE id = $2', ['8710000099', ids.titulares.ana])).toBe(1);
      expect(await cambia('UPDATE titulares SET celular = $1 WHERE id = $2', ['8710000099', ids.titulares.jose])).toBe(0);
      expect(await cambia("UPDATE titulares SET celular = '8710000099'")).toBe(1); // sin WHERE: solo el suyo
      expect(await cambia("UPDATE tags SET estado_admin = 'cancelado'")).toBe(0);
      expect(await cambia("UPDATE tarifas SET mensual_residente = 1")).toBe(0);
      expect(await cambia("UPDATE privadas SET nombre = 'Hackeada'")).toBe(0);
      expect(await cambia("UPDATE vehiculos SET marca_modelo = 'x'")).toBe(0); // Ana no tiene vehículos
    });
    const comoAna = (sql: string) => probarResidente(ids.titulares.ana, (m) => m.query(sql, [innovaccess, norte]));
    await expect(comoAna("INSERT INTO tarifas (empresa_id, privada_id, vigente_desde, mensual_residente, mensual_proveedor, mensual_personal_especial, ciclo_escolar, nuevo_tag, reposicion, porta_tag) VALUES ($1, $2, '2027-01-01', 1, 1, 1, 1, 1, 1, 1)")).rejects.toThrow(/row-level security/);
    await expect(comoAna("INSERT INTO titulares (empresa_id, privada_id, tipo, nombre) VALUES ($1, $2, 'proveedor', 'Intruso')")).rejects.toThrow(/row-level security/);
    // Spec 024: tampoco se regala la promo del mes de regalo.
    await expect(comoAna("INSERT INTO promos (empresa_id, privada_id, tipo, activa, metodos) VALUES ($1, $2, 'mes_regalo', true, '{efectivo,transferencia}')")).rejects.toThrow(/row-level security/);
    await probar(ds, admin, async (m) => {
      await comoResidente(m, ids.titulares.maria);
      expect((await m.query("UPDATE vehiculos SET marca_modelo = 'Auto Nuevo'"))[1]).toBe(1);
    });
  });

  it('la bitácora solo acepta el autor "residente (app)" de su propia cuenta, y de nadie más', async () => {
    const fila = (usuario: string | null, cuentaId: string | null) => (m: EntityManager) =>
      m.query("INSERT INTO bitacora (empresa_id, privada_id, usuario_id, cuenta_residente_id, entidad, entidad_id, accion) VALUES ($1, $2, $3, $4, 'titular', 'x', 'completar')", [innovaccess, norte, usuario, cuentaId]);
    await expect(probarResidente(ids.titulares.ana, fila(null, cuenta))).resolves.toBeDefined();
    await expect(probarResidente(ids.titulares.ana, fila(null, randomUUID()))).rejects.toThrow(/row-level security/); // cuenta ajena
    await expect(probarResidente(ids.titulares.ana, fila(ids.usuarios['caja.norte'], null))).rejects.toThrow(/row-level security/); // autor de caja
    await expect(probar(ds, admin, fila(null, null))).rejects.toThrow(/bitacora_autor_ck/); // sin autor
    await expect(probar(ds, admin, fila(ids.usuarios['caja.norte'], cuenta))).rejects.toThrow(/bitacora_autor_ck/); // dos autores
    // Lo que escribió, ni ella lo lee
    await probarResidente(ids.titulares.ana, async (m) => {
      await fila(null, cuenta)(m);
      expect(await cuantas(m, 'bitacora')).toBe(0);
    });
  });

  it('SCRUM-92: el residente lee el calendario de cobro de su privada, no el de otra, y no lo escribe', async () => {
    const { sur } = ids.privadas;
    await probar(ds, { ...admin, privadas: [norte, sur] }, async (m) => {
      await m.query('INSERT INTO calendarios_cobro (empresa_id, privada_id, aplica_desde) SELECT $1, unnest($2::uuid[]), $3', [innovaccess, [norte, sur], '2027-01-01']);
      await m.query('INSERT INTO calendario_dias (empresa_id, privada_id, fecha) SELECT $1, unnest($2::uuid[]), $3', [innovaccess, [norte, sur], '2027-03-29']);
      await m.query("SELECT set_config('app.privadas', $1, true)", [`{${norte}}`]);
      await comoResidente(m, ids.titulares.ana);
      for (const t of ['calendarios_cobro', 'calendario_dias']) expect(await m.query(`SELECT privada_id FROM ${t}`)).toEqual([{ privada_id: norte }]);
      await expect(m.query('UPDATE calendarios_cobro SET version = 2')).rejects.toThrow(/row-level security/);
    });
    for (const sql of ["INSERT INTO calendarios_cobro (empresa_id, privada_id) VALUES ($1, $2)", "INSERT INTO calendario_dias (empresa_id, privada_id, fecha) VALUES ($1, $2, '2027-03-29')"]) {
      await expect(probarResidente(ids.titulares.ana, (m) => m.query(sql, [innovaccess, norte]))).rejects.toThrow(/row-level security/);
    }
  });

  it('spec 021: el residente lee y escribe solo su consentimiento de avisos por WhatsApp; no borra', async () => {
    const consentimiento = (titularId: string, celular: string) => (m: EntityManager) =>
      m.query("INSERT INTO avisos_whatsapp (empresa_id, privada_id, titular_id, celular, acepta, origen, cuenta_residente_id) VALUES ($1, $2, $3, $4, true, 'portal', $5)", [innovaccess, norte, titularId, celular, cuenta]);
    await expect(probarResidente(ids.titulares.ana, consentimiento(ids.titulares.maria, '8710000001'))).rejects.toThrow(/row-level security/);
    await probar(ds, admin, async (m) => {
      await m.query("INSERT INTO avisos_whatsapp (empresa_id, privada_id, titular_id, celular, acepta, origen, actualizado_por) VALUES ($1, $2, $3, '8710000001', true, 'caja', $4)", [innovaccess, norte, ids.titulares.maria, ids.usuarios['caja.norte']]);
      await comoResidente(m, ids.titulares.ana);
      await consentimiento(ids.titulares.ana, '8710000003')(m);
      expect(await m.query('SELECT titular_id FROM avisos_whatsapp')).toEqual([{ titular_id: ids.titulares.ana }]);
      expect((await m.query('UPDATE avisos_whatsapp SET acepta = false'))[1]).toBe(1); // sin WHERE: solo el suyo
      expect((await m.query('UPDATE avisos_whatsapp SET acepta = false WHERE titular_id = $1', [ids.titulares.maria]))[1]).toBe(0);
    });
    await expect(probarResidente(ids.titulares.ana, (m) => m.query('DELETE FROM avisos_whatsapp'))).rejects.toThrow(/permission denied/);
  });

  it('AC-8a.4: del historial de consentimiento el residente solo ve y agrega lo suyo; ni él ni la caja lo cambian o borran', async () => {
    const directo = (titularId: string) => (m: EntityManager) =>
      m.query("INSERT INTO consentimientos_whatsapp (empresa_id, privada_id, titular_id, celular, acepta, origen, cuenta_residente_id, en) VALUES ($1, $2, $3, '8710000003', true, 'portal', $4, now())", [innovaccess, norte, titularId, cuenta]);
    await expect(probarResidente(ids.titulares.ana, directo(ids.titulares.maria))).rejects.toThrow(/row-level security/);
    await probar(ds, admin, async (m) => {
      await m.query("INSERT INTO avisos_whatsapp (empresa_id, privada_id, titular_id, celular, acepta, origen, actualizado_por) VALUES ($1, $2, $3, '8710000001', true, 'caja', $4)", [innovaccess, norte, ids.titulares.maria, ids.usuarios['caja.norte']]);
      await comoResidente(m, ids.titulares.ana);
      await directo(ids.titulares.ana)(m);
      // Por el trigger, con los permisos del residente.
      await m.query("INSERT INTO avisos_whatsapp (empresa_id, privada_id, titular_id, celular, acepta, origen, cuenta_residente_id) VALUES ($1, $2, $3, '8710000003', false, 'portal', $4)", [innovaccess, norte, ids.titulares.ana, cuenta]);
      expect(await m.query('SELECT titular_id, acepta FROM consentimientos_whatsapp ORDER BY numero')).toEqual([{ titular_id: ids.titulares.ana, acepta: true }, { titular_id: ids.titulares.ana, acepta: false }]);
    });
    for (const sql of ['UPDATE consentimientos_whatsapp SET acepta = false', 'DELETE FROM consentimientos_whatsapp', 'TRUNCATE consentimientos_whatsapp']) {
      await expect(probarResidente(ids.titulares.ana, (m) => m.query(sql))).rejects.toMatchObject({ driverError: { code: '42501' } });
      await expect(probar(ds, admin, (m) => m.query(sql))).rejects.toMatchObject({ driverError: { code: '42501' } });
    }
  });

  it('RK-R2: toda tabla de public con RLS tiene sus 4 políticas restrictivas residente_*', async () => {
    const tablas = (await ds.query("SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND rowsecurity ORDER BY tablename")).map((f: { tablename: string }) => f.tablename);
    expect(tablas.length).toBeGreaterThanOrEqual(33);
    const politicas = await ds.query("SELECT tablename, policyname FROM pg_policies WHERE schemaname = 'public' AND permissive = 'RESTRICTIVE' AND policyname LIKE 'residente\\_%'");
    const por = new Map<string, string[]>();
    for (const p of politicas as { tablename: string; policyname: string }[]) por.set(p.tablename, [...(por.get(p.tablename) ?? []), p.policyname]);
    const sin = tablas.filter((t: string) => (por.get(t) ?? []).sort().join() !== 'residente_delete,residente_insert,residente_select,residente_update');
    expect(sin).toEqual([]);
    // Y todas las tablas de public (menos las de TypeORM) tienen RLS forzado: ninguna escapa de la regla anterior
    const sinRls = await ds.query("SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r' AND NOT (c.relrowsecurity AND c.relforcerowsecurity) AND c.relname NOT IN ('migrations', 'typeorm_metadata')");
    expect(sinRls).toEqual([]);
  });

  it('las tablas de cuentas no tienen grants para la app: solo se tocan por funciones', async () => {
    // Spec 023: la evidencia del aviso de privacidad tampoco (AC-5), ni la de los términos (spec 025, T-5); por eso no están en `vacias`.
    for (const t of ['cuentas_residente', 'sesiones_residente', 'codigos_residente', 'limites_residente', 'avisos_privacidad_aceptaciones', 'avisos_privacidad_bajas', 'terminos_aceptaciones']) {
      await expect(probar(ds, admin, (m) => m.query(`SELECT * FROM ${t}`))).rejects.toThrow(/permission denied/);
    }
  });
});

describe('residente: aislamiento por la API (AC-UX-R17, AC-R1, AC-R5)', () => {
  let e: Awaited<ReturnType<typeof escenarioResidente>>;
  let ana: string;
  const R = '/api/v1/residente';

  beforeAll(async () => {
    e = await escenarioResidente();
    ana = (await e.activar('8710000003')).token;
  });
  afterAll(() => e.cerrar());

  it('AC-UX-R17: Ana ve 10000003 y 10000005, nunca el 10000004 de José, aunque compartan unidad', async () => {
    const { body } = await e.api(ana).get(`${R}/inicio`);
    expect(body.tags.map((t: { numero: string }) => t.numero)).toEqual(['10000003', '10000005']);
    expect(JSON.stringify(body)).not.toMatch(/10000004|José|Jose/);
    // José comparte la unidad, pero ni sus datos ni los de María aparecen en ninguna ruta
    for (const ruta of ['vehiculos', 'perfil']) {
      const r = await e.api(ana).get(`${R}/${ruta}`);
      expect(JSON.stringify(r.body)).not.toMatch(/10000004|José|María|ABC-123-A|10000001/);
    }
  });

  it('AC-R1: el TAG de José, el de María y un uuid inventado dan exactamente la misma respuesta 404', async () => {
    const pide = (id: string) => e.api(ana).get(`${R}/tags/${id}`);
    const inventado = await pide(randomUUID());
    expect(inventado.status).toBe(404);
    for (const ajeno of [e.ids.tags['norte:10000004'], e.ids.tags['norte:10000001'], e.ids.tags['sur:10000001']]) {
      const r = await pide(ajeno);
      expect([r.status, r.body]).toEqual([404, inventado.body]);
    }
  });

  it('AC-R1: completar el vehículo de María con la sesión de Ana da 404 y no escribe nada', async () => {
    const [{ id }] = (await e.admin.query("SELECT id FROM vehiculos WHERE placas = 'ABC-123-A'")).rows;
    const ajeno = await e.api(ana).post(`${R}/vehiculos/${id}/completar`, { marcaModelo: 'Hackeado' });
    const inventado = await e.api(ana).post(`${R}/vehiculos/${randomUUID()}/completar`, { marcaModelo: 'Hackeado' });
    expect([ajeno.status, ajeno.body]).toEqual([404, inventado.body]);
    expect((await e.admin.query('SELECT marca_modelo FROM vehiculos WHERE id = $1', [id])).rows[0].marca_modelo).toBe('Auto Demo');
    expect((await e.admin.query("SELECT count(*)::int AS n FROM bitacora WHERE cuenta_residente_id IS NOT NULL")).rows[0].n).toBe(0);
  });

  it('AC-R5: con dos titulares y ninguno elegido, las rutas de datos piden elegir (409) pero /yo y eliminar la cuenta funcionan', async () => {
    const celular = '8719200001';
    const a = await e.nuevoResidente(celular, 'Selector Uno');
    const b = await e.nuevoResidente(celular, 'Selector Dos');
    await e.activar(celular, 'clave-selector-1').then(async () => {
      // La sesión de la activación ya tenía 2 titulares: no hay activo
      const login = (await e.api().post(`${R}/sesion`, { celular, contrasena: 'clave-selector-1' })).body;
      expect(login.requiereElegirTitular).toBe(true);
      const t = e.api(login.token);
      for (const ruta of ['inicio', 'vehiculos', 'perfil', `tags/${randomUUID()}`]) {
        const r = await t.get(`${R}/${ruta}`);
        expect([ruta, r.status, r.body.codigo]).toEqual([ruta, 409, 'ELEGIR_TITULAR']);
      }
      expect((await t.get(`${R}/yo`)).status).toBe(200);
      // Elige uno y ve solo ese
      await t.put(`${R}/sesion/titular`, { titularId: b });
      expect((await t.get(`${R}/inicio`)).body.nombre).toBe('Selector Dos');
      await t.put(`${R}/sesion/titular`, { titularId: a });
      expect((await t.get(`${R}/inicio`)).body.nombre).toBe('Selector Uno');
      // Eliminar la cuenta no necesita titular
      const sinElegir = (await e.api().post(`${R}/sesion`, { celular, contrasena: 'clave-selector-1' })).body.token;
      expect((await e.api(sinElegir).post(`${R}/cuenta/eliminar`, { contrasena: 'clave-selector-1' })).status).toBe(204);
    });
  });
});
