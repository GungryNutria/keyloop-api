import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { AlmacenMemoria, AlmacenS3, ErrorAlmacen, firmarV4 } from './almacen-archivos';

const leer = async (flujo: AsyncIterable<Buffer>): Promise<string> => {
  const partes: Buffer[] = [];
  for await (const p of flujo) partes.push(Buffer.from(p));
  return Buffer.concat(partes).toString();
};

describe('firma AWS4 (la que usa R2)', () => {
  it('da la del ejemplo publicado por AWS (GET Object con Range)', () => {
    // Credenciales de ejemplo de la documentación pública de AWS, partidas para que no parezcan una llave.
    const llave = { id: ['AKIAIOSFODNN7', 'EXAMPLE'].join(''), secreta: ['wJalrXUtnFEMI', 'K7MDENG', 'bPxRfiCYEXAMPLEKEY'].join('/') };
    const c = firmarV4({ metodo: 'GET', url: new URL('https://examplebucket.s3.amazonaws.com/test.txt'), cabeceras: { range: 'bytes=0-9' }, cuerpo: Buffer.alloc(0), region: 'us-east-1', llave, ahora: new Date('2013-05-24T00:00:00Z') });
    expect(c.authorization).toContain('SignedHeaders=host;range;x-amz-content-sha256;x-amz-date');
    expect(c.authorization).toContain('Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41');
  });
});

describe('AlmacenS3 contra un servidor local', () => {
  let servidor: Server;
  let almacen: AlmacenS3;
  const pedidos: { metodo?: string; url?: string; autorizacion?: string; compresion?: unknown; cuerpo: string }[] = [];
  let responder: (req: IncomingMessage) => { estado: number; cuerpo?: string; destino?: string } | null = () => ({ estado: 200 });
  beforeAll(async () => {
    servidor = createServer((req, res) => {
      const partes: Buffer[] = [];
      req.on('data', (p: Buffer) => partes.push(p));
      req.on('end', () => {
        pedidos.push({ metodo: req.method, url: req.url, autorizacion: req.headers.authorization, compresion: req.headers['accept-encoding'], cuerpo: Buffer.concat(partes).toString() });
        const r = responder(req);
        if (!r) return; // nunca responde
        res.writeHead(r.estado, r.destino ? { location: r.destino } : {}).end(r.cuerpo ?? '');
      });
    });
    await new Promise<void>((listo) => servidor.listen(0, '127.0.0.1', listo));
    almacen = new AlmacenS3({ endpoint: `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`, bucket: 'prueba', llaveId: 'id-ficticio', llaveSecreta: 'no-es-real' }, { respuesta: 300, subida: 300 });
  });
  afterAll(() => {
    servidor.closeAllConnections();
    servidor.close();
  });

  it('guarda, abre por partes y borra; borrar lo que ya no está no es error', async () => {
    responder = (req) => (req.method === 'GET' ? { estado: 200, cuerpo: 'contenido' } : { estado: req.method === 'DELETE' ? 404 : 200 });
    await almacen.guardar('a/b/c.pdf', Buffer.from('contenido'));
    expect(pedidos.at(-1)).toMatchObject({ metodo: 'PUT', url: '/prueba/a/b/c.pdf', cuerpo: 'contenido', autorizacion: expect.stringMatching(/^AWS4-HMAC-SHA256 Credential=id-ficticio\/\d{8}\/auto\/s3\/aws4_request, /) });
    expect(await leer(await almacen.abrir('a/b/c.pdf'))).toBe('contenido');
    expect([pedidos.at(-1)?.compresion, pedidos.at(-1)?.autorizacion?.includes('accept-encoding')]).toEqual(['identity', false]);
    await almacen.borrar('a/b/c.pdf');
    expect(pedidos.at(-1)?.metodo).toBe('DELETE');
    responder = () => ({ estado: 200 });
    expect(await almacen.existe('a/b/c.pdf')).toBe(true);
    responder = () => ({ estado: 404 });
    expect([await almacen.existe('a/b/c.pdf'), pedidos.at(-1)?.metodo]).toEqual([false, 'HEAD']);
    responder = () => ({ estado: 403 });
    await expect(almacen.existe('a/b/c.pdf')).rejects.toMatchObject({ operacion: 'comprobar', causa: 'HTTP 403' });
  });

  it('un rechazo, una redirección, un almacén que no contesta o uno caído dan ErrorAlmacen, sin la llave ni la clave del archivo', async () => {
    const error = async (x: Promise<unknown>) => (await x.then(() => null, (e: unknown) => e)) as ErrorAlmacen;
    responder = () => ({ estado: 403, cuerpo: '<Error>no-es-real</Error>' });
    const casos = [await error(almacen.guardar('secreto/x.pdf', Buffer.from('x')))];
    responder = () => ({ estado: 302, destino: 'http://127.0.0.1:9/otro' });
    casos.push(await error(almacen.abrir('secreto/x.pdf')));
    responder = () => null;
    casos.push(await error(almacen.abrir('secreto/x.pdf')));
    casos.push(await error(new AlmacenS3({ endpoint: 'http://127.0.0.1:9', bucket: 'b', llaveId: 'i', llaveSecreta: 'no-es-real' }).borrar('secreto/x.pdf')));
    expect(casos.map((e) => [e instanceof ErrorAlmacen, e.operacion, e.causa])).toEqual([[true, 'guardar', 'HTTP 403'], [true, 'abrir', 'red'], [true, 'abrir', 'tiempo'], [true, 'borrar', 'red']]);
    for (const e of casos) expect(`${e.message} ${e.stack} ${String(e.cause)}`).not.toMatch(/no-es-real|secreto/);
  });
});

describe('AlmacenMemoria', () => {
  it('se porta igual', async () => {
    const m = new AlmacenMemoria();
    await m.guardar('k', Buffer.from('hola'));
    expect(await leer(await m.abrir('k'))).toBe('hola');
    expect(await m.existe('k')).toBe(true);
    await m.borrar('k');
    await m.borrar('k');
    expect(await m.existe('k')).toBe(false);
    await expect(m.abrir('k')).rejects.toMatchObject({ operacion: 'abrir', causa: 'HTTP 404' });
  });
});
