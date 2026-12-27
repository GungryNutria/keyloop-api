import { Client } from 'pg';
import { escenarioHttp, textoPdf, conDesde } from './arnes';

/**
 * Cobro por casa (spec 008: R-1 a R-8; AC-4 a AC-10). Hoy 2026-12-05 (`KEYLOOP_HOY`), gracia 1, día de inicio 1.
 * F1: casa UNO-A-101 = María (10000001 nov, 10000002 sep); casa UNO-B-204 = Ana (10000003) y José (10000004).
 * Invariante (Changed-Path Evidence): al final de cada caso, `desincronizados() = 0`.
 */
const V = '/api/v1';
const CUOTA = 25000;

/** TAGs cubiertos (P-1) de privadas por casa cuyo pagado difiere del de su casa, más casas con pagado en privadas por TAG (B-2). */
const SQL_DESINCRONIZADOS = `
  SELECT (SELECT count(*)::int FROM tags g JOIN titulares t ON t.id = g.titular_id JOIN unidades u ON u.id = t.unidad_id JOIN privadas p ON p.id = g.privada_id
          WHERE p.modalidad_cobro = 'por_unidad' AND t.tipo = 'residente' AND t.estado = 'activo' AND g.estado_admin <> 'cancelado' AND NOT g.sin_cobro
            AND g.pagado_hasta IS DISTINCT FROM u.pagado_hasta)
       + (SELECT count(*)::int FROM unidades u JOIN privadas p ON p.id = u.privada_id WHERE p.modalidad_cobro = 'por_tag' AND u.pagado_hasta IS NOT NULL) AS n`;

async function preparar(usuarios: string[]) {
  const e = await escenarioHttp(usuarios);
  const db = new Client({ connectionString: e.base.urlAdmin });
  await db.connect();
  const tag = (numero: string) => e.ids.tags[`norte:${numero}`];
  const unidad = async (clave: string): Promise<string> => (await db.query('SELECT id FROM unidades WHERE clave = $1', [clave])).rows[0].id;
  const pagados = async (numeros: string[]): Promise<Record<string, string | null>> =>
    Object.fromEntries((await db.query("SELECT numero, to_char(pagado_hasta, 'YYYY-MM') AS p FROM tags WHERE privada_id = $1 AND numero = ANY ($2)", [e.ids.privadas.norte, numeros])).rows.map((f: { numero: string; p: string | null }) => [f.numero, f.p]));
  const pagadoCasa = async (clave: string): Promise<string | null> => (await db.query("SELECT to_char(pagado_hasta, 'YYYY-MM') AS p FROM unidades WHERE clave = $1", [clave])).rows[0].p;
  /** Spec 036: el `desde` que toca a la casa UNO-B-204 (el siguiente a lo pagado, o el periodo en curso, dic 2026); se lee antes de una carrera, nunca dentro. */
  const siguienteDeLaCasa = async (): Promise<string> => {
    const p = await pagadoCasa('UNO-B-204');
    if (!p) return '2026-12';
    const [a, m] = p.split('-').map(Number);
    return new Date(Date.UTC(a, m, 1)).toISOString().slice(0, 7);
  };
  const desincronizados = async (): Promise<number> => (await db.query(SQL_DESINCRONIZADOS)).rows[0].n;
  const entran = async (): Promise<string[]> => (await e.api('super.norte').post(`${V}/cargas/vista-previa`)).body.entran.map((x: { numero: string }) => x.numero);
  const vistaPrevia = (u: string, borrador: object) => e.api(u).post(`${V}/cobro/vista-previa`, { metodo: 'efectivo', ...borrador });
  const ticket = async (u: string, borrador: object, total: number, llave: string) => e.api(u).post(`${V}/tickets`, await conDesde(e.api(u), { metodo: 'efectivo', ...borrador, totalEsperadoCentavos: total })).set('Idempotency-Key', llave);
  /** Sin `conDesde`: dentro de un `Promise.all` el borrador ya trae su `desde` (spec 036) y no hay una vista previa extra que cambie el momento de la carrera. */
  const ticketExacto = (u: string, borrador: object, total: number, llave: string) => e.api(u).post(`${V}/tickets`, { metodo: 'efectivo', ...borrador, totalEsperadoCentavos: total }).set('Idempotency-Key', llave);
  const tarifaConCuota = async () => {
    const r = await e.api('admin.demo').post(`${V}/tarifas`, {
      mensualResidente: 9000, mensualProveedor: 11500, mensualPersonalEspecial: 0, cicloEscolar: 20000, nuevoTag: 20000, reposicion: 15000, portaTag: 3000,
      ivaBp: 1600, mensualUnidad: CUOTA,
    });
    expect([r.status, r.body.mensualUnidad]).toEqual([201, CUOTA]);
  };
  const modalidad = (m: string, u = 'admin.demo') => e.api(u).patch(`${V}/configuracion`, { modalidadCobro: m });
  return { e, db, tag, unidad, pagados, pagadoCasa, siguienteDeLaCasa, ticketExacto, desincronizados, entran, vistaPrevia, ticket, tarifaConCuota, modalidad };
}

