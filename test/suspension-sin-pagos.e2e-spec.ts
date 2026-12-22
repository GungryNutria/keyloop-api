import ExcelJS from 'exceljs';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';
import { escenarioHttp } from './arnes';

/**
 * Spec 027: suspensión automática de lo que nunca ha registrado un pago (R1, R2; P1 a P4). Hoy 2026-12-05 (`KEYLOOP_HOY`), día de
 * inicio 1: H = 2026-12. Invariante: después de cada camino, el conteo de solo lectura (`scripts/conteo-sin-pagos.sql`) da 0 (nada
 * cobrable queda sin pagos y sin suspender, y nada de eso está en la última carga). Datos ficticios (F1 y números 3000xxxx).
 */
const V = '/api/v1';
const H = '2026-12';
const MOTIVO = 'Suspensión automática: sin pagos registrados';
const CONTEO = readFileSync(join(__dirname, '..', 'scripts', 'conteo-sin-pagos.sql'), 'utf8');

type Fila = (string | number)[];
async function xlsx(hojas: Record<string, Fila[]>): Promise<Buffer> {
  const libro = new ExcelJS.Workbook();
  for (const [nombre, filas] of Object.entries(hojas)) {
    const ws = libro.addWorksheet(nombre);
    filas.forEach((f) => ws.addRow(f));
  }
  return Buffer.from(await libro.xlsx.writeBuffer());
}

interface Conteo { privada: string; tags_sin_pagos: number; casas_sin_pagos: number; en_ultima_carga: number; ya_automaticos: number; visitas_especiales_sin_pagos: number }

async function preparar(usuarios: string[]) {
  const e = await escenarioHttp(usuarios);
  const db = new Client({ connectionString: e.base.urlAdmin });
  await db.connect();
  /** El script tal cual (varias sentencias); la fila de cada privada. */
  const conteo = async (): Promise<Conteo[]> => {
    const resultados = (await db.query(CONTEO)) as unknown as { fields?: { name: string }[]; rows: Conteo[] }[];
    return (resultados.find((r) => r.fields?.some((f) => f.name === 'tags_sin_pagos')) as { rows: Conteo[] }).rows;
  };
  const pendientes = async (): Promise<number> => (await conteo()).reduce((a, f) => a + f.tags_sin_pagos + f.casas_sin_pagos + f.en_ultima_carga, 0);
  const tag = async (numero: string) =>
    (await db.query("SELECT id, to_char(suspendido_desde, 'YYYY-MM') AS suspendido, to_char(pagado_hasta, 'YYYY-MM') AS pagado, estado_admin FROM tags WHERE privada_id = $1 AND numero = $2", [e.ids.privadas.norte, numero])).rows[0] as
      { id: string; suspendido: string | null; pagado: string | null; estado_admin: string };
  const bitacora = async (entidad: string, id: string) =>
    (await db.query('SELECT accion, motivo, usuario_id, autor_sistema, antes, despues FROM bitacora WHERE entidad = $1 AND entidad_id = $2 ORDER BY id', [entidad, id])).rows as
      { accion: string; motivo: string | null; usuario_id: string | null; autor_sistema: string | null; antes: Record<string, unknown>; despues: Record<string, unknown> }[];
  const vistaPrevia = (u: string, borrador: object) => e.api(u).post(`${V}/cobro/vista-previa`, { metodo: 'efectivo', ...borrador });
  const cobrar = async (u: string, borrador: object, llave: string) => {
    const p = await vistaPrevia(u, borrador);
    expect(p.status).toBe(200);
    return e.api(u).post(`${V}/tickets`, { metodo: 'efectivo', ...borrador, totalEsperadoCentavos: p.body.totalCentavos }).set('Idempotency-Key', llave);
  };
  const estadoTag = (u: string, id: string, accion: string, motivo = 'Prueba 027') => e.api(u).post(`${V}/tags/${id}/estado`, { accion, motivo });
  const enCarga = async (): Promise<string[]> => {
    const v = (await e.api('super.norte').post(`${V}/cargas/vista-previa`)).body as { entran: { numero: string }[] };
    return v.entran.map((x) => x.numero);
  };
  const importar = async (hojas: Record<string, Fila[]>) => {
    const r = await e.api('admin.demo').enviarArchivo(`${V}/importaciones`, await xlsx(hojas), 'spec027.xlsx');
    expect([r.status, r.body.conteos?.conError]).toEqual([201, 0]);
    const c = await e.api('admin.demo').post(`${V}/importaciones/${r.body.id}/confirmar`);
    expect([c.status, c.body.estado]).toEqual([200, 'confirmada']);
  };
  return { e, db, conteo, pendientes, tag, bitacora, vistaPrevia, cobrar, estadoTag, enCarga, importar };
}

