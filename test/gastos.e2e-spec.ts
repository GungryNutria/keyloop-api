import { Client } from 'pg';
import { escenarioHttp } from './arnes';

/**
 * Spec 010: gastos en efectivo (AC-1 a AC-5). Folio por privada con `series_folio` (serie `gasto`), alta con Idempotency-Key,
 * día local por límites con la zona de la privada y cancelación siempre por solicitud `gasto_cancelacion`.
 * Datos sintéticos (nada del Excel).
 */
describe('gastos (spec 010: AC-1 a AC-5)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  const V = '/api/v1';
  let llave = 0;
  const alta = (u: string, cuerpo: object, key = `g-${++llave}`) => e.api(u).post(`${V}/gastos`).set('Idempotency-Key', key).send(cuerpo);
  const gasto = (u: string, montoCentavos = 15000, concepto = 'Garrafones de agua') => alta(u, { montoCentavos, concepto, autorizo: 'Administración' });
  const solicitar = (u: string, id: string, motivo?: string) => e.api(u).post(`${V}/gastos/${id}/solicitar-cancelacion`, motivo === undefined ? {} : { motivo });
  const aprobar = (u: string, id: string) => e.api(u).post(`${V}/solicitudes/${id}/aprobar`, {});
  /** El día local de hoy en la privada, según la base (el mismo `now()` con el que se guarda `creado_en`). */
  const hoyLocal = async (privadaId: string): Promise<string> =>
    (await db.query('SELECT ((now() AT TIME ZONE zona_horaria)::date)::text AS d FROM privadas WHERE id = $1', [privadaId])).rows[0].d;

  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte', 'caja.sur']);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
  });
  afterAll(async () => {
    await db.end();
    await e.cerrar();
  });

  it('AC-2: altas concurrentes en dos privadas: folios 1..3 en cada una, sin huecos ni repetidos', async () => {
    const r = await Promise.all([
      ...[1, 2, 3].map(() => gasto('caja.norte', 1000)),
      ...[1, 2, 3].map(() => gasto('caja.sur', 1000)),
    ]);
    expect(r.map((x) => x.status)).toEqual([201, 201, 201, 201, 201, 201]);
    const folios = (desde: number) => r.slice(desde, desde + 3).map((x) => x.body.folio).sort();
    expect([folios(0), folios(3)]).toEqual([[1, 2, 3], [1, 2, 3]]);
    // La serie `ticket` no se tocó (B-1).
    const series = (await db.query("SELECT serie, siguiente::int FROM series_folio WHERE privada_id = $1 ORDER BY serie", [e.ids.privadas.norte])).rows;
    expect(series).toEqual([{ serie: 'gasto', siguiente: 4 }, expect.objectContaining({ serie: 'ticket' })]);
  });

  it('AC-3: cajero, supervisor y administrador registran (201) con bitácora; la misma llave devuelve el mismo gasto', async () => {
    for (const u of ['caja.norte', 'super.norte', 'admin.demo']) {
      const r = await gasto(u, 2550, `  Papelería de ${u}  `);
      expect([r.status, r.body.estado, r.body.montoCentavos, r.body.concepto, r.body.autorizo, r.body.registradoPor.id]).toEqual([201, 'registrado', 2550, `Papelería de ${u}`, 'Administración', e.ids.usuarios[u]]);
      const b = (await db.query("SELECT accion, usuario_id FROM bitacora WHERE entidad = 'gasto' AND entidad_id = $1", [r.body.id])).rows;
      expect(b).toEqual([{ accion: 'crear', usuario_id: e.ids.usuarios[u] }]);
    }
    const a = await alta('caja.norte', { montoCentavos: 700, concepto: 'Idempotente' }, 'misma-llave');
    const b = await alta('caja.norte', { montoCentavos: 700, concepto: 'Idempotente' }, 'misma-llave');
    expect([b.body.id, b.body.folio]).toEqual([a.body.id, a.body.folio]);
    expect((await db.query("SELECT count(*)::int AS n FROM gastos WHERE idempotency_key = 'misma-llave'")).rows[0].n).toBe(1);
  });

  it('AC-3: monto 0 o negativo y concepto vacío dan 422; `metodo` da 400; sin Idempotency-Key da 400; nada se escribe', async () => {
    const antes = (await db.query('SELECT count(*)::int AS n FROM gastos')).rows[0].n;
    const casos: [object, number, string][] = [
      [{ montoCentavos: 0, concepto: 'x' }, 422, 'MONTO_INVALIDO'],
      [{ montoCentavos: -100, concepto: 'x' }, 422, 'MONTO_INVALIDO'],
      [{ montoCentavos: 100, concepto: '   ' }, 422, 'CONCEPTO_REQUERIDO'],
      [{ montoCentavos: 100, concepto: 'x', metodo: 'tarjeta' }, 400, 'VALIDACION'],
      [{ montoCentavos: 100, concepto: 'x'.repeat(121) }, 400, 'VALIDACION'],
      [{ montoCentavos: 100, concepto: 'x', autorizo: 'y'.repeat(81) }, 400, 'VALIDACION'],
    ];
    for (const [cuerpo, estado, codigo] of casos) {
      const r = await alta('caja.norte', cuerpo);
      expect([JSON.stringify(cuerpo), r.status, r.body.codigo]).toEqual([JSON.stringify(cuerpo), estado, codigo]);
    }
    const sinLlave = await e.api('caja.norte').post(`${V}/gastos`, { montoCentavos: 100, concepto: 'x' });
    expect([sinLlave.status, sinLlave.body.campos[0].campo]).toEqual([400, 'Idempotency-Key']);
    expect((await db.query('SELECT count(*)::int AS n FROM gastos')).rows[0].n).toBe(antes);
  });

  it('AC-3: aislamiento: con Demo Sur activa el administrador (sin filtro de cajero) ve los de Sur y ninguno de Norte; el cajero solo ve los suyos', async () => {
    const dia = await hoyLocal(e.ids.privadas.norte);
    const deLaPrivada = async (privadaId: string): Promise<string[]> =>
      (await db.query('SELECT id FROM gastos WHERE privada_id = $1 ORDER BY id', [privadaId])).rows.map((x) => x.id);
    const [norte, sur] = [await deLaPrivada(e.ids.privadas.norte), await deLaPrivada(e.ids.privadas.sur)];
    expect([norte.length > 0, sur.length > 0]).toEqual([true, true]);
    expect((await e.api('admin.demo').put(`${V}/sesion/privada`, { privadaId: e.ids.privadas.sur })).status).toBe(200);
    try {
      const enSur = await e.api('admin.demo').get(`${V}/gastos?dia=${await hoyLocal(e.ids.privadas.sur)}`);
      expect(enSur.status).toBe(200);
      const vistos = enSur.body.items.map((g: { id: string }) => g.id).sort();
      expect(vistos).toEqual(sur);
      expect(vistos.filter((id: string) => norte.includes(id))).toEqual([]);
    } finally {
      expect((await e.api('admin.demo').put(`${V}/sesion/privada`, { privadaId: e.ids.privadas.norte })).status).toBe(200);
    }
    const caja = await e.api('caja.norte').get(`${V}/gastos?dia=${dia}`);
    expect(new Set(caja.body.items.map((g: { registradoPor: { id: string } }) => g.registradoPor.id))).toEqual(new Set([e.ids.usuarios['caja.norte']]));
    const sup = await e.api('super.norte').get(`${V}/gastos?dia=${dia}`);
    expect(new Set(sup.body.items.map((g: { registradoPor: { id: string } }) => g.registradoPor.id)).size).toBe(3);
  });

  it('AC-4: el cajero solicita y el gasto sigue registrado; el supervisor aprueba y queda cancelado con motivo y su folio', async () => {
    const g = (await gasto('caja.norte', 4200)).body;
    expect((await solicitar('caja.norte', g.id)).body.codigo).toBe('MOTIVO_REQUERIDO');
    expect((await solicitar('caja.norte', g.id, '  ')).status).toBe(422);
    const s = await solicitar('caja.norte', g.id, 'Capturado dos veces');
    expect(s.status).toBe(201);
    expect((await solicitar('super.norte', g.id, 'otra')).body.codigo).toBe('SOLICITUD_PENDIENTE');
    // Sigue registrado (con el camino directo quedaría cancelado) y la lista muestra la solicitud pendiente.
    expect((await db.query('SELECT estado FROM gastos WHERE id = $1', [g.id])).rows[0].estado).toBe('registrado');
    const lista = await e.api('caja.norte').get(`${V}/gastos?dia=${await hoyLocal(e.ids.privadas.norte)}`);
    expect(lista.body.items.find((x: { id: string }) => x.id === g.id).solicitudCancelacionId).toBe(s.body.solicitudId);
    // La bandeja lo muestra con su gasto; el cajero no puede aprobar.
    const bandeja = await e.api('super.norte').get(`${V}/solicitudes?estado=pendiente`);
    expect(bandeja.body.items.find((x: { id: string }) => x.id === s.body.solicitudId)).toMatchObject({ tipo: 'gasto_cancelacion', autorizable: true, gasto: { id: g.id, folio: g.folio, montoCentavos: 4200, estado: 'registrado' } });
    expect((await aprobar('caja.norte', s.body.solicitudId)).status).toBe(403);

    const ok = await aprobar('super.norte', s.body.solicitudId);
    expect([ok.status, ok.body.estado, ok.body.gasto.estado]).toEqual([200, 'aprobada', 'cancelado']);
    const fila = (await db.query('SELECT estado, folio::int, cancelado_motivo, cancelado_por, cancelado_autorizo_por FROM gastos WHERE id = $1', [g.id])).rows[0];
    expect(fila).toEqual({ estado: 'cancelado', folio: g.folio, cancelado_motivo: 'Capturado dos veces', cancelado_por: e.ids.usuarios['caja.norte'], cancelado_autorizo_por: e.ids.usuarios['super.norte'] });
    expect((await db.query("SELECT accion FROM bitacora WHERE entidad = 'gasto' AND entidad_id = $1 ORDER BY en", [g.id])).rows.map((x) => x.accion)).toEqual(['crear', 'cancelar']);
    expect((await solicitar('caja.norte', g.id, 'otra vez')).body.codigo).toBe('GASTO_NO_CANCELABLE');
  });

  it('AC-4 (spec 035): la cancelación del administrador nace aprobada y cancela en el momento; lo de un supervisor lo autoriza un administrador; el supervisor no aprueba lo suyo', async () => {
    // Antes de la 035 el administrador tampoco aprobaba lo suyo: quedaba pendiente y lo aprobaba un supervisor.
    const delAdmin = (await gasto('admin.demo', 900)).body;
    const s1 = await solicitar('admin.demo', delAdmin.id, 'Error de monto');
    expect([s1.status, s1.body.estado]).toEqual([201, 'aprobada']);
    expect((await db.query('SELECT estado FROM gastos WHERE id = $1', [delAdmin.id])).rows[0].estado).toBe('cancelado');
    expect((await aprobar('super.norte', s1.body.solicitudId)).body.codigo).toBe('SOLICITUD_RESUELTA');

    const delSuper = (await gasto('super.norte', 800)).body;
    const s2 = await solicitar('super.norte', delSuper.id, 'Error');
    expect(s2.status).toBe(201);
    expect((await aprobar('super.norte', s2.body.solicitudId)).body.codigo).toBe('AUTORIZADOR_INVALIDO');
    expect((await aprobar('admin.demo', s2.body.solicitudId)).status).toBe(200);
  });

  it('AC-4: el cajero no ve ni cancela gastos de otros (404); no hay DELETE', async () => {
    const ajeno = (await gasto('super.norte', 500)).body;
    expect((await solicitar('caja.norte', ajeno.id, 'x')).status).toBe(404);
    const priv = (await db.query("SELECT has_table_privilege('keyloop_app', 'gastos', 'DELETE') AS borra, has_table_privilege('keyloop_app', 'gastos', 'UPDATE') AS edita")).rows[0];
    expect(priv).toEqual({ borra: false, edita: true });
  });

  it('AC-5: el día es el local de la privada (23:30 local con zona ≠ UTC) y un cancelado no suma en el total', async () => {
    await db.query("UPDATE privadas SET zona_horaria = 'America/Mexico_City' WHERE id = $1", [e.ids.privadas.norte]);
    const a = (await gasto('super.norte', 10000, 'Noche')).body;
    const b = (await gasto('super.norte', 2500, 'Noche cancelado')).body;
    // 23:30 del 10 en Ciudad de México = 05:30 UTC del 11: con `creado_en::date` en UTC caería en el día siguiente.
    await db.query("UPDATE gastos SET creado_en = ('2026-11-10 23:30'::timestamp AT TIME ZONE 'America/Mexico_City') WHERE id = ANY($1)", [[a.id, b.id]]);
    const s = await solicitar('super.norte', b.id, 'Duplicado');
    expect((await aprobar('admin.demo', s.body.solicitudId)).status).toBe(200);

    const dia10 = await e.api('super.norte').get(`${V}/gastos?dia=2026-11-10`);
    expect([dia10.status, dia10.body.dia, dia10.body.items.map((x: { id: string }) => x.id), dia10.body.totalCentavos]).toEqual([200, '2026-11-10', [a.id, b.id], 10000]);
    expect((await e.api('super.norte').get(`${V}/gastos?dia=2026-11-11`)).body.items).toEqual([]);
    const cancelados = await e.api('super.norte').get(`${V}/gastos?dia=2026-11-10&estado=cancelado`);
    expect([cancelados.body.items.map((x: { id: string }) => x.id), cancelados.body.totalCentavos]).toEqual([[b.id], 0]);
    expect((await e.api('super.norte').get(`${V}/gastos?dia=2026-02-30`)).status).toBe(400);
  });

  it('AC-1: CHECKs de la tabla (23514) y tipo de solicitud con su gasto', async () => {
    const { innovaccess } = e.ids.empresas;
    const norte = e.ids.privadas.norte;
    const caja = e.ids.usuarios['caja.norte'];
    const inserta = (monto: number, concepto = 'x', folio = 900) =>
      db.query('INSERT INTO gastos (empresa_id, privada_id, folio, monto_centavos, concepto, usuario_id, idempotency_key) VALUES ($1, $2, $3, $4, $5, $6, $7)', [innovaccess, norte, folio, monto, concepto, caja, `ck-${folio}-${monto}`]);
    await expect(inserta(0)).rejects.toMatchObject({ code: '23514', constraint: 'gastos_monto_ck' });
    await expect(inserta(-1)).rejects.toMatchObject({ code: '23514', constraint: 'gastos_monto_ck' });
    await expect(inserta(100, ' ')).rejects.toMatchObject({ code: '23514', constraint: 'gastos_concepto_ck' });
    await expect(db.query("UPDATE gastos SET estado = 'cancelado' WHERE privada_id = $1", [norte])).rejects.toMatchObject({ code: '23514', constraint: 'gastos_estado_ck' });
    await expect(db.query("INSERT INTO solicitudes (empresa_id, privada_id, tipo, motivo, solicitada_por) VALUES ($1, $2, 'gasto_cancelacion', 'x', $3)", [innovaccess, norte, caja]))
      .rejects.toMatchObject({ code: '23514', constraint: 'solicitudes_gasto_ck' });
    const rls = (await db.query("SELECT relrowsecurity AS en, relforcerowsecurity AS forzada FROM pg_class WHERE relname = 'gastos'")).rows[0];
    expect(rls).toEqual({ en: true, forzada: true });
  });
});