describe('cobro por casa (spec 008)', () => {
  let x: Awaited<ReturnType<typeof preparar>>;
  beforeAll(async () => {
    x = await preparar(['admin.demo', 'super.norte', 'caja.norte']);
    // Casa UNO-B-204 (Changed-Path Evidence): Ana con 2 TAGs y José con 1, los 3 pagados hasta ago 2026 (SUSPENDER con gracia 1).
    await x.db.query("UPDATE tags SET pagado_hasta = '2026-08-01' WHERE id = ANY ($1)", [[x.tag('10000003'), x.tag('10000004')]]);
    await x.db.query("INSERT INTO tags (empresa_id, privada_id, numero, titular_id, unidad_id, pagado_hasta) SELECT empresa_id, privada_id, '10000005', titular_id, unidad_id, '2026-08-01' FROM tags WHERE id = $1", [x.tag('10000003')]);
  });
  afterAll(async () => {
    await x.db.end();
    await x.e.cerrar();
  });
  afterEach(async () => {
    expect(await x.desincronizados()).toBe(0);
  });

  let folioCuotaAna = '';
  let idCuotaAna = '';

  it('AC-8: cajero y supervisor no cambian la modalidad ni ven el impacto (403); el administrador ve el conteo sin escribir nada', async () => {
    for (const u of ['caja.norte', 'super.norte']) {
      const r = await x.modalidad('por_unidad', u);
      expect([u, r.status, r.body.codigo]).toEqual([u, 403, 'SIN_PERMISO']);
      expect([u, (await x.e.api(u).get(`${V}/configuracion/modalidad/impacto`)).status]).toEqual([u, 403]);
    }
    const impacto = await x.e.api('admin.demo').get(`${V}/configuracion/modalidad/impacto`);
    // UNO-A-101: nov y sep (dispareja); UNO-B-204: los 3 en ago.
    expect([impacto.status, impacto.body]).toEqual([200, { casas: 2, casasDisparejas: 1 }]);
    expect((await x.e.api('caja.norte').get(`${V}/configuracion`)).body.modalidadCobro).toBe('por_tag');
    expect([await x.pagadoCasa('UNO-A-101'), await x.pagadoCasa('UNO-B-204')]).toEqual([null, null]);
  });

  it('AC-8 (P-13): al activar, cada casa arranca con el pagado más reciente de sus TAGs, se espeja y queda en la bitácora', async () => {
    await x.tarifaConCuota();
    const r = await x.modalidad('por_unidad');
    expect([r.status, r.body.modalidadCobro, r.body.inicializacionCasas]).toEqual([200, 'por_unidad', { casas: 2, casasDisparejas: 1 }]);
    expect([await x.pagadoCasa('UNO-A-101'), await x.pagadoCasa('UNO-B-204')]).toEqual(['2026-11', '2026-08']);
    expect(await x.pagados(['10000001', '10000002', '10000003', '10000004', '10000005', '10000010'])).toEqual({
      10000001: '2026-11', 10000002: '2026-11', 10000003: '2026-08', 10000004: '2026-08', 10000005: '2026-08', 10000010: '2026-11',
    });
    const log = (await x.e.api('super.norte').get(`${V}/bitacora?entidad=configuracion`)).body.items as { accion: string; antes: unknown; despues: unknown }[];
    expect(log).toEqual(expect.arrayContaining([
      expect.objectContaining({ accion: 'cambiar', antes: expect.objectContaining({ modalidadCobro: 'por_tag' }), despues: expect.objectContaining({ modalidadCobro: 'por_unidad' }) }),
      expect.objectContaining({ accion: 'inicializar_casas', despues: { casas: 2, casasDisparejas: 1 } }),
    ]));
  });

  it('AC-5: la mensualidad por TAG de un TAG cubierto ⇒ 422 TAG_CUBIERTO_POR_CASA (vista previa y ticket); la propuesta trae la cuota de la casa', async () => {
    const borrador = { titularId: x.e.ids.titulares.ana, renglones: [{ tagId: x.tag('10000003'), esquema: 'mensual', desde: '2026-09', meses: 1 }] };
    const previa = await x.vistaPrevia('caja.norte', borrador);
    expect([previa.status, previa.body.codigo, previa.body.detalles]).toEqual([422, 'TAG_CUBIERTO_POR_CASA', { tagId: x.tag('10000003') }]);
    const t = await x.ticket('caja.norte', borrador, 9000, 'casa-ac5');
    expect([t.status, t.body.codigo]).toEqual([422, 'TAG_CUBIERTO_POR_CASA']);

    const p = (await x.e.api('caja.norte').get(`${V}/cobro/propuesta?titularId=${x.e.ids.titulares.ana}`)).body;
    expect(p.renglones).toEqual([]);
    expect(p.avisos.map((a: { numero: string; motivo: string }) => [a.numero, a.motivo])).toEqual([['10000003', 'CUBIERTO_POR_CASA'], ['10000005', 'CUBIERTO_POR_CASA']]);
    expect(p.cuotaCasa).toMatchObject({ clave: 'UNO-B-204', pagadoHasta: '2026-08', estadoActual: 'SUSPENDER', desdeMes: '2026-09', meses: 4, precioUnitarioCentavos: CUOTA });
    expect(p.cuotaCasa.tagsCubiertos.map((c: { numero: string; titular: string }) => [c.numero, c.titular])).toEqual([['10000003', 'Ana Prueba'], ['10000004', 'José Muestra'], ['10000005', 'Ana Prueba']]);
    // Un proveedor sigue igual (P-2): su propuesta no trae cuota de casa.
    expect((await x.e.api('caja.norte').get(`${V}/cobro/propuesta?titularId=${x.e.ids.titulares.jardines}`)).body.cuotaCasa).toBeUndefined();
  });

  it('AC-4 (Changed-Path Evidence): Ana paga 4 cuotas desde sep ⇒ los 3 TAGs de la casa, incluido el de José, quedan en dic y entran en la carga', async () => {
    expect(await x.entran()).not.toEqual(expect.arrayContaining(['10000004']));
    const borrador = { titularId: x.e.ids.titulares.ana, renglones: [], cuotaCasa: { meses: 4, desde: '2026-09' } };
    const previa = await x.vistaPrevia('caja.norte', borrador);
    expect([previa.status, previa.body.totalCentavos, previa.body.casa]).toEqual([200, 4 * CUOTA, expect.objectContaining({
      clave: 'UNO-B-204', estadoActual: 'SUSPENDER', estadoNuevo: 'AVISAR', pagadoHastaAnterior: '2026-08', pagadoHastaNuevo: '2026-12',
    })]);
    expect(previa.body.renglones).toEqual([expect.objectContaining({ tipo: 'cuota_unidad', tagId: null, unidadClave: 'UNO-B-204', desdeMes: '2026-09', hastaMes: '2026-12', mesesCobrados: 4, pagadoHastaAnterior: '2026-08' })]);
    const r = await x.ticket('caja.norte', borrador, 4 * CUOTA, 'casa-ac4');
    expect([r.status, r.body.casa?.pagadoHastaNuevo]).toEqual([201, '2026-12']);
    folioCuotaAna = String(r.body.folio);
    idCuotaAna = r.body.id;
    expect(await x.pagadoCasa('UNO-B-204')).toBe('2026-12');
    expect(await x.pagados(['10000003', '10000004', '10000005', '10000001'])).toEqual({ 10000003: '2026-12', 10000004: '2026-12', 10000005: '2026-12', 10000001: '2026-11' });
    expect(await x.entran()).toEqual(expect.arrayContaining(['10000003', '10000004', '10000005']));
    // La ficha de José (otro titular de la casa) ya lo ve: el TAG cubierto y la casa al corriente.
    const jose = (await x.e.api('caja.norte').get(`${V}/titulares/${x.e.ids.titulares.jose}`)).body;
    expect(jose.casa).toMatchObject({ clave: 'UNO-B-204', pagadoHasta: '2026-12', estadoCobranza: 'AVISAR', mesesAtraso: 0 });
    expect(jose.tags[0]).toMatchObject({ numero: '10000004', pagadoHasta: '2026-12', cubiertoPorCasa: true });
    const u = (await x.e.api('caja.norte').get(`${V}/unidades/${await x.unidad('UNO-B-204')}`)).body;
    expect(u.casa).toMatchObject({ pagadoHasta: '2026-12', estadoCobranza: 'AVISAR' });
  });

  it('AC-10 (P-17): el PDF lleva "4 cuotas de la casa UNO-B-204" y el detalle trae la casa', async () => {
    const pdf = await x.e.api('caja.norte').get(`${V}/tickets/${idCuotaAna}/pdf`).buffer(true).parse((res, cb) => {
      const trozos: Buffer[] = [];
      res.on('data', (c: Buffer) => trozos.push(c));
      res.on('end', () => cb(null, Buffer.concat(trozos)));
    });
    expect(pdf.status).toBe(200);
    const texto = textoPdf(pdf.body as Buffer);
    expect(texto).toContain('4 cuotas de la casa UNO-B-204');
    expect(texto).toContain('$1,000.00');
    const d = (await x.e.api('caja.norte').get(`${V}/tickets/${idCuotaAna}`)).body;
    expect(d.casa).toMatchObject({ clave: 'UNO-B-204', pagadoHastaAnterior: '2026-08', pagadoHastaNuevo: '2026-12' });
  });

  it('AC-6: casa al corriente ⇒ solo el plástico; el TAG nace con el pagado de la casa y entra en la carga', async () => {
    const borrador = { titularId: x.e.ids.titulares.ana, renglones: [], alta: { tags: [{ numero: '10000071' }] }, extras: { nuevoTag: 1 } };
    const previa = await x.vistaPrevia('caja.norte', borrador);
    expect([previa.status, previa.body.totalCentavos, previa.body.casa?.pagadoHastaNuevo]).toEqual([200, 20000, '2026-12']);
    const r = await x.ticket('caja.norte', borrador, 20000, 'casa-ac6-plastico');
    expect([r.status, r.body.tagsCreados]).toEqual([201, [expect.objectContaining({ numero: '10000071', pagadoHasta: '2026-12' })]]);
    expect(await x.entran()).toContain('10000071');
    // Un TAG nuevo cubierto tampoco se cobra por mensualidad.
    const conMes = await x.vistaPrevia('caja.norte', { ...borrador, alta: { tags: [{ numero: '10000079' }] }, renglones: [{ tagIndiceAlta: 0, esquema: 'mensual', meses: 1 }] });
    expect([conMes.status, conMes.body.codigo, conMes.body.detalles]).toEqual([422, 'TAG_CUBIERTO_POR_CASA', { tagIndiceAlta: 0 }]);
  });

  it('AC-6 (P-6): casa sin pagos ⇒ la venta del plástico exige al menos una cuota', async () => {
    const calle = (await x.db.query("SELECT calle_id FROM unidades WHERE clave = 'UNO-A-101'")).rows[0].calle_id;
    const u = await x.e.api('super.norte').post(`${V}/unidades`, { calleId: calle, edificio: 'C', interior: '301' });
    expect(u.status).toBe(201);
    const alta = { titular: { tipo: 'residente', nombre: 'Casa Nueva Demo', celular: '8710000061', unidadId: u.body.id, tenencia: 'propietario' }, tags: [{ numero: '10000072' }] };
    const sinCuota = await x.vistaPrevia('caja.norte', { alta, renglones: [], extras: { nuevoTag: 1 } });
    expect([sinCuota.status, sinCuota.body.codigo]).toEqual([422, 'CUOTA_CASA_REQUERIDA']);
    const borrador = { alta, renglones: [], extras: { nuevoTag: 1 }, cuotaCasa: { meses: 1 } };
    const r = await x.ticket('caja.norte', borrador, CUOTA + 20000, 'casa-ac6-sin-pagos');
    expect([r.status, r.body.casa?.pagadoHastaNuevo, r.body.tagsCreados[0]?.pagadoHasta]).toEqual([201, '2026-12', '2026-12']);
    expect(await x.pagadoCasa(u.body.clave)).toBe('2026-12');
  });

  it('AC-6 (P-7, sustituido por la spec 026, R4): casa con cuota vencida ⇒ el plástico lleva la cuota vencida; pagándola, nace con el pagado de la casa', async () => {
    // Casa UNO-A-101 atrasada (ago): se escribe consistente, casa y TAGs.
    await x.db.query("UPDATE unidades SET pagado_hasta = '2026-08-01' WHERE clave = 'UNO-A-101'");
    await x.db.query("UPDATE tags SET pagado_hasta = '2026-08-01' WHERE id = ANY ($1)", [[x.tag('10000001'), x.tag('10000002')]]);
    const borrador = { titularId: x.e.ids.titulares.maria, renglones: [], alta: { tags: [{ numero: '10000073' }] }, extras: { nuevoTag: 1 } };
    const sin = await x.ticket('caja.norte', borrador, 20000, 'casa-ac6-suspendida');
    expect([sin.status, sin.body.codigo]).toEqual([422, 'ADEUDO_VENCIDO']);
    const r = await x.ticket('caja.norte', { ...borrador, cuotaCasa: { meses: 3 } }, 20000 + 3 * CUOTA, 'casa-ac6-suspendida-cuota');
    expect([r.status, r.body.tagsCreados[0]?.pagadoHasta]).toEqual([201, '2026-11']);
    expect(await x.entran()).toContain('10000073');
  });

  it('AC-9 (P-9): José paga una cuota de la misma casa: cubre a los dos y el ticket sale a su nombre', async () => {
    const r = await x.ticket('caja.norte', { titularId: x.e.ids.titulares.jose, renglones: [], cuotaCasa: { meses: 1 } }, CUOTA, 'casa-jose');
    expect([r.status, r.body.titular.nombre, r.body.casa?.pagadoHastaAnterior, r.body.casa?.pagadoHastaNuevo]).toEqual([201, 'José Muestra', '2026-12', '2027-01']);
    expect(await x.pagados(['10000003', '10000004', '10000005', '10000071'])).toEqual({ 10000003: '2027-01', 10000004: '2027-01', 10000005: '2027-01', 10000071: '2027-01' });
  });

  it('AC-7: anular la cuota de Ana con una posterior de la casa ⇒ 409; anulando primero la de José, la casa y sus TAGs regresan', async () => {
    const solicitar = (id: string) => x.e.api('caja.norte').post(`${V}/tickets/${id}/solicitar-anulacion`, { motivo: 'Cobro equivocado', devolucion: { montoCentavos: 0 } });
    const primero = await solicitar(idCuotaAna);
    expect([primero.status, primero.body.codigo]).toEqual([409, 'ANULAR_POSTERIOR_PRIMERO']);
    expect(primero.body.mensaje).toContain('misma casa');

    const deJose = (await x.e.api('caja.norte').get(`${V}/tickets?estado=vigente`)).body.items.find((t: { titular: string }) => t.titular === 'José Muestra');
    const s1 = await solicitar(deJose.id);
    expect(s1.status).toBe(201);
    expect((await x.e.api('super.norte').post(`${V}/solicitudes/${s1.body.solicitudId}/aprobar`, {})).status).toBe(200);
    expect(await x.pagadoCasa('UNO-B-204')).toBe('2026-12');

    const s2 = await solicitar(idCuotaAna);
    expect(s2.status).toBe(201);
    expect(s2.body.regresos).toEqual(expect.arrayContaining([expect.objectContaining({ numero: '10000004', pagadoHasta: '2026-08', efecto: 'regresa_pagado' })]));
    expect((await x.e.api('super.norte').post(`${V}/solicitudes/${s2.body.solicitudId}/aprobar`, {})).status).toBe(200);
    expect(await x.pagadoCasa('UNO-B-204')).toBe('2026-08');
    expect(await x.pagados(['10000003', '10000004', '10000005', '10000071'])).toEqual({ 10000003: '2026-08', 10000004: '2026-08', 10000005: '2026-08', 10000071: '2026-08' });
    expect(await x.entran()).not.toEqual(expect.arrayContaining(['10000004']));
    expect(folioCuotaAna).not.toBe('');
  });

  it('AC-9 (P-16): José cambia a la casa UNO-C-301 (pagada hasta dic) ⇒ su TAG toma el pagado de su casa nueva', async () => {
    expect(await x.pagados(['10000004'])).toEqual({ 10000004: '2026-08' });
    const r = await x.e.api('super.norte').patch(`${V}/titulares/${x.e.ids.titulares.jose}`, { unidadId: await x.unidad('UNO-C-301'), celular: '8710000044' });
    expect(r.status).toBe(200);
    expect(r.body.casa).toMatchObject({ clave: 'UNO-C-301', pagadoHasta: '2026-12' });
    expect(r.body.tags[0]).toMatchObject({ numero: '10000004', pagadoHasta: '2026-12', cubiertoPorCasa: true });
    expect([await x.pagadoCasa('UNO-B-204'), await x.pagados(['10000003'])]).toEqual(['2026-08', { 10000003: '2026-08' }]); // la casa anterior no cambia
    const log = (await x.e.api('super.norte').get(`${V}/bitacora?entidad=tag&entidadId=${x.tag('10000004')}`)).body.items as { accion: string; antes: unknown; despues: unknown }[];
    expect(log).toEqual(expect.arrayContaining([expect.objectContaining({ accion: 'espejar_casa', antes: { pagadoHasta: '2026-08' }, despues: expect.objectContaining({ pagadoHasta: '2026-12' }) })]));
  });

  it('AC-9 (P-15): proveedor → residente en una casa: su TAG toma el pagado de la casa, sin adeudo propio; de regreso a proveedor conserva lo que tenía', async () => {
    const jardines = x.e.ids.titulares.jardines;
    const r = await x.e.api('admin.demo').post(`${V}/titulares/${jardines}/tipo`, { tipo: 'residente', unidadId: await x.unidad('UNO-B-204'), tenencia: 'inquilino', motivo: 'Se mudó a la privada' });
    expect([r.status, r.body.tipo]).toEqual([200, 'residente']);
    expect(r.body.tags[0]).toMatchObject({ numero: '10000010', pagadoHasta: '2026-08', cubiertoPorCasa: true, adeudoPrevio: null });
    const log = (await x.e.api('super.norte').get(`${V}/bitacora?entidad=tag&entidadId=${x.tag('10000010')}`)).body.items as { accion: string; antes: unknown; despues: unknown }[];
    expect(log).toEqual(expect.arrayContaining([expect.objectContaining({ accion: 'espejar_casa', antes: { pagadoHasta: '2026-11' }, despues: expect.objectContaining({ pagadoHasta: '2026-08' }) })]));
    const vuelta = await x.e.api('admin.demo').post(`${V}/titulares/${jardines}/tipo`, { tipo: 'proveedor', motivo: 'Regresa a proveedor' });
    expect([vuelta.status, vuelta.body.tags[0]]).toEqual([200, expect.objectContaining({ pagadoHasta: '2026-08', cubiertoPorCasa: false })]);
  });

  it('AC-8 (P-13): de regreso a por TAG cada TAG conserva lo que tenía su casa y las casas quedan sin pagado', async () => {
    const hash = async (): Promise<string> => (await x.db.query("SELECT md5(string_agg(id::text || ':' || coalesce(pagado_hasta::text, '-'), ',' ORDER BY id)) AS h FROM tags")).rows[0].h;
    const antes = await hash();
    const r = await x.modalidad('por_tag');
    expect([r.status, r.body.modalidadCobro, r.body.inicializacionCasas]).toEqual([200, 'por_tag', undefined]);
    expect(await hash()).toBe(antes);
    expect((await x.db.query('SELECT count(pagado_hasta)::int AS n FROM unidades')).rows[0].n).toBe(0);
    // En por TAG la mensualidad del TAG vuelve a cobrarse sola (B-1).
    const t = await x.vistaPrevia('caja.norte', { titularId: x.e.ids.titulares.ana, renglones: [{ tagId: x.tag('10000003'), esquema: 'mensual', meses: 1 }] });
    expect([t.status, t.body.totalCentavos, t.body.casa]).toEqual([200, 9000, undefined]);
    const cuota = await x.vistaPrevia('caja.norte', { titularId: x.e.ids.titulares.ana, renglones: [], cuotaCasa: { meses: 1 } });
    expect([cuota.status, cuota.body.codigo]).toEqual([422, 'CUOTA_CASA_NO_APLICA']);
  });
});

