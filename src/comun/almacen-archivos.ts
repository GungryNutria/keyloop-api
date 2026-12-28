import { createHash, createHmac } from 'node:crypto';
import { Readable } from 'node:stream';
import type { ReadableStream as FlujoWeb } from 'node:stream/web';

/**
 * Dónde se guardan los archivos de los titulares (spec 045): nunca en Postgres. `AlmacenS3` habla con Cloudflare R2 (o cualquier S3) sin SDK, con
 * `fetch` y la firma AWS4, como `openpay.ts` y `whatsapp.ts`; `AlmacenMemoria` es para desarrollo y pruebas. Ningún error lleva la llave, la clave
 * del archivo ni la respuesta del almacén.
 */
export const ALMACEN_ARCHIVOS = 'ALMACEN_ARCHIVOS';

export interface AlmacenArchivos {
  guardar(clave: string, datos: Buffer): Promise<void>;
  /** Entrega el archivo por partes, sin cargarlo completo. */
  abrir(clave: string): Promise<Readable>;
  /** Borrar lo que ya no está no es error. */
  borrar(clave: string): Promise<void>;
  existe(clave: string): Promise<boolean>;
}

export type OperacionAlmacen = 'guardar' | 'abrir' | 'borrar' | 'comprobar';

export class ErrorAlmacen extends Error {
  constructor(
    readonly operacion: OperacionAlmacen,
    /** `tiempo`, `red` o `HTTP nnn`. */
    readonly causa: string,
  ) {
    super(`El almacén de archivos falló al ${operacion} (${causa})`);
  }
}

/** Se pierde al reiniciar. */
export class AlmacenMemoria implements AlmacenArchivos {
  private readonly archivos = new Map<string, Buffer>();

  async guardar(clave: string, datos: Buffer): Promise<void> {
    this.archivos.set(clave, datos);
  }

  async abrir(clave: string): Promise<Readable> {
    const datos = this.archivos.get(clave);
    if (!datos) throw new ErrorAlmacen('abrir', 'HTTP 404');
    const partes = Array.from({ length: Math.ceil(datos.length / 65_536) }, (_, i) => datos.subarray(i * 65_536, (i + 1) * 65_536));
    return Readable.from(partes, { objectMode: false });
  }

  async borrar(clave: string): Promise<void> {
    this.archivos.delete(clave);
  }

  async existe(clave: string): Promise<boolean> {
    return this.archivos.has(clave);
  }

  cuantos(): number {
    return this.archivos.size;
  }
}

export interface ConfigAlmacenS3 {
  /** Origen de la API S3, sin bucket. */
  endpoint: string;
  bucket: string;
  llaveId: string;
  llaveSecreta: string;
}

interface PeticionV4 {
  metodo: string;
  url: URL;
  cabeceras?: Record<string, string>;
  cuerpo: Buffer;
  region: string;
  llave: { id: string; secreta: string };
  ahora: Date;
}

const sha256 = (x: Buffer | string): string => createHash('sha256').update(x).digest('hex');
const hmac = (llave: Buffer | string, x: string): Buffer => createHmac('sha256', llave).update(x).digest();

/** Las cabeceras de una petición a S3 con su firma AWS4 (sin parámetros en la URL). La clave de los objetos solo usa `a-z0-9/.-`: no hay que escaparla. */
export function firmarV4({ metodo, url, cabeceras = {}, cuerpo, region, llave, ahora }: PeticionV4): Record<string, string> {
  const fecha = ahora.toISOString().replace(/[-:]|\.\d{3}/g, '');
  const dia = fecha.slice(0, 8);
  const huella = sha256(cuerpo);
  const propias = { ...cabeceras, 'x-amz-content-sha256': huella, 'x-amz-date': fecha };
  const todas = Object.entries({ ...propias, host: url.host }).sort(([a], [b]) => (a < b ? -1 : 1));
  const firmadas = todas.map(([k]) => k).join(';');
  const canonica = [metodo, url.pathname, '', ...todas.map(([k, v]) => `${k}:${v}`), '', firmadas, huella].join('\n');
  const alcance = `${dia}/${region}/s3/aws4_request`;
  const clave = [region, 's3', 'aws4_request'].reduce((k, x) => hmac(k, x), hmac(`AWS4${llave.secreta}`, dia));
  const firma = hmac(clave, ['AWS4-HMAC-SHA256', fecha, alcance, sha256(canonica)].join('\n')).toString('hex');
  return { ...propias, authorization: `AWS4-HMAC-SHA256 Credential=${llave.id}/${alcance}, SignedHeaders=${firmadas}, Signature=${firma}` };
}

export class AlmacenS3 implements AlmacenArchivos {
  constructor(
    private readonly config: ConfigAlmacenS3,
    /** Milisegundos para que conteste (y, al guardar, para recibir el archivo). */
    private readonly limites = { respuesta: 15_000, subida: 60_000 },
  ) {}

  async guardar(clave: string, datos: Buffer): Promise<void> {
    await this.vaciar(await this.pedir('guardar', 'PUT', clave, datos));
  }

  async abrir(clave: string): Promise<Readable> {
    const r = await this.pedir('abrir', 'GET', clave);
    return Readable.fromWeb(r.body as FlujoWeb);
  }

  async borrar(clave: string): Promise<void> {
    await this.vaciar(await this.pedir('borrar', 'DELETE', clave));
  }

  async existe(clave: string): Promise<boolean> {
    const r = await this.pedir('comprobar', 'HEAD', clave);
    await this.vaciar(r);
    return r.ok;
  }

  /** Suelta la conexión sin leer lo que contestó. */
  private async vaciar(r: Response): Promise<void> {
    await r.body?.cancel().catch(() => undefined);
  }

  private async pedir(operacion: OperacionAlmacen, metodo: string, clave: string, cuerpo: Buffer = Buffer.alloc(0)): Promise<Response> {
    const url = new URL(`${this.config.endpoint}/${this.config.bucket}/${clave}`);
    const tipo: Record<string, string> = metodo === 'PUT' ? { 'content-type': 'application/pdf' } : {};
    // `accept-encoding` va sin firmar: un proxy en el camino lo puede cambiar y la firma dejaría de coincidir.
    const headers = firmarV4({ metodo, url, cabeceras: tipo, cuerpo, region: 'auto', llave: { id: this.config.llaveId, secreta: this.config.llaveSecreta }, ahora: new Date() });
    // El límite es hasta que contesta; después, la descarga va al paso de quien la recibe.
    const corte = new AbortController();
    const reloj = setTimeout(() => corte.abort(), metodo === 'PUT' ? this.limites.subida : this.limites.respuesta);
    let r: Response;
    try {
      r = await fetch(url, { method: metodo, headers: { ...headers, 'accept-encoding': 'identity' }, signal: corte.signal, redirect: 'error', ...(metodo === 'PUT' ? { body: new Uint8Array(cuerpo.buffer as ArrayBuffer, cuerpo.byteOffset, cuerpo.byteLength) } : {}) });
    } catch {
      throw new ErrorAlmacen(operacion, corte.signal.aborted ? 'tiempo' : 'red');
    } finally {
      clearTimeout(reloj);
    }
    if (r.ok || ((operacion === 'borrar' || operacion === 'comprobar') && r.status === 404)) return r;
    await this.vaciar(r);
    throw new ErrorAlmacen(operacion, `HTTP ${r.status}`);
  }
}
