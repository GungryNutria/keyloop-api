import { escenarioHttp } from './arnes';

describe('TAGs y estado administrativo (AC-18, REQ-28, REQ-54)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  const V = '/api/v1';
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte', 'caja.sur']);
  });
  afterAll(() => e.cerrar());

  const altaTag = (u: string, titular: string, numero: string, extra: object = {}) => e.api(u).post(`${V}/titulares/${titular}/tags`, { numero, ...extra });

  it('AC-18: registrar 10000001 en Demo Norte se rechaza indicando que es de María; en Demo Sur no hay conflicto', async () => {
    const r = await altaTag('caja.norte', e.ids.titulares.visita, '10000001');
    expect([r.status, r.body.codigo]).toEqual([409, 'TAG_DUPLICADO']);
    expect(r.body.mensaje).toContain('María Ejemplo');
    expect(r.body.detalles).toMatchObject({ numero: '10000001', titularId: e.ids.titulares.maria, titular: 'María Ejemplo' });

    // Demo Sur ya tiene su propio 10000001 (F1): en esa privada el conflicto es con su titular, no con María
    const sur = await e.api('caja.sur').post(`${V}/titulares`, { tipo: 'visita_programada', nombre: 'Visita Sur', celular: '8710000020', tags: [{ numero: '10000001' }] });
    expect([sur.status, sur.body.codigo, sur.body.detalles.titular]).toEqual([409, 'TAG_DUPLICADO', 'Titular Sur Demo']);
    const otro = await e.api('caja.sur').post(`${V}/titulares`, { tipo: 'visita_programada', nombre: 'Visita Sur', celular: '8710000020', tags: [{ numero: '10000003' }] });
    expect([otro.status, otro.body.tags[0].numero, otro.body.tags[0].estadoCobranza]).toEqual([201, '10000003', 'OK']); // en Norte 10000003 es de Ana
  });

  it('AC-18: 7 dígitos, letras y repetidos en la misma solicitud se rechazan', async () => {
    for (const numero of ['1000001', '1000000A', '100000001', '']) {
      const r = await altaTag('caja.norte', e.ids.titulares.visita, numero);
      expect([numero, r.status, r.body.campos[0].campo]).toEqual([numero, 400, 'tags.0.numero']);
    }
    const dos = await e.api('caja.norte').post(`${V}/titulares`, { tipo: 'visita_programada', nombre: 'V', celular: '8710000021', tags: [{ numero: '10000077' }, { numero: '10000077' }] });
    expect([dos.status, dos.body.campos[0].codigo]).toEqual([400, 'duplicado']);
  });

  it('un TAG sin cobro (visita) se da de alta sin ticket: queda activo, en OK y hereda la unidad del titular', async () => {
    const r = await altaTag('caja.norte', e.ids.titulares.visita, '10000041');
    expect(r.status).toBe(201);
    expect(r.body.tags.map((t: { numero: string; sinCobro: boolean; estadoCobranza: string }) => [t.numero, t.sinCobro, t.estadoCobranza])).toEqual([['10000040', true, 'OK'], ['10000041', true, 'OK']]);
  });

  it('REQ-54: un TAG que se cobra (residente, proveedor, escolar) no se da de alta aquí: 422 ALTA_REQUIERE_COBRO', async () => {
    for (const titular of [e.ids.titulares.maria, e.ids.titulares.jardines, e.ids.titulares.luis]) {
      const r = await altaTag('caja.norte', titular, '10000099');
      expect([r.status, r.body.codigo]).toEqual([422, 'ALTA_REQUIERE_COBRO']);
    }
    const nuevo = await e.api('super.norte').post(`${V}/titulares`, { tipo: 'proveedor', nombre: 'P', celular: '8710000030', razonSocial: 'P SA', vehiculos: [{ marcaModelo: 'a', placas: 'b' }], tags: [{ numero: '10000098' }] });
    expect([nuevo.status, nuevo.body.codigo]).toEqual([422, 'ALTA_REQUIERE_COBRO']);
    const ficha = await e.api('super.norte').get(`${V}/titulares/${e.ids.titulares.maria}`);
    expect(ficha.body.tags).toHaveLength(2); // nada quedó registrado
  });

  it('REQ-28 (spec 017): cancelar y reactivar con motivo, sacar y reintegrar ya no existen (400); el historial guarda fecha, estado anterior, nuevo y quién', async () => {
    const id = e.ids.tags['norte:10000003'];
    const estado = (u: string, accion: string, motivo?: string) => e.api(u).post(`${V}/tags/${id}/estado`, { accion, motivo });
    expect((await estado('caja.norte', 'cancelar', 'x')).status).toBe(403);
    const sinMotivo = await estado('super.norte', 'cancelar');
    expect([sinMotivo.status, sinMotivo.body.codigo]).toEqual([422, 'MOTIVO_REQUERIDO']);
    for (const accion of ['sacar', 'reintegrar']) {
      const r = await estado('super.norte', accion, 'x');
      expect([r.status, r.body.codigo, r.body.campos?.[0]?.campo]).toEqual([400, 'VALIDACION', 'accion']);
    }

    const cancelado = await estado('super.norte', 'cancelar', 'Robo del vehículo');
    expect([cancelado.status, cancelado.body.estadoAdmin]).toEqual([200, 'cancelado']);
    expect((await estado('super.norte', 'cancelar', 'otra vez')).body.codigo).toBe('TRANSICION_INVALIDA');
    expect((await estado('super.norte', 'reactivar', 'Apareció')).body.estadoAdmin).toBe('activo');
    expect((await estado('admin.demo', 'cancelar', 'Baja definitiva')).body.estadoAdmin).toBe('cancelado');

    const h = await e.api('super.norte').get(`${V}/tags/${id}/historial`);
    expect(h.body.map((x: { accion: string; antes: { estadoAdmin: string } | null; despues: { estadoAdmin: string }; motivo: string | null }) => [x.accion, x.antes?.estadoAdmin, x.despues.estadoAdmin, x.motivo])).toEqual([
      ['cancelar', 'activo', 'cancelado', 'Baja definitiva'],
      ['reactivar', 'cancelado', 'activo', 'Apareció'],
      ['cancelar', 'activo', 'cancelado', 'Robo del vehículo'],
    ]);
    expect(h.body[0].usuarioId).toBe(e.ids.usuarios['admin.demo']);
    expect((await e.api('caja.norte').get(`${V}/tags/${id}/historial`)).status).toBe(403);
    await e.api('admin.demo').put(`${V}/sesion/privada`, { privadaId: e.ids.privadas.sur });
    expect((await e.api('admin.demo').get(`${V}/tags/${id}/historial`)).status).toBe(404); // otra privada
  });

  it('editar la unidad o el vehículo de un TAG es de supervisor o administrador', async () => {
    const tag = e.ids.tags['norte:10000001'];
    const vehiculo = (await e.api('super.norte').get(`${V}/titulares/${e.ids.titulares.maria}`)).body.vehiculos[0].id;
    expect((await e.api('caja.norte').patch(`${V}/tags/${tag}`, { vehiculoId: vehiculo })).status).toBe(403);
    expect((await e.api('super.norte').patch(`${V}/tags/${tag}`, { vehiculoId: vehiculo })).status).toBe(200);
    expect((await e.api('super.norte').patch(`${V}/tags/${tag}`, { vehiculoId: e.ids.titulares.maria })).status).toBe(404);
    expect((await e.api('super.norte').patch(`${V}/tags/00000000-0000-4000-8000-000000000001`, {})).status).toBe(404);
  });
});
