import { createHash, randomUUID } from 'node:crypto';
import request from 'supertest';
import { appHttp, AVISO_VIGENTE, TERMINOS_VIGENTE, baseAislada, cliente, CONTRASENA_F1R, entrar, escenarioResidente } from './arnes';

const R = '/api/v1/residente';
const MARIA = '8710000001';
const ANA = '8710000003';
const CODIGO_MALO = '000000';

describe('residente: acceso (spec 002, T-3)', () => {
  let e: Awaited<ReturnType<typeof escenarioResidente>>;
  const api = (token?: string, ip?: string) => e.api(token, ip);
  /** Pide un código de `activar` para el celular y lo devuelve (envejece el anterior para saltar la espera de 60 s). */
  let ipN = 0;
  const pedir = async (celular: string, proposito: 'activar' | 'recuperar' = 'activar') => {
    await e.envejecerCodigos(celular, '90 seconds');
    const r = await api(undefined, `198.51.100.${++ipN}`).post(`${R}/acceso/codigo`, { celular, proposito });
    expect(r.status).toBe(200);
    return e.ultimoCodigo(celular, proposito);
  };
  const verificar = (celular: string, codigo: string, proposito = 'activar') => api().post(`${R}/acceso/verificar`, { celular, proposito, codigo });

  beforeAll(async () => {
    e = await escenarioResidente();
  });
  afterAll(() => e.cerrar());

  it('AC-2 / AC-UX-R2: los celulares de F1-R llevan a contraseña, código y no registrado; el celular se normaliza y se enmascara', async () => {
    const siguiente = async (celular: string) => (await api(undefined, '203.0.113.1').post(`${R}/acceso/celular`, { celular })).body;
    expect(await siguiente(MARIA)).toEqual({ siguiente: 'contrasena' });
    expect(await siguiente('8719999999')).toEqual({ siguiente: 'no_registrado' });
    // AC-3: José tiene el teléfono provisional; escribir el provisional nunca da acceso ("pídelo en la caja")
    expect(await siguiente('0000000000')).toEqual({ siguiente: 'no_registrado' });
    // Jardines Demo (proveedor) tiene el 8710000005: solo cuentan los residentes
    expect(await siguiente('8710000005')).toEqual({ siguiente: 'no_registrado' });
    expect(await siguiente(' +52 (871) 000-0003 ')).toEqual({ siguiente: 'codigo', celularEnmascarado: '••• ••• 0003', reenviarEnSegundos: 60, venceEnSegundos: 600 });
    // Ya se mandó el código de activar a Ana, y solo uno, a sus 10 dígitos
    expect(e.enviados.filter((x) => x.celular === ANA)).toHaveLength(1);
    expect(e.ultimoCodigo(ANA)).toMatch(/^\d{6}$/);
  });

  it('AC-2: un celular con formato inválido se rechaza junto al campo antes de consultar nada; el celular ya no es identidad', async () => {
    for (const mal of ['871000000', '87100000031', '+1 871 000 0003', 'ana.prueba@example.com', '']) {
      const r = await api(undefined, '203.0.113.2').post(`${R}/acceso/celular`, { celular: mal });
      expect([r.status, r.body.codigo, r.body.campos?.[0]?.campo]).toEqual([400, 'VALIDACION', 'celular']);
    }
    // La ruta y el campo del celular ya no existen (la ruta desconocida es 404 y el campo, 400 por la lista blanca)
    expect((await api(undefined, '203.0.113.2').post(`${R}/acceso/correo`, { correo: 'ana.prueba@example.com' })).status).toBe(404);
    expect((await api(undefined, '203.0.113.2').post(`${R}/acceso/celular`, { celular: ANA, correo: 'ana.prueba@example.com' })).status).toBe(400);
    // No gastaron consultas ni códigos
    expect((await e.admin.query("SELECT count(*)::int AS n FROM limites_residente WHERE llave LIKE '%203.0.113.2'")).rows[0].n).toBe(0);
  });

  it('un segundo "Continuar" dentro de 60 s no manda otro código y devuelve cuánto falta', async () => {
    const celular = '8719000001';
    await e.nuevoResidente(celular);
    const primero = await api(undefined, '203.0.113.3').post(`${R}/acceso/celular`, { celular });
    const segundo = await api(undefined, '203.0.113.3').post(`${R}/acceso/celular`, { celular });
    expect([primero.body.siguiente, primero.body.reenviarEnSegundos]).toEqual(['codigo', 60]);
    expect(segundo.body.siguiente).toBe('codigo');
    expect(segundo.body.reenviarEnSegundos).toBeLessThanOrEqual(60);
    expect(e.enviados.filter((x) => x.celular === celular)).toHaveLength(1);
  });

  it('AC-UX-R1 / activar: celular, código, verificación y contraseña dan la sesión; el token y el código solo se guardan como SHA-256', async () => {
    const celular = '8719000002';
    const titularId = await e.nuevoResidente(celular, 'Persona Activa');
    expect((await api().post(`${R}/acceso/celular`, { celular })).body.siguiente).toBe('codigo');
    const codigo = e.ultimoCodigo(celular);
    const v = await verificar(celular, codigo);
    expect(v.status).toBe(200);
    // Contraseñas que no cumplen REQ-R21: cada regla con su código
    const pone = (contrasena: string) => api().post(`${R}/acceso/contrasena`, { celular, proposito: 'activar', avisoPrivacidad: AVISO_VIGENTE, terminos: TERMINOS_VIGENTE, verificacion: v.body.verificacion, contrasena });
    expect((await pone('corta1')).body.campos.map((c: { codigo: string }) => c.codigo)).toEqual(['corta']);
    expect((await pone('sin-ningun-numero')).body.campos.map((c: { codigo: string }) => c.codigo)).toEqual(['sin_numero']);
    expect((await pone(`${'a1'.repeat(65)}`)).body.campos.map((c: { codigo: string }) => c.codigo)).toEqual(['larga']);
    const sesion = await pone('clave-nueva-123');
    expect(sesion.status).toBe(200);
    expect(sesion.body).toMatchObject({ celular, requiereElegirTitular: false, titularActivoId: titularId, titulares: [{ id: titularId, nombre: 'Persona Activa', privada: { nombre: 'Demo Norte' }, unidad: 'UNO-B-204' }] });
    expect(sesion.body.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    // GET /yo con el token
    expect((await api(sesion.body.token).get(`${R}/yo`)).body).toMatchObject({ celular, titularActivoId: titularId });
    // En la base solo hay SHA-256: ni el token, ni el código, ni la contraseña
    const filas = await e.admin.query(
      `SELECT (SELECT string_agg(token_sha256, ',') FROM sesiones_residente) AS t, (SELECT string_agg(codigo_sha256, ',') FROM codigos_residente) AS c, (SELECT string_agg(hash, ',') FROM cuentas_residente) AS h`,
    );
    expect(filas.rows[0].t).not.toContain(sesion.body.token);
    expect(filas.rows[0].c).not.toContain(codigo);
    expect(filas.rows[0].h).not.toContain('clave-nueva-123');
    expect(filas.rows[0].h).toContain('$argon2id$');
    // La verificación es de un solo uso; y ya hay cuenta: el estado del celular cambió
    expect((await pone('otra-clave-456')).body.codigo).toBe('VERIFICACION_INVALIDA');
    expect((await api().post(`${R}/acceso/celular`, { celular })).body.siguiente).toBe('contrasena');
  });

  it('AC-R3: sin verificación válida no se crea ninguna cuenta ni contraseña', async () => {
    const celular = '8719000003';
    await e.nuevoResidente(celular);
    await pedir(celular);
    const cuentas = async () => (await e.admin.query('SELECT count(*)::int AS n FROM cuentas_residente WHERE celular = $1', [celular])).rows[0].n;
    for (const verificacion of ['inventada', randomUUID(), 'x'.repeat(43)]) {
      const r = await api().post(`${R}/acceso/contrasena`, { celular, proposito: 'activar', avisoPrivacidad: AVISO_VIGENTE, terminos: TERMINOS_VIGENTE, verificacion, contrasena: 'clave-nueva-123' });
      expect([r.status, r.body.codigo]).toEqual([422, 'VERIFICACION_INVALIDA']);
    }
    // Una verificación de otro propósito o de otro celular tampoco sirve
    const otro = '8719000004';
    await e.nuevoResidente(otro);
    const v = await verificar(otro, await pedir(otro));
    const cruzada = await api().post(`${R}/acceso/contrasena`, { celular, proposito: 'activar', avisoPrivacidad: AVISO_VIGENTE, terminos: TERMINOS_VIGENTE, verificacion: v.body.verificacion, contrasena: 'clave-nueva-123' });
    expect(cruzada.body.codigo).toBe('VERIFICACION_INVALIDA');
    const recuperar = await api().post(`${R}/acceso/contrasena`, { celular: otro, proposito: 'recuperar', verificacion: v.body.verificacion, contrasena: 'clave-nueva-123' });
    expect(recuperar.body.codigo).toBe('VERIFICACION_INVALIDA');
    expect(await cuentas()).toBe(0);
    // Vencida (más de 15 minutos desde que se verificó)
    await e.admin.query("UPDATE codigos_residente SET verificacion_hasta = now() - interval '1 second' WHERE celular = $1", [otro]);
    const vencida = await api().post(`${R}/acceso/contrasena`, { celular: otro, proposito: 'activar', avisoPrivacidad: AVISO_VIGENTE, terminos: TERMINOS_VIGENTE, verificacion: v.body.verificacion, contrasena: 'clave-nueva-123' });
    expect(vencida.body.codigo).toBe('VERIFICACION_INVALIDA');
  });

  it('AC-R3: un código usado, vencido, reemplazado o con 5 intentos fallidos ya no sirve', async () => {
    // usado
    const usado = '8719000005';
    await e.nuevoResidente(usado);
    const c1 = await pedir(usado);
    expect((await verificar(usado, c1)).status).toBe(200);
    expect((await verificar(usado, c1)).body.codigo).toBe('SIN_CODIGO');
    // vencido (10 minutos)
    const vencido = '8719000006';
    await e.nuevoResidente(vencido);
    const c2 = await pedir(vencido);
    await e.envejecerCodigos(vencido, '11 minutes');
    const r2 = await verificar(vencido, c2);
    expect([r2.status, r2.body.codigo]).toEqual([422, 'CODIGO_VENCIDO']);
    // reemplazado por uno nuevo
    const reemplazado = '8719000007';
    await e.nuevoResidente(reemplazado);
    const viejo = await pedir(reemplazado);
    const nuevo = await pedir(reemplazado);
    expect(nuevo).not.toBe(viejo);
    const rv = await verificar(reemplazado, viejo);
    expect([rv.status, rv.body.codigo, rv.body.detalles.intentosRestantes]).toEqual([422, 'CODIGO_INCORRECTO', 4]);
    expect((await verificar(reemplazado, nuevo)).status).toBe(200);
    // 5 intentos fallidos: con el 5.º ya se agotó, y el correcto tampoco sirve
    const agotado = '8719000008';
    await e.nuevoResidente(agotado);
    const c4 = await pedir(agotado);
    const mal = c4 === CODIGO_MALO ? '111111' : CODIGO_MALO;
    const restantes: unknown[] = [];
    for (let i = 0; i < 4; i++) restantes.push((await verificar(agotado, mal)).body.detalles.intentosRestantes);
    expect(restantes).toEqual([4, 3, 2, 1]);
    const quinto = await verificar(agotado, mal);
    expect([quinto.status, quinto.body.codigo]).toEqual([422, 'CODIGO_AGOTADO']);
    expect((await verificar(agotado, c4)).body.codigo).toBe('CODIGO_AGOTADO');
    // y pedir uno nuevo lo arregla
    const c5 = await pedir(agotado);
    expect((await verificar(agotado, c5)).status).toBe(200);
  });

  it('AC-R4: el segundo código antes de 60 s, el sexto en una hora y el undécimo en el día reciben 429 con el tiempo de espera', async () => {
    const celular = '8719000009';
    await e.nuevoResidente(celular);
    const ip = '203.0.113.70';
    const pide = () => api(undefined, ip).post(`${R}/acceso/codigo`, { celular, proposito: 'activar' });
    expect((await pide()).status).toBe(200);
    const segundo = await pide();
    expect([segundo.status, segundo.body.codigo]).toEqual([429, 'DEMASIADOS_ENVIOS']);
    expect(segundo.body.detalles.reintentarEnSegundos).toBeLessThanOrEqual(60);
    expect(e.enviados.filter((x) => x.celular === celular)).toHaveLength(1);
    // 5 por hora: 4 más, cada uno 90 s después del anterior
    for (let i = 0; i < 4; i++) {
      await e.envejecerCodigos(celular, '90 seconds');
      expect((await pide()).status).toBe(200);
    }
    await e.envejecerCodigos(celular, '90 seconds');
    const sexto = await pide();
    expect([sexto.status, sexto.body.codigo]).toEqual([429, 'DEMASIADOS_ENVIOS']);
    expect(sexto.body.mensaje).toMatch(/^Pediste muchos códigos\. Intenta de nuevo en \d+ minutos?\.$/);
    expect(sexto.body.detalles.reintentarEnSegundos).toBeGreaterThan(60);
    expect(e.enviados.filter((x) => x.celular === celular)).toHaveLength(5);
    // 10 por día: con la hora ya libre, pasan 5 más (separados por 25 minutos) y el 11.º se rechaza
    await e.envejecerCodigos(celular, '65 minutes');
    for (let i = 0; i < 5; i++) {
      await e.envejecerCodigos(celular, '25 minutes');
      expect((await pide()).status).toBe(200);
    }
    await e.envejecerCodigos(celular, '25 minutes');
    const once = await pide();
    expect([once.status, once.body.codigo]).toEqual([429, 'DEMASIADOS_ENVIOS']);
    expect(once.body.detalles.reintentarEnSegundos).toBeGreaterThan(3600);
  });

  it('AC-R4: 20 códigos por hora desde una misma IP; las filas viejas no cuentan', async () => {
    const celular = '8719000010';
    await e.nuevoResidente(celular);
    const ip = '203.0.113.80';
    await e.admin.query("INSERT INTO limites_residente (llave, en) SELECT 'envio:ip:' || $1, now() - interval '30 minutes' FROM generate_series(1, 19)", [ip]);
    await e.admin.query("INSERT INTO limites_residente (llave, en) SELECT 'envio:ip:' || $1, now() - interval '2 hours' FROM generate_series(1, 50)", [ip]);
    const pide = () => api(undefined, ip).post(`${R}/acceso/codigo`, { celular, proposito: 'activar' });
    expect((await pide()).status).toBe(200); // el 20.º
    await e.envejecerCodigos(celular, '90 seconds');
    const veintiuno = await pide();
    expect([veintiuno.status, veintiuno.body.codigo]).toEqual([429, 'DEMASIADOS_ENVIOS']);
    expect(veintiuno.body.detalles.reintentarEnSegundos).toBeLessThanOrEqual(1800);
    // Otra IP no se ve afectada
    expect((await api(undefined, '203.0.113.81').post(`${R}/acceso/codigo`, { celular, proposito: 'activar' })).status).toBe(200);
  });

  it('AC-R4: la consulta 121 del celular en 15 minutos desde una IP recibe 429, aun con cuenta; otra IP sigue', async () => {
    const ip = '203.0.113.90';
    await e.admin.query("INSERT INTO limites_residente (llave, en) SELECT 'consulta:ip:' || $1, now() - interval '5 minutes' FROM generate_series(1, 119)", [ip]);
    const consulta = () => api(undefined, ip).post(`${R}/acceso/celular`, { celular: MARIA });
    expect((await consulta()).status).toBe(200); // la 120
    const r = await consulta();
    expect([r.status, r.body.codigo, r.body.mensaje]).toEqual([429, 'DEMASIADOS_INTENTOS', 'Demasiados intentos. Espera unos minutos.']);
    expect(r.body.detalles.reintentarEnSegundos).toBeGreaterThan(0);
    expect((await api(undefined, '203.0.113.91').post(`${R}/acceso/celular`, { celular: MARIA })).status).toBe(200);
    // Pasados 15 minutos vuelve a funcionar
    await e.admin.query("UPDATE limites_residente SET en = en - interval '16 minutes' WHERE llave = $1", [`consulta:ip:${ip}`]);
    expect((await consulta()).status).toBe(200);
  });

  it('AC-UX-R3 / AC-R4: contraseña incorrecta, a la sexta "demasiados"; la correcta entra y se queda guardada', async () => {
    const entra = (contrasena: string) => api(undefined, '203.0.113.100').post(`${R}/sesion`, { celular: MARIA, contrasena });
    for (let i = 0; i < 5; i++) {
      const r = await entra('mala-clave-1');
      expect([r.status, r.body.codigo, r.body.mensaje]).toEqual([401, 'CONTRASENA_INCORRECTA', 'La contraseña no es correcta.']);
    }
    // Aunque ahora sí acierte, ese celular está bloqueado
    const bloqueado = await entra(CONTRASENA_F1R);
    expect([bloqueado.status, bloqueado.body.codigo, bloqueado.body.mensaje]).toEqual([429, 'DEMASIADOS_INTENTOS', 'Demasiados intentos. Espera 15 minutos o recupera tu contraseña.']);
    expect(bloqueado.body.detalles.reintentarEnSegundos).toBeGreaterThan(0);
    // Los fallos viejos no cuentan
    await e.admin.query("UPDATE limites_residente SET en = en - interval '16 minutes' WHERE llave = $1", [`entrar:${MARIA}`]);
    const ok = await entra(CONTRASENA_F1R);
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ celular: MARIA, requiereElegirTitular: false, titulares: [{ nombre: 'María Ejemplo', unidad: 'UNO-A-101' }] });
    // Un celular sin cuenta responde igual que una contraseña mala
    const sinCuenta = await api().post(`${R}/sesion`, { celular: '8719999999', contrasena: 'cualquiera-1' });
    expect([sinCuenta.status, sinCuenta.body.codigo]).toEqual([401, 'CONTRASENA_INCORRECTA']);
  });

  it('hallazgo 1: el tope de 5 contraseñas malas es atómico aun con peticiones en paralelo, y los aciertos no cuentan', async () => {
    const celular = '8719000011';
    await e.nuevoResidente(celular);
    await e.activar(celular, 'clave-paralelo-1');
    // Cuatro aciertos seguidos no gastan intentos
    for (let i = 0; i < 4; i++) expect((await api(undefined, `198.51.101.${i}`).post(`${R}/sesion`, { celular, contrasena: 'clave-paralelo-1' })).status).toBe(200);
    // 12 fallos a la vez desde IPs distintas: pasan exactamente 5 a verificarse (401) y 7 se bloquean (429)
    const rafaga = await Promise.all(Array.from({ length: 12 }, (_, i) => api(undefined, `198.51.102.${i}`).post(`${R}/sesion`, { celular, contrasena: 'mala-clave-1' })));
    const estados = rafaga.map((r) => r.status).sort();
    expect([estados.filter((x) => x === 401).length, estados.filter((x) => x === 429).length]).toEqual([5, 7]);
    expect((await e.admin.query('SELECT count(*)::int AS n FROM limites_residente WHERE llave = $1', [`entrar:${celular}`])).rows[0].n).toBe(5);
    // Y una ráfaga con la contraseña correcta, ya bloqueado, tampoco pasa
    expect((await api(undefined, '198.51.103.1').post(`${R}/sesion`, { celular, contrasena: 'clave-paralelo-1' })).status).toBe(429);
  });

  describe('spec 055: topes por IP al entrar', () => {
    const entra = (ip: string, contrasena = CONTRASENA_F1R) => api(undefined, ip).post(`${R}/sesion`, { celular: MARIA, contrasena });
    const previos = (llave: string, n: number) => e.admin.query("INSERT INTO limites_residente (llave, en) SELECT $1, now() - interval '5 minutes' FROM generate_series(1, $2)", [llave, n]);
    const contar = async (llave: string) => (await e.admin.query('SELECT count(*)::int AS n FROM limites_residente WHERE llave = $1', [llave])).rows[0].n as number;

    it('30 fallos en 15 minutos: las entradas buenas no gastan ni borran fallos; con el tope lleno, 429 aunque la contraseña sea correcta', async () => {
      const ip = '198.51.105.1';
      await previos(`entrar:ip:${ip}`, 29);
      for (let i = 0; i < 2; i++) expect((await entra(ip)).status).toBe(200);
      expect([await contar(`entrar:ip:${ip}`), await contar(`entrar-total:ip:${ip}`)]).toEqual([29, 2]);
      expect((await entra(ip, 'mala-clave-1')).status).toBe(401);
      const llena = await entra(ip);
      expect([llena.status, llena.body.codigo]).toEqual([429, 'DEMASIADOS_INTENTOS']);
      expect((await entra('198.51.105.2')).status).toBe(200);
    });

    it('120 entradas en total en 15 minutos, también las buenas', async () => {
      const ip = '198.51.105.3';
      await previos(`entrar-total:ip:${ip}`, 119);
      expect((await entra(ip)).status).toBe(200);
      const llena = await entra(ip);
      expect([llena.status, llena.body.codigo]).toEqual([429, 'DEMASIADOS_INTENTOS']);
      expect(await contar(`entrar:ip:${ip}`)).toBe(0);
    });

    it('con 119 en el total, dos buenas simultáneas dan un 200 y un 429', async () => {
      const ip = '198.51.105.4';
      await previos(`entrar-total:ip:${ip}`, 119);
      expect((await Promise.all([entra(ip), entra(ip)])).map((r) => r.status).sort()).toEqual([200, 429]);
    });
  });

  it('hallazgo 2: por IP se limitan /sesion (30 fallos) y /acceso/contrasena (20) antes de hashear, y una verificación inventada se rechaza sin argon2', async () => {
    const ip = '198.51.104.1';
    await e.admin.query("INSERT INTO limites_residente (llave, en) SELECT 'entrar:ip:' || $1, now() - interval '5 minutes' FROM generate_series(1, 30)", [ip]);
    const bloqueada = await api(undefined, ip).post(`${R}/sesion`, { celular: MARIA, contrasena: CONTRASENA_F1R });
    expect([bloqueada.status, bloqueada.body.codigo]).toEqual([429, 'DEMASIADOS_INTENTOS']);
    expect((await api(undefined, '198.51.104.2').post(`${R}/sesion`, { celular: MARIA, contrasena: CONTRASENA_F1R })).status).toBe(200);

    const ip2 = '198.51.104.3';
    await e.admin.query("INSERT INTO limites_residente (llave, en) SELECT 'contrasena:ip:' || $1, now() - interval '5 minutes' FROM generate_series(1, 20)", [ip2]);
    const cuerpo = { celular: ANA, proposito: 'activar', avisoPrivacidad: AVISO_VIGENTE, terminos: TERMINOS_VIGENTE, verificacion: 'inventada', contrasena: 'clave-nueva-123' };
    const limitada = await api(undefined, ip2).post(`${R}/acceso/contrasena`, cuerpo);
    expect([limitada.status, limitada.body.codigo]).toEqual([429, 'DEMASIADOS_INTENTOS']);
    // Una verificación inventada se rechaza antes de calcular argon2
    const invalida = await api(undefined, '198.51.104.4').post(`${R}/acceso/contrasena`, cuerpo);
    expect([invalida.status, invalida.body.codigo]).toEqual([422, 'VERIFICACION_INVALIDA']);
    // Contraseña que no cumple las reglas: se rechaza antes de tocar la base de límites
    expect((await api(undefined, '198.51.104.5').post(`${R}/acceso/contrasena`, { ...cuerpo, contrasena: 'corta' })).status).toBe(400);
  });

  it('salir cierra la sesión y nunca falla (el vencimiento se prueba en residente-sesion-web)', async () => {
    const token = (await api().post(`${R}/sesion`, { celular: MARIA, contrasena: CONTRASENA_F1R })).body.token as string;
    expect((await api(token).get(`${R}/yo`)).status).toBe(200);
    expect((await api(token).delete(`${R}/sesion`)).status).toBe(204);
    const despues = await api(token).get(`${R}/yo`);
    expect([despues.status, despues.body.codigo]).toEqual([401, 'NO_AUTENTICADO']);
    expect((await api(token).delete(`${R}/sesion`)).status).toBe(204); // otra vez: no falla
    expect((await api().delete(`${R}/sesion`)).status).toBe(204); // sin token: no falla
    expect((await api('basura').get(`${R}/yo`)).status).toBe(401);
  });

  it('REQ-R6 / AC-UX-R7: recuperar la contraseña cierra TODAS las sesiones anteriores y entra con una nueva', async () => {
    const celular = '8719000012';
    await e.nuevoResidente(celular);
    const primera = await e.activar(celular, 'clave-uno-1');
    const segunda = (await api().post(`${R}/sesion`, { celular, contrasena: 'clave-uno-1' })).body.token as string;
    expect((await api(segunda).get(`${R}/yo`)).status).toBe(200);
    // Recuperar solo aplica a quien ya tiene cuenta; para quien no, responde igual y no manda nada
    const antes = e.enviados.length;
    expect((await api().post(`${R}/acceso/codigo`, { celular: '8719999999', proposito: 'recuperar' })).status).toBe(200);
    expect((await api().post(`${R}/acceso/codigo`, { celular: ANA, proposito: 'recuperar' })).status).toBe(200);
    expect(e.enviados.length).toBe(antes);
    const codigo = await pedir(celular, 'recuperar');
    const v = await verificar(celular, codigo, 'recuperar');
    expect(v.status).toBe(200);
    const nueva = await api().post(`${R}/acceso/contrasena`, { celular, proposito: 'recuperar', verificacion: v.body.verificacion, contrasena: 'clave-dos-2' });
    expect(nueva.status).toBe(200);
    for (const viejo of [primera.token, segunda]) expect((await api(viejo).get(`${R}/yo`)).status).toBe(401);
    expect((await api(nueva.body.token).get(`${R}/yo`)).status).toBe(200);
    expect((await api().post(`${R}/sesion`, { celular, contrasena: 'clave-uno-1' })).body.codigo).toBe('CONTRASENA_INCORRECTA');
    expect((await api().post(`${R}/sesion`, { celular, contrasena: 'clave-dos-2' })).status).toBe(200);
    // Un código de activar no sirve para recuperar
    await e.envejecerCodigos(celular, '90 seconds');
    expect((await verificar(celular, codigo, 'activar')).body.codigo).toBe('SIN_CODIGO');
  });

  it('AC-R5 / AC-3: un celular en dos titulares da el selector; la caja manda; sin titulares la sesión se cierra y el celular queda "no registrado"', async () => {
    const celular = '8719000013';
    const a = await e.nuevoResidente(celular, 'Doble Uno');
    const sesion0 = await e.activar(celular, 'clave-doble-1');
    expect([sesion0.titulares.length, sesion0.titularActivoId]).toEqual([1, a]); // con uno solo, no hay selector
    const b = await e.nuevoResidente(celular, 'Doble Dos');
    const login = (await api().post(`${R}/sesion`, { celular, contrasena: 'clave-doble-1' })).body;
    expect(login.titulares.map((t: { id: string }) => t.id).sort()).toEqual([a, b].sort());
    expect([login.titularActivoId, login.requiereElegirTitular]).toEqual([null, true]);
    // Elegir: uno de la cuenta sí, uno ajeno o inventado responde igual que un inexistente
    const t = api(login.token);
    const elegido = await t.put(`${R}/sesion/titular`, { titularId: b });
    expect([elegido.status, elegido.body.titularActivoId]).toEqual([200, b]);
    expect((await t.get(`${R}/yo`)).body.titularActivoId).toBe(b);
    const ajeno = await t.put(`${R}/sesion/titular`, { titularId: e.ids.titulares.maria });
    const inventado = await t.put(`${R}/sesion/titular`, { titularId: randomUUID() });
    expect([ajeno.status, ajeno.body]).toEqual([inventado.status, inventado.body]);
    expect(ajeno.status).toBe(404);
    expect((await t.put(`${R}/sesion/titular`, { titularId: 'no-es-uuid' })).status).toBe(400);

    // AC-3 con SCRUM-84: la caja le cambia el celular a uno: la siguiente petición ya no lo ve y el otro queda como activo
    const { api: caja } = await entrar(e.app, 'super.norte');
    const primero = await caja.patch(`/api/v1/titulares/${b}`, { celular: '8719100012', cuentaPortal: 'conservar' });
    expect([primero.status, primero.body.portalCambio]).toEqual([200, 'separada']);
    const uno = (await t.get(`${R}/yo`)).body;
    expect([uno.titulares.map((x: { id: string }) => x.id), uno.titularActivoId]).toEqual([[a], a]);
    // ... y al cambiar el otro, la cuenta se va con él: la sesión del número anterior se cierra y ese número queda "no registrado"
    const segundo = await caja.patch(`/api/v1/titulares/${a}`, { celular: '8719100011', cuentaPortal: 'conservar' });
    expect([segundo.status, segundo.body.portalCambio]).toEqual([200, 'movida']);
    const sin = await t.get(`${R}/yo`);
    expect([sin.status, sin.body.codigo]).toEqual([401, 'NO_AUTENTICADO']);
    expect((await api().post(`${R}/acceso/celular`, { celular })).body.siguiente).toBe('no_registrado');
    expect((await api().post(`${R}/sesion`, { celular, contrasena: 'clave-doble-1' })).status).toBe(401);
    expect(e.ids.titulares.jose).toBeDefined();
  });

  it('AC-R2: el Bearer de Ana no sirve en el panel y la cookie de un cajero no sirve en las rutas de residente', async () => {
    const celular = '8719000014';
    await e.nuevoResidente(celular);
    const { token } = await e.activar(celular);
    const bearer = { Authorization: `Bearer ${token}` };
    const http = e.app.getHttpServer();
    expect((await request(http).get(`/api/v1/titulares/${e.ids.titulares.ana}`).set(bearer)).status).toBe(401);
    expect((await request(http).get('/api/v1/busqueda?q=ana').set(bearer)).status).toBe(401);
    expect((await request(http).get('/api/v1/sesion').set(bearer)).status).toBe(401);
    expect((await request(http).post('/api/v1/titulares').set(bearer).set('Origin', 'http://localhost:5173').send({})).status).toBe(401);
    // Con la cookie del panel (aunque sea válida y con Origin), las rutas de residente piden Bearer
    const caja = await entrar(e.app, 'caja.norte');
    expect(caja.cookie).toBeDefined();
    const conCookie = cliente(e.app, caja.cookie);
    for (const r of [await conCookie.get(`${R}/yo`), await conCookie.put(`${R}/sesion/titular`, { titularId: e.ids.titulares.ana })]) {
      expect([r.status, r.body.codigo]).toEqual([401, 'NO_AUTENTICADO']);
    }
    // Y las rutas del panel siguen sirviendo a su cookie
    expect((await caja.api.get('/api/v1/sesion')).status).toBe(200);
  });

  it('spec 055 (AC-3): GET documentos, sin sesión, da el aviso y los términos vigentes; lo recibido sirve para aceptar', async () => {
    const r = await api(undefined, '198.51.104.20').get(`${R}/documentos`);
    expect(r.status).toBe(200);
    const texto = expect.any(String);
    expect(r.body).toEqual({ avisoPrivacidad: { ...AVISO_VIGENTE, borrador: expect.any(Boolean), texto }, terminos: { ...TERMINOS_VIGENTE, borrador: expect.any(Boolean), texto } });
    // Se puede guardar, pero siempre se revalida: con el mismo ETag, 304 sin cuerpo.
    expect([r.headers['cache-control'], r.headers.etag]).toEqual(['no-cache', expect.any(String)]);
    const igual = await api(undefined, '198.51.104.20').get(`${R}/documentos`).set('If-None-Match', r.headers.etag);
    expect([igual.status, igual.text]).toEqual([304, '']);
    // La huella es la del texto que viajó: el JSON no lo cambió.
    for (const d of [r.body.avisoPrivacidad, r.body.terminos]) expect(createHash('sha256').update(d.texto).digest('hex')).toBe(d.sha256);
    const aceptar = ({ version, sha256 }: { version: string; sha256: string }) => ({ version, sha256 });
    const celular = '8719000055';
    await e.nuevoResidente(celular);
    const { token } = await e.activar(celular, 'clave-nueva-123', '198.51.104.21', { avisoPrivacidad: aceptar(r.body.avisoPrivacidad), terminos: aceptar(r.body.terminos) });
    expect((await api(token).get(`${R}/inicio`)).status).toBe(200);
  });
});

