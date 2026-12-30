import { Logger } from '@nestjs/common';
import { request as pedir, type ClientRequest, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import PDFDocument from 'pdfkit';
import { Client } from 'pg';
import sharp from 'sharp';
import request from 'supertest';
import { ALMACEN_ARCHIVOS, AlmacenMemoria, ErrorAlmacen } from '../src/comun/almacen-archivos';
import { DocumentosService } from '../src/modulos/documentos/documentos.service';
import { CupoSubidas, RecepcionDocumentos } from '../src/modulos/documentos/recepcion';
import { entrar, escenarioHttp, ORIGEN } from './arnes';

/** Spec 045 (G1 y G2): los archivos del titular. Todo se genera aquí: ni fotos ni PDF reales, y el almacén es el de memoria. */
const V = '/api/v1';
const MARCA = 'CamaraFicticia';
type Archivo = [campo: 'archivo' | 'fotos', datos: Buffer, nombre: string];

const pdfDe = (opciones: PDFKit.PDFDocumentOptions = {}): Promise<Buffer> =>
  new Promise((listo) => {
    const doc = new PDFDocument(opciones);
    const partes: Buffer[] = [];
    doc.on('data', (p: Buffer) => partes.push(p));
    doc.on('end', () => listo(Buffer.concat(partes)));
    doc.text('Documento ficticio de prueba');
    doc.end();
  });
/** Una foto ficticia con cámara, ubicación y girada, como la de un celular. */
const foto = (ancho = 1200, alto = 800, color = '#3366aa'): Promise<Buffer> =>
  sharp({ create: { width: ancho, height: alto, channels: 3, background: color } })
    .withExif({ IFD0: { Make: MARCA }, IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '25/1 32/1 0/1' } })
    .withMetadata({ orientation: 6 })
    .jpeg()
    .toBuffer();

