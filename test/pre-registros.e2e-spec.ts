import { Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import request from 'supertest';
import { ALMACEN_ARCHIVOS, AlmacenMemoria } from '../src/comun/almacen-archivos';
import { sha256 } from '../src/comun/sha256';
import type { Trazo } from '../src/core/firmas';
import { AccesoResidenteDb } from '../src/db/acceso-residente';
import { type EnlaceRegistro, EnlacesPreRegistroDb } from '../src/db/enlaces-pre-registro';
import { PurgaAltasEnEspera } from '../src/modulos/altas-en-espera/purga.job';
import type { SubirDocumentoDto } from '../src/modulos/documentos/documentos.dto';
import type { Recibidos } from '../src/modulos/documentos/recepcion';
import * as pendientes from '../src/modulos/firmas/pendientes';
import * as enlace from '../src/modulos/pre-registros/enlace';
import { RegistroService } from '../src/modulos/pre-registros/registro.service';
import { cliente, crearDs, entrar, esperarBloqueo, escenarioHttp, ORIGEN, probar } from './arnes';

/**
 * Spec 051 (T-1a): el pre-registro en la caja. Lo que hace la persona en su celular se prepara con `RegistroService`, el mismo código que usan sus rutas
 * públicas, y firma en `/firma/*`. `FIRMAS_ALTA_EXIGIR` va apagado en toda la suite: en un pre-registro las firmas se exigen igual (AC-12). Todo es inventado.
 */
const V = '/api/v1';
const P = `${V}/pre-registros`;
const TRAZO: Trazo = { ancho: 400, alto: 200, lineas: [[[20, 180], [20, 20]], [[20, 180], [380, 180]]] };
const CLASES = ['aviso_privacidad', 'reglamento'] as const;
type Tipo = 'residente' | 'proveedor' | 'escolar';
type Api = ReturnType<typeof cliente>;
interface Pre { id: string; token: string; tipo: Tipo; nombre: string; celular: string }

describe('pre-registros en la caja (spec 051)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  let almacen: AlmacenMemoria;
  let registro: RegistroService;
  let enlaces: EnlacesPreRegistroDb;
  let unidades: string[];
  let otraSesion: Api;
  let n = 0;

  beforeAll(async () => {
    Object.assign(process.env, { DOCUMENTOS_ALMACEN: 'memoria', DOCUMENTOS_ALTA_EXIGIR: 'false', FIRMAS_ALTA_EXIGIR: 'false' });
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte', 'caja.sur']);
    for (const v of ['DOCUMENTOS_ALMACEN', 'DOCUMENTOS_ALTA_EXIGIR', 'FIRMAS_ALTA_EXIGIR']) delete process.env[v];
    almacen = e.app.get(ALMACEN_ARCHIVOS);
    registro = e.app.get(RegistroService);
    enlaces = e.app.get(EnlacesPreRegistroDb);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
    unidades = (await db.query('SELECT id FROM unidades WHERE privada_id = $1 ORDER BY clave LIMIT 2', [e.ids.privadas.norte])).rows.map((r) => r.id);
    otraSesion = (await entrar(e.app, 'caja.norte')).api;
    for (const nivel of ['log', 'warn'] as const) jest.spyOn(Logger.prototype, nivel).mockImplementation(() => undefined);
  });
  beforeEach(() => db.query('DELETE FROM limites_residente'));
  afterAll(async () => {
    jest.restoreAllMocks();
    await db.end();
    await e.cerrar();
  });

  // --- la persona, en su celular ---
  const vigente = async (token: string): Promise<EnlaceRegistro> => {
    const x = await enlaces.resolver(sha256(token));
    if (!x) throw new Error('el enlace no sirve');
    return x;
  };
  const pdf = (): Buffer => Buffer.from(`%PDF-1.4\n% documento ficticio ${++n}\n%%EOF\n`);
  const archivo = (): Recibidos => {
    const contenido = pdf();
    return { archivo: [{ huella: sha256(contenido.toString()), pdf: contenido }] };
  };
  const publica = (ruta: string, cuerpo: object) => request(e.app.getHttpServer()).post(`${V}/firma/${ruta}`).set('Origin', ORIGEN).set('User-Agent', 'Navegador de prueba/1.0').send(cuerpo);
  const firmarCon = async (token: string, clases: readonly string[] = CLASES) => {
    for (const clase of clases) {
      const l = (await publica('texto', { token, clase })).body;
      const r = await publica('firmar', { token, clase, version: l.version, huella: l.huella, leidoCompleto: true, trazo: TRAZO });
      expect([clase, r.status, r.body.codigo]).toEqual([clase, 200, undefined]);
    }
  };
  const crear = async (tipo: Tipo, api: Api = e.api('caja.norte')) => {
    const r = await api.post(P, { tipo, ...(tipo === 'residente' ? { unidadId: unidades[0] } : {}) });
    expect([r.status, r.body.codigo]).toEqual([201, undefined]);
    return r.body as { id: string; token: string; venceEn: string };
  };
  const extras = (tipo: Tipo) => (tipo === 'residente' ? { tenencia: 'propietario' } : tipo === 'proveedor' ? { razonSocial: 'Ficticio SA' } : { puesto: 'docente', escuela: 'Escuela Ficticia' });
  /** Llenado y firmado, sin terminar. */
  const llenar = async (tipo: Tipo, nombre: string): Promise<Pre> => {
    const { id, token } = await crear(tipo);
    const x = await vigente(token);
    const celular = `87100051${String(++n % 100).padStart(2, '0')}`;
    await registro.guardarDatos(x, token, { nombre, celular, correo: 'persona@ejemplo.test', ...extras(tipo) });
    await registro.guardarVehiculos(x, token, [{ marcaModelo: 'Modelo Ficticio', placas: `FIC${String(++n).padStart(4, '0')}` }]);
    if (tipo === 'residente') for (const clase of ['ine', 'comprobante_domicilio']) await registro.subir(x, token, { clase } as SubirDocumentoDto, archivo());
    await firmarCon((await registro.codigoDeFirma(x, token)).token);
    return { id, token, tipo, nombre, celular };
  };
  const terminado = async (tipo: Tipo, nombre: string): Promise<Pre & { codigo: string }> => {
    const p = await llenar(tipo, nombre);
    return { ...p, codigo: await registro.terminar(await vigente(p.token), p.token) };
  };

  // --- la caja ---
  const retomar = (codigo: string, extra: object = {}, api: Api = e.api('caja.norte')) => api.post(`${P}/retomar`, { codigo, ...extra });
  const tomado = async (tipo: Tipo, nombre: string) => {
    const p = await terminado(tipo, nombre);
    const r = await retomar(p.codigo);
    expect([r.status, r.body.codigo]).toEqual([200, undefined]);
    return { ...p, visto: r.body };
  };
  const estado = async (id: string, api: Api = e.api('caja.norte')) => (await api.get(`${P}/${id}`)).body;
  const persona = (p: Pre, extra: object = {}) => ({ tipo: p.tipo, nombre: p.nombre, celular: p.celular, ...(p.tipo === 'residente' ? { unidadId: unidades[0] } : {}), ...extras(p.tipo), documentosAlta: p.id, ...extra });
  const registrar = (p: Pre, api: Api = e.api('caja.norte'), extra: object = {}) => api.post(`${V}/titulares`, persona(p, extra));
  const cobrar = async (p: Pre, tag: string, api: Api) => {
    const borrador = { metodo: 'efectivo', alta: { titular: persona(p), tags: [{ numero: tag }] }, renglones: [{ tagIndiceAlta: 0, esquema: 'mensual', meses: 1 }], extras: { nuevoTag: 1 } };
    const previa = await api.post(`${V}/cobro/vista-previa`, borrador);
    expect(previa.status).toBe(200);
    return api.post(`${V}/tickets`, { ...borrador, totalEsperadoCentavos: previa.body.totalCentavos }).set('Idempotency-Key', randomUUID());
  };
  const guardar = (p: Pre, extra: object = {}, api: Api = e.api('caja.norte')) =>
    api.put(`${P}/${p.id}`, { nombre: p.nombre, celular: p.celular, vehiculos: [], ...(p.tipo === 'residente' ? { unidadId: unidades[0] } : {}), ...extras(p.tipo), ...extra });
  const subir = (id: string, api: Api) => api.post(`${V}/altas-en-espera/${id}/documentos`).unset('Content-Type').field('clase', 'ine').attach('archivo', pdf(), 'Documento Ficticio.pdf');
  const firmarEnCaja = async (id: string, api: Api, clase: string = CLASES[0]) => {
    const l = (await api.get(`${V}/altas-en-espera/${id}/firmas/${clase}/texto`)).body;
    return api.post(`${V}/altas-en-espera/${id}/firmas`, { clase, version: l.version ?? '1', huella: l.huella ?? 'a'.repeat(64), huellaImpreso: l.huellaImpreso ?? 'a'.repeat(64), leidoCompleto: true, trazo: TRAZO });
  };
  const una = async (sql: string, p: unknown[] = []) => (await db.query(sql, p)).rows[0];
  const cuantos = async (sql: string, p: unknown[] = []): Promise<number> => (await una(`SELECT count(*)::int AS n FROM ${sql}`, p)).n;
  const hay = async (nombre: string) => [await cuantos('titulares WHERE nombre = $1', [nombre]), await cuantos('tickets')];
  const perdido = (motivo: string, nombre: unknown = expect.any(String)) => ({ codigo: 'PRE_REGISTRO_PERDIDO', detalles: { motivo, tomadoPor: motivo === 'SIN_TOMAR' ? null : { nombre }, desde: motivo === 'SIN_TOMAR' ? null : expect.any(String) } });

  it('SCRUM-84: la persona no se entera de que su número está en uso; la caja sí, al registrarla', async () => {
    const ocupado = (await una("SELECT celular FROM titulares WHERE privada_id = $1 AND estado = 'activo' AND celular <> '0000000000' ORDER BY celular LIMIT 1", [e.ids.privadas.norte])).celular as string;
    const respuestas = [];
    for (const celular of [ocupado, '8710005190']) {
      const token = (await crear('proveedor')).token;
      const x = await vigente(token);
      const datos = await registro.guardarDatos(x, token, { nombre: 'Persona Sin Saber', celular, correo: 'persona@ejemplo.test', ...extras('proveedor') });
      respuestas.push(JSON.parse(JSON.stringify(datos ?? null).split(celular).join('CELULAR')));
    }
    expect(respuestas[0]).toEqual(respuestas[1]);

    const { id, token } = await crear('proveedor');
    const x = await vigente(token);
    await registro.guardarDatos(x, token, { nombre: 'Proveedor Repetido', celular: ocupado, correo: 'persona@ejemplo.test', ...extras('proveedor') });
    await registro.guardarVehiculos(x, token, []);
    await firmarCon((await registro.codigoDeFirma(x, token)).token);
    const p: Pre = { id, token, tipo: 'proveedor', nombre: 'Proveedor Repetido', celular: ocupado };
    expect((await retomar(await registro.terminar(await vigente(token), token))).status).toBe(200);
    const r = await registrar(p);
    expect([r.status, r.body.codigo]).toEqual([409, 'CELULAR_EN_USO']);
    expect(await hay(p.nombre)).toEqual([0, expect.any(Number)]);
  });

  it('crear, estado y retomar: 48 h, validación, sin datos de la persona en el estado y todo lo capturado al retomar', async () => {
    for (const mal of [{ tipo: 'residente' }, { tipo: 'proveedor', unidadId: unidades[0] }, { tipo: 'visita_programada' }]) expect([mal, (await e.api('caja.norte').post(P, mal)).status]).toEqual([mal, 400]);
    expect((await e.api('caja.norte').post(P, { tipo: 'residente', unidadId: randomUUID() })).status).toBe(404);
    const r = await e.api('caja.norte').post(P, { tipo: 'residente', unidadId: unidades[0] });
    expect(r.body).toEqual({ id: expect.any(String), token: expect.stringMatching(/^[\w-]{43}$/), venceEn: expect.any(String), tipo: 'residente', unidad: { id: unidades[0], clave: expect.any(String) }, correoDisponible: false });
    expect(r.headers['cache-control']).toBe('no-store');
    expect(Math.round((Date.parse(r.body.venceEn) - Date.now()) / 60000)).toBe(48 * 60);
    expect((await estado(r.body.id)).estado).toBe('sin_abrir');
    await db.query('UPDATE enlaces_pre_registro SET abierto_en = now() WHERE alta_id = $1', [r.body.id]);
    expect((await estado(r.body.id)).estado).toBe('abierto');

    const p = await terminado('residente', 'Persona Completa Ficticia');
    const listo = await estado(p.id);
    expect(listo).toMatchObject({ estado: 'terminado', tomadoPor: null });
    expect(JSON.stringify(listo)).not.toMatch(new RegExp(`Completa|${p.celular}|${p.codigo}`));
    const visto = await retomar(p.codigo);
    expect([visto.status, visto.headers['cache-control']]).toEqual([200, 'no-store']);
    expect(visto.body).toMatchObject({ id: p.id, tipo: 'residente', nombre: p.nombre, tenencia: 'propietario', celular: p.celular, correo: 'persona@ejemplo.test', vehiculos: [{ marcaModelo: 'Modelo Ficticio' }], documentos: { faltan: [], firmasPendientes: [] } });
    expect(await estado(p.id)).toMatchObject({ estado: 'tomado', tomadoPor: { nombre: expect.any(String) } });
    // Por la ruta del alta de la caja no se le cambia el tipo; y un alta de la caja no es un pre-registro.
    expect((await e.api('caja.norte').put(`${V}/altas-en-espera/${p.id}`, { tipo: 'proveedor', nombre: 'Otra' })).status).toBe(404);
    const deCaja = randomUUID();
    const caja = await e.api('caja.norte').put(`${V}/altas-en-espera/${deCaja}`, { tipo: 'proveedor', nombre: 'De Caja Ficticia' });
    expect([caja.status, Math.round((Date.parse(caja.body.venceEn) - Date.now()) / 60000)]).toEqual([200, 24 * 60]);
    for (const x of [await e.api('caja.norte').get(`${P}/${deCaja}`), await e.api('caja.norte').delete(`${P}/${deCaja}`), await e.api('caja.norte').post(`${P}/${deCaja}/enlace`), await e.api('caja.sur').get(`${P}/${p.id}`)]) expect(x.status).toBe(404);
  });

  it('AC-2: un QR nuevo invalida el anterior, conserva lo guardado y no alarga; terminado ya no hay QR', async () => {
    const { id, token, venceEn } = await crear('proveedor');
    await registro.guardarDatos(await vigente(token), token, { nombre: 'Persona Renovada', celular: '8710005100', razonSocial: 'Ficticio SA' });
    const viejo = await vigente(token);
    const r = await e.api('super.norte').post(`${P}/${id}/enlace`);
    expect([r.status, r.body.id, r.body.venceEn]).toEqual([201, id, venceEn]);
    expect(await enlaces.resolver(sha256(token))).toBeNull();
    // También para quien ya lo había resuelto: se comprueba otra vez al guardar.
    await expect(registro.guardarVehiculos(viejo, token, [])).rejects.toMatchObject({ response: { codigo: 'ENLACE_NO_VIGENTE' } });
    expect(await una('SELECT nombre, datos FROM altas_en_espera WHERE id = $1', [id])).toEqual({ nombre: 'Persona Renovada', datos: { celular: '8710005100', razonSocial: 'Ficticio SA' } });
    const p = await terminado('proveedor', 'Persona Terminada');
    const no = await e.api('caja.norte').post(`${P}/${p.id}/enlace`);
    expect([no.status, no.body.codigo]).toEqual([409, 'PRE_REGISTRO_TERMINADO']);
    await expect(registro.guardarVehiculos(await vigente(p.token), p.token, [])).rejects.toMatchObject({ response: { codigo: 'REGISTRO_TERMINADO' } });
  });

  it('terminar pide todo: dice el primer paso que falta', async () => {
    const { token } = await crear('residente');
    const x = await vigente(token);
    const paso = () => registro.terminar(x, token).then(() => null, (y: { response: { detalles: { paso: string } } }) => y.response.detalles.paso);
    expect(await paso()).toBe('datos');
    await expect(registro.guardarDatos(x, token, { nombre: 'Sin Tenencia', celular: '8710005100' })).rejects.toMatchObject({ response: { campos: [{ campo: 'tenencia' }] } });
    await registro.guardarDatos(x, token, { nombre: 'Persona Por Pasos', celular: '8710005100', tenencia: 'propietario' });
    expect(await paso()).toBe('vehiculos');
    await registro.guardarVehiculos(x, token, []);
    expect(await paso()).toBe('documentos');
    await expect(registro.codigoDeFirma(x, token)).rejects.toMatchObject({ response: { codigo: 'REGISTRO_INCOMPLETO' } });
    for (const clase of ['ine', 'comprobante_domicilio']) await registro.subir(x, token, { clase } as SubirDocumentoDto, archivo());
    expect(await paso()).toBe('firmas');
  });

  it('AC-5: dos cajas: la otra se entera, lo toma y la primera ya no puede ver, guardar, subir, firmar ni registrar; el alta queda una sola vez', async () => {
    const p = await tomado('residente', 'Persona De Dos Cajas');
    const [a, b] = [e.api('caja.norte'), e.api('super.norte')];
    const aviso = await retomar(p.codigo, {}, b);
    expect([aviso.status, aviso.body.codigo, aviso.body.detalles]).toEqual([409, 'PRE_REGISTRO_TOMADO', { por: { nombre: expect.any(String) }, desde: expect.any(String) }]);
    expect((await guardar(p)).status).toBe(200);
    expect((await retomar(p.codigo, { tomar: true }, b)).status).toBe(200);
    const alta = `${V}/altas-en-espera/${p.id}`;
    const antes = [await hay(p.nombre), await cuantos('documentos_titular WHERE alta_id = $1', [p.id])];
    const intentos: [string, () => PromiseLike<{ status: number; body: object }>][] = [
      ['ver', () => a.get(alta)], ['guardar', () => guardar(p)], ['subir', () => subir(p.id, a)], ['firmar', () => firmarEnCaja(p.id, a)], ['código', () => a.post(`${alta}/enlaces-firma`)], ['cancelar código', () => a.delete(`${alta}/enlaces-firma`)],
      ['imprimir', () => a.post(`${alta}/firmas/impresion`, { clase: 'reglamento' })], ['quitar', () => a.delete(`${alta}/documentos/${p.visto.documentos.documentos[0].id}`)],
      ['abrir', () => a.get(`${P}/${p.id}/documentos/${p.visto.documentos.documentos[0].id}/archivo`)], ['cancelar', () => a.delete(`${P}/${p.id}`)],
      ['titulares', () => registrar(p)], ['tickets', () => cobrar(p, '10000871', a)],
    ];
    for (const [cual, fn] of intentos) {
      const r = await fn();
      expect([cual, r.status, r.body]).toEqual([cual, 409, expect.objectContaining(perdido('OTRA_CAJA'))]);
    }
    expect((await a.delete(`${P}/${p.id}/toma`)).status).toBe(204); // no es suya: no la suelta
    expect((await estado(p.id)).estado).toBe('tomado');
    expect([await hay(p.nombre), await cuantos('documentos_titular WHERE alta_id = $1', [p.id])]).toEqual(antes);
    const bien = await cobrar(p, '10000871', b);
    expect([bien.status, bien.body.codigo]).toEqual([201, undefined]);
    const otra = await registrar(p, b);
    expect([otra.status, otra.body.codigo]).toEqual([409, 'ALTA_YA_REGISTRADA']);
    expect(await cuantos('titulares WHERE nombre = $1', [p.nombre])).toBe(1);
    expect((await estado(p.id)).estado).toBe('registrado');
    expect((await retomar(p.codigo, {}, b)).body.codigo).toBe('CODIGO_NO_SIRVE');
  });

  it('AC-11: el mismo usuario en otro equipo entra sin aviso y el primero deja de guardar, también con el cobro o el registro ya en camino', async () => {
    const p = await tomado('proveedor', 'Persona De Dos Equipos');
    // Con otro nombre hay algo que firmar: repetir una firma ya hecha no escribe nada y no espera a nadie.
    expect((await guardar(p, { nombre: 'Persona Con Otro Nombre' })).status).toBe(200);
    const [antes, archivos] = [await hay(p.nombre), await cuantos("documentos_titular WHERE alta_id = $1 AND estado = 'en_espera'", [p.id])];
    const adicional = () => e.api('caja.norte').post(`${V}/altas-en-espera/${p.id}/documentos`).unset('Content-Type').field('clase', 'adicional').field('descripcion', 'Carta ficticia').attach('archivo', pdf(), 'Carta.pdf');
    // El registro espera la ancla mientras la otra sesión la toma.
    const traba = new Client({ connectionString: e.base.urlAdmin });
    await traba.connect();
    try {
      await traba.query('BEGIN');
      await traba.query('SELECT 1 FROM altas_en_espera WHERE id = $1 FOR UPDATE', [p.id]);
      const enCamino = [Promise.resolve(registrar(p)), cobrar(p, '10000872', e.api('caja.norte')), Promise.resolve(guardar(p, { nombre: 'Nombre Tardío' })), firmarEnCaja(p.id, e.api('caja.norte')), Promise.resolve(adicional())];
      await esperarBloqueo(db, 5);
      const sesion = await una("SELECT id FROM sesiones WHERE usuario_id = $1 AND id <> (SELECT tomado_sesion FROM altas_en_espera WHERE id = $2) LIMIT 1", [e.ids.usuarios['caja.norte'], p.id]);
      await traba.query('UPDATE altas_en_espera SET tomado_sesion = $2, tomado_en = now() WHERE id = $1', [p.id, sesion.id]);
      await traba.query('COMMIT');
      for (const r of await Promise.all(enCamino)) expect([r.status, r.body]).toEqual([409, expect.objectContaining(perdido('OTRA_SESION'))]);
    } finally {
      await traba.end();
    }
    expect((await retomar(p.codigo, {}, otraSesion)).status).toBe(200);
    for (const r of [await guardar(p), await subir(p.id, e.api('caja.norte')), await firmarEnCaja(p.id, e.api('caja.norte')), await registrar(p), await cobrar(p, '10000872', e.api('caja.norte'))]) expect([r.status, r.body.codigo, r.body.detalles.motivo]).toEqual([409, 'PRE_REGISTRO_PERDIDO', 'OTRA_SESION']);
    expect([await hay(p.nombre), await cuantos('firmas_titular WHERE alta_id = $1', [p.id]), await cuantos("documentos_titular WHERE alta_id = $1 AND estado = 'en_espera'", [p.id])]).toEqual([antes, 2, archivos]);
    expect((await guardar(p, {}, otraSesion)).status).toBe(200);
    // Soltado: nadie lo tiene y el mismo código sirve.
    expect((await otraSesion.delete(`${P}/${p.id}/toma`)).status).toBe(204);
    expect((await registrar(p, otraSesion)).body).toMatchObject(perdido('SIN_TOMAR'));
    expect((await estado(p.id)).estado).toBe('terminado');
    expect((await retomar(p.codigo)).status).toBe(200);
    expect((await registrar(p)).status).toBe(201);
  });

  it('AC-6: el cajero abre lo que subió la persona solo del pre-registro que tiene tomado; queda en la bitácora', async () => {
    const p = await terminado('residente', 'Persona Con Documentos');
    const doc = await una("SELECT id FROM documentos_titular WHERE alta_id = $1 AND clase = 'ine'", [p.id]);
    const firmado = await una("SELECT id FROM documentos_titular WHERE alta_id = $1 AND origen = 'firma' LIMIT 1", [p.id]);
    const abrir = (documento: string, pre = p.id, api: Api = e.api('caja.norte')) => api.get(`${P}/${pre}/documentos/${documento}/archivo`);
    const aperturas = () => cuantos("bitacora WHERE accion = 'abrir' AND entidad_id = $1", [doc.id]);
    const sinTomar = await abrir(doc.id);
    expect([sinTomar.status, sinTomar.body, await aperturas()]).toEqual([409, expect.objectContaining(perdido('SIN_TOMAR')), 0]);
    await retomar(p.codigo);
    const r = await abrir(doc.id);
    expect([r.status, r.headers['content-type'], r.headers['x-content-type-options'], r.headers['cache-control']]).toEqual([200, 'application/pdf', 'nosniff', 'private, no-store']);
    expect(await una("SELECT usuario_id, despues FROM bitacora WHERE accion = 'abrir' AND entidad_id = $1", [doc.id])).toEqual({ usuario_id: e.ids.usuarios['caja.norte'], despues: { altaId: p.id, clase: 'ine' } });
    const otro = await tomado('residente', 'Persona Ajena Ficticia');
    const deCaja = randomUUID();
    await e.api('caja.norte').put(`${V}/altas-en-espera/${deCaja}`, { tipo: 'proveedor', nombre: 'De Caja Ficticia' });
    for (const x of [await abrir(firmado.id), await abrir(doc.id, otro.id), await abrir(doc.id, deCaja), await abrir(doc.id, p.id, e.api('caja.sur')), await abrir(randomUUID())]) expect([x.status, x.body.codigo]).toEqual([404, 'NO_ENCONTRADO']);
    // Sin almacén de por medio, la bitácora ya quedó.
    const falla = jest.spyOn(almacen, 'abrir').mockRejectedValueOnce(new Error('sin red'));
    expect([(await abrir(doc.id)).status >= 500, await aperturas()]).toEqual([true, 2]);
    falla.mockRestore();
    expect((await registrar(p)).status).toBe(201);
    expect((await abrir(doc.id)).body.codigo).toBe('ALTA_YA_REGISTRADA');
    expect((await e.api('caja.norte').get(`${V}/documentos/${doc.id}/archivo`)).status).toBe(403);
  });

  it('AC-7: si la caja cambia el nombre o la unidad después de firmar, hay que firmar otra vez; al regresarlo, vuelve a valer', async () => {
    const p = await tomado('residente', 'Persona Por Corregir');
    for (const cambio of [{ nombre: 'Persona Corregida' }, { unidadId: unidades[1] }]) {
      const r = await guardar(p, cambio);
      expect([r.status, r.body.firmasPendientes.map((f: { motivo: string }) => f.motivo)]).toEqual([200, ['DATOS_CAMBIARON', 'DATOS_CAMBIARON']]);
      const no = await registrar({ ...p, nombre: p.nombre }, undefined, cambio);
      expect([no.status, no.body.codigo, no.body.detalles.firmas.length]).toEqual([422, 'DOCUMENTOS_REQUERIDOS', 2]);
    }
    expect((await guardar(p)).body.firmasPendientes).toEqual([]);
    await guardar(p, { nombre: 'Persona Corregida' });
    for (const clase of CLASES) expect((await firmarEnCaja(p.id, e.api('caja.norte'), clase)).status).toBe(201);
    expect((await registrar(p, undefined, { nombre: 'Persona Corregida' })).status).toBe(201);
    for (const mal of [{ tenencia: null }, { nombre: '' }, { celular: '1' }, { unidadId: null }]) {
      const q = await tomado('residente', 'Persona Mal Corregida');
      expect([mal, (await guardar(q, mal)).status]).toEqual([mal, 400]);
    }
  });

  it('AC-12: con FIRMAS_ALTA_EXIGIR apagado, sin firmas o vencido es 422 en los tres tipos y no queda titular; con otro tipo, 400', async () => {
    for (const tipo of ['residente', 'proveedor', 'escolar'] as const) {
      const p = await tomado(tipo, `Sin Firmas ${tipo}`);
      // Con el nombre cambiado las firmas ya no valen: es como no tenerlas.
      const nombre = `Otro Nombre ${tipo}`;
      const r = await registrar(p, undefined, { nombre });
      expect([tipo, r.status, r.body.codigo, r.body.detalles?.firmas.length]).toEqual([tipo, 422, 'DOCUMENTOS_REQUERIDOS', 2]);
      expect((await registrar(p, e.api('super.norte'))).body.codigo).toBe('PRE_REGISTRO_PERDIDO');
      const visita = await e.api('caja.norte').post(`${V}/titulares`, { tipo: 'visita_programada', nombre: p.nombre, celular: p.celular, documentosAlta: p.id });
      expect([visita.status, await cuantos('titulares WHERE nombre = $1', [p.nombre])]).toEqual([400, 0]);
      await db.query("UPDATE altas_en_espera SET creado_en = now() - interval '3 days', expira_en = now() - interval '1 minute' WHERE id = $1", [p.id]);
      const vencida = await registrar(p);
      expect([tipo, vencida.status, vencida.body.codigo]).toEqual([tipo, 422, 'DOCUMENTOS_REQUERIDOS']);
      // Aunque en este ambiente no hubiera nada que firmar: vencido no se registra.
      const nada = jest.spyOn(pendientes, 'firmasDe').mockResolvedValue({ firmas: [], firmasPendientes: [] });
      expect([tipo, (await registrar(p)).status]).toEqual([tipo, 422]);
      nada.mockRestore();
      expect((await guardar(p)).status).toBe(410);
      expect(await cuantos('titulares WHERE nombre = ANY($1)', [[p.nombre, nombre]])).toBe(0);
    }
  });

  it('AC-13: el mismo código al repetir, otro si choca, con sus ceros, y nunca en claro en la base', async () => {
    const real = enlace.codigoDe;
    const [a, b] = [await llenar('proveedor', 'Persona Del Código Uno'), await llenar('proveedor', 'Persona Del Código Dos')];
    const forzado = jest.spyOn(enlace, 'codigoDe').mockImplementation((token, i) => (i === 0 ? '000042' : real(token, i)));
    try {
      const uno = await registro.terminar(await vigente(a.token), a.token);
      const dos = await registro.terminar(await vigente(b.token), b.token);
      expect([uno, dos]).toEqual(['000042', real(b.token, 1)]);
      expect([await registro.terminar(await vigente(a.token), a.token), await registro.terminar(await vigente(b.token), b.token)]).toEqual([uno, dos]);
      expect((await db.query('SELECT codigo_n FROM enlaces_pre_registro WHERE alta_id = ANY($1) ORDER BY codigo_n', [[a.id, b.id]])).rows).toEqual([{ codigo_n: 0 }, { codigo_n: 1 }]);
      expect([(await retomar(uno)).body.id, (await retomar(dos)).body.id]).toEqual([a.id, b.id]);
      for (const [t, col] of [['enlaces_pre_registro', 'alta_id'], ['altas_en_espera', 'id'], ['bitacora', 'entidad_id']]) {
        const filas = JSON.stringify((await db.query(`SELECT to_jsonb(x) AS x FROM ${t} x WHERE ${col}::text = ANY($1)`, [[a.id, b.id]])).rows);
        for (const secreto of [uno, dos, a.token, b.token]) expect([t, filas.includes(`"${secreto}"`)]).toEqual([t, false]);
      }
    } finally {
      forzado.mockRestore();
    }
  });

  it('retomar: la misma respuesta para todo código que no sirve; solo esos cuentan para el tope, por usuario y por privada', async () => {
    const [vencido, cancelado, ajeno, bueno] = [await terminado('proveedor', 'Código Vencido'), await terminado('proveedor', 'Código Cancelado'), await terminado('proveedor', 'Código Ajeno'), await terminado('proveedor', 'Código Bueno')];
    await db.query("UPDATE altas_en_espera SET creado_en = now() - interval '3 days', expira_en = now() - interval '1 minute' WHERE id = $1", [vencido.id]);
    expect((await e.api('caja.norte').delete(`${P}/${cancelado.id}`)).status).toBe(204);
    const cuerpos = [await retomar(vencido.codigo), await retomar(cancelado.codigo), await retomar(ajeno.codigo, {}, e.api('caja.sur')), await retomar(vencido.codigo, { tomar: true })].map((r) => [r.status, r.body.codigo, r.body.mensaje, r.body.detalles]);
    expect(new Set(cuerpos.map((x) => JSON.stringify(x))).size).toBe(1);
    expect(cuerpos[0].slice(0, 2)).toEqual([404, 'CODIGO_NO_SIRVE']);
    // Los que sirven no cuentan, tampoco el aviso de que lo tiene otra persona.
    for (let i = 0; i < 6; i++) expect((await retomar(bueno.codigo)).status).toBe(200);
    for (let i = 0; i < 6; i++) expect((await retomar(bueno.codigo, {}, e.api('super.norte'))).status).toBe(409);
    for (let i = 0; i < 2; i++) expect((await retomar(vencido.codigo)).status).toBe(404);
    const tope = await retomar(bueno.codigo);
    expect([tope.status, tope.body.codigo, tope.body.detalles]).toEqual([429, 'DEMASIADOS_INTENTOS', { reintentarEn: expect.any(Number) }]);
    expect((await retomar(bueno.codigo, { tomar: true }, e.api('super.norte'))).status).toBe(200);
    expect((await retomar('12345')).status).toBe(400);

    // Los otros dos topes: 60 códigos malos por privada en una hora (no gasta el del usuario) y 30 QR por usuario.
    await db.query('DELETE FROM limites_residente');
    const topes = e.app.get(AccesoResidenteDb);
    const u = e.ids.usuarios['caja.norte'];
    for (let i = 0; i < 60; i++) await topes.limite(`pre-registro:codigo-privada:${e.ids.privadas.norte}`, 3600, 60, true);
    for (let i = 0; i < 6; i++) expect((await retomar(vencido.codigo)).body.codigo).toBe('DEMASIADOS_INTENTOS');
    await topes.liberarLimite(`pre-registro:codigo-privada:${e.ids.privadas.norte}`);
    expect((await retomar(vencido.codigo)).body.codigo).toBe('CODIGO_NO_SIRVE');
    for (let i = 0; i < 29; i++) await topes.limite(`pre-registro:qr:${u}`, 3600, 30, true);
    const { id } = await crear('proveedor');
    expect([(await e.api('caja.norte').post(`${P}/${id}/enlace`)).status, (await e.api('caja.norte').post(P, { tipo: 'proveedor' })).status]).toEqual([429, 429]);
  });

  it('AC-18: el código para firmar pedido antes de terminar, tomar, soltar, dar otro QR o cancelar ya no firma', async () => {
    const intenta = async (token: string) => (await publica('texto', { token, clase: 'reglamento' })).status;
    const casi = async (nombre: string) => {
      const { id, token } = await crear('proveedor');
      const x = await vigente(token);
      await registro.guardarDatos(x, token, { nombre, celular: '8710005199', razonSocial: 'Ficticio SA' });
      await registro.guardarVehiculos(x, token, []);
      return { id, token, firma: (await registro.codigoDeFirma(x, token)).token };
    };
    const qr = await casi('Persona Otro QR');
    expect(await intenta(qr.firma)).toBe(200);
    expect((await e.api('caja.norte').post(`${P}/${qr.id}/enlace`)).status).toBe(201);
    expect(await intenta(qr.firma)).toBe(410);
    const cancelada = await casi('Persona Cancelada');
    expect((await e.api('caja.norte').delete(`${P}/${cancelada.id}`)).status).toBe(204);
    expect(await intenta(cancelada.firma)).toBe(410);

    // Un código vivo con todo firmado no sale por la ruta: se siembra, como el que alguien pidió justo antes.
    const sembrar = async (altaId: string) => {
      const token = randomUUID().replace(/-/g, '').padEnd(43, 'x');
      await db.query("INSERT INTO enlaces_firma (empresa_id, privada_id, creado_por, alta_id, token_sha256, expira_en) SELECT empresa_id, privada_id, creado_por, id, $2, now() + interval '30 minutes' FROM altas_en_espera WHERE id = $1", [altaId, sha256(token)]);
      return token;
    };
    const vivos = (id: string) => cuantos('enlaces_firma WHERE alta_id = $1 AND cancelado_en IS NULL AND terminado_en IS NULL', [id]);
    const p = await llenar('proveedor', 'Persona Que Termina');
    await db.query('UPDATE enlaces_firma SET cancelado_en = now() WHERE alta_id = $1 AND cancelado_en IS NULL', [p.id]);
    await sembrar(p.id);
    expect(await vivos(p.id)).toBe(1);
    const codigo = await registro.terminar(await vigente(p.token), p.token);
    expect(await vivos(p.id)).toBe(0);
    // Al tomarlo: con el nombre cambiado hay qué firmar, así que lo único que lo impide es que el código se canceló.
    expect((await retomar(codigo)).status).toBe(200);
    await guardar(p, { nombre: 'Persona Que Cambia' });
    const r = await e.api('caja.norte').post(`${V}/altas-en-espera/${p.id}/enlaces-firma`);
    expect([r.status, await intenta(r.body.token)]).toEqual([201, 200]);
    expect((await retomar(codigo, { tomar: true }, e.api('super.norte'))).status).toBe(200);
    expect(await intenta(r.body.token)).toBe(410);
    const s = await e.api('super.norte').post(`${V}/altas-en-espera/${p.id}/enlaces-firma`);
    expect((await e.api('super.norte').delete(`${P}/${p.id}/toma`)).status).toBe(204);
    expect(await intenta(s.body.token)).toBe(410);
  });

  it('AC-17: lo que subió la persona dice «en su celular» en el alta, la ficha y el historial; lo de la caja no', async () => {
    const p = await tomado('residente', 'Persona En Su Celular');
    const de = (d: { documentos: { clase: string; enSuCelular: boolean }[] }) => Object.fromEntries(d.documentos.map((x) => [x.clase, x.enSuCelular]));
    expect(de(p.visto.documentos)).toMatchObject({ ine: true, comprobante_domicilio: true });
    const ine = p.visto.documentos.documentos.find((d: { clase: string }) => d.clase === 'ine').id;
    const r = await e.api('caja.norte').post(`${V}/altas-en-espera/${p.id}/documentos`).unset('Content-Type').field('clase', 'ine').field('reemplaza', ine).attach('archivo', pdf(), 'Otra.pdf');
    expect([r.status, de(r.body)]).toEqual([201, { ine: false, comprobante_domicilio: true }]);
    const { id } = (await registrar(p)).body;
    expect(de((await e.api('caja.norte').get(`${V}/titulares/${id}/documentos`)).body)).toMatchObject({ ine: false, comprobante_domicilio: true });
    const historial = JSON.stringify((await e.api('super.norte').get(`${V}/titulares/${id}/historial`)).body);
    for (const frase of ['Documento adjuntado en su celular', 'Pre-registro terminado en su celular', 'Pre-registro retomado en la caja']) expect(historial).toContain(frase);
  });

  it('AC-20 y AC-8: cancelar borra los datos en el momento y la purga, archivos y firmas; vencido, lo mismo; registrar vacía `datos`', async () => {
    const [cancelado, vencido, registrado, vivo] = [await tomado('residente', 'Persona Que Cancela'), await terminado('residente', 'Persona Que Vence'), await tomado('proveedor', 'Persona Que Se Registra'), await terminado('proveedor', 'Persona Que Sigue')];
    const fila = (id: string) => una('SELECT nombre, unidad_id, datos, purgada_en IS NOT NULL AS purgada FROM altas_en_espera WHERE id = $1', [id]);
    for (let i = 0; i < 2; i++) expect((await e.api('caja.norte').delete(`${P}/${cancelado.id}`)).status).toBe(204);
    expect(await fila(cancelado.id)).toEqual({ nombre: null, unidad_id: null, datos: null, purgada: false });
    expect(await estado(cancelado.id)).toMatchObject({ estado: 'vencido', unidad: null });
    expect(await enlaces.resolver(sha256(cancelado.token))).toBeNull();
    expect((await registrar(cancelado)).status).toBe(422);
    expect((await registrar(registrado)).status).toBe(201);
    expect((await fila(registrado.id)).datos).toBeNull();
    expect((await e.api('caja.norte').delete(`${P}/${registrado.id}`)).body.codigo).toBe('ALTA_YA_REGISTRADA');
    expect(await cuantos('enlaces_pre_registro WHERE alta_id = $1 AND cancelado_en IS NULL', [registrado.id])).toBe(0);

    await db.query("UPDATE altas_en_espera SET creado_en = now() - interval '3 days', expira_en = now() - interval '1 minute' WHERE id = $1", [vencido.id]);
    expect(await enlaces.resolver(sha256(vencido.token))).toBeNull();
    const claves = (await db.query('SELECT clave FROM documentos_titular WHERE alta_id = ANY($1)', [[cancelado.id, vencido.id]])).rows.map((r) => r.clave as string);
    expect(claves.length).toBe(8);
    const purga = e.app.get(PurgaAltasEnEspera);
    expect(await purga.correr()).toMatchObject({ fallidos: 0 });
    for (const id of [cancelado.id, vencido.id]) {
      expect(await fila(id)).toEqual({ nombre: null, unidad_id: null, datos: null, purgada: true });
      expect([await cuantos('firmas_titular WHERE alta_id = $1', [id]), await cuantos('enlaces_pre_registro WHERE alta_id = $1 AND cancelado_en IS NULL', [id])]).toEqual([0, 0]);
    }
    for (const clave of claves) await expect(almacen.abrir(clave)).rejects.toBeDefined();
    expect(await fila(vivo.id)).toMatchObject({ nombre: vivo.nombre, datos: { celular: vivo.celular }, purgada: false });
    expect(await cuantos('firmas_titular WHERE alta_id = ANY($1)', [[registrado.id, vivo.id]])).toBe(4);
  });

  it('AC-20: cancelar le gana a un registro de la misma sesión que ya venía en camino', async () => {
    const p = await tomado('proveedor', 'Persona En Camino');
    const traba = new Client({ connectionString: e.base.urlAdmin });
    await traba.connect();
    try {
      await traba.query('BEGIN');
      await traba.query('LOCK TABLE titulares IN SHARE MODE');
      const enCamino = Promise.resolve(registrar(p));
      await esperarBloqueo(db);
      expect((await e.api('caja.norte').delete(`${P}/${p.id}`)).status).toBe(204);
      await traba.query('COMMIT');
      const r = await enCamino;
      expect([r.status, r.body]).toEqual([409, expect.objectContaining(perdido('SIN_TOMAR'))]);
    } finally {
      await traba.end();
    }
    expect(await cuantos('titulares WHERE nombre = $1', [p.nombre])).toBe(0);
    expect(await una('SELECT titular_id, tomado_por, tomado_sesion, tomado_en FROM altas_en_espera WHERE id = $1', [p.id])).toEqual({ titular_id: null, tomado_por: null, tomado_sesion: null, tomado_en: null });
  });

  it('AC-19: terminar dos veces a la vez, contra cancelar y contra otro QR deja un solo estado y un solo código', async () => {
    const vivos = async (id: string) => (await db.query('SELECT codigo_huella FROM enlaces_pre_registro WHERE alta_id = $1 AND cancelado_en IS NULL', [id])).rows;
    /** Las lanza con la ancla retenida, en ese orden, y la suelta cuando todas la esperan. */
    const juntas = async <T>(id: string, peticiones: (() => PromiseLike<T>)[]): Promise<T[]> => {
      const traba = new Client({ connectionString: e.base.urlAdmin });
      await traba.connect();
      try {
        await traba.query('BEGIN');
        await traba.query('SELECT 1 FROM altas_en_espera WHERE id = $1 FOR UPDATE', [id]);
        const enCamino: Promise<T>[] = [];
        for (const x of peticiones) {
          enCamino.push(Promise.resolve(x()));
          await esperarBloqueo(db, enCamino.length);
        }
        await traba.query('COMMIT');
        return await Promise.all(enCamino);
      } finally {
        await traba.end();
      }
    };
    /** El código, o el del error. */
    const terminar = async (p: Pre) => {
      const x = await vigente(p.token);
      return () => registro.terminar(x, p.token).catch((y: { response: { codigo: string } }) => y.response.codigo);
    };
    const doble = await llenar('proveedor', 'Persona Doble');
    const fin = await terminar(doble);
    const codigos = await juntas(doble.id, [fin, fin, fin]);
    expect([codigos[0], new Set(codigos).size, (await vivos(doble.id)).length]).toEqual([expect.stringMatching(/^\d{6}$/), 1, 1]);
    expect(await cuantos("bitacora WHERE accion = 'terminar_pre_registro' AND entidad_id = $1", [doble.id])).toBe(1);
    for (const primero of ['terminar', 'otra'] as const) {
      const orden = <T>(t: T, o: T): T[] => (primero === 'terminar' ? [t, o] : [o, t]);
      const a = await llenar('proveedor', `Contra Cancelar ${primero}`);
      const r = await juntas<unknown>(a.id, orden(await terminar(a), () => e.api('caja.norte').delete(`${P}/${a.id}`).then((x) => x.status)));
      const [t, c] = orden(r[0], r[1]);
      // Gane quien gane, queda cancelado y el código no sirve.
      expect([c, t, await vivos(a.id), (await una('SELECT datos FROM altas_en_espera WHERE id = $1', [a.id])).datos]).toEqual([204, primero === 'terminar' ? expect.stringMatching(/^\d{6}$/) : 'ENLACE_NO_VIGENTE', [], null]);
      if (primero === 'terminar') expect((await retomar(t as string)).status).toBe(404);
      const b = await llenar('proveedor', `Contra QR ${primero}`);
      const s = await juntas<unknown>(b.id, orden(await terminar(b), () => e.api('caja.norte').post(`${P}/${b.id}/enlace`).then((x) => x.status)));
      const [t2, q] = orden(s[0], s[1]);
      expect([t2, q, (await vivos(b.id)).length, (await estado(b.id)).estado]).toEqual(primero === 'terminar' ? [expect.stringMatching(/^\d{6}$/), 409, 1, 'terminado'] : ['ENLACE_NO_VIGENTE', 201, 1, 'sin_abrir']);
    }
  });

  it('AC-16: el enlace deja de servir si se desactiva a quien lo creó o pierde la privada; con otra contraseña sigue', async () => {
    const { token } = await crear('proveedor');
    const u = e.ids.usuarios['caja.norte'];
    const sirve = async () => (await enlaces.resolver(sha256(token))) !== null;
    expect(await sirve()).toBe(true);
    await db.query('UPDATE usuarios SET activo = false WHERE id = $1', [u]);
    expect(await sirve()).toBe(false);
    await db.query('UPDATE usuarios SET activo = true WHERE id = $1', [u]);
    const suyas = (await db.query('DELETE FROM usuario_privadas WHERE usuario_id = $1 AND privada_id = $2 RETURNING *', [u, e.ids.privadas.norte])).rows[0];
    expect(await sirve()).toBe(false);
    const cols = Object.keys(suyas);
    await db.query(`INSERT INTO usuario_privadas (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')})`, Object.values(suyas));
    await db.query("UPDATE usuarios SET hash = 'otro-hash-ficticio' WHERE id = $1", [u]);
    expect(await sirve()).toBe(true);
  });

  it('AC-22: la RLS separa los enlaces por privada, el residente no los ve y la app no lee la huella del token', async () => {
    const { id } = await crear('proveedor');
    const { empresa_id: empresaId } = await una('SELECT empresa_id FROM privadas WHERE id = $1', [e.ids.privadas.norte]);
    const ds = crearDs(e.base.urlApp, 1);
    await ds.initialize();
    try {
      const ctx = (privada: string, rol: string) => ({ empresaId, privadas: [privada], privadaId: privada, rol }) as Parameters<typeof probar>[1];
      const ver = (c: Parameters<typeof probar>[1]) => probar(ds, c, async (m) => ((await m.query('SELECT id FROM enlaces_pre_registro WHERE alta_id = $1', [id])) as unknown[]).length);
      const { norte, sur } = e.ids.privadas;
      expect([await ver(ctx(norte, 'cajero')), await ver(ctx(sur, 'cajero')), await ver(ctx(norte, 'residente'))]).toEqual([1, 0, 0]);
      for (const sql of ['SELECT token_sha256 FROM enlaces_pre_registro', "UPDATE enlaces_pre_registro SET token_sha256 = repeat('a', 64)", 'UPDATE enlaces_pre_registro SET expira_en = now()', 'DELETE FROM enlaces_pre_registro'])
        expect([sql, await probar(ds, ctx(norte, 'cajero'), (m) => m.query(sql)).then(() => 'pasó', (x: { code: string }) => x.code)]).toEqual([sql, '42501']);
    } finally {
      await ds.destroy();
    }
  });
});
