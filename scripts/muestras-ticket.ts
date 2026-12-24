/**
 * PDFs de muestra del ticket de InnovAccess (003, T-27; spec 034): periodo centrado, periodos distintos, escolar y demás variantes en 80 mm y en carta,
 * para la prueba física en la POS-80C (E-5). No toca la base: arma los tickets con `armarTicket` y datos inventados.
 * Uso: npx ts-node --transpile-only scripts/muestras-ticket.ts <carpeta de salida> <logo.png>
 * El logo provisional viene con fondo negro opaco (el visor lo muestra blanco): aquí se pasa a transparente y de ahí a las dos
 * versiones del logo (color para carta, monocromo por umbral para 80 mm) igual que `LogoService`.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { renderizar } from '../src/modulos/cobro/pdf/renderizadores';
import { armarTicket, EntradaTicket } from '../src/modulos/cobro/pdf/ticket-imprimible';
import type { RenglonVistaDto } from '../src/modulos/cobro/cobro.dto';

/** Fondo negro opaco → transparente (la luminosidad pasa a opacidad) y colores acotados para que pasen el umbral monocromo. */
async function logoTransparente(archivo: string): Promise<Buffer> {
  const { data, info } = await sharp(archivo).raw().toBuffer({ resolveWithObject: true });
  const salida = Buffer.alloc(data.length);
  for (let i = 0; i < data.length; i += 4) {
    const mx = Math.max(data[i], data[i + 1], data[i + 2]);
    let [r, g, b] = [data[i], data[i + 1], data[i + 2]];
    if (mx > 0 && mx < 45) [r, g, b] = [(r * 45) / mx, (g * 45) / mx, (b * 45) / mx];
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    if (lum > 95) [r, g, b] = [(r * 95) / lum, (g * 95) / lum, (b * 95) / lum];
    salida.set([Math.round(r), Math.round(g), Math.round(b), Math.min(255, Math.round((mx * 255) / 45))], i);
  }
  return sharp(salida, { raw: { width: info.width, height: info.height, channels: 4 } }).png().toBuffer();
}

const mes = (tagId: string, numero: string, desde: string, hasta: string, meses: number, precio = 9000): RenglonVistaDto => ({
  tipo: 'mensual', tagId, numero, sinNumero: false, desdeMes: desde, hastaMes: hasta, mesesCubiertos: meses, mesesCobrados: meses, mesesRegalo: 0, cantidadRegalo: 0, vigenteHasta: null, cantidad: 1, precioUnitarioCentavos: precio, importeCentavos: precio * meses,
});
const anual = (tagId: string, numero: string): RenglonVistaDto => ({
  tipo: 'anual', tagId, numero, sinNumero: false, desdeMes: '2027-01', hastaMes: '2027-12', mesesCubiertos: 12, mesesCobrados: 11, mesesRegalo: 1, cantidadRegalo: 0, vigenteHasta: null, cantidad: 1, precioUnitarioCentavos: 99000, importeCentavos: 99000,
});

