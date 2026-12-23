import { entrar, AVISO_VIGENTE, escenarioResidente, idsF1, TERMINOS_VIGENTE } from './arnes';

/** Ayudas de las pruebas de la spec 031 (acceso sin código, restablecer y cambiar contraseña). Solo datos sintéticos. */
export const R = '/api/v1/residente';
export const V = '/api/v1';
export const MARIA = '8710000001';
export const CONTRASENA = 'clave-nueva-123';
export const CONTRASENA_F1R = 'demo-f1r-no-real';

export type Escenario = Awaited<ReturnType<typeof escenarioResidente>>;
export type ApiPanel = Awaited<ReturnType<typeof panelDe>>;

async function panelDe(e: Escenario, usuario: string, privadaId: string) {
  const s = await entrar(e.app, usuario);
  if (s.res.body.requiereElegirPrivada) await s.api.put(`${V}/sesion/privada`, { privadaId });
  return s.api;
}

/** Los clientes y consultas de la 031 sobre un escenario; `modo` solo sirve para el título de los errores. */
export function ayudas(e: Escenario) {
  const ids = idsF1();
  let n = 0;
  let c = 0;
  /** Una IP distinta por petición, para que los límites por IP no estorben salvo en las pruebas que los miden. */
  const nuevaIp = () => `10.31.${(++n >> 8) & 255}.${n & 255}`;
  /** Un celular sintético por llamada (el prefijo cambia por archivo con `prefijo`). */
  const celularNuevo = (prefijo = '87190') => `${prefijo}${String(++c).padStart(5, '0')}`;
  const crear = (celular: string, contrasena = CONTRASENA, extra: object = {}, ip = nuevaIp()) =>
    e.api(undefined, ip).post(`${R}/acceso/crear`, { celular, contrasena, avisoPrivacidad: AVISO_VIGENTE, terminos: TERMINOS_VIGENTE, ...extra });
  const entrarComoResidente = (celular: string, contrasena: string, ip = nuevaIp()) => e.api(undefined, ip).post(`${R}/sesion`, { celular, contrasena });
  const yo = (token: string) => e.api(token, nuevaIp()).get(`${R}/yo`);
  const cuentas = async (celular: string) => (await e.admin.query('SELECT count(*)::int AS n FROM cuentas_residente WHERE celular = $1', [celular])).rows[0].n as number;
  const panel = (usuario: string, privadaId = ids.privadas.norte) => panelDe(e, usuario, privadaId);
  const restablecer = (api: ApiPanel, titularId: string) => api.post(`${V}/titulares/${titularId}/portal/restablecer`, {});
  return { ids, nuevaIp, celularNuevo, crear, entrarComoResidente, yo, cuentas, panel, restablecer };
}
