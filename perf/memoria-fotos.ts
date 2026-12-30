/**
 * Memoria al subir documentos con 20 fotos de 12 MP (spec 045, G2), por HTTP y contra la API en un contenedor con la memoria limitada. Las fotos son
 * ruido generado aquí: no hay ninguna imagen real. Lo usa `.github/workflows/memoria.yml`, que lee el pico del contenedor.
 *
 *   BASE=http://localhost:3100 npx ts-node --transpile-only perf/memoria-fotos.ts <subidas a la vez: 1 a 3> [progresivas|png|firmas|publico]
 *
 * `progresivas`: las fotos son JPEG progresivos del tamaño máximo que se acepta, y uno de 48 MP que se debe rechazar.
 * `png`: lo mismo con PNG y WebP, de un solo color para que pesen poco: en memoria ocupan igual.
 * `firmas`: a la vez que las subidas, cada persona firma el aviso de privacidad.
 * `publico`: como `firmas`, pero la última subida es la de un pre-registro en `/registro/documentos` (spec 051): lo más que se acepta a la vez son 2 de la
 * caja y esa; otra pública recibe 429.
 */
import sharp from 'sharp';
import { MAX_PIXELES_PNG_WEBP, MAX_PIXELES_PROGRESIVA } from '../src/modulos/documentos/fotos';

const BASE = process.env.BASE ?? 'http://localhost:3100';
const ORIGEN = process.env.ORIGEN ?? 'http://localhost:5173';
const V = '/api/v1';
const FOTOS = 20;
type Modo = 'normales' | 'progresivas' | 'png';
const MAXIMO: Record<Modo, number> = { normales: 4032 * 3024, progresivas: MAX_PIXELES_PROGRESIVA, png: MAX_PIXELES_PNG_WEBP };

/** Una foto 4:3 girada, de a lo más `pixeles`; con `png`, una y una de PNG y WebP. */
function foto(modo: Modo, pixeles: number, i: number): Promise<Buffer> {
  const ancho = Math.floor(Math.sqrt((pixeles * 4) / 3));
  const base = { width: ancho, height: Math.floor(pixeles / ancho), channels: 3 as const, background: '#808080' };
  if (modo === 'png') {
    const lisa = sharp({ create: base }).withMetadata({ orientation: 6 });
    return (i % 2 ? lisa.webp({ lossless: true, effort: 0 }) : lisa.png({ compressionLevel: 1 })).toBuffer();
  }
  const progressive = modo === 'progresivas';
  return sharp({ create: { ...base, noise: { type: 'gaussian', mean: 128, sigma: 12 } } }).withMetadata({ orientation: 6 }).jpeg({ quality: progressive ? 75 : 85, progressive }).toBuffer();
}

