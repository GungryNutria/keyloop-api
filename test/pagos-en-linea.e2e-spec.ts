import type { INestApplication } from '@nestjs/common';
import { Client } from 'pg';
import { CONTRASENA_F1R, appResidente, clienteResidenteWeb, cookieResidente, escenarioResidente } from './arnes';
import { openpayFalso, urlSandbox } from './openpay-falso';
import { PagosEnLinea1797276900000 } from '../src/db/migraciones/1797276900000-pagos-en-linea';
import { CELULARES_F1R } from '../src/db/semillas-f1r';
import type { QueryRunner } from 'typeorm';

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
  const pagar = (cookie: string, llave: string | null, cuerpo: object = {}, a?: INestApplication) => {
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
    expect(r.body).toEqual({ id: expect.any(String), estado: 'pendiente', totalCentavos: adeudo.totalCentavos, url: urlSandbox('trprueba0001'), expiraEn: expect.any(String), ticketId: null });
    expect(adeudo.totalCentavos).toBe(36000);
    expect(falso.cargos).toEqual([{
      ordenId: pagoId, importe: '360.00', descripcion: 'Pago de cuotas Keyloop', cliente: { nombre: 'María Ejemplo', correo: 'maria.ejemplo@example.com' },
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
      .toEqual([{ accion: 'crear', usuario_id: null, autor_sistema: null, cuenta: true, despues: { totalCentavos: 36000, periodo: '2027-01' } }]);
  });

  it('AC-2: el cuerpo no lleva montos ni titular (400) y sin Idempotency-Key tampoco; ninguno llega a Openpay', async () => {
    for (const cuerpo of [{ totalCentavos: 1 }, { titularId: e.ids.titulares.ana }, { metodo: 'efectivo' }]) {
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

  it('S13: con el Bearer de la app es 403 PAGO_SOLO_WEB y no llega a Openpay', async () => {
    const { token } = (await e.api(undefined, '203.0.113.70').post(`${R}/sesion`, { celular: CELULARES_F1R.maria, contrasena: CONTRASENA_F1R })).body;
    const r = await e.api(token).post(`${R}/pagos`, {}).set('Idempotency-Key', 'app-1');
    expect([r.status, r.body.codigo]).toEqual([403, 'PAGO_SOLO_WEB']);
    expect(falso.cargos).toHaveLength(1);
  });

  it('S14: con la cookie, un Origin ajeno o sin Origin es 403 ORIGEN_INVALIDO', async () => {
    for (const origen of ['https://otro.example', null]) {
      const r = await clienteResidenteWeb(e.app, maria, IP, origen).post(`${R}/pagos`, {}).set('Idempotency-Key', 'k-origen');
      expect([r.status, r.body.codigo]).toEqual([403, 'ORIGEN_INVALIDO']);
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
      const r = await pagar(cookie, 'k-modo', {}, apagada.app);
      expect([r.status, r.body.codigo]).toEqual([422, 'PAGO_EN_LINEA_NO_DISPONIBLE']);
      expect((await clienteResidenteWeb(apagada.app, cookie, IP).get(`${R}/pagos/${pagoId}`)).status).toBe(200);
    } finally {
      await apagada.app.close();
    }
  });

  it('S4: una URL de pago fuera del host de Openpay no se entrega; el pago queda abierto con su cargo', async () => {
    await cerrarAbiertos();
    falso.responder = () => ({ ok: true, valor: { id: 'trajeno', estado: 'charge_pending', url: 'https://otro.example/v1/x/charges/trajeno/card_capture' } });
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

  it('AC-27 (discriminante): con un pool de 1 conexión el Pagar y el regreso responden (ninguna transacción anidada ni abierta durante el HTTP)', async () => {
    await cerrarAbiertos();
    const uno = await appResidente(e.base.urlApp, { pasarela: falso.pasarela, poolMax: 1 });
    try {
      const cookie = await entrarWeb(uno.app, CELULARES_F1R.maria, CONTRASENA_F1R, '203.0.113.72');
      const r = await pagar(cookie, 'k-pool', {}, uno.app).timeout(15_000);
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
