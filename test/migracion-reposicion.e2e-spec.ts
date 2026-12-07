import { INestApplication } from '@nestjs/common';
import { Client } from 'pg';
import { sembrarF1R } from '../src/db/semillas-f1r';
import { ReposicionActiva1795734300000 } from '../src/db/migraciones/1795734300000-reposicion-activa';
import { appHttp, baseAislada, crearDs, entrar, idsF1 } from './arnes';

/** AC-28 (REQ-30): lo que ya estaba PENDIENTE DE ACTIVAR se queda como está y se resuelve a mano; la migración no mueve datos. */
describe('migración reposicion-activa: los pendientes de antes se quedan como están (003, AC-28, REQ-30)', () => {
  const ids = idsF1();
  const V = '/api/v1';
  let base: Awaited<ReturnType<typeof baseAislada>>;
  let app: INestApplication;
  let db: Client;
  let solicitudId: string;
  let super_: Awaited<ReturnType<typeof entrar>>['api'];
  let caja: Awaited<ReturnType<typeof entrar>>['api'];

  beforeAll(async () => {
    base = await baseAislada();
    const ds = crearDs(base.urlApp, 2);
    await ds.initialize();
    await sembrarF1R(ds); // 10000006 de María en PENDIENTE DE ACTIVAR
    await ds.destroy();
    db = new Client({ connectionString: base.urlAdmin });
    await db.connect();
    // El estado "antes" de F1-I: 10000006 es la reposición de 10000002 y tiene su solicitud de activación pendiente.
    const tag = async (n: string) => (await db.query('SELECT id FROM tags WHERE numero = $1 AND privada_id = $2', [n, ids.privadas.norte])).rows[0].id as string;
    await db.query('UPDATE tags SET repone_a_tag_id = $1 WHERE id = $2', [await tag('10000002'), await tag('10000006')]);
    solicitudId = (await db.query(
      `INSERT INTO solicitudes (empresa_id, privada_id, tipo, estado, tag_id, motivo, solicitada_por, registro_dinero_por)
       VALUES ($1, $2, 'activacion_reposicion', 'pendiente', $3, 'Reposición del TAG 10000002', $4, $4) RETURNING id`,
      [ids.empresas.innovaccess, ids.privadas.norte, await tag('10000006'), ids.usuarios['caja.norte']],
    )).rows[0].id as string;

    // Se aplica la migración sobre esa base: baja y sube, con los datos puestos.
    const owner = crearDs(base.urlOwner, 1);
    await owner.initialize();
    const qr = owner.createQueryRunner();
    await qr.connect();
    try {
      await new ReposicionActiva1795734300000().down(qr);
      await new ReposicionActiva1795734300000().up(qr);
    } finally {
      await qr.release();
      await owner.destroy();
    }

    app = await appHttp(base.urlApp);
    super_ = (await entrar(app, 'super.norte')).api;
    caja = (await entrar(app, 'caja.norte')).api;
    for (const a of [super_, caja]) await a.put(`${V}/sesion/privada`, { privadaId: ids.privadas.norte });
  });
  afterAll(async () => {
    await app.close();
    await db.end();
    await base.destruir();
  });

  const estados = async () => Object.fromEntries((await db.query("SELECT numero, estado_admin FROM tags WHERE privada_id = $1 AND numero IN ('10000002', '10000006')", [ids.privadas.norte])).rows.map((r: { numero: string; estado_admin: string }) => [r.numero, r.estado_admin]));

  it('después de migrar, 10000006 sigue pendiente (con su solicitud) y fuera de la carga, y 10000002 sigue activo', async () => {
    expect(await estados()).toEqual({ '10000002': 'activo', '10000006': 'pendiente_activar' });
    expect((await db.query('SELECT count(*)::int AS n FROM tags WHERE creado_por_ticket_id IS NOT NULL')).rows[0].n).toBe(0); // no mueve datos
    const solicitud = (await super_.get(`${V}/solicitudes?estado=pendiente`)).body.items.find((x: { id: string }) => x.id === solicitudId);
    expect(solicitud).toMatchObject({ tipo: 'activacion_reposicion', tagNumero: '10000006', estado: 'pendiente' });
    const carga = (await super_.post(`${V}/cargas/vista-previa`)).body;
    expect([...carga.entran, ...carga.salen].map((x: { numero: string }) => x.numero)).not.toContain('10000006');
    const maria = (await caja.get(`${V}/titulares/${ids.titulares.maria}`)).body;
    expect(maria.tags.find((t: { numero: string }) => t.numero === '10000006')).toMatchObject({ estadoAdmin: 'pendiente_activar', reemplazaA: { numero: '10000002' } });
    // La propuesta de cobro conserva el aviso de legado
    const propuesta = (await caja.get(`${V}/cobro/propuesta?titularId=${ids.titulares.maria}`)).body;
    expect(propuesta.avisos).toEqual([expect.objectContaining({ numero: '10000006', motivo: 'PENDIENTE_ACTIVAR' })]);
  });

  it('aprobar la activación ya no existe (422 ACTIVACION_RETIRADA); rechazarla sigue siendo posible', async () => {
    const r = await super_.post(`${V}/solicitudes/${solicitudId}/aprobar`, {});
    expect([r.status, r.body.codigo, r.body.mensaje]).toEqual([422, 'ACTIVACION_RETIRADA', 'La activación de reposiciones se retiró. Cambie el estado del TAG desde su ficha.']);
    expect(await estados()).toEqual({ '10000002': 'activo', '10000006': 'pendiente_activar' });
  });

  it('AC-28: super.norte cambia el estado de 10000006 a activo con motivo; la bitácora lo registra, la solicitud se cierra y 10000002 no se toca', async () => {
    const id = (await db.query("SELECT id FROM tags WHERE numero = '10000006' AND privada_id = $1", [ids.privadas.norte])).rows[0].id as string;
    expect((await caja.post(`${V}/tags/${id}/estado`, { accion: 'activar', motivo: 'x' })).status).toBe(403); // el cajero no cambia estados
    const sinMotivo = await super_.post(`${V}/tags/${id}/estado`, { accion: 'activar' });
    expect([sinMotivo.status, sinMotivo.body.codigo]).toEqual([422, 'MOTIVO_REQUERIDO']);
    const ok = await super_.post(`${V}/tags/${id}/estado`, { accion: 'activar', motivo: 'Se confirmó el TAG nuevo en el panel' });
    expect([ok.status, ok.body.estadoAdmin, ok.body.motivoEstado]).toEqual([200, 'activo', 'Se confirmó el TAG nuevo en el panel']);
    expect(await estados()).toEqual({ '10000002': 'activo', '10000006': 'activo' });

    const historial = (await super_.get(`${V}/tags/${id}/historial`)).body;
    expect(historial[0]).toMatchObject({ accion: 'activar', usuarioId: ids.usuarios['super.norte'], antes: { estadoAdmin: 'pendiente_activar' }, despues: { estadoAdmin: 'activo' }, motivo: 'Se confirmó el TAG nuevo en el panel' });
    const cerrada = (await super_.get(`${V}/solicitudes?estado=rechazada`)).body.items.find((x: { id: string }) => x.id === solicitudId);
    expect(cerrada).toMatchObject({ estado: 'rechazada', motivoRechazo: 'Resuelta a mano (003/REQ-30)' });
    // Ya activo, `activar` no aplica; y una reposición nueva sí activa su TAG al momento (AC-24)
    const otra = await super_.post(`${V}/tags/${id}/estado`, { accion: 'activar', motivo: 'otra vez' });
    expect([otra.status, otra.body.codigo]).toEqual([422, 'TRANSICION_INVALIDA']);
    const repo = await caja.post(`${V}/tickets`, { titularId: ids.titulares.maria, renglones: [], extras: { reposicion: [{ tagAnteriorId: ids.tags['norte:10000001'], numeroNuevo: '10000555' }] }, metodo: 'efectivo', totalEsperadoCentavos: 15000 }).set('Idempotency-Key', 'mr-1');
    expect(repo.status).toBe(201);
    expect((await db.query("SELECT estado_admin FROM tags WHERE numero = '10000555' AND privada_id = $1", [ids.privadas.norte])).rows).toEqual([{ estado_admin: 'activo' }]);
  });

  it('cancelar a mano un pendiente de antes también cierra su solicitud', async () => {
    const id = (await db.query("INSERT INTO tags (empresa_id, privada_id, numero, titular_id, estado_admin) SELECT empresa_id, privada_id, '10000007', titular_id, 'pendiente_activar' FROM tags WHERE numero = '10000006' AND privada_id = $1 RETURNING id", [ids.privadas.norte])).rows[0].id as string;
    const sol = (await db.query(
      `INSERT INTO solicitudes (empresa_id, privada_id, tipo, estado, tag_id, motivo, solicitada_por, registro_dinero_por) VALUES ($1, $2, 'activacion_reposicion', 'pendiente', $3, 'Reposición', $4, $4) RETURNING id`,
      [ids.empresas.innovaccess, ids.privadas.norte, id, ids.usuarios['caja.norte']],
    )).rows[0].id as string;
    const r = await super_.post(`${V}/tags/${id}/estado`, { accion: 'cancelar', motivo: 'No llegó el TAG' });
    expect([r.status, r.body.estadoAdmin]).toEqual([200, 'cancelado']);
    expect((await super_.get(`${V}/solicitudes?estado=rechazada`)).body.items.find((x: { id: string }) => x.id === sol)).toMatchObject({ motivoRechazo: 'Resuelta a mano (003/REQ-30)' });
  });
});
