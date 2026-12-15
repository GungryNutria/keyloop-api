import { barrasAgrupadas, GRIS, muestraSerie, pastel, type SerieBarras } from '../../reportes/pdf/graficas';
import {
  altoLinea, altoTabla, altoTexto, altoTitulo, ANCHO_UTIL, bloqueTabla, type BloquePdf, componer, dibujarTabla, FONDO_RESALTADA, linea, medirTabla,
  nuevoDocumento, PAD_X, parrafo, TAM_NOTA, titulo,
} from '../../reportes/pdf/renderizador';
import type { ProyeccionImprimible } from './proyeccion-imprimible';

/**
 * PDF ejecutivo de la proyección (spec 014, R-8, D-15): A4 apaisado con las piezas del reporte de cierre (012): `paginar` vía `planDe`,
 * `componer` (pie y "Página n de m") y las mismas tablas y gráficas. Dos secciones: resumen (indicadores con su gráfica, reparto de lo
 * pendiente y confianza) y supuestos con la cohorte; en una corrida de varias privadas, además, la tabla por privada (paginable).
 */

type Doc = PDFKit.PDFDocument;

const SERIES: SerieBarras[] = [
  { nombre: 'Teórico (X)', color: '#CBD3DE' },
  { nombre: 'Cobrado (Y)', color: '#203860' },
  { nombre: 'Pendiente (Z)', color: '#6E86AC', rayada: true },
  { nombre: 'Estimado', color: '#385890' },
];
const HUECO = 18;

/** Alto máximo del aviso de omitidas: con muchas, lo que no cabe se corta con "…" (P0 nunca desborda). */
const LINEAS_AVISO = 4;
const PAD_AVISO = 4;

/**
 * P0: título y privada a la izquierda; corrida y meses a la derecha. Abajo, si la corrida "Todas" omitió privadas (DV-7), el aviso
 * "No incluidas: …" resaltado: va dentro de P0 para que siempre salga en la primera página, con su alto medido para `paginar`.
 */
function medirEncabezado(doc: Doc, r: ProyeccionImprimible): BloquePdf {
  const hTitulo = altoLinea(doc, true, 15);
  const hSub = altoLinea(doc, false, 9);
  const altoCabecera = hTitulo + 2 + hSub;
  const anchoAviso = ANCHO_UTIL - 2 * PAD_X;
  const hTextoAviso = r.aviso ? altoTexto(doc, r.aviso, anchoAviso, { negrita: true, tam: 9 }, LINEAS_AVISO) : 0;
  const hAviso = r.aviso ? 6 + hTextoAviso + 2 * PAD_AVISO : 0;
  const mitad = ANCHO_UTIL / 2;
  return {
    elemento: { tipo: 'bloque', id: 'P0', alto: altoCabecera + hAviso },
    dibujar(d, x, y) {
      linea(d, r.encabezado.titulo, x - PAD_X, y, mitad, hTitulo, { negrita: true, tam: 15 });
      linea(d, r.encabezado.subtitulo, x - PAD_X, y + altoCabecera - hSub, mitad, hSub, { tam: 9, color: GRIS });
      linea(d, r.encabezado.corrida, x + mitad, y + altoCabecera - 2 * hSub - 2, mitad + PAD_X, hSub, { negrita: true, tam: 9, align: 'right' });
      linea(d, r.encabezado.periodos, x + mitad, y + altoCabecera - hSub, mitad + PAD_X, hSub, { tam: 9, color: GRIS, align: 'right' });
      if (r.aviso) {
        const ya = y + altoCabecera + 6;
        d.save().rect(x, ya, ANCHO_UTIL, hTextoAviso + 2 * PAD_AVISO).fill(FONDO_RESALTADA).restore();
        parrafo(d, r.aviso, x + PAD_X, ya + PAD_AVISO, anchoAviso, hTextoAviso, { negrita: true, tam: 9 });
      }
    },
  };
}