describe('documentos del titular (spec 045)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  let almacen: AlmacenMemoria;
  let puerto: number;
  let pdf: Buffer;
  const cookies: Record<string, string> = {};
  const logs: string[] = [];
  beforeAll(async () => {
    process.env.DOCUMENTOS_ALMACEN = 'memoria';
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte', 'caja.sur']);
    delete process.env.DOCUMENTOS_ALMACEN;
    for (const u of ['caja.norte', 'super.norte']) cookies[u] = (await entrar(e.app, u)).cookie as string;
    almacen = e.app.get(ALMACEN_ARCHIVOS);
    await e.app.listen(0);
    puerto = (e.app.getHttpServer().address() as AddressInfo).port;
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
    pdf = await pdfDe();
    await db.query("UPDATE titulares SET tenencia = 'inquilino' WHERE id = $1", [e.ids.titulares.jose]);
    for (const nivel of ['log', 'warn', 'error', 'debug'] as const) jest.spyOn(Logger.prototype, nivel).mockImplementation((...x: unknown[]) => void logs.push(x.map(String).join(' ')));
  });
  afterAll(async () => {
    jest.restoreAllMocks();
    await db.end();
    await e.cerrar();
  });

  const ruta = (titular: string) => `${V}/titulares/${e.ids.titulares[titular]}/documentos`;
  const subir = (u: string, titular: string, clase: string, archivos: Archivo[], extra: Record<string, string> = {}) => {
    let r = e.api(u).post(ruta(titular)).unset('Content-Type').field('clase', clase);
    for (const [k, v] of Object.entries(extra)) r = r.field(k, v);
    for (const [campo, datos, nombre] of archivos) r = r.attach(campo, datos, nombre);
    return r;
  };
  const binario = (u: string, id: string) => e.api(u).get(`${V}/documentos/${id}/archivo`).buffer(true).parse((res, cb) => {
    const partes: Buffer[] = [];
    res.on('data', (p: Buffer) => partes.push(p));
    res.on('end', () => cb(null, Buffer.concat(partes)));
  });
  const lista = async (titular: string, u = 'caja.norte') => (await e.api(u).get(ruta(titular))).body;
  const deClase = async (titular: string, clase: string) => (await lista(titular)).documentos.find((d: { clase: string }) => d.clase === clase);
  const bitacora = async (id: string) => (await db.query("SELECT accion, usuario_id, despues, motivo FROM bitacora WHERE entidad = 'documento' AND entidad_id = $1 ORDER BY id", [id])).rows;
  const filas = async () => (await db.query('SELECT estado, count(*)::int AS n FROM documentos_titular GROUP BY 1 ORDER BY 1')).rows;

  it('la caja sube un PDF, ve que ya está y lo que falta, pero no lo abre; supervisor y administrador sí, y queda registrado', async () => {
    expect(await lista('maria')).toEqual({ habilitado: true, acepta: ['ine', 'comprobante_domicilio', 'adicional'], requeridos: ['ine', 'comprobante_domicilio'], faltan: ['ine', 'comprobante_domicilio'], documentos: [], firmas: [], firmasPendientes: expect.any(Array), enlaceFirma: null });
    const r = await subir('caja.norte', 'maria', 'ine', [['archivo', pdf, 'INE de Maria Ejemplo.pdf']]);
    expect([r.status, r.body.faltan, r.body.documentos]).toEqual([201, ['comprobante_domicilio'], [
      { id: expect.any(String), clase: 'ine', descripcion: null, origen: 'pdf', paginas: null, bytes: pdf.length, subidoEn: expect.any(String), subidoPor: { id: e.ids.usuarios['caja.norte'], nombre: 'caja.norte' }, enSuCelular: false },
    ]]);
    const id = r.body.documentos[0].id;
    const no = await binario('caja.norte', id);
    expect(no.status).toBe(403);
    expect((await bitacora(id)).map((b) => b.accion)).toEqual(['adjuntar']);
    for (const u of ['super.norte', 'admin.demo']) {
      const a = await binario(u, id);
      expect([a.status, a.headers['content-type'], a.headers['x-content-type-options'], a.headers['cache-control'], a.headers['content-disposition'], a.headers['content-length']])
        .toEqual([200, 'application/pdf', 'nosniff', 'private, no-store', 'inline; filename="documento.pdf"', String(pdf.length)]);
      expect(a.body.equals(pdf)).toBe(true);
    }
    expect((await bitacora(id)).map((b) => [b.accion, b.usuario_id])).toEqual([['adjuntar', e.ids.usuarios['caja.norte']], ['abrir', e.ids.usuarios['super.norte']], ['abrir', e.ids.usuarios['admin.demo']]]);
    const historial = (await e.api('super.norte').get(`${V}/titulares/${e.ids.titulares.maria}/historial?tipo=documentos`)).body.items.map((m: { frase: string }) => m.frase);
    expect(historial).toEqual(['Documento abierto: INE', 'Documento abierto: INE', 'Documento adjuntado: INE']);
    // La clave del objeto no dice de quién es, ni la base guarda el nombre del archivo.
    const [fila] = (await db.query('SELECT * FROM documentos_titular WHERE id = $1', [id])).rows;
    expect(fila.clave).toMatch(/^[0-9a-f-]{36}\/[0-9a-f-]{36}\/[0-9a-f-]{36}\.pdf$/);
    expect(JSON.stringify(fila)).not.toMatch(/Maria|Ejemplo/i);
  });

  it('otra privada no los ve, no los abre ni los sube', async () => {
    // Se rechaza antes de leer el archivo: el cuerpo ni siquiera es un formulario válido.
    const sinLeer = await e.api('caja.sur').post(ruta('maria')).set('Content-Type', 'multipart/form-data; boundary=x').send('esto no se lee' as never);
    expect(sinLeer.status).toBe(404);
    const { id } = await deClase('maria', 'ine');
    expect((await e.api('caja.sur').get(ruta('maria'))).status).toBe(404);
    expect((await subir('caja.sur', 'maria', 'comprobante_domicilio', [['archivo', pdf, 'x.pdf']])).status).toBe(404);
    await e.api('admin.demo').put(`${V}/sesion/privada`, { privadaId: e.ids.privadas.sur });
    try {
      expect((await binario('admin.demo', id)).status).toBe(404);
      expect((await e.api('admin.demo').delete(`${V}/documentos/${id}`).send({ motivo: 'x' })).status).toBe(404);
    } finally {
      await e.api('admin.demo').put(`${V}/sesion/privada`, { privadaId: e.ids.privadas.norte });
    }
  });

  it('repetir la misma subida no la duplica; reemplazar es de supervisor y administrador, y dice cuál reemplaza', async () => {
    const antes = await deClase('maria', 'ine');
    const otro = await pdfDe({ size: 'A5' });
    const igual = await subir('caja.norte', 'maria', 'ine', [['archivo', pdf, 'x.pdf']]);
    expect([igual.status, igual.body.documentos.map((d: { id: string }) => d.id)]).toEqual([201, [antes.id]]);
    const yaHay = await subir('super.norte', 'maria', 'ine', [['archivo', otro, 'x.pdf']]);
    expect([yaHay.status, yaHay.body.codigo, yaHay.body.detalles]).toEqual([409, 'DOCUMENTO_YA_EXISTE', { documentoId: antes.id }]);
    expect((await subir('caja.norte', 'maria', 'ine', [['archivo', otro, 'x.pdf']], { reemplaza: antes.id })).body.codigo).toBe('SIN_PERMISO');
    const r = await subir('super.norte', 'maria', 'ine', [['archivo', otro, 'x.pdf']], { reemplaza: antes.id });
    const nuevo = r.body.documentos[0];
    expect([r.status, r.body.documentos.length, nuevo.id !== antes.id]).toEqual([201, 1, true]);
    expect((await binario('super.norte', antes.id)).status).toBe(404);
    expect((await bitacora(nuevo.id)).map((b) => [b.accion, b.despues.reemplazaA])).toEqual([['reemplazar', antes.id]]);
    // Dos a la vez del mismo: queda uno.
    const dos = await Promise.all([subir('caja.norte', 'maria', 'comprobante_domicilio', [['archivo', pdf, 'a.pdf']]), subir('caja.norte', 'maria', 'comprobante_domicilio', [['archivo', pdf, 'a.pdf']])]);
    expect(dos.map((x) => x.status)).toEqual([201, 201]);
    expect(await lista('maria')).toMatchObject({ faltan: [], documentos: [expect.anything(), expect.anything()] });
  });

  it('las fotos quedan en un PDF, derechas, reducidas y sin cámara ni ubicación', async () => {
    const original = await foto(3000, 2000);
    expect([original.toString('latin1').includes(MARCA), (await sharp(original).metadata()).orientation]).toEqual([true, 6]);
    const png = await sharp({ create: { width: 500, height: 700, channels: 4, background: '#11223380' } }).png().toBuffer();
    const guardar = jest.spyOn(almacen, 'guardar');
    const r = await subir('caja.norte', 'jose', 'contrato_arrendamiento', [['fotos', original, 'IMG_1.jpg'], ['fotos', png, 'IMG_2.png']]);
    const doc = r.body.documentos?.find((d: { clase: string }) => d.clase === 'contrato_arrendamiento');
    expect([r.status, r.body.codigo, doc?.origen, doc?.paginas]).toEqual([201, undefined, 'fotos', 2]);
    const guardado = guardar.mock.calls[0][1];
    guardar.mockRestore();
    const texto = guardado.toString('latin1');
    expect(texto.slice(0, 5)).toBe('%PDF-');
    expect(texto).not.toMatch(new RegExp(`${MARCA}|Exif|GPS|IMG_1`));
    // 3000 × 2000 con orientación 6 es vertical: 1333 × 2000 ya derecha.
    expect([...texto.matchAll(/\/Width (\d+)\s*\/Height (\d+)/g)].map((m) => [Number(m[1]), Number(m[2])])).toEqual([[1333, 2000], [500, 700]]);
    expect((await binario('super.norte', doc.id)).body.equals(guardado)).toBe(true);
  });

  it('rechaza lo que no es, con su código, y no guarda nada', async () => {
    const antes = [await filas(), almacen.cuantos()];
    const casos: [string, Archivo[], Record<string, string>?][] = [
      ['PDF_INVALIDO', [['archivo', Buffer.from('<html><script>1</script></html>'), 'ine.pdf']]],
      ['PDF_CON_CONTRASENA', [['archivo', await pdfDe({ userPassword: 'secreta' }), 'ine.pdf']]],
      ['ARCHIVO_DEMASIADO_GRANDE', [['archivo', Buffer.concat([pdf, Buffer.alloc(10 * 1024 * 1024)]), 'ine.pdf']]],
      ['FOTO_INVALIDA', [['fotos', await foto(), 'a.jpg'], ['fotos', Buffer.from('no es una foto'), 'b.jpg']]],
      ['FOTO_INVALIDA', [['fotos', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>'), 'a.svg']]],
      // Progresivo de 9 MP: pequeño como archivo, enorme al abrirlo.
      ['FOTO_INVALIDA', [['fotos', await sharp({ create: { width: 3500, height: 2600, channels: 3, background: '#808080' } }).jpeg({ progressive: true }).toBuffer(), 'a.jpg']]],
      ['FOTO_INVALIDA', [['fotos', await sharp({ create: { width: 3500, height: 2600, channels: 3, background: '#808080' } }).png({ progressive: true }).toBuffer(), 'a.png']]],
      ['FOTO_INVALIDA', [['fotos', await sharp({ create: { width: 6000, height: 4100, channels: 3, background: '#808080' } }).png().toBuffer(), 'a.png']]],
      ['FOTO_INVALIDA', [['fotos', await sharp({ create: { width: 6000, height: 4100, channels: 3, background: '#808080' } }).webp().toBuffer(), 'a.webp']]],
      ['DEMASIADAS_FOTOS', Array.from({ length: 21 }, (): Archivo => ['fotos', Buffer.from('x'), 'a.jpg'])],
      ['ARCHIVO_REQUERIDO', []],
      ['ARCHIVO_REQUERIDO', [['archivo', pdf, 'a.pdf'], ['fotos', await foto(), 'b.jpg']]],
    ];
    const codigos: unknown[] = [];
    for (const [, archivos, extra] of casos) codigos.push((await subir('caja.norte', 'ana', 'ine', archivos, extra)).body.codigo);
    expect(codigos).toEqual(casos.map(([c]) => c));
    expect((await subir('caja.norte', 'ana', 'ine', [['fotos', await foto(), 'a.jpg'], ['fotos', Buffer.from('x'), 'b.jpg']])).body.detalles).toEqual({ foto: 2 });
    expect((await subir('caja.norte', 'ana', 'pasaporte', [['archivo', pdf, 'a.pdf']])).status).toBe(400);
    for (const [t, clase] of [['jardines', 'ine'], ['luis', 'ine'], ['maria', 'contrato_arrendamiento']]) expect((await subir('caja.norte', t, clase, [['archivo', pdf, 'a.pdf']])).body.codigo).toBe('DOCUMENTO_NO_APLICA');
    expect([await filas(), almacen.cuantos()]).toEqual(antes);
  });

  it('si el almacén falla, no queda como subido y se puede volver a intentar; si falla al abrir, la apertura ya está registrada', async () => {
    const falla = () => Promise.reject(new ErrorAlmacen('guardar', 'HTTP 500'));
    jest.spyOn(almacen, 'guardar').mockImplementationOnce(falla);
    const r = await subir('caja.norte', 'ana', 'ine', [['archivo', pdf, 'a.pdf']]);
    expect([r.status, r.body.codigo]).toEqual([503, 'ALMACEN_NO_DISPONIBLE']);
    expect((await lista('ana')).faltan).toContain('ine');
    expect((await subir('caja.norte', 'ana', 'ine', [['archivo', pdf, 'a.pdf']])).status).toBe(201);
    const { id } = await deClase('ana', 'ine');
    jest.spyOn(almacen, 'abrir').mockImplementationOnce(() => Promise.reject(new ErrorAlmacen('abrir', 'tiempo')));
    expect((await e.api('super.norte').get(`${V}/documentos/${id}/archivo`)).body.codigo).toBe('ALMACEN_NO_DISPONIBLE');
    expect((await bitacora(id)).map((b) => b.accion)).toEqual(['adjuntar', 'abrir']);
  });

  it('si la base confirmó pero se perdió su respuesta, el archivo vigente no se borra y la subida cuenta como hecha', async () => {
    const servicio = e.app.get(DocumentosService) as unknown as { tramo: (s: unknown, fn: () => Promise<unknown>) => Promise<unknown> };
    const original = servicio.tramo.bind(servicio);
    const borrar = jest.spyOn(almacen, 'borrar');
    let vez = 0;
    // El tercer tramo de una subida (titular, fila pendiente, activar) confirma y luego «se cae la conexión».
    const espia = jest.spyOn(servicio, 'tramo').mockImplementation(async (s, fn) => {
      const r = await original(s, fn);
      if (++vez === 3) throw new Error('Connection terminated unexpectedly');
      return r;
    });
    const r = await subir('caja.norte', 'jose', 'comprobante_domicilio', [['archivo', pdf, 'a.pdf']]);
    espia.mockRestore();
    const doc = r.body.documentos?.find((d: { clase: string }) => d.clase === 'comprobante_domicilio');
    expect([r.status, doc !== undefined, borrar.mock.calls.length]).toEqual([201, true, 0]);
    borrar.mockRestore();
    expect((await binario('super.norte', doc.id)).body.equals(pdf)).toBe(true);
  });

  it('la apertura se registra antes de entregar: ya está aunque el cliente corte a la mitad', async () => {
    const grande = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(9 * 1024 * 1024, 'a'), Buffer.from('\n%%EOF\n')]);
    await subir('caja.norte', 'ana', 'comprobante_domicilio', [['archivo', grande, 'a.pdf']]);
    const { id } = await deClase('ana', 'comprobante_domicilio');
    await new Promise<void>((listo, mal) => {
      const r = pedir({ port: puerto, path: `${V}/documentos/${id}/archivo`, headers: { cookie: cookies['super.norte'] } }, (res: IncomingMessage) => {
        res.once('data', () => {
          bitacora(id).then((b) => {
            expect(b.map((y) => y.accion)).toEqual(['adjuntar', 'abrir']);
            r.destroy();
            listo();
          }).catch(mal);
        });
        res.on('error', () => undefined);
      });
      r.on('error', () => undefined);
      r.end();
    });
    expect((await e.api('super.norte').get('/api/health')).status).toBe(200);
  });

  it('tres subidas lentas no ocupan conexiones de la base; la cuarta espera su turno y, al cortarse, se liberan', async () => {
    // Se mira por dentro en lugar de sondear con otra subida: esa también ocupa un lugar y le puede quitar el suyo a una de las lentas.
    const cupo = jest.spyOn(CupoSubidas.prototype, 'intercept');
    const recibiendo = jest.spyOn(RecepcionDocumentos.prototype, '_handleFile');
    const enCurso = () => (cupo.mock.contexts[0] as unknown as { enCurso: number }).enCurso;
    const hasta = async (listo: () => boolean | Promise<boolean>) => {
      for (let i = 0; i < 200 && !(await listo()); i++) await new Promise((r) => setTimeout(r, 50));
    };
    const abiertas: ClientRequest[] = [];
    const lenta = () => {
      const r = pedir({ method: 'POST', port: puerto, path: ruta('jose'), headers: { cookie: cookies['caja.norte'], origin: ORIGEN, 'content-type': 'multipart/form-data; boundary=lim' } });
      r.on('error', () => undefined);
      r.write('--lim\r\nContent-Disposition: form-data; name="clase"\r\n\r\nine\r\n--lim\r\nContent-Disposition: form-data; name="archivo"; filename="a.pdf"\r\nContent-Type: application/pdf\r\n\r\n%PDF-1.7 ');
      abiertas.push(r);
    };
    for (let i = 0; i < 3; i++) lenta();
    // Las tres ya pasaron su consulta y están recibiendo el archivo, que no termina de llegar.
    await hasta(() => recibiendo.mock.calls.length === 3);
    expect([recibiendo.mock.calls.length, enCurso()]).toEqual([3, 3]);
    const cuarta = await subir('caja.norte', 'jose', 'ine', []);
    expect([cuarta.status, cuarta.body.codigo]).toEqual([429, 'SUBIDAS_OCUPADAS']);
    // Antes de recibir el archivo, cada una hace una consulta breve: se espera a que acabe. Si alguna retuviera su conexión, nunca bajaría a cero.
    const ocupadas = async () => (await db.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND usename = 'keyloop_app' AND state <> 'idle'")).rows[0].n as number;
    await hasta(async () => (await ocupadas()) === 0);
    expect(await ocupadas()).toBe(0);
    expect((await Promise.all(Array.from({ length: 12 }, () => lista('jose')))).every((x) => x.habilitado)).toBe(true);
    for (const r of abiertas) r.destroy();
    await hasta(() => enCurso() === 0);
    expect(enCurso()).toBe(0);
    cupo.mockRestore();
    recibiendo.mockRestore();
    const bien = await subir('caja.norte', 'jose', 'ine', [['archivo', pdf, 'a.pdf']]);
    expect(bien.status).toBe(201);
    // Las tres a la vez vuelven a caber.
    const tres = await Promise.all(['a', 'b', 'c'].map(() => subir('caja.norte', 'jose', 'ine', [['archivo', pdf, 'a.pdf']])));
    expect(tres.map((r) => r.status)).toEqual([201, 201, 201]);
  });

  it('eliminar es del administrador y con motivo; deja de abrirse y vuelve a faltar', async () => {
    const { id } = await deClase('jose', 'ine');
    const eliminar = (u: string, cuerpo: object) => e.api(u).delete(`${V}/documentos/${id}`).send(cuerpo);
    for (const u of ['caja.norte', 'super.norte']) expect((await eliminar(u, { motivo: 'x' })).body.codigo).toBe('SIN_PERMISO');
    expect((await eliminar('admin.demo', { motivo: ' ' })).body.codigo).toBe('MOTIVO_REQUERIDO');
    const r = await eliminar('admin.demo', { motivo: 'Era de otra persona' });
    expect([r.status, r.body.faltan.includes('ine')]).toEqual([200, true]);
    expect((await binario('admin.demo', id)).status).toBe(404);
    expect((await eliminar('admin.demo', { motivo: 'otra vez' })).status).toBe(404);
    expect((await bitacora(id)).at(-1)).toMatchObject({ accion: 'eliminar', motivo: 'Era de otra persona' });
  });

  it('a un titular dado de baja no se le sube, pero lo que hay se puede consultar', async () => {
    await db.query("UPDATE titulares SET estado = 'baja' WHERE id = $1", [e.ids.titulares.maria]);
    expect((await subir('caja.norte', 'maria', 'ine', [['archivo', pdf, 'a.pdf']])).body.codigo).toBe('TITULAR_EN_BAJA');
    expect((await binario('super.norte', (await deClase('maria', 'ine')).id)).status).toBe(200);
  });

  it('el log no lleva nombres, contenido ni claves de archivos', () => {
    expect(logs.length).toBeGreaterThan(0); // los dos fallos del almacén sí se registran
    expect(logs.join('\n')).not.toMatch(/Maria|María|Ejemplo|\.pdf|\.jpg|%PDF|IMG_|INE de/i);
  });
});

describe('sin las variables del almacén (spec 045)', () => {
  it('la función queda apagada: la lista lo dice y lo demás responde 409', async () => {
    const e = await escenarioHttp(['admin.demo']);
    try {
      const ruta = `${V}/titulares/${e.ids.titulares.maria}/documentos`;
      expect((await e.api('admin.demo').get(ruta)).body).toEqual({ habilitado: false, acepta: [], requeridos: [], faltan: [], documentos: [], firmas: [], firmasPendientes: [], enlaceFirma: null });
      const id = '00000000-0000-4000-8000-000000000001';
      for (const r of [await e.api('admin.demo').enviarArchivo(ruta, Buffer.from('x'), 'a.pdf'), await e.api('admin.demo').get(`${V}/documentos/${id}/archivo`), await e.api('admin.demo').delete(`${V}/documentos/${id}`).send({ motivo: 'x' })]) {
        expect([r.status, r.body.codigo]).toEqual([409, 'DOCUMENTOS_APAGADOS']);
      }
      expect((await request(e.app.getHttpServer()).get(ruta)).status).toBe(401);
    } finally {
      await e.cerrar();
    }
  });
});
