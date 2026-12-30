import { Logger } from '@nestjs/common';
import { randomBytes, randomUUID } from 'node:crypto';
import { type ClientRequest, request as pedir } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client } from 'pg';
import request from 'supertest';
import { ALMACEN_ARCHIVOS, AlmacenMemoria, ErrorAlmacen } from '../src/comun/almacen-archivos';
import { sha256 } from '../src/comun/sha256';
import type { Trazo } from '../src/core/firmas';
import { EnlacesPreRegistroDb } from '../src/db/enlaces-pre-registro';
import { AltasEnEsperaService } from '../src/modulos/altas-en-espera/altas-en-espera.service';
import { LugaresSubida, RecepcionDocumentos } from '../src/modulos/documentos/recepcion';
import { entrar, esperarBloqueo, escenarioHttp, ORIGEN } from './arnes';

/** Spec 051 (T-1b): la página pública del pre-registro, `/registro/*`. Es una puerta sin sesión: casi todo aquí es lo que NO debe pasar. Todo es inventado. */
const V = '/api/v1';
const TRAZO: Trazo = { ancho: 400, alto: 200, lineas: [[[20, 180], [20, 20]], [[20, 180], [380, 180]]] };
const CLASES = ['aviso_privacidad', 'reglamento'] as const;
const VENCIDO = { codigo: 'ENLACE_NO_VIGENTE', mensaje: 'Este enlace ya no sirve. Pide uno nuevo en la caja.' };
type Tipo = 'residente' | 'proveedor' | 'escolar';
interface Pre { id: string; token: string; tipo: Tipo; nombre: string; celular: string }