async function main(): Promise<void> {
  const subidas = Number(process.argv[2] ?? 1);
  const conPublico = process.argv[3] === 'publico';
  const conFirmas = conPublico || process.argv[3] === 'firmas';
  const modo = (conFirmas ? 'normales' : process.argv[3] ?? 'normales') as Modo;
  const json = { 'content-type': 'application/json', origin: ORIGEN };
  const exigir = async (paso: string, r: Response, estado: number) => {
    if (r.status !== estado) throw new Error(`${paso}: ${r.status} ${(await r.text()).slice(0, 300)}`);
    return r;
  };
  const entrada = await exigir('entrar', await fetch(`${BASE}${V}/sesion`, { method: 'POST', headers: json, body: JSON.stringify({ usuario: 'caja.norte', contrasena: 'demo-f1-no-real' }) }), 200);
  const cookie = (entrada.headers.get('set-cookie') as string).split(';')[0];
  const titulares: string[] = [];
  for (const nombre of ['Ana Prueba', 'José Muestra', 'María Ejemplo'].slice(0, subidas)) {
    const r = await exigir('buscar', await fetch(`${BASE}${V}/busqueda?q=${encodeURIComponent(nombre)}`, { headers: { cookie } }), 200);
    titulares.push(((await r.json()) as { resultados: { titularId: string }[] }).resultados[0].titularId);
  }

  const fotos: Buffer[] = [];
  for (let i = 0; i < FOTOS; i++) fotos.push(await foto(modo, MAXIMO[modo], i));
  const megas = fotos.reduce((s, f) => s + f.length, 0) / 1_048_576;
  // Cada corrida usa otra clase u otra base, para no chocar con lo ya subido.
  const clase = process.env.CLASE ?? 'ine';
  const subir = (id: string, cuerpo: FormData) => fetch(`${BASE}${V}/titulares/${id}/documentos`, { method: 'POST', headers: { origin: ORIGEN, cookie }, body: cuerpo });
  let firmar = async (_id: string): Promise<void> => undefined;
  if (conFirmas) {
    const trazo = { ancho: 400, alto: 200, lineas: [Array.from({ length: 2_000 }, (_, i) => [200 + 180 * Math.sin(i / 50), 100 + 80 * Math.cos(i / 37)].map((n) => Math.round(n * 10) / 10))] };
    firmar = async (titular) => {
      const ruta = `${BASE}${V}/titulares/${titular}/firmas`;
      const { version, huella, huellaImpreso } = (await (await exigir('leer', await fetch(`${ruta}/aviso_privacidad/texto`, { headers: { cookie } }), 200)).json()) as { version: string; huella: string; huellaImpreso: string };
      const cuerpo = JSON.stringify({ clase: 'aviso_privacidad', version, huella, huellaImpreso, leidoCompleto: true, trazo });
      await exigir('firmar', await fetch(ruta, { method: 'POST', headers: { ...json, cookie }, body: cuerpo }), 201);
    };
  }
  // La persona ya puso sus datos y sube desde su celular, sin sesión.
  let token = '';
  if (conPublico) {
    const ficha = await exigir('ficha', await fetch(`${BASE}${V}/titulares/${titulares[0]}`, { headers: { cookie } }), 200);
    const { unidad } = (await ficha.json()) as { unidad: { id: string } };
    const r = await exigir('pre-registro', await fetch(`${BASE}${V}/pre-registros`, { method: 'POST', headers: { ...json, cookie }, body: JSON.stringify({ tipo: 'residente', unidadId: unidad.id }) }), 201);
    ({ token } = (await r.json()) as { token: string });
    await exigir('datos', await fetch(`${BASE}${V}/registro/datos`, { method: 'POST', headers: json, body: JSON.stringify({ token, nombre: 'Persona Ficticia', celular: '8710005299', tenencia: 'propietario' }) }), 200);
  }
  const publica = (cuerpo: FormData) => fetch(`${BASE}${V}/registro/documentos`, { method: 'POST', headers: { origin: ORIGEN, 'x-registro-token': token }, body: cuerpo });
  const t0 = performance.now();
  // Las firmas van a media subida, cuando las fotos ya ocupan memoria.
  const firmas = Promise.all(titulares.map(async (id) => {
    await new Promise((r) => setTimeout(r, 1_500));
    await firmar(id);
  }));
  const sobra = (async () => {
    if (!conPublico) return;
    await new Promise((r) => setTimeout(r, 1_000));
    const otra = new FormData();
    otra.append('clase', clase);
    otra.append('fotos', new Blob([new Uint8Array(fotos[0])]), 'otra.jpg');
    await exigir('otra pública', await publica(otra), 429);
  })();
  await Promise.all(titulares.map(async (id, i) => {
    const cuerpo = new FormData();
    cuerpo.append('clase', clase);
    fotos.forEach((f, i) => cuerpo.append('fotos', new Blob([new Uint8Array(f)]), `${i}.jpg`));
    if (conPublico && i === titulares.length - 1) await exigir('subir en público', await publica(cuerpo), 200);
    else await exigir('subir', await subir(id, cuerpo), 201);
  }));
  await firmas;
  await sobra;
  const segundos = (performance.now() - t0) / 1000;
  if (modo !== 'normales') {
    const enorme = new FormData();
    enorme.append('clase', clase === 'ine' ? 'comprobante_domicilio' : 'ine');
    enorme.append('fotos', new Blob([new Uint8Array(await foto(modo, 48_000_000, 0))]), 'enorme.jpg');
    await exigir('rechazar la de 48 MP', await subir(titulares[0], enorme), 422);
  }
  await exigir('salud', await fetch(`${BASE}/api/health`), 200);
  console.log(`pasa: ${subidas} × ${FOTOS} fotos${conPublico ? ' (una pública)' : ''}${conFirmas ? ` y ${subidas} firmas` : ''}${modo === 'normales' ? '' : ` ${modo} de ${MAXIMO[modo] / 1e6} MP`} (${megas.toFixed(0)} MB cada subida) en ${segundos.toFixed(1)} s`);
}

main().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});