describe('spec 027: suspensión automática sin pagos (por TAG)', () => {
  let x: Awaited<ReturnType<typeof preparar>>;
  beforeAll(async () => {
    x = await preparar(['admin.demo', 'super.norte', 'caja.norte']);
    // Spec 026: María debe oct y nov de 10000002 y no da de alta otro TAG sin pagarlos; aquí queda al corriente para probar el alta.
    await x.db.query("UPDATE tags SET pagado_hasta = '2026-12-01' WHERE id = ANY ($1)", [[x.e.ids.tags['norte:10000001'], x.e.ids.tags['norte:10000002']]]);
    expect(await x.pendientes()).toBe(0); // F1 no trae nada cobrable sin pagos
  });
  afterAll(async () => {
    await x.db.end();
    await x.e.cerrar();
  });
  afterEach(async () => {
    expect(await x.pendientes()).toBe(0);
  });

  const maria = () => x.e.ids.titulares.maria;
  const plastico = (numero: string, renglones: object[] = []) => ({ titularId: maria(), alta: { tags: [{ numero }] }, renglones, extras: { nuevoTag: 1 } });

  it('AC-2: la vista previa avisa qué TAG nace suspendido (sin mes); con mes, ninguno', async () => {
    const sinMes = await x.vistaPrevia('caja.norte', plastico('30000001'));
    expect([sinMes.status, sinMes.body.tagsNacenSuspendidos, sinMes.body.totalCentavos]).toEqual([200, ['30000001'], 20000]);
    const sinNumero = await x.vistaPrevia('caja.norte', plastico(''));
    expect(sinNumero.body.tagsNacenSuspendidos).toEqual(['']);
    const conMes = await x.vistaPrevia('caja.norte', plastico('30000001', [{ tagIndiceAlta: 0, esquema: 'mensual', meses: 1 }]));
    expect(conMes.body.tagsNacenSuspendidos).toEqual([]);
  });

  it('AC-2, AC-8: el plástico vendido sin mes nace suspendido en el mismo ticket, con su bitácora automática; no entra a la carga (AC-6)', async () => {
    const r = await x.cobrar('caja.norte', plastico('30000001'), 'sp-alta-1');
    expect(r.status).toBe(201);
    const t = await x.tag('30000001');
    expect([t.suspendido, t.pagado]).toEqual([H, null]);
    expect((await x.bitacora('tag', t.id)).map((b) => [b.accion, b.motivo, b.usuario_id, b.despues.automatica ?? null])).toEqual([
      ['crear', null, x.e.ids.usuarios['caja.norte'], null],
      ['suspender', MOTIVO, x.e.ids.usuarios['caja.norte'], true],
    ]);
    const ficha = (await x.e.api('caja.norte').get(`${V}/titulares/${maria()}`)).body;
    expect(ficha.tags.find((g: { numero: string }) => g.numero === '30000001').suspendido).toEqual({ desde: H, vigente: true, adeudoPrevio: null, automatica: true });
    const historial = (await x.e.api('super.norte').get(`${V}/titulares/${maria()}/historial`)).body as { frase?: string; texto?: string }[];
    expect(JSON.stringify(historial)).toContain('TAG 30000001: suspendido automáticamente (sin pagos)');
    expect(await x.enCarga()).not.toContain('30000001');
  });

  it('AC-7 (P1): la caja propone el mes en curso; «Reanudar» no lo deja entrar gratis; cobrar menos que H no lo reactiva', async () => {
    const t = await x.tag('30000001');
    const propuesta = (await x.e.api('caja.norte').get(`${V}/cobro/propuesta?titularId=${maria()}`)).body;
    expect(propuesta.renglones.find((r: { numero: string }) => r.numero === '30000001')).toMatchObject({ desdeMes: H, meses: 1, estadoActual: 'SIN_PAGO', reactivaSuspension: true });
    expect(propuesta.avisos.find((a: { numero: string }) => a.numero === '30000001')).toBeUndefined();
    const reanudar = await x.estadoTag('super.norte', t.id, 'reanudar');
    expect([reanudar.status, reanudar.body.codigo]).toEqual([422, 'REACTIVAR_COBRANDO']);
    expect((await x.tag('30000001')).suspendido).toBe(H);
    const atrasado = await x.vistaPrevia('caja.norte', { titularId: maria(), renglones: [{ tagId: t.id, esquema: 'mensual', desde: '2026-11', meses: 1 }] });
    expect([atrasado.status, atrasado.body.codigo, atrasado.body.detalles]).toEqual([422, 'TAG_SUSPENDIDO', { tagId: t.id, automatica: true, periodo: H }]);
    // Saltarse H tampoco: con P nulo cualquier `desde` es consecutivo, pero el renglón debe cubrir el mes en curso.
    const adelantado = await x.vistaPrevia('caja.norte', { titularId: maria(), renglones: [{ tagId: t.id, esquema: 'mensual', desde: '2027-01', meses: 2 }] });
    expect([adelantado.status, adelantado.body.codigo, adelantado.body.detalles]).toEqual([422, 'TAG_SUSPENDIDO', { tagId: t.id, automatica: true, periodo: H }]);
    // Reponerlo no lo reactiva: primero se cobra.
    const repone = await x.vistaPrevia('caja.norte', { titularId: maria(), renglones: [], extras: { reposicion: [{ tagAnteriorId: t.id, numeroNuevo: '30000002' }] } });
    expect([repone.status, repone.body.codigo, repone.body.detalles]).toEqual([422, 'TAG_SUSPENDIDO', { tagId: t.id, automatica: true }]);
    expect(repone.body.mensaje).toContain('cóbralo primero');
  });

  it('AC-7 (P1): el cajero cobra el mes en curso y el ticket quita la suspensión: entra a la carga', async () => {
    const t = await x.tag('30000001');
    const r = await x.cobrar('caja.norte', { titularId: maria(), renglones: [{ tagId: t.id, esquema: 'mensual', meses: 1 }] }, 'sp-reactiva-1');
    expect(r.status).toBe(201);
    expect(await x.tag('30000001')).toMatchObject({ suspendido: null, pagado: H });
    const ultima = (await x.bitacora('tag', t.id)).pop();
    expect(ultima).toMatchObject({ accion: 'reanudar', usuario_id: x.e.ids.usuarios['caja.norte'], despues: { suspendidoDesde: null, pagadoHasta: H, automatica: true } });
    expect(ultima?.motivo).toContain(`ticket ${r.body.folio}`);
    expect(await x.enCarga()).toContain('30000001');
    // Las propuestas del portal y de los avisos no lo ofrecían (la reactivación es en la caja): solo la de la caja lo marca.
    expect((await x.e.api('caja.norte').get(`${V}/cobro/propuesta?titularId=${maria()}`)).body.renglones.some((g: { reactivaSuspension?: boolean }) => g.reactivaSuspension)).toBe(false);
    folioReactivacion = r.body.id;
  });
  let folioReactivacion = '';

  it('AC-5: anular su primer cobro lo deja otra vez sin pagos: vuelve a quedar suspendido automáticamente', async () => {
    const s = await x.e.api('caja.norte').post(`${V}/tickets/${folioReactivacion}/solicitar-anulacion`, { motivo: 'Prueba 027' });
    expect(s.status).toBe(201);
    expect((await x.e.api('super.norte').post(`${V}/solicitudes/${s.body.solicitudId}/aprobar`, {})).status).toBe(200);
    const t = await x.tag('30000001');
    expect([t.suspendido, t.pagado]).toEqual([H, null]);
    expect((await x.bitacora('tag', t.id)).pop()).toMatchObject({ accion: 'suspender', motivo: MOTIVO, usuario_id: x.e.ids.usuarios['super.norte'], despues: { automatica: true } });
  });

  it('AC-7: una suspensión manual sigue igual: la caja no la propone ni la cobra (422 TAG_SUSPENDIDO)', async () => {
    const id = x.e.ids.tags['norte:10000001'];
    await x.db.query("UPDATE tags SET suspendido_desde = '2026-12-01' WHERE id = $1", [id]); // P = 2026-12: manual
    const propuesta = (await x.e.api('caja.norte').get(`${V}/cobro/propuesta?titularId=${maria()}`)).body;
    expect(propuesta.avisos.find((a: { tagId: string }) => a.tagId === id)?.motivo).toBe('SUSPENDIDO');
    const r = await x.vistaPrevia('caja.norte', { titularId: maria(), renglones: [{ tagId: id, esquema: 'mensual', meses: 1 }] });
    expect([r.status, r.body.codigo, r.body.detalles]).toEqual([422, 'TAG_SUSPENDIDO', { tagId: id }]);
    await x.db.query('UPDATE tags SET suspendido_desde = NULL WHERE id = $1', [id]);
  });

  it('AC-5: cancelar un automático le quita la suspensión sin regalarle meses; al reactivarlo vuelve suspendido', async () => {
    const { id } = await x.tag('30000001');
    expect((await x.estadoTag('super.norte', id, 'cancelar')).status).toBe(200);
    expect(await x.tag('30000001')).toMatchObject({ suspendido: null, pagado: null, estado_admin: 'cancelado' });
    expect((await x.estadoTag('super.norte', id, 'reactivar')).status).toBe(200);
    expect(await x.tag('30000001')).toMatchObject({ suspendido: H, pagado: null, estado_admin: 'activo' });
    expect((await x.bitacora('tag', id)).slice(-4).map((b) => [b.accion, b.despues.automatica ?? null])).toEqual([['reanudar', true], ['cancelar', null], ['reactivar', null], ['suspender', true]]);
  });

  it('AC-3 (P3): el personal especial con precio que da de alta un supervisor nace suspendido (alta del titular y TAG nuevo)', async () => {
    const tarifa = (await x.e.api('admin.demo').get(`${V}/tarifas/vigente`)).body;
    const { id, vigenteDesde, ...precios } = tarifa;
    expect(id && vigenteDesde).toBeTruthy();
    expect((await x.e.api('admin.demo').post(`${V}/tarifas`, { ...precios, mensualPersonalEspecial: 5000 })).status).toBe(201);
    const r = await x.e.api('super.norte').post(`${V}/titulares`, { tipo: 'personal_especial', nombre: 'Especial 027', celular: '8710000270', tags: [{ numero: '30000010' }] });
    expect(r.status).toBe(201);
    expect(r.body.tags[0]).toMatchObject({ numero: '30000010', sinCobro: false, pagadoHasta: null, suspendido: { desde: H, automatica: true } });
    const otro = await x.e.api('super.norte').post(`${V}/titulares/${r.body.id}/tags`, { numero: '30000011' });
    expect(otro.body.tags.find((g: { numero: string }) => g.numero === '30000011')).toMatchObject({ suspendido: { desde: H, automatica: true } });
  });

  it('AC-5: volver a cobrar un TAG que era sin cobro (cambio de tipo) lo suspende; dejar de cobrarlo le quita la automática', async () => {
    const visita = x.e.ids.titulares.visita;
    const a = await x.e.api('admin.demo').post(`${V}/titulares/${visita}/tipo`, { tipo: 'proveedor', motivo: 'Prueba 027', celular: '8710000271' });
    expect(a.status).toBe(200);
    expect(await x.tag('10000040')).toMatchObject({ suspendido: H, pagado: null });
    const b = await x.e.api('admin.demo').post(`${V}/titulares/${visita}/tipo`, { tipo: 'visita_programada', motivo: 'Prueba 027' });
    expect(b.status).toBe(200);
    expect(await x.tag('10000040')).toMatchObject({ suspendido: null, pagado: null });
  });

  it('AC-4: la importación suspende los TAGs sin fecha de pago (no las visitas ni el personal especial: P5); P4: con fecha se reactiva, la manual no se toca', async () => {
    const titulares: Fila[] = [
      ['clave_externa', 'tipo', 'nombre', 'celular'],
      ['P-27', 'proveedor', 'Proveedor 027', '8710000272'],
      ['V-27', 'visita_programada', 'Visita 027', ''],
    ];
    await x.importar({
      Titulares: titulares,
      Tags: [['numero', 'titular', 'pagado_hasta'], ['30000020', 'P-27', ''], ['30000021', 'P-27', '2026-12'], ['30000022', 'V-27', '']],
    });
    expect([(await x.tag('30000020')).suspendido, (await x.tag('30000021')).suspendido, (await x.tag('30000022')).suspendido]).toEqual([H, null, null]);
    const suspendido = await x.bitacora('tag', (await x.tag('30000020')).id);
    expect(suspendido.pop()).toMatchObject({ accion: 'suspender', motivo: MOTIVO, usuario_id: x.e.ids.usuarios['admin.demo'], despues: { automatica: true } });
    // P5: la visita importada queda como antes (con cobro y sin pagos) y el conteo la muestra aparte.
    expect((await x.conteo()).find((f) => f.privada === 'Demo Norte')?.visitas_especiales_sin_pagos).toBe(1);

    await x.db.query("UPDATE tags SET suspendido_desde = '2026-12-01' WHERE id = $1", [(await x.tag('30000021')).id]); // manual (con pagos)
    await x.importar({ Tags: [['numero', 'titular', 'pagado_hasta'], ['30000020', 'P-27', '2026-12'], ['30000021', 'P-27', '2027-01']] });
    expect(await x.tag('30000020')).toMatchObject({ suspendido: null, pagado: H });
    expect(await x.tag('30000021')).toMatchObject({ suspendido: H, pagado: '2027-01' });
    expect((await x.bitacora('tag', (await x.tag('30000020')).id)).pop()).toMatchObject({ accion: 'reanudar', despues: { suspendidoDesde: null, pagadoHasta: H, automatica: true } });
  });
});