describe('registro público (spec 051)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  let almacen: AlmacenMemoria;
  let lugares: LugaresSubida;
  let unidad: { id: string; clave: string };
  let puerto: number;
  let cookie: string;
  let n = 0;
  const logs: string[] = [];
  const secretos: string[] = [];

  beforeAll(async () => {
    Object.assign(process.env, { DOCUMENTOS_ALMACEN: 'memoria', DOCUMENTOS_ALTA_EXIGIR: 'false', FIRMAS_ALTA_EXIGIR: 'false' });
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte']);
    for (const v of ['DOCUMENTOS_ALMACEN', 'DOCUMENTOS_ALTA_EXIGIR', 'FIRMAS_ALTA_EXIGIR']) delete process.env[v];
    (e.app as unknown as { set: (k: string, v: number) => void }).set('trust proxy', 2);
    await e.app.listen(0);
    puerto = (e.app.getHttpServer().address() as AddressInfo).port;
    cookie = (await entrar(e.app, 'caja.norte')).cookie as string;
    almacen = e.app.get(ALMACEN_ARCHIVOS);
    lugares = e.app.get(LugaresSubida);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
    [unidad] = (await db.query('SELECT id, clave FROM unidades WHERE privada_id = $1 ORDER BY clave LIMIT 1', [e.ids.privadas.norte])).rows;
    for (const nivel of ['log', 'warn', 'error', 'debug', 'verbose'] as const) jest.spyOn(Logger.prototype, nivel).mockImplementation((...x: unknown[]) => void logs.push(x.map(String).join(' ')));
    for (const nivel of ['log', 'warn', 'error', 'info'] as const) jest.spyOn(console, nivel).mockImplementation((...x: unknown[]) => void logs.push(x.map(String).join(' ')));
  });
  beforeEach(() => db.query('DELETE FROM limites_residente'));
  afterAll(async () => {
    jest.restoreAllMocks();
    await db.end();
    await e.cerrar();
  });

  // --- el celular: sin cookie, con el origen de la web ---
  const celular = (ruta: string, cuerpo: object, ip = '203.0.113.20') => request(e.app.getHttpServer()).post(`${V}${ruta}`).set('Origin', ORIGEN).set('X-Forwarded-For', `${ip}, 192.0.2.10`).set('User-Agent', 'Navegador de prueba/1.0').send(cuerpo);
  const registro = (ruta: string, token: string, extra: object = {}, ip?: string) => celular(`/registro/${ruta}`, { token, ...extra }, ip);
  const pdf = (): Buffer => Buffer.from(`%PDF-1.4\n% documento ficticio ${++n}\n%%EOF\n`);
  const subir = (token: string | null, clase: string, extra: Record<string, string> = {}, archivo: Buffer = pdf(), ip = '203.0.113.20') => {
    let r = request(e.app.getHttpServer()).post(`${V}/registro/documentos`).set('Origin', ORIGEN).set('X-Forwarded-For', `${ip}, 192.0.2.10`).field('clase', clase);
    if (token !== null) r = r.set('X-Registro-Token', token);
    for (const [k, v] of Object.entries(extra)) r = r.field(k, v);
    return r.attach('archivo', archivo, 'Documento Ficticio.pdf');
  };
  const crear = async (tipo: Tipo, api = e.api('caja.norte')): Promise<{ id: string; token: string }> => {
    const r = await api.post(`${V}/pre-registros`, { tipo, ...(tipo === 'residente' ? { unidadId: unidad.id } : {}) });
    expect([r.status, r.body.codigo]).toEqual([201, undefined]);
    secretos.push(r.body.token);
    return r.body;
  };
  const extras = (tipo: Tipo) => (tipo === 'residente' ? { tenencia: 'propietario' } : tipo === 'proveedor' ? { razonSocial: 'Ficticio SA' } : { puesto: 'docente', escuela: 'Escuela Ficticia' });
  const ok = async (p: PromiseLike<{ status: number; body: { codigo?: string | null; paso: string } }>) => {
    const r = await p;
    if (r.status !== 200) throw new Error(`${r.status} ${JSON.stringify(r.body)}`);
    return r.body as Record<string, never> & { paso: string };
  };
  const leerYFirmar = async (token: string, clase: string) => {
    const l = (await celular('/firma/texto', { token, clase })).body;
    return celular('/firma/firmar', { token, clase, version: l.version ?? '1', huella: l.huella ?? 'a'.repeat(64), leidoCompleto: true, trazo: TRAZO });
  };
  const firmar = async (token: string) => {
    const f = await ok(registro('firma', token)) as unknown as { token: string };
    secretos.push(f.token);
    for (const clase of CLASES) expect((await leerYFirmar(f.token, clase)).status).toBe(200);
  };
  /** Datos y vehículos; el residente, también sus documentos. Le falta firmar. */
  const casi = async (tipo: Tipo, nombre: string, api = e.api('caja.norte')): Promise<Pre> => {
    const { id, token } = await crear(tipo, api);
    const celularPersona = `87100052${String(++n % 100).padStart(2, '0')}`;
    await ok(registro('datos', token, { nombre, celular: celularPersona, ...extras(tipo) }));
    await ok(registro('vehiculos', token, { vehiculos: [{ marcaModelo: 'Modelo Ficticio', placas: `FIP${String(++n).padStart(4, '0')}` }] }));
    if (tipo === 'residente') for (const clase of ['ine', 'comprobante_domicilio']) await ok(subir(token, clase));
    return { id, token, tipo, nombre, celular: celularPersona };
  };
  const listo = async (tipo: Tipo, nombre: string) => {
    const p = await casi(tipo, nombre);
    await firmar(p.token);
    return p;
  };
  const terminar = async (p: Pre): Promise<string> => {
    const { codigo } = await ok(registro('terminar', p.token)) as unknown as { codigo: string };
    secretos.push(codigo);
    return codigo;
  };
  const retomar = (codigo: string, u = 'caja.norte') => e.api(u).post(`${V}/pre-registros/retomar`, { codigo });
  const una = async (sql: string, p: unknown[] = []) => (await db.query(sql, p)).rows[0];
  const cuantos = async (sql: string, p: unknown[] = []): Promise<number> => (await una(`SELECT count(*)::int AS n FROM ${sql}`, p)).n;
  const hasta = async (cumple: () => boolean) => {
    for (let i = 0; i < 200 && !cumple(); i++) await new Promise((r) => setTimeout(r, 25));
  };
  /** Con la ancla retenida por otra conexión, lanza `peticiones`, espera a que se formen, cambia lo que sea y la suelta. */
  const mientras = async <T>(id: string, peticiones: () => PromiseLike<T>[], cambio: (c: Client) => Promise<unknown>, cuantas = 1): Promise<T[]> => {
    const c = new Client({ connectionString: e.base.urlAdmin });
    await c.connect();
    try {
      await c.query('BEGIN');
      await c.query('SELECT 1 FROM altas_en_espera WHERE id = $1 FOR UPDATE', [id]);
      const enCamino = peticiones().map((p) => Promise.resolve(p));
      await esperarBloqueo(db, cuantas);
      await cambio(c);
      await c.query('COMMIT');
      return await Promise.all(enCamino);
    } finally {
      await c.end();
    }
  };
  const tomarla = (id: string) => (c: Client) => c.query('UPDATE altas_en_espera SET terminado_en = COALESCE(terminado_en, now()), tomado_por = $2, tomado_sesion = gen_random_uuid(), tomado_en = now() WHERE id = $1', [id, e.ids.usuarios['caja.norte']]);

  it('AC-1 y AC-14: de principio a fin en los tres tipos; al volver a abrir sigue en el primer paso incompleto y la caja lo registra completo', async () => {
    for (const tipo of ['residente', 'proveedor', 'escolar'] as const) {
      const nombre = `Persona Completa ${tipo}`;
      const { id, token } = await crear(tipo);
      const pasos: string[] = [];
      const paso = async () => {
        const v = await ok(registro('abrir', token));
        pasos.push(v.paso);
        return v as unknown as Record<string, unknown>;
      };
      expect(await paso()).toEqual({
        estado: 'llenando', privada: 'Demo Norte', tipo, unidad: tipo === 'residente' ? unidad.clave : null, venceEn: expect.any(String), paso: 'datos',
        datos: { nombre: null, celular: null, correo: null, tenencia: null, razonSocial: null, puesto: null, alumno: null, nivel: null, escuela: null }, vehiculos: null,
        documentos: { requeridos: tipo === 'residente' ? ['ine', 'comprobante_domicilio'] : [], faltan: tipo === 'residente' ? ['ine', 'comprobante_domicilio'] : [], subidos: [] },
        firmas: [], firmasPendientes: CLASES.map((clase) => ({ clase, titulo: expect.any(String), motivo: 'SIN_FIRMAR' })), codigo: null,
      });
      expect((await e.api('caja.norte').get(`${V}/pre-registros/${id}`)).body).toMatchObject({ estado: 'abierto', abiertoEn: expect.any(String) });
      const celularPersona = `871000530${++n % 10}`;
      await ok(registro('datos', token, { nombre: ` ${nombre} `, celular: celularPersona, correo: 'persona@ejemplo.test', ...extras(tipo) }));
      expect(await paso()).toMatchObject({ datos: { nombre, celular: celularPersona, correo: 'persona@ejemplo.test', ...extras(tipo) }, vehiculos: null });
      await ok(registro('vehiculos', token, { vehiculos: [{ marcaModelo: 'Modelo Ficticio', placas: `FIA${++n}00` }] }));
      await paso();
      if (tipo === 'residente') {
        const antes = await registro('firma', token);
        expect([antes.status, antes.body.codigo, antes.body.detalles]).toEqual([409, 'REGISTRO_INCOMPLETO', { paso: 'documentos' }]);
        for (const clase of ['ine', 'comprobante_domicilio']) await ok(subir(token, clase));
        expect(await paso()).toMatchObject({ documentos: { faltan: [], subidos: [{ clase: 'ine', origen: 'pdf', paginas: null }, { clase: 'comprobante_domicilio' }] } });
      }
      const sinFirmar = await registro('terminar', token);
      expect([sinFirmar.status, sinFirmar.body.codigo, sinFirmar.body.detalles]).toEqual([409, 'REGISTRO_INCOMPLETO', { paso: 'firmas' }]);
      const firma = await registro('firma', token);
      expect([firma.status, firma.body]).toEqual([200, { token: expect.stringMatching(/^[\w-]{43}$/), venceEn: expect.any(String), documentos: CLASES.map((clase) => ({ clase, titulo: expect.any(String) })) }]);
      secretos.push(firma.body.token);
      for (const clase of CLASES) expect((await leerYFirmar(firma.body.token, clase)).status).toBe(200);
      expect(await paso()).toMatchObject({ estado: 'llenando', codigo: null, firmas: CLASES.map((clase) => ({ clase, firmadoEn: expect.any(String) })), firmasPendientes: [] });
      expect((await registro('firma', token)).body.codigo).toBe('NADA_POR_FIRMAR');
      const fin = await ok(registro('terminar', token)) as unknown as { codigo: string };
      secretos.push(fin.codigo);
      expect(fin).toMatchObject({ estado: 'terminado', codigo: expect.stringMatching(/^\d{6}$/) });
      expect((await paso()).codigo).toBe(fin.codigo);
      expect((await ok(registro('terminar', token)) as unknown as { codigo: string }).codigo).toBe(fin.codigo);
      expect(pasos).toEqual(tipo === 'residente' ? ['datos', 'vehiculos', 'documentos', 'firmas', 'firmas', 'firmas'] : ['datos', 'vehiculos', 'firmas', 'firmas', 'firmas']);
      // Terminado ya no se edita.
      for (const r of [await registro('datos', token, { nombre: 'Otra', celular: celularPersona, ...extras(tipo) }), await registro('vehiculos', token, { vehiculos: [] }), await registro('firma', token), await subir(token, 'ine')]) expect([r.status, r.body.codigo]).toEqual([409, 'REGISTRO_TERMINADO']);

      const visto = await retomar(fin.codigo);
      expect([visto.status, visto.body.id]).toEqual([200, id]);
      expect((await registro('abrir', token)).body).toEqual(VENCIDO);
      const alta = await e.api('caja.norte').post(`${V}/titulares`, { tipo, nombre, celular: celularPersona, ...(tipo === 'residente' ? { unidadId: unidad.id } : {}), ...extras(tipo), vehiculos: visto.body.vehiculos, documentosAlta: id });
      expect([alta.status, alta.body.codigo]).toEqual([201, undefined]);
      const t = alta.body.id;
      expect([await cuantos('vehiculos WHERE titular_id = $1', [t]), await cuantos("documentos_titular WHERE titular_id = $1 AND estado = 'activo' AND origen <> 'firma'", [t]), await cuantos("firmas_titular WHERE titular_id = $1 AND medio = 'celular' AND enlace_id IS NOT NULL AND ip = '203.0.113.20'", [t])])
        .toEqual([1, tipo === 'residente' ? 2 : 0, 2]);
    }
  });

  it('AC-4: el aviso se lee sin dar datos y ninguna respuesta lleva lo que no es de la persona', async () => {
    const p = await casi('residente', 'Persona Sin Fugas');
    const nuevo = await crear('escolar');
    const aviso = await registro('aviso', nuevo.token);
    expect([aviso.status, Object.keys(aviso.body).sort(), aviso.body.clase, sha256(aviso.body.texto)]).toEqual([200, ['borrador', 'clase', 'huella', 'texto', 'titulo', 'version'], 'aviso_privacidad', aviso.body.huella]);
    // El mismo teléfono y nombre que ya tiene otra persona: no se le dice; eso solo lo ve la caja.
    await db.query("UPDATE titulares SET nombre = 'Persona Repetida Ficticia', celular = '8710005298' WHERE id = $1", [e.ids.titulares.jose]);
    const repetido = await registro('datos', p.token, { nombre: 'Persona Repetida Ficticia', celular: '8710005298', tenencia: 'propietario' });
    const respuestas = [repetido, await registro('abrir', p.token), await registro('firma', p.token), await subir(p.token, 'ine')];
    secretos.push(respuestas[2].body.token);
    expect(respuestas.map((r) => r.status)).toEqual([200, 200, 200, 409]);
    const claves = (x: unknown): string[] => (Array.isArray(x) ? x.flatMap(claves) : x && typeof x === 'object' ? Object.entries(x).flatMap(([k, v]) => [k, ...claves(v)]) : []);
    const vistas = new Set(claves([repetido.body, respuestas[1].body]));
    expect([...vistas].sort()).toEqual(['alumno', 'celular', 'clase', 'codigo', 'correo', 'datos', 'documentos', 'escuela', 'estado', 'faltan', 'firmas', 'firmasPendientes', 'id', 'marcaModelo', 'motivo', 'nivel', 'nombre', 'origen', 'paginas', 'paso', 'placas', 'privada', 'puesto', 'razonSocial', 'requeridos', 'subidoEn', 'subidos', 'tenencia', 'tipo', 'titulo', 'unidad', 'vehiculos', 'venceEn']);
    const todo = respuestas.map((r) => r.text).join();
    for (const x of ['caja.norte', e.ids.usuarios['caja.norte'], e.ids.titulares.jose, p.id, p.token, unidad.id, e.ids.privadas.norte]) expect([x, todo.includes(x)]).toEqual([x, false]);
    // Tampoco acepta lo que no le toca.
    for (const extra of [{ nota: 'x' }, { unidadId: unidad.id }, { tipo: 'proveedor' }, { tags: [] }, { privadaId: e.ids.privadas.sur }]) expect((await registro('datos', p.token, { nombre: 'Persona', celular: '8710005200', tenencia: 'propietario', ...extra })).status).toBe(400);
    expect((await subir(p.token, 'adicional', { descripcion: 'x' })).status).toBe(400);
  });

  it('datos y vehículos: cada tipo pide lo suyo, con su campo; de 0 a 10 vehículos', async () => {
    const campos = async (token: string, d: object) => {
      const r = await registro('datos', token, d);
      return [r.status, r.body.codigo, r.body.campos?.map((c: { campo: string }) => c.campo)];
    };
    const [r, s] = [await crear('residente'), await crear('escolar')];
    expect(await campos(r.token, { nombre: 'Persona', celular: '8710005201' })).toEqual([400, 'VALIDACION', ['tenencia']]);
    expect(await campos(s.token, { nombre: 'Persona', celular: '8710005201' })).toEqual([400, 'VALIDACION', ['puesto']]);
    expect((await campos(r.token, { nombre: '', celular: '1', tenencia: 'propietario' }))[2]).toEqual(expect.arrayContaining(['nombre', 'celular']));
    expect((await registro('vehiculos', r.token, { vehiculos: Array(11).fill({ marcaModelo: 'X' }) })).status).toBe(400);
    const diez = await registro('vehiculos', r.token, { vehiculos: Array.from({ length: 10 }, (_, i) => ({ marcaModelo: `Modelo ${i}`, placas: `FID${i}000` })) });
    expect([diez.status, diez.body.vehiculos.length, diez.body.paso]).toEqual([200, 10, 'datos']);
    expect((await registro('vehiculos', r.token, { vehiculos: [] })).body.vehiculos).toEqual([]);
  });

  it('AC-3: el enlace que no sirve responde siempre igual, en todas las rutas y a un tiempo parejo', async () => {
    const vencido = await casi('proveedor', 'Enlace Vencido');
    await db.query("UPDATE altas_en_espera SET creado_en = now() - interval '3 days', expira_en = now() - interval '1 minute' WHERE id = $1", [vencido.id]);
    const cancelado = await crear('proveedor');
    expect((await e.api('caja.norte').delete(`${V}/pre-registros/${cancelado.id}`)).status).toBe(204);
    const reemplazado = await crear('proveedor');
    secretos.push((await e.api('caja.norte').post(`${V}/pre-registros/${reemplazado.id}/enlace`)).body.token);
    const tomado = await listo('proveedor', 'Enlace Tomado');
    await retomar(await terminar(tomado));
    const usado = await listo('proveedor', 'Enlace Usado');
    await retomar(await terminar(usado));
    expect((await e.api('caja.norte').post(`${V}/titulares`, { tipo: 'proveedor', nombre: usado.nombre, celular: usado.celular, razonSocial: 'Ficticio SA', documentosAlta: usado.id })).status).toBe(201);
    const casos: Record<string, string> = {
      vencido: vencido.token, cancelado: cancelado.token, reemplazado: reemplazado.token, tomado: tomado.token, usado: usado.token, inventado: randomBytes(32).toString('base64url'), malEscrito: "' OR 1=1 --", vacio: '',
    };
    const tiempos: number[] = [];
    for (const [caso, token] of Object.entries(casos)) {
      await db.query('DELETE FROM limites_residente');
      for (const [ruta, extra] of [['abrir', {}], ['datos', { nombre: 'Persona', celular: '8710005200' }], ['vehiculos', { vehiculos: [] }], ['aviso', {}], ['firma', {}], ['terminar', {}]] as const) {
        const r = await registro(ruta, token, extra);
        expect([caso, ruta, r.status, r.body]).toEqual([caso, ruta, 410, VENCIDO]);
      }
      const r = await subir(token, 'ine');
      expect([caso, r.status, r.body]).toEqual([caso, 410, VENCIDO]);
      const muestras: number[] = [];
      for (let i = 0; i < 3; i++) {
        const t0 = performance.now();
        await registro('abrir', token);
        muestras.push(performance.now() - t0);
      }
      tiempos.push(muestras.sort((a, b) => a - b)[1]);
    }
    expect((await subir(null, 'ine')).body).toEqual(VENCIDO);
    expect(Math.min(...tiempos)).toBeGreaterThanOrEqual(245);
    expect(Math.max(...tiempos) - Math.min(...tiempos)).toBeLessThan(60);
  });

  it('AC-3: si deja de servir a media petición es el mismo 410 y no se guarda nada', async () => {
    const vence = (c: Client, id: string) => c.query("UPDATE altas_en_espera SET creado_en = now() - interval '3 days', expira_en = now() - interval '1 minute' WHERE id = $1", [id]);
    for (const [cual, cambio] of [['tomado', tomarla], ['vencido', (id: string) => (c: Client) => vence(c, id)]] as const) {
      const p = await casi('residente', `A Media Petición ${cual}`);
      const antes = [await una('SELECT nombre, datos FROM altas_en_espera WHERE id = $1', [p.id]), await cuantos("documentos_titular WHERE alta_id = $1 AND estado = 'en_espera'", [p.id]), almacen.cuantos()];
      const { id: ine } = await una("SELECT id FROM documentos_titular WHERE alta_id = $1 AND clase = 'ine'", [p.id]);
      const rs = await mientras(p.id, () => [registro('datos', p.token, { nombre: 'Tarde', celular: '8710005200', tenencia: 'propietario' }), registro('vehiculos', p.token, { vehiculos: [] }), registro('firma', p.token), registro('terminar', p.token), subir(p.token, 'ine', { reemplaza: ine })], cambio(p.id), 5);
      for (const r of rs) expect([cual, r.status, r.body]).toEqual([cual, 410, VENCIDO]);
      expect([await una('SELECT nombre, datos FROM altas_en_espera WHERE id = $1', [p.id]), await cuantos("documentos_titular WHERE alta_id = $1 AND estado = 'en_espera'", [p.id]), almacen.cuantos()]).toEqual(antes);
    }
  });

  it('AC-3: topes por red (solo lo que no sirve), por enlace, por códigos de firma y por subidas', async () => {
    const p = await casi('proveedor', 'Persona Con Topes');
    const malo = (ip?: string) => registro('abrir', randomBytes(32).toString('base64url'), {}, ip);
    for (let i = 0; i < 4; i++) expect((await Promise.all(Array.from({ length: 5 }, () => malo('198.51.100.7')))).map((r) => r.status)).toEqual(Array(5).fill(410));
    const t0 = performance.now();
    const tope = await malo('198.51.100.7');
    expect([tope.status, tope.body.codigo, tope.body.detalles, performance.now() - t0 >= 245]).toEqual([429, 'DEMASIADOS_INTENTOS', { reintentarEn: expect.any(Number) }, true]);
    expect([(await registro('abrir', p.token, {}, '198.51.100.7')).status, (await malo('198.51.100.8')).status]).toEqual([200, 410]);

    const firmas: number[] = [];
    for (let i = 0; i < 21; i++) {
      const r = await registro('firma', p.token, {}, `203.0.113.${100 + i}`);
      if (r.body.token) secretos.push(r.body.token);
      firmas.push(r.status);
    }
    expect([firmas.slice(0, 20), firmas[20]]).toEqual([Array(20).fill(200), 429]);
    await db.query('DELETE FROM limites_residente');
    const varios: number[] = [];
    for (let i = 0; i < 12; i++) varios.push(...(await Promise.all(Array.from({ length: 10 }, () => registro('abrir', p.token)))).map((r) => r.status));
    expect([new Set(varios), (await registro('abrir', p.token)).status]).toEqual([new Set([200]), 429]);
    await db.query('DELETE FROM limites_residente');
    // 30 intentos aunque ninguno pase las reglas: a un proveedor no se le pide INE.
    const intentos: string[] = [];
    for (let i = 0; i < 31; i++) intentos.push((await subir(p.token, 'ine')).body.codigo);
    expect([new Set(intentos.slice(0, 30)), intentos[30]]).toEqual([new Set(['DOCUMENTO_NO_APLICA']), 'DEMASIADOS_INTENTOS']);
  });

  it('AC-7: si cambia su nombre después de firmar, regresa a firmar; con el anterior, lo firmado vuelve a valer', async () => {
    const p = await listo('proveedor', 'Persona Que Se Corrige');
    const con = (nombre: string) => registro('datos', p.token, { nombre, celular: p.celular, razonSocial: 'Ficticio SA' });
    const cambio = await con('Persona Corregida');
    expect(cambio.body).toMatchObject({ paso: 'firmas', firmas: [], firmasPendientes: CLASES.map((clase) => ({ clase, motivo: 'DATOS_CAMBIARON' })) });
    expect((await registro('terminar', p.token)).body.detalles).toEqual({ paso: 'firmas' });
    expect((await con(p.nombre)).body.firmasPendientes).toEqual([]);
    await con('Persona Corregida');
    await firmar(p.token);
    expect(await terminar(p)).toMatch(/^\d{6}$/);
  });

  it('dos celulares y lecturas en desorden (A→B y A→B→A): con `mostrado` no queda firmado un nombre que la pantalla no enseñaba', async () => {
    const p = await casi('residente', 'Nombre Antes');
    const { token } = (await ok(registro('firma', p.token))) as unknown as { token: string };
    secretos.push(token);
    const otroCelular = (nombre: string) => ok(registro('datos', p.token, { nombre, celular: p.celular, tenencia: 'propietario' }, '203.0.113.21'));
    const leer = async () => (await celular('/firma/texto', { token, clase: 'aviso_privacidad' })).body as { version: string; huella: string };
    let leido: { version: string; huella: string };
    const firmarCon = (nombre: string) => celular('/firma/firmar', { token, clase: 'aviso_privacidad', version: leido.version, huella: leido.huella, leidoCompleto: true, trazo: TRAZO, mostrado: { nombre, unidad: unidad.clave } });
    const firmadas = () => cuantos('firmas_titular WHERE alta_id = $1', [p.id]);
    // La pantalla leyó «Antes»; el otro celular corrige y una lectura abandonada llega tarde: queda anotado «Después».
    leido = await leer();
    await otroCelular('Nombre Después');
    await leer();
    const rechazo = await firmarCon('Nombre Antes');
    expect([rechazo.status, rechazo.body]).toEqual([409, { codigo: 'DATOS_CAMBIARON', mensaje: expect.not.stringContaining('Nombre') }]);
    expect(await firmadas()).toBe(0);
    // A→B→A: la pantalla se quedó con «Después», el nombre volvió a «Antes» y la lectura tardía anotó ese.
    await otroCelular('Nombre Antes');
    await leer();
    expect((await firmarCon('Nombre Después')).body.codigo).toBe('DATOS_CAMBIARON');
    expect(await firmadas()).toBe(0);
    // Y con la pantalla en «Antes», lo anotado con «Después» tampoco pasa: la comparación de siempre sigue.
    await otroCelular('Nombre Después');
    leido = await leer();
    await otroCelular('Nombre Antes');
    expect((await firmarCon('Nombre Antes')).body.codigo).toBe('DATOS_CAMBIARON');
    leido = await leer();
    expect((await firmarCon('Nombre Antes')).status).toBe(200);
    expect((await una("SELECT impreso->>'nombre' AS n FROM firmas_titular WHERE alta_id = $1", [p.id])).n).toBe('Nombre Antes');
  });

  // --- subidas ---
  const LENTO = '--lim\r\nContent-Disposition: form-data; name="clase"\r\n\r\nine\r\n--lim\r\nContent-Disposition: form-data; name="archivo"; filename="a.pdf"\r\nContent-Type: application/pdf\r\n\r\n%PDF-1.7 ';
  /** Una subida que empieza y no termina. */
  const lenta = (path: string, headers: Record<string, string>): ClientRequest => {
    const r = pedir({ method: 'POST', port: puerto, path: `${V}${path}`, headers: { origin: ORIGEN, 'content-type': 'multipart/form-data; boundary=lim', ...headers } });
    r.on('error', () => undefined);
    r.write(LENTO);
    return r;
  };

  it('AC-15: una subida pública a la vez, dentro de las 3 de toda la API: la caja conserva 2; un token malo no ocupa lugar ni se lee su archivo', async () => {
    const [p, q] = [await casi('residente', 'Persona Que Sube'), await casi('residente', 'Persona Que Espera')];
    const recibiendo = jest.spyOn(RecepcionDocumentos.prototype, '_handleFile');
    const abiertas: ClientRequest[] = [];
    try {
      abiertas.push(lenta('/registro/documentos', { 'x-registro-token': p.token }));
      await hasta(() => recibiendo.mock.calls.length === 1);
      expect([lugares.enCurso, lugares.publicas]).toEqual([1, 1]);
      const segunda = await subir(q.token, 'ine');
      expect([segunda.status, segunda.body.codigo]).toEqual([429, 'SUBIDAS_OCUPADAS']);
      // No se le cobró el intento.
      expect(await cuantos("limites_residente WHERE llave = $1", [`registro:subir:${q.id}`])).toBe(2);
      // Con el lugar ocupado, un token malo recibe lo de siempre: primero se ve el token.
      const malo = await subir('inventado', 'ine');
      expect([malo.status, malo.body, recibiendo.mock.calls.length, lugares.enCurso]).toEqual([410, VENCIDO, 1, 1]);
      // La caja usa los otros dos, en la ficha y en un alta: la cuenta es una sola.
      const ancla = randomUUID();
      await e.api('caja.norte').put(`${V}/altas-en-espera/${ancla}`, { tipo: 'residente', nombre: 'De Caja Ficticia', tenencia: 'propietario', unidadId: unidad.id });
      abiertas.push(lenta(`/titulares/${e.ids.titulares.jose}/documentos`, { cookie }), lenta(`/altas-en-espera/${ancla}/documentos`, { cookie }));
      await hasta(() => recibiendo.mock.calls.length === 3);
      expect([recibiendo.mock.calls.length, lugares.enCurso]).toEqual([3, 3]);
      const cuarta = await e.api('caja.norte').post(`${V}/altas-en-espera/${ancla}/documentos`).unset('Content-Type').field('clase', 'ine').attach('archivo', pdf(), 'a.pdf');
      expect([cuarta.status, cuarta.body.codigo]).toEqual([429, 'SUBIDAS_OCUPADAS']);
      for (const r of abiertas) r.destroy();
      await hasta(() => lugares.enCurso === 0);
      expect([lugares.enCurso, lugares.publicas]).toEqual([0, 0]);
      const { id } = await una("SELECT id FROM documentos_titular WHERE alta_id = $1 AND clase = 'ine'", [q.id]);
      expect((await subir(q.token, 'ine', { reemplaza: id })).status).toBe(200);
      expect([lugares.enCurso, lugares.publicas]).toEqual([0, 0]);
    } finally {
      for (const r of abiertas) r.destroy();
      recibiendo.mockRestore();
    }
  });

  it('AC-15: la subida pública que no termina se corta, aunque siga mandando; la que se va antes de empezar no se queda con el lugar', async () => {
    const p = await casi('residente', 'Persona Lenta');
    const recibiendo = jest.spyOn(RecepcionDocumentos.prototype, '_handleFile');
    expect(lugares.cortePublicoMs).toBe(120_000);
    lugares.cortePublicoMs = 500;
    const r = lenta('/registro/documentos', { 'x-registro-token': p.token });
    const goteo = setInterval(() => r.write('a'), 50);
    try {
      await hasta(() => recibiendo.mock.calls.length === 1);
      expect(lugares.publicas).toBe(1);
      await hasta(() => r.destroyed);
      expect(r.destroyed).toBe(true);
      await hasta(() => lugares.publicas === 0);
      expect([lugares.enCurso, lugares.publicas]).toEqual([0, 0]);
    } finally {
      clearInterval(goteo);
      r.destroy();
      lugares.cortePublicoMs = 120_000;
    }
    // El cliente se va mientras se consulta la base, antes de que multer escuche.
    const [enlaces, altas] = [e.app.get(EnlacesPreRegistroDb), e.app.get(AltasEnEsperaService)];
    let consultas = 0;
    const despacio = <T>(fn: () => Promise<T>) => async (): Promise<T> => {
      consultas++;
      await new Promise((r) => setTimeout(r, 300));
      const x = await fn();
      consultas--;
      return x;
    };
    const resolver = enlaces.resolver.bind(enlaces);
    const espias = [jest.spyOn(enlaces, 'resolver').mockImplementation((t) => despacio(() => resolver(t))()), jest.spyOn(altas, 'exigirQueReciba').mockImplementation(despacio(() => Promise.resolve()))];
    recibiendo.mockClear();
    const cortadas = [lenta('/registro/documentos', { 'x-registro-token': p.token }), lenta(`/altas-en-espera/${randomUUID()}/documentos`, { cookie })];
    await hasta(() => consultas === 2);
    for (const r of cortadas) r.destroy();
    await hasta(() => consultas === 0 && lugares.enCurso === 0);
    expect([consultas, lugares.enCurso, lugares.publicas, recibiendo.mock.calls.length]).toEqual([0, 0, 0, 0]);
    for (const x of [...espias, recibiendo]) x.mockRestore();
    expect((await subir(p.token, 'ine', { reemplaza: (await una("SELECT id FROM documentos_titular WHERE alta_id = $1 AND clase = 'ine'", [p.id])).id })).status).toBe(200);
  });

  it('AC-15: el archivo 16 es 409; cuentan los reemplazados y no lo que falló en el almacén', async () => {
    const { token, id } = await crear('residente');
    await ok(registro('datos', token, { nombre: 'Persona Insistente', celular: '8710005277', tenencia: 'propietario' }));
    const falla = jest.spyOn(almacen, 'guardar').mockRejectedValueOnce(new ErrorAlmacen('guardar', 'red'));
    expect((await subir(token, 'ine')).body.codigo).toBe('ALMACEN_NO_DISPONIBLE');
    falla.mockRestore();
    const mismo = pdf();
    let actual: string | undefined;
    for (let i = 0; i < 15; i++) {
      const r = await subir(token, 'ine', actual ? { reemplaza: actual } : {}, i === 0 ? mismo : pdf());
      expect([i, r.status]).toEqual([i, 200]);
      actual = r.body.documentos.subidos[0].id;
      // Repetir el mismo archivo no gasta otro.
      if (i === 0) expect((await subir(token, 'ine', {}, mismo)).status).toBe(200);
    }
    const r = await subir(token, 'comprobante_domicilio');
    expect([r.status, r.body.codigo]).toEqual([409, 'SUBIDAS_AGOTADAS']);
    expect(await cuantos("documentos_titular WHERE alta_id = $1 AND enlace_registro_id IS NOT NULL AND estado IN ('en_espera', 'reemplazado')", [id])).toBe(15);
    // También con la ancla bloqueada, por si dos llegaron a la vez.
    const otro = await crear('residente');
    await ok(registro('datos', otro.token, { nombre: 'Persona Al Límite', celular: '8710005278', tenencia: 'propietario' }));
    await db.query("UPDATE documentos_titular SET alta_id = $2, enlace_registro_id = (SELECT id FROM enlaces_pre_registro WHERE alta_id = $2) WHERE alta_id = $1 AND estado = 'reemplazado'", [id, otro.id]);
    const [ultima] = await mientras(otro.id, () => [subir(otro.token, 'ine')], (c) => c.query("UPDATE documentos_titular SET alta_id = $2, enlace_registro_id = (SELECT id FROM enlaces_pre_registro WHERE alta_id = $2) WHERE alta_id = $1 AND estado = 'en_espera'", [id, otro.id]));
    expect([ultima.status, ultima.body.codigo]).toEqual([409, 'SUBIDAS_AGOTADAS']);
  });

  it('un contrato que ya no se pide no se enseña; los errores de la subida son los de la caja', async () => {
    const { token } = await crear('residente');
    const tenencia = (t: string) => ok(registro('datos', token, { nombre: 'Persona Inquilina', celular: '8710005279', tenencia: t })) as unknown as Promise<{ documentos: { subidos: { clase: string }[]; faltan: string[] } }>;
    expect((await tenencia('inquilino')).documentos.faltan).toContain('contrato_arrendamiento');
    await ok(subir(token, 'contrato_arrendamiento'));
    expect((await tenencia('propietario')).documentos.subidos).toEqual([]);
    expect((await tenencia('inquilino')).documentos.subidos.map((x) => x.clase)).toEqual(['contrato_arrendamiento']);
    const ine = (await ok(subir(token, 'ine')) as unknown as { documentos: { subidos: { id: string }[] } }).documentos.subidos;
    const repetido = await subir(token, 'ine');
    expect([repetido.status, repetido.body.codigo, ine.some((x) => x.id === repetido.body.detalles.documentoId)]).toEqual([409, 'DOCUMENTO_YA_EXISTE', true]);
    expect((await subir(token, 'ine', { reemplaza: randomUUID() })).status).toBe(409);
    expect((await subir(token, 'comprobante_domicilio', {}, Buffer.from('no es un pdf'))).body.codigo).toBe('PDF_INVALIDO');
    expect((await subir(token, 'comprobante_domicilio', {}, Buffer.alloc(10 * 1024 * 1024 + 1, 'a'))).body.codigo).toBe('ARCHIVO_DEMASIADO_GRANDE');
    const vacio = await request(e.app.getHttpServer()).post(`${V}/registro/documentos`).set('Origin', ORIGEN).set('X-Registro-Token', token).field('clase', 'ine');
    expect([vacio.status, vacio.body.codigo]).toEqual([400, 'ARCHIVO_REQUERIDO']);
  });

  // --- enlaces de firma, creador y carreras ---

  it('AC-18: el enlace de firma pedido antes de terminar, tomar, pedir otro QR o cancelar ya no firma, tampoco si la firma iba en camino', async () => {
    const pedirFirma = async (p: Pre) => {
      const t = (await ok(registro('firma', p.token)) as unknown as { token: string }).token;
      secretos.push(t);
      return t;
    };
    const muerto = async (firma: string, id: string, cuantas = 0) => {
      expect((await leerYFirmar(firma, 'reglamento')).status).toBe(410);
      expect(await cuantos('firmas_titular WHERE alta_id = $1', [id])).toBe(cuantas);
    };
    const qr = await casi('proveedor', 'Persona Con Otro QR');
    const f1 = await pedirFirma(qr);
    const nuevo = (await e.api('caja.norte').post(`${V}/pre-registros/${qr.id}/enlace`)).body.token;
    secretos.push(nuevo);
    await muerto(f1, qr.id);
    expect((await registro('abrir', nuevo)).body).toMatchObject({ datos: { nombre: qr.nombre }, paso: 'firmas' });
    const cancelado = await casi('proveedor', 'Persona Que Cancela');
    const f2 = await pedirFirma(cancelado);
    await e.api('caja.norte').delete(`${V}/pre-registros/${cancelado.id}`);
    await muerto(f2, cancelado.id);
    // Terminar y tomar, con un enlace que todavía servía. Al terminar no queda nada por firmar: se deja vivo a mano el último.
    const p = await listo('proveedor', 'Persona Que Termina');
    await db.query('UPDATE enlaces_firma SET terminado_en = NULL, cancelado_en = NULL WHERE alta_id = $1', [p.id]);
    const codigo = await terminar(p);
    expect(await cuantos('enlaces_firma WHERE alta_id = $1 AND cancelado_en IS NULL', [p.id])).toBe(0);
    await retomar(codigo);
    const enCaja = await e.api('caja.norte').put(`${V}/pre-registros/${p.id}`, { nombre: 'Persona Que Cambia', celular: p.celular, razonSocial: 'Ficticio SA', vehiculos: [] });
    expect(enCaja.status).toBe(200);
    const f3 = (await e.api('caja.norte').post(`${V}/altas-en-espera/${p.id}/enlaces-firma`)).body.token as string;
    secretos.push(f3);
    expect((await e.api('super.norte').post(`${V}/pre-registros/retomar`, { codigo, tomar: true })).status).toBe(200);
    await muerto(f3, p.id, 2);
    // En camino: la firma ya se mandó y espera la ancla mientras la cancelan de verdad.
    const c = await casi('proveedor', 'Persona A Media Firma');
    const f4 = await pedirFirma(c);
    const l = (await celular('/firma/texto', { token: f4, clase: 'reglamento' })).body;
    const [r] = await mientras(c.id, () => [celular('/firma/firmar', { token: f4, clase: 'reglamento', version: l.version, huella: l.huella, leidoCompleto: true, trazo: TRAZO })], (x) => x.query('UPDATE enlaces_firma SET cancelado_en = now() WHERE alta_id = $1', [c.id]));
    expect([r.status, r.body.codigo, await cuantos('firmas_titular WHERE alta_id = $1', [c.id])]).toEqual([410, 'ENLACE_NO_VIGENTE', 0]);
  });

  it('AC-16: con otra contraseña de quien lo creó, el registro sigue y pide otro enlace de firma sin perder nada; desactivado o sin la privada, se apaga', async () => {
    const r = await e.api('admin.demo').post(`${V}/usuarios`, { usuario: 'caja.publica', nombre: 'Cajero de prueba', rol: 'cajero', contrasena: 'clave-de-prueba-1', privadaIds: [e.ids.privadas.norte] });
    const editar = async (d: object) => expect((await e.api('admin.demo').patch(`${V}/usuarios/${r.body.id}`, d)).status).toBe(200);
    const { api } = await entrar(e.app, 'caja.publica', 'clave-de-prueba-1');
    const p = await casi('proveedor', 'Persona Con Creador', api);
    const vieja = (await ok(registro('firma', p.token)) as unknown as { token: string }).token;
    secretos.push(vieja);
    expect((await leerYFirmar(vieja, 'aviso_privacidad')).status).toBe(200);
    await editar({ contrasena: 'clave-de-prueba-2' });
    expect((await leerYFirmar(vieja, 'reglamento')).status).toBe(410);
    expect((await registro('abrir', p.token)).body).toMatchObject({ datos: { nombre: p.nombre }, firmas: [{ clase: 'aviso_privacidad' }], firmasPendientes: [{ clase: 'reglamento' }] });
    const otra = (await ok(registro('firma', p.token)) as unknown as { token: string }).token;
    secretos.push(otra);
    expect((await leerYFirmar(otra, 'reglamento')).status).toBe(200);
    await editar({ privadaIds: [e.ids.privadas.sur] });
    expect((await registro('abrir', p.token)).body).toEqual(VENCIDO);
    await editar({ privadaIds: [e.ids.privadas.norte] });
    expect((await registro('abrir', p.token)).status).toBe(200);
    await editar({ activo: false });
    expect((await registro('abrir', p.token)).body).toEqual(VENCIDO);
  });

  it('AC-19: terminar dos veces a la vez, contra cancelar y contra otro QR deja un solo estado y un solo código', async () => {
    const vivos = (id: string) => db.query('SELECT codigo_huella FROM enlaces_pre_registro WHERE alta_id = $1 AND cancelado_en IS NULL', [id]).then((r) => r.rows);
    const nada = () => Promise.resolve();
    const doble = await listo('proveedor', 'Persona Doble');
    const rs = await mientras(doble.id, () => [registro('terminar', doble.token), registro('terminar', doble.token), registro('terminar', doble.token)], nada, 3);
    secretos.push(rs[0].body.codigo);
    expect([rs.map((r) => r.status), new Set(rs.map((r) => r.body.codigo)).size, (await vivos(doble.id)).length]).toEqual([[200, 200, 200], 1, 1]);
    expect(await cuantos("bitacora WHERE accion = 'terminar_pre_registro' AND entidad_id = $1", [doble.id])).toBe(1);
    for (let i = 0; i < 4; i++) {
      const p = await listo('proveedor', `Persona Contra Cancelar ${i}`);
      const cancelar = () => e.api('caja.norte').delete(`${V}/pre-registros/${p.id}`);
      const fin = () => registro('terminar', p.token);
      const par = await mientras(p.id, () => (i % 2 ? [cancelar(), fin()] : [fin(), cancelar()]), nada, 2);
      const [t, c] = i % 2 ? [par[1], par[0]] : par;
      expect([c.status, [200, 410].includes(t.status)]).toEqual([204, true]);
      // Gane quien gane, queda cancelado y su código no sirve.
      expect([await vivos(p.id), (await una('SELECT datos FROM altas_en_espera WHERE id = $1', [p.id])).datos]).toEqual([[], null]);
      if (t.status === 200 && t.body.codigo) expect((await retomar(t.body.codigo)).status).toBe(404);
    }
    for (let i = 0; i < 4; i++) {
      const p = await listo('proveedor', `Persona Contra QR ${i}`);
      const otro = () => e.api('caja.norte').post(`${V}/pre-registros/${p.id}/enlace`);
      const fin = () => registro('terminar', p.token);
      const par = await mientras(p.id, () => (i % 2 ? [otro(), fin()] : [fin(), otro()]), nada, 2);
      const [t, q] = i % 2 ? [par[1], par[0]] : par;
      if (q.body.token) secretos.push(q.body.token);
      const terminado = (await una('SELECT terminado_en IS NOT NULL AS t FROM altas_en_espera WHERE id = $1', [p.id])).t;
      expect([t.status, q.status, terminado, (await vivos(p.id)).length]).toEqual(terminado ? [200, 409, true, 1] : [410, 201, false, 1]);
      if (terminado) expect((await retomar(t.body.codigo)).status).toBe(200);
      else expect((await registro('abrir', q.body.token)).body).toMatchObject({ estado: 'llenando', codigo: null });
    }
  });

  // --- la puerta ---

  it('solo POST en JSON y desde la web, con su tope de cuerpo y sin caché; la cookie de la caja no cuenta', async () => {
    const p = await casi('proveedor', 'Persona En La Puerta');
    const bien = await registro('abrir', p.token);
    const mal = await registro('abrir', 'inventado');
    const archivo = await subir(p.token, 'ine');
    for (const r of [bien, mal, archivo]) expect([r.headers['cache-control'], r.headers['referrer-policy'], r.headers['x-content-type-options'], r.headers['set-cookie']]).toEqual(['no-store', 'no-referrer', 'nosniff', undefined]);
    const http = () => request(e.app.getHttpServer());
    for (const ruta of ['abrir', 'datos', 'vehiculos', 'aviso', 'firma', 'terminar']) {
      const url = `${V}/registro/${ruta}`;
      const forma = await http().post(url).set('Origin', ORIGEN).type('form').send({ token: p.token });
      expect([ruta, forma.status, forma.body.codigo]).toEqual([ruta, 415, 'FORMATO_NO_ADMITIDO']);
      expect([ruta, (await http().post(url).send({ token: p.token })).body.codigo]).toEqual([ruta, 'ORIGEN_INVALIDO']);
      const tope = ruta === 'datos' ? 4 : ruta === 'vehiculos' ? 16 : 2;
      const grande = await registro(ruta, p.token, { x: 'a'.repeat(tope * 1024) });
      expect([ruta, grande.status, grande.body.codigo]).toEqual([ruta, 413, 'CUERPO_DEMASIADO_GRANDE']);
      expect([ruta, (await registro(ruta, p.token, { x: 'a'.repeat(tope * 1024 - 200) })).status]).toEqual([ruta, 400]);
      expect((await http().get(url)).status).toBe(404);
    }
    expect((await http().post(`${V}/registro/documentos`).set('X-Registro-Token', p.token).field('clase', 'ine')).body.codigo).toBe('ORIGEN_INVALIDO');
    expect((await http().post(`${V}/registro/documentos`).set('Origin', ORIGEN).set('X-Registro-Token', p.token).send({ clase: 'ine' })).status).toBe(415);
    // El token solo en su cabecera: en el formulario o en la dirección no vale.
    expect((await http().post(`${V}/registro/documentos?token=${'x'.repeat(43)}`).set('Origin', ORIGEN).field('token', p.token).field('clase', 'ine')).status).toBe(410);
    expect((await e.api('caja.norte').post(`${V}/registro/abrir`, { token: 'inventado' })).status).toBe(410);
    expect((await http().get(`${V}/pre-registros/${p.id}`).set('Authorization', `Bearer ${p.token}`)).status).toBe(401);
  });

  it('AC-21: ni los tokens, ni la cabecera, ni el código aparecen en los registros, tampoco cuando algo truena', async () => {
    const p = await listo('residente', 'Persona En Los Registros');
    const codigo = await terminar(p);
    const roto = await request(e.app.getHttpServer()).post(`${V}/registro/abrir`).set('Origin', ORIGEN).set('Content-Type', 'application/json').send(`{"token":"${p.token}"`);
    expect(roto.status).toBe(400);
    await retomar(codigo);
    const q = await casi('residente', 'Persona Con Falla');
    const { id: ine } = await una("SELECT id FROM documentos_titular WHERE alta_id = $1 AND clase = 'ine'", [q.id]);
    // Un error de la base en cada ruta que recibe el token, y uno del almacén.
    await db.query('ALTER TABLE altas_en_espera RENAME COLUMN datos TO datos_x');
    try {
      for (const r of [await registro('abrir', q.token), await registro('datos', q.token, { nombre: 'Persona', celular: '8710005200', tenencia: 'propietario' }), await registro('terminar', q.token), await subir(q.token, 'ine')]) expect([r.status, r.body.codigo]).toEqual([500, 'ERROR_INTERNO']);
    } finally {
      await db.query('ALTER TABLE altas_en_espera RENAME COLUMN datos_x TO datos');
    }
    const falla = jest.spyOn(almacen, 'guardar').mockRejectedValueOnce(new ErrorAlmacen('guardar', 'red'));
    expect((await subir(q.token, 'ine', { reemplaza: ine })).status).toBe(503);
    falla.mockRestore();
    const todo = logs.join('\n');
    expect(logs.length).toBeGreaterThanOrEqual(5);
    expect(secretos.length).toBeGreaterThan(60);
    for (const s of new Set(secretos.filter(Boolean))) if (new RegExp(`(^|[^\\w-])${s}([^\\w-]|$)`).test(todo)) throw new Error('un token o un código salió en los registros');
    expect(todo).not.toMatch(/x-registro-token|Persona |87100052/i);
    const bitacora = JSON.stringify((await db.query('SELECT to_jsonb(b) AS b FROM bitacora b')).rows);
    for (const s of new Set(secretos)) expect(bitacora.includes(`"${s}"`)).toBe(false);
  });
});
