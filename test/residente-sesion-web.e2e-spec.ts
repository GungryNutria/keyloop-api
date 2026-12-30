import request from 'supertest';
import { AVISO_VIGENTE, TERMINOS_VIGENTE, cliente, CONTRASENA_F1R, cookieResidente, entrar, escenarioResidente, ORIGEN } from './arnes';

const R = '/api/v1/residente';
const MARIA = '8710000001';
const DIA_MS = 86_400_000;
/** SHA-256 en hex del token, como lo guarda la API. */
const HUELLA = "encode(sha256(convert_to($1, 'UTF8')), 'hex')";
/** Los atributos de un `Set-Cookie` (sin el par nombre=valor), en cualquier orden. */
const atributos = (c: string | undefined) => (c ?? '').split('; ').slice(1);

/**
 * Spec 020, T-4 (decisión del Chief Q3): sesión web del residente con la cookie `__Host-keyloop-residente` cuando el
 * `Origin` es el de la web; 7 días sin uso y 30 de vida máxima. La app (sin `Origin`) sigue con Bearer y vence igual (spec 055).
 */
describe('residente: sesión web con cookie (spec 020, T-4)', () => {
  let e: Awaited<ReturnType<typeof escenarioResidente>>;
  const sesionDe = async (cookieOToken: string) =>
    (await e.admin.query(`SELECT canal, expira_en, ultima_actividad, creada_en FROM sesiones_residente WHERE token_sha256 = ${HUELLA}`, [cookieOToken])).rows[0];
  /** Entra por la web y devuelve la cookie. */
  const entrarWeb = async (ip = '203.0.113.120') => {
    const r = await e.web(undefined, ip).post(`${R}/sesion`, { celular: MARIA, contrasena: CONTRASENA_F1R });
    expect(r.status).toBe(200);
    const cookie = cookieResidente(r);
    expect(cookie).toBeDefined();
    return cookie as string;
  };

  beforeAll(async () => {
    e = await escenarioResidente();
  });
  afterAll(() => e.cerrar());

  it('AC-14: con Origin de la web la sesión va en una cookie __Host- HttpOnly, Secure, SameSite=Strict de 30 días y el cuerpo no trae token', async () => {
    const r = await e.web(undefined, '203.0.113.121').post(`${R}/sesion`, { celular: MARIA, contrasena: CONTRASENA_F1R });
    expect(r.status).toBe(200);
    expect(r.body.token).toBeUndefined();
    expect(r.body).toMatchObject({ celular: MARIA, requiereElegirTitular: false, titulares: [{ nombre: 'María Ejemplo' }] });
    const setCookie = ([] as string[]).concat(r.headers['set-cookie'] ?? []).find((c) => c.startsWith('__Host-keyloop-residente='));
    expect(atributos(setCookie)).toEqual(expect.arrayContaining(['Max-Age=2592000', 'Path=/', 'HttpOnly', 'Secure', 'SameSite=Strict']));
    expect(atributos(setCookie).some((a) => a.startsWith('Domain='))).toBe(false); // __Host-: sin Domain
    const cookie = cookieResidente(r) as string;
    expect(cookie).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const s = await sesionDe(cookie);
    expect(s.canal).toBe('web');
    expect(Math.abs(new Date(s.expira_en).getTime() - new Date(s.creada_en).getTime() - 30 * DIA_MS)).toBeLessThan(60_000);
    // Con la cookie (y el Origin de la web) ve sus datos
    expect((await e.web(cookie).get(`${R}/yo`)).body).toMatchObject({ celular: MARIA });
    expect((await e.web(cookie).get(`${R}/inicio`)).status).toBe(200);
  });

  it('AC-14: sin Origin (la app) el token va en el cuerpo, sin cookie, y la sesión también vence a los 30 días (spec 055)', async () => {
    const r = await e.api(undefined, '203.0.113.122').post(`${R}/sesion`, { celular: MARIA, contrasena: CONTRASENA_F1R });
    expect(r.status).toBe(200);
    expect(r.body.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(cookieResidente(r)).toBeUndefined();
    const s = await sesionDe(r.body.token);
    expect(s.canal).toBe('app');
    expect(Math.abs(new Date(s.expira_en).getTime() - new Date(s.creada_en).getTime() - 30 * DIA_MS)).toBeLessThan(60_000);
    // Un Origin que no es el de la web tampoco recibe cookie
    const otro = await e.web(undefined, '203.0.113.123', 'https://otro.example').post(`${R}/sesion`, { celular: MARIA, contrasena: CONTRASENA_F1R });
    expect([otro.status, cookieResidente(otro), typeof otro.body.token]).toEqual([200, undefined, 'string']);
  });

  it('AC-14: activar desde la web (código y contraseña) también entra con la cookie', async () => {
    const celular = '8719300001';
    await e.nuevoResidente(celular, 'Persona Web');
    const w = e.web(undefined, '203.0.113.124');
    expect((await w.post(`${R}/acceso/celular`, { celular })).body.siguiente).toBe('codigo');
    const v = await w.post(`${R}/acceso/verificar`, { celular, proposito: 'activar', codigo: e.ultimoCodigo(celular) });
    const r = await w.post(`${R}/acceso/contrasena`, { celular, proposito: 'activar', avisoPrivacidad: AVISO_VIGENTE, terminos: TERMINOS_VIGENTE, verificacion: v.body.verificacion, contrasena: 'clave-web-123' });
    expect([r.status, r.body.token, r.body.celular]).toEqual([200, undefined, celular]);
    const cookie = cookieResidente(r) as string;
    expect((await sesionDe(cookie)).canal).toBe('web');
    expect((await e.web(cookie).get(`${R}/inicio`)).body.nombre).toBe('Persona Web');
  });

  it('AC-15: cada token solo sirve por su canal y ninguna cookie sirve del otro lado', async () => {
    const cookie = await entrarWeb('203.0.113.125');
    const token = (await e.api(undefined, '203.0.113.126').post(`${R}/sesion`, { celular: MARIA, contrasena: CONTRASENA_F1R })).body.token as string;
    const http = e.app.getHttpServer();
    // La cookie web no sirve como Bearer, ni el Bearer de la app como cookie
    expect((await e.api(cookie).get(`${R}/yo`)).status).toBe(401);
    expect((await e.web(token).get(`${R}/yo`)).status).toBe(401);
    // La cookie del residente no sirve en el panel
    for (const ruta of ['/api/v1/sesion', `/api/v1/titulares/${e.ids.titulares.maria}`]) {
      const r = await request(http).get(ruta).set('Cookie', `__Host-keyloop-residente=${cookie}`).set('Origin', ORIGEN);
      expect([ruta, r.status, r.body.codigo]).toEqual([ruta, 401, 'NO_AUTENTICADO']);
    }
    // La cookie del panel no sirve en las rutas del residente, ni con el nombre de la del residente
    const caja = await entrar(e.app, 'caja.norte');
    const panel = cliente(e.app, caja.cookie);
    expect((await panel.get(`${R}/yo`)).status).toBe(401);
    const valorPanel = /__Host-keyloop=([^;]+)/.exec(caja.cookie ?? '')?.[1] as string;
    expect((await e.web(decodeURIComponent(valorPanel)).get(`${R}/yo`)).status).toBe(401);
    // Las dos sesiones siguen sirviendo por su lado
    expect((await e.web(cookie).get(`${R}/yo`)).status).toBe(200);
    expect((await e.api(token).get(`${R}/yo`)).status).toBe(200);
  });

  it('AC-15: con la cookie, toda escritura exige el Origin de la web (CSRF); con Bearer, como hoy, no', async () => {
    const cookie = await entrarWeb('203.0.113.127');
    const cuerpo = { titularId: e.ids.titulares.maria };
    for (const origen of [null, 'https://malo.example']) {
      const r = await e.web(cookie, undefined, origen).put(`${R}/sesion/titular`, cuerpo);
      expect([origen, r.status, r.body.codigo]).toEqual([origen, 403, 'ORIGEN_INVALIDO']);
      const salir = await e.web(cookie, undefined, origen).delete(`${R}/sesion`);
      expect([origen, salir.status]).toEqual([origen, 403]);
    }
    // Leer con la cookie no exige Origin (SameSite=Strict ya la protege)
    expect((await e.web(cookie, undefined, null).get(`${R}/yo`)).status).toBe(200);
    expect((await e.web(cookie).put(`${R}/sesion/titular`, cuerpo)).status).toBe(200);
    // La app no manda Origin y escribe con su Bearer
    const token = (await e.api(undefined, '203.0.113.128').post(`${R}/sesion`, { celular: MARIA, contrasena: CONTRASENA_F1R })).body.token as string;
    expect((await e.api(token).put(`${R}/sesion/titular`, cuerpo)).status).toBe(200);
  });

  it('AC-16: la sesión web vence a los 7 días sin uso y a los 30 de vida aunque se use; vencida se borra', async () => {
    const usada = await entrarWeb('203.0.113.129');
    const ociosa = await entrarWeb('203.0.113.130');
    const vieja = await entrarWeb('203.0.113.131');
    const mover = (cookie: string, set: string) => e.admin.query(`UPDATE sesiones_residente SET ${set} WHERE token_sha256 = ${HUELLA}`, [cookie]);
    // 6 días y 23 h sin uso: sigue, y usarla reinicia la cuenta
    await mover(usada, "ultima_actividad = now() - interval '6 days 23 hours'");
    expect((await e.web(usada).get(`${R}/yo`)).status).toBe(200);
    expect(Date.now() - new Date((await sesionDe(usada)).ultima_actividad).getTime()).toBeLessThan(60_000);
    // 7 días sin uso: vencida y borrada
    await mover(ociosa, "ultima_actividad = now() - interval '7 days 1 minute'");
    const r1 = await e.web(ociosa).get(`${R}/yo`);
    expect([r1.status, r1.body.codigo]).toEqual([401, 'NO_AUTENTICADO']);
    expect(await sesionDe(ociosa)).toBeUndefined();
    // Usada a diario pero con 30 días de vida: vencida
    await mover(vieja, "creada_en = now() - interval '30 days', expira_en = now() - interval '1 second'");
    expect((await e.web(vieja).get(`${R}/yo`)).status).toBe(401);
    expect(await sesionDe(vieja)).toBeUndefined();
  });

  it('spec 055 (AC-8): la sesión de la app vence igual que la web: 7 días sin uso o 30 de vida; vencida se borra', async () => {
    const entrarApp = async (ip: string) => (await e.api(undefined, ip).post(`${R}/sesion`, { celular: MARIA, contrasena: CONTRASENA_F1R })).body.token as string;
    const usada = await entrarApp('203.0.113.134');
    const ociosa = await entrarApp('203.0.113.135');
    const vieja = await entrarApp('203.0.113.136');
    const mover = (token: string, set: string) => e.admin.query(`UPDATE sesiones_residente SET ${set} WHERE token_sha256 = ${HUELLA}`, [token]);
    // 6 días y 23 h sin uso: sigue, y usarla reinicia la cuenta sin alargar la vida máxima
    const antes = (await sesionDe(usada)).expira_en;
    await mover(usada, "ultima_actividad = now() - interval '6 days 23 hours'");
    expect((await e.api(usada).get(`${R}/yo`)).status).toBe(200);
    const despues = await sesionDe(usada);
    expect(Date.now() - new Date(despues.ultima_actividad).getTime()).toBeLessThan(60_000);
    expect(despues.expira_en).toEqual(antes);
    await mover(ociosa, "ultima_actividad = now() - interval '7 days 1 minute'");
    await mover(vieja, "creada_en = now() - interval '30 days', expira_en = now() - interval '1 second'");
    for (const token of [ociosa, vieja]) {
      const r = await e.api(token).get(`${R}/yo`);
      expect([r.status, r.body.codigo]).toEqual([401, 'NO_AUTENTICADO']);
      expect(await sesionDe(token)).toBeUndefined();
    }
  });

  it('AC-17: salir desde la web cierra la sesión y borra la cookie; nunca falla', async () => {
    const cookie = await entrarWeb('203.0.113.133');
    const r = await e.web(cookie).delete(`${R}/sesion`);
    expect(r.status).toBe(204);
    const borrar = ([] as string[]).concat(r.headers['set-cookie'] ?? []).find((c) => c.startsWith('__Host-keyloop-residente='));
    expect(borrar).toMatch(/^__Host-keyloop-residente=;/);
    expect(atributos(borrar)).toEqual(expect.arrayContaining(['Path=/', 'Expires=Thu, 01 Jan 1970 00:00:00 GMT', 'HttpOnly', 'Secure', 'SameSite=Strict']));
    expect(await sesionDe(cookie)).toBeUndefined();
    expect((await e.web(cookie).get(`${R}/yo`)).status).toBe(401);
    expect((await e.web(cookie).delete(`${R}/sesion`)).status).toBe(204); // otra vez: no falla
    expect((await e.web().delete(`${R}/sesion`)).status).toBe(204); // sin cookie: no falla
  });
});
