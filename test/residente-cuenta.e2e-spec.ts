import { entrar, escenarioResidente } from './arnes';

const R = '/api/v1/residente';
const ANA = '8710000003';
const CORREO_ANA = 'ana.prueba@example.com';

describe('residente: completar y eliminar la cuenta (AC-R6, AC-R7, REQ-R9, REQ-R24, REQ-R26)', () => {
  let e: Awaited<ReturnType<typeof escenarioResidente>>;
  let token: string;
  const api = () => e.api(token);
  const bitacora = async (entidad: string) =>
    (await e.admin.query('SELECT usuario_id, cuenta_residente_id, accion, antes, despues FROM bitacora WHERE entidad = $1 AND cuenta_residente_id IS NOT NULL ORDER BY id', [entidad])).rows;
  const cuentaId = async () => (await e.admin.query('SELECT id FROM cuentas_residente WHERE celular = $1', [ANA])).rows[0]?.id as string | undefined;
  const faltantes = async () => (await api().get(`${R}/inicio`)).body.faltantes.length as number;

  beforeAll(async () => {
    e = await escenarioResidente();
    token = (await e.activar(ANA, 'clave-ana-123')).token;
  });
  afterAll(() => e.cerrar());

  it('AC-R7 / AC-5 (H4): solo se completa la tenencia; el celular (la identidad) y el correo nunca; bitácora con autor residente; la segunda vez 409', async () => {
    expect(await faltantes()).toBe(2);
    // H4: el celular identifica la cuenta; con una sesión robada se podría secuestrar, así que el residente no lo toca
    const cel = await api().post(`${R}/completar`, { celular: '8710000099' });
    expect([cel.status, cel.body.codigo, cel.body.campos[0].campo]).toEqual([400, 'VALIDACION', 'celular']);
    expect((await api().post(`${R}/completar`, { tenencia: 'okupa' })).body.campos[0].campo).toBe('tenencia');
    expect((await api().post(`${R}/completar`, {})).body.campos[0].campo).toBe('cuerpo');
    expect((await api().post(`${R}/completar`, { correo: 'otro@example.com' })).status).toBe(400); // el correo nunca lo cambia el residente
    expect((await api().post(`${R}/completar`, { nombre: 'Otro Nombre' })).status).toBe(400);
    expect((await api().get(`${R}/perfil`)).body).toMatchObject({ celular: ANA, tenencia: null }); // nada se escribió

    const ok = await api().post(`${R}/completar`, { tenencia: 'inquilino' });
    expect([ok.status, ok.body.celular, ok.body.tenencia]).toEqual([200, ANA, 'inquilino']);
    expect(await faltantes()).toBe(1);

    const filas = await bitacora('titular');
    expect(filas).toHaveLength(1);
    expect(filas[0]).toMatchObject({ usuario_id: null, cuenta_residente_id: await cuentaId(), accion: 'completar', despues: { tenencia: 'inquilino' } });
    const ya = await api().post(`${R}/completar`, { tenencia: 'propietario' });
    expect([ya.status, ya.body.codigo, ya.body.detalles.campos]).toEqual([409, 'DATO_YA_CAPTURADO', ['tenencia']]);
    expect((await api().get(`${R}/perfil`)).body).toMatchObject({ celular: ANA, tenencia: 'inquilino' });
    expect(await bitacora('titular')).toHaveLength(1);
    // En la base, el titular quedó sin autor de panel y con el mismo celular
    expect((await e.admin.query('SELECT actualizado_por, celular FROM titulares WHERE id = $1', [e.ids.titulares.ana])).rows[0]).toEqual({ actualizado_por: null, celular: ANA });
  });

  it('AC-R7: las placas del Sedán Demo se completan una vez; su marca ya estaba; la tarjeta baja a 0', async () => {
    const [sedan] = (await api().get(`${R}/vehiculos`)).body;
    const ruta = `${R}/vehiculos/${sedan.id}/completar`;
    expect((await api().post(ruta, { placas: '' })).body.campos[0].campo).toBe('placas');
    const ok = await api().post(ruta, { placas: 'xyz-111-a' });
    expect([ok.status, ok.body.placas, ok.body.marcaModelo]).toEqual([200, 'xyz-111-a', 'Sedán Demo']);
    const ya = await api().post(ruta, { placas: 'OTRA-222' });
    expect([ya.status, ya.body.codigo, ya.body.detalles.campos]).toEqual([409, 'DATO_YA_CAPTURADO', ['placas']]);
    expect((await api().post(ruta, { marcaModelo: 'Otro' })).body.detalles.campos).toEqual(['marcaModelo']);
    expect(await faltantes()).toBe(0);
    const filas = await bitacora('vehiculo');
    expect(filas).toEqual([expect.objectContaining({ usuario_id: null, cuenta_residente_id: await cuentaId(), accion: 'completar', despues: { placas: 'xyz-111-a' } })]);
  });

  it('la bitácora del panel muestra "residente" como autor, con usuarioId nulo', async () => {
    const { api: panel, res } = await entrar(e.app, 'super.norte');
    if (res.body.requiereElegirPrivada) await panel.put('/api/v1/sesion/privada', { privadaId: e.ids.privadas.norte });
    const { status, body } = await panel.get('/api/v1/bitacora?entidad=titular&tamano=50');
    expect(status).toBe(200);
    const residente = body.items.filter((x: { autor: string }) => x.autor === 'residente');
    expect(residente.length).toBe(1);
    expect(residente[0]).toMatchObject({ usuarioId: null, accion: 'completar', entidad: 'titular' });
  });

  it('AC-R6: eliminar la cuenta pide la contraseña; después el token no sirve, el celular pide código y la caja conserva todo', async () => {
    const antes = (await e.admin.query('SELECT (SELECT count(*)::int FROM bitacora) AS bit, (SELECT count(*)::int FROM tags WHERE titular_id = $1) AS tags, (SELECT correo FROM titulares WHERE id = $1) AS correo', [e.ids.titulares.ana])).rows[0];
    expect((await api().post(`${R}/cuenta/eliminar`, {})).status).toBe(400);
    const mala = await api().post(`${R}/cuenta/eliminar`, { contrasena: 'no-es-esta-1' });
    expect([mala.status, mala.body.codigo]).toEqual([401, 'CONTRASENA_INCORRECTA']);
    expect((await api().get(`${R}/yo`)).status).toBe(200); // sigue la cuenta
    expect((await api().post(`${R}/cuenta/eliminar`, { contrasena: 'clave-ana-123' })).status).toBe(204);

    const yo = await api().get(`${R}/yo`);
    expect([yo.status, yo.body.codigo]).toEqual([401, 'NO_AUTENTICADO']);
    expect(await cuentaId()).toBeUndefined();
    expect((await e.admin.query('SELECT count(*)::int AS n FROM codigos_residente WHERE celular = $1', [ANA])).rows[0].n).toBe(0);
    expect((await e.admin.query('SELECT count(*)::int AS n FROM sesiones_residente')).rows[0].n).toBe(0);
    const despues = (await e.admin.query('SELECT (SELECT count(*)::int FROM bitacora) AS bit, (SELECT count(*)::int FROM tags WHERE titular_id = $1) AS tags, (SELECT correo FROM titulares WHERE id = $1) AS correo', [e.ids.titulares.ana])).rows[0];
    expect(despues).toEqual(antes);
    expect(despues.correo).toBe(CORREO_ANA);
    // La bitácora conserva a "residente (app)" como autor aunque la cuenta ya no exista
    expect((await e.admin.query('SELECT count(*)::int AS n FROM bitacora WHERE cuenta_residente_id IS NOT NULL')).rows[0].n).toBe(2);
    // Con el mismo celular se vuelve a activar con un código nuevo
    expect((await e.api().post(`${R}/acceso/celular`, { celular: ANA })).body.siguiente).toBe('codigo');
    expect((await e.activar(ANA, 'clave-ana-456')).token).toBeDefined();
  });
});
