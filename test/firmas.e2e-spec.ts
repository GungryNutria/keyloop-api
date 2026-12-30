import { Logger } from '@nestjs/common';
import { Client } from 'pg';
import sharp from 'sharp';
import { ALMACEN_ARCHIVOS, AlmacenMemoria, ErrorAlmacen } from '../src/comun/almacen-archivos';
import { generarDocumento } from '../src/comun/pdf-firma';
import { type CatalogoTextos, sha256, type TextoCargado } from '../src/comun/textos-firma';
import { AVISO_PRIVACIDAD_VIGENTE } from '../src/core/aviso-privacidad';
import type { Trazo } from '../src/core/firmas';
import type { DocumentoFirma } from '../src/core/textos-firma';
import { BorradoDocumentos } from '../src/modulos/documentos/borrado.job';
import { TEXTOS_FIRMA } from '../src/modulos/firmas/textos.provider';
import { esperarBloqueo, escenarioHttp, paginasPdf } from './arnes';

/** Spec 045 (G3a y G3b): leer y firmar los textos, en la caja y en papel. Los textos y los nombres son ficticios; el almacén es el de memoria. */
const V = '/api/v1';
const TRAZO: Trazo = { ancho: 400, alto: 200, lineas: [[[20, 180], [20, 20]], [[20, 180], [380, 180]], [[60, 40], [120, 90], [200, 60]]] };
/** Lo que el texto toma de la privada: su nombre, el del escenario. */
const DATOS = { nombre: 'Demo Norte' };
type Leido = { version: string; huella: string; texto: string; impreso: { nombre: string; domicilio: string | null }; huellaImpreso: string };
type Archivos = [string, Buffer, string][];