/** AC-4 (R-7): concurrencia en una casa; B-2 (por TAG no toca a los demás de la unidad). */
describe('cobro por casa: concurrencia (spec 008)', () => {
  let x: Awaited<ReturnType<typeof preparar>>;
  beforeAll(async () => {
    x = await preparar(['admin.demo', 'caja.norte', 'caja2.norte']);
  });
  afterAll(async () => {
    await x.db.end();
    await x.e.cerrar();
  });
  const sinErrorDeServidor = (rs: { status: number }[]) => expect(rs.map((r) => r.status).filter((s) => s >= 500)).toEqual([]);

  it('B-2: en por TAG, cobrar a Ana no toca el TAG de José y la casa queda sin pagado', async () => {
    const antes = await x.pagados(['10000004']);
    const r = await x.ticket('caja.norte', { titularId: x.e.ids.titulares.ana, renglones: [{ tagId: x.tag('10000003'), esquema: 'mensual', meses: 1 }] }, 9000, 'b2');
    expect([r.status, r.body.casa]).toEqual([201, undefined]);
    expect(await x.pagados(['10000003', '10000004'])).toEqual({ 10000003: '2027-01', ...antes });
    expect([await x.pagadoCasa('UNO-B-204'), await x.desincronizados()]).toEqual([null, 0]);
    await x.tarifaConCuota();
    expect((await x.modalidad('por_unidad')).status).toBe(200);
    expect(await x.pagadoCasa('UNO-B-204')).toBe('2027-01');
  });

  it('dos titulares de la misma casa pagan a la vez (spec 036): sin 500 (40P01), una cobra y la otra, con la pantalla vieja, da 409 MESES_CAMBIARON; al reintentar con el mes nuevo la casa avanza dos meses', async () => {
    for (let i = 0; i < 4; i++) {
      const antes = (await x.pagadoCasa('UNO-B-204')) as string;
      const [a, m] = antes.split('-').map(Number);
      const mes = (n: number) => new Date(Date.UTC(a, m - 1 + n, 1)).toISOString().slice(0, 7);
      const rs = await Promise.all([
        x.ticketExacto('caja.norte', { titularId: x.e.ids.titulares.ana, renglones: [], cuotaCasa: { meses: 1, desde: mes(1) } }, CUOTA, `carrera-ana-${i}`),
        x.ticketExacto('caja2.norte', { titularId: x.e.ids.titulares.jose, renglones: [], cuotaCasa: { meses: 1, desde: mes(1) } }, CUOTA, `carrera-jose-${i}`),
      ]);
      sinErrorDeServidor(rs);
      expect([i, rs.map((r) => r.status).sort()]).toEqual([i, [201, 409]]);
      const perdedora = rs.findIndex((r) => r.status === 409);
      expect([i, rs[perdedora].body.codigo]).toEqual([i, 'MESES_CAMBIARON']);
      const reintento = await x.ticket(perdedora === 0 ? 'caja.norte' : 'caja2.norte', { titularId: perdedora === 0 ? x.e.ids.titulares.ana : x.e.ids.titulares.jose, renglones: [], cuotaCasa: { meses: 1, desde: mes(2) } }, CUOTA, `carrera-reintento-${i}`);
      expect([i, reintento.status]).toEqual([i, 201]);
      const esperado = mes(2);
      expect([i, await x.pagadoCasa('UNO-B-204')]).toEqual([i, esperado]);
      expect([i, await x.desincronizados()]).toEqual([i, 0]);
    }
  });

  it('cobro de la casa contra conversión de otro titular de la casa: sin 500 y la casa sigue espejada', async () => {
    let tipo = 'residente';
    for (let i = 0; i < 6; i++) {
      tipo = tipo === 'residente' ? 'proveedor' : 'residente';
      const cuerpo = tipo === 'proveedor'
        ? { tipo, celular: '8710000044', motivo: `Concurrencia ${i}` }
        : { tipo, unidadId: await x.unidad('UNO-B-204'), motivo: `Concurrencia ${i}` };
      const desde = await x.siguienteDeLaCasa(); // spec 036: antes de la carrera, nunca dentro
      const rs = await Promise.all([
        x.e.api('admin.demo').post(`${V}/titulares/${x.e.ids.titulares.jose}/tipo`, cuerpo),
        x.ticketExacto('caja.norte', { titularId: x.e.ids.titulares.ana, renglones: [], cuotaCasa: { meses: 1, desde } }, CUOTA, `carrera-conv-${i}`),
      ]);
      sinErrorDeServidor(rs);
      expect([i, rs[0].status, rs[1].status]).toEqual([i, 200, 201]);
      expect([i, await x.desincronizados()]).toEqual([i, 0]);
    }
  });
});

