/**
 * Memoria al subir documentos con 20 fotos de 12 MP (spec 045, G2), por HTTP y contra la API en un contenedor con la memoria limitada. Las fotos son
 * ruido generado aquí: no hay ninguna imagen real. Lo usa `.github/workflows/memoria.yml`, que lee el pico del contenedor.
 *
 *   BASE=http://localhost:3100 npx ts-node --transpile-only perf/memoria-fotos.ts <subidas a la vez: 1 a 3> [progresivas|firmas]
 *
 * `progresivas`: las fotos son JPEG progresivos del tamaño máximo que se acepta, y uno de 48 MP que se debe rechazar.
 * `firmas`: a la vez que las subidas, cada persona firma un reglamento del peso máximo (4 MB, 30 hojas).
 */
import PDFDocument from 'pdfkit';
import sharp from 'sharp';
import { MAX_PIXELES_PROGRESIVA } from '../src/modulos/documentos/fotos';

const BASE = process.env.BASE ?? 'http://localhost:3100';
const ORIGEN = process.env.ORIGEN ?? 'http://localhost:5173';
const V = '/api/v1';
const FOTOS = 20;
/** 4:3, justo bajo el límite. */
const ANCHO_PROGRESIVA = Math.floor(Math.sqrt((MAX_PIXELES_PROGRESIVA * 4) / 3));
const ALTO_PROGRESIVA = Math.floor(MAX_PIXELES_PROGRESIVA / ANCHO_PROGRESIVA);

const foto = (ancho = 4032, alto = 3024, progressive = false): Promise<Buffer> =>
  sharp({ create: { width: ancho, height: alto, channels: 3, background: '#808080', noise: { type: 'gaussian', mean: 128, sigma: 12 } } }).withMetadata({ orientation: 6 }).jpeg({ quality: progressive ? 75 : 85, progressive }).toBuffer();

/** Un PDF de casi 4 MB: 30 hojas, cada una con su imagen de ruido. */
async function reglamento(): Promise<Buffer> {
  const hojas: Buffer[] = [];
  for (let i = 0; i < 30; i++) hojas.push(await sharp({ create: { width: 700, height: 900, channels: 3, background: '#808080', noise: { type: 'gaussian', mean: 128, sigma: 12 } } }).jpeg({ quality: 78 }).toBuffer());
  return new Promise((listo) => {
    const doc = new PDFDocument({ autoFirstPage: false });
    const partes: Buffer[] = [];
    doc.on('data', (p: Buffer) => partes.push(p));
    doc.on('end', () => listo(Buffer.concat(partes)));
    for (const h of hojas) doc.addPage({ size: [612, 792], margin: 0 }).image(h, 0, 0, { fit: [612, 792] });
    doc.end();
  });
}