/** P1: tabla de indicadores (filas) por mes (columnas) y, a la derecha, las barras X / Y / Z / estimado con el rango del estimado. */
function medirIndicadores(doc: Doc, r: ProyeccionImprimible): BloquePdf {
  const anchoIndicador = 160;
  const anchoMes = 128;
  const anchoTabla = anchoIndicador + anchoMes * r.meses.length;
  const anchoGrafica = ANCHO_UTIL - anchoTabla - HUECO;
  const t = medirTabla(
    doc,
    [{ ancho: anchoIndicador, align: 'left' }, ...r.meses.map(() => ({ ancho: anchoMes, align: 'right' as const }))],
    ['Indicador', ...r.meses.map((m) => m.etiqueta)],
    r.indicadores.map((nombre, i) => ({ celdas: [nombre, ...r.meses.map((m) => m.celdas[i])], estilo: nombre.startsWith('Estimado') ? ('resaltada' as const) : undefined })),
  );
  const hTitulo = altoTitulo(doc);
  const nota = 'Y solo existe en el mes en curso (—). En la gráfica, la línea vertical sobre el estimado es su rango.';
  const hNota = 3 + altoTexto(doc, nota, anchoTabla, { tam: TAM_NOTA }, 2);
  const hLeyenda = 2 * (altoLinea(doc, false, 8) + 2);
  const altoCuerpo = Math.max(altoTabla(t) + hNota, 170);
  return {
    elemento: { tipo: 'bloque', id: 'P1', alto: hTitulo + altoCuerpo },
    dibujar(d, x, y) {
      titulo(d, 'Indicadores por mes', x, y, ANCHO_UTIL);
      const y0 = y + hTitulo;
      const fin = dibujarTabla(d, t, x, y0);
      parrafo(d, nota, x, fin + 3, anchoTabla, hNota - 3, { tam: TAM_NOTA, color: GRIS });
      // Leyenda en 2 renglones de 2 series, arriba de la gráfica.
      const xg = x + anchoTabla + HUECO;
      const lh = altoLinea(d, false, 8) + 2;
      SERIES.forEach((s, i) => {
        const lx = xg + (i % 2) * (anchoGrafica / 2);
        const ly = y0 + Math.floor(i / 2) * lh;
        muestraSerie(d, s, lx, ly + (lh - 7) / 2);
        linea(d, s.nombre, lx + 8, ly, anchoGrafica / 2 - 8, lh, { tam: 8 });
      });
      const yBase = y0 + altoCuerpo - 14;
      barrasAgrupadas(d, xg, yBase, anchoGrafica, yBase - (y0 + hLeyenda) - 6, SERIES, r.meses.map((m) => ({
        etiqueta: m.etiqueta,
        barras: [{ valor: m.grafica.x }, { valor: m.grafica.y }, { valor: m.grafica.z }, { valor: m.grafica.estimado, rango: m.grafica.rango }],
      })));
    },
  };
}

/** P2: pastel de lo pendiente del mes en curso con su leyenda-tabla | confianza por mes con la escala de etiquetas. */
function medirRepartoYConfianza(doc: Doc, r: ProyeccionImprimible): BloquePdf {
  const radio = 50;
  const anchoPastel = 2 * radio + 20;
  const leyenda = medirTabla(doc, [{ ancho: 130, align: 'left' }, { ancho: 96, align: 'right' }, { ancho: 56, align: 'right' }], ['Método', 'Monto', '%'], [
    ...r.reparto.segmentos.map((s) => ({ celdas: [s.etiqueta, s.monto, s.porcentaje], muestra: s.metodo })),
    { celdas: ['Total', r.reparto.total, '100.0 %'], estilo: 'total' as const },
  ]);
  const anchoIzq = anchoPastel + leyenda.ancho + 12;
  const anchoDer = ANCHO_UTIL - anchoIzq - HUECO;
  const conf = medirTabla(doc, [{ ancho: anchoDer * 0.4, align: 'left' }, { ancho: anchoDer * 0.3, align: 'right' }, { ancho: anchoDer * 0.3, align: 'left' }], ['Mes', 'Confianza', 'Nivel'], r.confianza.map((celdas) => ({ celdas })));
  const escala = 'Alta: 70 % o más; media: de 40 % a 69.9 %; baja: menos de 40 %. Baja en cada mes siguiente porque se proyecta más lejos.';
  const hEscala = 3 + altoTexto(doc, escala, anchoDer, { tam: TAM_NOTA }, 3);
  const hTitulo = altoTitulo(doc);
  const altoCuerpo = Math.max(2 * radio + 8, altoTabla(leyenda), altoTabla(conf) + hEscala);
  return {
    elemento: { tipo: 'bloque', id: 'P2', alto: hTitulo + altoCuerpo },
    dibujar(d, x, y) {
      titulo(d, r.reparto.titulo, x, y, anchoIzq);
      const y0 = y + hTitulo;
      pastel(d, x + anchoPastel / 2, y0 + 4 + radio, radio, r.reparto.segmentos, 'Nada pendiente');
      dibujarTabla(d, leyenda, x + anchoPastel + 12, y0);
      const xd = x + anchoIzq + HUECO;
      titulo(d, 'Confianza', xd, y, anchoDer);
      const fin = dibujarTabla(d, conf, xd, y0);
      parrafo(d, escala, xd, fin + 3, anchoDer, hEscala - 3, { tam: TAM_NOTA, color: GRIS });
    },
  };
}

