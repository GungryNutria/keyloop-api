import { escenarioResidente } from './arnes';
import { ayudas, CONTRASENA, R, V } from './sin-codigo';

/** Spec 031: restablecer el portal desde la caja. Datos solo sintéticos; cada AC va en el título de su prueba. */
describe('residente sin código (spec 031, T-2: restablecer desde la caja)', () => {
  let e: Awaited<ReturnType<typeof escenarioResidente>>;
  let h!: ReturnType<typeof ayudas>;
  beforeAll(async () => {
    e = await escenarioResidente({ codigoModo: 'ninguno' });
    h = ayudas(e);
  });
  afterAll(() => e.cerrar());

  it('AC-8 / AC-9: los 3 roles reciben 200; la sesión anterior da 401, el celular vuelve a `crear` y al recrear hay 2 evidencias con cuenta distinta', async () => {
    for (const usuario of ['caja.norte', 'super.norte', 'admin.demo']) {
      const celular = h.celularNuevo();
      const titular = await e.nuevoResidente(celular);
      const alta = await h.crear(celular);
      const api = await h.panel(usuario);
      const antes = await api.get(`${V}/titulares/${titular}`);
      expect([usuario, typeof antes.body.portal?.activadoEn]).toEqual([usuario, 'string']);
      const r = await h.restablecer(api, titular);
      expect([usuario, r.status]).toEqual([usuario, 200]);
      expect(r.body.portal).toEqual({ activadoEn: null });
      expect((await h.yo(alta.body.token)).status).toBe(401);
      expect((await e.api(undefined, h.nuevaIp()).post(`${R}/acceso/celular`, { celular })).body).toEqual({ siguiente: 'crear' });
      expect((await h.entrarComoResidente(celular, CONTRASENA)).status).toBe(401);
      const otra = await h.crear(celular, 'clave-despues-1');
      expect(otra.status).toBe(200);
      const ev = (await e.admin.query('SELECT cuenta_id FROM avisos_privacidad_aceptaciones WHERE celular = $1', [celular])).rows.map((x) => x.cuenta_id as string);
      expect(ev).toHaveLength(2);
      expect(new Set(ev).size).toBe(2);
      expect((await e.admin.query('SELECT count(*)::int AS n FROM avisos_privacidad_bajas WHERE cuenta_id = $1', [ev[0]])).rows[0].n).toBe(1);
      // El titular y sus datos siguen: la ficha lo trae con el portal activado de nuevo
      expect(typeof (await api.get(`${V}/titulares/${titular}`)).body.portal.activadoEn).toBe('string');
    }
  });

  it('O-2: restablecer también borra el límite crear:<celular> (quien ya gastó sus intentos puede crear la nueva)', async () => {
    const celular = h.celularNuevo();
    const titular = await e.nuevoResidente(celular);
    expect((await h.crear(celular)).status).toBe(200);
    for (let i = 0; i < 5; i++) expect((await h.crear(celular)).status).toBe(409);
    expect((await h.crear(celular)).status).toBe(429);
    expect((await h.restablecer(await h.panel('admin.demo'), titular)).status).toBe(200);
    expect((await e.admin.query('SELECT count(*)::int AS n FROM limites_residente WHERE llave = $1', [`crear:${celular}`])).rows[0].n).toBe(0);
    expect((await h.crear(celular)).status).toBe(200);
  });

  it('AC-8: un titular de otra privada da 404; con la cuenta ya restablecida, 409 PORTAL_SIN_ACTIVAR; baja y sin celular tienen su error', async () => {
    const celular = h.celularNuevo();
    const titular = await e.nuevoResidente(celular);
    await h.crear(celular);
    const cajaSur = await h.panel('caja.sur', h.ids.privadas.sur);
    const ajeno = await h.restablecer(cajaSur, titular);
    expect([ajeno.status, ajeno.body.codigo]).toEqual([404, 'NO_ENCONTRADO']);
    expect(await h.cuentas(celular)).toBe(1);
    const admin = await h.panel('admin.demo');
    expect((await h.restablecer(admin, titular)).status).toBe(200);
    const otra = await h.restablecer(admin, titular);
    expect([otra.status, otra.body.codigo]).toEqual([409, 'PORTAL_SIN_ACTIVAR']);
    // Provisional (José): sin celular real
    const sinCelular = await h.restablecer(admin, h.ids.titulares.jose);
    expect([sinCelular.status, sinCelular.body.codigo]).toEqual([422, 'SIN_CELULAR']);
    // Proveedor: el portal no aplica
    expect((await admin.get(`${V}/titulares/${h.ids.titulares.jardines}`)).body.portal).toBeUndefined();
    expect((await h.restablecer(admin, h.ids.titulares.jardines)).body.codigo).toBe('PORTAL_SIN_ACTIVAR');
    // Baja
    const bajaCel = h.celularNuevo();
    const baja = await e.nuevoResidente(bajaCel);
    await e.admin.query("UPDATE titulares SET estado = 'baja', motivo_baja = 'prueba' WHERE id = $1", [baja]);
    const rb = await h.restablecer(admin, baja);
    expect([rb.status, rb.body.codigo]).toEqual([409, 'TITULAR_EN_BAJA']);
  });

  it('AC-10: dos restablecimientos simultáneos, del mismo titular y desde dos privadas, dan 200 y 409; nunca 500', async () => {
    const celular = h.celularNuevo();
    const norte = await e.nuevoResidente(celular, 'Doble Norte');
    // Una casa en la privada sur para el segundo titular del mismo celular
    const calle = (await e.admin.query("INSERT INTO calles (empresa_id, privada_id, nombre, nombre_norm, clave_corta) SELECT empresa_id, $1, 'Calle Sur', 'calle sur', 'SUR' FROM privadas WHERE id = $1 RETURNING id", [h.ids.privadas.sur])).rows[0].id as string;
    const casa = (await e.admin.query("INSERT INTO unidades (empresa_id, privada_id, calle_id, edificio, interior, clave, busqueda) SELECT empresa_id, $1, $2, 'A', '1', 'SUR-A-1', 'calle sur a 1' FROM privadas WHERE id = $1 RETURNING id", [h.ids.privadas.sur, calle])).rows[0].id as string;
    const sur = (
      await e.admin.query(
        `INSERT INTO titulares (empresa_id, privada_id, tipo, nombre, busqueda, unidad_id, celular)
         SELECT empresa_id, $2, 'residente', 'Doble Sur', 'doble sur', $4, $1 FROM titulares WHERE id = $3 RETURNING id`,
        [celular, h.ids.privadas.sur, norte, casa],
      )
    ).rows[0].id as string;
    expect((await h.crear(celular)).status).toBe(200);
    const [adminNorte, adminNorte2, adminSur] = [await h.panel('admin.demo'), await h.panel('admin.demo'), await h.panel('admin.demo', h.ids.privadas.sur)];
    // Mismo titular
    const [a, b] = await Promise.all([h.restablecer(adminNorte, norte), h.restablecer(adminNorte2, norte)]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    // Desde dos privadas: una cuenta por celular, así que solo uno la encuentra
    expect((await h.crear(celular)).status).toBe(200);
    const [c1, c2] = await Promise.all([h.restablecer(adminNorte, norte), h.restablecer(adminSur, sur)]);
    expect([c1.status, c2.status].sort()).toEqual([200, 409]);
    expect(await h.cuentas(celular)).toBe(0);
    // Solo queda la bitácora de la privada desde la que se restableció
    const bit = async (t: string) => (await e.admin.query("SELECT count(*)::int AS n FROM bitacora WHERE entidad_id = $1 AND accion = 'restablecer_portal'", [t])).rows[0].n as number;
    expect((await bit(norte)) + (await bit(sur))).toBe(2);
  });

  it('AC-11: la bitácora de restablecer no contiene celular ni hash y queda solo en la privada activa', async () => {
    const celular = h.celularNuevo();
    const titular = await e.nuevoResidente(celular);
    const alta = await h.crear(celular);
    expect(alta.status).toBe(200);
    const hash = (await e.admin.query('SELECT hash FROM cuentas_residente WHERE celular = $1', [celular])).rows[0].hash as string;
    const cuentaId = (await e.admin.query('SELECT id FROM cuentas_residente WHERE celular = $1', [celular])).rows[0].id as string;
    expect((await h.restablecer(await h.panel('super.norte'), titular)).status).toBe(200);
    const filas = (await e.admin.query("SELECT * FROM bitacora WHERE entidad_id = $1 AND accion = 'restablecer_portal'", [titular])).rows;
    expect(filas).toHaveLength(1);
    expect(filas[0]).toMatchObject({ privada_id: h.ids.privadas.norte, entidad: 'titular', despues: { cuentaId, sesionesCerradas: 1 } });
    expect(Object.keys(filas[0].despues).sort()).toEqual(['cuentaId', 'sesionesCerradas']);
    const texto = JSON.stringify(filas[0]);
    expect(texto).not.toContain(celular);
    expect(texto).not.toContain(hash);
    expect(texto).not.toContain('argon2');
    const historial = await (await h.panel('admin.demo')).get(`${V}/titulares/${titular}/historial`);
    expect(JSON.stringify(historial.body)).toContain('Portal restablecido en la caja');
  });
});
