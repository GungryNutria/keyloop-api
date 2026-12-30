import { Logger } from '@nestjs/common';
import ExcelJS from 'exceljs';
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import request from 'supertest';
import { ALMACEN_ARCHIVOS, AlmacenMemoria } from '../src/comun/almacen-archivos';
import { type CatalogoTextos, sha256 } from '../src/comun/textos-firma';
import type { Trazo } from '../src/core/firmas';
import { PurgaAltasEnEspera } from '../src/modulos/altas-en-espera/purga.job';
import * as pendientes from '../src/modulos/firmas/pendientes';
import { TEXTOS_FIRMA } from '../src/modulos/firmas/textos.provider';
import { esperarBloqueo, escenarioHttp, ORIGEN } from './arnes';

/** Spec 050 (F2): el aviso y el reglamento se firman en el alta, antes del cobro, y pasan al titular al registrarlo. Todo es inventado. */
const V = '/api/v1';
const TRAZO: Trazo = { ancho: 400, alto: 200, lineas: [[[20, 180], [20, 20]], [[20, 180], [380, 180]]] };
const CLASES = ['aviso_privacidad', 'reglamento'] as const;
type Escenario = Awaited<ReturnType<typeof escenarioHttp>>;
type Pendiente = { clase: string; motivo: string; volverAFirmar: boolean; impreso: { id: string; vale: boolean } | null };
let n = 0;
const pdf = (): Buffer => Buffer.from(`%PDF-1.4\n% documento ficticio ${++n}\n%%EOF\n`);

/** Lo que usa la caja en las dos suites. */
function caja(e: Escenario, unidadId: () => string) {
  let celular = 0;
  const alta = (id: string) => `${V}/altas-en-espera/${id}`;
  const preparar = (id: string, cuerpo: object, u = 'caja.norte') => e.api(u).put(alta(id), cuerpo);
  const ver = async (id: string) => (await e.api('caja.norte').get(alta(id))).body;
  const subir = (id: string, clase: string) => e.api('caja.norte').post(`${alta(id)}/documentos`).unset('Content-Type').field('clase', clase).attach('archivo', pdf(), 'Documento Ficticio.pdf');
  const leer = async (id: string, clase: string, u = 'caja.norte') => {
    const r = await e.api(u).get(`${alta(id)}/firmas/${clase}/texto`);
    expect([r.status, r.body.codigo]).toEqual([200, undefined]);
    return r.body as { version: string; huella: string; huellaImpreso: string; impreso: { nombre: string; domicilio: string | null } };
  };
  const mandar = (id: string, clase: string, l: { version: string; huella: string; huellaImpreso: string }, extra: object = {}, u = 'caja.norte') =>
    e.api(u).post(`${alta(id)}/firmas`, { clase, version: l.version, huella: l.huella, huellaImpreso: l.huellaImpreso, leidoCompleto: true, trazo: TRAZO, ...extra });
  const firmar = async (id: string, clases: readonly string[] = CLASES) => {
    for (const c of clases) expect((await mandar(id, c, await leer(id, c))).status).toBe(201);
  };
  const imprimir = (id: string, clase: string) => e.api('caja.norte').post(`${alta(id)}/firmas/impresion`, { clase });
  const enPapel = (id: string, campos: Record<string, string>, u = 'caja.norte') => {
    let r = e.api(u).post(`${alta(id)}/firmas/papel`).unset('Content-Type');
    for (const [k, v] of Object.entries(campos)) r = r.field(k, v);
    return r.attach('archivo', pdf(), 'Firmado.pdf');
  };
  /** Una ancla lista para firmar; la del residente, con sus documentos. */
  const ancla = async (tipo: string, nombre: string): Promise<string> => {
    const id = randomUUID();
    const r = await preparar(id, { tipo, nombre, ...(tipo === 'residente' ? { tenencia: 'propietario', unidadId: unidadId() } : {}) });
    expect(r.status).toBe(200);
    if (tipo === 'residente') for (const c of ['ine', 'comprobante_domicilio']) expect((await subir(id, c)).status).toBe(201);
    return id;
  };
  const persona = (tipo: string, nombre: string, extra: object = {}) => ({
    tipo, nombre, celular: `87100008${String(++celular).padStart(2, '0')}`,
    ...(tipo === 'residente' ? { unidadId: unidadId(), tenencia: 'propietario' } : tipo === 'proveedor' ? { razonSocial: 'Ficticio SA' } : tipo === 'escolar' ? { puesto: 'docente', escuela: 'Escuela Ficticia' } : {}), ...extra,
  });
  const registrar = (cuerpo: object) => e.api('caja.norte').post(`${V}/titulares`, cuerpo);
  return { alta, preparar, ver, subir, leer, mandar, firmar, imprimir, enPapel, ancla, persona, registrar };
}