/** P3 (varias privadas): el mes en curso por privada, paginable, con su total. */
function medirPrivadas(doc: Doc, r: ProyeccionImprimible): BloquePdf | null {
  if (!r.privadas) return null;
  const anchoNombre = ANCHO_UTIL - 5 * 118;
  const m0 = r.meses[0].celdas;
  const t = medirTabla(
    doc,
    [{ ancho: anchoNombre, align: 'left', recortable: true }, ...Array.from({ length: 5 }, () => ({ ancho: 118, align: 'right' as const }))],
    ['Privada', 'Teórico (X)', 'Cobrado (Y)', 'Pendiente (Z)', 'Estimado', 'Confianza'],
    [...r.privadas.map((celdas) => ({ celdas })), { celdas: ['Total', m0[0], m0[1], m0[2], m0[4], m0[6].replace(/ \(.*\)$/, '')], estilo: 'total' as const }],
  );
  return bloqueTabla(doc, 'P3', `${r.meses[0].etiqueta} por privada`, t, false);
}

/** P4: cohorte (quiénes entran) | supuestos, uno por párrafo. */
function medirSupuestos(doc: Doc, r: ProyeccionImprimible): BloquePdf {
  const anchoIzq = 270;
  const anchoDer = ANCHO_UTIL - anchoIzq - HUECO;
  const cohorte = medirTabla(doc, [{ ancho: anchoIzq * 0.6, align: 'left' }, { ancho: anchoIzq * 0.2, align: 'right' }, { ancho: anchoIzq * 0.2, align: 'right' }], ['Cohorte', 'Cantidad', '%'], [
    ...r.cohorte.filas.map((celdas) => ({ celdas })),
    { celdas: r.cohorte.total, estilo: 'total' as const },
  ]);
  const vineta = 10;
  const altos = r.supuestos.map((s) => altoTexto(doc, s, anchoDer - vineta, { tam: 8.5 }, 5));
  const hTitulo = altoTitulo(doc);
  const altoCuerpo = Math.max(altoTabla(cohorte), altos.reduce((s, a) => s + a + 4, 0));
  return {
    elemento: { tipo: 'bloque', id: 'P4', alto: hTitulo + altoCuerpo },
    dibujar(d, x, y) {
      titulo(d, 'Quiénes entran', x, y, anchoIzq);
      dibujarTabla(d, cohorte, x, y + hTitulo);
      const xd = x + anchoIzq + HUECO;
      titulo(d, 'Supuestos', xd, y, anchoDer);
      let yy = y + hTitulo;
      r.supuestos.forEach((s, i) => {
        linea(d, '•', xd - PAD_X, yy, vineta + 2 * PAD_X, altoLinea(d, false, 8.5), { tam: 8.5 });
        parrafo(d, s, xd + vineta, yy, anchoDer - vineta, altos[i], { tam: 8.5 });
        yy += altos[i] + 4;
      });
    },
  };
}

export function bloquesDeProyeccion(doc: Doc, r: ProyeccionImprimible): BloquePdf[] {
  return [medirEncabezado(doc, r), medirIndicadores(doc, r), medirRepartoYConfianza(doc, r), medirPrivadas(doc, r), medirSupuestos(doc, r)].filter((b): b is BloquePdf => b !== null);
}

/** PDF A4 apaisado de una corrida de la proyección. */
export function renderizarProyeccion(r: ProyeccionImprimible): Promise<Buffer> {
  const doc = nuevoDocumento(r.info.titulo);
  return componer(doc, bloquesDeProyeccion(doc, r), r.pie);
}