describe('spec 027: suspensión automática sin pagos (por casa, P2)', () => {
  let x: Awaited<ReturnType<typeof preparar>>;
  let unidad = '';
  let titular = '';
  beforeAll(async () => {
    x = await preparar(['admin.demo', 'super.norte', 'caja.norte']);
    const tarifa = (await x.e.api('admin.demo').get(`${V}/tarifas/vigente`)).body;
    const { id, vigenteDesde, ...precios } = tarifa;
    expect(id && vigenteDesde).toBeTruthy();
    expect((await x.e.api('admin.demo').post(`${V}/tarifas`, { ...precios, mensualUnidad: 25000 })).status).toBe(201);
    expect((await x.e.api('admin.demo').patch(`${V}/configuracion`, { modalidadCobro: 'por_unidad' })).status).toBe(200);
    expect(await x.pendientes()).toBe(0);
  });
  afterAll(async () => {
    await x.db.end();
    await x.e.cerrar();
  });
  afterEach(async () => {
    expect(await x.pendientes()).toBe(0);
  });

  it('AC-4 (P2): una casa importada sin pagos queda suspendida con sus TAGs cubiertos (espejo), con su bitácora automática', async () => {
    await x.importar({
      Titulares: [['clave_externa', 'tipo', 'nombre', 'celular', 'calle', 'edificio', 'interior', 'tenencia'], ['R-27', 'residente', 'Residente 027', '8710000273', 'Calle Uno', '', '927', 'propietario']],
      Tags: [['numero', 'titular', 'pagado_hasta'], ['30000030', 'R-27', ''], ['30000031', 'R-27', '']],
    });
    const casa = (await x.db.query("SELECT id, to_char(suspendida_desde, 'YYYY-MM') AS s, pagado_hasta FROM unidades WHERE privada_id = $1 AND interior = '927'", [x.e.ids.privadas.norte])).rows[0];
    unidad = casa.id;
    expect([casa.s, casa.pagado_hasta]).toEqual([H, null]);
    expect([(await x.tag('30000030')).suspendido, (await x.tag('30000031')).suspendido]).toEqual([H, H]);
    expect((await x.bitacora('unidad', unidad)).map((b) => [b.accion, b.motivo, b.despues.automatica])).toEqual([['suspender', MOTIVO, true]]);
    expect((await x.bitacora('tag', (await x.tag('30000030')).id)).pop()).toMatchObject({ accion: 'suspender', despues: { suspendidoDesde: H, unidadId: unidad, automatica: true } });
    titular = (await x.db.query("SELECT id FROM titulares WHERE clave_externa = 'R-27'")).rows[0].id;
  });

  it('AC-7 (P1): la caja propone la cuota del mes en curso; «Reanudar» la casa da 422; el cajero la cobra y quita la suspensión de la casa y sus TAGs', async () => {
    const propuesta = (await x.e.api('caja.norte').get(`${V}/cobro/propuesta?titularId=${titular}`)).body;
    expect(propuesta.cuotaCasa).toMatchObject({ unidadId: unidad, desdeMes: H, meses: 1, reactivaSuspension: true });
    expect(propuesta.avisos.map((a: { motivo: string }) => a.motivo)).toEqual(['CUBIERTO_POR_CASA', 'CUBIERTO_POR_CASA']);
    const reanudar = await x.e.api('super.norte').post(`${V}/unidades/${unidad}/estado`, { accion: 'reanudar', motivo: 'Prueba 027' });
    expect([reanudar.status, reanudar.body.codigo]).toEqual([422, 'REACTIVAR_COBRANDO']);
    const adelantada = await x.vistaPrevia('caja.norte', { titularId: titular, renglones: [], cuotaCasa: { desde: '2027-01', meses: 1 } });
    expect([adelantada.status, adelantada.body.codigo, adelantada.body.detalles]).toEqual([422, 'CASA_SUSPENDIDA', { unidadId: unidad, automatica: true, periodo: H }]);
    const r = await x.cobrar('caja.norte', { titularId: titular, renglones: [], cuotaCasa: { meses: 1 } }, 'sp-casa-1');
    expect(r.status).toBe(201);
    const casa = (await x.db.query("SELECT suspendida_desde, to_char(pagado_hasta, 'YYYY-MM') AS p FROM unidades WHERE id = $1", [unidad])).rows[0];
    expect([casa.suspendida_desde, casa.p]).toEqual([null, H]);
    expect(await x.tag('30000030')).toMatchObject({ suspendido: null, pagado: H });
    expect((await x.bitacora('unidad', unidad)).pop()).toMatchObject({ accion: 'reanudar', despues: { suspendidaDesde: null, pagadoHasta: H, automatica: true } });
    expect(await x.enCarga()).toEqual(expect.arrayContaining(['30000030', '30000031']));
  });

  it('R1 (P2): entrar a una casa que nunca ha pagado (cambio de casa o conversión a residente) la suspende con los TAGs que llegan', async () => {
    const calleId = (await x.db.query("SELECT id FROM calles WHERE privada_id = $1 AND clave_corta = 'UNO'", [x.e.ids.privadas.norte])).rows[0].id;
    const nueva = async (interior: string): Promise<string> => {
      const r = await x.e.api('admin.demo').post(`${V}/unidades`, { calleId, edificio: 'C', interior });
      expect(r.status).toBe(201);
      return r.body.id;
    };
    const casaDe = async (id: string) => (await x.db.query("SELECT to_char(suspendida_desde, 'YYYY-MM') AS s, pagado_hasta FROM unidades WHERE id = $1", [id])).rows[0];

    // María (residente de UNO-A-101, con cuota) se cambia a una casa sin pagos: sus TAGs toman el P nulo y la casa queda suspendida.
    const c1 = await nueva('301');
    const editar = await x.e.api('super.norte').patch(`${V}/titulares/${x.e.ids.titulares.maria}`, { unidadId: c1 });
    expect(editar.status).toBe(200);
    expect(await casaDe(c1)).toEqual({ s: H, pagado_hasta: null });
    expect(await x.tag('10000001')).toMatchObject({ suspendido: H, pagado: null });
    expect((await x.bitacora('unidad', c1)).filter((b) => b.accion !== 'crear').map((b) => [b.accion, b.motivo, b.despues.automatica])).toEqual([['suspender', MOTIVO, true]]);

    // Jardines (proveedor, con pagos) pasa a residente de otra casa sin pagos: `sin_cobro` no cambia, pero el espejo le copia el P nulo.
    const c2 = await nueva('302');
    const convertir = await x.e.api('admin.demo').post(`${V}/titulares/${x.e.ids.titulares.jardines}/tipo`, { tipo: 'residente', unidadId: c2, tenencia: 'inquilino', motivo: 'Prueba 027' });
    expect(convertir.status).toBe(200);
    expect(await casaDe(c2)).toEqual({ s: H, pagado_hasta: null });
    expect(await x.tag('10000010')).toMatchObject({ suspendido: H, pagado: null });
  });

  it('P4 (d2): la importación con fecha de pago le quita la suspensión automática a la casa; (e) una casa sin TAGs cubiertos no se suspende', async () => {
    const calleId = (await x.db.query("SELECT id FROM calles WHERE privada_id = $1 AND clave_corta = 'UNO'", [x.e.ids.privadas.norte])).rows[0].id;
    const vacia = await x.e.api('admin.demo').post(`${V}/unidades`, { calleId, edificio: 'C', interior: '399' });
    expect(vacia.status).toBe(201);
    const casaDe = async (interior: string) =>
      (await x.db.query("SELECT id, to_char(suspendida_desde, 'YYYY-MM') AS s, to_char(pagado_hasta, 'YYYY-MM') AS p FROM unidades WHERE privada_id = $1 AND interior = $2", [x.e.ids.privadas.norte, interior])).rows[0];
    const titulares: Fila[] = [['clave_externa', 'tipo', 'nombre', 'celular', 'calle', 'edificio', 'interior', 'tenencia'], ['R-28', 'residente', 'Residente 028', '8710000274', 'Calle Uno', '', '928', 'propietario']];

    await x.importar({ Titulares: titulares, Tags: [['numero', 'titular', 'pagado_hasta'], ['30000040', 'R-28', '']] });
    const antes = await casaDe('928');
    expect([antes.s, antes.p]).toEqual([H, null]);
    expect(await casaDe('399')).toMatchObject({ s: null, p: null }); // sin TAGs cubiertos: ni cuenta en el conteo ni se suspende

    await x.importar({ Titulares: titulares, Tags: [['numero', 'titular', 'pagado_hasta'], ['30000040', 'R-28', '2026-12']] });
    expect(await casaDe('928')).toMatchObject({ s: null, p: H });
    expect(await x.tag('30000040')).toMatchObject({ suspendido: null, pagado: H });
    const ultima = (await x.bitacora('unidad', antes.id)).pop();
    expect(ultima).toMatchObject({ accion: 'reanudar', usuario_id: x.e.ids.usuarios['admin.demo'], despues: { suspendidaDesde: null, pagadoHasta: H, automatica: true } });
    expect(ultima?.motivo).toContain('La importación trae fecha de pago');
    expect(await casaDe('399')).toMatchObject({ s: null, p: null });
  });
});