describe('firmas en el alta (spec 050, F2) con FIRMAS_ALTA_EXIGIR=true', () => {
  let e: Escenario;
  let db: Client;
  let almacen: AlmacenMemoria;
  let textos: CatalogoTextos;
  let unidades: string[];
  let c: ReturnType<typeof caja>;
  beforeAll(async () => {
    Object.assign(process.env, { DOCUMENTOS_ALMACEN: 'memoria', DOCUMENTOS_ALTA_EXIGIR: 'true', FIRMAS_ALTA_EXIGIR: 'true' });
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte', 'caja.sur']);
    for (const v of ['DOCUMENTOS_ALMACEN', 'DOCUMENTOS_ALTA_EXIGIR', 'FIRMAS_ALTA_EXIGIR']) delete process.env[v];
    almacen = e.app.get(ALMACEN_ARCHIVOS);
    textos = e.app.get(TEXTOS_FIRMA);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
    unidades = (await db.query('SELECT id FROM unidades WHERE privada_id = $1 ORDER BY clave LIMIT 2', [e.ids.privadas.norte])).rows.map((r) => r.id);
    c = caja(e, () => unidades[0]);
    for (const nivel of ['log', 'warn'] as const) jest.spyOn(Logger.prototype, nivel).mockImplementation(() => undefined);
  });
  beforeEach(() => db.query('DELETE FROM limites_residente'));
  afterAll(async () => {
    jest.restoreAllMocks();
    await db.end();
    await e.cerrar();
  });

  const celular = (ruta: string, cuerpo: object) => request(e.app.getHttpServer()).post(`${V}/firma/${ruta}`).set('Origin', ORIGEN).set('User-Agent', 'Navegador de prueba/1.0').send(cuerpo);
  const codigo = async (id: string): Promise<string> => {
    const r = await e.api('caja.norte').post(`${c.alta(id)}/enlaces-firma`);
    expect([r.status, r.body.codigo]).toEqual([201, undefined]);
    return r.body.token;
  };
  const enCelular = async (token: string, clase: string, extra: object = {}) => {
    const l = (await celular('texto', { token, clase })).body;
    return celular('firmar', { token, clase, version: l.version, huella: l.huella, leidoCompleto: true, trazo: TRAZO, ...extra });
  };
  const motivos = async (id: string) => ((await c.ver(id)).firmasPendientes as Pendiente[]).map((p) => [p.clase, p.motivo]);
  /** Toda la evidencia de esa ancla, tal cual está en la base. */
  const evidencia = async (id: string) => (await db.query('SELECT f.titular_id, to_jsonb(f) - \'titular_id\' AS resto, f.trazo::text AS trazo FROM firmas_titular f WHERE f.alta_id = $1 ORDER BY f.id', [id])).rows;
  const titulares = async (nombre: string) => (await db.query('SELECT id FROM titulares WHERE nombre = $1', [nombre])).rowCount;

  it('AC-7: sin firmar, 422 con detalles.firmas en los tres tipos que firman, con y sin ancla; visita y especial siguen igual (B-4)', async () => {
    for (const tipo of ['proveedor', 'escolar']) {
      const r = await c.registrar(c.persona(tipo, `Sin Firma ${tipo}`));
      expect([r.status, r.body.codigo, r.body.detalles.faltan, r.body.detalles.firmas]).toEqual([422, 'DOCUMENTOS_REQUERIDOS', [], [
        { clase: 'aviso_privacidad', titulo: 'Aviso de privacidad', version: expect.any(String), motivo: 'SIN_FIRMAR' },
        { clase: 'reglamento', titulo: tipo === 'escolar' ? 'Reglamento escolar' : 'Reglamento de proveedores', version: expect.any(String), motivo: 'SIN_FIRMAR' },
      ]]);
      expect(await titulares(`Sin Firma ${tipo}`)).toBe(0);
    }
    const id = await c.ancla('residente', 'Sin Firma residente');
    await c.firmar(id, ['aviso_privacidad']);
    // Con TAG y cobro: tampoco queda ticket.
    const antes = (await db.query('SELECT count(*)::int AS n FROM tickets')).rows[0].n;
    const borrador = { metodo: 'efectivo', alta: { titular: c.persona('residente', 'Sin Firma residente', { documentosAlta: id }), tags: [{ numero: '10000961' }] }, renglones: [{ tagIndiceAlta: 0, esquema: 'mensual', meses: 1 }], extras: { nuevoTag: 1 } };
    const previa = await e.api('caja.norte').post(`${V}/cobro/vista-previa`, borrador);
    const cobrar = (k: string) => e.api('caja.norte').post(`${V}/tickets`, { ...borrador, totalEsperadoCentavos: previa.body.totalCentavos }).set('Idempotency-Key', k);
    const falta = await cobrar('firmas-050-1');
    expect([falta.status, falta.body.detalles.faltan, falta.body.detalles.firmas.map((f: Pendiente) => f.clase)]).toEqual([422, [], ['reglamento']]);
    expect([await titulares('Sin Firma residente'), (await db.query('SELECT count(*)::int AS n FROM tickets')).rows[0].n]).toEqual([0, antes]);
    await c.firmar(id, ['reglamento']);
    const [bien, otra] = [await cobrar('firmas-050-2'), await cobrar('firmas-050-2')];
    // B-2: el reintento con la misma llave devuelve lo previo y no vuelve a exigir.
    expect([bien.status, otra.status, otra.body.id]).toEqual([201, 201, bien.body.id]);
    for (const [tipo, extra] of [['visita_programada', {}], ['personal_especial', { dependenciaMotivo: 'Jardinería ficticia' }]] as const) expect([tipo, (await e.api('super.norte').post(`${V}/titulares`, c.persona(tipo, `Libre ${tipo}`, extra))).status]).toEqual([tipo, 201]);
  });

  it('AC-7: firmado en caja, papel y celular se liga con su evidencia intacta; la ficha, su historial y sus archivos lo muestran', async () => {
    // Uno por medio, y el papel con una foto corregida por la caja.
    const enCaja = await c.ancla('residente', 'Firma En Caja');
    await c.firmar(enCaja);
    const papel = await c.ancla('proveedor', 'Firma En Papel');
    for (const clase of CLASES) {
      const hoja = await c.imprimir(papel, clase);
      expect([hoja.status, hoja.headers['content-type']]).toEqual([200, 'application/pdf']);
      const impreso = ((await c.ver(papel)).firmasPendientes as Pendiente[]).find((p) => p.clase === clase)?.impreso;
      expect(impreso?.vale).toBe(true);
      expect((await c.enPapel(papel, { impresionId: impreso?.id as string })).status).toBe(201);
    }
    const malo = (await c.ver(papel)).firmas.find((f: { clase: string }) => f.clase === 'reglamento').documentoId;
    expect([(await c.enPapel(papel, { reemplaza: malo })).status, (await c.ver(papel)).firmas.length]).toEqual([201, 2]);
    const qr = await c.ancla('escolar', 'Firma En Celular');
    const token = await codigo(qr);
    const abierto = await celular('abrir', { token });
    expect([abierto.status, abierto.body.nombre, abierto.body.documentos.length]).toEqual([200, 'Firma E.', 2]);
    expect((await c.ver(qr)).enlaceFirma.abiertoEn).toEqual(expect.any(String));
    for (const clase of CLASES) expect((await enCelular(token, clase)).status).toBe(200);
    // Lo firmado no cuenta como documento subido ni se quita como si lo fuera.
    const lista = await c.ver(enCaja);
    expect([lista.documentos.length, lista.firmas.length, lista.firmasPendientes]).toEqual([2, 2, []]);
    const quitar = await e.api('caja.norte').delete(`${c.alta(enCaja)}/documentos/${lista.firmas[0].documentoId}`);
    expect([quitar.status, quitar.body.codigo]).toEqual([409, 'DOCUMENTO_FIRMADO']);

    for (const [id, tipo, nombre, medio, cuantas] of [[enCaja, 'residente', 'Firma En Caja', 'caja', 2], [papel, 'proveedor', 'Firma En Papel', 'papel', 3], [qr, 'escolar', 'Firma En Celular', 'celular', 2]] as const) {
      const antes = await evidencia(id);
      expect(antes.map((f) => f.titular_id)).toEqual(Array(cuantas).fill(null));
      const r = await c.registrar(c.persona(tipo, nombre, { documentosAlta: id }));
      expect([nombre, r.status, r.body.codigo]).toEqual([nombre, 201, undefined]);
      // Ni `firmado_en` ni nada más cambia.
      expect(await evidencia(id)).toEqual(antes.map((f) => ({ ...f, titular_id: r.body.id })));
      const ficha = (await e.api('super.norte').get(`${V}/titulares/${r.body.id}/documentos`)).body;
      expect([ficha.firmas.map((f: { medio: string; alCorriente: boolean }) => [f.medio, f.alCorriente]), ficha.firmasPendientes, ficha.enlaceFirma]).toEqual([[[medio, true], [medio, true]], [], null]);
      expect((await e.api('super.norte').get(`${V}/documentos/${ficha.firmas[0].documentoId}/archivo`)).status).toBe(200);
      const acciones = (await e.api('super.norte').get(`${V}/titulares/${r.body.id}/historial?tipo=documentos`)).body.items.map((m: { accion: string }) => m.accion);
      expect([nombre, acciones.filter((a: string) => a === 'firmar').length, acciones.includes('imprimir_para_firmar'), acciones.includes('crear_codigo_firma')]).toEqual([nombre, 2, medio === 'papel', medio === 'celular']);
    }
    // La foto corregida y las hojas impresas también quedaron en el titular.
    expect((await db.query("SELECT estado, count(*)::int AS n FROM documentos_titular WHERE alta_id = $1 AND titular_id IS NOT NULL GROUP BY 1 ORDER BY 1", [papel])).rows).toEqual([{ estado: 'activo', n: 2 }, { estado: 'reemplazado', n: 1 }]);
    expect((await db.query('SELECT count(*)::int AS n FROM firmas_impresiones WHERE alta_id = $1 AND titular_id IS NULL', [papel])).rows[0].n).toBe(0);
  });

  it('AC-9: si cambian el nombre o la unidad después de firmar hay que firmar otra vez; si vuelven a ser los de antes, lo firmado vale', async () => {
    const id = await c.ancla('residente', 'Nombre Original');
    const datos = (nombre: string, unidadId = unidades[0]) => ({ tipo: 'residente', tenencia: 'propietario', nombre, unidadId });
    // A media lectura.
    const leido = await c.leer(id, 'aviso_privacidad');
    await c.preparar(id, datos('Nombre Corregido'));
    const tarde = await c.mandar(id, 'aviso_privacidad', leido);
    expect([tarde.status, tarde.body.codigo]).toEqual([409, 'DATOS_CAMBIARON']);
    await c.preparar(id, datos('Nombre Original'));
    await c.firmar(id);
    const cambiaron = [['aviso_privacidad', 'DATOS_CAMBIARON'], ['reglamento', 'DATOS_CAMBIARON']];
    for (const x of [datos('Nombre Corregido'), datos('Nombre Original', unidades[1])]) {
      await c.preparar(id, x);
      expect([await motivos(id), (await c.ver(id)).firmas]).toEqual([cambiaron, []]);
      const r = await c.registrar(c.persona('residente', x.nombre, { unidadId: x.unidadId, documentosAlta: id }));
      expect([r.status, r.body.codigo, r.body.detalles.firmas.map((f: Pendiente) => [f.clase, f.motivo])]).toEqual([422, 'DOCUMENTOS_REQUERIDOS', cambiaron]);
    }
    await c.preparar(id, datos('Nombre Original'));
    expect(await motivos(id)).toEqual([]);
    // Manda lo que se registra, no lo que dice la ancla.
    expect((await c.registrar(c.persona('residente', 'Nombre Corregido', { documentosAlta: id }))).body.detalles.firmas).toHaveLength(2);
    // Una hoja impresa con el nombre anterior no se recibe.
    await c.preparar(id, datos('Nombre Final'));
    await c.imprimir(id, 'reglamento');
    const impreso = ((await c.ver(id)).firmasPendientes as Pendiente[])[1].impreso as { id: string; vale: boolean };
    await c.preparar(id, datos('Nombre Final Bis'));
    expect(((await c.ver(id)).firmasPendientes as Pendiente[])[1].impreso).toMatchObject({ id: impreso.id, vale: false });
    const hoja = await c.enPapel(id, { impresionId: impreso.id });
    expect([hoja.status, hoja.body.codigo]).toEqual([409, 'DATOS_CAMBIARON']);
    // Firma con el nombre final: solo eso se liga; lo del nombre anterior se queda para la purga.
    await c.preparar(id, datos('Nombre Final'));
    await c.firmar(id);
    const r = await c.registrar(c.persona('residente', 'Nombre Final', { documentosAlta: id }));
    expect(r.status).toBe(201);
    expect((await db.query("SELECT impreso->>'nombre' AS nombre, titular_id = $2 AS ligada, count(*)::int AS n FROM firmas_titular WHERE alta_id = $1 GROUP BY 1, 2 ORDER BY 1", [id, r.body.id])).rows).toEqual([
      { nombre: 'Nombre Final', ligada: true, n: 2 }, { nombre: 'Nombre Original', ligada: null, n: 2 },
    ]);
  });

  it('cambiar de tipo pide su reglamento y conserva el aviso; una versión que exige firmar otra vez, también', async () => {
    const id = await c.ancla('proveedor', 'Cambia De Tipo');
    await c.firmar(id);
    await c.preparar(id, { tipo: 'escolar', nombre: 'Cambia De Tipo' });
    expect(await motivos(id)).toEqual([['reglamento', 'SIN_FIRMAR']]);
    await c.preparar(id, { tipo: 'visita_programada', nombre: 'Cambia De Tipo' });
    expect(await motivos(id)).toEqual([]);
    await c.preparar(id, { tipo: 'proveedor', nombre: 'Cambia De Tipo' });
    const versiones = textos.versiones('reglamento_proveedor');
    const texto = '# Reglamento\n\nOtro texto de {{fraccionamiento}}.';
    versiones.push({ version: '2099-01-01', texto, sha256: sha256(texto), borrador: false, exigeFirmarOtraVez: true, variables: ['fraccionamiento'] });
    try {
      expect(await motivos(id)).toEqual([['reglamento', 'VERSION_NUEVA']]);
      expect((await c.registrar(c.persona('proveedor', 'Cambia De Tipo', { documentosAlta: id }))).body.detalles.firmas).toEqual([{ clase: 'reglamento', titulo: 'Reglamento de proveedores', version: '2099-01-01', motivo: 'VERSION_NUEVA' }]);
    } finally {
      versiones.pop();
    }
    expect((await c.registrar(c.persona('proveedor', 'Cambia De Tipo', { documentosAlta: id }))).status).toBe(201);
  });

  it('sin nombre, o un residente sin unidad, no se firma; quien no firma, tampoco; otra privada no la ve', async () => {
    const id = randomUUID();
    for (const [cuerpo, faltan] of [[{ tipo: 'residente' }, ['nombre', 'unidadId']], [{ tipo: 'residente', nombre: 'Sin Unidad' }, ['unidadId']], [{ tipo: 'proveedor' }, ['nombre']]] as const) {
      await c.preparar(id, cuerpo);
      for (const r of [await e.api('caja.norte').get(`${c.alta(id)}/firmas/reglamento/texto`), await c.imprimir(id, 'reglamento'), await e.api('caja.norte').post(`${c.alta(id)}/enlaces-firma`)]) expect([r.status, r.body.codigo, r.body.detalles]).toEqual([422, 'DATOS_INCOMPLETOS', { faltan }]);
    }
    await c.preparar(id, { tipo: 'visita_programada', nombre: 'Visita Ficticia' });
    for (const r of [await c.imprimir(id, 'reglamento'), await e.api('caja.norte').post(`${c.alta(id)}/enlaces-firma`), await c.enPapel(id, {})]) expect([r.status, r.body.codigo]).toEqual([422, 'DOCUMENTO_NO_APLICA']);
    await c.preparar(id, { tipo: 'proveedor', nombre: 'Proveedor Del Norte' });
    const l = await c.leer(id, 'reglamento');
    for (const r of [await e.api('caja.sur').get(`${c.alta(id)}/firmas/reglamento/texto`), await c.mandar(id, 'reglamento', l, {}, 'caja.sur'), await c.enPapel(id, {}, 'caja.sur'), await e.api('caja.sur').post(`${c.alta(id)}/enlaces-firma`), await e.api('caja.sur').delete(`${c.alta(id)}/enlaces-firma`)]) expect(r.status).toBe(404);
  });

  it('doble envío en el alta: una sola firma; otra distinta con los mismos datos, YA_FIRMADO', async () => {
    const id = await c.ancla('proveedor', 'Doble Envio');
    const l = await c.leer(id, 'reglamento');
    expect((await Promise.all([c.mandar(id, 'reglamento', l), c.mandar(id, 'reglamento', l)])).map((r) => r.status)).toEqual([201, 201]);
    expect(await evidencia(id)).toHaveLength(1);
    expect((await c.mandar(id, 'reglamento', l, { trazo: { ...TRAZO, lineas: [[[0, 0], [300, 150]]] } })).body.codigo).toBe('YA_FIRMADO');
  });

  it('AC-10: el código deja de servir al registrar el alta, al vencerla o al pedir otro; y nadie firma después', async () => {
    const NO_SIRVE = [410, 'ENLACE_NO_VIGENTE'];
    const id = await c.ancla('proveedor', 'Codigo Del Alta');
    const viejo = await codigo(id);
    const token = await codigo(id);
    expect([(await celular('abrir', { token: viejo })).status, (await celular('abrir', { token })).status]).toEqual([410, 200]);
    const enMano = (await celular('texto', { token, clase: 'reglamento' })).body;
    // Se firma en la caja mientras el código sigue abierto en el celular, y se registra.
    await c.firmar(id, ['aviso_privacidad']);
    const l = await c.leer(id, 'reglamento');
    await c.firmar(id, ['reglamento']);
    const otro = await c.ancla('proveedor', 'Codigo Vivo');
    await c.firmar(otro);
    // Un código vivo de un alta ya firmada (p. ej. se pidió antes de cambiar el nombre y volver): al ligar se cancela.
    await db.query("INSERT INTO enlaces_firma (empresa_id, privada_id, alta_id, creado_por, token_sha256, expira_en) SELECT empresa_id, privada_id, id, creado_por, $2, now() + interval '20 minutes' FROM altas_en_espera WHERE id = $1", [otro, sha256('codigo-vivo')]);
    expect((await c.registrar(c.persona('proveedor', 'Codigo Vivo', { documentosAlta: otro }))).status).toBe(201);
    expect((await db.query('SELECT cancelado_en IS NOT NULL AS cancelado FROM enlaces_firma WHERE token_sha256 = $1', [sha256('codigo-vivo')])).rows).toEqual([{ cancelado: true }]);
    const r = await c.registrar(c.persona('proveedor', 'Codigo Del Alta', { documentosAlta: id }));
    expect(r.status).toBe(201);
    for (const x of [await celular('abrir', { token }), await celular('firmar', { token, clase: 'reglamento', version: enMano.version, huella: enMano.huella, leidoCompleto: true, trazo: TRAZO })]) expect([x.status, x.body.codigo, x.body.detalles]).toEqual([...NO_SIRVE, undefined]);
    for (const x of [await c.mandar(id, 'reglamento', l), await c.imprimir(id, 'reglamento'), await c.enPapel(id, {}), await e.api('caja.norte').post(`${c.alta(id)}/enlaces-firma`)]) expect([x.status, x.body.codigo, x.body.detalles]).toEqual([409, 'ALTA_YA_REGISTRADA', { titularId: r.body.id }]);

    // Vencida la ancla, aunque al código le queden minutos (y a uno nuevo no se le dan más de los que le quedan al alta).
    const vence = await c.ancla('proveedor', 'Codigo Que Vence');
    await db.query("UPDATE altas_en_espera SET expira_en = now() + interval '5 minutes' WHERE id = $1", [vence]);
    const corto = await codigo(vence);
    expect((await db.query('SELECT e.expira_en = a.expira_en AS igual FROM enlaces_firma e JOIN altas_en_espera a ON a.id = e.alta_id WHERE a.id = $1', [vence])).rows).toEqual([{ igual: true }]);
    const texto = (await celular('texto', { token: corto, clase: 'reglamento' })).body;
    await db.query("UPDATE altas_en_espera SET creado_en = now() - interval '2 days', expira_en = now() - interval '1 second' WHERE id = $1", [vence]);
    for (const x of [await celular('abrir', { token: corto }), await celular('firmar', { token: corto, clase: 'reglamento', version: texto.version, huella: texto.huella, leidoCompleto: true, trazo: TRAZO })]) expect([x.status, x.body.codigo]).toEqual(NO_SIRVE);
    expect((await c.imprimir(vence, 'reglamento')).body.codigo).toBe('ALTA_VENCIDA');
  });

  it('AC-10: una firma que llega mientras se registra el alta espera y se rechaza, sin dejar evidencia ni archivo', async () => {
    const id = await c.ancla('proveedor', 'Carrera Ficticia');
    const l = await c.leer(id, 'reglamento');
    const archivos = almacen.cuantos();
    const otra = new Client({ connectionString: e.base.urlAdmin });
    await otra.connect();
    try {
      await otra.query('BEGIN');
      await otra.query('UPDATE altas_en_espera SET titular_id = $2, ligada_en = now() WHERE id = $1', [id, e.ids.titulares.jardines]);
      const enCurso = c.mandar(id, 'reglamento', l).then((r) => r);
      await esperarBloqueo(db);
      await otra.query('COMMIT');
      const r = await enCurso;
      expect([r.status, r.body.codigo]).toEqual([409, 'ALTA_YA_REGISTRADA']);
    } finally {
      await otra.end();
    }
    expect([await evidencia(id), almacen.cuantos()]).toEqual([[], archivos]);
  });

  it('D2: al vencer, la purga borra las firmas, las hojas impresas y sus archivos sin ligar; lo ligado queda igual', async () => {
    const abandonada = await c.ancla('proveedor', 'Abandonada Ficticia');
    await c.firmar(abandonada, ['aviso_privacidad']);
    await c.imprimir(abandonada, 'reglamento');
    const impresionId = ((await c.ver(abandonada)).firmasPendientes as Pendiente[])[0].impreso?.id as string;
    expect((await c.enPapel(abandonada, { impresionId })).status).toBe(201);
    const firmado = (await c.ver(abandonada)).firmas.find((f: { medio: string }) => f.medio === 'papel').documentoId;
    expect((await c.enPapel(abandonada, { reemplaza: firmado })).status).toBe(201);
    await db.query("INSERT INTO enlaces_firma (empresa_id, privada_id, alta_id, creado_por, token_sha256, expira_en) SELECT empresa_id, privada_id, id, creado_por, $2, now() + interval '20 minutes' FROM altas_en_espera WHERE id = $1", [abandonada, sha256('abandonada')]);
    const ligada = await c.ancla('proveedor', 'Ligada Con Sobrante');
    // Un código que se abrió para leer y se canceló: anotó la huella del nombre y el domicilio, que no lleva sal.
    expect((await celular('texto', { token: await codigo(ligada), clase: 'reglamento' })).status).toBe(200);
    expect((await e.api('caja.norte').delete(`${c.alta(ligada)}/enlaces-firma`)).status).toBe(204);
    await db.query(`UPDATE enlaces_firma SET leido = '{"reglamento": {"a": "b"}}' WHERE token_sha256 = $1`, [sha256('abandonada')]);
    const leidos = async () => (await db.query('SELECT leido FROM enlaces_firma WHERE alta_id = ANY($1)', [[abandonada, ligada]])).rows.map((x) => Object.keys(x.leido));
    expect(await leidos()).toEqual([['reglamento'], ['reglamento']]);
    await c.firmar(ligada);
    await c.preparar(ligada, { tipo: 'proveedor', nombre: 'Ligada Definitiva' });
    await c.firmar(ligada);
    const r = await c.registrar(c.persona('proveedor', 'Ligada Definitiva', { documentosAlta: ligada }));
    expect(r.status).toBe(201);
    const deLigada = (await evidencia(ligada)).filter((f) => f.titular_id);
    const vigente = await c.ancla('proveedor', 'Todavia Vigente');
    await c.firmar(vigente);
    const claves = async (id: string, ligado: boolean) => (await db.query('SELECT clave FROM documentos_titular WHERE alta_id = $1 AND (titular_id IS NOT NULL) = $2', [id, ligado])).rows.map((x) => x.clave as string);
    const [sobran, quedan] = [[...(await claves(abandonada, false)), ...(await claves(ligada, false))], await claves(ligada, true)];
    expect([sobran.length, quedan.length]).toEqual([5, 2]);
    await db.query("UPDATE altas_en_espera SET creado_en = now() - interval '2 days', expira_en = now() - interval '1 minute' WHERE id = ANY($1)", [[abandonada, ligada]]);
    // Vencida: nada de lo firmado se ve ni cuenta.
    const vista = await c.ver(abandonada);
    expect([vista.vencida, vista.vencidos, vista.firmas, vista.firmasPendientes.map((p: Pendiente) => [p.motivo, p.impreso]), vista.enlaceFirma]).toEqual([true, [], [], [['SIN_FIRMAR', null], ['SIN_FIRMAR', null]], null]);
    expect((await c.registrar(c.persona('proveedor', 'Abandonada Ficticia', { documentosAlta: abandonada }))).body.detalles.firmas).toHaveLength(2);

    expect(await e.app.get(PurgaAltasEnEspera).correr()).toMatchObject({ fallidos: 0 });
    expect([await evidencia(abandonada), await evidencia(ligada), (await evidencia(vigente)).length]).toEqual([[], deLigada, 2]);
    expect((await db.query('SELECT count(*)::int AS n FROM firmas_impresiones WHERE alta_id = $1', [abandonada])).rows[0].n).toBe(0);
    expect((await db.query('SELECT cancelado_en IS NOT NULL AS cancelado FROM enlaces_firma WHERE token_sha256 = $1', [sha256('abandonada')])).rows).toEqual([{ cancelado: true }]);
    // Ni en los vivos ni en los que ya estaban cancelados.
    expect(await leidos()).toEqual([[], []]);
    expect([await Promise.all(sobran.map((k) => almacen.existe(k))), await Promise.all(quedan.map((k) => almacen.existe(k)))]).toEqual([Array(5).fill(false), Array(2).fill(true)]);
    expect((await db.query('SELECT count(*)::int AS n FROM altas_en_espera WHERE id = ANY($1) AND purgada_en IS NOT NULL AND nombre IS NULL', [[abandonada, ligada]])).rows[0].n).toBe(2);
    // En ningún lado queda el nombre de quien no se registró.
    for (const t of ['bitacora', 'firmas_titular', 'firmas_impresiones', 'documentos_titular', 'altas_en_espera', 'enlaces_firma']) expect([t, (await db.query(`SELECT count(*)::int AS n FROM ${t} x WHERE x::text LIKE '%Abandonada Ficticia%' OR x::text LIKE '%Ligada Con Sobrante%'`)).rows[0].n]).toEqual([t, 0]);
  });

  it('si la calle cambia de nombre entre comprobar y ligar, se liga lo mismo que se comprobó: nunca un 201 con las firmas sueltas', async () => {
    const id = await c.ancla('residente', 'Calle Que Cambia');
    await c.firmar(id);
    const [calle] = (await db.query('SELECT c.id, c.nombre FROM unidades u JOIN calles c ON c.id = u.calle_id WHERE u.id = $1', [unidades[0]])).rows;
    const original = pendientes.firmasDe;
    const espia = jest.spyOn(pendientes, 'firmasDe').mockImplementationOnce(async (...x) => {
      const r = await original(...x);
      await db.query("UPDATE calles SET nombre = 'Calle Renombrada' WHERE id = $1", [calle.id]);
      return r;
    });
    try {
      const r = await c.registrar(c.persona('residente', 'Calle Que Cambia', { documentosAlta: id }));
      expect(r.status).toBe(201);
      expect((await db.query('SELECT nombre FROM calles WHERE id = $1', [calle.id])).rows).toEqual([{ nombre: 'Calle Renombrada' }]);
      expect((await evidencia(id)).map((f) => f.titular_id)).toEqual([r.body.id, r.body.id]);
    } finally {
      espia.mockRestore();
      await db.query('UPDATE calles SET nombre = $2 WHERE id = $1', [calle.id, calle.nombre]);
    }
  });

  it('B-1: la importación no pide firmas', async () => {
    const libro = new ExcelJS.Workbook();
    libro.addWorksheet('Titulares').addRows([['clave_externa', 'tipo', 'nombre', 'celular', 'calle', 'edificio', 'interior', 'tenencia'], ['F-1', 'residente', 'Importado Sin Firmas', '8710000854', 'Calle Uno', 'Torre B', '951', 'propietario']]);
    libro.addWorksheet('Tags').addRows([['numero', 'titular', 'pagado_hasta', 'estatus'], ['30000951', 'F-1', '2026-12', 'OK']]);
    const r = await e.api('admin.demo').enviarArchivo(`${V}/importaciones`, Buffer.from(await libro.xlsx.writeBuffer()), 'archivo.xlsx');
    expect([r.status, r.body.errores]).toEqual([201, []]);
    expect((await e.api('admin.demo').post(`${V}/importaciones/${r.body.id}/confirmar`)).status).toBe(200);
    expect(await titulares('Importado Sin Firmas')).toBe(1);
  });
});

