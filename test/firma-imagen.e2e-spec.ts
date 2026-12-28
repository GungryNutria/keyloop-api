import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PDFDocument } from 'pdf-lib';
import sharp from 'sharp';
import { estampar } from '../src/comun/pdf-firma';
import { hojaGirada, TRAZO } from './firmas-piezas';

/**
 * Spec 045 (G3a): el recuadro cae donde el administrador lo ve, con la hoja girada, recortada y en carta o A4. Se compara la imagen que se
 * imprimiría (`pdftoppm`, de poppler), no los números del PDF.
 */
const PDFTOPPM = process.env.PDFTOPPM_BIN ?? 'pdftoppm';
const hay = spawnSync(PDFTOPPM, ['-v']).status === 0;
if (!hay && !process.env.CI) console.warn('Sin pdftoppm (PDFTOPPM_BIN): se omite la comparación de imágenes de la firma');

const TAMANOS: Record<string, [number, number]> = { carta: [612, 792], A4: [595.28, 841.89] };
const casos = Object.keys(TAMANOS).flatMap((t) => [false, true].flatMap((r) => [0, 90, 180, 270].map((g) => [t, r ? 'con recorte' : 'completa', g] as const)));
const SIN_TEXTO = { nombre: '', fecha: '', domicilio: '', atendio: '' };

(hay || process.env.CI ? describe : describe.skip)('el recuadro en la imagen de la hoja (spec 045)', () => {
  const carpeta = mkdtempSync(join(tmpdir(), 'firma-'));
  afterAll(() => rmSync(carpeta, { recursive: true, force: true }));

  const ver = async (pdf: Buffer) => {
    writeFileSync(join(carpeta, 'x.pdf'), pdf);
    execFileSync(PDFTOPPM, ['-cropbox', '-r', '100', '-gray', '-singlefile', '-png', join(carpeta, 'x.pdf'), join(carpeta, 'x')]);
    const { data, info } = await sharp(readFileSync(join(carpeta, 'x.png'))).greyscale().raw().toBuffer({ resolveWithObject: true });
    let [x0, y0, x1, y1] = [info.width, info.height, -1, -1];
    for (let y = 0; y < info.height; y++) for (let x = 0; x < info.width; x++) if (data[(y * info.width + x) * info.channels] < 128) [x0, y0, x1, y1] = [Math.min(x0, x), Math.min(y0, y), Math.max(x1, x), Math.max(y1, y)];
    // Las orillas de la tinta: la derecha y la de abajo terminan después de su último píxel.
    return { data, info, tinta: { x0, y0, x1: x1 + 1, y1: y1 + 1 } };
  };
  /** La tinta recortada y llevada a 60 × 30: dice si quedó derecha y sin espejo. */
  const dibujo = ({ data, info, tinta }: Awaited<ReturnType<typeof ver>>) =>
    sharp(data, { raw: { width: info.width, height: info.height, channels: info.channels } })
      .extract({ left: tinta.x0, top: tinta.y0, width: tinta.x1 - tinta.x0, height: tinta.y1 - tinta.y0 }).resize(60, 30, { fit: 'fill' }).greyscale().raw().toBuffer();

  it.each(casos)('%s %s a %i grados', async (tamano, recorte, giro) => {
    const hoja = await hojaGirada(TAMANOS[tamano], giro, recorte === 'con recorte');
    const { info } = await ver(hoja);
    // El recuadro con la proporción de la tinta del trazo (360 × 160): la llena completa, así sus orillas son las de la tinta.
    const ancho = 0.4;
    const campo = { tipo: 'firma' as const, pagina: 1, x: 0.15, y: 0.6, ancho, alto: (ancho * info.width * (160 / 360)) / info.height };
    const visto = await ver(await estampar(hoja, [campo], TRAZO, SIN_TEXTO));
    expect([visto.info.width, visto.info.height]).toEqual([info.width, info.height]);
    const esperado = { x0: campo.x * info.width, y0: campo.y * info.height, x1: (campo.x + campo.ancho) * info.width, y1: (campo.y + campo.alto) * info.height };
    for (const k of ['x0', 'y0', 'x1', 'y1'] as const) expect([k, Math.abs(visto.tinta[k] - esperado[k]) <= 2.5]).toEqual([k, true]);

    const sinGiro = [{ ...campo, alto: (ancho * 612 * (160 / 360)) / 792 }];
    const derecha = await dibujo(await ver(await estampar(await hojaGirada([612, 792], 0, false), sinGiro, TRAZO, SIN_TEXTO)));
    const aqui = await dibujo(visto);
    expect(aqui.reduce((s, v, i) => s + Math.abs(v - derecha[i]), 0) / aqui.length).toBeLessThan(25);
  });

  it('el texto también sale derecho y dentro de su recuadro, aunque el original deje movida la hoja', async () => {
    const doc = await PDFDocument.create();
    const ref = doc.context.register(doc.context.flateStream('0.5 0 0 0.5 100 100 cm')); // escala y nunca la regresa
    const p = doc.addPage([612, 792]);
    p.node.addContentStream(ref);
    const campo = { tipo: 'nombre' as const, pagina: 1, x: 0.2, y: 0.3, ancho: 0.4, alto: 0.05 };
    const visto = await ver(await estampar(Buffer.from(await doc.save()), [campo], TRAZO, { ...SIN_TEXTO, nombre: 'Ana Prueba Ficticia' }));
    const { width: w, height: h } = visto.info;
    expect([visto.tinta.x0 >= 0.2 * w - 2, visto.tinta.x1 <= 0.6 * w + 2, visto.tinta.y0 >= 0.3 * h - 2, visto.tinta.y1 <= 0.35 * h + 2]).toEqual([true, true, true, true]);
    expect(visto.tinta.x1 - visto.tinta.x0).toBeGreaterThan(4 * (visto.tinta.y1 - visto.tinta.y0)); // acostado
  });
});