async function main(): Promise<void> {
  const subidas = Number(process.argv[2] ?? 1);
  const progresivas = process.argv[3] === 'progresivas';
  const conFirmas = process.argv[3] === 'firmas';
  const json = { 'content-type': 'application/json', origin: ORIGEN };
  const exigir = async (paso: string, r: Response, estado: number) => {
    if (r.status !== estado) throw new Error(`${paso}: ${r.status} ${(await r.text()).slice(0, 300)}`);
    return r;
  };
  const entrar = async (usuario: string) => (await exigir('entrar', await fetch(`${BASE}${V}/sesion`, { method: 'POST', headers: json, body: JSON.stringify({ usuario, contrasena: 'demo-f1-no-real' }) }), 200));
  const cookieDe = (r: Response) => (r.headers.get('set-cookie') as string).split(';')[0];
  const cookie = cookieDe(await entrar('caja.norte'));
  const titulares: string[] = [];
  for (const nombre of ['Ana Prueba', 'José Muestra', 'María Ejemplo'].slice(0, subidas)) {
    const r = await exigir('buscar', await fetch(`${BASE}${V}/busqueda?q=${encodeURIComponent(nombre)}`, { headers: { cookie } }), 200);
    titulares.push(((await r.json()) as { resultados: { titularId: string }[] }).resultados[0].titularId);
  }

  const fotos: Buffer[] = [];
  for (let i = 0; i < FOTOS; i++) fotos.push(await (progresivas ? foto(ANCHO_PROGRESIVA, ALTO_PROGRESIVA, true) : foto()));
  const megas = fotos.reduce((s, f) => s + f.length, 0) / 1_048_576;
  // Cada corrida usa otra clase u otra base, para no chocar con lo ya subido.
  const clase = process.env.CLASE ?? 'ine';
  const subir = (id: string, cuerpo: FormData) => fetch(`${BASE}${V}/titulares/${id}/documentos`, { method: 'POST', headers: { origin: ORIGEN, cookie }, body: cuerpo });
  let firmar = async (_id: string): Promise<void> => undefined;
  if (conFirmas) {
    const admin = await entrar('admin.demo');
    const ck = cookieDe(admin);
    const { privadas } = (await admin.json()) as { privadas: { id: string; nombre: string }[] };
    const pedir = (metodo: string, ruta: string, cuerpo: object, c = ck) => fetch(`${BASE}${V}${ruta}`, { method: metodo, headers: { ...json, cookie: c }, body: JSON.stringify(cuerpo) });
    await exigir('elegir privada', await pedir('PUT', '/sesion/privada', { privadaId: privadas[0].id }), 200);
    const pdf = await reglamento();
    const cuerpo = new FormData();
    cuerpo.append('clase', 'reglamento');
    cuerpo.append('tipoPersona', 'residente');
    cuerpo.append('archivo', new Blob([new Uint8Array(pdf)]), 'reglamento.pdf');
    const { id } = (await (await exigir('subir el reglamento', await fetch(`${BASE}${V}/documentos-firma`, { method: 'POST', headers: { origin: ORIGEN, cookie: ck }, body: cuerpo }), 201)).json()) as { id: string };
    const campos = ['firma', 'nombre', 'fecha', 'domicilio', 'atendio'].map((tipo, i) => ({ tipo, pagina: 30, x: 0.1, y: 0.3 + i * 0.1, ancho: 0.4, alto: 0.08 }));
    await exigir('recuadros', await pedir('PUT', `/documentos-firma/${id}/campos`, { campos }), 200);
    await exigir('publicar', await pedir('POST', `/documentos-firma/${id}/publicar`, { exigeFirmarOtraVez: false }), 200);
    console.log(`reglamento de ${(pdf.length / 1_048_576).toFixed(1)} MB`);
    const trazo = { ancho: 400, alto: 200, lineas: [Array.from({ length: 2_000 }, (_, i) => [200 + 180 * Math.sin(i / 50), 100 + 80 * Math.cos(i / 37)].map((n) => Math.round(n * 10) / 10))] };
    firmar = async (titular) => {
      await exigir('firmar', await pedir('POST', `/titulares/${titular}/firmas`, { documentoFirmaId: id, paginasMostradas: 30, trazo }, cookie), 201);
    };
  }
  const t0 = performance.now();
  // Las firmas van a media subida, cuando las fotos ya ocupan memoria.
  const firmas = Promise.all(titulares.map(async (id) => {
    await new Promise((r) => setTimeout(r, 1_500));
    await firmar(id);
  }));
  await Promise.all(titulares.map(async (id) => {
    const cuerpo = new FormData();
    cuerpo.append('clase', clase);
    fotos.forEach((f, i) => cuerpo.append('fotos', new Blob([new Uint8Array(f)]), `${i}.jpg`));
    await exigir('subir', await subir(id, cuerpo), 201);
  }));
  await firmas;
  const segundos = (performance.now() - t0) / 1000;
  if (progresivas) {
    const enorme = new FormData();
    enorme.append('clase', clase === 'ine' ? 'comprobante_domicilio' : 'ine');
    enorme.append('fotos', new Blob([new Uint8Array(await foto(8064, 6048, true))]), 'enorme.jpg');
    await exigir('rechazar la de 48 MP', await subir(titulares[0], enorme), 422);
  }
  await exigir('salud', await fetch(`${BASE}/api/health`), 200);
  console.log(`pasa: ${subidas} × ${FOTOS} fotos${conFirmas ? ` y ${subidas} firmas` : ''}${progresivas ? ` progresivas de ${MAX_PIXELES_PROGRESIVA / 1e6} MP` : ''} (${megas.toFixed(0)} MB cada subida) en ${segundos.toFixed(1)} s`);
}

main().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});
