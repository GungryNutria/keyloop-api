import { hash } from '@node-rs/argon2';
import { Client } from 'pg';
import { AVISO_VIGENTE, escenarioResidente, TERMINOS_VIGENTE } from './arnes';

const R = '/api/v1/residente';
// La versión anterior es el borrador real que ya aceptaron las cuentas de dev (T-4): con la vigente nueva deben volver a aceptar.
const ANTERIOR = { version: '2026-12-19', sha256: '0223e965f309704b6189262c7e7ea3817690d1f49016d57be285951c637e8324' };
const FIRMA = 'residente_aceptar_aviso(uuid, text, text, text, text, text)';

/** Spec 023: aviso de privacidad del portal del residente (AC-1..AC-10 y AC-12; AC-5 en residente-aislamiento, AC-11 en config.spec). */
describe('aviso de privacidad (spec 023)', () => {
  let e: Awaited<ReturnType<typeof escenarioResidente>>;

  beforeAll(async () => {
    e = await escenarioResidente();
  });
  afterAll(() => e.cerrar());

  const cuentas = async (celular: string) => (await e.admin.query('SELECT count(*)::int AS n FROM cuentas_residente WHERE celular = $1', [celular])).rows[0].n as number;
  const evidencia = async (celular: string) =>
    (await e.admin.query('SELECT cuenta_id, celular, version, texto_sha256, ip, canal, momento, aceptado_en FROM avisos_privacidad_aceptaciones WHERE celular = $1 ORDER BY aceptado_en, version', [celular])).rows;
  /** Un residente nuevo con su código de activar ya verificado; devuelve la verificación y el cliente con esa IP. */
  const verificado = async (celular: string, ip: string) => {
    await e.nuevoResidente(celular);
    const c = e.api(undefined, ip);
    await c.post(`${R}/acceso/celular`, { celular });
    const v = await c.post(`${R}/acceso/verificar`, { celular, proposito: 'activar', codigo: e.ultimoCodigo(celular) });
    return { c, verificacion: v.body.verificacion as string };
  };
  /** Una cuenta como las de antes de la 023: sin ninguna aceptación del aviso (R-6); los términos de la 025 sí (los prueba terminos.e2e-spec). */
  const cuentaSinAviso = async (celular: string, contrasena = 'clave-sin-aviso-1') => {
    await e.nuevoResidente(celular);
    await e.admin.query('INSERT INTO cuentas_residente (celular, hash) VALUES ($1, $2)', [celular, await hash(contrasena)]);
    await e.aceptarTerminos(celular);
    const r = await e.api().post(`${R}/sesion`, { celular, contrasena });
    expect(r.status).toBe(200);
    return r.body.token as string;
  };

  it('AC-1: activar sin avisoPrivacidad → 400 (avisoPrivacidad, requerido), sin cuenta; la misma verificación sirve después con la aceptación', async () => {
    const celular = '8719230001';
    const { c, verificacion } = await verificado(celular, '203.0.113.201');
    const sin = await c.post(`${R}/acceso/contrasena`, { celular, proposito: 'activar', verificacion, contrasena: 'clave-aviso-1', terminos: TERMINOS_VIGENTE });
    expect([sin.status, sin.body.codigo, sin.body.campos]).toEqual([400, 'VALIDACION', [expect.objectContaining({ campo: 'avisoPrivacidad', codigo: 'requerido' })]]);
    expect(await cuentas(celular)).toBe(0);
    const con = await c.post(`${R}/acceso/contrasena`, { celular, proposito: 'activar', verificacion, contrasena: 'clave-aviso-1', avisoPrivacidad: AVISO_VIGENTE, terminos: TERMINOS_VIGENTE });
    expect(con.status).toBe(200);
    expect(con.body.avisoPrivacidad).toEqual({ vigente: AVISO_VIGENTE.version, aceptado: true });
    expect(await cuentas(celular)).toBe(1);
  });

  it('AC-2: con otra versión u otro hash → 409 AVISO_DESACTUALIZADO, sin cuenta; mal formado → 400', async () => {
    const celular = '8719230002';
    const { c, verificacion } = await verificado(celular, '203.0.113.202');
    const cuerpo = { celular, proposito: 'activar', verificacion, contrasena: 'clave-aviso-2', terminos: TERMINOS_VIGENTE };
    for (const avisoPrivacidad of [{ ...AVISO_VIGENTE, version: ANTERIOR.version }, { ...AVISO_VIGENTE, sha256: ANTERIOR.sha256 }]) {
      const r = await c.post(`${R}/acceso/contrasena`, { ...cuerpo, avisoPrivacidad });
      expect([r.status, r.body.codigo, r.body.mensaje]).toEqual([409, 'AVISO_DESACTUALIZADO', 'Actualizamos el aviso de privacidad. Recarga la página.']);
    }
    const mal = await c.post(`${R}/acceso/contrasena`, { ...cuerpo, avisoPrivacidad: { version: 'ayer', sha256: 'x' } });
    expect([mal.status, mal.body.campos.map((x: { campo: string }) => x.campo).sort()]).toEqual([400, ['avisoPrivacidad.sha256', 'avisoPrivacidad.version']]);
    expect(await cuentas(celular)).toBe(0);
    expect((await c.post(`${R}/acceso/contrasena`, { ...cuerpo, avisoPrivacidad: AVISO_VIGENTE })).status).toBe(200); // la verificación no se gastó
  });

  it('AC-3 / AC-10: con la vigente → 200 y una fila de evidencia (registro) con la IP de @Ip() (la misma de la llave contrasena:ip:)', async () => {
    const celular = '8719230003';
    const ip = '203.0.113.203';
    const { c, verificacion } = await verificado(celular, ip);
    const [{ antes }] = (await e.admin.query('SELECT clock_timestamp() AS antes')).rows;
    const r = await c.post(`${R}/acceso/contrasena`, { celular, proposito: 'activar', verificacion, contrasena: 'clave-aviso-3', avisoPrivacidad: AVISO_VIGENTE, terminos: TERMINOS_VIGENTE });
    const [{ despues }] = (await e.admin.query('SELECT clock_timestamp() AS despues')).rows;
    expect(r.status).toBe(200);
    const [{ id }] = (await e.admin.query('SELECT id FROM cuentas_residente WHERE celular = $1', [celular])).rows;
    const filas = await evidencia(celular);
    expect(filas).toEqual([{ cuenta_id: id, celular, version: AVISO_VIGENTE.version, texto_sha256: AVISO_VIGENTE.sha256, ip, canal: 'app', momento: 'registro', aceptado_en: expect.any(Date) }]);
    expect(filas[0].aceptado_en.getTime()).toBeGreaterThanOrEqual(antes.getTime());
    expect(filas[0].aceptado_en.getTime()).toBeLessThanOrEqual(despues.getTime());
    expect((await e.admin.query('SELECT count(*)::int AS n FROM limites_residente WHERE llave = $1', [`contrasena:ip:${ip}`])).rows[0].n).toBe(1);
  });

  it('AC-3 (atomicidad): si la evidencia no se puede guardar, activar responde 500 y no queda la cuenta', async () => {
    const celular = '8719230004';
    const { c, verificacion } = await verificado(celular, '203.0.113.204');
    await e.admin.query(`REVOKE EXECUTE ON FUNCTION ${FIRMA} FROM keyloop_app`);
    try {
      const r = await c.post(`${R}/acceso/contrasena`, { celular, proposito: 'activar', verificacion, contrasena: 'clave-aviso-4', avisoPrivacidad: AVISO_VIGENTE, terminos: TERMINOS_VIGENTE });
      expect(r.status).toBe(500);
    } finally {
      await e.admin.query(`GRANT EXECUTE ON FUNCTION ${FIRMA} TO keyloop_app`);
    }
    expect(await cuentas(celular)).toBe(0);
    expect(await evidencia(celular)).toEqual([]);
  });

  describe('AC-4: append-only', () => {
    beforeAll(() => e.aceptarAviso('8710000001', ANTERIOR.version, ANTERIOR.sha256)); // al menos dos filas de María
    const INMUTABLE = /La evidencia del aviso de privacidad es de solo inserción/;
    const MUTACIONES = (t: string) => [`UPDATE ${t} SET cuenta_id = cuenta_id`, `DELETE FROM ${t}`, `TRUNCATE ${t}`];

    it('el superusuario (sin RLS) no puede cambiar, borrar ni vaciar ninguna de las dos tablas: lo impide el trigger', async () => {
      await e.admin.query("INSERT INTO avisos_privacidad_bajas (cuenta_id) VALUES (gen_random_uuid())");
      for (const t of ['avisos_privacidad_aceptaciones', 'avisos_privacidad_bajas']) {
        for (const sql of MUTACIONES(t)) await expect(e.admin.query(sql)).rejects.toThrow(INMUTABLE);
      }
      expect((await e.admin.query('SELECT count(*)::int AS n FROM avisos_privacidad_aceptaciones')).rows[0].n).toBeGreaterThanOrEqual(2);
    });

    it('el dueño tampoco, aunque quite el RLS forzado (en una transacción que se revierte)', async () => {
      const owner = new Client({ connectionString: e.base.urlOwner });
      await owner.connect();
      try {
        for (const sql of MUTACIONES('avisos_privacidad_aceptaciones')) {
          await owner.query('BEGIN');
          await owner.query('ALTER TABLE avisos_privacidad_aceptaciones NO FORCE ROW LEVEL SECURITY');
          await expect(owner.query(sql)).rejects.toThrow(INMUTABLE);
          await owner.query('ROLLBACK');
        }
      } finally {
        await owner.end();
      }
    });

    it('keyloop_acceso no tiene UPDATE, DELETE ni TRUNCATE; keyloop_app ni siquiera SELECT o INSERT', async () => {
      for (const sql of MUTACIONES('avisos_privacidad_aceptaciones')) {
        await e.admin.query('BEGIN');
        await e.admin.query('SET LOCAL ROLE keyloop_acceso');
        await expect(e.admin.query(sql)).rejects.toThrow(/permission denied/);
        await e.admin.query('ROLLBACK');
      }
      const app = [
        'SELECT * FROM avisos_privacidad_aceptaciones',
        "INSERT INTO avisos_privacidad_aceptaciones (cuenta_id, celular, version, texto_sha256, ip, canal, momento) VALUES (gen_random_uuid(), '8710000001', '2026-12-19', repeat('a', 64), '1.1.1.1', 'app', 'registro')",
        'SELECT * FROM avisos_privacidad_bajas',
      ];
      for (const sql of app) {
        await e.admin.query('BEGIN');
        await e.admin.query('SET LOCAL ROLE keyloop_app');
        await expect(e.admin.query(sql)).rejects.toThrow(/permission denied/);
        await e.admin.query('ROLLBACK');
      }
    });
  });

  it('AC-6: una cuenta sin aceptación → 409 ACEPTAR_AVISO en adeudo y tickets; yo = 200 con aceptado false', async () => {
    const token = await cuentaSinAviso('8719230006');
    for (const ruta of ['adeudo', 'tickets', 'inicio']) {
      const r = await e.api(token).get(`${R}/${ruta}`);
      expect([ruta, r.status, r.body.codigo, r.body.mensaje]).toEqual([ruta, 409, 'ACEPTAR_AVISO', 'Acepta el aviso de privacidad para seguir.']);
    }
    const yo = await e.api(token).get(`${R}/yo`);
    expect([yo.status, yo.body.avisoPrivacidad]).toEqual([200, { vigente: AVISO_VIGENTE.version, aceptado: false }]);
  });

  it('AC-7: con solo una versión anterior → 409; tras aceptar la vigente → 200, adeudo 200 y una fila nueva de reaceptación', async () => {
    const celular = '8719230007';
    const ip = '203.0.113.207';
    const token = await cuentaSinAviso(celular);
    await e.aceptarAviso(celular, ANTERIOR.version, ANTERIOR.sha256);
    expect((await e.api(token).get(`${R}/adeudo`)).body.codigo).toBe('ACEPTAR_AVISO');
    const vieja = await e.api(token, ip).post(`${R}/aviso-privacidad`, ANTERIOR);
    expect([vieja.status, vieja.body.codigo]).toEqual([409, 'AVISO_DESACTUALIZADO']);
    const r = await e.api(token, ip).post(`${R}/aviso-privacidad`, AVISO_VIGENTE);
    expect([r.status, r.body.avisoPrivacidad]).toEqual([200, { vigente: AVISO_VIGENTE.version, aceptado: true }]);
    expect((await e.api(token).get(`${R}/adeudo`)).status).toBe(200);
    expect((await evidencia(celular)).map((f) => [f.version, f.momento, f.ip, f.canal])).toEqual([
      [ANTERIOR.version, 'reaceptacion', '192.0.2.1', 'app'],
      [AVISO_VIGENTE.version, 'reaceptacion', ip, 'app'],
    ]);
  });

  it('AC-8: aceptar dos veces la misma versión → 200 y 200, una sola fila', async () => {
    const celular = '8719230008';
    const token = await cuentaSinAviso(celular);
    expect((await e.api(token).post(`${R}/aviso-privacidad`, AVISO_VIGENTE)).status).toBe(200);
    expect((await e.api(token).post(`${R}/aviso-privacidad`, AVISO_VIGENTE)).status).toBe(200);
    expect(await evidencia(celular)).toHaveLength(1);
  });

  it('AC-9: recuperar la contraseña no pide avisoPrivacidad (B-2)', async () => {
    const celular = '8719230009';
    await e.nuevoResidente(celular);
    await e.activar(celular, 'clave-aviso-9', '203.0.113.209');
    await e.envejecerCodigos(celular, '2 minutes');
    const c = e.api(undefined, '203.0.113.210');
    expect((await c.post(`${R}/acceso/codigo`, { celular, proposito: 'recuperar' })).status).toBe(200);
    const v = await c.post(`${R}/acceso/verificar`, { celular, proposito: 'recuperar', codigo: e.ultimoCodigo(celular, 'recuperar') });
    const r = await c.post(`${R}/acceso/contrasena`, { celular, proposito: 'recuperar', verificacion: v.body.verificacion, contrasena: 'clave-aviso-9b' });
    expect([r.status, r.body.avisoPrivacidad]).toEqual([200, { vigente: AVISO_VIGENTE.version, aceptado: true }]);
    expect(await evidencia(celular)).toHaveLength(1);
  });

  it('AC-12: eliminar la cuenta funciona sin aceptar; la evidencia sigue y queda la fecha de la baja (retención de 5 años)', async () => {
    const celular = '8719230012';
    const token = await cuentaSinAviso(celular, 'clave-aviso-12');
    await e.aceptarAviso(celular, ANTERIOR.version, ANTERIOR.sha256);
    const [{ id }] = (await e.admin.query('SELECT id FROM cuentas_residente WHERE celular = $1', [celular])).rows;
    const r = await e.api(token).post(`${R}/cuenta/eliminar`, { contrasena: 'clave-aviso-12' });
    expect(r.status).toBe(204);
    expect(await cuentas(celular)).toBe(0);
    expect(await evidencia(celular)).toHaveLength(1);
    expect((await e.admin.query('SELECT count(*)::int AS n FROM avisos_privacidad_bajas WHERE cuenta_id = $1 AND eliminada_en > now() - interval \'1 minute\'', [id])).rows[0].n).toBe(1);
  });
});
