import sharp from 'sharp';
import { escenarioHttp } from './arnes';

const png = (ancho = 300, alto = 100, color = '#336699') => sharp({ create: { width: ancho, height: alto, channels: 4, background: color } }).png().toBuffer();

describe('logo de la empresa y de la privada (AC-113, REQ-118)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte', 'caja.sur', 'admin.poniente']);
  });
  afterAll(() => e.cerrar());

  const logo = (u: string, variante = 'color') => e.api(u).get(`/api/v1/configuracion/logo?variante=${variante}`);
  const cambiarA = (privadaId: string) => e.api('admin.demo').put('/api/v1/sesion/privada', { privadaId });

  it('sin logos, 404 y la sesión dice tieneLogo=false (se muestra el nombre de la privada)', async () => {
    expect((await logo('caja.norte')).status).toBe(404);
    expect((await e.api('caja.norte').get('/api/v1/sesion')).body.privadaActiva.tieneLogo).toBe(false);
  });

  it('un PNG válido como logo de la empresa se ve en Demo Norte y en Demo Sur, en color y en monocromo', async () => {
    const r = await e.api('admin.demo').subir('/api/v1/configuracion/logo?ambito=empresa', await png(800, 400));
    expect(r.status).toBe(204);
    for (const u of ['caja.norte', 'caja.sur']) {
      const color = await logo(u);
      expect([u, color.status, color.headers['content-type']]).toEqual([u, 200, 'image/png']);
      expect((await sharp(color.body).metadata()).width).toBe(512);
      const mono = await logo(u, 'mono');
      const meta = await sharp(mono.body).metadata();
      expect([meta.width]).toEqual([384]);
      const { data } = await sharp(mono.body).greyscale().raw().toBuffer({ resolveWithObject: true });
      expect([...new Set(data)].every((v) => v === 0 || v === 255)).toBe(true);
    }
    expect((await e.api('caja.norte').get('/api/v1/sesion')).body.privadaActiva.tieneLogo).toBe(true);
  });

  it('Demo Poniente, sin logos, no ve los de Accesos Demo', async () => {
    expect((await logo('admin.poniente')).status).toBe(404);
  });

  it('un logo propio de Demo Sur sobrescribe el de la empresa solo allí; al quitarlo, vuelve el de la empresa', async () => {
    const empresaColor = (await logo('caja.norte')).body as Buffer;
    await cambiarA(e.ids.privadas.sur);
    expect((await e.api('admin.demo').subir('/api/v1/configuracion/logo?ambito=privada', await png(200, 200, '#cc3300'))).status).toBe(204);
    const sur = (await logo('caja.sur')).body as Buffer;
    expect(sur.equals(empresaColor)).toBe(false);
    expect(((await logo('caja.norte')).body as Buffer).equals(empresaColor)).toBe(true);

    expect((await e.api('admin.demo').delete('/api/v1/configuracion/logo?ambito=privada')).status).toBe(204);
    expect(((await logo('caja.sur')).body as Buffer).equals(empresaColor)).toBe(true);
    expect((await e.api('admin.demo').delete('/api/v1/configuracion/logo?ambito=privada')).status).toBe(204); // idempotente
    await cambiarA(e.ids.privadas.norte);
  });

  it('un archivo que no es imagen, uno de más de 1 MB, uno de más de 2000 px o uno dañado se rechazan con su motivo', async () => {
    const api = e.api('admin.demo');
    const url = '/api/v1/configuracion/logo?ambito=empresa';
    const casos: [string, Buffer, RegExp][] = [
      ['texto', Buffer.from('esto no es una imagen'), /PNG, JPEG o WebP/],
      ['pesado', Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(1_100_000)]), /1 MB/],
      ['grande', await png(2001, 10), /2000/],
      ['dañado', Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(100, 7)]), /dañado/],
    ];
    for (const [nombre, archivo, motivo] of casos) {
      const r = await api.subir(url, archivo);
      expect([nombre, r.status, r.body.codigo]).toEqual([nombre, 422, 'LOGO_INVALIDO']);
      expect(r.body.mensaje).toMatch(motivo);
    }
    const sinArchivo = await api.put(url);
    expect([sinArchivo.status, sinArchivo.body.codigo]).toEqual([422, 'LOGO_INVALIDO']);
    expect((await e.api('admin.demo').put('/api/v1/configuracion/logo?ambito=otro')).status).toBe(400);
  });

  it('JPEG y WebP se aceptan por su firma', async () => {
    const api = e.api('admin.demo');
    const base = sharp({ create: { width: 100, height: 100, channels: 3, background: '#00aa00' } });
    expect((await api.subir('/api/v1/configuracion/logo?ambito=empresa', await base.clone().jpeg().toBuffer(), 'logo.txt')).status).toBe(204);
    expect((await api.subir('/api/v1/configuracion/logo?ambito=empresa', await base.clone().webp().toBuffer())).status).toBe(204);
  });

  it('ETag: la misma versión responde 304', async () => {
    const r = await logo('caja.norte');
    const otra = await e.api('caja.norte').get('/api/v1/configuracion/logo?variante=color').set('If-None-Match', r.headers.etag);
    expect(otra.status).toBe(304);
  });

  it('super.norte y caja.norte no cambian ni quitan logos; la bitácora guarda lo que hizo admin.demo', async () => {
    for (const u of ['super.norte', 'caja.norte']) {
      expect((await e.api(u).subir('/api/v1/configuracion/logo?ambito=empresa', await png())).status).toBe(403);
      expect((await e.api(u).delete('/api/v1/configuracion/logo?ambito=empresa')).status).toBe(403);
    }
    const log = await e.api('super.norte').get('/api/v1/bitacora?entidad=logo');
    expect(log.body.items.map((i: { accion: string }) => i.accion).reverse()).toEqual(['subir', 'reemplazar', 'reemplazar']); // los de Demo Sur no se ven desde Demo Norte
    expect(log.body.items[0].despues).toMatchObject({ ambito: 'empresa', tipo: 'webp' });
  });

  it('quitar el logo de la empresa deja a todos sin logo', async () => {
    expect((await e.api('admin.demo').delete('/api/v1/configuracion/logo?ambito=empresa')).status).toBe(204);
    expect((await logo('caja.norte')).status).toBe(404);
  });
});
