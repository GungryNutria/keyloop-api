import { Logger } from '@nestjs/common';
import { Client } from 'pg';
import request from 'supertest';
import { enviarCorreo, type EnviadorCorreo } from '../src/comun/correo';
import { sha256 } from '../src/comun/sha256';
import { BitacoraService } from '../src/modulos/bitacora/bitacora.service';
import { appHttp, entrar, escenarioHttp, ORIGEN } from './arnes';
import { legible, type SmtpFalso, smtpFalso } from './smtp-falso';

/** Spec 051 (E4, SCRUM-61): el enlace del pre-registro por correo, contra un SMTP falso local. Todo es inventado. */
const V = '/api/v1';
const P = `${V}/pre-registros`;
const CLAVE = 'clave-inventada-del-buzon';
const DESTINO = 'vecina@example.com';
const VARIABLES_SMTP = { CORREO_MODO: 'smtp', CORREO_SMTP_HOST: '127.0.0.1', CORREO_SMTP_PUERTO: '587', CORREO_SMTP_USUARIO: 'avisos@example.com', CORREO_SMTP_CLAVE: CLAVE, CORREO_REMITENTE: 'avisos@example.com', CORREO_RESPONDER_A: 'oficina@example.com' };

describe('correo del pre-registro (spec 051, E4)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  let s: SmtpFalso;
  let privada: string;
  let unidad: string;
  /** Corre mientras se está mandando. */
  let durante: (() => Promise<void>) | undefined;
  let registrado: jest.SpyInstance[];

  const enviar: EnviadorCorreo = async (m) => {
    await durante?.();
    return enviarCorreo({ host: '127.0.0.1', puerto: s.puerto, tlsDirecto: false, usuario: 'avisos@example.com', clave: CLAVE, remitente: 'avisos@example.com', responderA: 'oficina@example.com' }, m, { ca: s.ca, plazoMs: 3000 });
  };

  beforeAll(async () => {
    s = await smtpFalso();
    process.env.DOCUMENTOS_ALMACEN = 'memoria';
    e = await escenarioHttp(['caja.norte', 'caja.sur', 'super.norte'], { correo: enviar });
    delete process.env.DOCUMENTOS_ALMACEN;
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
    privada = (await db.query('SELECT nombre FROM privadas WHERE id = $1', [e.ids.privadas.norte])).rows[0].nombre;
    unidad = (await db.query('SELECT id FROM unidades WHERE privada_id = $1 ORDER BY clave LIMIT 1', [e.ids.privadas.norte])).rows[0].id;
    registrado = (['log', 'warn', 'error', 'debug'] as const).map((nivel) => jest.spyOn(Logger.prototype, nivel).mockImplementation(() => undefined));
  });
  beforeEach(async () => {
    s.comportamiento = {};
    s.mensajes.length = 0;
    durante = undefined;
    for (const espia of registrado) espia.mockClear();
    await db.query('DELETE FROM limites_residente');
  });
  afterAll(async () => {
    jest.restoreAllMocks();
    await db.end();
    await e.cerrar();
    await s.cerrar();
  });

  const caja = () => e.api('caja.norte');
  const crear = async () => {
    const r = await caja().post(P, { tipo: 'residente', unidadId: unidad });
    expect(r.status).toBe(201);
    return r.body as { id: string; token: string; venceEn: string; correoDisponible: boolean };
  };
  const mandar = (id: string, token: string, correo = DESTINO, api = caja()) => api.post(`${P}/${id}/correo`, { correo, token });
  const abrirEnElCelular = (token: string) => request(e.app.getHttpServer()).post(`${V}/registro/abrir`).set('Origin', ORIGEN).send({ token });
  const logs = () => JSON.stringify(registrado.flatMap((x) => x.mock.calls));
  const bitacora = async (id: string) => (await db.query("SELECT * FROM bitacora WHERE entidad_id = $1 AND accion = 'enviar_correo_pre_registro'", [id])).rows;
  const contados = async (llave: string) => (await db.query('SELECT count(*)::int AS n FROM limites_residente WHERE llave = $1', [llave])).rows[0].n as number;
  const usuarioCaja = async () => (await db.query("SELECT id FROM usuarios WHERE usuario = 'caja.norte'")).rows[0].id as string;

  it('manda el enlace del QR, que sigue sirviendo, con la privada y el vencimiento; ni la dirección ni el token quedan escritos', async () => {
    const p = await crear();
    expect(p.correoDisponible).toBe(true);
    expect((await caja().get(`${P}/${p.id}`)).body.correoDisponible).toBe(true);

    const r = await mandar(p.id, p.token, '  Vecina@Example.com ');
    expect([r.status, r.body]).toEqual([200, { enviadoEn: expect.any(String), restantes: 2 }]);
    expect(r.headers['cache-control']).toBe('no-store');
    expect(s.mensajes).toHaveLength(1);
    expect(s.mensajes[0].para).toEqual([DESTINO]);
    const texto = legible(s.mensajes[0].datos);
    expect(texto).toContain(`${ORIGEN}/registro#${p.token}`);
    expect(texto).toContain(privada);
    expect(texto).toContain('Continuar registro');
    expect(texto).toContain('El enlace vence el ');

    expect((await abrirEnElCelular(p.token)).status).toBe(200);
    expect((await db.query('SELECT count(*)::int AS n FROM enlaces_pre_registro WHERE alta_id = $1', [p.id])).rows[0].n).toBe(1);
    const filas = await bitacora(p.id);
    expect(filas).toHaveLength(1);
    for (const escrito of [JSON.stringify(filas), logs()]) {
      expect(escrito).not.toContain(p.token);
      expect(escrito.toLowerCase()).not.toContain(DESTINO);
    }
    expect((await db.query('SELECT llave FROM limites_residente')).rows.map((x) => x.llave).join()).not.toContain(DESTINO);
  });

  it('solo sale el token del enlace vivo de ese pre-registro', async () => {
    const [p, otro] = [await crear(), await crear()];
    const nuevo = (await caja().post(`${P}/${p.id}/enlace`)).body;
    for (const token of [p.token, otro.token, 'x'.repeat(43)]) {
      const r = await mandar(p.id, token);
      expect([r.status, r.body.codigo]).toEqual([410, 'ENLACE_NO_VIGENTE']);
    }
    expect(s.mensajes).toEqual([]);
    expect((await mandar(p.id, nuevo.token)).status).toBe(200);
  });

  it('una sola dirección y sin saltos de línea; el cuerpo mal formado tampoco deja rastro', async () => {
    const p = await crear();
    for (const correo of [`${DESTINO}\r\nBcc: otra@example.com`, `${DESTINO},otra@example.com`, `Ana <${DESTINO}>`, 'sin-arroba', '']) {
      const r = await mandar(p.id, p.token, correo);
      expect([correo, r.status, r.body.codigo]).toEqual([correo, 400, 'VALIDACION']);
    }
    for (const cuerpo of [{ correo: DESTINO }, { token: p.token }, { correo: [DESTINO], token: p.token }, { correo: DESTINO, token: p.token, asunto: 'x' }]) {
      expect((await caja().post(`${P}/${p.id}/correo`, cuerpo)).status).toBe(400);
    }
    const roto = await caja().post(`${P}/${p.id}/correo`).set('Content-Type', 'application/json').send(`{"token":"${p.token}",`);
    expect(roto.status).toBe(400);
    expect(logs()).not.toContain(p.token);
    expect(s.mensajes).toEqual([]);
  });

  it('a los 3 envíos de un pre-registro ya no manda más', async () => {
    const p = await crear();
    for (const [n, restantes] of [[1, 2], [2, 1], [3, 0]]) expect([n, (await mandar(p.id, p.token, `v${n}@example.com`)).body.restantes]).toEqual([n, restantes]);
    const r = await mandar(p.id, p.token, 'v4@example.com');
    expect([r.status, r.body.codigo]).toEqual([429, 'CORREOS_AGOTADOS']);
    expect(s.mensajes).toHaveLength(3);
    // El intento rechazado no le cuenta a esa dirección.
    expect(await contados(`pre-registro:correo-a:${sha256('v4@example.com')}`)).toBe(0);
  });

  it('a una misma dirección no le llegan más de 5 aunque sean de varios pre-registros', async () => {
    const [a, b] = [await crear(), await crear()];
    for (const p of [a, a, a, b, b]) expect((await mandar(p.id, p.token)).status).toBe(200);
    const r = await mandar(b.id, b.token, DESTINO.toUpperCase());
    expect([r.status, r.body.codigo, r.body.mensaje]).toEqual([429, 'CORREO_DIRECCION_LIMITE', 'A ese correo ya se intentó mandar varias veces hoy. Usa el QR u otro correo.']);
    expect(r.body.detalles.reintentarEn).toBeGreaterThan(0);
    expect(s.mensajes).toHaveLength(5);
    expect((await mandar(b.id, b.token, 'otra@example.com')).status).toBe(200);
  });

  it('cada usuario de caja tiene 30 intentos por hora, también los que no salen', async () => {
    const p = await crear();
    const llave = `pre-registro:correo-usuario:${await usuarioCaja()}`;
    await db.query('INSERT INTO limites_residente (llave) SELECT $1 FROM generate_series(1, 29)', [llave]);
    expect((await mandar(p.id, 'x'.repeat(43))).status).toBe(410);
    const r = await mandar(p.id, p.token);
    expect([r.status, r.body.codigo]).toEqual([429, 'DEMASIADOS_INTENTOS']);
    expect(s.mensajes).toEqual([]);
  });

  it('si el servidor de correo falla responde 502, no gasta envíos del pre-registro y el QR sigue sirviendo', async () => {
    const p = await crear();
    s.comportamiento = { rechazaDestino: true };
    for (let i = 0; i < 4; i++) {
      const r = await mandar(p.id, p.token, `f${i}@example.com`);
      expect([r.status, r.body.codigo]).toEqual([502, 'CORREO_NO_ENVIADO']);
      expect(JSON.stringify(r.body)).not.toMatch(/example\.com|550/);
    }
    expect(await contados(`pre-registro:correo:${p.id}`)).toBe(0);
    expect(await contados(`pre-registro:correo-usuario:${await usuarioCaja()}`)).toBe(4);
    expect(await bitacora(p.id)).toEqual([]);
    // Un rechazo del destinatario ya iba de salida: a esa dirección sí le cuenta.
    expect(await contados(`pre-registro:correo-a:${sha256('f0@example.com')}`)).toBe(1);
    expect(logs()).toContain('EENVELOPE (550)');
    for (const secreto of [p.token, 'f0@example.com', CLAVE]) expect(logs()).not.toContain(secreto);
    expect((await abrirEnElCelular(p.token)).status).toBe(200);
    s.comportamiento = {};
    expect((await mandar(p.id, p.token)).body.restantes).toBe(2);
  });

  it('las fallas al autenticarse con nuestro buzón no bloquean la dirección', async () => {
    const p = await crear();
    s.comportamiento = { rechazaClave: true };
    for (let i = 0; i < 6; i++) expect((await mandar(p.id, p.token)).body.codigo).toBe('CORREO_NO_ENVIADO');
    expect(await contados(`pre-registro:correo-a:${sha256(DESTINO)}`)).toBe(0);
    s.comportamiento = {};
    expect((await mandar(p.id, p.token)).status).toBe(200);
  });

  it.each([
    ['MAIL', 553, 0],
    ['MAIL', 451, 0],
    ['RCPT', 451, 0],
    ['RCPT', 550, 5],
    ['DATA', 554, 0],
  ] as const)('%s %i, seis envíos: a la dirección solo le cuenta el rechazo definitivo del destinatario', async (orden, codigo, cuentan) => {
    const p = await crear();
    s.comportamiento = { rechaza: { orden, codigo } };
    const respuestas: string[] = [];
    for (let i = 0; i < 6; i++) respuestas.push((await mandar(p.id, p.token)).body.codigo);
    expect(respuestas).toEqual([...Array<string>(5).fill('CORREO_NO_ENVIADO'), cuentan ? 'CORREO_DIRECCION_LIMITE' : 'CORREO_NO_ENVIADO']);
    expect(await contados(`pre-registro:correo-a:${sha256(DESTINO)}`)).toBe(cuentan);
    expect(await contados(`pre-registro:correo:${p.id}`)).toBe(0);
  });

  it('si ya salió y la bitácora falla, responde 200 y deja la falla sin datos personales', async () => {
    const p = await crear();
    const falla = jest.spyOn(e.app.get(BitacoraService), 'registrar').mockRejectedValueOnce(new Error(`no se pudo ${DESTINO} ${p.token}`));
    const r = await mandar(p.id, p.token);
    falla.mockRestore();
    expect([r.status, r.body.restantes]).toEqual([200, 2]);
    expect(s.mensajes).toHaveLength(1);
    expect(logs()).toContain('no quedó en la bitácora');
    expect(logs()).not.toContain(p.token);
    expect(logs()).not.toContain(DESTINO);
  });

  it('mientras manda no retiene ninguna transacción', async () => {
    const p = await crear();
    let abiertas: number | undefined;
    durante = async () => {
      abiertas = (await db.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid() AND state LIKE 'idle in transaction%'")).rows[0].n;
    };
    expect((await mandar(p.id, p.token)).status).toBe(200);
    expect(abiertas).toBe(0);
  });

  it('terminado, cancelado o de otra privada no se manda', async () => {
    const [terminado, cancelado, p] = [await crear(), await crear(), await crear()];
    await db.query('UPDATE altas_en_espera SET terminado_en = now() WHERE id = $1', [terminado.id]);
    expect((await mandar(terminado.id, terminado.token)).body.codigo).toBe('PRE_REGISTRO_TERMINADO');
    expect((await caja().delete(`${P}/${cancelado.id}`)).status).toBe(204);
    expect((await mandar(cancelado.id, cancelado.token)).body.codigo).toBe('ALTA_VENCIDA');
    const sur = await entrar(e.app, 'caja.sur');
    const ajeno = await mandar(p.id, p.token, DESTINO, sur.api);
    expect([ajeno.status, ajeno.body.codigo]).toEqual([404, 'NO_ENCONTRADO']);
    expect(s.mensajes).toEqual([]);
  });

  it('apagado no se ofrece y la ruta no existe; con las variables `CORREO_*` se enciende', async () => {
    const p = await crear();
    process.env.DOCUMENTOS_ALMACEN = 'memoria';
    const apagada = await appHttp(e.base.urlApp);
    Object.assign(process.env, VARIABLES_SMTP);
    const encendida = await appHttp(e.base.urlApp);
    for (const v of [...Object.keys(VARIABLES_SMTP), 'DOCUMENTOS_ALMACEN']) delete process.env[v];
    try {
      const enApagada = (await entrar(apagada, 'caja.norte')).api;
      expect((await enApagada.get(`${P}/${p.id}`)).body.correoDisponible).toBe(false);
      const r = await mandar(p.id, p.token, DESTINO, enApagada);
      expect([r.status, r.body.codigo]).toEqual([404, 'NO_ENCONTRADO']);
      expect((await enApagada.post(P, { tipo: 'proveedor' })).body.correoDisponible).toBe(false);
      expect((await (await entrar(encendida, 'caja.norte')).api.get(`${P}/${p.id}`)).body.correoDisponible).toBe(true);
    } finally {
      await apagada.close();
      await encendida.close();
    }
    expect(s.mensajes).toEqual([]);
  });
});
