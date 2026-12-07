import { DataSource } from 'typeorm';
import { conContexto } from '../src/db/contexto';
import { cliente, crearDs, escenarioHttp } from './arnes';

const V = '/api/v1';
const ZONA = 'America/Monterrey';

describe('alta de privadas por el administrador (AC-2, REQ-3)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let ds: DataSource;
  let admin: { empresaId: string; privadas: string[]; rol: 'administrador' };

  const nuevas: string[] = [];
  const sql = <T = Record<string, unknown>>(texto: string, p: unknown[] = []): Promise<T[]> =>
    conContexto(ds, { ...admin, privadas: [...admin.privadas, ...nuevas] }, (m) => m.query(texto, p));
  const nueva = (extra: object = {}) => ({ nombre: 'Demo Oriente', organizacionCarga: 'DEMO ORIENTE', zonaHoraria: ZONA, folioInicial: 500, modalidadCobro: 'por_tag', ...extra });

  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte']);
    ds = crearDs(e.base.urlApp, 2);
    await ds.initialize();
    admin = { empresaId: e.ids.empresas.innovaccess, privadas: [e.ids.privadas.norte, e.ids.privadas.sur], rol: 'administrador' };
    // Demo Norte con valores propios para distinguir "copiado" de "valores por omisión".
    await sql('UPDATE privadas SET meses_gracia = 3, dias_aviso = 10, formato_ticket = $2, texto_agradecimiento = $3 WHERE id = $1', [e.ids.privadas.norte, '80mm', 'Gracias Demo']);
  });
  afterAll(async () => {
    await ds.destroy();
    await e.cerrar();
  });

  it('AC-2: admin.demo da de alta Demo Oriente copiando Demo Norte: su configuración, 0 titulares y su propio folio', async () => {
    const r = await e.api('admin.demo').post(`${V}/privadas`, nueva({ copiarConfiguracionDe: e.ids.privadas.norte }));
    expect([r.status, Object.keys(r.body)]).toEqual([201, ['id']]);
    const id = r.body.id as string;
    nuevas.push(id);

    const [o] = await sql<Record<string, unknown>>('SELECT * FROM privadas WHERE id = $1', [id]);
    expect(o).toMatchObject({ nombre: 'Demo Oriente', organizacion_carga: 'DEMO ORIENTE', zona_horaria: ZONA, modalidad_cobro: 'por_tag', meses_gracia: 3, dias_aviso: 10, formato_ticket: '80mm', texto_agradecimiento: 'Gracias Demo', empresa_id: e.ids.empresas.innovaccess });
    const cuenta = async (tabla: string, privada: string) => (await sql<{ n: number }>(`SELECT count(*)::int AS n FROM ${tabla} WHERE privada_id = $1`, [privada]))[0].n;
    for (const tabla of ['tarifas', 'ciclos_escolares', 'descuentos']) expect([tabla, await cuenta(tabla, id)]).toEqual([tabla, await cuenta(tabla, e.ids.privadas.norte)]);
    expect(await cuenta('tarifas', id)).toBe(1);
    expect(await cuenta('ciclos_escolares', id)).toBe(2);
    expect(await cuenta('descuentos', id)).toBe(2);
    const [{ mensual }] = await sql<{ mensual: number }>('SELECT mensual_residente::int AS mensual FROM tarifas WHERE privada_id = $1', [id]);
    expect(mensual).toBe(9000);
    for (const tabla of ['titulares', 'tags', 'unidades', 'vehiculos', 'tickets']) expect([tabla, await cuenta(tabla, id)]).toEqual([tabla, 0]);
    expect((await sql<{ siguiente: string }>("SELECT siguiente FROM series_folio WHERE privada_id = $1 AND serie = 'ticket'", [id]))[0].siguiente).toBe('500');
    expect((await sql<{ siguiente: string }>("SELECT siguiente FROM series_folio WHERE privada_id = $1 AND serie = 'ticket'", [e.ids.privadas.norte]))[0].siguiente).toBe('40249');

    // La privada activa de quien la creó no cambia y la nueva ya aparece para él, para una sesión nueva y en la bitácora.
    expect((await e.api('admin.demo').get(`${V}/sesion`)).body.privadaActiva.nombre).toBe('Demo Norte');
    expect((await e.api('admin.demo').get(`${V}/privadas`)).body.map((p: { nombre: string }) => p.nombre)).toEqual(['Demo Norte', 'Demo Oriente', 'Demo Sur']);
    const bitacora = await e.api('admin.demo').get(`${V}/bitacora?entidad=privada&entidadId=${id}`);
    expect(bitacora.body.items).toHaveLength(1);
    expect(bitacora.body.items[0]).toMatchObject({ accion: 'crear', entidad: 'privada', usuarioId: e.ids.usuarios['admin.demo'], despues: { nombre: 'Demo Oriente', folioInicial: 500, copiadaDe: e.ids.privadas.norte } });
    expect((await e.api('admin.demo').put(`${V}/sesion/privada`, { privadaId: id })).body.privadaActiva.nombre).toBe('Demo Oriente');
    await e.api('admin.demo').put(`${V}/sesion/privada`, { privadaId: e.ids.privadas.norte });
  });

  it('copiar de una privada con otra zona horaria conserva la zona que capturó el usuario', async () => {
    const [{ zona_horaria: zonaSur }] = await sql<{ zona_horaria: string }>('SELECT zona_horaria FROM privadas WHERE id = $1', [e.ids.privadas.sur]);
    await sql('UPDATE privadas SET zona_horaria = $2 WHERE id = $1', [e.ids.privadas.sur, 'America/Tijuana']);
    const r = await e.api('admin.demo').post(`${V}/privadas`, nueva({ nombre: 'Demo Poniente', copiarConfiguracionDe: e.ids.privadas.sur }));
    expect(r.status).toBe(201);
    nuevas.push(r.body.id);
    const [o] = await sql<Record<string, unknown>>('SELECT zona_horaria, modalidad_cobro FROM privadas WHERE id = $1', [r.body.id]);
    expect(o).toEqual({ zona_horaria: ZONA, modalidad_cobro: 'por_tag' });
    await sql('UPDATE privadas SET zona_horaria = $2 WHERE id = $1', [e.ids.privadas.sur, zonaSur]);
  });

  it('AC-2: super.norte y caja.norte reciben 403 y no se crea nada', async () => {
    for (const u of ['super.norte', 'caja.norte']) {
      const r = await e.api(u).post(`${V}/privadas`, nueva({ nombre: `Intento ${u}` }));
      expect([u, r.status, r.body.codigo, r.body.detalles]).toEqual([u, 403, 'SIN_PERMISO', { accion: 'privada.alta', rolRequerido: ['administrador'] }]);
    }
    expect(await sql('SELECT 1 FROM privadas WHERE nombre LIKE $1', ['Intento %'])).toEqual([]);
  });

  it('sin copiar: privada vacía con los valores por omisión y sin tarifas', async () => {
    const r = await e.api('admin.demo').post(`${V}/privadas`, nueva({ nombre: 'Demo Poniente Nueva', folioInicial: 1 }));
    expect(r.status).toBe(201);
    nuevas.push(r.body.id);
    const [p] = await sql<Record<string, unknown>>('SELECT meses_gracia, dias_aviso, formato_ticket FROM privadas WHERE id = $1', [r.body.id]);
    expect(p).toEqual({ meses_gracia: 1, dias_aviso: 7, formato_ticket: 'carta' });
    expect(await sql('SELECT 1 FROM tarifas WHERE privada_id = $1', [r.body.id])).toEqual([]);
  });

  it('validación: zona horaria inválida, folio menor a 1, modalidad y nombre vacío (400, sin crear nada)', async () => {
    const antes = (await sql<{ n: number }>('SELECT count(*)::int AS n FROM privadas'))[0].n;
    const zona = await e.api('admin.demo').post(`${V}/privadas`, nueva({ zonaHoraria: 'Marte/Olimpo' }));
    expect([zona.status, zona.body.codigo, zona.body.campos[0].campo]).toEqual([400, 'VALIDACION', 'zonaHoraria']);
    for (const malo of [{ folioInicial: 0 }, { folioInicial: 1.5 }, { modalidadCobro: 'por_mes' }, { nombre: '' }, { organizacionCarga: '' }, { copiarConfiguracionDe: 'no-es-uuid' }]) {
      const r = await e.api('admin.demo').post(`${V}/privadas`, nueva(malo));
      expect([JSON.stringify(malo), r.status, r.body.codigo]).toEqual([JSON.stringify(malo), 400, 'VALIDACION']);
    }
    expect((await sql<{ n: number }>('SELECT count(*)::int AS n FROM privadas'))[0].n).toBe(antes);
  });

  it('copiar de una privada que no existe o de otra empresa responde 404 y no deja nada a medias', async () => {
    const antes = (await sql<{ n: number }>('SELECT count(*)::int AS n FROM privadas'))[0].n;
    const inexistente = await e.api('admin.demo').post(`${V}/privadas`, nueva({ nombre: 'Huérfana', copiarConfiguracionDe: '00000000-0000-4000-8000-000000000001' }));
    expect([inexistente.status, inexistente.body.codigo]).toEqual([404, 'NO_ENCONTRADO']);

    // Capa técnica (ADR 0004): una privada de otra empresa creada por SQL tampoco se puede copiar.
    const otra = { empresa: '00000000-0000-4000-8000-0000000000e1', privada: '00000000-0000-4000-8000-0000000000e2' };
    await conContexto(ds, { empresaId: otra.empresa, privadas: [otra.privada], rol: 'administrador' }, async (m) => {
      await m.query("INSERT INTO empresas (id, nombre) VALUES ($1, 'Empresa Técnica Demo')", [otra.empresa]);
      await m.query("INSERT INTO privadas (id, empresa_id, nombre, organizacion_carga) VALUES ($1, $2, 'Privada Técnica', 'TECNICA')", [otra.privada, otra.empresa]);
    });
    const ajena = await e.api('admin.demo').post(`${V}/privadas`, nueva({ nombre: 'Huérfana', copiarConfiguracionDe: otra.privada }));
    expect([ajena.status, ajena.body]).toEqual([404, inexistente.body]);
    expect((await sql<{ n: number }>('SELECT count(*)::int AS n FROM privadas'))[0].n).toBe(antes);
  });

  it('sin sesión: 401', async () => {
    expect((await cliente(e.app).post(`${V}/privadas`, nueva())).status).toBe(401);
  });
});
