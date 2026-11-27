import { INestApplication } from '@nestjs/common';
import { ACCIONES, Accion, puede, Rol, ROLES } from '../src/core/matriz';
import { appHttp, baseAislada, cliente, entrar, idsF1 } from './arnes';

/** Usuario de F1 que representa a cada rol. */
const USUARIO_DE: Record<Rol, string> = { cajero: 'caja.norte', supervisor: 'super.norte', administrador: 'admin.demo', operador: 'operador' };

describe('permisos: matriz, aislamiento y bitácora (AC-1, AC-3, AC-27, AC-56, AC-78, AC-79, AC-80)', () => {
  let base: Awaited<ReturnType<typeof baseAislada>>;
  let app: INestApplication;
  const ids = idsF1();
  const sesiones = {} as Record<string, Awaited<ReturnType<typeof entrar>>>;
  const como = (u: string) => sesiones[u].api;

  beforeAll(async () => {
    base = await baseAislada();
    app = await appHttp(base.urlApp);
    for (const u of [...Object.values(USUARIO_DE), 'admin.poniente', 'caja.poniente', 'caja.sur']) sesiones[u] = await entrar(app, u);
    await como('admin.demo').put('/api/v1/sesion/privada', { privadaId: ids.privadas.norte });
  });
  afterAll(async () => {
    await app.close();
    await base.destruir();
  });

  /** Rutas que ya existen para cada acción de la matriz; las demás las agregan las tareas siguientes. */
  type Ruta = ['get' | 'post' | 'patch', string, object?];
  const V = '/api/v1';
  const RUTAS: Partial<Record<Accion, Ruta>> = {
    'usuarios.administrar': ['get', `${V}/usuarios`],
    'plataforma.altaEmpresa': ['get', `${V}/plataforma/empresas`],
    'plataforma.altaPrivada': ['get', `${V}/plataforma/empresas/${ids.empresas.accesosDemo}/privadas`],
    'bitacora.ver': ['get', `${V}/bitacora`],
    'privada.elegir': ['get', `${V}/privadas`],
    // T-6: las tarifas vigentes, los ciclos y la configuración los lee quien cobra; el historial de tarifas, el administrador
    'ticket.cobrar': ['get', `${V}/tarifas/vigente`],
    'config.administrar': ['get', `${V}/tarifas`],
    'descuento.catalogo': ['get', `${V}/descuentos`],
    // T-7: altas y ediciones de titulares, vehículos y TAGs
    'titular.alta': ['post', `${V}/titulares/${ids.titulares.ana}/vehiculos`, { marcaModelo: 'Auto Demo', placas: 'ZZZ-000-Z' }],
    'titular.altaSinCobro': ['post', `${V}/titulares`, { tipo: 'personal_especial', nombre: 'Especial Demo', celular: '8710000099' }],
    'titular.editar': ['patch', `${V}/titulares/${ids.titulares.ana}`, { comentarios: 'prueba' }],
    'titular.completar': ['post', `${V}/titulares/${ids.titulares.ana}/completar`, { correo: 'ana@demo.test' }],
    'ticket.reimprimir': ['get', `${V}/tickets/00000000-0000-4000-8000-000000000001/pdf`],
    'panel.exportar': ['get', `${V}/cargas`],
    'ticket.anular': ['post', `${V}/tickets/00000000-0000-4000-8000-000000000001/solicitar-anulacion`, { motivo: 'x' }],
    'tag.activarReposicion': ['post', `${V}/solicitudes/00000000-0000-4000-8000-000000000001/aprobar`, {}],
    'tag.estadoAdmin': ['get', `${V}/tags/${ids.tags['norte:10000003']}/historial`],
  };

  it('AC-56: cada ruta existente se permite o se rechaza exactamente como dice la matriz, para los 4 roles', async () => {
    const casos = Object.entries(RUTAS).flatMap(([accion, ruta]) => ROLES.map((rol) => ({ accion: accion as Accion, ruta: ruta as Ruta, rol })));
    expect(casos.length).toBe(Object.keys(RUTAS).length * 4);
    for (const { accion, ruta, rol } of casos) {
      const [metodo, url, cuerpo] = ruta;
      const api = como(USUARIO_DE[rol]);
      const r = await (metodo === 'get' ? api.get(url) : metodo === 'post' ? api.post(url, cuerpo) : api.patch(url, cuerpo));
      const permitido = puede(accion, rol);
      expect([accion, rol, r.status === 403]).toEqual([accion, rol, !permitido]);
      if (permitido) expect([accion, rol, r.status !== 401 && r.status < 500]).toEqual([accion, rol, true]);
      else if (accion === 'titular.altaSinCobro') expect(r.body.codigo).toBe('SIN_PERMISO'); // la regla depende del precio del tipo; el guard de la ruta es 'titular.alta'
      else expect(r.body).toMatchObject({ codigo: 'SIN_PERMISO', detalles: { rolRequerido: ROLES.filter((x) => puede(accion, x)) } });
    }
  });

  it('AC-56: las acciones de la matriz sin ruta todavía están listadas (las cubren las tareas siguientes)', () => {
    const sinRuta = ACCIONES.filter((a) => !RUTAS[a]);
    expect(sinRuta.length + Object.keys(RUTAS).length).toBe(ACCIONES.length);
    expect(sinRuta).toContain('ticket.marcarFactura');
  });

  it('AC-78: super.norte no administra usuarios ni roles; admin.demo sí', async () => {
    const nuevo = { usuario: 'caja.nueva', nombre: 'Caja Nueva', rol: 'cajero', privadaIds: [ids.privadas.norte], contrasena: 'demo-f1-no-real-2' };
    expect((await como('super.norte').post('/api/v1/usuarios', nuevo)).status).toBe(403);
    expect((await como('super.norte').patch(`/api/v1/usuarios/${ids.usuarios['caja.norte']}`, { rol: 'supervisor' })).status).toBe(403);
    const ok = await como('admin.demo').post('/api/v1/usuarios', nuevo);
    expect([ok.status, ok.body]).toEqual([201, expect.objectContaining({ usuario: 'caja.nueva', rol: 'cajero', activo: true })]);
    expect((await entrar(app, 'caja.nueva', 'demo-f1-no-real-2')).res.status).toBe(200);
  });

  it('AC-79: caja.norte no ve la bitácora; super.norte sí', async () => {
    expect((await como('caja.norte').get('/api/v1/bitacora')).status).toBe(403);
    expect((await como('super.norte').get('/api/v1/bitacora')).status).toBe(200);
  });

  it('AC-80: admin.demo no da de alta empresas ni privadas; el operador no ve usuarios de empresa', async () => {
    const empresa = { nombre: 'X', admin: { usuario: 'x.admin', nombre: 'X', contrasenaInicial: 'demo-f1-no-real' } };
    expect((await como('admin.demo').post('/api/v1/plataforma/empresas', empresa)).status).toBe(403);
    const privada = { nombre: 'Y', organizacionCarga: 'Y', zonaHoraria: 'America/Monterrey', folioInicial: 1, modalidadCobro: 'por_tag' };
    expect((await como('admin.demo').post(`/api/v1/plataforma/empresas/${ids.empresas.accesosDemo}/privadas`, privada)).status).toBe(403);
    expect((await como('operador').get('/api/v1/usuarios')).status).toBe(403);
    expect((await como('operador').get('/api/v1/bitacora')).status).toBe(403);
  });

  it('usuarios: validación, duplicados y privadas ajenas', async () => {
    const api = como('admin.demo');
    const base_ = { nombre: 'Prueba', rol: 'cajero', privadaIds: [ids.privadas.norte], contrasena: 'demo-f1-no-real' };
    const corta = await api.post('/api/v1/usuarios', { ...base_, usuario: 'prueba.a', contrasena: 'corta' });
    expect([corta.status, corta.body.codigo, corta.body.campos[0].campo]).toEqual([400, 'VALIDACION', 'contrasena']);
    const sinPrivada = await api.post('/api/v1/usuarios', { ...base_, usuario: 'prueba.b', privadaIds: [] });
    expect([sinPrivada.status, sinPrivada.body.campos[0].campo]).toEqual([400, 'privadaIds']);
    expect((await api.post('/api/v1/usuarios', { ...base_, usuario: 'prueba.c', rol: 'operador' })).status).toBe(400);
    expect((await api.post('/api/v1/usuarios', { ...base_, usuario: 'Mayusculas' })).status).toBe(400);
    expect((await api.post('/api/v1/usuarios', { ...base_, usuario: 'caja.sur' })).body.codigo).toBe('USUARIO_DUPLICADO');
    expect((await api.post('/api/v1/usuarios', { ...base_, usuario: 'caja.poniente' })).body.codigo).toBe('USUARIO_DUPLICADO');
    expect((await api.post('/api/v1/usuarios', { ...base_, usuario: 'prueba.d', privadaIds: [ids.privadas.poniente] })).status).toBe(404);
    expect((await api.post('/api/v1/usuarios', { ...base_, usuario: 'prueba.e', rol: 'administrador', privadaIds: undefined })).status).toBe(201);
  });

  it('AC-1: lo de otra empresa responde igual que lo inexistente y no aparece en ninguna lista', async () => {
    const poniente = como('admin.poniente');
    const inexistente = await poniente.patch('/api/v1/usuarios/00000000-0000-4000-8000-000000000001', { nombre: 'x' });
    const ajeno = await poniente.patch(`/api/v1/usuarios/${ids.usuarios['caja.norte']}`, { nombre: 'x' });
    expect([ajeno.status, ajeno.body]).toEqual([404, inexistente.body]);

    expect((await poniente.get('/api/v1/usuarios')).body.map((u: { usuario: string }) => u.usuario).sort()).toEqual(['admin.poniente', 'caja.poniente']);
    expect((await poniente.get('/api/v1/privadas')).body).toEqual([{ id: ids.privadas.poniente, nombre: 'Demo Poniente' }]);
    expect((await como('caja.sur').get('/api/v1/privadas')).body).toEqual([{ id: ids.privadas.sur, nombre: 'Demo Sur' }]);
    await poniente.put('/api/v1/sesion/privada', { privadaId: ids.privadas.poniente });
    const bitacora = await poniente.get('/api/v1/bitacora');
    expect([bitacora.status, bitacora.body.total]).toEqual([200, 0]); // los eventos de Accesos Demo no se ven
  });

  it('AC-27: la bitácora registra quién, qué, antes y después, y no se puede editar ni borrar', async () => {
    const api = como('super.norte');
    const lista = await api.get('/api/v1/bitacora?entidad=usuario');
    expect(lista.status).toBe(200);
    const crear = lista.body.items.find((e: { accion: string; despues: { usuario: string } }) => e.accion === 'crear' && e.despues.usuario === 'caja.nueva');
    expect(crear).toMatchObject({ usuarioId: ids.usuarios['admin.demo'], entidad: 'usuario', antes: null, motivo: null });

    const editar = await como('admin.demo').patch(`/api/v1/usuarios/${ids.usuarios['caja.norte']}`, { nombre: 'Caja Norte Editada' });
    expect(editar.status).toBe(200);
    const despues = await api.get(`/api/v1/bitacora?entidad=usuario&entidadId=${ids.usuarios['caja.norte']}`);
    expect(despues.body.items[0]).toMatchObject({ accion: 'editar', antes: { nombre: 'caja.norte' }, despues: { nombre: 'Caja Norte Editada' } });
    expect(despues.body.total).toBe(1);
    // la API no ofrece forma de editar ni borrar la bitácora
    expect((await api.delete('/api/v1/bitacora')).status).toBe(404);
    expect((await api.patch('/api/v1/bitacora/1', { motivo: 'x' })).status).toBe(404);
    expect((await cliente(app, sesiones['super.norte'].cookie).get('/api/v1/bitacora?pagina=0')).status).toBe(400);
  });
});
