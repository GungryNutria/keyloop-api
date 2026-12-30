import { Client } from 'pg';
import { escenarioHttp, esperarBloqueo } from './arnes';

/** Spec 041, I3: inventario, estados, bloques y disponibilidad. Hoy 2026-12-05; la semilla registra el bloque 10000001 a 10001000. */
const V = '/api/v1';
let serie = 0;
/** SCRUM-84: dentro de la privada un celular lo usa un solo titular activo. */
const cel = () => `87128${String(++serie).padStart(5, '0')}`;

describe('inventario de TAGs (spec 041, I3)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  let llave = 0;
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte']);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
    // Solo el bloque de la semilla: sin los rangos que `global-setup` registra para las demás pruebas.
    await db.query("DELETE FROM inventario_tags WHERE bloque_id IN (SELECT id FROM inventario_bloques WHERE idempotency_key LIKE 'pruebas-%')");
    await db.query("DELETE FROM inventario_bloques WHERE idempotency_key LIKE 'pruebas-%'");
  });
  afterAll(async () => {
    await db.end();
    await e.cerrar();
  });

  type Resp = { status: number; body: Record<string, unknown> & { codigo?: string } };
  const sup = () => e.api('super.norte');
  const ver = async (numero: string) => (await sup().get(`${V}/inventario/tags/${numero}`)).body;
  const cambiar = (numero: string, accion: string, motivo?: string) => sup().post(`${V}/inventario/tags/${numero}/estado`, { accion, ...(motivo ? { motivo } : {}) });
  const visita = async (nombre: string, numero: string) => {
    const r = await e.api('caja.norte').post(`${V}/titulares`, { tipo: 'visita_programada', nombre, celular: cel(), tags: [{ numero }] });
    expect([r.status, r.body.codigo]).toEqual([201, undefined]);
    return { titularId: r.body.id as string, tagId: r.body.tags[0].id as string };
  };
  const cancelar = async (tagId: string, motivo: string) => expect((await sup().post(`${V}/tags/${tagId}/estado`, { accion: 'cancelar', motivo })).status).toBe(200);
  const reactivar = (tagId: string) => sup().post(`${V}/tags/${tagId}/estado`, { accion: 'reactivar', motivo: 'volvió' });
  const agregar = (primero: string, cantidad: number, nuevosEsperados: number, key = `bl-${++llave}`) => sup().post(`${V}/inventario/bloques`, { primero, cantidad, nuevosEsperados }).set('Idempotency-Key', key);
  const revisar = (primero: string, cantidad: number) => sup().post(`${V}/inventario/bloques/vista-previa`, { primero, cantidad });
  const forma = (r: Resp) => [r.status, r.body.codigo];

  it('la lista: totales de la privada, filtro por estado, búsqueda por los últimos dígitos y páginas en orden de número; solo supervisor y administrador', async () => {
    const todo = (await sup().get(`${V}/inventario/tags`)).body;
    expect(todo.totales).toEqual({ todos: 1000, libres: 992, enUso: 8, noDevueltos: 0, bloqueados: 0 });
    expect([todo.cantidad, todo.items.length, todo.items[0]]).toEqual([1000, 50, { numero: '10000001', estado: 'en_uso', motivoBloqueo: null, persona: { titularId: e.ids.titulares.maria, nombre: 'María Ejemplo' }, desde: expect.any(String) }]);
    const enUso = (await sup().get(`${V}/inventario/tags?estado=en_uso&tamano=3&pagina=2`)).body;
    expect([enUso.cantidad, enUso.items.map((x: { numero: string }) => x.numero), enUso.totales]).toEqual([8, ['10000004', '10000010', '10000020'], todo.totales]);
    expect((await sup().get(`${V}/inventario/tags?q=0010`)).body.items.map((x: { numero: string; persona: unknown }) => x.numero)).toEqual(['10000010']);
    for (const q of ['q=123', 'q=12a4', 'q=123456789', 'estado=retirado']) expect([q, (await sup().get(`${V}/inventario/tags?${q}`)).status]).toEqual([q, 400]);
    for (const [m, u] of [['get', 'tags'], ['get', 'tags/10000001'], ['get', 'bloques'], ['post', 'bloques/vista-previa'], ['post', 'bloques'], ['post', 'tags/10000900/estado']] as const) {
      const r = m === 'get' ? await e.api('caja.norte').get(`${V}/inventario/${u}`) : await e.api('caja.norte').post(`${V}/inventario/${u}`, {});
      expect([u, r.status, r.body.codigo]).toEqual([u, 403, 'SIN_PERMISO']);
    }
    expect((await sup().get(`${V}/inventario/tags/82000000`)).status).toBe(404);
  });

  it('en uso → cancelado → devuelto → de otra persona: el detalle dice quién lo ha tenido y cómo terminó; un TAG en uso no se toca', async () => {
    const a = await visita('Laura Muestra', '10000501');
    for (const accion of ['devolver', 'bloquear', 'desbloquear', 'no_devuelto']) expect([accion, ...forma(await cambiar('10000501', accion, 'perdido'))]).toEqual([accion, 422, 'TAG_EN_USO']);
    expect((await ver('10000501')).acciones).toEqual([]);
    await cancelar(a.tagId, 'vendió el auto');
    expect(await ver('10000501')).toMatchObject({ estado: 'no_devuelto', persona: { nombre: 'Laura Muestra' }, acciones: ['devolver', 'bloquear'], cambio: null, asignaciones: [{ nombre: 'Laura Muestra', fin: 'CANCELADO', motivo: 'vendió el auto', hasta: expect.any(String) }] });
    const r = await cambiar('10000501', 'devolver');
    expect([r.status, r.body]).toEqual([200, expect.objectContaining({ estado: 'libre', persona: null, acciones: ['no_devuelto', 'bloquear'], cambio: { nombre: 'super.norte', en: expect.any(String) } })]);
    expect(r.body.asignaciones).toEqual([expect.objectContaining({ fin: 'DEVUELTO' })]);
    expect(forma(await cambiar('10000501', 'devolver'))).toEqual([422, 'TRANSICION_INVALIDA']); // doble clic
    await visita('José Segundo', '10000501');
    expect(await ver('10000501')).toMatchObject({
      estado: 'en_uso', cambio: null, acciones: [], asignaciones: [{ nombre: 'José Segundo', fin: 'LO_TIENE', hasta: null, motivo: null }, { nombre: 'Laura Muestra', fin: 'DEVUELTO' }],
    });
    const bitacora = (await sup().get(`${V}/bitacora?entidad=inventario_tag`)).body.items;
    expect(bitacora[0]).toMatchObject({ accion: 'devolver', antes: { numero: '10000501', estado: 'no_devuelto' }, despues: { numero: '10000501', estado: 'libre' } });
  });

  it('bloquear con motivo y quitar el bloqueo: queda Libre aunque antes estuviera no devuelto, y la ficha de la persona lo sigue mostrando no reactivable', async () => {
    const t = await visita('Pedro Prueba', '10000502');
    await cancelar(t.tagId, 'se perdió');
    expect(forma(await cambiar('10000502', 'bloquear'))).toEqual([422, 'MOTIVO_REQUERIDO']);
    expect((await cambiar('10000502', 'bloquear', 'otro')).status).toBe(400);
    const b = (await cambiar('10000502', 'bloquear', 'danado')).body;
    expect(b).toMatchObject({ estado: 'bloqueado', motivoBloqueo: 'danado', persona: null, acciones: ['desbloquear'], cambio: { nombre: 'super.norte' }, asignaciones: [{ nombre: 'Pedro Prueba', fin: 'CANCELADO', motivo: 'se perdió' }] });
    const ficha = async () => (await sup().get(`${V}/titulares/${t.titularId}`)).body.tags;
    expect(await ficha()).toEqual([expect.objectContaining({ id: t.tagId, estadoAdmin: 'cancelado', noReactivable: 'REASIGNADO' })]);
    expect(forma(await reactivar(t.tagId))).toEqual([409, 'TAG_REASIGNADO']);
    expect(forma(await cambiar('10000502', 'no_devuelto'))).toEqual([422, 'TRANSICION_INVALIDA']);
    expect((await cambiar('10000502', 'desbloquear')).body).toMatchObject({ estado: 'libre', motivoBloqueo: null, acciones: ['no_devuelto', 'bloquear'] });
    // Uno que nunca se ha entregado también se bloquea y se desbloquea; no tiene con quién regresar.
    expect((await cambiar('10000503', 'bloquear', 'perdido')).body).toMatchObject({ estado: 'bloqueado', asignaciones: [] });
    expect((await cambiar('10000503', 'desbloquear')).body).toMatchObject({ estado: 'libre', acciones: ['bloquear'] });
    expect(forma(await cambiar('10000503', 'no_devuelto'))).toEqual([422, 'TRANSICION_INVALIDA']);
  });

  it('marcado devuelto (o bloqueado) por error: `no_devuelto` lo regresa con quien lo tuvo, todo queda en la bitácora y se puede reactivar', async () => {
    const t = await visita('Rosa Error', '10000504');
    await cancelar(t.tagId, 'se fue de viaje');
    await cambiar('10000504', 'devolver');
    expect((await cambiar('10000504', 'no_devuelto')).body).toMatchObject({ estado: 'no_devuelto', persona: { titularId: t.titularId }, acciones: ['devolver', 'bloquear'], asignaciones: [{ fin: 'CANCELADO', motivo: 'se fue de viaje' }] });
    // Lo mismo tras un bloqueo por error: primero se quita.
    await cambiar('10000504', 'bloquear', 'perdido');
    await cambiar('10000504', 'desbloquear');
    expect((await cambiar('10000504', 'no_devuelto')).body.estado).toBe('no_devuelto');
    const acciones = (await sup().get(`${V}/bitacora?entidad=inventario_tag`)).body.items.filter((b: { despues: { numero: string } }) => b.despues.numero === '10000504').map((b: { accion: string }) => b.accion);
    expect(acciones).toEqual(['no_devuelto', 'desbloquear', 'bloquear', 'no_devuelto', 'devolver']);
    const frases = (await sup().get(`${V}/titulares/${t.titularId}/historial?tamano=200`)).body.items.map((x: { frase: string }) => x.frase);
    expect(frases.slice(0, 4)).toEqual(['TAG 10000504: no estaba devuelto, se corrigió', 'TAG 10000504: bloqueado (perdido)', 'TAG 10000504: no estaba devuelto, se corrigió', 'TAG 10000504: devuelto']);
    expect((await reactivar(t.tagId)).body).toMatchObject({ estadoAdmin: 'activo', noReactivable: null });
    expect((await ver('10000504')).estado).toBe('en_uso');
    // Si ya lo recibió otra persona no hay vuelta.
    await cancelar(t.tagId, 'x');
    await cambiar('10000504', 'devolver');
    await visita('Otra Rosa', '10000504');
    expect(forma(await cambiar('10000504', 'no_devuelto'))).toEqual([422, 'TAG_EN_USO']);
  });

  it('marcar devuelto a la vez que otra persona reactiva el TAG: una gana y no queda activo y libre', async () => {
    const t = await visita('Ida Vuelta', '10000505');
    await cancelar(t.tagId, 'x');
    await db.query('BEGIN');
    let enCurso: Promise<Resp>[] = [];
    try {
      await db.query('SELECT 1 FROM tags WHERE id = $1 FOR UPDATE', [t.tagId]);
      enCurso = [cambiar('10000505', 'devolver'), reactivar(t.tagId)].map((x) => Promise.resolve(x));
      await esperarBloqueo(db, 2);
    } finally {
      await db.query('COMMIT');
    }
    const [dev, rea] = await Promise.all(enCurso);
    const final = (await db.query("SELECT g.estado_admin AS estado, g.asignacion_actual AS actual, i.estado AS inventario FROM tags g JOIN inventario_tags i ON i.privada_id = g.privada_id AND i.numero = g.numero WHERE g.id = $1", [t.tagId])).rows[0];
    expect([[dev.status, rea.status], final]).toEqual(dev.status === 200
      ? [[200, 409], { estado: 'cancelado', actual: false, inventario: 'libre' }]
      : [[422, 200], { estado: 'activo', actual: true, inventario: 'entregado' }]);
  });

  it('bloque: vista previa, alta, siguiente número, traslape, repetido, topes y rango', async () => {
    expect((await sup().get(`${V}/inventario/bloques`)).body).toMatchObject({ siguienteNumero: '10001001', items: [{ primero: '10000001', ultimo: '10001000', agregados: 992 }] });
    const v = await revisar('10000991', 60);
    expect([v.status, v.body]).toEqual([200, { primero: '10000991', ultimo: '10001050', cantidad: 60, nuevos: 50, enUsoSinRegistrar: 0, yaRegistrados: 10, numerosRegistrados: ['10000991', '10000992', '10000993', '10000994', '10000995', '10000996', '10000997', '10000998', '10000999', '10001000'] }]);
    const r = await agregar('10000991', 60, 50);
    expect([r.status, r.body]).toEqual([201, { id: expect.any(String), primero: '10000991', ultimo: '10001050', agregados: 50, en: expect.any(String), por: { id: e.ids.usuarios['super.norte'], nombre: 'super.norte' }, porQuitar: 50, quitados: 0, seQuedan: 0, deshechoEn: null }]);
    expect((await sup().get(`${V}/inventario/bloques`)).body).toMatchObject({ siguienteNumero: '10001051', items: [{ id: r.body.id }, { primero: '10000001' }] });
    expect([forma(await revisar('10001001', 50)), forma(await agregar('10001001', 50, 50))]).toEqual([[422, 'BLOQUE_SIN_NUEVOS'], [422, 'BLOQUE_SIN_NUEVOS']]);
    expect([forma(await agregar('83000001', 1001, 1000)), forma(await revisar('83000001', 0)), forma(await revisar('8300001', 5))]).toEqual([[400, 'VALIDACION'], [400, 'VALIDACION'], [400, 'VALIDACION']]);
    expect(forma(await revisar('99999990', 11))).toEqual([422, 'BLOQUE_FUERA_DE_RANGO']);
    expect(forma(await sup().post(`${V}/inventario/bloques`, { primero: '83000001', cantidad: 5, nuevosEsperados: 5 }))).toEqual([400, 'VALIDACION']); // sin llave
    const mil = await agregar('83000001', 1000, 1000);
    expect([mil.status, mil.body.agregados, mil.body.ultimo]).toEqual([201, 1000, '83001000']);
    expect((await ver('83001000')).estado).toBe('libre');
  });

  it('bloque: doble envío a la vez con la misma llave agrega uno; dos traslapados a la vez, el segundo recibe 409 BLOQUE_CAMBIO sin agregar nada', async () => {
    const doble = await Promise.all([agregar('84000001', 100, 100, 'bl-doble'), agregar('84000001', 100, 100, 'bl-doble')]);
    expect(doble.map((x) => x.status)).toEqual([201, 201]);
    expect(doble[0].body.id).toBe(doble[1].body.id);
    const cuantos = async (de: string, a: string) => (await db.query('SELECT count(*)::int AS n FROM inventario_tags WHERE numero BETWEEN $1 AND $2', [de, a])).rows[0].n;
    expect(await cuantos('84000001', '84000100')).toBe(100);
    const r = await Promise.all([agregar('84000201', 100, 100), agregar('84000251', 100, 100)]);
    expect(r.map(forma).sort()).toEqual([[201, undefined], [409, 'BLOQUE_CAMBIO']]);
    expect((r.find((x) => x.status === 409)?.body.detalles as object)).toEqual({ nuevos: 50, nuevosEsperados: 100 });
    expect(await cuantos('84000201', '84000400')).toBe(100);
  });

  it('deshacer: se quitan los libres nunca entregados y se quedan los vendidos, los devueltos y los bloqueados; se pueden volver a agregar', async () => {
    const b = (await agregar('85000001', 10, 10)).body.id as string;
    await visita('Comprador', '85000003');
    await cancelar((await visita('Devuelve', '85000004')).tagId, 'x');
    await cambiar('85000004', 'devolver'); // libre, pero ya se entregó alguna vez
    await cambiar('85000005', 'bloquear', 'danado');
    expect((await sup().get(`${V}/inventario/bloques`)).body.items[0]).toMatchObject({ id: b, porQuitar: 7, seQuedan: 3, deshechoEn: null });
    const r = await sup().post(`${V}/inventario/bloques/${b}/deshacer`);
    expect([r.status, r.body]).toEqual([200, { id: b, quitados: 7, seQuedaron: 3 }]);
    expect((await sup().get(`${V}/inventario/bloques`)).body.items[0]).toMatchObject({ id: b, porQuitar: 0, quitados: 7, seQuedan: 3, deshechoEn: expect.any(String) });
    expect(forma(await sup().post(`${V}/inventario/bloques/${b}/deshacer`))).toEqual([409, 'BLOQUE_SIN_LIBRES']);
    expect((await sup().get(`${V}/inventario/tags/85000001`)).status).toBe(404);
    expect((await e.api('caja.norte').get(`${V}/tags/disponibilidad?numero=85000001`)).body.estado).toBe('NO_REGISTRADO');
    expect((await sup().get(`${V}/inventario/tags?q=85000003`)).body.items[0].estado).toBe('en_uso');
    expect((await revisar('85000001', 10)).body).toMatchObject({ nuevos: 7, numerosRegistrados: ['85000003', '85000004', '85000005'] });
    expect((await agregar('85000001', 10, 7)).body).toMatchObject({ agregados: 7, porQuitar: 7 });
    expect((await sup().post(`${V}/inventario/bloques/00000000-0000-4000-8000-000000000001/deshacer`)).status).toBe(404);
  });

  it('deshacer mientras la caja vende uno del bloque: el vendido se queda', async () => {
    const b = (await agregar('86000001', 3, 3)).body.id as string;
    await db.query('BEGIN');
    let enCurso: Promise<Resp>[] = [];
    try {
      await db.query("SELECT 1 FROM inventario_tags WHERE numero = '86000002' FOR UPDATE");
      const venta = Promise.resolve(e.api('caja.norte').post(`${V}/titulares`, { tipo: 'visita_programada', nombre: 'Justo Ahora', celular: cel(), tags: [{ numero: '86000002' }] }));
      await esperarBloqueo(db, 1);
      enCurso = [venta, Promise.resolve(sup().post(`${V}/inventario/bloques/${b}/deshacer`))];
      await esperarBloqueo(db, 2);
    } finally {
      await db.query('COMMIT');
    }
    const [venta, deshacer] = await Promise.all(enCurso);
    expect([venta.status, deshacer.status, deshacer.body.quitados]).toEqual([201, 200, 2]);
    expect((await ver('86000002')).estado).toBe('en_uso');
  });

  it('un número que alguien tiene y no está en el inventario (lo vendió la versión anterior durante el despliegue) no nace libre: queda en uso', async () => {
    await db.query("INSERT INTO tags (empresa_id, privada_id, numero, titular_id) SELECT empresa_id, privada_id, '87000002', id FROM titulares WHERE id = $1", [e.ids.titulares.maria]);
    expect((await e.api('caja.norte').get(`${V}/tags/disponibilidad?numero=87000002`)).body).toMatchObject({ disponible: false, estado: 'EN_USO' });
    expect((await revisar('87000001', 3)).body).toMatchObject({ nuevos: 2, enUsoSinRegistrar: 1, yaRegistrados: 0, numerosRegistrados: [] });
    expect((await agregar('87000001', 3, 2)).body.agregados).toBe(2);
    expect(await ver('87000002')).toMatchObject({ estado: 'en_uso', persona: { nombre: 'María Ejemplo' } });
    // También si es el único del bloque; y no mueve el número propuesto.
    const siguiente = (await sup().get(`${V}/inventario/bloques`)).body.siguienteNumero;
    await db.query("INSERT INTO tags (empresa_id, privada_id, numero, titular_id) SELECT empresa_id, privada_id, '87000010', id FROM titulares WHERE id = $1", [e.ids.titulares.maria]);
    expect((await revisar('87000010', 1)).body).toMatchObject({ nuevos: 0, enUsoSinRegistrar: 1 });
    const solo = await agregar('87000010', 1, 0);
    expect([solo.status, solo.body.agregados, solo.body.porQuitar, solo.body.seQuedan]).toEqual([201, 0, 0, 0]);
    expect(await ver('87000010')).toMatchObject({ estado: 'en_uso', persona: { nombre: 'María Ejemplo' } });
    expect(forma(await agregar('87000010', 1, 0))).toEqual([422, 'BLOQUE_SIN_NUEVOS']);
    expect((await sup().get(`${V}/inventario/bloques`)).body.siguienteNumero).toBe(siguiente);
  });

  it('disponibilidad: los tres roles, los cinco estados y su mensaje; con el ticket anulado, el TAG que canceló su anulación sí se puede usar', async () => {
    const de = async (numero: string, u = 'caja.norte', q = '') => (await e.api(u).get(`${V}/tags/disponibilidad?numero=${numero}${q}`)).body;
    const libre = { numero: '10000510', disponible: true, estado: 'LIBRE', persona: null, motivoBloqueo: null, mensaje: null };
    for (const u of ['caja.norte', 'super.norte', 'admin.demo']) expect(await de('10000510', u)).toEqual(libre);
    expect(await de('10000001')).toEqual({ numero: '10000001', disponible: false, estado: 'EN_USO', persona: { titularId: e.ids.titulares.maria, nombre: 'María Ejemplo' }, motivoBloqueo: null, mensaje: 'El TAG 10000001 ya existe y es de María Ejemplo.' });
    await cambiar('10000511', 'bloquear', 'danado');
    expect(await de('10000511')).toMatchObject({ estado: 'BLOQUEADO', motivoBloqueo: 'danado', mensaje: 'El TAG 10000511 está bloqueado (dañado). Usa otro.' });
    expect([(await de('88000001')).mensaje, (await de('88000001', 'super.norte')).mensaje]).toEqual(['El TAG 88000001 no está en el inventario. Pide a un supervisor que lo agregue.', 'El TAG 88000001 no está en el inventario. Agrégalo en Inventario.']);
    expect((await e.api('caja.norte').get(`${V}/tags/disponibilidad?numero=123`)).status).toBe(400);

    const t = await e.api('caja.norte').post(`${V}/tickets`, { metodo: 'efectivo', totalEsperadoCentavos: 29_000, titularId: e.ids.titulares.ana, alta: { tags: [{ numero: '10000512' }] }, renglones: [{ tagIndiceAlta: 0, esquema: 'mensual', meses: 1 }], extras: { nuevoTag: 1 } }).set('Idempotency-Key', 'disp-1');
    expect(t.status).toBe(201);
    expect((await e.api('admin.demo').post(`${V}/tickets/${t.body.id}/solicitar-anulacion`, { motivo: 'x', devolucion: { montoCentavos: 0 } })).body.estado).toBe('aprobada');
    expect(await de('10000512')).toMatchObject({ disponible: false, estado: 'NO_DEVUELTO', persona: { nombre: 'Ana Prueba' }, mensaje: 'El TAG 10000512 lo tuvo Ana Prueba y no está marcado como devuelto. Si ya lo tienes, avisa a un supervisor.' });
    expect(await de('10000512', 'caja.norte', `&sustituyeTicketId=${t.body.id}`)).toMatchObject({ disponible: true, mensaje: null });
  });
});
