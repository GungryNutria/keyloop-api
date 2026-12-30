import type { INestApplication } from '@nestjs/common';
import { Client } from 'pg';
import { CONTRASENA_F1R, CUERPO_PAGAR, appResidente, clienteResidenteWeb, cookieResidente, entrar, escenarioResidente } from './arnes';
import { openpayFalso, urlSandbox } from './openpay-falso';
import { PagosEnLinea1797276900000 } from '../src/db/migraciones/1797276900000-pagos-en-linea';
import { CELULARES_F1R } from '../src/db/semillas-f1r';
import { DataSource, type QueryRunner } from 'typeorm';

const R = '/api/v1/residente';
const IP = '198.51.100.23';
const DESCONOCIDO = '00000000-0000-4000-8000-000000000000';

/**
 * Spec 020 F2, T-2: el Pagar del portal (`POST /residente/pagos`) y el regreso (`GET /residente/pagos/:id`) con una pasarela falsa; la
 * tabla `pagos_en_linea` (RLS, trigger de lo congelado) y las políticas R2 de la pasarela en `tickets` y `bitacora`. Datos de F1 y F1-R
 * (María debe 10000001 y 10000002); hoy = 2026-12-05. Las pruebas van en orden.
 */
describe('pago en línea: Pagar y regreso (spec 020 F2, T-2)', () => {
  const falso = openpayFalso();
  let e: Awaited<ReturnType<typeof escenarioResidente>>;
  let app: Client;
  let maria: string;
  let ana: string;
  let pagoId: string;
  const norte = () => e.ids.privadas.norte;
  const empresa = () => e.ids.empresas.innovaccess;

  const entrarWeb = async (a: INestApplication, celular: string, contrasena: string, ip = IP) => {
    const r = await clienteResidenteWeb(a, undefined, ip).post(`${R}/sesion`, { celular, contrasena });
    expect(r.status).toBe(200);
    return cookieResidente(r) as string;
  };
  const pagar = (cookie: string, llave: string | null, cuerpo: object = CUERPO_PAGAR, a?: INestApplication) => {
    const r = clienteResidenteWeb(a ?? e.app, cookie, IP).post(`${R}/pagos`, cuerpo);
    return llave === null ? r : r.set('Idempotency-Key', llave);
  };
  /** Cierra (como superusuario) los pagos abiertos de María, para poder abrir otro. */
  const cerrarAbiertos = () => e.admin.query("UPDATE pagos_en_linea SET estado = 'rechazado', actualizado_en = now() WHERE titular_id = $1 AND estado IN ('creando', 'pendiente')", [e.ids.titulares.maria]);
  /** Corre `sql` como `keyloop_app` con ese contexto y siempre revierte; devuelve el número de filas o el código del error. */
  const comoApp = async (ctx: { rol: string; titularId?: string; cuentaId?: string }, sql: string, params: unknown[] = []) => {
    await app.query('BEGIN');
    try {
      await app.query(
        "SELECT set_config('app.empresa_id', $1, true), set_config('app.privadas', $2, true), set_config('app.privada_id', $3, true), set_config('app.rol', $4, true), set_config('app.titular_id', $5, true), set_config('app.cuenta_id', $6, true)",
        [empresa(), `{${norte()}}`, norte(), ctx.rol, ctx.titularId ?? '', ctx.cuentaId ?? ''],
      );
      return (await app.query(sql, params)).rowCount;
    } catch (x) {
      return (x as { code?: string }).code;
    } finally {
      await app.query('ROLLBACK');
    }
  };

  beforeAll(async () => {
    e = await escenarioResidente({ pasarela: falso.pasarela });
    await e.admin.query('UPDATE privadas SET pagos_en_linea_activo = true WHERE id = $1', [norte()]);
    app = new Client({ connectionString: e.base.urlApp });
    await app.connect();
    maria = await entrarWeb(e.app, CELULARES_F1R.maria, CONTRASENA_F1R);
    await e.activar(CELULARES_F1R.ana);
    ana = await entrarWeb(e.app, CELULARES_F1R.ana, 'clave-nueva-123');
  });
  afterAll(async () => {
    await app?.end();
    await e?.cerrar();
  });

  it('AC-2, S5, S17: el cargo lleva el total de lo que debe (el de la caja), order_id = pagoId, la URL de regreso de APP_ORIGEN y la IP del residente', async () => {
    const adeudo = (await e.web(maria, IP).get(`${R}/adeudo`)).body;
    const r = await pagar(maria, 'k-1').set('Host', 'otro.example');
    expect(r.status).toBe(201);
    pagoId = r.body.id;
    expect(r.body).toEqual({
      id: expect.any(String), estado: 'pendiente', medio: 'tarjeta', totalCentavos: adeudo.totalCentavos, cargoServicioCentavos: 0, importeCentavos: adeudo.totalCentavos,
      url: urlSandbox('trprueba0001'), spei: null, expiraEn: expect.any(String), ticketId: null,
      // T-2b: lo congelado con sus TAGs, sin folio ni motivo ni fechas de aplicación o reembolso; nada de la tarjeta.
      folio: null, periodo: '2027-01', motivo: null, creadoEn: expect.any(String), aplicadoEn: null, reembolsadoEn: null, division: null,
      recibidoCentavos: null, recibidoEn: null, aDevolverCentavos: null, claveRastreo: null,
      conceptos: [
        { tipo: 'mensual', tagId: e.ids.tags['norte:10000001'], numero: '10000001', unidad: null, desdeMes: '2026-12', hastaMes: '2026-12', meses: 1 },
        { tipo: 'mensual', tagId: e.ids.tags['norte:10000002'], numero: '10000002', unidad: null, desdeMes: '2026-10', hastaMes: '2026-12', meses: 3 },
      ],
    });
    expect(adeudo.totalCentavos).toBe(36000);
    expect(falso.cargos).toEqual([{
      medio: 'tarjeta', ordenId: pagoId, importe: '360.00', descripcion: 'Pago de cuotas Keyloop', cliente: { nombre: 'María Ejemplo', correo: 'maria.ejemplo@example.com' },
      urlRegreso: `http://localhost:5173/residente/pagos/${pagoId}`, ipCliente: IP,
    }]);
    expect(falso.cargos[0].descripcion).not.toMatch(/María|8710000001/);
    // 30 minutos de vigencia (Q10).
    expect(Math.abs(new Date(r.body.expiraEn).getTime() - Date.now() - 30 * 60_000)).toBeLessThan(60_000);
    const [fila] = (await e.admin.query(
      'SELECT estado, cargo_id, url_pago, ip_cliente, total_centavos::int AS total, borrador, periodo::text AS periodo, proveedor, llave, unidad_id, creado_por_cuenta IS NOT NULL AS cuenta FROM pagos_en_linea WHERE id = $1',
      [pagoId],
    )).rows;
    expect(fila).toEqual({
      estado: 'pendiente', cargo_id: 'trprueba0001', url_pago: urlSandbox('trprueba0001'), ip_cliente: IP, total: 36000, periodo: '2027-01-01', proveedor: 'openpay', llave: 'k-1', unidad_id: null, cuenta: true,
      borrador: { titularId: e.ids.titulares.maria, metodo: 'en_linea', renglones: [expect.objectContaining({ tagId: e.ids.tags['norte:10000001'] }), expect.objectContaining({ tagId: e.ids.tags['norte:10000002'] })] },
    });
    // La bitácora la firma la cuenta del residente.
    expect((await e.admin.query("SELECT accion, usuario_id, autor_sistema, cuenta_residente_id IS NOT NULL AS cuenta, despues FROM bitacora WHERE entidad = 'pago' AND entidad_id = $1", [pagoId])).rows)
      .toEqual([{ accion: 'crear', usuario_id: null, autor_sistema: null, cuenta: true, despues: { medio: 'tarjeta', totalCentavos: 36000, cargoServicioCentavos: 0, periodo: '2027-01', canal: 'web' } }]);
  });

  it('AC-2 / T-2b: el cuerpo no lleva montos ni titular (400), los términos son obligatorios (400) y sin Idempotency-Key tampoco; ninguno llega a Openpay', async () => {
    for (const cuerpo of [{}, { terminos: {} }, { ...CUERPO_PAGAR, totalCentavos: 1 }, { ...CUERPO_PAGAR, titularId: e.ids.titulares.ana }, { ...CUERPO_PAGAR, metodo: 'efectivo' }]) {
      const r = await pagar(maria, 'k-x', cuerpo);
      expect([r.status, r.body.codigo]).toEqual([400, 'VALIDACION']);
    }
    expect((await pagar(maria, null)).status).toBe(400);
    expect(falso.cargos).toHaveLength(1);
  });

  it('AC-3 / AC-4: la misma llave, u otra con el pago abierto vigente, devuelve el mismo pago sin otro cargo', async () => {
    for (const llave of ['k-1', 'k-2']) {
      const r = await pagar(maria, llave);
      expect([r.status, r.body.id, r.body.url]).toEqual([201, pagoId, urlSandbox('trprueba0001')]);
    }
    expect(falso.cargos).toHaveLength(1);
    expect((await e.admin.query('SELECT count(*)::int AS n FROM pagos_en_linea')).rows[0].n).toBe(1);
  });

  it('spec 055 (AC-9): con el Bearer de la app el Pagar devuelve el pago ya abierto en la web, sin otro cargo', async () => {
    const { token } = (await e.api(undefined, '203.0.113.70').post(`${R}/sesion`, { celular: CELULARES_F1R.maria, contrasena: CONTRASENA_F1R })).body;
    const r = await e.api(token).post(`${R}/pagos`, CUERPO_PAGAR).set('Idempotency-Key', 'app-1');
    expect([r.status, r.body.id]).toEqual([201, pagoId]);
    expect(falso.cargos).toHaveLength(1);
  });

  it('S14: con la cookie, un Origin ajeno o sin Origin es 403 ORIGEN_INVALIDO', async () => {
    for (const origen of ['https://otro.example', null]) {
      const r = await clienteResidenteWeb(e.app, maria, IP, origen).post(`${R}/pagos`, CUERPO_PAGAR).set('Idempotency-Key', 'k-origen');
      expect([r.status, r.body.codigo]).toEqual([403, 'ORIGEN_INVALIDO']);
      const c = await clienteResidenteWeb(e.app, maria, IP, origen).post(`${R}/pagos/${pagoId}/cancelar`);
      expect([c.status, c.body.codigo]).toEqual([403, 'ORIGEN_INVALIDO']);
    }
    expect(falso.cargos).toHaveLength(1);
  });

  it('AC-17 / S7: el regreso muestra el pago propio; uno ajeno y uno inexistente dan el mismo 404', async () => {
    const propio = await e.web(maria, IP).get(`${R}/pagos/${pagoId}`);
    expect([propio.status, propio.body.id, propio.body.estado]).toEqual([200, pagoId, 'pendiente']);
    const ajeno = await e.web(ana, IP).get(`${R}/pagos/${pagoId}`);
    const inexistente = await e.web(ana, IP).get(`${R}/pagos/${DESCONOCIDO}`);
    expect([ajeno.status, ajeno.body]).toEqual([404, inexistente.body]);
    expect(inexistente.status).toBe(404);
  });

  it('S1 (parcial, T-2): con la privada apagada el Pagar responde 422 pero el regreso sigue respondiendo', async () => {
    await e.admin.query('UPDATE privadas SET pagos_en_linea_activo = false WHERE id = $1', [norte()]);
    try {
      await cerrarAbiertos();
      const r = await pagar(maria, 'k-apagada');
      expect([r.status, r.body.codigo]).toEqual([422, 'PAGO_EN_LINEA_NO_DISPONIBLE']);
      expect((await e.web(maria, IP).get(`${R}/pagos/${pagoId}`)).status).toBe(200);
      expect(falso.cargos).toHaveLength(1);
    } finally {
      await e.admin.query('UPDATE privadas SET pagos_en_linea_activo = true WHERE id = $1', [norte()]);
    }
  });

  it('S1 (parcial, T-2): con PAGOS_EN_LINEA_MODO apagado el Pagar es 422 y el regreso sigue respondiendo', async () => {
    const apagada = await appResidente(e.base.urlApp);
    try {
      const cookie = await entrarWeb(apagada.app, CELULARES_F1R.maria, CONTRASENA_F1R, '203.0.113.71');
      const r = await pagar(cookie, 'k-modo', CUERPO_PAGAR, apagada.app);
      expect([r.status, r.body.codigo]).toEqual([422, 'PAGO_EN_LINEA_NO_DISPONIBLE']);
      expect((await clienteResidenteWeb(apagada.app, cookie, IP).get(`${R}/pagos/${pagoId}`)).status).toBe(200);
    } finally {
      await apagada.app.close();
    }
  });

  it('S4: una URL de pago fuera del host de Openpay no se entrega; el pago queda abierto con su cargo', async () => {
    await cerrarAbiertos();
    falso.responder = () => ({ ok: true, valor: { id: 'trajeno', estado: 'charge_pending', url: 'https://otro.example/v1/x/charges/trajeno/card_capture', spei: null } });
    const r = await pagar(maria, 'k-s4');
    expect([r.status, r.body.estado, r.body.url]).toEqual([201, 'pendiente', null]);
    expect((await e.admin.query('SELECT cargo_id, url_pago, motivo FROM pagos_en_linea WHERE id = $1', [r.body.id])).rows).toEqual([{ cargo_id: 'trajeno', url_pago: null, motivo: 'URL_PAGO_INVALIDA' }]);
  });

  it('un rechazo de Openpay es 502 y cierra el intento; un timeout es 502 y lo deja en creando (el barrido lo busca en la T-3)', async () => {
    await cerrarAbiertos();
    falso.responder = () => ({ ok: false, motivo: 'http', estado: 400, codigo: 1001 });
    const a = await pagar(maria, 'k-rechazo');
    expect([a.status, a.body.codigo]).toEqual([502, 'PASARELA_FALLO']);
    expect((await e.admin.query("SELECT estado FROM pagos_en_linea WHERE llave = 'k-rechazo'")).rows).toEqual([{ estado: 'rechazado' }]);
    falso.responder = () => ({ ok: false, motivo: 'timeout', estado: null, codigo: null });
    expect((await pagar(maria, 'k-timeout')).status).toBe(502);
    expect((await e.admin.query("SELECT estado, cargo_id FROM pagos_en_linea WHERE llave = 'k-timeout'")).rows).toEqual([{ estado: 'creando', cargo_id: null }]);
  });

  it('S11 (discriminante): lo congelado no cambia ni con el rol pasarela (42501); el estado sí', async () => {
    const pasarela = { rol: 'pasarela' };
    for (const sql of [
      'UPDATE pagos_en_linea SET total_centavos = 1 WHERE id = $1',
      "UPDATE pagos_en_linea SET borrador = '{}' WHERE id = $1",
      "UPDATE pagos_en_linea SET proveedor = 'clip' WHERE id = $1",
      "UPDATE pagos_en_linea SET cargo_id = 'otro' WHERE id = $1",
      'UPDATE pagos_en_linea SET id = gen_random_uuid() WHERE id = $1',
      'UPDATE pagos_en_linea SET titular_id = $2 WHERE id = $1',
    ]) expect([sql, await comoApp(pasarela, sql, sql.includes('$2') ? [pagoId, e.ids.titulares.ana] : [pagoId])]).toEqual([sql, '42501']);
    expect(await comoApp(pasarela, "UPDATE pagos_en_linea SET estado = 'expirado', actualizado_en = now() WHERE id = $1", [pagoId])).toBe(1);
    // Ni el dueño de la tabla borra un pago.
    await expect(e.admin.query('DELETE FROM pagos_en_linea WHERE id = $1', [pagoId])).rejects.toMatchObject({ code: '42501' });
    await expect(e.admin.query('TRUNCATE pagos_en_linea CASCADE')).rejects.toMatchObject({ code: '42501' });
  });

  it('S12 / AC-17: solo la pasarela escribe: el panel no inserta ni actualiza (42501) y el residente no inserta (42501) ni actualiza (0 filas)', async () => {
    const insertar = `INSERT INTO pagos_en_linea (empresa_id, privada_id, titular_id, creado_por_cuenta, llave, borrador, total_centavos, periodo, expira_en)
      VALUES ($1, $2, $3, gen_random_uuid(), 'k-rol', '{}', 9000, '2027-01-01', now())`;
    const params = [empresa(), norte(), e.ids.titulares.maria];
    for (const rol of ['administrador', 'supervisor', 'cajero']) {
      expect([rol, await comoApp({ rol }, insertar, params)]).toEqual([rol, '42501']);
      expect([rol, await comoApp({ rol }, "UPDATE pagos_en_linea SET estado = 'expirado' WHERE id = $1", [pagoId])]).toEqual([rol, '42501']);
    }
    const residente = { rol: 'residente', titularId: e.ids.titulares.maria, cuentaId: DESCONOCIDO };
    expect(await comoApp(residente, insertar, params)).toBe('42501');
    expect(await comoApp(residente, "UPDATE pagos_en_linea SET estado = 'expirado' WHERE id = $1", [pagoId])).toBe(0);
    expect(await comoApp(residente, 'DELETE FROM pagos_en_linea WHERE id = $1', [pagoId])).toBe('42501');
    // La pasarela sí (para Ana, que no tiene un pago abierto: María ya tiene uno y el índice parcial lo impediría con 23505).
    expect(await comoApp({ rol: 'pasarela' }, insertar, [empresa(), norte(), e.ids.titulares.ana])).toBe(1);
  });

  it('R2: un ticket o una bitácora firmados por la pasarela solo los inserta el rol pasarela', async () => {
    const ticket = `INSERT INTO tickets (empresa_id, privada_id, folio, estado, titular_id, cajero_id, autor_sistema, tarifa_id, metodo, subtotal_centavos, extras_centavos, base_iva_centavos, iva_centavos, total_centavos, idempotency_key)
      SELECT $1, $2, 990777, 'vigente', $3, NULL, 'pasarela', t.id, 'en_linea', 9000, 0, 9000, 0, 9000, 'en_linea:r2' FROM tarifas t WHERE t.privada_id = $2 LIMIT 1`;
    const bitacora = "INSERT INTO bitacora (empresa_id, privada_id, usuario_id, autor_sistema, entidad, entidad_id, accion) VALUES ($1, $2, NULL, 'pasarela', 'ticket', 'x', 'crear')";
    const params = [empresa(), norte(), e.ids.titulares.maria];
    for (const rol of ['administrador', 'cajero', 'tarea']) {
      expect([rol, await comoApp({ rol }, ticket, params)]).toEqual([rol, '42501']);
      expect([rol, await comoApp({ rol }, bitacora, params.slice(0, 2))]).toEqual([rol, '42501']);
    }
    expect(await comoApp({ rol: 'pasarela' }, ticket, params)).toBe(1);
    expect(await comoApp({ rol: 'pasarela' }, bitacora, params.slice(0, 2))).toBe(1);
    // Lo de siempre sigue igual: el panel firma con su usuario.
    expect(await comoApp({ rol: 'cajero' }, "INSERT INTO bitacora (empresa_id, privada_id, usuario_id, entidad, entidad_id, accion) VALUES ($1, $2, $3, 'ticket', 'x', 'crear')", [empresa(), norte(), e.ids.usuarios['caja.norte']])).toBe(1);
  });

  it('AC-27 / H6 (discriminante): mientras la api espera a Openpay no hay transacción abierta ni conexión retenida (pool de 1)', async () => {
    await cerrarAbiertos();
    const uno = await appResidente(e.base.urlApp, { pasarela: falso.pasarela, poolMax: 1 });
    try {
      const cookie = await entrarWeb(uno.app, CELULARES_F1R.maria, CONTRASENA_F1R, '203.0.113.72');
      // Dentro de la llamada a la pasarela: (1) ningún backend de keyloop_app de esta base está «idle in transaction» y (2) la única
      // conexión del pool está libre (una consulta por el mismo DataSource responde antes de 3 s). Con el HTTP dentro de un tramo, las dos fallan.
      let durante: { enTransaccion: number; pool: string } | null = null;
      const ds = uno.app.get(DataSource);
      falso.responder = async (_d, normal) => {
        const { rows } = await e.admin.query(
          "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND usename = 'keyloop_app' AND state LIKE 'idle in transaction%'",
        );
        const pool = await Promise.race([ds.query('SELECT 1').then(() => 'libre'), new Promise<string>((ok) => setTimeout(() => ok('ocupado'), 3000))]);
        durante = { enTransaccion: rows[0].n, pool };
        return normal();
      };
      const r = await pagar(cookie, 'k-pool', CUERPO_PAGAR, uno.app).timeout(15_000);
      expect(durante).toEqual({ enTransaccion: 0, pool: 'libre' });
      expect([r.status, r.body.estado]).toEqual([201, 'pendiente']);
      expect((await clienteResidenteWeb(uno.app, cookie, IP).get(`${R}/pagos/${r.body.id}`).timeout(15_000)).status).toBe(200);
    } finally {
      await uno.app.close();
    }
  });

  it('AC-5: el 6.º intento de la cuenta en una hora es 429 y no llega a Openpay', async () => {
    const intentos = async () => (await e.admin.query('SELECT count(*)::int AS n FROM pagos_en_linea WHERE titular_id = $1 AND creado_en > now() - interval \'1 hour\'', [e.ids.titulares.maria])).rows[0].n as number;
    let i = 0;
    while ((await intentos()) < 5) {
      await cerrarAbiertos();
      expect((await pagar(maria, `k-limite-${i++}`)).status).toBe(201);
    }
    await cerrarAbiertos();
    const antes = falso.cargos.length;
    const r = await pagar(maria, 'k-limite-6');
    expect([r.status, r.body.codigo]).toEqual([429, 'DEMASIADOS_INTENTOS']);
    expect(falso.cargos).toHaveLength(antes);
  });

  it('la migración no se revierte con pagos en línea (55000)', async () => {
    const owner = new Client({ connectionString: e.base.urlOwner });
    await owner.connect();
    try {
      await owner.query('BEGIN');
      const qr = { query: (sql: string, p?: unknown[]) => owner.query(sql, p).then((x) => x.rows) } as unknown as QueryRunner;
      await expect(new PagosEnLinea1797276900000().down(qr)).rejects.toMatchObject({ code: '55000' });
    } finally {
      await owner.query('ROLLBACK');
      await owner.end();
    }
  });
});

