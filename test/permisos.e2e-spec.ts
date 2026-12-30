import { INestApplication } from '@nestjs/common';
import { ACCIONES, Accion, puede, Rol, ROLES } from '../src/core/matriz';
import { appHttp, baseAislada, cliente, entrar, idsF1 } from './arnes';

/** Usuario de F1 que representa a cada rol. */
const USUARIO_DE: Record<Rol, string> = { cajero: 'caja.norte', supervisor: 'super.norte', administrador: 'admin.demo' };

describe('permisos: matriz, aislamiento y bitácora (AC-1, AC-3, AC-27, AC-56, AC-78, AC-79, AC-80)', () => {
  let base: Awaited<ReturnType<typeof baseAislada>>;
  let app: INestApplication;
  const ids = idsF1();
  const sesiones = {} as Record<string, Awaited<ReturnType<typeof entrar>>>;
  const como = (u: string) => sesiones[u].api;

  beforeAll(async () => {
    base = await baseAislada();
    app = await appHttp(base.urlApp);
    for (const u of [...Object.values(USUARIO_DE), 'caja.sur']) sesiones[u] = await entrar(app, u);
    await como('admin.demo').put('/api/v1/sesion/privada', { privadaId: ids.privadas.norte });
  });
  afterAll(async () => {
    await app.close();
    await base.destruir();
  });

  /** Rutas que ya existen para cada acción de la matriz; las demás las agregan las tareas siguientes. */
  type Ruta = ['get' | 'post' | 'put' | 'patch', string, object?];
  const V = '/api/v1';
  const RUTAS: Partial<Record<Accion, Ruta>> = {
    'usuarios.administrar': ['get', `${V}/usuarios`],
    // Spec 056 (E4): la lista de avisos (sin escribir nada). Cajero y supervisor, 403; crear y retirar están en avisos-equipo.e2e-spec.ts.
    'aviso.administrar': ['get', `${V}/avisos-equipo`],
    // Cuerpo vacío: quien puede llega a la validación (400) sin crear nada; quien no puede recibe 403.
    'privada.alta': ['post', `${V}/privadas`, {}],
    'bitacora.ver': ['get', `${V}/bitacora`],
    'privada.elegir': ['get', `${V}/privadas`],
    // T-6: las tarifas vigentes, los ciclos y la configuración los lee quien cobra; el historial de tarifas, el administrador
    'ticket.cobrar': ['get', `${V}/tarifas/vigente`],
    'config.administrar': ['get', `${V}/tarifas`],
    'descuento.catalogo': ['get', `${V}/descuentos`],
    // T-7: altas y ediciones de titulares, vehículos y TAGs
    'titular.alta': ['post', `${V}/titulares/${ids.titulares.ana}/vehiculos`, { marcaModelo: 'Auto Demo', placas: 'ZZZ-000-Z' }],
    'titular.altaSinCobro': ['post', `${V}/titulares`, { tipo: 'personal_especial', nombre: 'Especial Demo', celular: '8710000099', dependenciaMotivo: 'Vigilancia Demo' }],
    'titular.editar': ['patch', `${V}/titulares/${ids.titulares.ana}`, { comentarios: 'prueba' }],
    'titular.completar': ['post', `${V}/titulares/${ids.titulares.ana}/completar`, { correo: 'ana@demo.test' }],
    // Spec 004: la nota la escriben los tres roles
    'titular.nota': ['put', `${V}/titulares/${ids.titulares.ana}/nota`, { nota: 'Prueba de permisos' }],
    // Spec 021: sin `acepta` quien puede recibe 400 (no escribe) y quien no, 403.
    'titular.avisos': ['put', `${V}/titulares/${ids.titulares.ana}/avisos-whatsapp`, {}],
    // Spec 031: Ana tiene el teléfono provisional, así que quien puede llega a 422 `SIN_CELULAR` (sin escribir nada) y quien no, 403; el 200 de los 3 roles está en residente-restablecer-portal.e2e-spec.ts.
    'titular.portal': ['post', `${V}/titulares/${ids.titulares.ana}/portal/restablecer`, {}],
    // Spec 005: solo el administrador cambia el tipo; cuerpo vacío ⇒ 400 sin escribir nada
    'titular.convertir': ['post', `${V}/titulares/${ids.titulares.ana}/tipo`, {}],
    'ticket.reimprimir': ['get', `${V}/tickets/00000000-0000-4000-8000-000000000001/pdf`],
    'panel.exportar': ['get', `${V}/cargas`],
    // Spec 041: el inventario de TAGs (sin escribir nada). El cajero recibe 403.
    'inventario.gestionar': ['get', `${V}/inventario/tags`],
    'ticket.anular': ['post', `${V}/tickets/00000000-0000-4000-8000-000000000001/solicitar-anulacion`, { motivo: 'x' }],
    'reporte.sinTelefono': ['get', `${V}/titulares/sin-telefono`],
    'solicitud.autorizar': ['post', `${V}/solicitudes/00000000-0000-4000-8000-000000000001/aprobar`, {}],
    'tag.estadoAdmin': ['get', `${V}/tags/${ids.tags['norte:10000003']}/historial`],
    // Spec 019 (T-0 complementario): los tres roles solicitan la suspensión; un TAG que no existe ⇒ 404 sin escribir nada.
    // Spec 036 (M1): reanudar sin cobrar es `POST /tags/:id/reanudar` (guard `tag.reanudar`, los tres roles); un TAG que no existe ⇒ 404 sin escribir nada.
    // Reanudar al cobrar va dentro de `POST /cobro/vista-previa` y `POST /tickets` (su guard es `ticket.cobrar`; el servicio revisa `tag.reanudar`).
    'tag.reanudar': ['post', `${V}/tags/00000000-0000-4000-8000-000000000001/reanudar`, { motivo: 'x' }],
    'tag.suspender': ['post', `${V}/tags/00000000-0000-4000-8000-000000000001/solicitar-suspension`, { motivo: 'x' }],
    // Spec 010: sin Idempotency-Key ⇒ 400 sin escribir nada; cancelar un gasto que no existe ⇒ 404
    'cierre.corregir': ['post', `${V}/cierres/00000000-0000-4000-8000-000000000001/correcciones/vista-previa`, { correccionCentavos: 100, desglose: [] }],
    'gasto.registrar': ['post', `${V}/gastos`, {}],
    'gasto.cancelar': ['post', `${V}/gastos/00000000-0000-4000-8000-000000000001/solicitar-cancelacion`, { motivo: 'x' }],
    // Spec 011: el corte del día (sin escribir nada); ajustar un cierre que no existe ⇒ 404. El cajero ve el corte (spec 053, D6) y recibe 403 al ajustar.
    'cierre.dia': ['get', `${V}/cierres/dia`],
    'cierre.modificar': ['post', `${V}/cierres/00000000-0000-4000-8000-000000000001/ajuste`, { ajusteCentavos: 100, motivo: 'x' }],
    // Spec 012: el reporte de cierre (de hoy, sin escribir nada). El cajero recibe 403 (D-9, Q4).
    'reporte.cierre': ['get', `${V}/reportes/cierre`],
    // Spec 014 (D-11): el histórico de proyecciones (sin escribir nada). El cajero recibe 403.
    'reporte.proyeccion': ['get', `${V}/proyecciones/historial`],
    // Spec 021: el resumen de avisos por WhatsApp (sin escribir nada). El cajero recibe 403.
    'recordatorios.ver': ['get', `${V}/recordatorios/resumen`],
    // Spec 020 F2 (T-4): la lista de pagos en línea (sin escribir nada) y resolver una alerta que no existe (404 sin escribir). El cajero, 403.
    'pago.ver': ['get', `${V}/pagos-en-linea`],
    // Spec 045: la lista de documentos (sin escribir nada) y abrir uno que no existe (409 con la función apagada; el cajero, 403). Eliminar está en documentos.e2e-spec.ts.
    'documento.subir': ['get', `${V}/titulares/${ids.titulares.ana}/documentos`],
    'documento.firmar': ['get', `${V}/titulares/${ids.titulares.ana}/firmas/reglamento/texto`],
    'documento.abrir': ['get', `${V}/documentos/00000000-0000-4000-8000-000000000001/archivo`],
    // Spec 051: un pre-registro que no existe (409 con los documentos apagados), sin escribir nada; el 200 y el candado están en pre-registros.e2e-spec.ts.
    'preRegistro.abrirDocumento': ['get', `${V}/pre-registros/00000000-0000-4000-8000-000000000001/documentos/00000000-0000-4000-8000-000000000002/archivo`],
    // Spec 044: la bandeja de facturas (sin escribir nada; el cajero, 403) y la captura con el cuerpo vacío (400 sin escribir, los tres roles).
    'factura.gestionar': ['get', `${V}/facturas`],
    'fiscales.capturar': ['put', `${V}/titulares/${ids.titulares.ana}/datos-fiscales`, {}],
    'pago.resolverAlerta': ['post', `${V}/pagos-en-linea/alertas/00000000-0000-4000-8000-000000000001/resolver`, { motivo: 'Revisado' }],
  };

  it('AC-56: cada ruta existente se permite o se rechaza exactamente como dice la matriz, para los 3 roles', async () => {
    const casos = Object.entries(RUTAS).flatMap(([accion, ruta]) => ROLES.map((rol) => ({ accion: accion as Accion, ruta: ruta as Ruta, rol })));
    expect(casos.length).toBe(Object.keys(RUTAS).length * 3);
    for (const { accion, ruta, rol } of casos) {
      const [metodo, url, cuerpo] = ruta;
      const api = como(USUARIO_DE[rol]);
      const r = await (metodo === 'get' ? api.get(url) : metodo === 'post' ? api.post(url, cuerpo) : metodo === 'put' ? api.put(url, cuerpo) : api.patch(url, cuerpo));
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

  it('usuarios: validación, duplicados y privadas ajenas', async () => {
    const api = como('admin.demo');
    const base_ = { nombre: 'Prueba', rol: 'cajero', privadaIds: [ids.privadas.norte], contrasena: 'demo-f1-no-real' };
    const corta = await api.post('/api/v1/usuarios', { ...base_, usuario: 'prueba.a', contrasena: 'x'.repeat(11) });
    expect([corta.status, corta.body.codigo, corta.body.campos[0].campo]).toEqual([400, 'VALIDACION', 'contrasena']);
    expect((await api.post('/api/v1/usuarios', { ...base_, usuario: 'prueba.a', contrasena: 'x'.repeat(12) })).status).toBe(201);
    const sinPrivada = await api.post('/api/v1/usuarios', { ...base_, usuario: 'prueba.b', privadaIds: [] });
    expect([sinPrivada.status, sinPrivada.body.campos[0].campo]).toEqual([400, 'privadaIds']);
    expect((await api.post('/api/v1/usuarios', { ...base_, usuario: 'prueba.c', rol: 'operador' })).status).toBe(400);
    expect((await api.post('/api/v1/usuarios', { ...base_, usuario: 'Mayusculas' })).status).toBe(400);
    expect((await api.post('/api/v1/usuarios', { ...base_, usuario: 'caja.sur' })).body.codigo).toBe('USUARIO_DUPLICADO');
    expect((await api.post('/api/v1/usuarios', { ...base_, usuario: 'prueba.d', privadaIds: ['00000000-0000-4000-8000-0000000000f1'] })).status).toBe(404);
    expect((await api.post('/api/v1/usuarios', { ...base_, usuario: 'prueba.e', rol: 'administrador', privadaIds: undefined })).status).toBe(201);
  });

  it('AC-3: caja.sur solo ve Demo Sur en su lista de privadas', async () => {
    expect((await como('caja.sur').get('/api/v1/privadas')).body).toEqual([{ id: ids.privadas.sur, nombre: 'Demo Sur' }]);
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
