import { Logger } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { Client } from 'pg';
import sharp from 'sharp';
import { ALMACEN_ARCHIVOS, AlmacenMemoria, ErrorAlmacen } from '../src/comun/almacen-archivos';
import { AVISO_PRIVACIDAD_VIGENTE } from '../src/core/aviso-privacidad';
import { esperarBloqueo, escenarioHttp } from './arnes';
import { CAMPOS, original, rechazados, textoDibujado, TRAZO } from './firmas-piezas';

/** Spec 045 (G3a y G3b): documentos para firmar, firmas en la caja y en papel. Todos los PDF se arman aquí; el almacén es el de memoria. */
const V = '/api/v1';
const D = `${V}/documentos-firma`;
const sha = (x: Buffer) => createHash('sha256').update(x).digest('hex');

describe('documentos para firmar (spec 045)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  let almacen: AlmacenMemoria;
  const logs: string[] = [];
  beforeAll(async () => {
    process.env.DOCUMENTOS_ALMACEN = 'memoria';
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte', 'caja.sur']);
    delete process.env.DOCUMENTOS_ALMACEN;
    almacen = e.app.get(ALMACEN_ARCHIVOS);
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
  const formulario = (u: string, url: string, campos: Record<string, string>, archivos: [string, Buffer, string][]) => {
    let r = e.api(u).post(url).unset('Content-Type');
    for (const [k, v] of Object.entries(campos)) r = r.field(k, v);
    for (const [campo, datos, nombre] of archivos) r = r.attach(campo, datos, nombre);
    return r;
  };
  const subir = (campos: Record<string, string>, pdf: Buffer, u = 'admin.demo') => formulario(u, D, campos, [['archivo', pdf, 'Reglamento de Fulano.pdf']]);
  const reglamento = (tipoPersona: string) => ({ clase: 'reglamento', tipoPersona });
  const publicar = (id: string, exigeFirmarOtraVez = false) => e.api('admin.demo').post(`${D}/${id}/publicar`, { exigeFirmarOtraVez });
  const nuevaVersion = async (tipo: string, texto: string, exige = false) => {
    const pdf = await original(2, texto);
    const { id } = (await subir(reglamento(tipo), pdf)).body;
    expect((await e.api('admin.demo').put(`${D}/${id}/campos`, { campos: CAMPOS })).status).toBe(200);
    const r = await publicar(id, exige);
    expect([r.status, r.body.estado]).toEqual([200, 'vigente']);
    return { id: id as string, pdf, version: r.body.version as number };
  };
  const ruta = (t: string) => `${V}/titulares/${e.ids.titulares[t]}`;
  const firmar = (t: string, documentoFirmaId: string, extra: object = {}, u = 'caja.norte') => e.api(u).post(`${ruta(t)}/firmas`, { documentoFirmaId, paginasMostradas: 2, trazo: TRAZO, ...extra });
  const enPapel = (t: string, documentoFirmaId: string, archivos: [string, Buffer, string][], u = 'caja.norte', extra: Record<string, string> = {}) => formulario(u, `${ruta(t)}/firmas/papel`, { documentoFirmaId, ...extra }, archivos);
  const imprimir = (t: string, documentoFirmaId: string, u = 'caja.norte') => e.api(u).post(`${ruta(t)}/firmas/impresion`, { documentoFirmaId });
  const estado = async (t: string) => (await e.api('caja.norte').get(`${ruta(t)}/documentos`)).body;
  const pendientes = async (t: string) => (await estado(t)).firmasPendientes.map((f: { clase: string; version: number; volverAFirmar: boolean }) => [f.clase, f.version, f.volverAFirmar]);
  const vigente = async (tipoPersona: string) => (await e.api('admin.demo').get(D)).body.find((x: { estado: string; tipoPersona: string }) => x.estado === 'vigente' && x.tipoPersona === tipoPersona);
  const cuenta = async () => (await db.query("SELECT (SELECT count(*)::int FROM firmas_titular) AS firmas, (SELECT count(*)::int FROM documentos_titular WHERE estado = 'activo') AS activos, (SELECT count(*)::int FROM documentos_firma WHERE estado NOT IN ('fallida', 'descartada')) AS versiones")).rows[0];

  it('sin nada publicado no se pide firmar a nadie', async () => {
    for (const t of ['maria', 'jardines', 'luis', 'pedro']) expect(await estado(t)).toMatchObject({ firmasPendientes: [], firmas: [] });
  });

  it('solo el administrador sube, marca y publica; lo que no sirve se rechaza sin dejar versión ni archivo', async () => {
    const pdf = await original();
    for (const u of ['caja.norte', 'super.norte']) for (const r of [await subir(reglamento('residente'), pdf, u), await e.api(u).get(D)]) expect([r.status, r.body.codigo]).toEqual([403, 'SIN_PERMISO']);
    const antes = [await cuenta(), almacen.cuantos()];
    for (const [codigo, malo] of await rechazados()) {
      const r = await subir(reglamento('residente'), malo);
      expect([r.status, r.body.codigo]).toEqual([422, codigo]);
    }
    const grande = await subir(reglamento('residente'), Buffer.concat([pdf, Buffer.alloc(4 * 1024 * 1024), Buffer.from('%%EOF')]));
    expect([grande.status, grande.body.codigo, grande.body.mensaje]).toEqual([413, 'ARCHIVO_DEMASIADO_GRANDE', 'El archivo pesa más de 4 MB.']);
    for (const mal of [{ clase: 'ine' }, { clase: 'reglamento' }, reglamento('visita_programada'), { clase: 'aviso_privacidad' }, { clase: 'aviso_privacidad', tipoPersona: 'residente', versionAviso: '2026-12-20' }]) expect([mal, (await subir(mal as Record<string, string>, pdf)).status]).toEqual([mal, 400]);
    expect([await cuenta(), almacen.cuantos()]).toEqual(antes);
  });

  it('borrador: se marcan los recuadros, se ve cómo queda y solo se publica con los cinco; una subida nueva lo sustituye', async () => {
    const b = (await subir(reglamento('residente'), await original(2, 'Reglamento A'))).body;
    expect(b).toMatchObject({ clase: 'reglamento', tipoPersona: 'residente', estado: 'borrador', version: null, paginas: 2, hojas: [{ ancho: 612, alto: 792 }, { ancho: 612, alto: 792 }], campos: [], sinMarcar: ['firma', 'nombre', 'fecha', 'domicilio', 'atendio'] });
    const campos = (c: object[]) => e.api('admin.demo').put(`${D}/${b.id}/campos`, { campos: c });
    expect((await campos([{ ...CAMPOS[0], x: 0.9 }])).body).toMatchObject({ codigo: 'VALIDACION', campos: [{ campo: 'campos.0', codigo: 'fuera_de_la_hoja' }] });
    expect((await campos([{ ...CAMPOS[0], tipo: 'huella' }])).status).toBe(400);
    for (const falta of CAMPOS) {
      await campos(CAMPOS.filter((c) => c !== falta));
      const r = await publicar(b.id);
      expect([r.status, r.body.codigo, r.body.detalles]).toEqual([422, 'FALTAN_CAMPOS', { faltan: [falta.tipo] }]);
    }
    expect((await campos(CAMPOS)).body).toMatchObject({ campos: CAMPOS, sinMarcar: [] });

    const previa = await binario(e.api('admin.demo').post(`${D}/${b.id}/vista-previa`, { campos: CAMPOS.slice(0, 2) }) as Peticion);
    expect([previa.status, previa.headers['content-type'], previa.headers['cache-control']]).toEqual([200, 'application/pdf', 'private, no-store']);
    expect(textoDibujado(previa.body)).toMatch(/Reglamento A, hoja 1[\s\S]*Nombre/);
    expect((await e.api('caja.norte').get(`${D}/${b.id}/archivo`)).status).toBe(404); // un borrador es solo del administrador

    const otro = (await subir(reglamento('residente'), await original(2, 'Reglamento B'))).body;
    expect((await e.api('admin.demo').get(D)).body.map((x: { id: string }) => x.id)).toEqual([otro.id]);
    expect([(await publicar(b.id)).status, (await e.api('admin.demo').get(`${D}/${b.id}/archivo`)).status]).toEqual([404, 404]);
  });

  it('aviso: con una versión distinta de la vigente no se publica', async () => {
    const pdf = await original(2, 'Aviso ficticio');
    const viejo = (await subir({ clase: 'aviso_privacidad', versionAviso: '2026-12-19' }, pdf)).body;
    await e.api('admin.demo').put(`${D}/${viejo.id}/campos`, { campos: CAMPOS });
    const r = await publicar(viejo.id);
    expect([r.status, r.body.codigo, r.body.detalles]).toEqual([422, 'AVISO_NO_VIGENTE', { vigente: AVISO_PRIVACIDAD_VIGENTE.version }]);
    const bien = (await subir({ clase: 'aviso_privacidad', versionAviso: AVISO_PRIVACIDAD_VIGENTE.version }, pdf)).body;
    await e.api('admin.demo').put(`${D}/${bien.id}/campos`, { campos: CAMPOS });
    expect((await publicar(bien.id)).body).toMatchObject({ estado: 'vigente', version: 1, versionAviso: AVISO_PRIVACIDAD_VIGENTE.version });
    // El aviso es de los tres tipos que firman; el reglamento, cada quien el suyo.
    for (const t of ['maria', 'jardines', 'luis']) expect(await pendientes(t)).toEqual([['aviso_privacidad', 1, false]]);
    for (const t of ['pedro', 'visita']) expect(await pendientes(t)).toEqual([]);
  });

  let r1: Awaited<ReturnType<typeof nuevaVersion>>;
  it('firmar en la caja: el original conserva su huella y el firmado trae firma, nombre, fecha y hora, domicilio y quién atendió', async () => {
    r1 = await nuevaVersion('residente', 'Reglamento de residentes');
    await db.query("UPDATE titulares SET nombre = 'Zoë Núñez Ñandú Łucja 李' WHERE id = $1", [e.ids.titulares.maria]);
    expect(await pendientes('maria')).toEqual([['aviso_privacidad', 1, false], ['reglamento', 1, false]]);
    const sinFirmar = await binario(e.api('caja.norte').get(`${D}/${r1.id}/archivo`));
    expect([sinFirmar.status, sinFirmar.headers['x-content-type-options'], sinFirmar.body.equals(r1.pdf)]).toEqual([200, 'nosniff', true]);
    expect((await firmar('maria', r1.id, { paginasMostradas: 1 })).body.codigo).toBe('LECTURA_INCOMPLETA');
    const r = await firmar('maria', r1.id);
    expect([r.status, r.body.codigo]).toEqual([201, undefined]);
    expect(r.body.firmasPendientes.map((f: { clase: string }) => f.clase)).toEqual(['aviso_privacidad']);
    expect(r.body.firmas).toEqual([{ id: expect.any(String), documentoId: expect.any(String), clase: 'reglamento', tipoPersona: 'residente', version: 1, firmadoEn: expect.any(String), medio: 'caja', paginas: 2, atendio: { id: e.ids.usuarios['caja.norte'], nombre: 'caja.norte' }, alCorriente: true }]);
    expect(r.body.documentos).toEqual([]); // lo firmado no se mezcla con los archivos subidos
    const { documentoId } = r.body.firmas[0];
    expect((await binario(e.api('caja.norte').get(`${V}/documentos/${documentoId}/archivo`))).status).toBe(403);
    const firmado = (await binario(e.api('super.norte').get(`${V}/documentos/${documentoId}/archivo`))).body as Buffer;
    const texto = textoDibujado(firmado).replace(/\n/g, ' ');
    const [f] = (await db.query('SELECT * FROM firmas_titular WHERE documento_id = $1', [documentoId])).rows;
    expect(f.impreso).toEqual({ nombre: 'Zoë Núñez Ñandú Łucja 李', fecha: expect.stringMatching(/^\d{1,2} [a-z]{3} \d{4} \d{2}:\d{2}$/), domicilio: expect.stringMatching(/int\. .+, Demo Norte$/), atendio: 'caja.norte' });
    for (const x of ['Reglamento de residentes, hoja 2', 'Zoë Núñez Ñandú Lucja ?', f.impreso.fecha, f.impreso.domicilio, 'caja.norte']) expect([x, texto.includes(x)]).toEqual([x, true]);
    expect([f.huella_original, f.huella_firmado, f.trazo, f.medio, f.atendio_por, f.paginas_mostradas]).toEqual([sha(r1.pdf), sha(firmado), TRAZO, 'caja', e.ids.usuarios['caja.norte'], 2]);
    expect((await binario(e.api('admin.demo').get(`${D}/${r1.id}/archivo`))).body.equals(r1.pdf)).toBe(true);
    const frases = (await e.api('super.norte').get(`${ruta('maria')}/historial?tipo=documentos`)).body.items.map((m: { frase: string }) => m.frase);
    expect(frases).toEqual(['Documento abierto: reglamento firmado', 'Documento firmado: reglamento']);
  });

  it('un firmado no se elimina, no se sube a mano y no se vuelve a firmar', async () => {
    const { documentoId } = (await estado('maria')).firmas[0];
    expect((await e.api('admin.demo').delete(`${V}/documentos/${documentoId}`).send({ motivo: 'x' })).body.codigo).toBe('DOCUMENTO_FIRMADO');
    for (const clase of ['reglamento', 'aviso_privacidad']) {
      const r = await formulario('admin.demo', `${ruta('ana')}/documentos`, { clase }, [['archivo', r1.pdf, 'a.pdf']]);
      expect([r.status, r.body.codigo]).toEqual([400, 'VALIDACION']);
    }
    const otro = await firmar('maria', r1.id, { trazo: { ...TRAZO, lineas: [[[0, 0], [300, 150]]] } });
    expect([otro.status, otro.body.codigo]).toEqual([409, 'YA_FIRMADO']);
    expect((await firmar('maria', r1.id)).status).toBe(201); // el reintento del mismo envío
    expect((await cuenta()).firmas).toBe(1);
  });

  it('publicada no se edita ni con el rol dueño; una firma no se modifica ni se borra', async () => {
    for (const r of [await e.api('admin.demo').put(`${D}/${r1.id}/campos`, { campos: CAMPOS }), await publicar(r1.id)]) expect([r.status, r.body.codigo]).toEqual([409, 'DOCUMENTO_PUBLICADO']);
    const owner = new Client({ connectionString: e.base.urlOwner });
    await owner.connect();
    try {
      // Con RLS forzada el dueño no ve filas: se quita para que sea el trigger quien lo impida.
      for (const t of ['documentos_firma', 'firmas_titular']) await owner.query(`ALTER TABLE ${t} NO FORCE ROW LEVEL SECURITY`);
      for (const c of [owner, db]) {
        for (const sql of [
          `UPDATE documentos_firma SET campos = '[]' WHERE id = '${r1.id}'`, `UPDATE documentos_firma SET estado = 'borrador' WHERE id = '${r1.id}'`, `UPDATE documentos_firma SET estado = 'retirada', huella = 'x' WHERE id = '${r1.id}'`, `DELETE FROM documentos_firma WHERE id = '${r1.id}'`,
          'TRUNCATE documentos_firma CASCADE', "UPDATE firmas_titular SET medio = 'celular'", 'DELETE FROM firmas_titular', 'TRUNCATE firmas_impresiones CASCADE', 'TRUNCATE firmas_titular',
        ]) expect([sql, await c.query(sql).then(() => 'pasó', (x: { code: string }) => x.code)]).toEqual([sql, '42501']);
      }
      for (const t of ['documentos_firma', 'firmas_titular']) await owner.query(`ALTER TABLE ${t} FORCE ROW LEVEL SECURITY`);
    } finally {
      await owner.end();
    }
  });

  it('un trazo vacío, enorme o que no son números se rechaza', async () => {
    const antes = await cuenta();
    for (const trazo of [undefined, null, 'x', { ...TRAZO, lineas: [] }, { ...TRAZO, lineas: [[[1, 1]]] }, { ...TRAZO, lineas: [[['a', 1], [300, 100]]] }, { ...TRAZO, lineas: [Array.from({ length: 5001 }, (_, i) => [i % 400, i % 200])] }]) {
      const r = await firmar('ana', r1.id, { trazo });
      expect([400, 422]).toContain(r.status);
      expect(['VALIDACION', 'TRAZO_INVALIDO']).toContain(r.body.codigo);
    }
    expect((await firmar('ana', r1.id, { trazo: { ...TRAZO, lineas: [Array.from({ length: 60_000 }, () => [1, 1])] } })).status).toBe(413);
    expect(await cuenta()).toEqual(antes);
  });

  it('doble envío: una firma y un archivo; si falla el almacén, ninguna, y se puede repetir', async () => {
    jest.spyOn(almacen, 'guardar').mockImplementationOnce(() => Promise.reject(new ErrorAlmacen('guardar', 'HTTP 500')));
    const antes = [await cuenta(), almacen.cuantos()] as const;
    expect((await firmar('ana', r1.id)).body.codigo).toBe('ALMACEN_NO_DISPONIBLE');
    expect([await cuenta(), almacen.cuantos()]).toEqual(antes);
    const dos = await Promise.all([firmar('ana', r1.id), firmar('ana', r1.id)]);
    expect(dos.map((r) => r.status)).toEqual([201, 201]);
    const despues = await cuenta();
    expect([despues.firmas - antes[0].firmas, despues.activos - antes[0].activos, almacen.cuantos() - antes[1]]).toEqual([1, 1, 1]);
  });

  it('se publica otra versión mientras alguien lee: 409 sin firma; también si se publica a media firma', async () => {
    const antes = (await cuenta()).firmas;
    const r2 = await nuevaVersion('residente', 'Reglamento dos');
    expect(r2.version).toBe(2);
    const tarde = await firmar('jose', r1.id);
    expect([tarde.status, tarde.body.codigo, tarde.body.detalles]).toEqual([409, 'DOCUMENTO_NO_VIGENTE', { vigenteId: r2.id }]);
    // Alguien retira la vigente después de generar el PDF y antes de guardar la firma.
    const archivos = almacen.cuantos();
    const otra = new Client({ connectionString: e.base.urlAdmin });
    await otra.connect();
    await otra.query('BEGIN');
    await otra.query("UPDATE documentos_firma SET estado = 'retirada', retirada_en = now(), retirada_por = $2 WHERE id = $1", [r2.id, e.ids.usuarios['admin.demo']]);
    const enCurso = firmar('jose', r2.id).then((r) => r);
    await esperarBloqueo(db);
    await otra.query('COMMIT');
    await otra.end();
    expect((await enCurso).body.codigo).toBe('DOCUMENTO_NO_VIGENTE');
    expect([(await cuenta()).firmas, almacen.cuantos()]).toEqual([antes, archivos]);
  });

  it('una versión nueva solo se vuelve a pedir si lo exige, y al cambiar de tipo de persona se pide el suyo', async () => {
    await nuevaVersion('residente', 'Reglamento tres');
    expect((await pendientes('maria')).map((p: unknown[]) => p[0])).toEqual(['aviso_privacidad']); // firmó la 1
    expect(await pendientes('jose')).toContainEqual(['reglamento', 3, false]); // nunca ha firmado
    const r4 = await nuevaVersion('residente', 'Reglamento cuatro', true);
    expect(await pendientes('maria')).toContainEqual(['reglamento', 4, true]);
    expect((await estado('maria')).firmas[0]).toMatchObject({ version: 1, alCorriente: false });
    expect((await firmar('maria', r4.id)).body.firmas.map((f: { version: number; alCorriente: boolean }) => [f.version, f.alCorriente])).toEqual([[4, true], [1, false]]);
    // Las dos siguen ahí y se pueden abrir.
    for (const f of (await estado('maria')).firmas) expect((await binario(e.api('super.norte').get(`${V}/documentos/${f.documentoId}/archivo`))).status).toBe(200);

    const prov = await nuevaVersion('proveedor', 'Reglamento de proveedores');
    await e.api('admin.demo').post(`${ruta('maria')}/tipo`, { tipo: 'proveedor', motivo: 'prueba' });
    expect(await pendientes('maria')).toContainEqual(['reglamento', 1, false]);
    expect((await firmar('maria', r4.id)).body.codigo).toBe('DOCUMENTO_NO_APLICA');
    expect((await firmar('maria', prov.id)).status).toBe(201);
    expect((await firmar('pedro', prov.id)).body.codigo).toBe('DOCUMENTO_NO_APLICA');
    expect((await pendientes('luis')).map((p: unknown[]) => p[0])).toEqual(['aviso_privacidad']); // no hay reglamento de escolares publicado
  });

  it('sin casa registrada el domicilio se imprime vacío y lo demás igual', async () => {
    await db.query('UPDATE titulares SET unidad_id = NULL WHERE id = $1', [e.ids.titulares.jardines]);
    const r = await firmar('jardines', (await vigente('proveedor')).id);
    const firma = r.body.firmas[0];
    const [f] = (await db.query('SELECT impreso FROM firmas_titular WHERE id = $1', [firma.id])).rows;
    expect(f.impreso).toMatchObject({ nombre: 'Jardines Demo', domicilio: '', atendio: 'caja.norte' });
    const texto = textoDibujado((await binario(e.api('super.norte').get(`${V}/documentos/${firma.documentoId}/archivo`))).body);
    expect([texto.includes('Jardines Demo'), texto.includes('Demo Norte')]).toEqual([true, false]);
  });

  it('firma en papel: primero se imprime; lo que se sube queda ligado a esa versión, cuenta como firmado, se distingue y no lo abre el cajero', async () => {
    const r5 = await nuevaVersion('residente', 'Reglamento cinco');
    const foto = await sharp({ create: { width: 900, height: 1200, channels: 3, background: '#eeeeee' } }).jpeg().toBuffer();
    expect(await pendientes('jose')).toContainEqual(['reglamento', 5, false]);
    const sinImprimir = await enPapel('jose', r5.id, [['fotos', foto, 'IMG_1.jpg']]);
    expect([sinImprimir.status, sinImprimir.body.codigo, sinImprimir.body.mensaje]).toEqual([409, 'SIN_IMPRIMIR', 'Primero imprímelo.']);
    const hoja = await binario(imprimir('jose', r5.id) as Peticion);
    expect([hoja.status, hoja.headers['content-type'], hoja.body.equals(r5.pdf)]).toEqual([200, 'application/pdf', true]);
    expect((await estado('jose')).firmasPendientes.find((p: { clase: string }) => p.clase === 'reglamento').impreso).toEqual({ documentoFirmaId: r5.id, version: 5, en: expect.any(String), por: { id: e.ids.usuarios['caja.norte'], nombre: 'caja.norte' }, vale: true });
    const antes = await cuenta();
    const vacio = await enPapel('jose', r5.id, []);
    expect([vacio.status, vacio.body.codigo]).toEqual([400, 'ARCHIVO_REQUERIDO']);
    for (const [codigo, archivo] of [['PDF_INVALIDO', ['archivo', Buffer.from('<html>'), 'a.pdf']], ['FOTO_INVALIDA', ['fotos', Buffer.from('x'), 'a.jpg']]] as [string, [string, Buffer, string]][]) expect((await enPapel('jose', r5.id, [archivo])).body.codigo).toBe(codigo);
    expect(await cuenta()).toEqual(antes);

    const r = await enPapel('jose', r5.id, [['fotos', foto, 'IMG_1.jpg'], ['fotos', foto, 'IMG_2.jpg']]);
    expect([r.status, r.body.firmas]).toEqual([201, [expect.objectContaining({ clase: 'reglamento', version: 5, medio: 'papel', paginas: 2, atendio: { id: e.ids.usuarios['caja.norte'], nombre: 'caja.norte' }, alCorriente: true })]]);
    expect(await pendientes('jose')).toEqual([['aviso_privacidad', 1, false]]);
    const { id, documentoId } = r.body.firmas[0];
    const abierto = await binario(e.api('super.norte').get(`${V}/documentos/${documentoId}/archivo`));
    expect([(await binario(e.api('caja.norte').get(`${V}/documentos/${documentoId}/archivo`))).status, abierto.status]).toEqual([403, 200]);
    const [f] = (await db.query('SELECT trazo, impreso, medio, paginas_mostradas, huella_original, huella_firmado FROM firmas_titular WHERE id = $1', [id])).rows;
    expect(f).toEqual({ trazo: null, impreso: null, medio: 'papel', paginas_mostradas: null, huella_original: sha(r5.pdf), huella_firmado: sha(abierto.body) });
    expect((await enPapel('jose', r5.id, [['fotos', foto, 'IMG_1.jpg'], ['fotos', foto, 'IMG_2.jpg']])).status).toBe(201); // el reintento
    expect((await enPapel('jose', r5.id, [['fotos', foto, 'IMG_1.jpg']])).body.codigo).toBe('YA_FIRMADO');
    expect((await firmar('jose', r5.id)).body.codigo).toBe('YA_FIRMADO');
    const frases = (await e.api('super.norte').get(`${ruta('jose')}/historial?tipo=documentos`)).body.items.map((m: { frase: string }) => m.frase);
    expect(frases).toEqual(['Documento abierto: reglamento firmado', 'Documento firmado en papel: reglamento', 'Documento impreso para firmar: reglamento']);
  });

  it('el firmado en papel lo reemplazan supervisor y administrador, y el anterior se conserva; el de pantalla no se reemplaza; ninguno se elimina', async () => {
    const v = await vigente('residente');
    const buena: [string, Buffer, string][] = [['fotos', await sharp({ create: { width: 800, height: 1100, channels: 3, background: '#dddddd' } }).jpeg().toBuffer(), 'b.jpg']];
    const mala = (await estado('jose')).firmas[0];
    expect((await enPapel('jose', v.id, buena, 'caja.norte', { reemplaza: mala.documentoId })).body.codigo).toBe('SIN_PERMISO');
    const r = await enPapel('jose', v.id, buena, 'super.norte', { reemplaza: mala.documentoId });
    expect([r.status, r.body.codigo, r.body.firmas?.length]).toEqual([201, undefined, 1]);
    const nueva = r.body.firmas[0];
    expect(nueva).toMatchObject({ version: 5, medio: 'papel', paginas: 1, atendio: { nombre: 'super.norte' }, alCorriente: true });
    const filas = (await db.query('SELECT f.id, f.reemplaza_a, d.estado, d.objeto_borrado_en FROM firmas_titular f JOIN documentos_titular d ON d.id = f.documento_id WHERE f.titular_id = $1 ORDER BY f.creado_en', [e.ids.titulares.jose])).rows;
    expect(filas).toEqual([{ id: mala.id, reemplaza_a: null, estado: 'reemplazado', objeto_borrado_en: null }, { id: nueva.id, reemplaza_a: mala.id, estado: 'activo', objeto_borrado_en: null }]);
    expect((await enPapel('jose', v.id, [['archivo', await original(1), 'a.pdf']], 'super.norte', { reemplaza: mala.documentoId })).body.codigo).toBe('DOCUMENTO_CAMBIO'); // ya se había reemplazado
    expect((await e.api('admin.demo').delete(`${V}/documentos/${nueva.documentoId}`).send({ motivo: 'x' })).body.codigo).toBe('DOCUMENTO_FIRMADO');
    // En pantalla.
    await firmar('ana', v.id);
    const enPantalla = (await estado('ana')).firmas.find((f: { version: number }) => f.version === 5);
    expect((await enPapel('ana', v.id, buena, 'admin.demo', { reemplaza: enPantalla.documentoId })).body.codigo).toBe('DOCUMENTO_FIRMADO');
  });

  it('proveedor y escolar también firman en papel; especial y visita no', async () => {
    const v = await vigente('proveedor');
    const luis = await nuevaVersion('escolar', 'Reglamento escolar');
    const papel: [string, Buffer, string][] = [['archivo', await original(1, 'Hoja escaneada'), 'a.pdf']];
    expect((await imprimir('luis', luis.id)).status).toBe(200);
    expect((await enPapel('luis', luis.id, papel)).body.firmas[0]).toMatchObject({ tipoPersona: 'escolar', medio: 'papel', paginas: null });
    for (const r of [await imprimir('luis', v.id), await imprimir('pedro', v.id), await enPapel('pedro', v.id, papel)]) expect([r.status, r.body.codigo]).toEqual([422, 'DOCUMENTO_NO_APLICA']);
  });

  it('en papel con una versión que ya no es la vigente: se acepta si la nueva no exige firmar otra vez; si la exige, 409', async () => {
    const impresa = await vigente('residente');
    const papel: [string, Buffer, string][] = [['archivo', await original(1, 'Hoja escaneada'), 'a.pdf']];
    await db.query("UPDATE titulares SET tipo = 'residente', tenencia = 'propietario', unidad_id = (SELECT unidad_id FROM titulares WHERE id = $2) WHERE id = $1", [e.ids.titulares.luis, e.ids.titulares.ana]);
    await imprimir('luis', impresa.id);
    await nuevaVersion('residente', 'Reglamento seis');
    const r = await enPapel('luis', impresa.id, papel);
    expect([r.status, r.body.firmas?.[0]]).toEqual([201, expect.objectContaining({ tipoPersona: 'residente', version: impresa.version, medio: 'papel', alCorriente: true })]);
    expect(await pendientes('luis')).toEqual([['aviso_privacidad', 1, false]]);
    const seis = await vigente('residente');
    await imprimir('luis', seis.id);
    const siete = await nuevaVersion('residente', 'Reglamento siete', true);
    const otroPapel: [string, Buffer, string][] = [['archivo', await original(1, 'Otra hoja'), 'a.pdf']];
    const tarde = await enPapel('luis', seis.id, otroPapel);
    expect([tarde.status, tarde.body.codigo, tarde.body.mensaje, tarde.body.detalles]).toEqual([409, 'DOCUMENTO_NO_VIGENTE', 'Hay una versión nueva. Imprímela otra vez.', { vigenteId: siete.id }]);
    expect(await pendientes('luis')).toContainEqual(['reglamento', 7, true]);
    expect((await estado('luis')).firmasPendientes.find((p: { clase: string }) => p.clase === 'reglamento').impreso).toMatchObject({ version: 6, vale: false });
    expect((await imprimir('luis', seis.id)).body.codigo).toBe('DOCUMENTO_NO_VIGENTE');
    // Un borrador nunca se imprimió para firmar.
    const borrador = (await subir(reglamento('residente'), await original(2, 'Reglamento ocho'))).body;
    expect((await enPapel('luis', borrador.id, papel)).status).toBe(404);
  });

  it('de otra privada no se firma, y un titular de baja tampoco', async () => {
    const v = await vigente('residente');
    const papel: [string, Buffer, string][] = [['archivo', await original(1), 'a.pdf']];
    for (const r of [await firmar('jose', v.id, {}, 'caja.sur'), await enPapel('jose', v.id, papel, 'caja.sur'), await imprimir('jose', v.id, 'caja.sur')]) expect(r.status).toBe(404);
    await db.query("UPDATE titulares SET estado = 'baja' WHERE id = $1", [e.ids.titulares.jose]);
    for (const r of [await firmar('jose', v.id), await enPapel('jose', v.id, papel), await imprimir('jose', v.id)]) expect(r.body.codigo).toBe('TITULAR_EN_BAJA');
    expect((await estado('jose')).firmasPendientes).toEqual([]);
  });

  it('si el original del almacén no es el que se publicó, no se firma', async () => {
    const v = await vigente('residente');
    const [{ clave }] = (await db.query('SELECT clave FROM documentos_firma WHERE id = $1', [v.id])).rows;
    await almacen.guardar(clave, await original(2, 'Otro texto'));
    const antes = await cuenta();
    const r = await firmar('ana', v.id);
    expect([r.status, r.body.codigo]).toEqual([503, 'ALMACEN_NO_DISPONIBLE']);
    expect(await cuenta()).toEqual(antes);
  });

  it('el log no lleva nombres, archivos ni trazos', () => {
    expect(logs.length).toBeGreaterThan(0);
    expect(logs.join('\n')).not.toMatch(/Zoë|Núñez|Ana Prueba|Fulano|\.pdf|\.jpg|lineas/i);
  });
});

describe('sin el almacén (spec 045)', () => {
  it('firmar y administrar documentos están apagados', async () => {
    const e = await escenarioHttp(['admin.demo']);
    try {
      const id = '00000000-0000-4000-8000-000000000001';
      const titular = `${V}/titulares/${e.ids.titulares.ana}`;
      for (const r of [
        await e.api('admin.demo').enviarArchivo(D, Buffer.from('x'), 'a.pdf'), await e.api('admin.demo').get(`${D}/${id}/archivo`), await e.api('admin.demo').post(`${D}/${id}/publicar`, { exigeFirmarOtraVez: false }),
        await e.api('admin.demo').post(`${titular}/firmas`, { documentoFirmaId: id, paginasMostradas: 1, trazo: TRAZO }), await e.api('admin.demo').enviarArchivo(`${titular}/firmas/papel`, Buffer.from('x'), 'a.pdf'),
      ]) expect([r.status, r.body.codigo]).toEqual([409, 'DOCUMENTOS_APAGADOS']);
      expect((await e.api('admin.demo').get(`${titular}/documentos`)).body).toMatchObject({ habilitado: false, firmas: [], firmasPendientes: [] });
    } finally {
      await e.cerrar();
    }
  });
});
