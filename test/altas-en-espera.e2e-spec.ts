import { Logger } from '@nestjs/common';
import ExcelJS from 'exceljs';
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { ALMACEN_ARCHIVOS, AlmacenMemoria } from '../src/comun/almacen-archivos';
import { PurgaAltasEnEspera } from '../src/modulos/altas-en-espera/purga.job';
import { escenarioHttp } from './arnes';

/**
 * Spec 050 (F1): los documentos se suben en el alta, antes del cobro, colgados de una ancla (`altaId`) que se liga al titular al confirmar el alta.
 * Todo es inventado: los «PDF» son unos cuantos bytes con la cabecera y el final de un PDF, y el almacén es el de memoria.
 */
const V = '/api/v1';
let n = 0;
/** Un PDF mínimo que pasa `revisarPdf`; cada uno distinto (su huella cambia). */
const pdf = (): Buffer => Buffer.from(`%PDF-1.4\n% documento ficticio ${++n}\n%%EOF\n`);

describe('documentos en el alta (spec 050, F1) con el almacén encendido y DOCUMENTOS_ALTA_EXIGIR=true', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  let almacen: AlmacenMemoria;
  let unidadId: string;
  let llave = 0;
  beforeAll(async () => {
    process.env.DOCUMENTOS_ALMACEN = 'memoria';
    process.env.DOCUMENTOS_ALTA_EXIGIR = 'true';
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte', 'caja.sur']);
    delete process.env.DOCUMENTOS_ALMACEN;
    delete process.env.DOCUMENTOS_ALTA_EXIGIR;
    almacen = e.app.get(ALMACEN_ARCHIVOS);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
    unidadId = (await db.query('SELECT id FROM unidades WHERE privada_id = $1 ORDER BY clave LIMIT 1', [e.ids.privadas.norte])).rows[0].id;
    for (const nivel of ['log', 'warn'] as const) jest.spyOn(Logger.prototype, nivel).mockImplementation(() => undefined);
  });
  afterAll(async () => {
    jest.restoreAllMocks();
    await db.end();
    await e.cerrar();
  });

  const preparar = (altaId: string, cuerpo: object, u = 'caja.norte') => e.api(u).put(`${V}/altas-en-espera/${altaId}`, cuerpo);
  const ver = (altaId: string, u = 'caja.norte') => e.api(u).get(`${V}/altas-en-espera/${altaId}`);
  const subir = (altaId: string, clase: string, extra: Record<string, string> = {}, u = 'caja.norte') => {
    let r = e.api(u).post(`${V}/altas-en-espera/${altaId}/documentos`).unset('Content-Type').field('clase', clase);
    for (const [k, v] of Object.entries(extra)) r = r.field(k, v);
    return r.attach('archivo', pdf(), 'Documento Ficticio.pdf');
  };
  /** Una ancla de residente con esos documentos ya subidos. */
  const conDocumentos = async (tenencia: 'propietario' | 'inquilino', clases: string[], nombre = 'Residente Ficticio'): Promise<string> => {
    const altaId = randomUUID();
    expect((await preparar(altaId, { tipo: 'residente', tenencia, nombre, unidadId })).status).toBe(200);
    for (const c of clases) expect((await subir(altaId, c)).status).toBe(201);
    return altaId;
  };
  let celular = 0;
  const residente = (nombre: string, extra: object = {}) => ({ tipo: 'residente', nombre, celular: `87100009${String(++celular).padStart(2, '0')}`, unidadId, tenencia: 'propietario', ...extra });
  const altaDirecta = (cuerpo: object, k: string | null = null) => {
    const p = e.api('caja.norte').post(`${V}/titulares`);
    return (k === null ? p : p.set('Idempotency-Key', k)).send(cuerpo);
  };
  /** Un residente con un TAG nuevo y su primera mensualidad, por `POST /tickets` (con el total de la vista previa). */
  const borradorTicket = (titular: object, numero: string) => ({ metodo: 'efectivo', alta: { titular, tags: [{ numero }] }, renglones: [{ tagIndiceAlta: 0, esquema: 'mensual', meses: 1 }], extras: { nuevoTag: 1 } });
  const total = async (borrador: object): Promise<number> => {
    const previa = await e.api('caja.norte').post(`${V}/cobro/vista-previa`, borrador);
    expect(previa.status).toBe(200);
    return previa.body.totalCentavos;
  };
  const cobrarCon = (borrador: object, totalEsperadoCentavos: number, k: string) => e.api('caja.norte').post(`${V}/tickets`, { ...borrador, totalEsperadoCentavos }).set('Idempotency-Key', k);
  const cobrar = async (borrador: object, k = `alta-050-${++llave}`) => cobrarCon(borrador, await total(borrador), k);
  const titulares = async (nombre: string) => (await db.query('SELECT id FROM titulares WHERE nombre = $1', [nombre])).rows.map((r) => r.id as string);
  const documentos = async (altaId: string) => (await db.query('SELECT clase, estado, titular_id FROM documentos_titular WHERE alta_id = $1 ORDER BY clase, estado', [altaId])).rows;
  const tickets = async () => Number((await db.query('SELECT count(*) AS n FROM tickets')).rows[0].n);

  it('AC-1: un residente sin sus documentos no se da de alta, sin TAG ni con TAG: 422 DOCUMENTOS_REQUERIDOS y no queda titular ni ticket', async () => {
    const antes = await tickets();
    const sinNada = await altaDirecta(residente('Sin Documentos Uno'));
    expect([sinNada.status, sinNada.body.codigo, sinNada.body.detalles]).toEqual([422, 'DOCUMENTOS_REQUERIDOS', { faltan: ['ine', 'comprobante_domicilio'], requeridos: ['ine', 'comprobante_domicilio'], vencidos: [], firmas: [] }]);
    // Inquilino con solo la INE: le faltan el comprobante y el contrato.
    const altaId = await conDocumentos('inquilino', ['ine']);
    const sinTag = await altaDirecta(residente('Sin Documentos Dos', { tenencia: 'inquilino', documentosAlta: altaId }));
    expect([sinTag.status, sinTag.body.detalles?.faltan]).toEqual([422, ['comprobante_domicilio', 'contrato_arrendamiento']]);
    // La vista previa no exige (no escribe); el cobro sí, y no deja ticket.
    const conTag = await cobrar(borradorTicket(residente('Sin Documentos Tres', { tenencia: 'inquilino', documentosAlta: altaId }), '10000951'));
    expect([conTag.status, conTag.body.codigo, conTag.body.detalles?.faltan]).toEqual([422, 'DOCUMENTOS_REQUERIDOS', ['comprobante_domicilio', 'contrato_arrendamiento']]);
    for (const nombre of ['Sin Documentos Uno', 'Sin Documentos Dos', 'Sin Documentos Tres']) expect([nombre, await titulares(nombre)]).toEqual([nombre, []]);
    expect(await tickets()).toBe(antes);
    expect((await db.query("SELECT 1 FROM tags WHERE numero = '10000951' AND privada_id = $1", [e.ids.privadas.norte])).rowCount).toBe(0);
    expect(await documentos(altaId)).toEqual([{ clase: 'ine', estado: 'en_espera', titular_id: null }]);
  });

  it('AC-2: con sus documentos en espera se cobra el alta; se ligan al titular, quedan en la bitácora con su altaId y el historial los muestra', async () => {
    const altaId = randomUUID();
    const p = await preparar(altaId, { tipo: 'residente', tenencia: 'inquilino', nombre: 'Con Documentos Demo', unidadId });
    expect([p.status, p.body]).toEqual([200, {
      habilitado: true, acepta: ['ine', 'comprobante_domicilio', 'contrato_arrendamiento', 'adicional'], requeridos: ['ine', 'comprobante_domicilio', 'contrato_arrendamiento'],
      faltan: ['ine', 'comprobante_domicilio', 'contrato_arrendamiento'], documentos: [], firmas: [], enlaceFirma: null, venceEn: expect.any(String), vencida: false, vencidos: [],
      // F2: lo que falta firmar se informa siempre; exigirlo depende de FIRMAS_ALTA_EXIGIR, apagada aquí.
      firmasPendientes: [expect.objectContaining({ clase: 'aviso_privacidad', motivo: 'SIN_FIRMAR' }), expect.objectContaining({ clase: 'reglamento', motivo: 'SIN_FIRMAR' })],
    }]);
    const ine = await subir(altaId, 'ine');
    expect([ine.status, ine.body.faltan, ine.body.documentos.map((d: { clase: string }) => d.clase)]).toEqual([201, ['comprobante_domicilio', 'contrato_arrendamiento'], ['ine']]);
    for (const c of ['comprobante_domicilio', 'contrato_arrendamiento']) expect((await subir(altaId, c)).status).toBe(201);
    // La caja reemplaza lo suyo sin `documento.abrir`, diciendo cuál.
    const ineId = ine.body.documentos[0].id;
    const yaHay = await subir(altaId, 'ine');
    expect([yaHay.status, yaHay.body.codigo, yaHay.body.detalles]).toEqual([409, 'DOCUMENTO_YA_EXISTE', { documentoId: ineId }]);
    const otra = await subir(altaId, 'ine', { reemplaza: ineId });
    expect([otra.status, otra.body.documentos.length]).toEqual([201, 3]);
    // Pasa a propietario: el contrato ya no se pide y no se liga.
    const prop = await preparar(altaId, { tipo: 'residente', tenencia: 'propietario', nombre: 'Con Documentos Demo', unidadId });
    expect([prop.body.requeridos, prop.body.faltan]).toEqual([['ine', 'comprobante_domicilio'], []]);

    const r = await cobrar(borradorTicket(residente('Con Documentos Demo', { documentosAlta: altaId }), '10000952'));
    expect(r.status).toBe(201);
    const [titularId] = await titulares('Con Documentos Demo');
    expect(await documentos(altaId)).toEqual([
      { clase: 'comprobante_domicilio', estado: 'activo', titular_id: titularId },
      { clase: 'contrato_arrendamiento', estado: 'en_espera', titular_id: null },
      { clase: 'ine', estado: 'activo', titular_id: titularId },
      { clase: 'ine', estado: 'reemplazado', titular_id: null },
    ]);
    const lista = (await e.api('caja.norte').get(`${V}/titulares/${titularId}/documentos`)).body;
    expect([lista.faltan, lista.documentos.map((d: { clase: string }) => d.clase).sort()]).toEqual([[], ['comprobante_domicilio', 'ine']]);
    const ancla = (await db.query('SELECT titular_id, ligada_en IS NOT NULL AS ligada FROM altas_en_espera WHERE id = $1', [altaId])).rows[0];
    expect(ancla).toEqual({ titular_id: titularId, ligada: true });
    const b = (await db.query("SELECT accion, despues FROM bitacora WHERE entidad = 'documento' AND despues->>'altaId' = $1 ORDER BY id", [altaId])).rows;
    expect(b.map((x) => [x.accion, x.despues.clase])).toEqual([['adjuntar', 'ine'], ['adjuntar', 'comprobante_domicilio'], ['adjuntar', 'contrato_arrendamiento'], ['reemplazar', 'ine']]);
    const historial = (await e.api('super.norte').get(`${V}/titulares/${titularId}/historial?tipo=documentos`)).body.items.map((m: { accion: string }) => m.accion);
    expect(historial.sort()).toEqual(['adjuntar', 'adjuntar', 'adjuntar', 'reemplazar']);
    // Ya ligada: no se ve, no recibe y no sirve para otra alta.
    for (const x of [await ver(altaId), await subir(altaId, 'ine'), await altaDirecta(residente('Otra Con La Misma', { documentosAlta: altaId }))]) {
      expect([x.status, x.body.codigo, x.body.detalles]).toEqual([409, 'ALTA_YA_REGISTRADA', { titularId }]);
    }
  });

  it('AC-3: tras un rollback siguen en espera y se ligan al reintentar; la misma llave devuelve lo previo sin duplicar', async () => {
    const altaId = await conDocumentos('propietario', ['ine', 'comprobante_domicilio']);
    const borrador = borradorTicket(residente('Reintento Demo', { documentosAlta: altaId }), '10000953');
    // El total no cuadra después de crear al titular: todo se revierte.
    const t = await total(borrador);
    const mal = await cobrarCon(borrador, t + 1, 'alta-050-rollback');
    expect([mal.status, mal.body.codigo]).toEqual([409, 'TOTAL_CAMBIO']);
    expect(await titulares('Reintento Demo')).toEqual([]);
    expect((await documentos(altaId)).map((d) => d.estado)).toEqual(['en_espera', 'en_espera']);
    const bien = await cobrarCon(borrador, t, 'alta-050-reintento');
    // La respuesta se perdió y la web reintenta lo mismo.
    const otraVez = await cobrarCon(borrador, t, 'alta-050-reintento');
    expect([bien.status, otraVez.status, otraVez.body.id]).toEqual([201, 201, bien.body.id]);
    const [titularId, ...sobran] = await titulares('Reintento Demo');
    expect(sobran).toEqual([]);
    expect((await documentos(altaId)).map((d) => [d.estado, d.titular_id])).toEqual([['activo', titularId], ['activo', titularId]]);

    // Lo mismo por `POST /titulares`: la llave se busca antes de ligar.
    const otraAlta = await conDocumentos('propietario', ['ine', 'comprobante_domicilio']);
    const cuerpo = residente('Reintento Directo Demo', { documentosAlta: otraAlta });
    const a = await altaDirecta(cuerpo, 'alta-050-directa');
    const b = await altaDirecta(cuerpo, 'alta-050-directa');
    expect([a.status, b.status, b.body.id]).toEqual([201, 201, a.body.id]);
    expect(await titulares('Reintento Directo Demo')).toEqual([a.body.id]);
  });

  it('proveedor, visita y especial no suben documentos ni se les piden (B-4); otra privada no ve ni usa la ancla', async () => {
    const prov = await altaDirecta({ tipo: 'proveedor', nombre: 'Proveedor Sin Documentos', celular: '8710000952', razonSocial: 'Ficticio SA' });
    expect(prov.status).toBe(201);
    const visita = await e.api('super.norte').post(`${V}/titulares`, { tipo: 'visita_programada', nombre: 'Visita Con Entrega', celular: '8710000953', tags: [{ numero: '10000954' }] });
    expect(visita.status).toBe(201);
    const altaId = randomUUID();
    const p = await preparar(altaId, { tipo: 'proveedor', nombre: 'Proveedor En Espera' });
    expect([p.status, p.body.acepta, p.body.requeridos]).toEqual([200, ['adicional'], []]);
    const no = await subir(altaId, 'ine');
    expect([no.status, no.body.codigo]).toEqual([422, 'DOCUMENTO_NO_APLICA']);

    const nuestra = await conDocumentos('propietario', ['ine']);
    expect((await ver(nuestra, 'caja.sur')).status).toBe(404);
    expect((await preparar(nuestra, { tipo: 'residente' }, 'caja.sur')).status).toBe(404);
    expect((await subir(nuestra, 'comprobante_domicilio', {}, 'caja.sur')).status).toBe(404);
    // Una unidad que no es de la privada.
    expect((await preparar(randomUUID(), { tipo: 'residente', unidadId: randomUUID() })).status).toBe(404);
    // Una casa dada de baja tampoco se puede apartar (spec 058, E4).
    await db.query("UPDATE unidades SET estado = 'baja' WHERE id = $1", [unidadId]);
    expect((await preparar(randomUUID(), { tipo: 'residente', unidadId })).status).toBe(404);
    await db.query("UPDATE unidades SET estado = 'activa' WHERE id = $1", [unidadId]);
  });

  it('A4: cualquier tipo sube hasta 5 adicionales con descripción; nunca faltan, la caja los reemplaza o quita y se ligan en el alta', async () => {
    const altaId = randomUUID();
    expect((await preparar(altaId, { tipo: 'proveedor', nombre: 'Proveedor Con Adicionales' })).status).toBe(200);
    for (const descripcion of [undefined, '   ', '\n']) {
      const r = await subir(altaId, 'adicional', descripcion === undefined ? {} : { descripcion });
      expect([r.status, r.body.codigo, r.body.campos?.map((c: { campo: string }) => c.campo)]).toEqual([400, 'VALIDACION', ['descripcion']]);
    }
    expect((await subir(altaId, 'adicional', { descripcion: 'x'.repeat(41) })).status).toBe(400);
    let ultima: { body: { documentos: { id: string; descripcion: string }[]; faltan: string[] } } = { body: { documentos: [], faltan: [] } };
    for (let i = 1; i <= 5; i++) {
      const r = await subir(altaId, 'adicional', { descripcion: `  Carta\tpoder  ${i} ` });
      expect(r.status).toBe(201);
      ultima = r;
    }
    expect([ultima.body.faltan, ultima.body.documentos.map((d) => d.descripcion)]).toEqual([[], ['Carta poder 1', 'Carta poder 2', 'Carta poder 3', 'Carta poder 4', 'Carta poder 5']]);
    const sexto = await subir(altaId, 'adicional', { descripcion: 'Sexto' });
    expect([sexto.status, sexto.body.codigo, sexto.body.detalles]).toEqual([409, 'ADICIONALES_COMPLETOS', { maximo: 5 }]);
    // La caja reemplaza uno y quita otro.
    const [primero, segundo] = ultima.body.documentos;
    const otro = await subir(altaId, 'adicional', { descripcion: 'Carta poder nueva', reemplaza: primero.id });
    expect([otro.status, otro.body.documentos.length]).toEqual([201, 5]);
    const quitado = await e.api('caja.norte').delete(`${V}/altas-en-espera/${altaId}/documentos/${segundo.id}`);
    expect([quitado.status, quitado.body.documentos.length]).toEqual([200, 4]);
    expect((await e.api('caja.norte').delete(`${V}/altas-en-espera/${altaId}/documentos/${segundo.id}`)).status).toBe(404);
    const alta = await altaDirecta({ tipo: 'proveedor', nombre: 'Proveedor Con Adicionales', celular: '8710000960', razonSocial: 'Adicionales SA', documentosAlta: altaId });
    expect(alta.status).toBe(201);
    const lista = (await e.api('caja.norte').get(`${V}/titulares/${alta.body.id}/documentos`)).body;
    expect([lista.acepta, lista.faltan, lista.documentos.length, lista.documentos.every((d: { clase: string }) => d.clase === 'adicional')]).toEqual([['adicional'], [], 4, true]);
    expect((await db.query('SELECT estado, count(*)::int AS n FROM documentos_titular WHERE alta_id = $1 GROUP BY 1 ORDER BY 1', [altaId])).rows).toEqual([
      { estado: 'activo', n: 4 }, { estado: 'eliminado', n: 1 }, { estado: 'reemplazado', n: 1 },
    ]);
    // En la ficha, con 4 vigentes cabe uno más y el sexto no.
    const ficha = (descripcion: string) => e.api('caja.norte').post(`${V}/titulares/${alta.body.id}/documentos`).unset('Content-Type').field('clase', 'adicional').field('descripcion', descripcion).attach('archivo', pdf(), 'x.pdf');
    expect((await ficha('Quinto en la ficha')).status).toBe(201);
    expect((await ficha('Sexto en la ficha')).body.codigo).toBe('ADICIONALES_COMPLETOS');
  });

  it('AC-4: la importación de un residente no pide documentos (B-1)', async () => {
    const libro = new ExcelJS.Workbook();
    libro.addWorksheet('Titulares').addRows([['clave_externa', 'tipo', 'nombre', 'celular', 'calle', 'edificio', 'interior', 'tenencia'], ['D-1', 'residente', 'Importado Sin Documentos', '8710000954', 'Calle Uno', 'Torre B', '950', 'inquilino']]);
    libro.addWorksheet('Tags').addRows([['numero', 'titular', 'pagado_hasta', 'estatus'], ['30000950', 'D-1', '2026-12', 'OK']]);
    const r = await e.api('admin.demo').enviarArchivo(`${V}/importaciones`, Buffer.from(await libro.xlsx.writeBuffer()), 'archivo.xlsx');
    expect([r.status, r.body.errores]).toEqual([201, []]);
    expect((await e.api('admin.demo').post(`${V}/importaciones/${r.body.id}/confirmar`)).status).toBe(200);
    expect(await titulares('Importado Sin Documentos')).toHaveLength(1);
  });

  it('AC-5: al vencer, la ancla dice qué venció; la purga borra lo que nadie ligó y le quita los datos personales; lo ligado no se toca', async () => {
    // Abandonada, con un reemplazo; y otra ya ligada que dejó un contrato de sobra.
    const abandonada = await conDocumentos('propietario', ['ine', 'comprobante_domicilio'], 'Abandonada Ficticia');
    const ine = (await ver(abandonada)).body.documentos.find((d: { clase: string }) => d.clase === 'ine');
    expect((await subir(abandonada, 'ine', { reemplaza: ine.id })).status).toBe(201);
    const ligada = await conDocumentos('inquilino', ['ine', 'comprobante_domicilio', 'contrato_arrendamiento'], 'Ligada Ficticia');
    // Dos adicionales: uno se queda (se liga) y otro se quita (no se liga; su descripción no debe sobrevivir a la purga).
    expect((await subir(ligada, 'adicional', { descripcion: 'Carta poder de Ligada Ficticia' })).status).toBe(201);
    const quitada = (await subir(ligada, 'adicional', { descripcion: 'Carta quitada de Ligada Ficticia' })).body.documentos.at(-1);
    expect((await e.api('caja.norte').delete(`${V}/altas-en-espera/${ligada}/documentos/${quitada.id}`)).status).toBe(200);
    expect((await altaDirecta(residente('Ligada Ficticia', { documentosAlta: ligada }))).status).toBe(201);
    const claves = async (altaId: string) => (await db.query('SELECT clave, titular_id IS NOT NULL AS ligado FROM documentos_titular WHERE alta_id = $1 ORDER BY clave', [altaId])).rows;
    const deAbandonada = await claves(abandonada);
    const deLigada = await claves(ligada);
    await db.query("UPDATE altas_en_espera SET creado_en = now() - interval '2 days', expira_en = now() - interval '1 minute' WHERE id = ANY($1)", [[abandonada, ligada]]);

    // Vencida, antes de la purga: dice qué se había subido; no recibe nada y el alta pide todo otra vez.
    const vista = await ver(abandonada);
    expect([vista.status, vista.body.vencida, vista.body.vencidos, vista.body.documentos, vista.body.faltan]).toEqual([200, true, ['comprobante_domicilio', 'ine'], [], ['ine', 'comprobante_domicilio']]);
    for (const x of [await subir(abandonada, 'ine'), await preparar(abandonada, { tipo: 'residente' })]) expect([x.status, x.body.codigo]).toEqual([410, 'ALTA_VENCIDA']);
    const tarde = await altaDirecta(residente('Tarde Ficticia', { documentosAlta: abandonada }));
    expect([tarde.status, tarde.body.detalles]).toEqual([422, { faltan: ['ine', 'comprobante_domicilio'], requeridos: ['ine', 'comprobante_domicilio'], vencidos: ['comprobante_domicilio', 'ine'], firmas: [] }]);

    const purga = e.app.get(PurgaAltasEnEspera);
    expect(await purga.correr()).toEqual({ altas: 2, borrados: 5, fallidos: 0 });
    const anclas = (await db.query('SELECT id, nombre, unidad_id, purgada_en IS NOT NULL AS purgada, titular_id IS NOT NULL AS ligada FROM altas_en_espera WHERE id = ANY($1) ORDER BY nombre IS NULL', [[abandonada, ligada]])).rows;
    expect(anclas.map((a) => [a.id === ligada, a.nombre, a.unidad_id, a.purgada, a.ligada]).sort()).toEqual([[false, null, null, true, false], [true, null, null, true, true]]);
    expect(await documentos(abandonada)).toEqual([
      { clase: 'comprobante_domicilio', estado: 'fallido', titular_id: null },
      { clase: 'ine', estado: 'fallido', titular_id: null },
      { clase: 'ine', estado: 'reemplazado', titular_id: null },
    ]);
    expect(await Promise.all(deAbandonada.map((d) => almacen.existe(d.clave)))).toEqual([false, false, false]);
    expect(await Promise.all(deLigada.map(async (d) => [d.ligado, await almacen.existe(d.clave)]))).toEqual(expect.arrayContaining([[true, true], [true, true], [false, false]]));
    expect((await db.query('SELECT count(*)::int AS n FROM documentos_titular WHERE alta_id = ANY($1) AND titular_id IS NULL AND objeto_borrado_en IS NULL', [[abandonada, ligada]])).rows[0].n).toBe(0);
    // La descripción del adicional que nadie ligó queda fija; la del ligado no cambia. Ninguna quedó en la bitácora.
    expect((await db.query("SELECT descripcion, titular_id IS NOT NULL AS ligado FROM documentos_titular WHERE alta_id = $1 AND clase = 'adicional' ORDER BY ligado", [ligada])).rows).toEqual([
      { descripcion: 'Archivo purgado', ligado: false }, { descripcion: 'Carta poder de Ligada Ficticia', ligado: true },
    ]);
    expect((await db.query("SELECT count(*)::int AS n FROM bitacora WHERE despues::text LIKE '%Carta quitada%' OR despues ? 'descripcion'")).rows[0].n).toBe(0);
    // Después de la purga sigue diciendo qué venció.
    expect((await ver(abandonada)).body.vencidos).toEqual(['comprobante_domicilio', 'ine']);
    // Repetirla no hace nada; la bitácora tiene el conteo, sin decir de quién.
    expect(await purga.correr()).toEqual({ altas: 0, borrados: 0, fallidos: 0 });
    const b = (await db.query("SELECT autor_sistema, despues FROM bitacora WHERE accion = 'purgar_altas_en_espera'")).rows;
    expect(b).toEqual([{ autor_sistema: 'documentos', despues: { altas: 2, borrados: 5, fallidos: 0 } }]);
  });
});