describe('residente: interruptor RESIDENTES_HABILITADO (AC-R9)', () => {
  it('con el interruptor apagado (como en producción) todas las rutas de /residente responden 404', async () => {
    const base = await baseAislada();
    const app = await appHttp(base.urlApp); // sin RESIDENTES_HABILITADO
    try {
      const http = cliente(app, undefined, null);
      const respuestas = [
        await http.post(`${R}/acceso/celular`, { celular: MARIA }),
        await http.post(`${R}/acceso/codigo`, { celular: MARIA, proposito: 'activar' }),
        await http.post(`${R}/acceso/verificar`, { celular: MARIA, proposito: 'activar', codigo: '123456' }),
        await http.post(`${R}/acceso/contrasena`, { celular: MARIA, proposito: 'activar', avisoPrivacidad: AVISO_VIGENTE, terminos: TERMINOS_VIGENTE, verificacion: 'x', contrasena: 'clave-123456' }),
        await http.post(`${R}/sesion`, { celular: MARIA, contrasena: 'clave-123456' }),
        await http.delete(`${R}/sesion`),
        await http.get(`${R}/documentos`),
        await http.get(`${R}/yo`),
        await http.put(`${R}/sesion/titular`, { titularId: randomUUID() }),
        // Las 8 rutas de ResidenteController
        await http.get(`${R}/inicio`),
        await http.get(`${R}/tags/${randomUUID()}`),
        await http.get(`${R}/vehiculos`),
        await http.get(`${R}/perfil`),
        await http.get(`${R}/logo`),
        await http.post(`${R}/completar`, { celular: '8710000099' }),
        await http.post(`${R}/vehiculos/${randomUUID()}/completar`, { placas: 'ABC-123' }),
        await http.post(`${R}/cuenta/eliminar`, { contrasena: 'clave-123456' }),
      ];
      expect(respuestas.map((r) => [r.status, r.body.codigo])).toEqual(respuestas.map(() => [404, 'NO_ENCONTRADO']));
      // El panel no se ve afectado
      expect((await entrar(app, 'caja.norte')).res.status).toBe(200);
    } finally {
      await app.close();
      await base.destruir();
    }
  });
});
