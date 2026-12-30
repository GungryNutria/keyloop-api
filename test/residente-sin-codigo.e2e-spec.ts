import { AVISO_VIGENTE, escenarioResidente, TERMINOS_VIGENTE } from './arnes';
import { ayudas, CONTRASENA, CONTRASENA_F1R, MARIA, R, V } from './sin-codigo';

/** Spec 031: acceso sin código (CODIGO_MODO=ninguno). Datos solo sintéticos; cada AC va en el título de su prueba. */
describe('residente sin código (spec 031, T-1: modo ninguno y acceso/crear)', () => {
  let e: Awaited<ReturnType<typeof escenarioResidente>>;
  let h!: ReturnType<typeof ayudas>;
  beforeAll(async () => {
    e = await escenarioResidente({ codigoModo: 'ninguno' });
    h = ayudas(e);
  });
  afterAll(() => e.cerrar());

  it('AC-2: sin cuenta da `crear`, con cuenta `contrasena` + `recuperacion: caja`; nunca se emite ni se manda un código y los 3 endpoints de código dan 404', async () => {
    // La siembra de María dejó su código de entonces: lo que cuenta es que estas peticiones no agreguen ninguno
    const codigosAntes = (await e.admin.query('SELECT count(*)::int AS n FROM codigos_residente')).rows[0].n as number;
    const siguiente = async (celular: string) => (await e.api(undefined, h.nuevaIp()).post(`${R}/acceso/celular`, { celular })).body;
    expect(await siguiente('8710000003')).toEqual({ siguiente: 'crear' }); // Ana: titular sin cuenta
    expect(await siguiente(MARIA)).toEqual({ siguiente: 'contrasena', recuperacion: 'caja' });
    expect(await siguiente('8719999999')).toEqual({ siguiente: 'no_registrado' });
    const verbos: [string, object][] = [
      ['acceso/codigo', { celular: '8710000003', proposito: 'activar' }],
      ['acceso/verificar', { celular: '8710000003', proposito: 'activar', codigo: '123456' }],
      ['acceso/contrasena', { celular: '8710000003', proposito: 'activar', verificacion: 'x', contrasena: CONTRASENA, avisoPrivacidad: AVISO_VIGENTE }],
    ];
    for (const [ruta, cuerpo] of verbos) {
      const r = await e.api(undefined, h.nuevaIp()).post(`${R}/${ruta}`, cuerpo);
      expect([ruta, r.status, r.body.codigo]).toEqual([ruta, 404, 'NO_ENCONTRADO']);
    }
    expect((await e.admin.query('SELECT count(*)::int AS n FROM codigos_residente')).rows[0].n).toBe(codigosAntes);
    expect(e.enviados).toHaveLength(0);
  });

  it('AC-2 (celular distinto de Ana): crear con celular que no es de ningún titular da 401 SIN_TITULARES y no gasta argon2 ni crea nada', async () => {
    const r = await h.crear('8719999999');
    expect([r.status, r.body.codigo]).toEqual([401, 'SIN_TITULARES']);
    expect(await h.cuentas('8719999999')).toBe(0);
  });

  it('crear: valida contraseña y aviso antes de contar intentos; el aviso viejo es 409 y sin aviso 400', async () => {
    const celular = h.celularNuevo();
    await e.nuevoResidente(celular);
    const mal = await h.crear(celular, 'corta1');
    expect([mal.status, mal.body.campos[0].codigo]).toEqual([400, 'corta']);
    const sinAviso = await e.api(undefined, h.nuevaIp()).post(`${R}/acceso/crear`, { celular, contrasena: CONTRASENA });
    expect([sinAviso.status, sinAviso.body.campos.map((c: { campo: string; codigo: string }) => [c.campo, c.codigo])]).toEqual([400, [['avisoPrivacidad', 'requerido'], ['terminos', 'requerido']]]);
    // Spec 025 (T-5): sin los términos vigentes tampoco hay cuenta, igual que en acceso/contrasena
    const sinTerminos = await e.api(undefined, h.nuevaIp()).post(`${R}/acceso/crear`, { celular, contrasena: CONTRASENA, avisoPrivacidad: AVISO_VIGENTE });
    expect([sinTerminos.status, sinTerminos.body.campos]).toMatchObject([400, [{ campo: 'terminos', codigo: 'requerido' }]]);
    const terminosViejos = await h.crear(celular, CONTRASENA, { terminos: { version: '2020-01-01', sha256: 'a'.repeat(64) } });
    expect([terminosViejos.status, terminosViejos.body.codigo]).toEqual([409, 'TERMINOS_DESACTUALIZADOS']);
    const viejo = await h.crear(celular, CONTRASENA, { avisoPrivacidad: { version: '2020-01-01', sha256: 'a'.repeat(64) } });
    expect([viejo.status, viejo.body.codigo]).toEqual([409, 'AVISO_DESACTUALIZADO']);
    expect(await h.cuentas(celular)).toBe(0);
    expect((await e.admin.query("SELECT count(*)::int AS n FROM limites_residente WHERE llave = $1", [`crear:${celular}`])).rows[0].n).toBe(0);
  });

  it('crear: da la sesión, guarda la evidencia del aviso, la bitácora activar_portal con sinCodigo y, solo si marcó la casilla, el consentimiento de WhatsApp', async () => {
    const [con, sin] = [h.celularNuevo(), h.celularNuevo()];
    const [tCon, tSin] = [await e.nuevoResidente(con, 'Con Casilla'), await e.nuevoResidente(sin, 'Sin Casilla')];
    const a = await h.crear(con, CONTRASENA, { aceptaAvisos: true });
    const b = await h.crear(sin);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(a.body).toMatchObject({ celular: con, titularActivoId: tCon, requiereElegirTitular: false });
    expect(a.body.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect((await h.yo(a.body.token)).status).toBe(200);
    for (const [celular, titular] of [[con, tCon], [sin, tSin]]) {
      const ev = (await e.admin.query('SELECT version, canal, momento FROM avisos_privacidad_aceptaciones WHERE celular = $1', [celular])).rows;
      expect(ev).toEqual([{ version: AVISO_VIGENTE.version, canal: 'app', momento: 'registro' }]);
      // Spec 025 (T-5): la evidencia de los términos entra en la misma transacción que la cuenta y la compuerta ACEPTAR_TERMINOS no salta
      const te = (await e.admin.query('SELECT version, texto_sha256, canal, momento FROM terminos_aceptaciones WHERE celular = $1', [celular])).rows;
      expect(te).toEqual([{ version: TERMINOS_VIGENTE.version, texto_sha256: TERMINOS_VIGENTE.sha256, canal: 'app', momento: 'registro' }]);
      const bit = (await e.admin.query("SELECT usuario_id, cuenta_residente_id, privada_id, despues FROM bitacora WHERE entidad_id = $1 AND accion = 'activar_portal'", [titular])).rows;
      expect(bit).toHaveLength(1);
      expect(bit[0]).toMatchObject({ usuario_id: null, privada_id: h.ids.privadas.norte, despues: { sinCodigo: true } });
      expect(bit[0].cuenta_residente_id).toBe((await e.admin.query('SELECT id FROM cuentas_residente WHERE celular = $1', [celular])).rows[0].id);
    }
    const avisos = async (titular: string) => (await e.admin.query('SELECT acepta, origen FROM avisos_whatsapp WHERE titular_id = $1', [titular])).rows;
    expect(await avisos(tCon)).toEqual([{ acepta: true, origen: 'portal' }]);
    expect(await avisos(tSin)).toEqual([]);
    // La bitácora la lee el historial de la caja con su frase
    const historial = await (await h.panel('admin.demo')).get(`${V}/titulares/${tCon}/historial`);
    expect(JSON.stringify(historial.body)).toContain('Portal activado por el residente (sin código de verificación)');
  });

  it('AC-4: dos altas simultáneas con contraseñas distintas dan un 200 y un 409; solo entra la del 200', async () => {
    const celular = h.celularNuevo();
    await e.nuevoResidente(celular);
    const [x, y] = await Promise.all([h.crear(celular, 'primera-clave1'), h.crear(celular, 'segunda-clave2')]);
    expect([x.status, y.status].sort()).toEqual([200, 409]);
    expect([x, y].find((r) => r.status === 409)?.body.codigo).toBe('CUENTA_YA_EXISTE');
    const [ganadora, perdedora] = x.status === 200 ? ['primera-clave1', 'segunda-clave2'] : ['segunda-clave2', 'primera-clave1'];
    expect((await h.entrarComoResidente(celular, ganadora)).status).toBe(200);
    expect((await h.entrarComoResidente(celular, perdedora)).status).toBe(401);
    expect(await h.cuentas(celular)).toBe(1);
  });

  it('AC-5: con cuenta existente da 409; el hash y las sesiones no cambian y la función de creación no contiene ningún UPDATE', async () => {
    const antes = (await e.admin.query('SELECT hash, contrasena_en FROM cuentas_residente WHERE celular = $1', [MARIA])).rows;
    expect((await h.entrarComoResidente(MARIA, CONTRASENA_F1R)).status).toBe(200);
    const sesiones = async () => (await e.admin.query('SELECT count(*)::int AS n FROM sesiones_residente s JOIN cuentas_residente a ON a.id = s.cuenta_id WHERE a.celular = $1', [MARIA])).rows[0].n as number;
    const sesionesAntes = await sesiones();
    const r = await h.crear(MARIA, 'otra-clave-999');
    expect([r.status, r.body.codigo]).toEqual([409, 'CUENTA_YA_EXISTE']);
    expect((await e.admin.query('SELECT hash, contrasena_en FROM cuentas_residente WHERE celular = $1', [MARIA])).rows).toEqual(antes);
    expect(await sesiones()).toBe(sesionesAntes);
    expect((await h.entrarComoResidente(MARIA, 'otra-clave-999')).status).toBe(401);
    // Directo a la función (como lo haría una carrera que pasó el chequeo del servicio)
    const [f] = (await e.admin.query("SELECT * FROM residente_crear_cuenta($1, 'hash-intruso', 'sha-intruso', 'app', interval '1 day')", [MARIA])).rows;
    expect(f).toMatchObject({ resultado: 'cuenta_ya_existe', cuenta_id: null });
    expect((await e.admin.query('SELECT hash FROM cuentas_residente WHERE celular = $1', [MARIA])).rows).toEqual([{ hash: antes[0].hash }]);
    const def = (await e.admin.query("SELECT pg_get_functiondef('residente_crear_cuenta(text, text, text, text, interval)'::regprocedure) AS d")).rows[0].d as string;
    expect(def).not.toMatch(/\bUPDATE\b/i);
  });

  it('AC-6: si falla la evidencia del aviso, la bitácora o el consentimiento de WhatsApp, no queda cuenta ni sesión', async () => {
    await e.admin.query("CREATE FUNCTION falla_de_prueba() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'falla de prueba'; END $$");
    const casos: [string, string, string][] = [
      ['avisos_privacidad_aceptaciones', 'BEFORE INSERT ON avisos_privacidad_aceptaciones FOR EACH ROW', 'evidencia'],
      ['terminos_aceptaciones', 'BEFORE INSERT ON terminos_aceptaciones FOR EACH ROW', 'evidencia de los términos'],
      ['bitacora', "BEFORE INSERT ON bitacora FOR EACH ROW WHEN (NEW.accion = 'activar_portal')", 'bitácora'],
      ['avisos_whatsapp', 'BEFORE INSERT ON avisos_whatsapp FOR EACH ROW', 'consentimiento'],
    ];
    try {
      for (const [tabla, definicion, nombre] of casos) {
        const celular = h.celularNuevo();
        await e.nuevoResidente(celular);
        await e.admin.query(`CREATE TRIGGER falla_de_prueba ${definicion} EXECUTE FUNCTION falla_de_prueba()`);
        const r = await h.crear(celular, CONTRASENA, { aceptaAvisos: true });
        await e.admin.query(`DROP TRIGGER falla_de_prueba ON ${tabla}`);
        expect([nombre, r.status]).toEqual([nombre, 500]);
        expect([nombre, await h.cuentas(celular)]).toEqual([nombre, 0]);
        expect((await e.admin.query('SELECT count(*)::int AS n FROM avisos_privacidad_aceptaciones WHERE celular = $1', [celular])).rows[0].n).toBe(0);
        expect((await e.admin.query('SELECT count(*)::int AS n FROM terminos_aceptaciones WHERE celular = $1', [celular])).rows[0].n).toBe(0);
        expect((await e.admin.query('SELECT count(*)::int AS n FROM sesiones_residente s WHERE NOT EXISTS (SELECT 1 FROM cuentas_residente a WHERE a.id = s.cuenta_id)')).rows[0].n).toBe(0);
        // Sin el fallo, el mismo celular sí crea su cuenta
        expect((await h.crear(celular)).status).toBe(200);
      }
    } finally {
      for (const [tabla] of casos) await e.admin.query(`DROP TRIGGER IF EXISTS falla_de_prueba ON ${tabla}`);
      await e.admin.query('DROP FUNCTION falla_de_prueba()');
    }
  });

  it('AC-7: más de 5 intentos por celular en 15 minutos y más de 10 fallidos por IP en una hora dan 429', async () => {
    const conCuenta = h.celularNuevo();
    await e.nuevoResidente(conCuenta);
    expect((await h.crear(conCuenta)).status).toBe(200);
    for (let i = 1; i <= 5; i++) expect([i, (await h.crear(conCuenta)).status]).toEqual([i, 409]);
    const sexto = await h.crear(conCuenta);
    expect([sexto.status, sexto.body.codigo]).toEqual([429, 'DEMASIADOS_INTENTOS']);
    // Por IP: 10 intentos de celulares distintos (sin titulares: 401) y el 11.º ya no pasa
    const ip = '198.51.100.77';
    for (let i = 1; i <= 10; i++) expect([i, (await h.crear(`8718${String(i).padStart(6, '0')}`, CONTRASENA, {}, ip)).status]).toEqual([i, 401]);
    const undecimo = await h.crear('8718000011', CONTRASENA, {}, ip);
    expect([undecimo.status, undecimo.body.codigo]).toEqual([429, 'DEMASIADOS_INTENTOS']);
    // Crear con éxito libera el intento del celular
    const celular = h.celularNuevo();
    await e.nuevoResidente(celular);
    expect((await h.crear(celular)).status).toBe(200);
    expect((await e.admin.query('SELECT count(*)::int AS n FROM limites_residente WHERE llave = $1', [`crear:${celular}`])).rows[0].n).toBe(0);
  });

  describe('spec 055: topes por IP', () => {
    const alta = async (ip: string) => {
      const celular = h.celularNuevo();
      await e.nuevoResidente(celular);
      return h.crear(celular, CONTRASENA, {}, ip);
    };
    const consulta = (celular: string, ip: string) => e.api(undefined, ip).post(`${R}/acceso/celular`, { celular });
    const contar = async (llave: string) => (await e.admin.query('SELECT count(*)::int AS n FROM limites_residente WHERE llave = $1', [llave])).rows[0].n as number;
    /** `n` registros previos de una llave, de hace `minutos`: las filas que dejan las peticiones de verdad. */
    const previos = (llave: string, n: number, minutos: number) =>
      e.admin.query('INSERT INTO limites_residente (llave, en) SELECT $1, now() - make_interval(mins => $3) FROM generate_series(1, $2)', [llave, n, minutos]);
    const demasiados = (r: { status: number; body: { codigo?: string } }) => expect([r.status, r.body.codigo]).toEqual([429, 'DEMASIADOS_INTENTOS']);

    it('31 altas buenas seguidas desde la misma red: las 30 primeras pasan y la 31 da 429 sin crear la cuenta; otra red sigue bien', async () => {
      const ip = '198.51.100.80';
      for (let i = 1; i <= 30; i++) expect([i, (await alta(ip)).status]).toEqual([i, 200]);
      expect([await contar(`crear:ip:${ip}`), await contar(`noreg:ip:${ip}`), await contar(`contrasena:ip:${ip}`)]).toEqual([0, 0, 0]);
      const celular = h.celularNuevo();
      await e.nuevoResidente(celular);
      demasiados(await h.crear(celular, CONTRASENA, {}, ip));
      expect(await h.cuentas(celular)).toBe(0);
      expect((await h.crear(celular)).status).toBe(200);
    }, 60_000);

    it('la 61 en 24 horas da 429 y no gasta el lugar de la hora; lo de hace más de un día ya no cuenta', async () => {
      const ip = '198.51.100.81';
      await previos(`altas-dia:ip:${ip}`, 59, 120);
      await previos(`altas-dia:ip:${ip}`, 20, 25 * 60);
      expect((await alta(ip)).status).toBe(200);
      const r = await alta(ip);
      demasiados(r);
      expect(r.body.detalles.reintentarEnSegundos).toBeGreaterThan(20 * 3600);
      expect(r.body.mensaje).toBe('Demasiados intentos. Intenta de nuevo más tarde.');
      expect(await contar(`altas:ip:${ip}`)).toBe(1);
    });

    it('con 29 altas en la hora, o 59 en el día, dos simultáneas dan un 200 y un 429', async () => {
      for (const [ip, llave, n] of [['198.51.100.82', 'altas', 29], ['198.51.100.83', 'altas-dia', 59]] as const) {
        await previos(`${llave}:ip:${ip}`, n, 30);
        const dos = [h.celularNuevo(), h.celularNuevo()];
        for (const c of dos) await e.nuevoResidente(c);
        const r = await Promise.all(dos.map((c) => h.crear(c, CONTRASENA, {}, ip)));
        expect([llave, r.map((x) => x.status).sort()]).toEqual([llave, [200, 429]]);
      }
    });

    it('10 fallos dan 429 en el siguiente aunque haya altas buenas en medio, que no gastan ni borran fallos', async () => {
      const ip = '198.51.100.84';
      for (let i = 1; i <= 10; i++) {
        expect([i, (await h.crear(`8717${String(i).padStart(6, '0')}`, CONTRASENA, {}, ip)).status]).toEqual([i, 401]);
        if (i % 3 === 0) expect([i, (await alta(ip)).status]).toEqual([i, 200]);
      }
      expect(await contar(`crear:ip:${ip}`)).toBe(10);
      demasiados(await alta(ip));
    });

    it('cambiar de dirección dentro de la misma red IPv6 no da intentos nuevos', async () => {
      for (let i = 1; i <= 10; i++) expect([i, (await h.crear(`8715${String(i).padStart(6, '0')}`, CONTRASENA, {}, `2001:db8:1:2::${i}`)).status]).toEqual([i, 401]);
      demasiados(await alta('2001:db8:1:2:ffff::1'));
      expect((await alta('2001:db8:1:3::1')).status).toBe(200);
    });

    it('IPv6: `acceso/celular` y `sesion` también cuentan por red', async () => {
      await previos('consulta:ip:2001:db8:2:1::/64', 29, 5);
      expect((await consulta(MARIA, '2001:db8:2:1::1')).status).toBe(200);
      demasiados(await consulta(MARIA, '2001:db8:2:1:ffff::2'));
      expect((await consulta(MARIA, '2001:db8:2:2::1')).status).toBe(200);
      await previos('entrar:ip:2001:db8:3:1::/64', 29, 5);
      expect((await h.entrarComoResidente(MARIA, CONTRASENA_F1R, '2001:db8:3:1::1')).status).toBe(200);
      demasiados(await h.entrarComoResidente(MARIA, CONTRASENA_F1R, '2001:db8:3:1:ffff::2'));
      expect((await h.entrarComoResidente(MARIA, CONTRASENA_F1R, '2001:db8:3:2::1')).status).toBe(200);
    });

    it('la evidencia del aviso y de los términos guarda la IP completa, no la red', async () => {
      const celular = h.celularNuevo();
      await e.nuevoResidente(celular);
      expect((await h.crear(celular, CONTRASENA, {}, '2001:db8:4:1::abcd')).status).toBe(200);
      for (const tabla of ['avisos_privacidad_aceptaciones', 'terminos_aceptaciones']) {
        expect([tabla, (await e.admin.query(`SELECT host(ip::inet) AS ip FROM ${tabla} WHERE celular = $1`, [celular])).rows]).toEqual([tabla, [{ ip: '2001:db8:4:1::abcd' }]]);
      }
    });

    /** Con el tope lleno: el que tiene cuenta sigue; sin cuenta y no registrado, el mismo 429; crear, siempre 429. */
    const comprobarLleno = async (ip: string) => {
      expect((await consulta(MARIA, ip)).body).toEqual({ siguiente: 'contrasena', recuperacion: 'caja' });
      expect((await h.entrarComoResidente(MARIA, CONTRASENA_F1R, ip)).status).toBe(200);
      const sinCuenta = h.celularNuevo();
      await e.nuevoResidente(sinCuenta);
      const [a, b] = [await consulta(sinCuenta, ip), await consulta('8716000099', ip)];
      demasiados(a);
      demasiados(b);
      const cuerpo = (r: { body: { detalles: object } }) => ({ ...r.body, detalles: { ...r.body.detalles, reintentarEnSegundos: 0 } });
      expect(cuerpo(a)).toEqual(cuerpo(b));
      expect(Math.abs(a.body.detalles.reintentarEnSegundos - b.body.detalles.reintentarEnSegundos)).toBeLessThanOrEqual(5);
      for (const c of [sinCuenta, '8716000098', MARIA]) demasiados(await h.crear(c, CONTRASENA, {}, ip));
      expect(await h.cuentas(sinCuenta)).toBe(0);
      return a.body as { mensaje: string };
    };

    it('40 «no registrado» en una hora, entre consultar y crear: 429 parejo, pero quien tiene cuenta sigue entrando; otra red, bien', async () => {
      const ip = '198.51.100.85';
      await previos(`noreg:ip:${ip}`, 36, 30);
      for (let i = 1; i <= 2; i++) {
        expect((await consulta(`871600000${i}`, ip)).body).toEqual({ siguiente: 'no_registrado' });
        expect((await h.crear(`871600001${i}`, CONTRASENA, {}, ip)).body.codigo).toBe('SIN_TITULARES');
      }
      expect([await contar(`noreg:ip:${ip}`), await contar(`noreg-dia:ip:${ip}`)]).toEqual([40, 4]);
      await comprobarLleno(ip);
      expect([await contar(`noreg:ip:${ip}`), await contar(`noreg-dia:ip:${ip}`)]).toEqual([40, 4]);
      expect((await consulta('8716000099', '198.51.100.86')).body).toEqual({ siguiente: 'no_registrado' });
    });

    it('con 40 de hace más de una hora se puede consultar; un registrado, con o sin cuenta, no gasta ninguna llave', async () => {
      const ip = '198.51.100.87';
      await previos(`noreg:ip:${ip}`, 40, 61);
      await previos(`noreg-dia:ip:${ip}`, 40, 61);
      const sinCuenta = h.celularNuevo();
      await e.nuevoResidente(sinCuenta);
      expect((await consulta(sinCuenta, ip)).body).toEqual({ siguiente: 'crear' });
      expect((await consulta(MARIA, ip)).body.siguiente).toBe('contrasena');
      expect([await contar(`noreg:ip:${ip}`), await contar(`noreg-dia:ip:${ip}`)]).toEqual([40, 40]);
      expect((await consulta('8716000099', ip)).body).toEqual({ siguiente: 'no_registrado' });
      expect([await contar(`noreg:ip:${ip}`), await contar(`noreg-dia:ip:${ip}`)]).toEqual([41, 41]);
    });

    it('con 200 en 24 horas da 429 aunque la última hora esté vacía, y devuelve el lugar de la hora', async () => {
      const ip = '198.51.100.88';
      await previos(`noreg-dia:ip:${ip}`, 200, 120);
      expect((await comprobarLleno(ip)).mensaje).toBe('Demasiados intentos. Intenta de nuevo más tarde.');
      expect([await contar(`noreg:ip:${ip}`), await contar(`noreg-dia:ip:${ip}`)]).toEqual([0, 200]);
    });
  });
});

describe('residente con código (modo por omisión): acceso/crear no existe (spec 031, T-1)', () => {
  let e: Awaited<ReturnType<typeof escenarioResidente>>;
  beforeAll(async () => {
    e = await escenarioResidente();
  });
  afterAll(() => e.cerrar());

  it('AC-3: acceso/crear da 404 y no crea cuenta; `contrasena` sigue sin `recuperacion` (contrato de siempre)', async () => {
    const r = await e.api(undefined, '203.0.113.60').post(`${R}/acceso/crear`, { celular: '8710000003', contrasena: CONTRASENA, avisoPrivacidad: AVISO_VIGENTE, terminos: TERMINOS_VIGENTE });
    expect([r.status, r.body.codigo]).toEqual([404, 'NO_ENCONTRADO']);
    expect((await e.admin.query("SELECT count(*)::int AS n FROM cuentas_residente WHERE celular = '8710000003'")).rows[0].n).toBe(0);
    expect((await e.api(undefined, '203.0.113.61').post(`${R}/acceso/celular`, { celular: MARIA })).body).toEqual({ siguiente: 'contrasena' });
  });
});