/**
 * AC-3 / AC-4 (carreras, patrón de `cobro-por-casa.e2e-spec.ts`): POST simultáneos con `Promise.all`. La privada cobra por casa
 * (`por_unidad`, cuota de casa): María sola en UNO-A-101; Ana y José comparten UNO-B-204 (tags de jul 2026: la casa debe).
 */
describe('pago en línea: carreras (spec 020 F2, T-2, AC-3/AC-4)', () => {
  const falso = openpayFalso();
  let e: Awaited<ReturnType<typeof escenarioResidente>>;
  const cookies: Record<'maria' | 'ana' | 'jose', string> = { maria: '', ana: '', jose: '' };
  const titulares = () => [e.ids.titulares.maria, e.ids.titulares.ana, e.ids.titulares.jose];
  const pagar = (cookie: string, llave: string, ip: string) => clienteResidenteWeb(e.app, cookie, ip).post(`${R}/pagos`, CUERPO_PAGAR).set('Idempotency-Key', llave);
  const cerrarAbiertos = () => e.admin.query("UPDATE pagos_en_linea SET estado = 'rechazado', actualizado_en = now() WHERE titular_id = ANY($1) AND estado IN ('creando', 'pendiente')", [titulares()]);
  const sinErrorDeServidor = (rs: { status: number }[]) => expect(rs.map((r) => r.status).filter((s) => s >= 500)).toEqual([]);
  const web = async (celular: string, contrasena: string, ip: string) => {
    const r = await clienteResidenteWeb(e.app, undefined, ip).post(`${R}/sesion`, { celular, contrasena });
    expect(r.status).toBe(200);
    return cookieResidente(r) as string;
  };

  beforeAll(async () => {
    e = await escenarioResidente({ pasarela: falso.pasarela });
    const { privadas } = e.ids;
    const panel = await entrar(e.app, 'admin.demo');
    if (panel.res.body.requiereElegirPrivada) await panel.api.put('/api/v1/sesion/privada', { privadaId: privadas.norte });
    const tarifa = await panel.api.post('/api/v1/tarifas', {
      mensualResidente: 9000, mensualProveedor: 11500, mensualPersonalEspecial: 0, cicloEscolar: 20000, nuevoTag: 20000, reposicion: 15000, portaTag: 3000,
      ivaBp: 1600, mensualUnidad: 25000,
    });
    expect(tarifa.status).toBe(201);
    expect((await panel.api.patch('/api/v1/configuracion', { modalidadCobro: 'por_unidad' })).status).toBe(200);
    await e.admin.query('UPDATE privadas SET pagos_en_linea_activo = true WHERE id = $1', [privadas.norte]);
    // En F1-R Ana está al corriente: la casa UNO-B-204 (y sus TAGs, su espejo) queda pagada hasta octubre para que deba la cuota de casa.
    const casa = (await e.admin.query("SELECT id FROM unidades WHERE clave = 'UNO-B-204'")).rows[0].id;
    await e.admin.query("UPDATE unidades SET pagado_hasta = '2026-10-01' WHERE id = $1", [casa]);
    await e.admin.query(
      "UPDATE tags SET pagado_hasta = '2026-10-01' WHERE titular_id IN (SELECT id FROM titulares WHERE unidad_id = $1 AND tipo = 'residente' AND estado = 'activo') AND NOT sin_cobro AND estado_admin <> 'cancelado'",
      [casa],
    );
    // José, con celular y correo para entrar y pagar.
    await e.admin.query("UPDATE titulares SET celular = '8710000004', correo = 'jose.muestra@example.com' WHERE id = $1", [e.ids.titulares.jose]);
    await e.activar(CELULARES_F1R.ana);
    await e.activar('8710000004', 'clave-nueva-123', '203.0.113.51');
    cookies.maria = await web(CELULARES_F1R.maria, CONTRASENA_F1R, '198.51.100.31');
    cookies.ana = await web(CELULARES_F1R.ana, 'clave-nueva-123', '198.51.100.32');
    cookies.jose = await web('8710000004', 'clave-nueva-123', '198.51.100.33');
  });
  afterAll(async () => {
    await e?.cerrar();
  });

  it('(a) dos POST a la vez de la misma cuenta con llaves distintas: el mismo pago, 1 fila y 1 cargo', async () => {
    for (let i = 0; i < 3; i++) {
      await cerrarAbiertos();
      const antes = falso.cargos.length;
      const rs = await Promise.all([pagar(cookies.maria, `a-${i}-1`, '198.51.100.31'), pagar(cookies.maria, `a-${i}-2`, '198.51.100.31')]);
      sinErrorDeServidor(rs);
      expect([i, rs.map((r) => r.status), rs[0].body.id === rs[1].body.id]).toEqual([i, [201, 201], true]);
      const filas = (await e.admin.query("SELECT count(*)::int AS n FROM pagos_en_linea WHERE titular_id = $1 AND llave LIKE $2", [e.ids.titulares.maria, `a-${i}-%`])).rows[0].n;
      expect([i, filas, falso.cargos.length - antes]).toEqual([i, 1, 1]);
    }
  });

  it('(b) dos titulares de la misma casa a la vez: un 201 y un 409 PAGO_EN_CURSO, 1 cargo y el pago lleva la casa', async () => {
    for (let i = 0; i < 3; i++) {
      await cerrarAbiertos();
      const antes = falso.cargos.length;
      const rs = await Promise.all([pagar(cookies.ana, `b-${i}-ana`, '198.51.100.32'), pagar(cookies.jose, `b-${i}-jose`, '198.51.100.33')]);
      sinErrorDeServidor(rs);
      expect([i, rs.map((r) => `${r.status} ${r.body.codigo ?? ''}`.trim()).sort()]).toEqual([i, ['201', '409 PAGO_EN_CURSO']]);
      const ganador = rs.find((r) => r.status === 201)?.body.id;
      const filas = (await e.admin.query("SELECT id, unidad_id FROM pagos_en_linea WHERE llave LIKE $1", [`b-${i}-%`])).rows;
      expect([i, filas.length, filas[0]?.id === ganador, filas[0]?.unidad_id]).toEqual([i, 1, true, expect.any(String)]);
      expect([i, falso.cargos.length - antes]).toEqual([i, 1]);
    }
  });

  it('(g) spec 025, frame 05: la vista previa de la casa trae `tagsIncluidos` = los TAGs que cubre la cuota y el nulo de los TAGs va en pagos-spei', async () => {
    await cerrarAbiertos();
    const casa = (await e.admin.query("SELECT id FROM unidades WHERE clave = 'UNO-B-204'")).rows[0].id;
    const cubiertos = (await e.admin.query(
      "SELECT count(*)::int AS n FROM tags WHERE titular_id IN (SELECT id FROM titulares WHERE unidad_id = $1 AND tipo = 'residente' AND estado = 'activo') AND NOT sin_cobro AND estado_admin <> 'cancelado'", [casa],
    )).rows[0].n as number;
    expect(cubiertos).toBeGreaterThan(1);
    const r = await clienteResidenteWeb(e.app, cookies.ana, '198.51.100.32').get(`${R}/pagos/a-pagar`);
    expect(r.status).toBe(200);
    const cuota = r.body.renglones.filter((x: { tipo: string }) => x.tipo === 'cuota_unidad');
    expect(cuota.map((x: { unidad: string; tagsIncluidos: number }) => [x.unidad, x.tagsIncluidos])).toEqual([['UNO-B-204', cubiertos]]);
    // En la privada por casa no hay renglones de TAG (los cubre la cuota); el nulo de los renglones de TAG se prueba en pagos-spei.e2e-spec.ts.
    expect(r.body.renglones).toHaveLength(1);
  });
});