describe('firmar los textos (spec 045)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  let almacen: AlmacenMemoria;
  let textos: CatalogoTextos;
  const logs: string[] = [];
  beforeAll(async () => {
    process.env.DOCUMENTOS_ALMACEN = 'memoria';
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte', 'caja.sur']);
    delete process.env.DOCUMENTOS_ALMACEN;
    almacen = e.app.get(ALMACEN_ARCHIVOS);
    textos = e.app.get(TEXTOS_FIRMA);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
    for (const nivel of ['log', 'warn', 'error'] as const) jest.spyOn(Logger.prototype, nivel).mockImplementation((...x: unknown[]) => void logs.push(x.map(String).join(' ')));
  });
  afterAll(async () => {
    jest.restoreAllMocks();
    await db.end();
    await e.cerrar();
  });

  type Peticion = ReturnType<ReturnType<typeof e.api>['get']>;
  const binario = (r: Peticion) => r.buffer(true).parse((res, cb) => {
    const partes: Buffer[] = [];
    res.on('data', (p: Buffer) => partes.push(p));
    res.on('end', () => cb(null, Buffer.concat(partes)));
  });
  const plano = (pdf: Buffer) => paginasPdf(pdf).map((p) => p.texto).join(' ').replace(/\s+/g, ' ');
  const ruta = (t: string) => `${V}/titulares/${e.ids.titulares[t]}`;
  const configurar = (d: object) => e.api('admin.demo').patch(`${V}/configuracion`, d);
  const renombrar = (nombre: string) => db.query('UPDATE privadas SET nombre = $2 WHERE id = $1', [e.ids.privadas.norte, nombre]);
  const pedir = (t: string, clase = 'reglamento', u = 'caja.norte') => e.api(u).get(`${ruta(t)}/firmas/${clase}/texto`);
  const leer = async (t: string, clase = 'reglamento'): Promise<Leido> => {
    const r = await pedir(t, clase);
    expect([t, r.status, r.body.codigo]).toEqual([t, 200, undefined]);
    return r.body as Leido;
  };
  const firmar = (t: string, l: Pick<Leido, 'version' | 'huella'> & { huellaImpreso?: string }, extra: object = {}, u = 'caja.norte') => e.api(u).post(`${ruta(t)}/firmas`, { clase: 'reglamento', version: l.version, huella: l.huella, huellaImpreso: l.huellaImpreso ?? 'a'.repeat(64), leidoCompleto: true, trazo: TRAZO, ...extra });
  const imprimir = (t: string, clase = 'reglamento', u = 'caja.norte') => e.api(u).post(`${ruta(t)}/firmas/impresion`, { clase });
  const enPapel = (t: string, campos: Record<string, string>, archivos: Archivos, u = 'caja.norte') => {
    let r = e.api(u).post(`${ruta(t)}/firmas/papel`).unset('Content-Type');
    for (const [k, v] of Object.entries(campos)) r = r.field(k, v);
    for (const [campo, datos, nombre] of archivos) r = r.attach(campo, datos, nombre);
    return r;
  };
  const estado = async (t: string) => (await e.api('caja.norte').get(`${ruta(t)}/documentos`)).body;
  const pendiente = async (t: string, clase = 'reglamento') => (await estado(t)).firmasPendientes.find((p: { clase: string }) => p.clase === clase);
  const impresionDe = async (t: string): Promise<string> => (await pendiente(t)).impreso.id;
  const abrir = async (documentoId: string, u = 'super.norte') => binario(e.api(u).get(`${V}/documentos/${documentoId}/archivo`));
  const evidencia = async (documentoId: string) => (await db.query('SELECT * FROM firmas_titular WHERE documento_id = $1', [documentoId])).rows[0];
  const cuenta = async () => (await db.query("SELECT (SELECT count(*)::int FROM firmas_titular) AS firmas, (SELECT count(*)::int FROM documentos_titular WHERE estado = 'activo') AS activos, (SELECT count(*)::int FROM firmas_impresiones) AS impresiones")).rows[0];
  const frases = async (t: string) => (await e.api('super.norte').get(`${ruta(t)}/historial?tipo=documentos`)).body.items.map((m: { frase: string }) => m.frase);
  /** Una versión nueva publicada con el código. */
  const publicar = (d: DocumentoFirma, version: string, exigeFirmarOtraVez = false, texto = `# Reglamento\n\nVersión ${version} de {{fraccionamiento}}.`): TextoCargado => {
    const v: TextoCargado = { version, texto, sha256: sha256(texto), borrador: false, exigeFirmarOtraVez, variables: ['fraccionamiento'] };
    textos.versiones(d).push(v);
    return v;
  };
  const hoja = async (x: string): Promise<Archivos> => [['archivo', (await generarDocumento({ titulo: x, version: '1', borrador: false, texto: x, huella: sha256(x), logo: null, declaracion: x, trazo: null, textos: { nombre: '', fecha: '', domicilio: '', atendio: '' } })).pdf, 'Reglamento de Fulano.pdf']];

  it('a cada quien lo suyo: el aviso y el reglamento de su tipo; a especial y visita nada', async () => {
    const de = async (t: string) => (await estado(t)).firmasPendientes.map((p: { titulo: string }) => p.titulo);
    expect([await de('maria'), await de('jardines'), await de('luis'), await de('pedro'), await de('visita')]).toEqual([
      ['Aviso de privacidad', 'Reglamento de residentes'], ['Aviso de privacidad', 'Reglamento de proveedores'], ['Aviso de privacidad', 'Reglamento escolar'], [], [],
    ]);
    for (const r of [await pedir('pedro'), await imprimir('pedro'), await firmar('pedro', { version: 'x', huella: 'a'.repeat(64) }), await enPapel('pedro', {}, await hoja('x'))]) expect([r.status, r.body.codigo]).toEqual([422, 'DOCUMENTO_NO_APLICA']);
    expect((await pedir('maria', 'ine')).status).toBe(400);
  });

  it('spec 055: quien firmó el aviso 2026-12-20 sigue al corriente con el 2026-12-29 vigente', async () => {
    e.ids.titulares.anterior = (await db.query("INSERT INTO titulares (empresa_id, privada_id, tipo, nombre, busqueda, unidad_id, celular) SELECT empresa_id, privada_id, 'residente', 'Firma Anterior', 'firma anterior', unidad_id, '8719400002' FROM titulares WHERE id = $1 RETURNING id", [e.ids.titulares.ana])).rows[0].id;
    const versiones = textos.versiones('aviso_privacidad');
    expect(versiones.map((v) => v.version)).toEqual(['2026-12-20', '2026-12-29']);
    // Como estaba la caja antes de publicar el nuevo
    const nuevo = versiones.pop() as TextoCargado;
    try {
      const l = await leer('anterior', 'aviso_privacidad');
      expect(l.version).toBe('2026-12-20');
      expect((await firmar('anterior', l, { clase: 'aviso_privacidad' })).status).toBe(201);
    } finally {
      versiones.push(nuevo);
    }
    const { firmas } = await estado('anterior');
    expect(firmas).toEqual([expect.objectContaining({ clase: 'aviso_privacidad', version: '2026-12-20', alCorriente: true })]);
    expect(await pendiente('anterior', 'aviso_privacidad')).toBeUndefined();
    // Quien no había firmado, lee y firma el nuevo
    expect((await leer('ana', 'aviso_privacidad')).version).toBe('2026-12-29');
  });

  it('el fraccionamiento es el nombre de la privada: nunca falta, así que todo se lee, se imprime y se firma', async () => {
    expect([(await pendiente('maria')).faltanDatos, (await pendiente('maria', 'aviso_privacidad')).faltanDatos]).toEqual([[], []]);
    const { texto } = await leer('maria');
    expect([texto.includes('transiten en el fraccionamiento Demo Norte.'), texto.includes('{{')]).toEqual([true, false]);
    const aviso = await leer('maria', 'aviso_privacidad');
    expect([aviso.version, aviso.huella, sha256(aviso.texto)]).toEqual([AVISO_PRIVACIDAD_VIGENTE.version, AVISO_PRIVACIDAD_VIGENTE.sha256, AVISO_PRIVACIDAD_VIGENTE.sha256]);
    expect((await firmar('maria', aviso, { clase: 'aviso_privacidad' })).status).toBe(201);
  });

  it('el nombre del fraccionamiento que aún manda la web anterior se acepta y se ignora: ni se guarda ni llega al texto', async () => {
    const guardado = async () => (await db.query('SELECT fraccionamiento_nombre FROM privadas WHERE id = $1', [e.ids.privadas.norte])).rows[0].fraccionamiento_nombre;
    for (const u of ['caja.norte', 'super.norte']) expect((await e.api(u).patch(`${V}/configuracion`, { fraccionamientoNombre: 'Fraccionamiento Inventado' })).status).toBe(403);
    // Sin validar, como los demás obsoletos: lo que antes se rechazaba tampoco hace nada.
    for (const x of ['Fraccionamiento Inventado', '**Fraccionamiento**', '', null]) {
      const r = await configurar({ fraccionamientoNombre: x });
      expect([x, r.status, r.body.fraccionamientoNombre, await guardado()]).toEqual([x, 200, null, null]);
    }
    // Lo que se haya capturado antes se queda como estaba, y tampoco llega al texto.
    await db.query("UPDATE privadas SET fraccionamiento_nombre = 'Fraccionamiento Viejo' WHERE id = $1", [e.ids.privadas.norte]);
    expect((await configurar({ fraccionamientoNombre: 'Otro' })).body.fraccionamientoNombre).toBe('Fraccionamiento Viejo');
    const { texto } = await leer('maria');
    expect([texto.includes('Fraccionamiento Viejo'), texto.includes('Demo Norte')]).toEqual([false, true]);
    await db.query('UPDATE privadas SET fraccionamiento_nombre = NULL WHERE id = $1', [e.ids.privadas.norte]);
  });

  it('las casetas y la asociación que aún manda la web anterior se aceptan y se ignoran: ni se guardan ni se piden', async () => {
    const guardado = async () => (await db.query('SELECT caseta_residentes, caseta_visitas, asociacion_colonos FROM privadas WHERE id = $1', [e.ids.privadas.norte])).rows[0];
    const vacio = { caseta_residentes: null, caseta_visitas: null, asociacion_colonos: null };
    const r = await configurar({ casetaResidentes: 'Caseta Norte', casetaVisitas: '**Caseta**', asociacionColonos: null });
    expect([r.status, r.body, await guardado()]).toEqual([200, expect.objectContaining({ ...DATOS, casetaResidentes: null, casetaVisitas: null, asociacionColonos: null }), vacio]);
    // Lo que se haya capturado antes se queda como estaba, y tampoco llega al texto.
    await db.query("UPDATE privadas SET caseta_visitas = 'Caseta Sur' WHERE id = $1", [e.ids.privadas.norte]);
    expect((await configurar({ casetaVisitas: '' })).body.casetaVisitas).toBe('Caseta Sur');
    for (const t of ['maria', 'jardines', 'luis']) {
      const { version, texto } = await leer(t);
      expect([t, version, texto.includes('Demo Norte'), texto.includes('PRESTADOR DE SERVICIO:'), texto.includes('Caseta Sur'), texto.includes('{{')]).toEqual([t, '2026-12-29', true, true, false, false]);
    }
    await db.query('UPDATE privadas SET caseta_visitas = NULL WHERE id = $1', [e.ids.privadas.norte]);
  });

  let deMaria: { documentoId: string; huella: string };
  it('firmar en la caja: la huella es la de lo que se mostró, y el PDF trae el texto, la firma, el nombre, la fecha y hora, el domicilio y quién atendió', async () => {
    await db.query("UPDATE titulares SET nombre = 'Zoë Núñez Ñandú Łucja 李' WHERE id = $1", [e.ids.titulares.maria]);
    const l = await leer('maria');
    for (const d of Object.values(DATOS)) expect(l.texto).toContain(d);
    expect([l.texto.includes('{{'), sha256(l.texto)]).toEqual([false, l.huella]);
    const corta = await firmar('maria', l, { leidoCompleto: false });
    expect([corta.status, corta.body.codigo]).toEqual([422, 'LECTURA_INCOMPLETA']);
    const r = await firmar('maria', l);
    expect([r.status, r.body.codigo]).toEqual([201, undefined]);
    expect([r.body.firmasPendientes, r.body.documentos]).toEqual([[], []]); // lo firmado no se mezcla con los archivos subidos
    expect(r.body.firmas[0]).toEqual({
      id: expect.any(String), documentoId: expect.any(String), clase: 'reglamento', titulo: 'Reglamento de residentes', tipoPersona: 'residente', version: l.version, firmadoEn: expect.any(String), medio: 'caja', paginas: expect.any(Number),
      atendio: { id: e.ids.usuarios['caja.norte'], nombre: 'caja.norte' }, alCorriente: true,
    });
    const { documentoId } = r.body.firmas[0];
    expect((await abrir(documentoId, 'caja.norte')).status).toBe(403);
    const pdf = (await abrir(documentoId)).body as Buffer;
    const f = await evidencia(documentoId);
    expect(f).toMatchObject({
      version: l.version, huella_original: textos.vigente('reglamento_residente')?.sha256, huella_texto: l.huella, huella_firmado: sha256(pdf), datos_privada: DATOS, trazo: TRAZO, medio: 'caja', atendio_por: e.ids.usuarios['caja.norte'], impresion_id: null,
      impreso: { nombre: 'Zoë Núñez Ñandú Łucja 李', fecha: expect.stringMatching(/^\d{1,2} [a-z]{3} \d{4} \d{2}:\d{2}$/), domicilio: expect.stringMatching(/int\. .+, Demo Norte$/), atendio: 'caja.norte' },
    });
    // Lo que enseñó la caja es lo que se imprimió.
    expect(l.impreso).toEqual({ nombre: f.impreso.nombre, domicilio: f.impreso.domicilio });
    const t = plano(pdf);
    for (const x of [...Object.values(DATOS), 'Leí el reglamento y lo acepto.', 'Zoë Núñez Ñandú Lucja ?', f.impreso.fecha, f.impreso.domicilio, 'caja.norte', `Versión ${l.version} · Huella ${l.huella.slice(0, 16)}`]) expect([x, t.includes(x)]).toEqual([x, true]);
    expect(await frases('maria')).toEqual(['Documento abierto: reglamento firmado', 'Documento firmado: reglamento', 'Documento firmado: aviso de privacidad']);
    deMaria = { documentoId, huella: l.huella };
  });

  it('un firmado no se elimina, no se sube a mano y no se vuelve a firmar', async () => {
    expect((await e.api('admin.demo').delete(`${V}/documentos/${deMaria.documentoId}`).send({ motivo: 'x' })).body.codigo).toBe('DOCUMENTO_FIRMADO');
    const [[, pdf]] = await hoja('x');
    for (const clase of ['reglamento', 'aviso_privacidad']) {
      const r = await e.api('admin.demo').post(`${ruta('ana')}/documentos`).unset('Content-Type').field('clase', clase).attach('archivo', pdf, 'a.pdf');
      expect([r.status, r.body.codigo]).toEqual([400, 'VALIDACION']);
    }
    const l = await leer('maria');
    const otro = await firmar('maria', l, { trazo: { ...TRAZO, lineas: [[[0, 0], [300, 150]]] } });
    expect([otro.status, otro.body.codigo, otro.body.detalles]).toEqual([409, 'YA_FIRMADO', { documentoId: deMaria.documentoId }]);
    const antes = await cuenta();
    expect((await firmar('maria', l)).status).toBe(201); // el reintento del mismo envío
    expect(await cuenta()).toEqual(antes);
  });

  it('una firma y una impresión no se modifican ni se borran, ni con el rol dueño', async () => {
    const owner = new Client({ connectionString: e.base.urlOwner });
    await owner.connect();
    try {
      await owner.query('ALTER TABLE firmas_titular NO FORCE ROW LEVEL SECURITY'); // con RLS forzada no vería filas: que lo impida el trigger
      for (const c of [owner, db]) {
        for (const sql of ["UPDATE firmas_titular SET medio = 'celular'", 'DELETE FROM firmas_titular', 'TRUNCATE firmas_titular', 'TRUNCATE firmas_impresiones CASCADE']) expect([sql, await c.query(sql).then(() => 'pasó', (x: { code: string }) => x.code)]).toEqual([sql, '42501']);
      }
    } finally {
      await owner.query('ALTER TABLE firmas_titular FORCE ROW LEVEL SECURITY');
      await owner.end();
    }
  });

  it('un trazo vacío, enorme o que no son números se rechaza', async () => {
    const [l, antes] = [await leer('ana'), await cuenta()];
    for (const trazo of [undefined, null, 'x', { ...TRAZO, lineas: [] }, { ...TRAZO, lineas: [[[1, 1]]] }, { ...TRAZO, lineas: [[['a', 1], [300, 100]]] }, { ...TRAZO, lineas: [Array.from({ length: 5001 }, (_, i) => [i % 400, i % 200])] }]) {
      const r = await firmar('ana', l, { trazo });
      expect([400, 422]).toContain(r.status);
      expect(['VALIDACION', 'TRAZO_INVALIDO']).toContain(r.body.codigo);
    }
    expect((await firmar('ana', l, { trazo: { ...TRAZO, lineas: [Array.from({ length: 60_000 }, () => [1, 1])] } })).status).toBe(413);
    expect(await cuenta()).toEqual(antes);
  });

  it('doble envío: una firma y un archivo; si falla el almacén, ninguna, y se puede repetir', async () => {
    const l = await leer('ana');
    const [antes, archivos] = [await cuenta(), almacen.cuantos()];
    jest.spyOn(almacen, 'guardar').mockImplementationOnce(() => Promise.reject(new ErrorAlmacen('guardar', 'HTTP 500')));
    const fallo = await firmar('ana', l);
    expect([fallo.status, fallo.body.codigo, await cuenta(), almacen.cuantos()]).toEqual([503, 'ALMACEN_NO_DISPONIBLE', antes, archivos]);
    expect((await Promise.all([firmar('ana', l), firmar('ana', l)])).map((r) => r.status)).toEqual([201, 201]);
    const despues = await cuenta();
    expect([despues.firmas - antes.firmas, despues.activos - antes.activos, almacen.cuantos() - archivos]).toEqual([1, 1, 1]);
  });

  it('si los datos de la privada cambian mientras alguien lee, 409 y ninguna firma; también a media firma; lo ya firmado no cambia', async () => {
    const pdfAntes = sha256((await abrir(deMaria.documentoId)).body as Buffer);
    const [viejo, antes, archivos] = [await leer('jose'), await cuenta(), almacen.cuantos()];
    await renombrar('Demo Poniente');
    const tarde = await firmar('jose', viejo);
    expect([tarde.status, tarde.body.codigo]).toEqual([409, 'DATOS_CAMBIARON']);

    // Alguien los está cambiando justo cuando se guarda la firma: espera su turno y se da cuenta.
    const nuevo = await leer('jose');
    const otra = new Client({ connectionString: e.base.urlAdmin });
    await otra.connect();
    await otra.query('BEGIN');
    await otra.query("UPDATE privadas SET nombre = 'Demo Oriente' WHERE id = $1", [e.ids.privadas.norte]);
    const enCurso = firmar('jose', nuevo).then((r) => r);
    await esperarBloqueo(db);
    await otra.query('COMMIT');
    await otra.end();
    expect((await enCurso).body.codigo).toBe('DATOS_CAMBIARON');
    expect([await cuenta(), almacen.cuantos()]).toEqual([antes, archivos]);

    // Quien ya firmó no vuelve a firmar, y su documento es el mismo.
    expect(await estado('maria')).toMatchObject({ firmasPendientes: [], firmas: [{ alCorriente: true }, { alCorriente: true }] });
    expect([(await evidencia(deMaria.documentoId)).huella_texto, sha256((await abrir(deMaria.documentoId)).body as Buffer)]).toEqual([deMaria.huella, pdfAntes]);
    await renombrar(DATOS.nombre);
  });

  it('si cambia el nombre a media firma tampoco se firma: el PDF ya no diría la verdad', async () => {
    const [l, antes, archivos] = [await leer('jose'), await cuenta(), almacen.cuantos()];
    const guardar = almacen.guardar.bind(almacen);
    jest.spyOn(almacen, 'guardar').mockImplementationOnce(async (clave, datos) => {
      await guardar(clave, datos);
      await db.query("UPDATE titulares SET nombre = 'Jose Otro' WHERE id = $1", [e.ids.titulares.jose]);
    });
    expect((await firmar('jose', l)).body.codigo).toBe('DATOS_CAMBIARON');
    expect([await cuenta(), almacen.cuantos()]).toEqual([antes, archivos]);
  });

  it('si otra caja corrige el nombre o la casa después de mostrarlos, o atiende otra persona, 409 y ninguna firma; se vuelve a leer y ya', async () => {
    const jose = e.ids.titulares.jose;
    const cambiarCasa = (interior: string) => db.query('UPDATE unidades SET interior = $2 WHERE id = (SELECT unidad_id FROM titulares WHERE id = $1)', [jose, interior]);
    const [{ interior }] = (await db.query('SELECT u.interior FROM unidades u JOIN titulares t ON t.unidad_id = u.id WHERE t.id = $1', [jose])).rows;
    const [l, antes, archivos] = [await leer('jose'), await cuenta(), almacen.cuantos()];
    expect(l.huellaImpreso).toMatch(/^[0-9a-f]{64}$/);
    const rechazo = async (u?: string) => {
      const r = await firmar('jose', l, {}, u);
      expect([r.status, r.body.codigo]).toEqual([409, 'DATOS_CAMBIARON']);
    };
    await db.query("UPDATE titulares SET nombre = 'Jose Corregido' WHERE id = $1", [jose]);
    await rechazo();
    await db.query("UPDATE titulares SET nombre = 'Jose Otro' WHERE id = $1", [jose]);
    await cambiarCasa('999');
    await rechazo();
    expect((await leer('jose')).impreso.domicilio).toContain('int. 999');
    await cambiarCasa(interior);
    await rechazo('super.norte'); // quien atiende sale impreso: es quien lo mostró
    expect((await firmar('jose', l, { huellaImpreso: undefined })).status).toBe(400);
    expect([await cuenta(), almacen.cuantos()]).toEqual([antes, archivos]);
    expect((await leer('jose')).huellaImpreso).toBe(l.huellaImpreso); // todo como estaba: es la misma
  });

  it('firma en papel: primero se imprime; vale por lo impreso aunque los datos cambien después, cuenta como firmado y no lo abre el cajero', async () => {
    const foto = await sharp({ create: { width: 900, height: 1200, channels: 3, background: '#eeeeee' } }).jpeg().toBuffer();
    const dos: Archivos = [['fotos', foto, 'IMG_1.jpg'], ['fotos', foto, 'IMG_2.jpg']];
    expect((await pendiente('jose')).impreso).toBeNull();
    for (const campos of [{}, { impresionId: '00000000-0000-4000-8000-000000000001' }] as Record<string, string>[]) {
      const r = await enPapel('jose', campos, dos);
      expect([r.status, r.body.codigo, r.body.mensaje]).toEqual([409, 'SIN_IMPRIMIR', 'Primero imprímelo.']);
    }
    const l = await leer('jose');
    const impresa = await binario(imprimir('jose') as Peticion);
    expect([impresa.status, impresa.headers['content-type'], impresa.headers['cache-control'], impresa.headers['x-content-type-options']]).toEqual([200, 'application/pdf', 'private, no-store', 'nosniff']);
    const t = plano(impresa.body);
    for (const x of ['Demo Norte', 'Jose Otro', 'caja.norte', `Huella ${l.huella.slice(0, 16)}`]) expect([x, t.includes(x)]).toEqual([x, true]);
    const { impreso } = await pendiente('jose');
    expect(impreso).toEqual({ id: expect.any(String), version: l.version, en: expect.any(String), por: { id: e.ids.usuarios['caja.norte'], nombre: 'caja.norte' }, vale: true });
    expect((await enPapel('ana', { impresionId: impreso.id }, dos)).body.codigo).toBe('SIN_IMPRIMIR'); // es la hoja de otra persona

    // Después de imprimir se corrige el nombre: la persona ya firmó lo impreso, así que se acepta y queda lo impreso.
    await db.query("UPDATE titulares SET nombre = 'Jose Corregido' WHERE id = $1", [e.ids.titulares.jose]);
    await renombrar('Demo Poniente');
    const antes = await cuenta();
    expect((await enPapel('jose', { impresionId: impreso.id }, [])).body.codigo).toBe('ARCHIVO_REQUERIDO');
    expect((await enPapel('jose', { impresionId: impreso.id }, [['archivo', Buffer.from('<html>'), 'a.pdf']])).body.codigo).toBe('PDF_INVALIDO');
    expect((await enPapel('jose', { impresionId: impreso.id }, [['fotos', Buffer.from('x'), 'a.jpg']])).body.codigo).toBe('FOTO_INVALIDA');
    expect(await cuenta()).toEqual(antes);
    const r = await enPapel('jose', { impresionId: impreso.id }, dos);
    expect([r.status, r.body.firmas]).toEqual([201, [expect.objectContaining({ clase: 'reglamento', version: l.version, medio: 'papel', paginas: 2, atendio: { id: e.ids.usuarios['caja.norte'], nombre: 'caja.norte' }, alCorriente: true })]]);
    expect(r.body.firmasPendientes.map((p: { clase: string }) => p.clase)).toEqual(['aviso_privacidad']);
    const { documentoId } = r.body.firmas[0];
    const abierto = await abrir(documentoId);
    expect([(await abrir(documentoId, 'caja.norte')).status, abierto.status]).toEqual([403, 200]);
    expect(await evidencia(documentoId)).toMatchObject({ medio: 'papel', trazo: null, impreso: { nombre: 'Jose Otro', domicilio: l.impreso.domicilio, atendio: 'caja.norte', fecha: '' }, impresion_id: impreso.id, huella_texto: l.huella, datos_privada: DATOS, huella_firmado: sha256(abierto.body as Buffer) });
    await renombrar(DATOS.nombre);

    expect((await enPapel('jose', { impresionId: impreso.id }, dos)).status).toBe(201); // el reintento
    expect((await enPapel('jose', { impresionId: impreso.id }, dos.slice(1))).body.codigo).toBe('YA_FIRMADO');
    expect((await firmar('jose', await leer('jose'))).body.codigo).toBe('YA_FIRMADO');
    expect(await frases('jose')).toEqual(['Documento abierto: reglamento firmado', 'Documento firmado en papel: reglamento', 'Documento impreso para firmar: reglamento']);
  });

  it('el firmado en papel lo reemplazan supervisor y administrador, y el anterior se conserva; el de pantalla no se reemplaza; ninguno se elimina', async () => {
    const buena = await hoja('Hoja mejor escaneada');
    const mala = (await estado('jose')).firmas[0];
    expect((await enPapel('jose', { reemplaza: mala.documentoId }, buena)).body.codigo).toBe('SIN_PERMISO');
    const r = await enPapel('jose', { reemplaza: mala.documentoId }, buena, 'super.norte');
    expect([r.status, r.body.codigo, r.body.firmas?.length]).toEqual([201, undefined, 1]);
    const nueva = r.body.firmas[0];
    expect((await evidencia(nueva.documentoId)).impreso).toEqual((await evidencia(mala.documentoId)).impreso); // es la misma hoja
    expect(nueva).toMatchObject({ version: mala.version, medio: 'papel', paginas: null, atendio: { nombre: 'super.norte' }, alCorriente: true });
    const filas = (await db.query('SELECT f.id, f.reemplaza_a, d.estado, d.objeto_borrado_en FROM firmas_titular f JOIN documentos_titular d ON d.id = f.documento_id WHERE f.titular_id = $1 ORDER BY f.creado_en', [e.ids.titulares.jose])).rows;
    expect(filas).toEqual([{ id: mala.id, reemplaza_a: null, estado: 'reemplazado', objeto_borrado_en: null }, { id: nueva.id, reemplaza_a: mala.id, estado: 'activo', objeto_borrado_en: null }]);
    expect((await enPapel('jose', { reemplaza: mala.documentoId }, await hoja('Otra más'), 'super.norte')).body.codigo).toBe('DOCUMENTO_CAMBIO'); // ya se había reemplazado
    expect((await e.api('admin.demo').delete(`${V}/documentos/${nueva.documentoId}`).send({ motivo: 'x' })).body.codigo).toBe('DOCUMENTO_FIRMADO');
    expect((await enPapel('maria', { reemplaza: deMaria.documentoId }, buena, 'admin.demo')).body.codigo).toBe('DOCUMENTO_FIRMADO');
  });

  it('el borrado programado nunca toca un firmado: ni el de pantalla, ni el de papel, ni el de papel ya reemplazado', async () => {
    const firmados: { clave: string; estado: string }[] = (await db.query("SELECT clave, estado FROM documentos_titular WHERE origen = 'firma' AND estado IN ('activo', 'reemplazado')")).rows;
    expect(firmados.filter((f) => f.estado === 'reemplazado')).toHaveLength(1);
    await db.query("UPDATE documentos_titular SET creado_en = now() - interval '400 days', activo_en = now() - interval '400 days', baja_en = CASE WHEN estado = 'reemplazado' THEN now() - interval '399 days' END WHERE origen = 'firma' AND estado IN ('activo', 'reemplazado')");
    expect(await e.app.get(BorradoDocumentos).correr()).toEqual({ borrados: 0, fallidos: 0, vencidos: 0 });
    expect(await Promise.all(firmados.map((f) => almacen.existe(f.clave)))).toEqual(firmados.map(() => true));
    expect((await db.query("SELECT 1 FROM documentos_titular WHERE origen = 'firma' AND estado <> 'fallido' AND objeto_borrado_en IS NOT NULL")).rowCount).toBe(0);
  });

  it('proveedor y escolar también firman en papel; sin casa registrada el domicilio va vacío', async () => {
    await db.query('UPDATE titulares SET unidad_id = NULL WHERE id = $1', [e.ids.titulares.jardines]);
    for (const [t, tipoPersona] of [['jardines', 'proveedor'], ['luis', 'escolar']]) {
      expect((await imprimir(t)).status).toBe(200);
      const r = await enPapel(t, { impresionId: await impresionDe(t) }, await hoja(`Hoja de ${tipoPersona}`));
      expect([r.status, r.body.firmas[0]]).toEqual([201, expect.objectContaining({ tipoPersona, medio: 'papel', paginas: null })]);
    }
    const l = await leer('jardines', 'aviso_privacidad');
    expect(l.impreso).toEqual({ nombre: 'Jardines Demo', domicilio: null });
    const r = await firmar('jardines', l, { clase: 'aviso_privacidad' });
    const { documentoId } = r.body.firmas.find((f: { clase: string }) => f.clase === 'aviso_privacidad');
    expect((await evidencia(documentoId)).impreso).toMatchObject({ nombre: 'Jardines Demo', domicilio: '', atendio: 'caja.norte' });
    const t = plano((await abrir(documentoId)).body as Buffer);
    expect([t.includes('Leí el aviso de privacidad.'), t.includes('Jardines Demo'), t.includes('Demo Norte')]).toEqual([true, true, false]);
  });

  it('una versión nueva mientras alguien lee: 409 sin firma; solo se vuelve a pedir si lo exige; al cambiar de tipo se pide el suyo', async () => {
    const vieja = await leer('ana');
    publicar('reglamento_residente', '2027-01-01');
    // `ana` firmó la anterior, que sigue valiendo; a quien no ha firmado se le pide la nueva.
    expect([await pendiente('ana'), (await estado('ana')).firmas[0].alCorriente]).toEqual([undefined, true]);
    await db.query('INSERT INTO titulares (empresa_id, privada_id, tipo, nombre, unidad_id, tenencia) SELECT empresa_id, privada_id, tipo, $2, unidad_id, tenencia FROM titulares WHERE id = $1', [e.ids.titulares.ana, 'Nora Prueba']);
    e.ids.titulares.nora = (await db.query("SELECT id FROM titulares WHERE nombre = 'Nora Prueba'")).rows[0].id;
    const antes = await cuenta();
    const tarde = await firmar('nora', vieja);
    expect([tarde.status, tarde.body.codigo, tarde.body.detalles, await cuenta()]).toEqual([409, 'DOCUMENTO_NO_VIGENTE', { version: '2027-01-01' }, antes]);

    // Impresa la 1 y publicada una que no exige firmar otra vez: lo firmado en papel vale.
    expect((await imprimir('nora')).status).toBe(200);
    const impresa = await impresionDe('nora');
    publicar('reglamento_residente', '2027-02-01');
    const enPapelR = await enPapel('nora', { impresionId: impresa }, await hoja('Hoja de Nora'));
    expect([enPapelR.status, enPapelR.body.firmas?.[0]]).toEqual([201, expect.objectContaining({ version: '2027-01-01', alCorriente: true })]);

    // Una que sí lo exige: todos vuelven a firmar y las hojas impresas de antes ya no sirven.
    await db.query('INSERT INTO titulares (empresa_id, privada_id, tipo, nombre, unidad_id, tenencia) SELECT empresa_id, privada_id, tipo, $2, unidad_id, tenencia FROM titulares WHERE id = $1', [e.ids.titulares.ana, 'Raul Prueba']);
    e.ids.titulares.raul = (await db.query("SELECT id FROM titulares WHERE nombre = 'Raul Prueba'")).rows[0].id;
    await imprimir('raul');
    const vencida = await impresionDe('raul');
    publicar('reglamento_residente', '2027-03-01', true);
    const r = await enPapel('raul', { impresionId: vencida }, await hoja('Hoja de Raúl'));
    expect([r.status, r.body.codigo, r.body.mensaje, r.body.detalles]).toEqual([409, 'DOCUMENTO_NO_VIGENTE', 'Hay una versión nueva. Imprímela otra vez.', { version: '2027-03-01' }]);
    expect(await pendiente('raul')).toMatchObject({ version: '2027-03-01', volverAFirmar: false, impreso: { id: vencida, version: '2027-02-01', vale: false } });
    expect(await pendiente('ana')).toMatchObject({ version: '2027-03-01', volverAFirmar: true });
    const otraVez = await firmar('ana', await leer('ana'));
    expect(otraVez.body.firmas.map((f: { version: string; alCorriente: boolean }) => [f.version, f.alCorriente])).toEqual([['2027-03-01', true], [vieja.version, false]]);
    for (const f of otraVez.body.firmas) expect((await abrir(f.documentoId)).status).toBe(200); // la anterior se conserva

    // El tipo de hoy decide qué se pide.
    const cambio = await e.api('admin.demo').post(`${ruta('maria')}/tipo`, { tipo: 'proveedor', motivo: 'prueba' });
    expect([cambio.status < 300, cambio.body.codigo]).toEqual([true, undefined]);
    expect(await pendiente('maria')).toMatchObject({ titulo: 'Reglamento de proveedores', volverAFirmar: false });
    expect((await firmar('maria', await leer('maria'))).body.firmas[0]).toMatchObject({ tipoPersona: 'proveedor' });
  });

  it('sin versión publicada (un borrador en producción) no se pide ni se puede firmar', async () => {
    const quitadas = textos.versiones('reglamento_residente').splice(0);
    try {
      expect([await pendiente('raul'), (await pedir('raul')).body.codigo, (await imprimir('raul')).body.codigo, (await firmar('raul', { version: 'x', huella: 'a'.repeat(64) })).body.codigo]).toEqual([undefined, ...Array(3).fill('DOCUMENTO_NO_DISPONIBLE')]);
    } finally {
      textos.versiones('reglamento_residente').push(...quitadas);
    }
  });

  it('de otra privada no se lee ni se firma, y un titular de baja tampoco', async () => {
    const l = await leer('raul');
    const intentos = async (u: string) => [await pedir('raul', 'reglamento', u), await firmar('raul', l, {}, u), await imprimir('raul', 'reglamento', u), await enPapel('raul', {}, await hoja('x'), u)];
    for (const r of await intentos('caja.sur')) expect(r.status).toBe(404);
    await db.query("UPDATE titulares SET estado = 'baja' WHERE id = $1", [e.ids.titulares.raul]);
    for (const r of await intentos('caja.norte')) expect([r.status, r.body.codigo]).toEqual([409, 'TITULAR_EN_BAJA']);
    expect((await estado('raul')).firmasPendientes).toEqual([]);
  });

  it('«Copiar la configuración de…» no copia los datos de la privada', async () => {
    const { rows } = await db.query("SELECT prosrc FROM pg_proc WHERE proname = 'copiar_configuracion'");
    expect(rows.length).toBeGreaterThan(0);
    for (const { prosrc } of rows) expect(prosrc).not.toMatch(/fraccionamiento_nombre|caseta_|asociacion_colonos/);
  });

  it('el log no lleva nombres, archivos ni trazos', () => {
    expect(logs.length).toBeGreaterThan(0);
    expect(logs.join('\n')).not.toMatch(/Zoë|Núñez|Prueba|Fulano|\.pdf|\.jpg|lineas/i);
  });
});

describe('sin el almacén (spec 045)', () => {
  it('leer, firmar e imprimir están apagados', async () => {
    const e = await escenarioHttp(['admin.demo']);
    try {
      const firmas = `${V}/titulares/${e.ids.titulares.ana}/firmas`;
      const api = e.api('admin.demo');
      for (const r of [
        await api.get(`${firmas}/aviso_privacidad/texto`), await api.post(firmas, { clase: 'aviso_privacidad', version: 'x', huella: 'a'.repeat(64), huellaImpreso: 'a'.repeat(64), leidoCompleto: true, trazo: TRAZO }), await api.post(`${firmas}/impresion`, { clase: 'aviso_privacidad' }),
        await api.enviarArchivo(`${firmas}/papel`, Buffer.from('x'), 'a.pdf'),
      ]) expect([r.status, r.body.codigo]).toEqual([409, 'DOCUMENTOS_APAGADOS']);
      expect((await api.get(`${V}/titulares/${e.ids.titulares.ana}/documentos`)).body).toMatchObject({ habilitado: false, firmas: [], firmasPendientes: [] });
    } finally {
      await e.cerrar();
    }
  });
});