async function main(): Promise<void> {
  const [salida, logoArchivo] = process.argv.slice(2);
  if (!salida || !logoArchivo) throw new Error('Uso: muestras-ticket.ts <carpeta de salida> <logo.png>');
  mkdirSync(salida, { recursive: true });
  const original = await logoTransparente(logoArchivo);
  const color = await sharp(original).resize(512, 512, { fit: 'inside', withoutEnlargement: true }).png().toBuffer();
  const mono = await sharp(original).resize({ width: 384 }).flatten({ background: '#ffffff' }).greyscale().threshold(128).png().toBuffer();
  writeFileSync(join(salida, 'logo-innovaccess-transparente.png'), original);

  const base: EntradaTicket = {
    formato: '80mm', privada: 'Demo Norte', logo: mono, folio: 40251, fecha: '6 dic 2026 11:05', creadoEn: new Date('2026-12-06T17:05:00Z'), anulado: null,
    titular: { tipo: 'residente', nombre: 'María Ejemplo', razonSocial: null, escuela: null, alumno: null, celular: '5555500101' },
    domicilio: { calle: 'Roble 12', edificio: 'A', interior: '101' }, fiscal: null, metodo: 'efectivo', referencia: null,
    renglones: [mes('a', '10000001', '2026-12', '2027-02', 3), mes('b', '10000002', '2026-12', '2027-02', 3)],
    reemplazos: new Map(), creados: [], ciclo: null,
    ajusteCentavos: 0, descuentoCentavos: 0, baseIvaCentavos: 54000, ivaBp: 1600, ivaCentavos: 0, totalCentavos: 54000, observaciones: null, cajero: 'caja.norte',
    agradecimiento: null, emergencia: '5555500100', publicidad: '¡¡ TIENES UN NEGOCIO !!\nANÚNCIATE CON NOSOTROS\nEN ESTE ESPACIO',
    diaInicio: 1, // spec 007: con día 1 las muestras quedan idénticas
  };
  // Cada muestra sale en los dos formatos de papel (`<nombre>-80mm` y `<nombre>-carta`), con el logo que le toca a cada uno.
  const guardar = async (nombre: string, e: EntradaTicket) => {
    for (const formato of ['80mm', 'carta'] as const) {
      writeFileSync(join(salida, `${nombre}-${formato}.pdf`), await renderizar(armarTicket({ ...e, formato, logo: formato === 'carta' ? color : mono })));
    }
  };
  const seisMeses = [mes('a', '10000001', '2026-12', '2027-05', 6), mes('b', '10000002', '2026-12', '2027-05', 6)];

  await guardar('01-normal-dia1', base);
  // Spec 034 (R2, R3): periodo centrado y grande, con «Cubre del … al …» cuando el día de inicio no es 1.
  await guardar('02-normal-dia15-seis-meses', { ...base, renglones: seisMeses, baseIvaCentavos: 108000, totalCentavos: 108000, diaInicio: 15 });
  // Spec 034 (R4): con periodos distintos no hay periodo arriba y cada TAG conserva el suyo y sus fechas.
  await guardar('03-periodos-distintos-dia15', { ...base, renglones: [mes('a', '10000001', '2026-12', '2027-05', 6), mes('b', '10000002', '2026-12', '2026-12', 1)], baseIvaCentavos: 63000, totalCentavos: 63000, diaInicio: 15 });
  await guardar('04-escolar', {
    ...base, titular: { tipo: 'escolar', nombre: 'Familia Demo', razonSocial: null, escuela: 'Colegio Demo', alumno: 'Luis Demo', celular: '5555500103' }, domicilio: null,
    renglones: [{ tipo: 'ciclo', tagId: 'a', numero: '10000060', sinNumero: false, desdeMes: null, hastaMes: null, mesesCubiertos: null, mesesCobrados: null, mesesRegalo: 0, cantidadRegalo: 0, vigenteHasta: '2027-07-31', cantidad: 1, precioUnitarioCentavos: 360000, importeCentavos: 360000 }],
    ciclo: '2026-2027', baseIvaCentavos: 360000, totalCentavos: 360000, diaInicio: 15,
  });
  await guardar('05-anualidad-anulado', { ...base, renglones: [anual('a', '10000001'), anual('b', '10000002')], baseIvaCentavos: 198000, totalCentavos: 198000, anulado: { fecha: '7 dic 2026', motivo: 'cobro duplicado' } });
  await guardar('06-muchos-tags-mas-de-12-meses', {
    ...base, renglones: Array.from({ length: 14 }, (_, i) => mes(`t${i}`, String(10000100 + i), '2026-12', '2028-01', 14)), baseIvaCentavos: 14 * 14 * 9000, totalCentavos: 14 * 14 * 9000, diaInicio: 15,
  });
  await guardar('07-sin-publicidad-ni-emergencia', { ...base, renglones: seisMeses, emergencia: null, publicidad: null, diaInicio: 15 });
  await guardar('08-proveedor-con-iva', {
    ...base, titular: { tipo: 'proveedor', nombre: 'Taller Ejemplo', razonSocial: 'Taller Ejemplo SA de CV', escuela: null, alumno: null, celular: '5555500102' }, domicilio: null,
    fiscal: { rfc: 'TEJ010101AB1', razonSocial: 'Taller Ejemplo SA de CV' },
    renglones: [mes('a', '10000050', '2027-06', '2027-08', 3, 18000), mes('b', '10000051', '2027-06', '2027-08', 3, 18000)], baseIvaCentavos: 108000, ivaCentavos: 17280, totalCentavos: 125280,
  });
}

void main();
