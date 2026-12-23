import { escenarioResidente } from './arnes';
import { ayudas, CONTRASENA, R } from './sin-codigo';

/** Spec 031: cambiar la contraseña desde el Perfil. Datos solo sintéticos; cada AC va en el título de su prueba. */
describe('residente sin código (spec 031, T-3: cambiar contraseña desde el Perfil)', () => {
  let e: Awaited<ReturnType<typeof escenarioResidente>>;
  let h!: ReturnType<typeof ayudas>;
  beforeAll(async () => {
    e = await escenarioResidente({ codigoModo: 'ninguno' });
    h = ayudas(e);
  });
  afterAll(() => e.cerrar());

  it('AC-12: con la actual incorrecta da 401 y no cambia nada; al sexto intento, 429', async () => {
    const celular = h.celularNuevo();
    await e.nuevoResidente(celular);
    const { body } = await h.crear(celular);
    const api = e.api(body.token, h.nuevaIp());
    const hash = async () => (await e.admin.query('SELECT hash FROM cuentas_residente WHERE celular = $1', [celular])).rows[0].hash as string;
    const antes = await hash();
    for (let i = 1; i <= 5; i++) {
      const r = await api.post(`${R}/cuenta/contrasena`, { actual: 'no-es-esa-1', nueva: 'nueva-clave-77' });
      expect([i, r.status, r.body.codigo]).toEqual([i, 401, 'CONTRASENA_INCORRECTA']);
    }
    const sexto = await api.post(`${R}/cuenta/contrasena`, { actual: CONTRASENA, nueva: 'nueva-clave-77' });
    expect([sexto.status, sexto.body.codigo]).toEqual([429, 'DEMASIADOS_INTENTOS']);
    expect(await hash()).toBe(antes);
    expect((await h.yo(body.token)).status).toBe(200);
  });

  it('AC-13: al lograrlo sigue la sesión actual, caen las demás y solo entra la nueva; una nueva inválida es 400 y no cuenta intento', async () => {
    const celular = h.celularNuevo();
    await e.nuevoResidente(celular);
    const alta = await h.crear(celular);
    const otra = await h.entrarComoResidente(celular, CONTRASENA);
    expect(otra.status).toBe(200);
    const api = e.api(alta.body.token, h.nuevaIp());
    const invalida = await api.post(`${R}/cuenta/contrasena`, { actual: CONTRASENA, nueva: 'corta1' });
    expect([invalida.status, invalida.body.campos[0].campo, invalida.body.campos[0].codigo]).toEqual([400, 'nueva', 'corta']);
    expect((await e.admin.query('SELECT count(*)::int AS n FROM limites_residente WHERE llave = $1', [`entrar:${celular}`])).rows[0].n).toBe(0);
    const ok = await api.post(`${R}/cuenta/contrasena`, { actual: CONTRASENA, nueva: 'nueva-clave-77' });
    expect(ok.status).toBe(204);
    expect((await h.yo(alta.body.token)).status).toBe(200);
    expect((await h.yo(otra.body.token)).status).toBe(401);
    expect((await h.entrarComoResidente(celular, CONTRASENA)).status).toBe(401);
    expect((await h.entrarComoResidente(celular, 'nueva-clave-77')).status).toBe(200);
  });
});

describe('residente con código (modo por omisión): cambiar contraseña también pide la actual (spec 031)', () => {
  let e: Awaited<ReturnType<typeof escenarioResidente>>;
  beforeAll(async () => {
    e = await escenarioResidente();
  });
  afterAll(() => e.cerrar());

  it('AC-12/AC-13: «Cambiar contraseña» pide la actual también con código por WhatsApp', async () => {
    const s = await e.activar('8710000003', CONTRASENA, '203.0.113.62');
    const api = e.api(s.token, '203.0.113.63');
    expect((await api.post(`${R}/cuenta/contrasena`, { actual: 'no-es-esa-1', nueva: 'nueva-clave-77' })).status).toBe(401);
    expect((await api.post(`${R}/cuenta/contrasena`, { actual: CONTRASENA, nueva: 'nueva-clave-77' })).status).toBe(204);
    expect((await e.api(undefined, '203.0.113.64').post(`${R}/sesion`, { celular: '8710000003', contrasena: 'nueva-clave-77' })).status).toBe(200);
  });
});
