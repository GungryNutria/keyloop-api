import { spawn } from 'node:child_process';
import { createServer, type AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { AVISO_VIGENTE, baseAislada, idsF1, TERMINOS_VIGENTE } from './arnes';
import { Client } from 'pg';

/**
 * La API compilada (`dist/main.js`) con `APP_ENV=production` (spec 031 y 055): con el portal apagado, y encendido con `CODIGO_MODO=ninguno` y los
 * pagos en línea apagados. Es otro proceso a propósito: prueba las variables y los archivos que de verdad se publican.
 */
const ORIGEN = 'https://keyloop.example';
const R = '/api/v1/residente';

describe('arranque en producción: portal apagado y encendido sin código', () => {
  let base: Awaited<ReturnType<typeof baseAislada>>;
  let db: Client;
  beforeAll(async () => {
    base = await baseAislada();
    db = new Client({ connectionString: base.urlAdmin });
    await db.connect();
  });
  afterAll(async () => {
    await db.end();
    await base.destruir();
  });

  const puertoLibre = () =>
    new Promise<number>((ok) => {
      const s = createServer().listen(0, '127.0.0.1', () => {
        const { port } = s.address() as AddressInfo;
        s.close(() => ok(port));
      });
    });
  const lanzar = async (extra: Record<string, string>) => {
    const puerto = await puertoLibre();
    const env = { PATH: process.env.PATH ?? '', APP_ENV: 'production', DATABASE_URL: base.urlApp, DATABASE_URL_MIGRACIONES: base.urlOwner, APP_ORIGEN: ORIGEN, PORT: String(puerto), ...extra };
    const p = spawn(process.execPath, [resolve('dist/main.js')], { env });
    let salida = '';
    p.stdout.on('data', (x: Buffer) => (salida += x));
    p.stderr.on('data', (x: Buffer) => (salida += x));
    const fin = new Promise<number | null>((ok) => p.on('exit', ok));
    return { url: `http://127.0.0.1:${puerto}`, fin, salida: () => salida, cerrar: async () => void (p.kill('SIGKILL'), await fin) };
  };
  const con = async (extra: Record<string, string>, fn: (url: string) => Promise<void>) => {
    const p = await lanzar(extra);
    try {
      let viva = false;
      for (let i = 0; i < 300 && !viva; i++) {
        viva = await fetch(`${p.url}/api/health`).then((r) => r.ok, () => false);
        if (!viva) await new Promise((ok) => setTimeout(ok, 100));
      }
      if (!viva) throw new Error(`La API no arrancó: ${p.salida()}`);
      await fn(p.url);
    } finally {
      await p.cerrar();
    }
  };
  const post = (url: string, cuerpo: object, cookie = '') =>
    fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: ORIGEN, Cookie: cookie }, body: JSON.stringify(cuerpo) });

  it('con el portal apagado arranca y sus rutas no existen', async () => {
    await con({}, async (url) => {
      expect((await fetch(`${url}${R}/documentos`)).status).toBe(404);
      expect((await post(`${url}${R}/acceso/celular`, { celular: '8710000001' })).status).toBe(404);
    });
  });

  it('encendido con CODIGO_MODO=ninguno: se crea la cuenta con celular y contraseña, y no hay pago en línea', async () => {
    const celular = '8719400001';
    await db.query(
      "INSERT INTO titulares (empresa_id, privada_id, tipo, nombre, busqueda, unidad_id, celular) SELECT empresa_id, privada_id, 'residente', 'Residente Inventado', 'residente inventado', unidad_id, $1 FROM titulares WHERE id = $2",
      [celular, idsF1().titulares.ana],
    );
    await con({ RESIDENTES_HABILITADO: 'true', CODIGO_MODO: 'ninguno', CONFIAR_PROXIES: '2' }, async (url) => {
      const textos = (await (await fetch(`${url}${R}/documentos`)).json()) as { avisoPrivacidad: { version: string; sha256: string }; terminos: { version: string; sha256: string } };
      expect([textos.avisoPrivacidad, textos.terminos]).toMatchObject([AVISO_VIGENTE, TERMINOS_VIGENTE]);
      expect(await (await post(`${url}${R}/acceso/celular`, { celular })).json()).toEqual({ siguiente: 'crear' });
      const alta = await post(`${url}${R}/acceso/crear`, { celular, contrasena: 'clave-inventada-1', avisoPrivacidad: AVISO_VIGENTE, terminos: TERMINOS_VIGENTE });
      expect(alta.status).toBe(200);
      const cookie = (alta.headers.get('set-cookie') as string).split(';')[0];
      const inicio = await fetch(`${url}${R}/inicio`, { headers: { Cookie: cookie } });
      expect([inicio.status, ((await inicio.json()) as { privada: { pagosEnLinea: boolean } }).privada.pagosEnLinea]).toEqual([200, false]);
      const pagar = await fetch(`${url}${R}/pagos/a-pagar`, { headers: { Cookie: cookie } });
      expect([pagar.status, ((await pagar.json()) as { codigo: string }).codigo]).toEqual([422, 'PAGO_EN_LINEA_NO_DISPONIBLE']);
    });
  });

  it('encendido sin CODIGO_MODO, o con registro, no arranca y dice por qué', async () => {
    for (const extra of [{}, { CODIGO_MODO: 'registro' }] as Record<string, string>[]) {
      const p = await lanzar({ RESIDENTES_HABILITADO: 'true', ...extra });
      expect(await p.fin).not.toBe(0);
      expect(p.salida()).toContain('RESIDENTES_HABILITADO: en producción exige CODIGO_MODO=whatsapp (con las variables WHATSAPP_*) o CODIGO_MODO=ninguno');
    }
  });
});