describe('documentos en el alta (spec 050) con el almacén encendido y DOCUMENTOS_ALTA_EXIGIR apagado (compatibilidad)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  let unidadId: string;
  beforeAll(async () => {
    process.env.DOCUMENTOS_ALMACEN = 'memoria';
    e = await escenarioHttp(['caja.norte']);
    delete process.env.DOCUMENTOS_ALMACEN;
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
    unidadId = (await db.query('SELECT id FROM unidades WHERE privada_id = $1 ORDER BY clave LIMIT 1', [e.ids.privadas.norte])).rows[0].id;
  });
  afterAll(async () => {
    await db.end();
    await e.cerrar();
  });

  const alta = (nombre: string, celular: string, extra: object = {}) =>
    e.api('caja.norte').post(`${V}/titulares`, { tipo: 'residente', nombre, celular, unidadId, tenencia: 'propietario', ...extra });
  const subir = (altaId: string, clase: string) =>
    e.api('caja.norte').post(`${V}/altas-en-espera/${altaId}/documentos`).unset('Content-Type').field('clase', clase).attach('archivo', pdf(), 'Documento Ficticio.pdf');

  it('sin documentosAlta (web vieja) da de alta como antes; con ancla exige lo que falta y liga lo completo', async () => {
    expect((await alta('Web Vieja Ficticia', '8710000970')).status).toBe(201);
    const altaId = randomUUID();
    expect((await e.api('caja.norte').put(`${V}/altas-en-espera/${altaId}`, { tipo: 'residente', tenencia: 'propietario', unidadId })).status).toBe(200);
    expect((await subir(altaId, 'ine')).status).toBe(201);
    const incompleta = await alta('Ancla Incompleta Ficticia', '8710000971', { documentosAlta: altaId });
    expect([incompleta.status, incompleta.body.codigo, incompleta.body.detalles?.faltan]).toEqual([422, 'DOCUMENTOS_REQUERIDOS', ['comprobante_domicilio']]);
    expect((await subir(altaId, 'comprobante_domicilio')).status).toBe(201);
    const completa = await alta('Ancla Completa Ficticia', '8710000972', { documentosAlta: altaId });
    expect(completa.status).toBe(201);
    expect((await db.query('SELECT clase, estado FROM documentos_titular WHERE titular_id = $1 ORDER BY clase', [completa.body.id])).rows).toEqual([
      { clase: 'comprobante_domicilio', estado: 'activo' }, { clase: 'ine', estado: 'activo' },
    ]);
  });
});

