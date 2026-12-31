import { escenarioHttp } from './arnes';

describe('calles y unidades (AC-102, AC-103, REQ-111 a REQ-113)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  const V = '/api/v1';
  let calleNorte: string;
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte', 'caja.sur']);
    calleNorte = (await e.api('caja.norte').get(`${V}/calles`)).body[0].id;
  });
  afterAll(() => e.cerrar());

  it('calles: las lee quien cobra y las cambia el administrador, sin repetir nombre', async () => {
    expect((await e.api('caja.norte').get(`${V}/calles`)).body).toEqual([{ id: calleNorte, nombre: 'Calle Uno', claveCorta: 'UNO', unidades: 2 }]);
    expect((await e.api('super.norte').post(`${V}/calles`, { nombre: 'Calle Dos', claveCorta: 'DOS' })).status).toBe(403);
    const dos = await e.api('admin.demo').post(`${V}/calles`, { nombre: 'Calle Dos', claveCorta: 'dos' });
    expect([dos.status, dos.body.claveCorta]).toEqual([201, 'DOS']);
    expect((await e.api('admin.demo').post(`${V}/calles`, { nombre: '  calle   DOS ', claveCorta: 'X' })).body.codigo).toBe('CALLE_DUPLICADA');
    expect((await e.api('admin.demo').patch(`${V}/calles/${dos.body.id}`, { nombre: 'Calle Uno' })).body.codigo).toBe('CALLE_DUPLICADA');
    expect((await e.api('admin.demo').patch(`${V}/calles/${dos.body.id}`, { nombre: 'Calle Segunda' })).body.nombre).toBe('Calle Segunda');
    expect((await e.api('admin.demo').post(`${V}/calles`, { nombre: 'X', claveCorta: 'con espacio' })).status).toBe(400);
    expect((await e.api('caja.sur').get(`${V}/calles`)).body).toEqual([]); // cada privada tiene las suyas
  });

  it('AC-102: otra unidad Calle Uno, Torre B, 204 se rechaza indicando la existente; en Demo Sur no hay conflicto', async () => {
    const r = await e.api('caja.norte').post(`${V}/unidades`, { calleId: calleNorte, edificio: 'Torre B', interior: '204' });
    expect([r.status, r.body.codigo, r.body.detalles.existente.clave]).toEqual([409, 'UNIDAD_DUPLICADA', 'UNO-B-204']);
    expect((await e.api('caja.norte').post(`${V}/unidades`, { calleId: calleNorte, edificio: 'B', interior: '0204' })).status).toBe(409);

    await e.api('admin.demo').put(`${V}/sesion/privada`, { privadaId: e.ids.privadas.sur });
    const calleSur = (await e.api('admin.demo').post(`${V}/calles`, { nombre: 'Calle Uno', claveCorta: 'UNO' })).body.id;
    const sur = await e.api('caja.sur').post(`${V}/unidades`, { calleId: calleSur, edificio: 'Torre B', interior: '204' });
    expect([sur.status, sur.body.clave]).toEqual([201, 'UNO-B-204']);
    expect((await e.api('caja.norte').post(`${V}/unidades`, { calleId: calleSur, edificio: 'A', interior: '1' })).status).toBe(404); // calle de otra privada
  });

  it('AC-52 (Q-43): en el alta manual de una unidad el edificio y el interior son obligatorios', async () => {
    const casa = await e.api('caja.norte').post(`${V}/unidades`, { calleId: calleNorte, edificio: 'Torre Z', interior: 'Casa 12' });
    expect([casa.status, casa.body.clave]).toEqual([201, 'UNO-Z-12']);
    for (const edificio of [undefined, '', '  ']) {
      const sinEdificio = await e.api('caja.norte').post(`${V}/unidades`, { calleId: calleNorte, ...(edificio === undefined ? {} : { edificio }), interior: '5' });
      expect([sinEdificio.status, [...new Set(sinEdificio.body.campos.map((c: { campo: string }) => c.campo))]]).toEqual([400, ['edificio']]);
    }
    const sin = await e.api('caja.norte').post(`${V}/unidades`, { calleId: calleNorte, edificio: 'Torre Z', interior: ' ' });
    expect([sin.status, sin.body.campos[0].campo]).toEqual([400, 'interior']);
  });

  it('REQ-112: un residente sin unidad se rechaza; un proveedor sin unidad se acepta; su TAG toma la unidad del titular', async () => {
    const api = e.api('caja.norte');
    const base = { nombre: 'Residente Nuevo', celular: '8710000040', tenencia: 'inquilino', vehiculos: [{ marcaModelo: 'a', placas: 'b' }] };
    const sinUnidad = await api.post(`${V}/titulares`, { ...base, tipo: 'residente' });
    expect([sinUnidad.status, sinUnidad.body.campos[0].campo]).toEqual([400, 'unidadId']);
    expect((await api.post(`${V}/titulares`, { ...base, tipo: 'residente', unidadId: '00000000-0000-4000-8000-000000000001' })).status).toBe(404);
    const prov = await api.post(`${V}/titulares`, { ...base, tipo: 'proveedor', razonSocial: 'P SA' });
    expect([prov.status, prov.body.unidad]).toEqual([201, null]);
  });

  it('AC-103: la unidad UNO-B-204 muestra a Ana y José con sus TAGs: 10000003 en AVISAR y 10000004 en SUSPENDER', async () => {
    const lista = await e.api('caja.norte').get(`${V}/unidades/${(await e.api('caja.norte').post(`${V}/unidades`, { calleId: calleNorte, edificio: 'B', interior: '204' })).body.detalles?.existente?.id}`);
    expect(lista.status).toBe(200);
    expect(lista.body).toMatchObject({ clave: 'UNO-B-204', calle: 'Calle Uno', edificio: 'B', interior: '204' });
    const por = Object.fromEntries(lista.body.titulares.map((t: { nombre: string; tags: { numero: string; estadoCobranza: string }[] }) => [t.nombre, t.tags.map((x) => [x.numero, x.estadoCobranza])]));
    expect(por).toEqual({ 'Ana Prueba': [['10000003', 'AVISAR']], 'José Muestra': [['10000004', 'SUSPENDER']] });
    const a = await e.api('caja.norte').get(`${V}/unidades/${(await e.api('caja.norte').post(`${V}/unidades`, { calleId: calleNorte, edificio: 'A', interior: '101' })).body.detalles.existente.id}`);
    expect(a.body.titulares[0]).toMatchObject({ nombre: 'María Ejemplo', tags: [expect.objectContaining({ numero: '10000001', estadoCobranza: 'MOROSO' }), expect.objectContaining({ numero: '10000002', estadoCobranza: 'SUSPENDER' })] });
    expect((await e.api('caja.sur').get(`${V}/unidades/${a.body.id}`)).status).toBe(404);
  });

  it('AC-102: caja.norte no puede cambiar la unidad de Ana; super.norte sí, y su TAG la sigue', async () => {
    const nueva = (await e.api('caja.norte').post(`${V}/unidades`, { calleId: calleNorte, edificio: 'Torre C', interior: '301' })).body;
    const ana = e.ids.titulares.ana;
    expect((await e.api('caja.norte').patch(`${V}/titulares/${ana}`, { unidadId: nueva.id })).status).toBe(403);
    const r = await e.api('super.norte').patch(`${V}/titulares/${ana}`, { unidadId: nueva.id, celular: '8710000002' }); // Ana tiene el teléfono provisional (REQ-14)
    expect(r.body.unidad).toEqual({ id: nueva.id, clave: 'UNO-C-301' });
    const unidad = await e.api('caja.norte').get(`${V}/unidades/${nueva.id}`);
    expect(unidad.body.titulares.map((t: { nombre: string; tags: { numero: string }[] }) => [t.nombre, t.tags.map((x) => x.numero)])).toEqual([['Ana Prueba', ['10000003']]]);
    // editar la clave de una unidad: solo A (spec 058, E4), sin repetir otra
    for (const u of ['caja.norte', 'super.norte']) expect([u, (await e.api(u).patch(`${V}/unidades/${nueva.id}`, { interior: '302' })).status]).toEqual([u, 403]);
    await e.api('admin.demo').put(`${V}/sesion/privada`, { privadaId: e.ids.privadas.norte }); // estaba en Demo Sur
    expect((await e.api('admin.demo').patch(`${V}/unidades/${nueva.id}`, { interior: '302' })).body.clave).toBe('UNO-C-302');
    // Q-43: el edificio no puede quedar vacío al editar, igual que en el alta; sin mandarlo, no se toca
    for (const edificio of ['', '   ']) {
      const vacio = await e.api('admin.demo').patch(`${V}/unidades/${nueva.id}`, { edificio });
      expect([vacio.status, vacio.body.campos?.[0]?.campo]).toEqual([400, 'edificio']);
    }
    expect((await e.api('super.norte').get(`${V}/unidades/${nueva.id}`)).body.clave).toBe('UNO-C-302');
    const choca = await e.api('admin.demo').patch(`${V}/unidades/${nueva.id}`, { edificio: 'Torre B', interior: '204' });
    expect([choca.status, choca.body.codigo]).toEqual([409, 'UNIDAD_DUPLICADA']);
  });

  describe('spec 004: baja y edición de calles', () => {
    const admin = () => e.api('admin.demo');
    const nombres = async () => (await e.api('caja.norte').get(`${V}/calles`)).body.map((c: { nombre: string }) => c.nombre);
    const bitacora = async (id: string) => (await admin().get(`${V}/bitacora?entidad=calle&entidadId=${id}`)).body.items;
    // AC-102 deja al administrador en Demo Sur; estas pruebas son de Demo Norte (donde cobra caja.norte).
    beforeAll(async () => {
      await admin().put(`${V}/sesion/privada`, { privadaId: e.ids.privadas.norte });
    });

    it('AC-1: una calle sin unidades se da de baja (200) y deja de listarse; repetir la baja es 404', async () => {
      const c = (await admin().post(`${V}/calles`, { nombre: 'Calle Efímera', claveCorta: 'EFI' })).body;
      expect(await nombres()).toContain('Calle Efímera');
      const r = await admin().post(`${V}/calles/${c.id}/baja`);
      expect([r.status, r.body]).toEqual([200, { id: c.id, nombre: 'Calle Efímera', claveCorta: 'EFI', unidades: 0 }]);
      expect(await nombres()).not.toContain('Calle Efímera');
      expect((await bitacora(c.id))[0]).toMatchObject({ accion: 'baja', antes: { estado: 'activa' }, despues: { estado: 'baja' } });
      const otra = await admin().post(`${V}/calles/${c.id}/baja`);
      expect([otra.status, otra.body.codigo]).toEqual([404, 'NO_ENCONTRADO']);
      expect((await admin().patch(`${V}/calles/${c.id}`, { nombre: 'Revivida' })).status).toBe(404);
    });

    it('AC-2: una calle con 1 unidad activa responde 409 CALLE_CON_UNIDADES con detalles.unidades = 1 y no cambia', async () => {
      const c = (await admin().post(`${V}/calles`, { nombre: 'Calle Ocupada', claveCorta: 'OCU' })).body;
      expect((await e.api('caja.norte').post(`${V}/unidades`, { calleId: c.id, edificio: 'A', interior: '1' })).status).toBe(201);
      const r = await admin().post(`${V}/calles/${c.id}/baja`);
      expect([r.status, r.body.codigo, r.body.detalles]).toEqual([409, 'CALLE_CON_UNIDADES', { unidades: 1 }]);
      expect(await nombres()).toContain('Calle Ocupada');
      expect((await bitacora(c.id)).map((x: { accion: string }) => x.accion)).toEqual(['crear']);
    });

    it('AC-3: el cajero y el supervisor reciben 403 en la baja y en la edición', async () => {
      for (const u of ['caja.norte', 'super.norte']) {
        expect([u, (await e.api(u).post(`${V}/calles/${calleNorte}/baja`)).status]).toEqual([u, 403]);
        expect([u, (await e.api(u).patch(`${V}/calles/${calleNorte}`, { nombre: 'X' })).status]).toEqual([u, 403]);
      }
      expect(await nombres()).toContain('Calle Uno');
    });

    it('AC-4: tras la baja el nombre se reutiliza y la calle en baja no recibe unidades (404)', async () => {
      const vieja = (await admin().post(`${V}/calles`, { nombre: 'Calle Reciclada', claveCorta: 'REC' })).body;
      expect((await admin().post(`${V}/calles/${vieja.id}/baja`)).status).toBe(200);
      const nueva = await admin().post(`${V}/calles`, { nombre: 'calle  reciclada', claveCorta: 'REC2' });
      expect(nueva.status).toBe(201);
      expect(nueva.body.id).not.toBe(vieja.id);
      expect((await admin().post(`${V}/calles`, { nombre: 'Calle Reciclada', claveCorta: 'REC3' })).body.codigo).toBe('CALLE_DUPLICADA'); // la activa sigue siendo única
      const r = await e.api('caja.norte').post(`${V}/unidades`, { calleId: vieja.id, edificio: 'A', interior: '1' });
      expect([r.status, r.body.codigo]).toEqual([404, 'NO_ENCONTRADO']);
      expect((await e.api('caja.norte').post(`${V}/unidades`, { calleId: nueva.body.id, edificio: 'A', interior: '1' })).body.clave).toBe('REC2-A-1');
    });

    it('AC-5: con unidades no cambia la clave corta (409); cambiar el nombre actualiza la búsqueda de sus unidades', async () => {
      const c = (await admin().post(`${V}/calles`, { nombre: 'Calle Antigua', claveCorta: 'ANT' })).body;
      // Sin unidades la clave corta sí cambia.
      expect((await admin().patch(`${V}/calles/${c.id}`, { claveCorta: 'ANX' })).body.claveCorta).toBe('ANX');
      const u = (await e.api('caja.norte').post(`${V}/unidades`, { calleId: c.id, edificio: 'Torre Q', interior: '7' })).body;
      expect(u.clave).toBe('ANX-Q-7');
      const clave = await admin().patch(`${V}/calles/${c.id}`, { claveCorta: 'ZZZ' });
      expect([clave.status, clave.body.codigo, clave.body.detalles]).toEqual([409, 'CALLE_CON_UNIDADES', { unidades: 1 }]);
      expect((await admin().patch(`${V}/calles/${c.id}`, { claveCorta: 'anx' })).status).toBe(200); // misma clave: no es cambio
      const unidadesDe = async (q: string) => (await e.api('caja.norte').get(`${V}/busqueda?q=${encodeURIComponent(q)}`)).body.resultados.filter((x: { tipo: string }) => x.tipo === 'unidad').map((x: { id: string }) => x.id);
      expect(await unidadesDe('antigua q 7')).toEqual([u.id]);
      const r = await admin().patch(`${V}/calles/${c.id}`, { nombre: 'Avenida Zafiro' });
      expect([r.status, r.body.nombre, r.body.claveCorta]).toEqual([200, 'Avenida Zafiro', 'ANX']);
      expect(await unidadesDe('zafiro q 7')).toEqual([u.id]);
      expect(await unidadesDe('antigua q 7')).toEqual([]);
      expect((await e.api('caja.norte').get(`${V}/unidades/${u.id}`)).body).toMatchObject({ clave: 'ANX-Q-7', calle: 'Avenida Zafiro' });
    });
  });

});
