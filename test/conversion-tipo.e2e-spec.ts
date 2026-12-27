import { Client } from 'pg';
import type { QueryRunner } from 'typeorm';
import { ConversionTipo1797274900000 } from '../src/db/migraciones/1797274900000-conversion-tipo';
import { escenarioHttp } from './arnes';

/** Cambio de tipo del titular (spec 005: R-1 a R-8, R-11; AC-1 a AC-8, AC-13 a AC-15). Hoy es 2026-12-05 (`KEYLOOP_HOY`), gracia 1. */
describe('conversión de tipo del titular (spec 005)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  const V = '/api/v1';
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte']);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
  });
  afterAll(async () => {
    await db.end();
    await e.cerrar();
  });

  type TagVista = Record<string, unknown> & { id: string; numero: string };
  const tag = (numero: string) => e.ids.tags[`norte:${numero}`];
  const convertir = (titular: string, cuerpo: object, u = 'admin.demo') => e.api(u).post(`${V}/titulares/${titular}/tipo`, cuerpo);
  const ficha = async (titular: string) => (await e.api('admin.demo').get(`${V}/titulares/${titular}`)).body;
  const por = (f: { tags: TagVista[] }, numero: string) => f.tags.find((t) => t.numero === numero) as TagVista;
  const entran = async (): Promise<string[]> => (await e.api('super.norte').post(`${V}/cargas/vista-previa`)).body.entran.map((x: { numero: string }) => x.numero);
  const sinCobroDesde = async (id: string): Promise<string | null> => (await db.query('SELECT sin_cobro_desde::text AS d FROM tags WHERE id = $1', [id])).rows[0].d;
  const propuesta = async (titular: string) => (await e.api('caja.norte').get(`${V}/cobro/propuesta?titularId=${titular}`)).body;
  const bitacora = async (entidad: string, id: string) => (await e.api('super.norte').get(`${V}/bitacora?entidad=${entidad}&entidadId=${id}`)).body.items as { accion: string; antes: unknown; despues: unknown; motivo: string | null }[];
  const convertidos = async (ids: string[]) => (await Promise.all(ids.map((id) => bitacora('tag', id)))).flat().filter((x) => x.accion === 'convertir');
  const cobrar = (borrador: object, total: number, llave: string) =>
    e.api('caja.norte').post(`${V}/tickets`, { metodo: 'efectivo', totalEsperadoCentavos: total, ...borrador }).set('Idempotency-Key', llave);
  const unidadDe = async (titular: string): Promise<string> => (await ficha(titular)).unidad.id;
  const hashPagado = async (): Promise<string> =>
    (await db.query("SELECT md5(string_agg(id::text || ':' || coalesce(pagado_hasta::text, '-'), ',' ORDER BY id)) AS h FROM tags")).rows[0].h;

  it('AC-13: la migración no toca `pagado_hasta`, deja `sin_cobro_desde` nulo y el CHECK exige `sin_cobro`', async () => {
    const qr = { query: (sql: string) => db.query(sql) } as unknown as QueryRunner;
    const migracion = new ConversionTipo1797274900000();
    await db.query('BEGIN');
    try {
      await migracion.down(qr);
      const antes = await hashPagado();
      await migracion.up(qr);
      expect(await hashPagado()).toBe(antes);
      expect((await db.query('SELECT count(*)::int AS n, count(sin_cobro_desde)::int AS con FROM tags')).rows[0]).toEqual({ n: expect.any(Number), con: 0 });
    } finally {
      await db.query('ROLLBACK');
    }
    await db.query('BEGIN');
    try {
      await db.query("UPDATE tags SET sin_cobro_desde = '2026-12-01' WHERE id = $1", [tag('10000050')]); // sin cobro: se permite
      await expect(db.query('UPDATE tags SET sin_cobro = false WHERE id = $1', [tag('10000050')])).rejects.toMatchObject({ code: '23514', constraint: 'tags_sin_cobro_desde_ck' });
    } finally {
      await db.query('ROLLBACK');
    }
    await expect(db.query("UPDATE tags SET sin_cobro_desde = '2026-12-01' WHERE id = $1", [tag('10000001')])).rejects.toMatchObject({ code: '23514', constraint: 'tags_sin_cobro_desde_ck' });
  });

  it('AC-2: cajero y supervisor reciben 403 SIN_PERMISO y no cambia nada', async () => {
    for (const u of ['caja.norte', 'super.norte']) {
      const r = await convertir(e.ids.titulares.maria, { tipo: 'proveedor', motivo: 'x' }, u);
      expect([u, r.status, r.body.codigo]).toEqual([u, 403, 'SIN_PERMISO']);
    }
    expect((await ficha(e.ids.titulares.maria)).tipo).toBe('residente');
  });

  it('AC-1: residente en SUSPENDER (P=2026-08) → personal especial: sin cobro desde hoy, OK, sin propuesta, adeudo visible y entra en la carga', async () => {
    const maria = e.ids.titulares.maria;
    await db.query("UPDATE tags SET pagado_hasta = '2026-08-01' WHERE id = $1", [tag('10000002')]);
    expect(por(await ficha(maria), '10000002')).toMatchObject({ estadoCobranza: 'SUSPENDER', adeudoPrevio: null });
    expect(await entran()).not.toContain('10000002');

    const r = await convertir(maria, { tipo: 'personal_especial', motivo: 'Ahora es personal de seguridad' });
    expect([r.status, r.body.tipo, r.body.tenencia, r.body.celular]).toEqual([200, 'personal_especial', null, '8710000001']);
    expect(por(r.body, '10000002')).toMatchObject({ sinCobro: true, pagadoHasta: '2026-08', estadoCobranza: 'OK', mesesAtraso: 0, adeudoPrevio: { desde: '2026-09', hasta: '2026-11', meses: 3 } });
    expect(por(r.body, '10000001')).toMatchObject({ sinCobro: true, pagadoHasta: '2026-11', estadoCobranza: 'OK', adeudoPrevio: null }); // no debía nada
    expect(await sinCobroDesde(tag('10000002'))).toBe('2026-12-05');

    const p = await propuesta(maria);
    expect(p.renglones).toEqual([]);
    expect(p.avisos).toEqual(expect.arrayContaining([expect.objectContaining({ numero: '10000002', motivo: 'SIN_COBRO' })]));
    const ticket = await cobrar({ titularId: maria, renglones: [{ tagId: tag('10000002'), esquema: 'mensual', desde: '2026-09', meses: 1 }] }, 9000, 'conv-ac1');
    expect([ticket.status, ticket.body.codigo]).toEqual([422, 'TAG_SIN_COBRO']);
    expect(await entran()).toContain('10000002');
  });

  it('AC-6: bitácora `titular/convertir` con motivo, una `tag/convertir` por TAG que cambió y la frase en el historial', async () => {
    const maria = e.ids.titulares.maria;
    const titular = (await bitacora('titular', maria)).filter((x) => x.accion === 'convertir');
    expect(titular).toEqual([expect.objectContaining({
      motivo: 'Ahora es personal de seguridad',
      antes: { tipo: 'residente', tenencia: 'propietario', unidadId: expect.any(String), celular: '8710000001' },
      despues: { tipo: 'personal_especial', tenencia: null, unidadId: expect.any(String), celular: '8710000001' },
    })]);
    const tags = await convertidos([tag('10000001'), tag('10000002')]);
    expect(tags).toHaveLength(2);
    expect(tags).toContainEqual(expect.objectContaining({
      motivo: 'Ahora es personal de seguridad',
      antes: { sinCobro: false, sinCobroDesde: null, pagadoHasta: '2026-08' },
      despues: { sinCobro: true, sinCobroDesde: '2026-12-05', pagadoHasta: '2026-08' },
    }));
    const historial = (await e.api('super.norte').get(`${V}/titulares/${maria}/historial`)).body.items as { accion: string; frase: string }[];
    expect(historial.filter((x) => x.accion === 'convertir').map((x) => x.frase).sort()).toEqual([
      'Cambio de tipo: Residente → Personal especial', 'TAG 10000001: deja de cobrarse por cambio de tipo', 'TAG 10000002: deja de cobrarse por cambio de tipo',
    ]);
  });

  it('AC-14: la reposición de un TAG convertido conserva `sin_cobro_desde` y el adeudo previo', async () => {
    const maria = e.ids.titulares.maria;
    const r = await cobrar({ titularId: maria, renglones: [], extras: { reposicion: [{ tagAnteriorId: tag('10000002'), numeroNuevo: '10000888', cobrar: true }] } }, 15000, 'conv-ac14'); // spec 042: ya no paga mensualidad; el cajero la hace cobrándola
    expect(r.status).toBe(201);
    const nuevo = por(await ficha(maria), '10000888');
    expect(nuevo).toMatchObject({ estadoAdmin: 'activo', sinCobro: true, pagadoHasta: '2026-08', estadoCobranza: 'OK', adeudoPrevio: { desde: '2026-09', hasta: '2026-11', meses: 3 } });
    expect(await sinCobroDesde(nuevo.id)).toBe('2026-12-05');
  });

  it('AC-3: a residente sin unidad ⇒ 400 con campo unidadId; tenencia inválida ⇒ 400; no cambia nada', async () => {
    const jardines = e.ids.titulares.jardines;
    const r = await convertir(jardines, { tipo: 'residente', motivo: 'Se mudó' });
    expect([r.status, r.body.codigo, r.body.campos.map((c: { campo: string }) => c.campo)]).toEqual([400, 'VALIDACION', ['unidadId']]);
    const t = await convertir(jardines, { tipo: 'residente', unidadId: await unidadDe(e.ids.titulares.ana), tenencia: 'dueño', motivo: 'Se mudó' });
    expect([t.status, t.body.campos.map((c: { campo: string }) => c.campo)]).toEqual([400, ['tenencia']]);
    expect((await ficha(jardines)).tipo).toBe('proveedor');
  });

  it('AC-4: visita sin teléfono → residente ⇒ 400 en celular; con 0000000000 ⇒ 400 provisional', async () => {
    const visita = e.ids.titulares.visita;
    const base = { tipo: 'residente', unidadId: await unidadDe(e.ids.titulares.ana), motivo: 'Ahora vive aquí' };
    const sin = await convertir(visita, base);
    expect([sin.status, sin.body.campos]).toEqual([400, [expect.objectContaining({ campo: 'celular', codigo: 'requerido' })]]);
    const provisional = await convertir(visita, { ...base, celular: '0000000000' });
    expect([provisional.status, provisional.body.campos]).toEqual([400, [expect.objectContaining({ campo: 'celular', codigo: 'provisional' })]]);
    expect((await ficha(visita)).tipo).toBe('visita_programada');
  });

  it('AC-5: con teléfono provisional → personal especial: el teléfono queda nulo y sale de /titulares/sin-telefono', async () => {
    const ana = e.ids.titulares.ana;
    const lista = async () => (await e.api('super.norte').get(`${V}/titulares/sin-telefono`)).body.map((x: { id: string }) => x.id);
    expect(await lista()).toContain(ana);
    const r = await convertir(ana, { tipo: 'personal_especial', motivo: 'Personal de mantenimiento' });
    expect([r.status, r.body.celular, r.body.telefonoProvisional]).toEqual([200, null, false]);
    expect((await db.query('SELECT celular FROM titulares WHERE id = $1', [ana])).rows[0].celular).toBeNull();
    expect(await lista()).not.toContain(ana);
  });

  it('AC-7: personal especial (P=2026-05, sin cobro desde 2026-09-15) → residente: salta el tramo especial y cobra 4 meses desde 2026-09', async () => {
    const pedro = e.ids.titulares.pedro;
    const id = tag('10000050');
    await db.query("UPDATE tags SET pagado_hasta = '2026-05-01', sin_cobro_desde = '2026-09-15' WHERE id = $1", [id]);
    expect(por(await ficha(pedro), '10000050')).toMatchObject({ sinCobro: true, estadoCobranza: 'OK', adeudoPrevio: { desde: '2026-06', hasta: '2026-08', meses: 3 } });

    const unidad = await unidadDe(e.ids.titulares.maria);
    const r = await convertir(pedro, { tipo: 'residente', unidadId: unidad, tenencia: 'inquilino', celular: '8710000077', motivo: 'Dejó la corporación y renta aquí' });
    expect([r.status, r.body.tipo, r.body.tenencia, r.body.celular, r.body.unidad.id]).toEqual([200, 'residente', 'inquilino', '8710000077', unidad]);
    expect(por(r.body, '10000050')).toMatchObject({ sinCobro: false, pagadoHasta: '2026-08', adeudoPrevio: null, mesesAtraso: 4, estadoCobranza: 'SUSPENDER' });
    expect((await db.query('SELECT sin_cobro_desde, unidad_id FROM tags WHERE id = $1', [id])).rows[0]).toEqual({ sin_cobro_desde: null, unidad_id: unidad }); // el TAG sigue la unidad (REQ-112)

    expect((await propuesta(pedro)).renglones).toEqual([expect.objectContaining({ numero: '10000050', esquema: 'mensual', desdeMes: '2026-09', meses: 4 })]);
    const borrador = { titularId: pedro, renglones: [{ tagId: id, esquema: 'mensual', desde: '2026-09', meses: 4 }] };
    const previa = await e.api('caja.norte').post(`${V}/cobro/vista-previa`, { metodo: 'efectivo', ...borrador });
    expect([previa.status, previa.body.renglones[0].importeCentavos, previa.body.totalCentavos]).toEqual([200, 4 * 9000, 4 * 9000]);
    const ticket = await cobrar(borrador, 4 * 9000, 'conv-ac7');
    expect(ticket.status).toBe(201);
    expect(por(await ficha(pedro), '10000050')).toMatchObject({ pagadoHasta: '2026-12', estadoCobranza: 'AVISAR' });

    expect(await convertidos([id])).toEqual([expect.objectContaining({
      antes: { sinCobro: true, sinCobroDesde: '2026-09-15', pagadoHasta: '2026-05' },
      despues: { sinCobro: false, sinCobroDesde: null, pagadoHasta: '2026-08' },
    })]);
  });

  it('AC-8: mismo tipo ⇒ 422 TIPO_SIN_CAMBIO; sin motivo ⇒ 422 MOTIVO_REQUERIDO; en baja ⇒ 409; inexistente ⇒ 404', async () => {
    const jardines = e.ids.titulares.jardines;
    const mismo = await convertir(jardines, { tipo: 'proveedor', motivo: 'x' });
    expect([mismo.status, mismo.body.codigo]).toEqual([422, 'TIPO_SIN_CAMBIO']);
    for (const motivo of [undefined, '', '   ']) {
      const r = await convertir(jardines, { tipo: 'personal_especial', motivo });
      expect([JSON.stringify(motivo), r.status, r.body.codigo]).toEqual([JSON.stringify(motivo), 422, 'MOTIVO_REQUERIDO']);
    }
    expect((await convertir(jardines, { tipo: 'personal_especial', motivo: 'a'.repeat(301) })).status).toBe(400);

    const alta = await e.api('admin.demo').post(`${V}/titulares`, { tipo: 'proveedor', nombre: 'Proveedor Baja', celular: '8710000081' });
    expect((await e.api('admin.demo').post(`${V}/titulares/${alta.body.id}/baja`, { motivo: 'Ya no viene' })).status).toBe(200);
    const baja = await convertir(alta.body.id, { tipo: 'personal_especial', motivo: 'x' });
    expect([baja.status, baja.body.codigo]).toEqual([409, 'TITULAR_EN_BAJA']);
    expect((await convertir('00000000-0000-4000-8000-000000000001', { tipo: 'proveedor', motivo: 'x' })).status).toBe(404);
    expect((await ficha(jardines)).tipo).toBe('proveedor');
  });

  it('AC-15: residente → proveedor no toca sus TAGs ni registra `tag/convertir`, se cobra a precio de proveedor y la tenencia queda nula', async () => {
    const jose = e.ids.titulares.jose;
    const hash = await hashPagado();
    const r = await convertir(jose, { tipo: 'proveedor', celular: '8710000078', motivo: 'Ahora surte la tienda' });
    expect([r.status, r.body.tipo, r.body.tenencia, r.body.celular]).toEqual([200, 'proveedor', null, '8710000078']);
    expect(por(r.body, '10000004')).toMatchObject({ sinCobro: false, pagadoHasta: '2026-07', adeudoPrevio: null });
    expect(await hashPagado()).toBe(hash);
    expect(await convertidos([tag('10000004')])).toEqual([]);
    const previa = await e.api('caja.norte').post(`${V}/cobro/vista-previa`, { metodo: 'efectivo', titularId: jose, renglones: [{ tagId: tag('10000004'), esquema: 'mensual', meses: 1 }] });
    expect([previa.status, previa.body.renglones[0].importeCentavos]).toEqual([200, 11500]);
  });

  it('O-2: residente → proveedor → residente sin `unidadId` usa la unidad que conserva: 200', async () => {
    const jose = e.ids.titulares.jose;
    const unidad = (await ficha(jose)).unidad.id;
    const r = await convertir(jose, { tipo: 'residente', motivo: 'Vuelve a vivir aquí' });
    expect([r.status, r.body.tipo, r.body.unidad.id, r.body.tenencia]).toEqual([200, 'residente', unidad, null]);
  });

  it('AC-15: un TAG cancelado de un titular que pasa a personal especial queda intacto', async () => {
    const luis = e.ids.titulares.luis;
    const id = tag('10000020');
    expect((await e.api('super.norte').post(`${V}/tags/${id}/estado`, { accion: 'cancelar', motivo: 'Perdido' })).status).toBe(200);
    const antes = (await db.query('SELECT sin_cobro, sin_cobro_desde, pagado_hasta::text AS p FROM tags WHERE id = $1', [id])).rows[0];
    const r = await convertir(luis, { tipo: 'personal_especial', motivo: 'Ahora es docente de apoyo' });
    expect([r.status, r.body.tipo]).toEqual([200, 'personal_especial']);
    expect((await db.query('SELECT sin_cobro, sin_cobro_desde, pagado_hasta::text AS p FROM tags WHERE id = $1', [id])).rows[0]).toEqual(antes);
    expect(antes).toEqual({ sin_cobro: false, sin_cobro_desde: null, p: '2027-07-01' });
    expect(await convertidos([id])).toEqual([]);
  });

  it('AC-15: visita (P nulo) → residente queda en SIN_PAGO y fuera de la carga', async () => {
    const visita = e.ids.titulares.visita;
    expect(await entran()).toContain('10000040');
    const r = await convertir(visita, { tipo: 'residente', unidadId: await unidadDe(e.ids.titulares.maria), celular: '8710000079', motivo: 'Compró la casa' });
    expect([r.status, r.body.tipo, r.body.tenencia]).toEqual([200, 'residente', null]);
    expect(por(r.body, '10000040')).toMatchObject({ sinCobro: false, pagadoHasta: null, estadoCobranza: 'SIN_PAGO', adeudoPrevio: null });
    expect(await sinCobroDesde(tag('10000040'))).toBeNull();
    expect(await entran()).not.toContain('10000040');
    expect(await convertidos([tag('10000040')])).toEqual([expect.objectContaining({ antes: { sinCobro: true, sinCobroDesde: null, pagadoHasta: null }, despues: { sinCobro: false, sinCobroDesde: null, pagadoHasta: null } })]);
  });

  /** Review F-1: el titular se bloquea antes que sus TAGs en la conversión (FOR UPDATE), el cobro y el alta de TAGs (FOR SHARE). */
  describe('concurrencia: conversión contra cobro y alta de TAG del mismo titular', () => {
    // Personal especial a $0 en F1: sin cobro; residente y proveedor se cobran.
    const esperado = (tipo: string) => tipo === 'personal_especial';
    const tagsDe = async (titular: string) =>
      (await db.query("SELECT numero, sin_cobro, sin_cobro_desde::text AS desde FROM tags WHERE titular_id = $1 AND estado_admin <> 'cancelado' ORDER BY numero", [titular])).rows as { numero: string; sin_cobro: boolean; desde: string | null }[];
    const sinErrorDeServidor = (rs: { status: number }[]) => expect(rs.map((r) => r.status).filter((s) => s >= 500)).toEqual([]);

    it('conversión y cobro a la vez: sin 500 (deadlock 40P01) y los TAGs con el `sin_cobro` del tipo final', async () => {
      const jardines = e.ids.titulares.jardines;
      let tipo = 'proveedor';
      for (let i = 0; i < 6; i++) {
        tipo = tipo === 'proveedor' ? 'personal_especial' : 'proveedor';
        // Spec 036: el `desde` se lee antes de la carrera (nunca dentro de ella): el mes siguiente al pagado hasta de ese momento.
        const pagado = (await db.query("SELECT to_char(pagado_hasta, 'YYYY-MM') AS p FROM tags WHERE id = $1", [tag('10000010')])).rows[0].p as string;
        const [a, m] = pagado.split('-').map(Number);
        const desde = new Date(Date.UTC(a, m, 1)).toISOString().slice(0, 7);
        const rs = await Promise.all([
          convertir(jardines, { tipo, motivo: `Concurrencia ${i}` }),
          cobrar({ titularId: jardines, renglones: [{ tagId: tag('10000010'), esquema: 'mensual', desde, meses: 1 }] }, 11500, `conv-carrera-${i}`),
        ]);
        sinErrorDeServidor(rs);
        expect([i, rs[0].status]).toEqual([i, 200]);
        // Cobró antes de la conversión (201) o el TAG ya era sin cobro (422 TAG_SIN_COBRO); nunca por falta de `desde`.
        expect([i, rs[1].status === 201 ? 201 : rs[1].body.codigo]).toEqual([i, rs[1].status === 201 ? 201 : 'TAG_SIN_COBRO']);
        expect(await tagsDe(jardines)).toEqual([expect.objectContaining({ numero: '10000010', sin_cobro: esperado(tipo) })]);
      }
    });

    it('conversión y alta de TAG a la vez: el TAG nuevo nunca queda con el régimen del tipo anterior', async () => {
      const pedro = e.ids.titulares.pedro; // residente desde AC-7, con unidad y teléfono
      let tipo = 'residente';
      for (let i = 0; i < 6; i++) {
        tipo = tipo === 'residente' ? 'personal_especial' : 'residente';
        const rs = await Promise.all([
          convertir(pedro, { tipo, motivo: `Concurrencia ${i}` }),
          e.api('super.norte').post(`${V}/titulares/${pedro}/tags`, { numero: `1000090${i}` }),
        ]);
        sinErrorDeServidor(rs);
        expect([i, rs[0].status]).toEqual([i, 200]);
        // Antes de la conversión a residente (o después de la de especial) se da de alta sin cobro; si no, pide cobro.
        expect([i, rs[1].status === 201 || rs[1].body.codigo === 'ALTA_REQUIERE_COBRO']).toEqual([i, true]);
        for (const t of await tagsDe(pedro)) expect([i, t.numero, t.sin_cobro]).toEqual([i, t.numero, esperado(tipo)]);
        // Spec 042: entregado sin mensualidad, siempre con su ticket.
        if (rs[1].status === 201) expect([i, rs[1].body.ultimosTickets[0]?.totalCentavos]).toEqual([i, 0]);
      }
    });
  });
});
