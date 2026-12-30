import { hash } from '@node-rs/argon2';
import { Client } from 'pg';
import { AVISO_VIGENTE, cookieResidente, escenarioResidente, TERMINOS_VIGENTE } from './arnes';

const R = '/api/v1/residente';
/** Una versión anterior inventada: una cuenta que solo la aceptó debe volver a aceptar la vigente. */
const ANTERIOR = { version: '2026-12-20', sha256: 'c'.repeat(64) };
const FIRMA = 'residente_aceptar_terminos(uuid, text, text, text, text, text)';

/**
 * Spec 025 (T-5): términos y condiciones del portal del residente, con la mecánica del aviso de privacidad (spec 023). El aislamiento
 * (RLS forzado, 4 `residente_*`, sin grants para la app) está en residente-aislamiento.
 */
describe('términos y condiciones (spec 025, T-5)', () => {
  let e: Awaited<ReturnType<typeof escenarioResidente>>;

  beforeAll(async () => {
    e = await escenarioResidente();
  });
  afterAll(() => e.cerrar());

  const cuentas = async (celular: string) => (await e.admin.query('SELECT count(*)::int AS n FROM cuentas_residente WHERE celular = $1', [celular])).rows[0].n as number;
  const evidencia = async (celular: string) =>
    (await e.admin.query('SELECT cuenta_id, celular, version, texto_sha256, ip, canal, momento, aceptado_en FROM terminos_aceptaciones WHERE celular = $1 ORDER BY aceptado_en, version', [celular])).rows;
  const evidenciaAviso = async (celular: string) => (await e.admin.query('SELECT version, momento FROM avisos_privacidad_aceptaciones WHERE celular = $1', [celular])).rows;
  /** Un residente nuevo con su código de activar ya verificado; devuelve la verificación y el cliente con esa IP. */
  const verificado = async (celular: string, ip: string) => {
    await e.nuevoResidente(celular);
    const c = e.api(undefined, ip);
    await c.post(`${R}/acceso/celular`, { celular });
    const v = await c.post(`${R}/acceso/verificar`, { celular, proposito: 'activar', codigo: e.ultimoCodigo(celular) });
    return { c, verificacion: v.body.verificacion as string };
  };
  /** Una cuenta que ya aceptó el aviso vigente pero ninguna versión de los términos (las de antes de la 025). Devuelve el token de la app. */
  const cuentaSinTerminos = async (celular: string, contrasena = 'clave-sin-tyc-1') => {
    await e.nuevoResidente(celular);
    await e.admin.query('INSERT INTO cuentas_residente (celular, hash) VALUES ($1, $2)', [celular, await hash(contrasena)]);
    await e.aceptarAviso(celular);
    const r = await e.api().post(`${R}/sesion`, { celular, contrasena });
    expect(r.status).toBe(200);
    return r.body.token as string;
  };

  it('activar con el aviso y sin terminos → 400 (terminos, requerido), sin cuenta ni evidencia; la misma verificación sirve después con los dos', async () => {
    const celular = '8719250001';
    const { c, verificacion } = await verificado(celular, '203.0.113.151');
    const cuerpo = { celular, proposito: 'activar', verificacion, contrasena: 'clave-tyc-1', avisoPrivacidad: AVISO_VIGENTE };
    const sin = await c.post(`${R}/acceso/contrasena`, cuerpo);
    expect([sin.status, sin.body.codigo, sin.body.campos]).toEqual([400, 'VALIDACION', [expect.objectContaining({ campo: 'terminos', codigo: 'requerido' })]]);
    const ninguno = await c.post(`${R}/acceso/contrasena`, { ...cuerpo, avisoPrivacidad: undefined });
    expect(ninguno.body.campos.map((x: { campo: string }) => x.campo)).toEqual(['avisoPrivacidad', 'terminos']);
    expect(await cuentas(celular)).toBe(0);
    expect(await evidenciaAviso(celular)).toEqual([]);
    const con = await c.post(`${R}/acceso/contrasena`, { ...cuerpo, terminos: TERMINOS_VIGENTE });
    expect([con.status, con.body.terminos, con.body.avisoPrivacidad]).toEqual([200, { vigente: TERMINOS_VIGENTE.version, aceptado: true }, { vigente: AVISO_VIGENTE.version, aceptado: true }]);
    expect(await cuentas(celular)).toBe(1);
  });

  it('con otra versión u otro hash → 409 TERMINOS_DESACTUALIZADOS, sin cuenta; mal formado → 400', async () => {
    const celular = '8719250002';
    const { c, verificacion } = await verificado(celular, '203.0.113.152');
    const cuerpo = { celular, proposito: 'activar', verificacion, contrasena: 'clave-tyc-2', avisoPrivacidad: AVISO_VIGENTE };
    for (const terminos of [{ ...TERMINOS_VIGENTE, version: ANTERIOR.version }, { ...TERMINOS_VIGENTE, sha256: ANTERIOR.sha256 }]) {
      const r = await c.post(`${R}/acceso/contrasena`, { ...cuerpo, terminos });
      expect([r.status, r.body.codigo, r.body.mensaje]).toEqual([409, 'TERMINOS_DESACTUALIZADOS', 'Actualizamos los términos y condiciones. Recarga la página.']);
    }
    const mal = await c.post(`${R}/acceso/contrasena`, { ...cuerpo, terminos: { version: 'ayer', sha256: 'x' } });
    expect([mal.status, mal.body.campos.map((x: { campo: string }) => x.campo).sort()]).toEqual([400, ['terminos.sha256', 'terminos.version']]);
    expect(await cuentas(celular)).toBe(0);
    expect((await c.post(`${R}/acceso/contrasena`, { ...cuerpo, terminos: TERMINOS_VIGENTE })).status).toBe(200); // la verificación no se gastó
  });

  it('con los dos vigentes → 200 y una fila de evidencia de cada documento (registro) con la IP de @Ip()', async () => {
    const celular = '8719250003';
    const ip = '203.0.113.153';
    const { c, verificacion } = await verificado(celular, ip);
    const [{ antes }] = (await e.admin.query('SELECT clock_timestamp() AS antes')).rows;
    const r = await c.post(`${R}/acceso/contrasena`, { celular, proposito: 'activar', verificacion, contrasena: 'clave-tyc-3', avisoPrivacidad: AVISO_VIGENTE, terminos: TERMINOS_VIGENTE });
    const [{ despues }] = (await e.admin.query('SELECT clock_timestamp() AS despues')).rows;
    expect(r.status).toBe(200);
    const [{ id }] = (await e.admin.query('SELECT id FROM cuentas_residente WHERE celular = $1', [celular])).rows;
    const filas = await evidencia(celular);
    expect(filas).toEqual([{ cuenta_id: id, celular, version: TERMINOS_VIGENTE.version, texto_sha256: TERMINOS_VIGENTE.sha256, ip, canal: 'app', momento: 'registro', aceptado_en: expect.any(Date) }]);
    expect(filas[0].aceptado_en.getTime()).toBeGreaterThanOrEqual(antes.getTime());
    expect(filas[0].aceptado_en.getTime()).toBeLessThanOrEqual(despues.getTime());
    expect(await evidenciaAviso(celular)).toEqual([{ version: AVISO_VIGENTE.version, momento: 'registro' }]);
    expect((await e.api(r.body.token).get(`${R}/adeudo`)).status).toBe(200);
  });

  it('atomicidad: si la evidencia de los términos no se puede guardar, activar responde 500 y no queda la cuenta (ni la evidencia del aviso)', async () => {
    const celular = '8719250004';
    const { c, verificacion } = await verificado(celular, '203.0.113.154');
    await e.admin.query(`REVOKE EXECUTE ON FUNCTION ${FIRMA} FROM keyloop_app`);
    try {
      const r = await c.post(`${R}/acceso/contrasena`, { celular, proposito: 'activar', verificacion, contrasena: 'clave-tyc-4', avisoPrivacidad: AVISO_VIGENTE, terminos: TERMINOS_VIGENTE });
      expect(r.status).toBe(500);
    } finally {
      await e.admin.query(`GRANT EXECUTE ON FUNCTION ${FIRMA} TO keyloop_app`);
    }
    expect(await cuentas(celular)).toBe(0);
    expect(await evidencia(celular)).toEqual([]);
    expect(await evidenciaAviso(celular)).toEqual([]);
  });

  describe('append-only', () => {
    beforeAll(() => e.aceptarTerminos('8710000001', ANTERIOR.version, ANTERIOR.sha256)); // al menos dos filas de María
    const INMUTABLE = /La evidencia de los términos y condiciones es de solo inserción/;
    const T = 'terminos_aceptaciones';
    const MUTACIONES = [`UPDATE ${T} SET cuenta_id = cuenta_id`, `DELETE FROM ${T}`, `TRUNCATE ${T}`];

    it('el superusuario (sin RLS) no puede cambiar, borrar ni vaciar la tabla: lo impide el trigger', async () => {
      for (const sql of MUTACIONES) await expect(e.admin.query(sql)).rejects.toThrow(INMUTABLE);
      expect((await e.admin.query(`SELECT count(*)::int AS n FROM ${T}`)).rows[0].n).toBeGreaterThanOrEqual(2);
    });

    it('el dueño tampoco, aunque quite el RLS forzado (en una transacción que se revierte)', async () => {
      const owner = new Client({ connectionString: e.base.urlOwner });
      await owner.connect();
      try {
        for (const sql of MUTACIONES) {
          await owner.query('BEGIN');
          await owner.query(`ALTER TABLE ${T} NO FORCE ROW LEVEL SECURITY`);
          await expect(owner.query(sql)).rejects.toThrow(INMUTABLE);
          await owner.query('ROLLBACK');
        }
      } finally {
        await owner.end();
      }
    });

    it('keyloop_acceso no tiene UPDATE, DELETE ni TRUNCATE; keyloop_app ni siquiera SELECT o INSERT', async () => {
      for (const sql of MUTACIONES) {
        await e.admin.query('BEGIN');
        await e.admin.query('SET LOCAL ROLE keyloop_acceso');
        await expect(e.admin.query(sql)).rejects.toThrow(/permission denied/);
        await e.admin.query('ROLLBACK');
      }
      const app = [
        `SELECT * FROM ${T}`,
        `INSERT INTO ${T} (cuenta_id, celular, version, texto_sha256, ip, canal, momento) VALUES (gen_random_uuid(), '8710000001', '2026-12-21', repeat('a', 64), '1.1.1.1', 'app', 'registro')`,
      ];
      for (const sql of app) {
        await e.admin.query('BEGIN');
        await e.admin.query('SET LOCAL ROLE keyloop_app');
        await expect(e.admin.query(sql)).rejects.toThrow(/permission denied/);
        await e.admin.query('ROLLBACK');
      }
    });
  });

  it('una cuenta con el aviso y sin los términos → 409 ACEPTAR_TERMINOS en adeudo, tickets e inicio; yo = 200 con aceptado false', async () => {
    const token = await cuentaSinTerminos('8719250006');
    for (const ruta of ['adeudo', 'tickets', 'inicio']) {
      const r = await e.api(token).get(`${R}/${ruta}`);
      expect([ruta, r.status, r.body.codigo, r.body.mensaje]).toEqual([ruta, 409, 'ACEPTAR_TERMINOS', 'Acepta los términos y condiciones para seguir.']);
    }
    const yo = await e.api(token).get(`${R}/yo`);
    expect([yo.status, yo.body.terminos, yo.body.avisoPrivacidad.aceptado]).toEqual([200, { vigente: TERMINOS_VIGENTE.version, aceptado: false }, true]);
  });

  it('versión nueva: con solo una anterior → 409 ACEPTAR_TERMINOS; tras aceptar la vigente → 200, adeudo 200 y una fila nueva de reaceptación', async () => {
    const celular = '8719250007';
    const ip = '203.0.113.157';
    const token = await cuentaSinTerminos(celular);
    await e.aceptarTerminos(celular, ANTERIOR.version, ANTERIOR.sha256);
    expect((await e.api(token).get(`${R}/adeudo`)).body.codigo).toBe('ACEPTAR_TERMINOS');
    const vieja = await e.api(token, ip).post(`${R}/terminos`, ANTERIOR);
    expect([vieja.status, vieja.body.codigo]).toEqual([409, 'TERMINOS_DESACTUALIZADOS']);
    const r = await e.api(token, ip).post(`${R}/terminos`, TERMINOS_VIGENTE);
    expect([r.status, r.body.terminos]).toEqual([200, { vigente: TERMINOS_VIGENTE.version, aceptado: true }]);
    expect((await e.api(token).get(`${R}/adeudo`)).status).toBe(200);
    expect((await evidencia(celular)).map((f) => [f.version, f.momento, f.ip, f.canal])).toEqual([
      [ANTERIOR.version, 'reaceptacion', '192.0.2.1', 'app'],
      [TERMINOS_VIGENTE.version, 'reaceptacion', ip, 'app'],
    ]);
  });

  it('aceptar dos veces la misma versión → 200 y 200, una sola fila', async () => {
    const celular = '8719250008';
    const token = await cuentaSinTerminos(celular);
    expect((await e.api(token).post(`${R}/terminos`, TERMINOS_VIGENTE)).status).toBe(200);
    expect((await e.api(token).post(`${R}/terminos`, TERMINOS_VIGENTE)).status).toBe(200);
    expect(await evidencia(celular)).toHaveLength(1);
  });

  it('sin ninguno de los dos: primero 409 ACEPTAR_AVISO; los dos se aceptan desde la pantalla combinada (cualquier orden) y entonces pasa', async () => {
    const celular = '8719250009';
    await e.nuevoResidente(celular);
    await e.admin.query('INSERT INTO cuentas_residente (celular, hash) VALUES ($1, $2)', [celular, await hash('clave-tyc-9')]);
    const token = (await e.api().post(`${R}/sesion`, { celular, contrasena: 'clave-tyc-9' })).body.token as string;
    expect((await e.api(token).get(`${R}/adeudo`)).body.codigo).toBe('ACEPTAR_AVISO');
    expect((await e.api(token).post(`${R}/terminos`, TERMINOS_VIGENTE)).status).toBe(200); // sirve sin el aviso
    expect((await e.api(token).get(`${R}/adeudo`)).body.codigo).toBe('ACEPTAR_AVISO');
    const r = await e.api(token).post(`${R}/aviso-privacidad`, AVISO_VIGENTE);
    expect([r.status, r.body.terminos.aceptado, r.body.avisoPrivacidad.aceptado]).toEqual([200, true, true]);
    expect((await e.api(token).get(`${R}/adeudo`)).status).toBe(200);
  });

  it('canal web (review #104 M3): con la cookie y el Origin de la web acepta y guarda canal web; sin Origin válido → 403 sin escribir', async () => {
    const celular = '8719250011';
    const ip = '203.0.113.171';
    await cuentaSinTerminos(celular, 'clave-tyc-11');
    const s = await e.web(undefined, ip).post(`${R}/sesion`, { celular, contrasena: 'clave-tyc-11' });
    const cookie = cookieResidente(s) as string;
    expect(cookie).toBeDefined();
    expect((await e.web(cookie).get(`${R}/adeudo`)).body.codigo).toBe('ACEPTAR_TERMINOS');
    const ajeno = await e.web(cookie, ip, 'https://otro.example').post(`${R}/terminos`, TERMINOS_VIGENTE);
    expect([ajeno.status, ajeno.body.codigo]).toEqual([403, 'ORIGEN_INVALIDO']);
    expect(await evidencia(celular)).toEqual([]);
    const r = await e.web(cookie, ip).post(`${R}/terminos`, TERMINOS_VIGENTE);
    expect([r.status, r.body.terminos]).toEqual([200, { vigente: TERMINOS_VIGENTE.version, aceptado: true }]);
    expect((await evidencia(celular)).map((f) => [f.version, f.momento, f.ip, f.canal])).toEqual([[TERMINOS_VIGENTE.version, 'reaceptacion', ip, 'web']]);
    expect((await e.web(cookie).get(`${R}/adeudo`)).status).toBe(200);
  });

  it('recuperar la contraseña no pide terminos', async () => {
    const celular = '8719250010';
    await e.nuevoResidente(celular);
    await e.activar(celular, 'clave-tyc-10', '203.0.113.160');
    await e.envejecerCodigos(celular, '2 minutes');
    const c = e.api(undefined, '203.0.113.161');
    expect((await c.post(`${R}/acceso/codigo`, { celular, proposito: 'recuperar' })).status).toBe(200);
    const v = await c.post(`${R}/acceso/verificar`, { celular, proposito: 'recuperar', codigo: e.ultimoCodigo(celular, 'recuperar') });
    const r = await c.post(`${R}/acceso/contrasena`, { celular, proposito: 'recuperar', verificacion: v.body.verificacion, contrasena: 'clave-tyc-10b' });
    expect([r.status, r.body.terminos]).toEqual([200, { vigente: TERMINOS_VIGENTE.version, aceptado: true }]);
    expect(await evidencia(celular)).toHaveLength(1);
  });

  it('eliminar la cuenta funciona sin aceptar los términos; la evidencia sigue', async () => {
    const celular = '8719250012';
    const token = await cuentaSinTerminos(celular, 'clave-tyc-12');
    await e.aceptarTerminos(celular, ANTERIOR.version, ANTERIOR.sha256);
    const r = await e.api(token).post(`${R}/cuenta/eliminar`, { contrasena: 'clave-tyc-12' });
    expect(r.status).toBe(204);
    expect(await cuentas(celular)).toBe(0);
    expect(await evidencia(celular)).toHaveLength(1);
  });
});