/**
 * S18 (decisión del Chief, 2026-12-19): $5,000.00 por pago y $20,000.00 al día por privada (pagos no rechazados ni expirados del día
 * local). María debe solo el mes de 10000001 (10000002 queda pagado), así que su total es la tarifa mensual: justo en el tope y un
 * centavo arriba.
 */
describe('pago en línea: topes (spec 020 F2, S18)', () => {
  const falso = openpayFalso();
  let e: Awaited<ReturnType<typeof escenarioResidente>>;
  let maria: string;
  let tokenApp: string;
  let panel: Awaited<ReturnType<typeof entrar>>;
  const IP_TOPE = '198.51.100.41';
  const tarifa = async (mensual: number) => {
    const r = await panel.api.post('/api/v1/tarifas', {
      mensualResidente: mensual, mensualProveedor: 11500, mensualPersonalEspecial: 0, cicloEscolar: 20000, nuevoTag: 20000, reposicion: 15000, portaTag: 3000,
      ivaBp: 1600,
    });
    expect(r.status).toBe(201);
    // Sin esto la prueba no probaría el borde: el total del Pagar es el del adeudo.
    expect((await e.web(maria, IP_TOPE).get(`${R}/adeudo`)).body.totalCentavos).toBe(mensual);
  };
  const pagar = (llave: string) => clienteResidenteWeb(e.app, maria, IP_TOPE).post(`${R}/pagos`, CUERPO_PAGAR).set('Idempotency-Key', llave);
  /** Spec 055 (AC-9): lo mismo con la sesión de la app de María. */
  const pagarApp = (llave: string) => e.api(tokenApp, IP_TOPE).post(`${R}/pagos`, CUERPO_PAGAR).set('Idempotency-Key', llave);
  const cerrarDeMaria = () => e.admin.query("UPDATE pagos_en_linea SET estado = 'rechazado', actualizado_en = now() WHERE titular_id = $1 AND estado IN ('creando', 'pendiente')", [e.ids.titulares.maria]);
  const relleno = (estado: string, total: number, hace = '0 days') =>
    e.admin.query(
      `INSERT INTO pagos_en_linea (empresa_id, privada_id, titular_id, creado_por_cuenta, llave, estado, borrador, total_centavos, periodo, expira_en, creado_en)
       VALUES ($1, $2, $3, gen_random_uuid(), gen_random_uuid()::text, $4, '{}', $5, '2027-01-01', now(), now() - $6::interval)`,
      [e.ids.empresas.innovaccess, e.ids.privadas.norte, e.ids.titulares.ana, estado, total, hace],
    );
  const filasDeMaria = async () => (await e.admin.query('SELECT count(*)::int AS n FROM pagos_en_linea WHERE titular_id = $1', [e.ids.titulares.maria])).rows[0].n as number;

  beforeAll(async () => {
    e = await escenarioResidente({ pasarela: falso.pasarela });
    panel = await entrar(e.app, 'admin.demo');
    if (panel.res.body.requiereElegirPrivada) await panel.api.put('/api/v1/sesion/privada', { privadaId: e.ids.privadas.norte });
    await e.admin.query('UPDATE privadas SET pagos_en_linea_activo = true WHERE id = $1', [e.ids.privadas.norte]);
    await e.admin.query("UPDATE tags SET pagado_hasta = '2027-12-01' WHERE id = $1", [e.ids.tags['norte:10000002']]);
    const r = await clienteResidenteWeb(e.app, undefined, IP_TOPE).post(`${R}/sesion`, { celular: CELULARES_F1R.maria, contrasena: CONTRASENA_F1R });
    maria = cookieResidente(r) as string;
    tokenApp = (await e.api(undefined, IP_TOPE).post(`${R}/sesion`, { celular: CELULARES_F1R.maria, contrasena: CONTRASENA_F1R })).body.token as string;
    expect(tokenApp).toBeTruthy();
  });
  afterAll(async () => {
    await e?.cerrar();
  });

  it('por pago: justo $5,000.00 crea el cargo; $5,000.01 es 422 TOPE_EXCEDIDO sin fila ni cargo, en la web y en la app', async () => {
    await tarifa(500000);
    const ok = await pagar('tope-1');
    expect([ok.status, ok.body.totalCentavos, falso.cargos.map((c) => c.importe)]).toEqual([201, 500000, ['5000.00']]);
    await cerrarDeMaria();
    await tarifa(500001);
    const arriba = await pagar('tope-2');
    expect([arriba.status, arriba.body.codigo]).toEqual([422, 'TOPE_EXCEDIDO']);
    expect(arriba.body.mensaje).toMatch(/caja/);
    const app = await pagarApp('tope-app');
    expect([app.status, app.body]).toEqual([422, arriba.body]);
    expect([await filasDeMaria(), falso.cargos.length]).toEqual([1, 1]);
  });

  it('al día por privada: justo $20,000.00 crea el cargo; un centavo arriba es 422 sin fila ni cargo, en la web y en la app (rechazados, expirados y de otro día no cuentan)', async () => {
    await cerrarDeMaria();
    await tarifa(100000);
    await relleno('por_reembolsar', 1_900_000);
    await relleno('rechazado', 1_000_000);
    await relleno('expirado', 1_000_000);
    await relleno('por_reembolsar', 1_000_000, '2 days');
    // Los de María de la prueba anterior ya están rechazados: hoy suma 1,900,000 + 100,000 = 2,000,000.
    const justo = await pagar('dia-1');
    expect([justo.status, justo.body.totalCentavos]).toEqual([201, 100000]);
    await cerrarDeMaria();
    await relleno('por_reembolsar', 1);
    const antes = [await filasDeMaria(), falso.cargos.length];
    const arriba = await pagar('dia-2');
    expect([arriba.status, arriba.body.codigo]).toEqual([422, 'TOPE_EXCEDIDO']);
    const app = await pagarApp('dia-app');
    expect([app.status, app.body.codigo]).toEqual([422, 'TOPE_EXCEDIDO']);
    expect([await filasDeMaria(), falso.cargos.length]).toEqual(antes);
  });
});