/**
 * Anulaciones entre modalidades (revisión de la 008): F-1 (la cuota de una casa no se anula fuera de por casa), P-19 (un ticket
 * por TAG previo no se anula si su TAG hoy lo cubre una casa) y F-3 (cambio de modalidad contra cobros).
 */
describe('cobro por casa: anulaciones entre modalidades (spec 008)', () => {
  let x: Awaited<ReturnType<typeof preparar>>;
  beforeAll(async () => {
    x = await preparar(['admin.demo', 'super.norte', 'caja.norte']);
  });
  afterAll(async () => {
    await x.db.end();
    await x.e.cerrar();
  });
  afterEach(async () => {
    expect(await x.desincronizados()).toBe(0);
  });
  const solicitar = (id: string) => x.e.api('caja.norte').post(`${V}/tickets/${id}/solicitar-anulacion`, { motivo: 'Cobro equivocado', devolucion: { montoCentavos: 0 } });
  const aprobar = (id: string) => x.e.api('super.norte').post(`${V}/solicitudes/${id}/aprobar`, {});
  const cobrarMes = async (titularId: string, numero: string, llave: string) => {
    const borrador = { titularId, renglones: [{ tagId: x.tag(numero), esquema: 'mensual', meses: 1 }] };
    const previa = await x.vistaPrevia('caja.norte', borrador);
    expect(previa.status).toBe(200);
    const r = await x.ticket('caja.norte', borrador, previa.body.totalCentavos, llave);
    expect(r.status).toBe(201);
    return r.body.id as string;
  };
  let idCuota = '';
  let idSolicitudCuota = '';

  it('P-19: el ticket por TAG de antes de cobrar por casa no se anula si su TAG hoy lo cubre la casa ⇒ 409 ANULAR_DESDE_LA_CASA; el de un TAG no cubierto sí', async () => {
    const deAna = await cobrarMes(x.e.ids.titulares.ana, '10000003', 'd2-ana'); // por TAG: 2026-12 → 2027-01
    const deJardines = await cobrarMes(x.e.ids.titulares.jardines, '10000010', 'd2-jardines'); // proveedor: 2026-11 → 2026-12
    await x.tarifaConCuota();
    expect((await x.modalidad('por_unidad')).status).toBe(200);
    expect([await x.pagadoCasa('UNO-B-204'), await x.pagados(['10000003', '10000004'])]).toEqual(['2027-01', { 10000003: '2027-01', 10000004: '2027-01' }]);

    const r = await solicitar(deAna);
    expect([r.status, r.body.codigo, r.body.detalles?.tagId]).toEqual([409, 'ANULAR_DESDE_LA_CASA', x.tag('10000003')]);
    expect(r.body.mensaje).toContain('casa');
    expect((await x.db.query('SELECT count(*)::int AS n FROM solicitudes WHERE ticket_id = $1', [deAna])).rows[0].n).toBe(0);
    expect([await x.pagadoCasa('UNO-B-204'), await x.pagados(['10000003', '10000004'])]).toEqual(['2027-01', { 10000003: '2027-01', 10000004: '2027-01' }]);

    // Un TAG que ninguna casa cubre (proveedor) se anula igual que en por TAG.
    const s = await solicitar(deJardines);
    expect(s.status).toBe(201);
    expect((await aprobar(s.body.solicitudId)).status).toBe(200);
    expect(await x.pagados(['10000010'])).toEqual({ 10000010: '2026-11' });
  });

  it('F-1: la cuota de la casa no se anula ya de regreso en por TAG ⇒ 409 ANULAR_CUOTA_FUERA_DE_MODALIDAD; ni la casa ni los TAGs cambian', async () => {
    const cuota = await x.ticket('caja.norte', { titularId: x.e.ids.titulares.ana, renglones: [], cuotaCasa: { meses: 1 } }, CUOTA, 'f1-cuota');
    expect([cuota.status, cuota.body.casa?.pagadoHastaNuevo]).toEqual([201, '2027-02']);
    idCuota = cuota.body.id;
    // La solicitud se pide aún en por casa; se autoriza ya de regreso en por TAG.
    const s = await solicitar(idCuota);
    expect(s.status).toBe(201);
    idSolicitudCuota = s.body.solicitudId;

    expect((await x.modalidad('por_tag')).status).toBe(200);
    await cobrarMes(x.e.ids.titulares.ana, '10000003', 'f1-ana'); // por TAG: 2027-02 → 2027-03
    const antes = await x.pagados(['10000003', '10000004']);
    expect(antes).toEqual({ 10000003: '2027-03', 10000004: '2027-02' });

    const a = await aprobar(idSolicitudCuota);
    expect([a.status, a.body.codigo]).toEqual([409, 'ANULAR_CUOTA_FUERA_DE_MODALIDAD']);
    expect(await x.pagados(['10000003', '10000004'])).toEqual(antes);
    expect((await x.db.query('SELECT count(pagado_hasta)::int AS n FROM unidades')).rows[0].n).toBe(0);
    expect((await x.db.query('SELECT estado FROM tickets WHERE id = $1', [idCuota])).rows[0].estado).toBe('vigente');
    expect((await x.db.query('SELECT estado FROM solicitudes WHERE id = $1', [idSolicitudCuota])).rows[0].estado).toBe('pendiente');
    // La bandeja sigue respondiendo (el efecto de esa solicitud queda vacío).
    const bandeja = await x.e.api('super.norte').get(`${V}/solicitudes?estado=pendiente`);
    expect([bandeja.status, bandeja.body.items.find((i: { id: string }) => i.id === idSolicitudCuota)?.regresos]).toEqual([200, []]);

    // Rechazada esa solicitud, pedir otra también da 409 y no crea nada.
    expect((await x.e.api('super.norte').post(`${V}/solicitudes/${idSolicitudCuota}/rechazar`, { motivo: 'Ya no cobra por casa' })).status).toBe(200);
    const otra = await solicitar(idCuota);
    expect([otra.status, otra.body.codigo]).toEqual([409, 'ANULAR_CUOTA_FUERA_DE_MODALIDAD']);
    expect(await x.pagados(['10000003', '10000004'])).toEqual(antes);
  });

  it('F-3: cambiar la modalidad mientras se cobra la casa: sin 500 (40P01) y nada queda desincronizado', async () => {
    let destino: 'por_unidad' | 'por_tag' = 'por_unidad';
    for (let i = 0; i < 6; i++) {
      const desde = await x.siguienteDeLaCasa(); // spec 036: antes de la carrera, nunca dentro
      const rs = await Promise.all([
        x.modalidad(destino),
        x.ticketExacto('caja.norte', { titularId: x.e.ids.titulares.ana, renglones: [], cuotaCasa: { meses: 1, desde } }, CUOTA, `f3-cuota-${i}`),
      ]);
      expect([i, rs[0].status, rs[1].status >= 500]).toEqual([i, 200, false]);
      // Cobró (201), la modalidad cambió antes o durante (MODALIDAD_CAMBIO, CUOTA_CASA_NO_APLICA) o la casa se reinicializó (MESES_CAMBIARON); nunca DESDE_REQUERIDO.
      const codigo = rs[1].status === 201 ? 'CREADO' : rs[1].body.codigo;
      expect([i, ['CREADO', 'MODALIDAD_CAMBIO', 'CUOTA_CASA_NO_APLICA', 'MESES_CAMBIARON'].includes(codigo), codigo]).toEqual([i, true, codigo]);
      expect([i, await x.desincronizados()]).toEqual([i, 0]);
      destino = destino === 'por_unidad' ? 'por_tag' : 'por_unidad';
    }
  });

  it('R-7: cambiar la modalidad mientras un titular cambia de tipo y otro de casa: sin 500 (40P01) y nada queda desincronizado', async () => {
    let destino: 'por_unidad' | 'por_tag' = 'por_unidad';
    let tipo = 'residente';
    const casas = ['UNO-B-204', 'UNO-A-101'];
    for (let i = 0; i < 6; i++) {
      tipo = tipo === 'residente' ? 'proveedor' : 'residente';
      const conversion = tipo === 'proveedor'
        ? { tipo, celular: '8710000044', motivo: `Modalidad ${i}` }
        : { tipo, unidadId: await x.unidad('UNO-B-204'), motivo: `Modalidad ${i}` };
      const rs = await Promise.all([
        x.modalidad(destino),
        x.e.api('admin.demo').post(`${V}/titulares/${x.e.ids.titulares.jose}/tipo`, conversion),
        x.e.api('super.norte').patch(`${V}/titulares/${x.e.ids.titulares.maria}`, { unidadId: await x.unidad(casas[i % 2]), celular: '8710000055' }),
      ]);
      expect([i, rs.map((r) => r.status)]).toEqual([i, [200, 200, 200]]);
      expect([i, await x.desincronizados()]).toEqual([i, 0]);
      destino = destino === 'por_unidad' ? 'por_tag' : 'por_unidad';
    }
  });
});

