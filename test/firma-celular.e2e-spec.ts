import { Logger } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { Client } from 'pg';
import request from 'supertest';
import { ALMACEN_ARCHIVOS, AlmacenMemoria } from '../src/comun/almacen-archivos';
import { type CatalogoTextos, sha256 } from '../src/comun/textos-firma';
import type { Trazo } from '../src/core/firmas';
import { TEXTOS_FIRMA } from '../src/modulos/firmas/textos.provider';
import { entrar, escenarioHttp, esperarBloqueo, ORIGEN, paginasPdf } from './arnes';

/** Spec 045 (G5): la firma en el celular con un código. Es una página pública, así que casi todo aquí es lo que NO debe pasar. Datos ficticios. */
const V = '/api/v1';
const TRAZO: Trazo = { ancho: 400, alto: 200, lineas: [[[20, 180], [20, 20]], [[20, 180], [380, 180]]] };
const OTRO: Trazo = { ancho: 400, alto: 200, lineas: [[[0, 0], [300, 150]]] };
const VENCIDO = { codigo: 'ENLACE_NO_VIGENTE', mensaje: 'Este código ya venció. Pide uno nuevo en la caja y vuelve a escanearlo.' };
const NAVEGADOR = 'Navegador de prueba/1.0';

describe('firma en el celular (spec 045, G5)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  let almacen: AlmacenMemoria;
  let textos: CatalogoTextos;
  const logs: string[] = [];
  const tokens: string[] = [];
  beforeAll(async () => {
    process.env.DOCUMENTOS_ALMACEN = 'memoria';
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte', 'caja.sur']);
    delete process.env.DOCUMENTOS_ALMACEN;
    (e.app as unknown as { set: (k: string, v: number) => void }).set('trust proxy', 2); // como en producción: cliente → Traefik → nginx → API
    almacen = e.app.get(ALMACEN_ARCHIVOS);
    textos = e.app.get(TEXTOS_FIRMA);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
    for (const nivel of ['log', 'warn', 'error', 'debug'] as const) jest.spyOn(Logger.prototype, nivel).mockImplementation((...x: unknown[]) => void logs.push(x.map(String).join(' ')));
    await db.query("UPDATE titulares SET nombre = 'María Ejemplo Ficticia', celular = '8710000077' WHERE id = $1", [e.ids.titulares.maria]);
  });
  beforeEach(() => db.query('DELETE FROM limites_residente'));
  afterAll(async () => {
    jest.restoreAllMocks();
    await db.end();
    await e.cerrar();
  });

  /** El celular: sin cookie, con el origen de la web. Los proxies agregan al final a quien les habló; lo que venga antes lo escribió el cliente. */
  const celular = (ruta: string, cuerpo: object, ip = '203.0.113.20') => request(e.app.getHttpServer()).post(`${V}/firma/${ruta}`).set('Origin', ORIGEN).set('X-Forwarded-For', `${ip}, 192.0.2.10`).set('User-Agent', NAVEGADOR).send(cuerpo);
  const crear = (t: string, u = 'caja.norte') => e.api(u).post(`${V}/titulares/${e.ids.titulares[t]}/enlaces-firma`);
  const enlace = async (t: string, u = 'caja.norte'): Promise<string> => {
    const r = await crear(t, u);
    expect([r.status, r.body.codigo]).toEqual([201, undefined]);
    tokens.push(r.body.token);
    return r.body.token as string;
  };
  const leer = async (token: string, clase = 'aviso_privacidad') => {
    const r = await celular('texto', { token, clase });
    expect([r.status, r.body.codigo]).toEqual([200, undefined]);
    return r.body as { version: string; huella: string; texto: string };
  };
  const firmar = (token: string, l: { version: string; huella: string }, clase = 'aviso_privacidad', extra: object = {}, ip?: string) => celular('firmar', { token, clase, version: l.version, huella: l.huella, leidoCompleto: true, trazo: TRAZO, ...extra }, ip);
  const cuenta = async () => (await db.query('SELECT count(*)::int AS n FROM firmas_titular')).rows[0].n as number;
  const lista = async (t: string) => (await e.api('caja.norte').get(`${V}/titulares/${e.ids.titulares[t]}/documentos`)).body;
  const noSirve = async (token: string) => {
    await db.query('DELETE FROM limites_residente');
    for (const r of [await celular('abrir', { token }), await celular('texto', { token, clase: 'aviso_privacidad' }), await firmar(token, { version: '2026-12-20', huella: 'a'.repeat(64) })]) expect([r.status, r.body]).toEqual([410, VENCIDO]);
  };
  let n = 0;
  /** Un titular más en la misma casa que Ana, sin ninguna firma. */
  const nuevo = async (): Promise<string> => {
    const t = `nuevo${++n}`;
    e.ids.titulares[t] = (await db.query("INSERT INTO titulares (empresa_id, privada_id, tipo, nombre, unidad_id, tenencia) SELECT empresa_id, privada_id, tipo, $2, unidad_id, tenencia FROM titulares WHERE id = $1 RETURNING id", [e.ids.titulares.ana, `Persona Inventada ${n}`])).rows[0].id;
    return t;
  };

  it('el celular ve solo el nombre incompleto, la privada y lo que falta; ni la casa, ni el teléfono, ni identificadores', async () => {
    const r = await crear('maria');
    expect(r.status).toBe(201);
    expect(r.body).toEqual({ id: expect.any(String), token: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/), venceEn: expect.any(String), documentos: [{ clase: 'aviso_privacidad', titulo: 'Aviso de privacidad' }, { clase: 'reglamento', titulo: 'Reglamento de residentes' }] });
    expect(r.headers['cache-control']).toBe('no-store');
    expect(Date.parse(r.body.venceEn) - Date.now()).toBeGreaterThan(29 * 60_000);
    expect(Date.parse(r.body.venceEn) - Date.now()).toBeLessThanOrEqual(30 * 60_000 + 2_000);
    tokens.push(r.body.token);
    const a = await celular('abrir', { token: r.body.token });
    expect([a.status, a.body]).toEqual([200, { nombre: 'María E.', privada: 'Demo Norte', venceEn: r.body.venceEn, documentos: [{ clase: 'aviso_privacidad', titulo: 'Aviso de privacidad', borrador: false }, { clase: 'reglamento', titulo: 'Reglamento de residentes', borrador: false }] }]);
    expect([a.headers['cache-control'], a.headers['referrer-policy'], a.headers['x-content-type-options'], a.headers['set-cookie'], a.headers['access-control-allow-origin']]).toEqual(['no-store', 'no-referrer', 'nosniff', undefined, undefined]);
    const t = await celular('texto', { token: r.body.token, clase: 'reglamento' });
    expect(Object.keys(t.body).sort()).toEqual(['borrador', 'clase', 'huella', 'texto', 'titulo', 'version']);
    expect(sha256(t.body.texto)).toBe(t.body.huella);
    const calle = (await db.query('SELECT c.nombre FROM titulares t JOIN unidades u ON u.id = t.unidad_id JOIN calles c ON c.id = u.calle_id WHERE t.id = $1', [e.ids.titulares.maria])).rows[0].nombre;
    // Lo que la caja sí recibe para enseñarlo, aquí no va (firmar responde lo mismo que abrir: abajo se compara completo).
    const enCaja = (await e.api('caja.norte').get(`${V}/titulares/${e.ids.titulares.maria}/firmas/reglamento/texto`)).body;
    expect(enCaja).toEqual({ ...t.body, impreso: { nombre: 'María Ejemplo Ficticia', domicilio: expect.stringContaining(calle) }, huellaImpreso: expect.stringMatching(/^[0-9a-f]{64}$/) });
    for (const x of ['impreso', 'huellaImpreso', enCaja.impreso.nombre, enCaja.impreso.domicilio, enCaja.huellaImpreso]) expect([x, (a.text + t.text).includes(x)]).toEqual([x, false]);
    expect((await firmar(r.body.token, t.body, 'reglamento', { huellaImpreso: enCaja.huellaImpreso })).status).toBe(400); // ni la acepta
    for (const x of ['Ficticia', '8710000077', calle, e.ids.titulares.maria, r.body.id, 'caja.norte']) expect([x, (a.text + t.text).includes(x)]).toEqual([x, false]);
    // En la base solo está su huella.
    expect((await db.query('SELECT token_sha256 FROM enlaces_firma')).rows.map((f) => f.token_sha256)).toEqual([sha256(r.body.token)]);
  });

  it('firma todo con un solo código, por el mismo camino que en la caja; queda la IP y el navegador, y la caja ve el avance', async () => {
    const token = await enlace('maria');
    expect((await lista('maria')).enlaceFirma).toEqual({ id: expect.any(String), venceEn: expect.any(String), abiertoEn: null, por: { id: e.ids.usuarios['caja.norte'], nombre: 'caja.norte' } });
    await celular('abrir', { token });
    expect((await lista('maria')).enlaceFirma.abiertoEn).toEqual(expect.any(String));
    const aviso = await firmar(token, await leer(token));
    expect([aviso.status, aviso.body]).toEqual([200, { nombre: 'María E.', privada: 'Demo Norte', venceEn: expect.any(String), documentos: [{ clase: 'reglamento', titulo: 'Reglamento de residentes', borrador: false }] }]);
    expect((await lista('maria')).firmasPendientes.map((p: { clase: string }) => p.clase)).toEqual(['reglamento']); // avanza mientras el código sigue vivo
    const l = await leer(token, 'reglamento');
    const r = await firmar(token, l, 'reglamento');
    expect([r.status, r.body.documentos]).toEqual([200, []]);
    const [f] = (await db.query("SELECT f.*, d.clave FROM firmas_titular f JOIN documentos_titular d ON d.id = f.documento_id WHERE f.titular_id = $1 AND f.clase = 'reglamento'", [e.ids.titulares.maria])).rows;
    expect(f).toMatchObject({ medio: 'celular', ip: '203.0.113.20', navegador: NAVEGADOR, enlace_id: expect.any(String), atendio_por: e.ids.usuarios['caja.norte'], huella_texto: l.huella, impreso: { nombre: 'María Ejemplo Ficticia', atendio: 'caja.norte' } });
    // El PDF sí lleva el nombre completo y el domicilio.
    const documento = (await lista('maria')).firmas.find((x: { clase: string }) => x.clase === 'reglamento');
    expect(documento.medio).toBe('celular');
    const pdf = await e.api('super.norte').get(`${V}/documentos/${documento.documentoId}/archivo`).buffer(true).parse((res, cb) => {
      const partes: Buffer[] = [];
      res.on('data', (p: Buffer) => partes.push(p));
      res.on('end', () => cb(null, Buffer.concat(partes)));
    });
    const impreso = paginasPdf(pdf.body).map((p) => p.texto).join(' ').replace(/\s+/g, ' ');
    expect([impreso.includes('María Ejemplo Ficticia'), impreso.includes(f.impreso.domicilio)]).toEqual([true, true]);
    // Repetir el último envío (se perdió la respuesta) no firma otra vez; abrirlo de nuevo ya no se puede.
    const antes = await cuenta();
    const otra = await firmar(token, l, 'reglamento');
    expect([otra.status, otra.body.documentos, await cuenta()]).toEqual([200, [], antes]);
    expect((await firmar(token, l, 'reglamento', { trazo: OTRO })).body).toEqual(VENCIDO);
    expect((await celular('abrir', { token })).body).toEqual(VENCIDO);
    const historial = (await e.api('super.norte').get(`${V}/titulares/${e.ids.titulares.maria}/historial?tipo=documentos`)).body.items.map((m: { frase: string }) => m.frase);
    expect(historial).toEqual(expect.arrayContaining(['Documento firmado en su celular: reglamento', 'Código para firmar en su celular']));
  });

  it('inventado, mal escrito, vencido, cancelado y usado: la misma respuesta y un tiempo parejo', async () => {
    const [vencido, cancelado, vigente] = [await enlace(await nuevo()), await enlace('jose'), await enlace('jose')]; // el segundo de Jose cancela el primero
    await db.query("UPDATE enlaces_firma SET creado_en = creado_en - interval '31 minutes', expira_en = expira_en - interval '31 minutes' WHERE token_sha256 = $1", [sha256(vencido)]);
    expect((await celular('abrir', { token: vigente })).status).toBe(200);
    const t = await nuevo();
    const usado = await enlace(t);
    for (const clase of ['aviso_privacidad', 'reglamento']) expect((await firmar(usado, await leer(usado, clase), clase)).status).toBe(200);
    const casos: Record<string, string> = { inventado: randomBytes(32).toString('base64url'), malEscrito: "' OR 1=1 --", vacio: '', casi: `${vigente.slice(0, 42)}${vigente.endsWith('A') ? 'E' : 'A'}`, vencido, cancelado, usado };
    const tiempos: Record<string, number> = {};
    for (const [caso, token] of Object.entries(casos)) {
      await db.query('DELETE FROM limites_residente');
      await noSirve(token);
      const muestras: number[] = [];
      for (let i = 0; i < 5; i++) {
        const t0 = performance.now();
        const r = await celular('abrir', { token });
        muestras.push(performance.now() - t0);
        expect([caso, r.status, r.body]).toEqual([caso, 410, VENCIDO]);
      }
      tiempos[caso] = muestras.sort((a, b) => a - b)[2];
    }
    const todos = Object.values(tiempos);
    expect(Math.min(...todos)).toBeGreaterThanOrEqual(245);
    expect(Math.max(...todos) - Math.min(...todos)).toBeLessThan(60);
  });

  it('adivinar: tras 20 fallos desde la misma red, 429 a lo que no sirve; un código bueno de esa red sigue sirviendo hasta firmar', async () => {
    const bueno = await enlace(await nuevo());
    const intentar = (ip: string) => celular('abrir', { token: randomBytes(32).toString('base64url') }, ip);
    for (let i = 0; i < 4; i++) expect((await Promise.all(Array.from({ length: 5 }, () => intentar('198.51.100.7')))).map((r) => r.status)).toEqual(Array(5).fill(410));
    const t0 = performance.now();
    const r = await intentar('198.51.100.7');
    expect([r.status, r.body]).toEqual([429, { codigo: 'DEMASIADOS_INTENTOS', mensaje: expect.any(String), detalles: { reintentarEn: expect.any(Number) } }]);
    expect(performance.now() - t0).toBeGreaterThanOrEqual(245);
    expect((await celular('abrir', { token: bueno }, '198.51.100.7')).status).toBe(200);
    expect((await firmar(bueno, await leer(bueno), 'aviso_privacidad', {}, '198.51.100.7')).status).toBe(200);
    for (let i = 0; i < 20; i++) await intentar(`2001:db8:1:2::${i + 1}`);
    expect([(await intentar('2001:db8:1:2:ffff::9')).status, (await intentar('2001:db8:1:3::1')).status]).toEqual([429, 410]);
  });

  it('una cabecera X-Forwarded-For falsa no cambia la IP: ni para contar intentos ni en la evidencia', async () => {
    for (let i = 0; i < 20; i++) expect((await celular('abrir', { token: 'x' }, `198.51.100.${i + 1}, 203.0.113.60`)).status).toBe(410);
    expect((await celular('abrir', { token: 'x' }, '198.51.100.200, 203.0.113.60')).status).toBe(429);
    const t = await nuevo();
    const token = await enlace(t);
    expect((await firmar(token, await leer(token), 'aviso_privacidad', {}, '198.51.100.99, 203.0.113.61')).status).toBe(200);
    expect((await db.query('SELECT ip FROM firmas_titular WHERE titular_id = $1', [e.ids.titulares[t]])).rows).toEqual([{ ip: '203.0.113.61' }]);
  });

  it('insistir con un código bueno también tiene tope', async () => {
    const token = await enlace('jose');
    const l = await leer(token);
    const estados: number[] = [];
    // Cada vez desde otra red: el tope es del código.
    for (let i = 0; i < 14; i++) estados.push((await firmar(token, l, 'aviso_privacidad', { trazo: { ...TRAZO, lineas: [] } }, `203.0.113.${100 + i}`)).status);
    expect([estados.slice(0, 12), estados.slice(12)]).toEqual([Array(12).fill(422), [429, 429]]);
  });

  it('`mostrado`: se compara con lo que se va a imprimir, completo o abreviado, con la clave de la casa; repetir lo guardado contesta igual', async () => {
    const t = await nuevo();
    await db.query("UPDATE titulares SET nombre = 'Persona  Mostrada Ficticia' WHERE id = $1", [e.ids.titulares[t]]);
    const clave = (await db.query('SELECT u.clave FROM titulares t JOIN unidades u ON u.id = t.unidad_id WHERE t.id = $1', [e.ids.titulares[t]])).rows[0].clave as string;
    const token = await enlace(t);
    const l = await leer(token);
    const antes = await cuenta();
    for (const mostrado of [
      { nombre: 'Otra Persona Ficticia' }, { nombre: 'persona mostrada ficticia' }, { nombre: 'Persona M' }, { nombre: 'Persona Mostrada Ficticia', unidad: 'OTRA-1' },
      { nombre: 'Persona Mostrada Ficticia', unidad: null },
      // El abreviado solo es de `/firma`, que no manda `unidad`; quien la manda enseñó el nombre completo.
      { nombre: 'Persona M.', unidad: clave }, { nombre: 'Persona M.', unidad: null },
    ]) {
      const r = await firmar(token, l, 'aviso_privacidad', { mostrado });
      expect([mostrado, r.status, r.body.codigo]).toEqual([mostrado, 409, 'DATOS_CAMBIARON']);
      expect(r.body.mensaje).not.toMatch(/Persona|OTRA/);
    }
    for (const mostrado of [{}, { nombre: '' }, { nombre: 'x'.repeat(301) }, { nombre: 'x', unidad: 'x'.repeat(61) }, { nombre: 'x', de: 'más' }, 'Persona', [], [{ nombre: 'x' }]]) {
      expect([mostrado, (await firmar(token, l, 'aviso_privacidad', { mostrado })).status]).toEqual([mostrado, 400]);
    }
    expect(await cuenta()).toBe(antes);
    // Los espacios de más no cuentan; el envío repetido contesta igual, diga lo que diga `mostrado` o sin él.
    // Son más envíos que el tope por código.
    await db.query('DELETE FROM limites_residente');
    const bien = { nombre: '  Persona Mostrada Ficticia ', unidad: clave };
    expect((await firmar(token, l, 'aviso_privacidad', { mostrado: bien })).status).toBe(200);
    for (const extra of [{ mostrado: bien }, { mostrado: { nombre: 'Otra' } }, {}]) expect((await firmar(token, l, 'aviso_privacidad', extra)).status).toBe(200);
    // La pantalla de `/firma`: el nombre abreviado de `abrir` y sin casa. Es el último documento: el código queda usado y repetir sigue contestando 200.
    const abreviado = (await celular('abrir', { token })).body.nombre as string;
    const r = await leer(token, 'reglamento');
    for (const extra of [{ mostrado: { nombre: abreviado } }, { mostrado: { nombre: 'Otra' } }, {}]) expect((await firmar(token, r, 'reglamento', extra)).status).toBe(200);
    expect(await cuenta()).toBe(antes + 2);
    expect(logs.join('\n')).not.toMatch(/Persona\s+Mostrada|Otra Persona/);
  });

  it('dos celulares a la vez con el mismo código: una sola firma', async () => {
    const t = await nuevo();
    const token = await enlace(t);
    const l = await leer(token);
    const antes = [await cuenta(), almacen.cuantos()];
    const r = await Promise.all([firmar(token, l), firmar(token, l, 'aviso_privacidad', { trazo: OTRO }, '203.0.113.99')]);
    expect(r.map((x) => x.status).sort()).toEqual([200, 409]);
    expect(r.find((x) => x.status === 409)?.body).toEqual({ codigo: 'YA_FIRMADO', mensaje: 'Esta persona ya firmó esta versión.' }); // sin el id del documento
    expect([await cuenta(), almacen.cuantos()]).toEqual([antes[0] + 1, antes[1] + 1]);
  });

  it('un código solo sirve para su persona y su privada, diga lo que diga el cuerpo', async () => {
    const t = await nuevo();
    const token = await enlace(t);
    const l = await leer(token);
    for (const extra of [{ titularId: e.ids.titulares.jose }, { privadaId: e.ids.privadas.sur }, { medio: 'caja' }]) expect((await firmar(token, l, 'aviso_privacidad', extra)).status).toBe(400);
    expect((await firmar(token, l)).status).toBe(200);
    const filas = (await db.query('SELECT titular_id, privada_id FROM firmas_titular ORDER BY creado_en DESC LIMIT 1')).rows;
    expect(filas).toEqual([{ titular_id: e.ids.titulares[t], privada_id: e.ids.privadas.norte }]);
    expect((await crear('jose', 'caja.sur')).status).toBe(404); // de otra privada no se puede crear
    // El código no es una sesión del panel ni del portal, y la cookie del panel no sirve en lugar del código.
    const panel = request(e.app.getHttpServer()).get(`${V}/titulares/${e.ids.titulares.jose}/documentos`);
    expect((await panel.set('Authorization', `Bearer ${token}`).set('Cookie', `__Host-keyloop=${token}`)).status).toBe(401);
    expect((await e.api('caja.norte').post(`${V}/firma/abrir`, {})).status).toBe(400);
  });

  it('si se desactiva a quien lo creó, o pierde la privada, el código deja de servir; también a media firma', async () => {
    const t = await nuevo();
    const token = await enlace(t, 'super.norte');
    const quien = e.ids.usuarios['super.norte'];
    await db.query('DELETE FROM usuario_privadas WHERE usuario_id = $1 AND privada_id = $2', [quien, e.ids.privadas.norte]);
    await noSirve(token);
    await db.query('INSERT INTO usuario_privadas (empresa_id, usuario_id, privada_id) SELECT empresa_id, id, $2 FROM usuarios WHERE id = $1', [quien, e.ids.privadas.norte]);
    const l = await leer(token);
    const antes = [await cuenta(), almacen.cuantos()];
    // La desactivación empezó antes de guardar la firma y se confirma mientras la firma espera.
    const otra = new Client({ connectionString: e.base.urlAdmin });
    await otra.connect();
    await otra.query('BEGIN');
    await otra.query('UPDATE usuarios SET activo = false WHERE id = $1', [quien]);
    const enCurso = firmar(token, l).then((r) => r);
    await esperarBloqueo(db);
    await otra.query('COMMIT');
    await otra.end();
    const r = await enCurso;
    expect([r.status, r.body]).toEqual([410, VENCIDO]);
    expect([await cuenta(), almacen.cuantos()]).toEqual(antes);
    await noSirve(token);
    await db.query('UPDATE usuarios SET activo = true WHERE id = $1', [quien]);
  });

  /** Un cajero nuevo de Demo Norte, con su sesión: para probar lo que le pasa a sus códigos sin tocar a los demás. */
  let c = 0;
  const cajero = async () => {
    const usuario = `caja.prueba${++c}`;
    const r = await e.api('admin.demo').post(`${V}/usuarios`, { usuario, nombre: `Cajero de prueba ${c}`, rol: 'cajero', contrasena: 'clave-de-prueba-1', privadaIds: [e.ids.privadas.norte] });
    expect([r.status, r.body.codigo]).toEqual([201, undefined]);
    const { api } = await entrar(e.app, usuario, 'clave-de-prueba-1');
    const id = r.body.id as string;
    return {
      id, api,
      editar: (d: object) => e.api('admin.demo').patch(`${V}/usuarios/${id}`, d),
      enlace: async (t: string): Promise<string> => {
        const x = await api.post(`${V}/titulares/${e.ids.titulares[t]}/enlaces-firma`);
        expect([x.status, x.body.codigo]).toEqual([201, undefined]);
        tokens.push(x.body.token);
        return x.body.token as string;
      },
    };
  };

  it('desactivar a quien lo creó, restablecer o cambiar su contraseña, o quitarle la privada cancela sus códigos, y deshacerlo no los revive', async () => {
    const ajeno = await enlace(await nuevo());
    const casos: [string, (u: Awaited<ReturnType<typeof cajero>>) => Promise<{ status: number }>, object][] = [
      ['desactivar', async (u) => u.editar({ activo: false }), { activo: true }],
      ['restablecer la contraseña', async (u) => u.editar({ contrasena: 'otra-clave-de-prueba-2' }), { nombre: 'Otro nombre' }],
      ['cambiar la propia', async (u) => u.api.put(`${V}/sesion/contrasena`, { actual: 'clave-de-prueba-1', nueva: 'otra-clave-de-prueba-2' }), { nombre: 'Otro nombre' }],
      ['quitarle la privada', async (u) => u.editar({ privadaIds: [e.ids.privadas.sur] }), { privadaIds: [e.ids.privadas.norte] }],
    ];
    for (const [caso, hacer, deshacer] of casos) {
      const u = await cajero();
      const token = await u.enlace(await nuevo());
      expect([caso, (await celular('abrir', { token })).status]).toEqual([caso, 200]);
      const r = await hacer(u);
      expect([caso, r.status < 300]).toEqual([caso, true]);
      await noSirve(token);
      expect([caso, (await u.editar(deshacer)).status]).toEqual([caso, 200]);
      await noSirve(token);
    }
    expect((await celular('abrir', { token: ajeno })).status).toBe(200); // los de los demás siguen
    // Lo que no le quita nada no cancela.
    const u = await cajero();
    const token = await u.enlace(await nuevo());
    for (const d of [{ nombre: 'Nombre nuevo' }, { privadaIds: [e.ids.privadas.norte, e.ids.privadas.sur] }]) await u.editar(d);
    expect((await celular('abrir', { token })).status).toBe(200);
  });

  it('desactivarlo desde el panel a media firma: no queda firma ni se traban', async () => {
    const u = await cajero();
    const token = await u.enlace(await nuevo());
    const l = await leer(token);
    const antes = [await cuenta(), almacen.cuantos()];
    const guardar = almacen.guardar.bind(almacen);
    jest.spyOn(almacen, 'guardar').mockImplementationOnce(async (clave, datos) => {
      await guardar(clave, datos);
      expect((await u.editar({ activo: false })).status).toBe(200);
    });
    expect((await firmar(token, l)).body).toEqual(VENCIDO);
    expect([await cuenta(), almacen.cuantos()]).toEqual(antes);
    for (let i = 0; i < 6; i++) {
      const v = await cajero();
      const x = await v.enlace(await nuevo());
      const y = await leer(x);
      const [f, p] = await Promise.all([firmar(x, y), new Promise((r) => setTimeout(r, i * 15)).then(() => v.editar({ activo: false }))]);
      expect([[200, 410].includes(f.status), p.status]).toEqual([true, 200]);
    }
  });

  it('un código pedido justo mientras se desactiva a su creador no llega a existir', async () => {
    const u = await cajero();
    const t = await nuevo();
    const otra = new Client({ connectionString: e.base.urlAdmin });
    await otra.connect();
    await otra.query('BEGIN');
    await otra.query("SELECT pg_advisory_xact_lock(hashtext('codigo-firma:' || $1::text))", [u.id]);
    // La petición ya comprobó la sesión cuando empieza la desactivación.
    const enCurso = u.api.post(`${V}/titulares/${e.ids.titulares[t]}/enlaces-firma`).then((r) => r);
    await esperarBloqueo(db);
    await otra.query('UPDATE usuarios SET activo = false WHERE id = $1', [u.id]);
    await otra.query('DELETE FROM sesiones WHERE usuario_id = $1', [u.id]);
    await otra.query('COMMIT');
    await otra.end();
    const r = await enCurso;
    expect([r.status, r.body.codigo]).toEqual([401, 'NO_AUTENTICADO']);
    expect((await db.query('SELECT 1 FROM enlaces_firma WHERE titular_id = $1', [e.ids.titulares[t]])).rowCount).toBe(0);
  });

  /** Con el candado de los códigos de `usuarioId` tomado desde otra conexión, lanza `peticion`, espera a que se detenga y corre `mientras` antes de soltarlo. */
  const conCandado = async (usuarioId: string, peticion: () => PromiseLike<{ status: number; body: { codigo?: string } }>, mientras: (otra: Client) => Promise<unknown> = async () => undefined) => {
    const otra = new Client({ connectionString: e.base.urlAdmin });
    await otra.connect();
    try {
      await otra.query('BEGIN');
      await otra.query("SELECT pg_advisory_xact_lock(hashtext('codigo-firma:' || $1::text))", [usuarioId]);
      const enCurso = Promise.resolve(peticion());
      await esperarBloqueo(db);
      expect((await db.query("SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted AND database = (SELECT oid FROM pg_database WHERE datname = current_database())")).rows[0].n).toBe(1);
      await mientras(otra);
      await otra.query('COMMIT');
      return await enCurso;
    } finally {
      await otra.end();
    }
  };
  const cambiarLaPropia = (u: Awaited<ReturnType<typeof cajero>>) => u.api.put(`${V}/sesion/contrasena`, { actual: 'clave-de-prueba-1', nueva: 'otra-clave-de-prueba-2' });

  it('desactivar, restablecer, quitar la privada y cambiar la contraseña propia esperan el mismo candado que crear un código', async () => {
    const casos: [string, (u: Awaited<ReturnType<typeof cajero>>) => PromiseLike<{ status: number; body: { codigo?: string } }>][] = [
      ['desactivar', (u) => u.editar({ activo: false })],
      ['restablecer', (u) => u.editar({ contrasena: 'otra-clave-de-prueba-2' })],
      ['quitar la privada', (u) => u.editar({ privadaIds: [e.ids.privadas.sur] })],
      ['cambiar la propia', cambiarLaPropia],
    ];
    for (const [caso, hacer] of casos) {
      const u = await cajero();
      const antes = (await db.query('SELECT activo, hash FROM usuarios WHERE id = $1', [u.id])).rows;
      const r = await conCandado(u.id, () => hacer(u), async () => expect([caso, (await db.query('SELECT activo, hash FROM usuarios WHERE id = $1', [u.id])).rows]).toEqual([caso, antes]));
      expect([caso, r.status < 300]).toEqual([caso, true]);
    }
  });

  it('un cambio de contraseña propio no pisa el restablecimiento que acaba de hacer un administrador', async () => {
    const u = await cajero();
    const r = await conCandado(u.id, () => cambiarLaPropia(u), async (otra) => {
      await otra.query("UPDATE usuarios SET hash = 'la que puso el administrador' WHERE id = $1", [u.id]);
      await otra.query('DELETE FROM sesiones WHERE usuario_id = $1', [u.id]);
    });
    expect([r.status, r.body.codigo]).toEqual([401, 'NO_AUTENTICADO']);
    expect((await db.query('SELECT hash FROM usuarios WHERE id = $1', [u.id])).rows).toEqual([{ hash: 'la que puso el administrador' }]);
    expect((await db.query("SELECT 1 FROM bitacora WHERE entidad = 'usuario' AND entidad_id = $1 AND accion = 'cambiar_contrasena'", [u.id])).rowCount).toBe(0);
  });

  it('la caja lo cancela sin crear otro; repetirlo no falla', async () => {
    const t = await nuevo();
    const token = await enlace(t);
    const cancelar = (u = 'caja.norte') => e.api(u).delete(`${V}/titulares/${e.ids.titulares[t]}/enlaces-firma`);
    expect((await cancelar('caja.sur')).status).toBe(404);
    expect((await celular('abrir', { token })).status).toBe(200);
    expect([(await cancelar()).status, (await cancelar()).status, (await lista(t)).enlaceFirma]).toEqual([204, 204, null]);
    await noSirve(token);
    const historial = (await e.api('admin.demo').get(`${V}/titulares/${e.ids.titulares[t]}/historial?tipo=documentos`)).body.items.map((m: { frase: string }) => m.frase);
    expect(historial).toEqual(['Código para firmar en su celular: cancelado', 'Código para firmar en su celular']);
  });

  it('al firmar lo último, en el celular o en la caja, el código queda cancelado: no revive aunque después falte otra cosa', async () => {
    const [a, b] = [await nuevo(), await nuevo()];
    const [enCelular, enCaja] = [await enlace(a), await enlace(b)];
    for (const clase of ['aviso_privacidad', 'reglamento']) {
      expect((await firmar(enCelular, await leer(enCelular, clase), clase)).status).toBe(200);
      const l = (await e.api('caja.norte').get(`${V}/titulares/${e.ids.titulares[b]}/firmas/${clase}/texto`)).body;
      expect((await e.api('caja.norte').post(`${V}/titulares/${e.ids.titulares[b]}/firmas`, { clase, version: l.version, huella: l.huella, huellaImpreso: l.huellaImpreso, leidoCompleto: true, trazo: TRAZO })).status).toBe(201);
    }
    expect([(await lista(a)).enlaceFirma, (await lista(b)).enlaceFirma]).toEqual([null, null]);
    const texto = '# Reglamento\n\nOtra versión.';
    textos.versiones('reglamento_residente').push({ version: '2027-01-01', texto, sha256: sha256(texto), borrador: false, exigeFirmarOtraVez: true, variables: [] });
    try {
      expect((await lista(a)).firmasPendientes.map((p: { version: string }) => p.version)).toEqual(['2027-01-01']);
      for (const token of [enCelular, enCaja]) await noSirve(token);
    } finally {
      textos.versiones('reglamento_residente').pop();
    }
  });

  it('pedir otro código a media firma cancela el anterior: no queda firma', async () => {
    const t = await nuevo();
    const token = await enlace(t);
    const l = await leer(token);
    const antes = await cuenta();
    const guardar = almacen.guardar.bind(almacen);
    jest.spyOn(almacen, 'guardar').mockImplementationOnce(async (clave, datos) => {
      await guardar(clave, datos);
      await enlace(t);
    });
    expect((await firmar(token, l)).body).toEqual(VENCIDO);
    expect(await cuenta()).toBe(antes);
  });

  it('titular dado de baja: no se crea, y el que ya estaba deja de servir', async () => {
    const t = await nuevo();
    const token = await enlace(t);
    await db.query("UPDATE titulares SET estado = 'baja' WHERE id = $1", [e.ids.titulares[t]]);
    await noSirve(token);
    expect((await crear(t)).body.codigo).toBe('TITULAR_EN_BAJA');
    expect((await crear('pedro')).body.codigo).toBe('DOCUMENTO_NO_APLICA');
  });

  it('si algo cambia después de leer, 409 y se vuelve a leer: el texto, o el nombre o la casa que irán impresos y el celular no ve', async () => {
    const t = await nuevo();
    const token = await enlace(t);
    const l = await leer(token, 'reglamento');
    const cambio = async () => {
      const r = await firmar(token, l, 'reglamento');
      return [r.status, r.body];
    };
    const aviso = [409, { codigo: 'DATOS_CAMBIARON', mensaje: 'Los datos cambiaron mientras se leía. Vuelve a abrir el documento.' }];
    // El texto lleva el nombre de la privada: si cambia, cambia lo que se leyó.
    const renombrar = (nombre: string) => db.query('UPDATE privadas SET nombre = $2 WHERE id = $1', [e.ids.privadas.norte, nombre]);
    const [{ nombre }] = (await db.query('SELECT nombre FROM privadas WHERE id = $1', [e.ids.privadas.norte])).rows;
    await renombrar('Demo Poniente');
    expect(await cambio()).toEqual(aviso);
    await renombrar(nombre);
    await db.query('UPDATE titulares SET unidad_id = NULL, tenencia = NULL, tipo = $2 WHERE id = $1', [e.ids.titulares[t], 'proveedor']);
    const p = await leer(token, 'reglamento');
    await db.query("UPDATE titulares SET nombre = 'Otra Persona' WHERE id = $1", [e.ids.titulares[t]]);
    const r = await firmar(token, p, 'reglamento');
    expect([r.status, r.body]).toEqual(aviso);
    // Sin leerlo con este código tampoco, aunque se conozca la huella.
    expect((await firmar(token, { version: textos.vigente('aviso_privacidad')?.version as string, huella: textos.vigente('aviso_privacidad')?.sha256 as string })).body.codigo).toBe('DATOS_CAMBIARON');
    const listo = await firmar(token, await leer(token, 'reglamento'), 'reglamento');
    expect([listo.status, (await db.query('SELECT impreso FROM firmas_titular WHERE titular_id = $1', [e.ids.titulares[t]])).rows]).toEqual([200, [{ impreso: expect.objectContaining({ nombre: 'Otra Persona' }) }]]);
  });

  it('el nombre del fraccionamiento es el de la privada: aunque nunca se capturó el campo viejo, el código lleva el aviso y el reglamento', async () => {
    await db.query('UPDATE privadas SET fraccionamiento_nombre = NULL WHERE id = $1', [e.ids.privadas.norte]);
    const t = await nuevo();
    const token = await enlace(t);
    expect((await celular('abrir', { token })).body.documentos.map((d: { clase: string }) => d.clase)).toEqual(['aviso_privacidad', 'reglamento']);
    const { texto } = await leer(token, 'reglamento');
    expect([texto.includes('transiten en el fraccionamiento Demo Norte.'), texto.includes('{{')]).toEqual([true, false]);
  });

  it('solo JSON: un formulario o un texto se rechaza sin leerlo, por grande que sea', async () => {
    const token = await enlace('jose');
    const con = (ruta: string, tipo: string, cuerpo: string) => request(e.app.getHttpServer()).post(`${V}/firma/${ruta}`).set('Origin', ORIGEN).set('Content-Type', tipo).send(cuerpo);
    for (const ruta of ['abrir', 'texto', 'firmar']) {
      for (const [tipo, cuerpo] of [['application/x-www-form-urlencoded', `token=${token}`], ['application/x-www-form-urlencoded', `token=${'x'.repeat(90_000)}`], ['text/plain', JSON.stringify({ token })]]) {
        const r = await con(ruta, tipo, cuerpo);
        expect([ruta, tipo, r.status, r.body.codigo, r.headers['cache-control']]).toEqual([ruta, tipo, 415, 'FORMATO_NO_ADMITIDO', 'no-store']);
      }
    }
    expect((await con('abrir', 'application/json; charset=utf-8', JSON.stringify({ token }))).status).toBe(200);
  });

  it('cuerpos enormes o rotos, otro origen y un GET: rechazados sin llegar a la base', async () => {
    const token = await enlace('jose');
    expect((await celular('abrir', { token, relleno: 'x'.repeat(3_000) })).status).toBe(413);
    expect((await celular('texto', { token, clase: 'reglamento', relleno: 'x'.repeat(3_000) })).status).toBe(413);
    expect((await celular('firmar', { token, relleno: 'x'.repeat(100_000) })).status).toBe(413);
    const base = () => request(e.app.getHttpServer()).post(`${V}/firma/abrir`).set('X-Forwarded-For', '203.0.113.20');
    const roto = await base().set('Origin', ORIGEN).set('Content-Type', 'application/json').send(`{"token":"${token}"`);
    expect([roto.status, roto.text.includes(token)]).toEqual([400, false]);
    for (const origen of ['https://otro.ejemplo', 'null']) expect((await base().set('Origin', origen).send({ token })).status).toBe(403);
    expect((await base().send({ token })).status).toBe(403);
    const previa = await request(e.app.getHttpServer()).options(`${V}/firma/abrir`).set('Origin', 'https://otro.ejemplo').set('Access-Control-Request-Method', 'POST');
    expect(previa.headers['access-control-allow-origin']).toBeUndefined();
    expect((await request(e.app.getHttpServer()).get(`${V}/firma/abrir?token=${token}`)).status).toBe(404);
    expect((await celular('abrir', { token })).status).toBe(200);
  });

  it('un fallo inesperado tampoco deja el código ni el nombre en el log ni en la respuesta', async () => {
    const t = await nuevo();
    const token = await enlace(t);
    const l = await leer(token);
    jest.spyOn(almacen, 'guardar').mockImplementationOnce(() => Promise.reject(new Error('falla de prueba')));
    const r = await firmar(token, l);
    expect([r.status, r.body]).toEqual([500, { codigo: 'ERROR_INTERNO', mensaje: 'Ocurrió un error inesperado.' }]);
    expect(logs.join('\n')).toContain('falla de prueba');
  });

  it('ni el log, ni la bitácora, ni los límites guardan el código; el log tampoco los nombres', async () => {
    const todo = logs.join('\n');
    const guardado = JSON.stringify([(await db.query('SELECT * FROM bitacora')).rows, (await db.query('SELECT * FROM limites_residente')).rows, (await db.query('SELECT * FROM enlaces_firma')).rows, (await db.query('SELECT * FROM firmas_titular')).rows]);
    expect(tokens.length).toBeGreaterThan(10);
    for (const t of tokens) expect([todo.includes(t), todo.includes(sha256(t)), guardado.includes(t)]).toEqual([false, false, false]);
    expect(todo).not.toMatch(/María|Ficticia|Inventada|Otra Persona|203\.0\.113/);
  });
});

describe('sin el almacén (spec 045, G5)', () => {
  it('no se crean códigos y la página pública responde como con cualquier código que no sirve', async () => {
    const e = await escenarioHttp(['caja.norte']);
    try {
      expect((await e.api('caja.norte').post(`${V}/titulares/${e.ids.titulares.ana}/enlaces-firma`)).body.codigo).toBe('DOCUMENTOS_APAGADOS');
      const r = await request(e.app.getHttpServer()).post(`${V}/firma/abrir`).set('Origin', ORIGEN).send({ token: 'x' });
      expect([r.status, r.body]).toEqual([410, VENCIDO]);
    } finally {
      await e.cerrar();
    }
  });
});