describe('firmas en el alta (spec 050, F2) con FIRMAS_ALTA_EXIGIR apagada (compatibilidad con la web de la F1)', () => {
  let e: Escenario;
  let db: Client;
  let unidadId: string;
  beforeAll(async () => {
    Object.assign(process.env, { DOCUMENTOS_ALMACEN: 'memoria', DOCUMENTOS_ALTA_EXIGIR: 'true' });
    e = await escenarioHttp(['caja.norte']);
    for (const v of ['DOCUMENTOS_ALMACEN', 'DOCUMENTOS_ALTA_EXIGIR']) delete process.env[v];
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
    unidadId = (await db.query('SELECT id FROM unidades WHERE privada_id = $1 ORDER BY clave LIMIT 1', [e.ids.privadas.norte])).rows[0].id;
  });
  afterAll(async () => {
    await db.end();
    await e.cerrar();
  });

  it('sin firmas se registra como antes, con ancla o sin ella, y quedan pendientes en la ficha; lo que sí se firmó se liga', async () => {
    const c = caja(e, () => unidadId);
    expect((await c.registrar(c.persona('proveedor', 'Web Vieja Proveedor'))).status).toBe(201);
    const id = await c.ancla('residente', 'Web Vieja Residente');
    await c.firmar(id, ['aviso_privacidad']);
    const r = await c.registrar(c.persona('residente', 'Web Vieja Residente', { documentosAlta: id }));
    expect(r.status).toBe(201);
    const ficha = (await e.api('caja.norte').get(`${V}/titulares/${r.body.id}/documentos`)).body;
    expect([ficha.firmas.map((f: { clase: string }) => f.clase), ficha.firmasPendientes.map((p: Pendiente) => [p.clase, p.motivo])]).toEqual([['aviso_privacidad'], [['reglamento', 'SIN_FIRMAR']]]);
  });
});