/**
 * Spec 038, fix D: anular el pago de un TAG ya repuesto exige anular antes la reposición (ANULAR_POSTERIOR_PRIMERO), salvo que la casa cubra al
 * titular: entonces el pagado hasta es de la casa y la reposición no lo hereda, y se anula como siempre.
 */
describe('cobro por casa: anular el pago de un TAG repuesto (spec 038 D)', () => {
  let x: Awaited<ReturnType<typeof preparar>>;
  beforeAll(async () => {
    x = await preparar(['admin.demo', 'super.norte', 'caja.norte']);
  });
  afterAll(async () => {
    await x.db.end();
    await x.e.cerrar();
  });
  const solicitar = (id: string) => x.e.api('admin.demo').post(`${V}/tickets/${id}/solicitar-anulacion`, { motivo: 'Cobro equivocado', devolucion: { montoCentavos: 0 } });
  const cobrar = async (borrador: object, llave: string) => {
    const previa = await x.vistaPrevia('caja.norte', borrador);
    expect(previa.status).toBe(200);
    const r = await x.ticket('caja.norte', borrador, previa.body.totalCentavos, llave);
    expect([r.status, r.body.codigo]).toEqual([201, undefined]);
    return r.body as { id: string; folio: number };
  };
  const pagar = (titularId: string, numero: string, llave: string) => cobrar({ titularId, renglones: [{ tagId: x.tag(numero), esquema: 'mensual', meses: 1 }] }, llave);
  const reponer = (titularId: string, numero: string, nuevo: string, llave: string) => cobrar({ titularId, renglones: [], extras: { reposicion: [{ tagAnteriorId: x.tag(numero), numeroNuevo: nuevo }] } }, llave);

  it('un proveedor (ninguna casa lo cubre) recibe el 409; el residente cubierto por su casa queda como siempre, sin ANULAR_POSTERIOR_PRIMERO por la reposición', async () => {
    // El residente paga por TAG antes de pasar a cobrar por casa; el proveedor ya paga una mensualidad más.
    const deAna = await pagar(x.e.ids.titulares.ana, '10000003', 'd7-ana');
    await x.tarifaConCuota();
    expect((await x.modalidad('por_unidad')).status).toBe(200);

    const deJardines = await pagar(x.e.ids.titulares.jardines, '10000010', 'd7-jardines');
    const repoJardines = await reponer(x.e.ids.titulares.jardines, '10000010', '10000796', 'd7-jardines-repo');
    const proveedor = await solicitar(deJardines.id);
    expect([proveedor.status, proveedor.body.codigo, proveedor.body.mensaje]).toEqual([
      409, 'ANULAR_POSTERIOR_PRIMERO', `Primero hay que anular el ticket ${repoJardines.folio}, que repuso el TAG 10000010.`,
    ]);

    await reponer(x.e.ids.titulares.ana, '10000003', '10000797', 'd7-ana-repo');
    const residente = await solicitar(deAna.id);
    expect([residente.status, residente.body.codigo]).not.toContainEqual('ANULAR_POSTERIOR_PRIMERO');
    expect(residente.status).not.toBe(500);
  });
});