describe('documentos en el alta (spec 050, D1) con el almacén apagado', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  beforeAll(async () => {
    e = await escenarioHttp(['caja.norte']);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
  });
  afterAll(async () => {
    await db.end();
    await e.cerrar();
  });

  it('AC-4: el alta de un residente sigue como hoy; la ancla responde DOCUMENTOS_APAGADOS y la lista, habilitado: false', async () => {
    const unidadId = (await db.query('SELECT id FROM unidades WHERE privada_id = $1 ORDER BY clave LIMIT 1', [e.ids.privadas.norte])).rows[0].id;
    for (const extra of [{}, { documentosAlta: randomUUID() }]) {
      const r = await e.api('caja.norte').post(`${V}/titulares`, { tipo: 'residente', nombre: 'Residente Sin Almacen', celular: 'documentosAlta' in extra ? '8710000956' : '8710000955', unidadId, tenencia: 'inquilino', ...extra });
      expect(r.status).toBe(201);
    }
    const altaId = randomUUID();
    const p = await e.api('caja.norte').put(`${V}/altas-en-espera/${altaId}`, { tipo: 'residente' });
    expect([p.status, p.body.codigo]).toEqual([409, 'DOCUMENTOS_APAGADOS']);
    const v = await e.api('caja.norte').get(`${V}/altas-en-espera/${altaId}`);
    expect([v.status, v.body.habilitado, v.body.vencida]).toEqual([200, false, false]);
  });
});
