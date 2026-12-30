import { RequestMethod } from '@nestjs/common';
import { AccesoResidenteController } from '../src/modulos/residente/acceso-residente.controller';
import { ResidenteController } from '../src/modulos/residente/residente.controller';
import { AVISO_VIGENTE, CONTRASENA_F1R, escenarioResidente, TERMINOS_VIGENTE } from './arnes';

/**
 * Spec 031 (RQ-1 / O-1): una ruta de residente con sesión corre en una transacción del interceptor (una conexión retenida). Si su servicio
 * además pide conexiones por `AccesoResidenteDb` (`this.ds`) mientras corre argon2, con el pool agotado se cuelga (y con 10 peticiones a la
 * vez, toda la API). Con `poolMax: 1` esa falla se ve de inmediato: la petición no termina.
 */
const R = '/api/v1/residente';
const MARIA = '8710000001';

const RUTAS: Record<string, string> = {
  'POST acceso/celular': 'publica', 'POST acceso/codigo': 'publica', 'POST acceso/verificar': 'publica', 'POST acceso/contrasena': 'publica',
  'POST acceso/crear': 'publica', 'POST sesion': 'publica', 'DELETE sesion': 'publica', 'GET documentos': 'publica',
  'GET yo': 'sesion', 'POST aviso-privacidad': 'sesion', 'POST terminos': 'sesion', 'PUT sesion/titular': 'sesion',
  'GET inicio': 'sesion', 'GET tags/:id': 'sesion', 'GET vehiculos': 'sesion', 'GET perfil': 'sesion', 'GET avisos': 'sesion', 'PUT avisos': 'sesion',
  'GET logo': 'sesion', 'POST completar': 'sesion', 'POST vehiculos/:id/completar': 'sesion', 'POST cuenta/contrasena': 'sesion', 'POST cuenta/eliminar': 'sesion',
};

const rutasDe = (c: { prototype: object }): string[] =>
  Object.getOwnPropertyNames(c.prototype).flatMap((n) => {
    const fn = (c.prototype as Record<string, unknown>)[n] as object;
    const metodo = Reflect.getMetadata('method', fn) as number | undefined;
    return metodo === undefined ? [] : [`${RequestMethod[metodo]} ${Reflect.getMetadata('path', fn) as string}`];
  });

describe('residente: ninguna ruta se cuelga con el pool de 1 conexión (spec 031, RQ-1 y O-1)', () => {
  let e: Awaited<ReturnType<typeof escenarioResidente>>;
  beforeAll(async () => {
    e = await escenarioResidente({ poolMax: 1 });
  });
  afterAll(() => e.cerrar());

  /** Falla en vez de colgarse si la petición no termina. */
  const conTope = async <T>(p: Promise<T>): Promise<T> => {
    let t: NodeJS.Timeout | undefined;
    const tope = new Promise<never>((_, no) => (t = setTimeout(() => no(new Error('la petición se colgó con el pool de 1 conexión')), 8000)));
    try {
      return await Promise.race([p, tope]);
    } finally {
      clearTimeout(t);
    }
  };

  it('toda ruta de los dos controladores está en la tabla de este recorrido (una ruta nueva obliga a decidir)', () => {
    expect([...rutasDe(AccesoResidenteController), ...rutasDe(ResidenteController)].sort()).toEqual(Object.keys(RUTAS).sort());
  });

  it('las rutas con sesión que usan AccesoResidenteDb responden sin colgarse', async () => {
    const entrar = await conTope(e.api(undefined, '203.0.113.90').post(`${R}/sesion`, { celular: MARIA, contrasena: CONTRASENA_F1R }));
    expect(entrar.status).toBe(200);
    const token = entrar.body.token as string;
    const api = e.api(token, '203.0.113.91');
    const titularId = entrar.body.titularActivoId as string;
    const casos: [string, () => Promise<{ status: number }>, number][] = [
      ['GET yo', () => api.get(`${R}/yo`), 200],
      ['POST aviso-privacidad', () => api.post(`${R}/aviso-privacidad`, AVISO_VIGENTE), 200],
      ['POST terminos', () => api.post(`${R}/terminos`, TERMINOS_VIGENTE), 200],
      ['PUT sesion/titular', () => api.put(`${R}/sesion/titular`, { titularId }), 200],
      ['POST cuenta/contrasena', () => api.post(`${R}/cuenta/contrasena`, { actual: 'no-es-esa-1', nueva: 'nueva-clave-77' }), 401],
      ['POST cuenta/eliminar', () => api.post(`${R}/cuenta/eliminar`, { contrasena: 'no-es-esa-1' }), 401],
      ['GET inicio', () => api.get(`${R}/inicio`), 200],
      ['GET perfil', () => api.get(`${R}/perfil`), 200],
      ['GET avisos', () => api.get(`${R}/avisos`), 200],
      ['GET vehiculos', () => api.get(`${R}/vehiculos`), 200],
    ];
    for (const [nombre, pedir, esperado] of casos) expect([nombre, (await conTope(pedir())).status]).toEqual([nombre, esperado]);
    // Con éxito: cambiar la contraseña y, al final, eliminar la cuenta
    expect((await conTope(api.post(`${R}/cuenta/contrasena`, { actual: CONTRASENA_F1R, nueva: 'nueva-clave-77' }))).status).toBe(204);
    expect((await conTope(api.post(`${R}/cuenta/eliminar`, { contrasena: 'nueva-clave-77' }))).status).toBe(204);
  }, 90000);
});
