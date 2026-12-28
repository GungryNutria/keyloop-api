import { Client } from 'pg';
import { escenarioHttp, conDesde } from './arnes';

/** Reposición activa (003: REQ-26, REQ-28; AC-19 en datos, AC-24, AC-26). Reemplaza a 001/D-1. */
describe('reposición de un TAG: el nuevo queda activo al confirmar (003, AC-24, AC-26)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  const V = '/api/v1';
  beforeAll(async () => {
    e = await escenarioHttp(['super.norte', 'caja.norte', 'admin.demo']);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
  });
  afterAll(async () => {
    await db.end();
    await e.cerrar();
  });

  const ficha = async (titular: string) => (await e.api('caja.norte').get(`${V}/titulares/${titular}`)).body;
  const por = (f: { tags: { numero: string }[] }, numero: string) => f.tags.find((t) => t.numero === numero) as unknown as Record<string, unknown> & { id: string };
  const cobrar = async (borrador: object, total: number, llave: string, usuario = 'caja.norte') =>
    e.api(usuario).post(`${V}/tickets`, await conDesde(e.api(usuario), { metodo: 'efectivo', totalEsperadoCentavos: total, ...borrador })).set('Idempotency-Key', llave);
  const repone = (tagAnteriorId: string, numeroNuevo: string) => ({ tagAnteriorId, numeroNuevo });
  const solicitudes = async () => (await e.api('super.norte').get(`${V}/solicitudes`)).body.items as { tipo: string }[];

  it('AC-24: caja.norte cobra la reposición de 10000002 por 10000777: el nuevo queda activo con el pagado hasta del anterior, el anterior CANCELADO y no hay solicitud', async () => {
    const borrador = { titularId: e.ids.titulares.maria, renglones: [], extras: { reposicion: [repone(e.ids.tags['norte:10000002'], '10000777')] } };
    const p = await e.api('caja.norte').post(`${V}/cobro/vista-previa`, { metodo: 'efectivo', ...borrador });
    expect([p.status, p.body.totalCentavos, p.body.renglones[0]]).toEqual([200, 15000, expect.objectContaining({ tipo: 'reposicion', numero: '10000777', importeCentavos: 15000 })]);
    expect((await ficha(e.ids.titulares.maria)).tags).toHaveLength(2); // la vista previa no escribe

    const r = await cobrar(borrador, 15000, 'repo-1');
    expect([r.status, r.body.folio, r.body.totalCentavos]).toEqual([201, 40249, 15000]);
    expect(r.body).not.toHaveProperty('reposicionPendiente');
    expect(r.body.tagsCreados).toEqual([{ tagId: expect.any(String), numero: '10000777', origen: 'reposicion', reemplazaA: { tagId: e.ids.tags['norte:10000002'], numero: '10000002' }, pagadoHasta: '2026-09' }]);

    const f = await ficha(e.ids.titulares.maria);
    expect(por(f, '10000777')).toMatchObject({ estadoAdmin: 'activo', pagadoHasta: '2026-09', estadoCobranza: 'SUSPENDER', reemplazaA: { id: e.ids.tags['norte:10000002'], numero: '10000002' }, motivoEstado: null, bajaEn: null });
    expect(por(f, '10000777').id).toBe(r.body.tagsCreados[0].tagId);
    expect(por(f, '10000002')).toMatchObject({ estadoAdmin: 'cancelado', motivoEstado: 'reposición', bajaEn: expect.any(String), reemplazadoPor: { id: r.body.tagsCreados[0].tagId, numero: '10000777' } });
    expect(por(f, '10000001')).toMatchObject({ estadoAdmin: 'activo' }); // el otro TAG de María no se toca

    // Sin aprobación: ninguna solicitud (AC-24, AC-26)
    expect(await solicitudes()).toEqual([]);
    expect(JSON.stringify((await e.api('super.norte').get(`${V}/solicitudes?estado=pendiente`)).body)).not.toContain('activacion_reposicion');

    // Bitácora: el nuevo se crea activo y el anterior se cancela por reposición
    const nuevo = await e.api('super.norte').get(`${V}/tags/${por(f, '10000777').id}/historial`);
    expect(nuevo.body[0]).toMatchObject({ accion: 'crear', despues: { numero: '10000777', estadoAdmin: 'activo', reponeA: '10000002' } });
    const anterior = await e.api('super.norte').get(`${V}/tags/${e.ids.tags['norte:10000002']}/historial`);
    expect(anterior.body[0]).toMatchObject({ accion: 'reponer', motivo: 'reposición', usuarioId: e.ids.usuarios['caja.norte'], antes: { estadoAdmin: 'activo' }, despues: { estadoAdmin: 'cancelado', reemplazadoPor: '10000777' } });

    // El TAG nuevo se cobra por mensualidad como cualquier TAG activo; el cancelado ya no entra a la propuesta
    const propuesta = (await e.api('caja.norte').get(`${V}/cobro/propuesta?titularId=${e.ids.titulares.maria}`)).body;
    expect(propuesta.renglones.map((x: { numero: string }) => x.numero)).toContain('10000777');
    expect(propuesta.renglones.map((x: { numero: string }) => x.numero)).not.toContain('10000002');
    expect(propuesta.avisos).toEqual([expect.objectContaining({ numero: '10000002', motivo: 'CANCELADO' })]);
  });

  it('un número repetido, de otro titular o mal formado se rechaza y no consume folio ni crea nada', async () => {
    const con = (numeroNuevo: string, tagAnteriorId = e.ids.tags['norte:10000001'], titularId = e.ids.titulares.maria) => ({ titularId, renglones: [], extras: { reposicion: [repone(tagAnteriorId, numeroNuevo)] } });
    expect((await cobrar(con('10000003'), 15000, 'repo-2')).body.codigo).toBe('TAG_DUPLICADO');
    expect((await cobrar(con('1000'), 15000, 'repo-3')).status).toBe(400);
    const ajeno = await cobrar(con('10000012', e.ids.tags['norte:10000003']), 15000, 'repo-4');
    expect([ajeno.status, ajeno.body.codigo]).toEqual([422, 'TITULARES_DISTINTOS']);
    // Un TAG cancelado no se repone
    const cancelado = await cobrar(con('10000012', e.ids.tags['norte:10000002']), 15000, 'repo-4b');
    expect([cancelado.status, cancelado.body.codigo]).toEqual([422, 'TAG_NO_COBRABLE']);

    // El mismo número dos veces en el ticket se rechaza (003/REQ-24)
    const dos = await cobrar({ titularId: e.ids.titulares.maria, renglones: [], extras: { reposicion: [repone(e.ids.tags['norte:10000001'], '10000013'), repone(e.ids.tags['norte:10000002'], '10000013')] } }, 30000, 'repo-5');
    expect([dos.status, dos.body.campos]).toEqual([400, [{ campo: 'extras.reposicion.1.numeroNuevo', codigo: 'duplicado', mensaje: 'Este número ya está en este ticket' }]]);
    // ... y un TAG no se repone dos veces en el mismo ticket
    const mismo = await cobrar({ titularId: e.ids.titulares.maria, renglones: [], extras: { reposicion: [repone(e.ids.tags['norte:10000001'], '10000013'), repone(e.ids.tags['norte:10000001'], '10000014')] } }, 30000, 'repo-5b');
    expect([mismo.status, mismo.body.campos[0]]).toEqual([400, expect.objectContaining({ campo: 'extras.reposicion.1.tagAnteriorId', codigo: 'duplicado' })]);
    // ... ni una reposición repite el número de un TAG nuevo del mismo ticket
    const cruzado = await cobrar({
      titularId: e.ids.titulares.maria, alta: { tags: [{ numero: '10000015' }] }, renglones: [{ tagIndiceAlta: 0, esquema: 'mensual', meses: 1 }],
      extras: { nuevoTag: 1, reposicion: [repone(e.ids.tags['norte:10000001'], '10000015')] },
    }, 44000, 'repo-5c');
    expect([cruzado.status, cruzado.body.campos[0]]).toEqual([400, expect.objectContaining({ campo: 'extras.reposicion.0.numeroNuevo', codigo: 'duplicado' })]);
    expect((await ficha(e.ids.titulares.maria)).tags).toHaveLength(3); // 10000001, 10000002 y 10000777: nada nuevo
  });

  it('reponer y cobrar un mes en el mismo ticket: el TAG nuevo hereda el pagado hasta final (nov -> dic), el vehículo y la unidad del anterior', async () => {
    const anterior = e.ids.tags['norte:10000001'];
    const antes = por(await ficha(e.ids.titulares.maria), '10000001') as { vehiculo?: unknown };
    const r = await cobrar({ titularId: e.ids.titulares.maria, renglones: [{ tagId: anterior, esquema: 'mensual', meses: 1 }], extras: { reposicion: [repone(anterior, '10000781')] } }, 24000, 'repo-mes');
    expect([r.status, r.body.folio]).toEqual([201, 40250]); // los rechazos de arriba no gastaron folios
    expect(r.body.tagsCreados).toEqual([expect.objectContaining({ numero: '10000781', origen: 'reposicion', pagadoHasta: '2026-12' })]);
    const f = await ficha(e.ids.titulares.maria);
    expect(por(f, '10000781')).toMatchObject({ estadoAdmin: 'activo', pagadoHasta: '2026-12', vehiculo: antes.vehiculo, reemplazaA: { numero: '10000001' } });
    expect(por(f, '10000001')).toMatchObject({ estadoAdmin: 'cancelado', pagadoHasta: '2026-12', motivoEstado: 'reposición' });
    expect(await solicitudes()).toEqual([]);
  });

  it('spec 042 (sustituye al AC-81): la reposición de una visita programada va en $0; el TAG nuevo hereda que no se cobra y queda activo', async () => {
    const r = await cobrar({ titularId: e.ids.titulares.visita, renglones: [], extras: { reposicion: [repone(e.ids.tags['norte:10000040'], '10000049')] } }, 0, 'repo-visita');
    expect([r.status, r.body.totalCentavos]).toEqual([201, 0]);
    expect(por(await ficha(e.ids.titulares.visita), '10000049')).toMatchObject({ sinCobro: true, estadoAdmin: 'activo' });
  });

  it('dos reposiciones de TAGs distintos en un ticket cobran $300.00 y dejan los dos nuevos activos, sin solicitudes', async () => {
    const f = await ficha(e.ids.titulares.maria);
    const r = await cobrar({ titularId: e.ids.titulares.maria, renglones: [], extras: { reposicion: [repone(por(f, '10000777').id, '10000791'), repone(por(f, '10000781').id, '10000792')] } }, 30000, 'repo-dos', 'admin.demo');
    expect(r.status).toBe(201);
    expect(r.body.tagsCreados.map((x: { numero: string }) => x.numero).sort()).toEqual(['10000791', '10000792']);
    const despues = await ficha(e.ids.titulares.maria);
    expect([por(despues, '10000791').estadoAdmin, por(despues, '10000792').estadoAdmin, por(despues, '10000777').estadoAdmin, por(despues, '10000781').estadoAdmin]).toEqual(['activo', 'activo', 'cancelado', 'cancelado']);
    expect(await solicitudes()).toEqual([]);
  });

  it('el renglón guarda el estado anterior para anular y los TAGs creados quedan ligados al ticket; un TAG ya no puede quedar sacado (spec 017, D-8)', async () => {
    const sacar = await e.api('super.norte').post(`${V}/tags/${e.ids.tags['norte:10000010']}/estado`, { accion: 'sacar', motivo: 'Se lo llevó el vehículo' });
    expect([sacar.status, sacar.body.codigo]).toEqual([400, 'VALIDACION']);
    await expect(db.query("UPDATE tags SET estado_admin = 'sacado' WHERE id = $1", [e.ids.tags['norte:10000010']])).rejects.toMatchObject({ code: '23514', constraint: 'tags_estado_admin_ck' });
    const r = await cobrar({ titularId: e.ids.titulares.jardines, renglones: [], extras: { reposicion: [repone(e.ids.tags['norte:10000010'], '10000021')] } }, 15000, 'repo-sacado', 'super.norte');
    expect(r.status).toBe(201);
    const renglon = (await db.query("SELECT tag_id, estado_admin_anterior FROM ticket_renglones WHERE ticket_id = $1 AND tipo = 'reposicion'", [r.body.id])).rows;
    expect(renglon).toEqual([{ tag_id: r.body.tagsCreados[0].tagId, estado_admin_anterior: 'activo' }]);
    expect((await db.query('SELECT numero FROM tags WHERE creado_por_ticket_id = $1', [r.body.id])).rows).toEqual([{ numero: '10000021' }]);
    expect(por(await ficha(e.ids.titulares.jardines), '10000010')).toMatchObject({ estadoAdmin: 'cancelado', motivoEstado: 'reposición' });
  });

  it('AC-26: la matriz deja reponer a los tres roles y ningún flujo nuevo crea PENDIENTE DE ACTIVAR', async () => {
    // Un cajero y un administrador ya repusieron arriba; en la base solo queda el pendiente de legado, si lo hubiera (aquí, ninguno).
    expect((await db.query("SELECT count(*)::int AS n FROM tags WHERE estado_admin = 'pendiente_activar'")).rows[0].n).toBe(0);
    expect((await db.query("SELECT count(*)::int AS n FROM solicitudes WHERE tipo = 'activacion_reposicion'")).rows[0].n).toBe(0);
  });
});
