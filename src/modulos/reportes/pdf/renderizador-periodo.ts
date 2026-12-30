import { columnasApiladas, GRIS, TINTA } from './graficas';
import type { PeriodoImprimible, Tramo } from './periodo-imprimible';
import {
  altoLinea, altoNota, altoTabla, altoTexto, altoTitulo, altoUtil, anchoUtil, bloqueTabla, type BloquePdf, CARTA, componer, dibujarFilas, dibujarTabla, type FilaTabla, fuente,
  type LayoutTabla, linea, LINEA_FILA, medirTabla, nota, nuevoDocumento, PAD_X, parrafo, raya, recortar, SEPARACION, TAM_NOTA, titulo,
} from './renderizador';

/**
 * PDF de los reportes de Mes y Año (spec 054) en carta apaisada, con las piezas del reporte de cierre. Mes: resumen y gráfica en la hoja 1, los días en
 * la 2; sin cobros no hay gráfica y los días siguen en la misma hoja si caben. Año: una hoja, sin gráfica.
 */

type Doc = PDFKit.PDFDocument;

const ANCHO = anchoUtil(CARTA);
const TAM = 8.5;
const ALTO_FILA = 13.2;
const ALTO_GRAFICA = 150;

// ---------- piezas ----------

/** Reparte los tramos en renglones que caben en `ancho`; una palabra más ancha que el renglón se recorta con "…". */
function envolver(doc: Doc, tramos: readonly Tramo[], ancho: number): Tramo[][] {
  const renglones: Tramo[][] = [[]];
  let usado = 0;
  for (const { texto, negrita = false } of tramos) {
    for (const palabra of texto.split(/(?<= )/)) {
      fuente(doc, negrita, TAM);
      const medida = doc.widthOfString(palabra.trimEnd());
      if (usado > 0 && usado + medida > ancho) {
        renglones.push([]);
        usado = 0;
      }
      const t = medida > ancho ? recortar(doc, palabra.trimEnd(), ancho) : palabra;
      const actual = renglones[renglones.length - 1];
      const ultimo = actual.at(-1);
      if (ultimo && ultimo.negrita === negrita) ultimo.texto += t;
      else actual.push({ texto: t, negrita });
      usado += doc.widthOfString(t);
    }
  }
  return renglones;
}

function dibujarRenglones(doc: Doc, renglones: readonly Tramo[][], x: number, y: number): void {
  const h = altoLinea(doc, false, TAM);
  renglones.forEach((tramos, i) => {
    let cx = x;
    for (const t of tramos) {
      linea(doc, t.texto, cx - PAD_X, y + i * h, ANCHO, h, { negrita: t.negrita, tam: TAM });
      cx += fuente(doc, t.negrita ?? false, TAM).widthOfString(t.texto);
    }
  });
}

/** Tabla del ancho pedido: cada columna mide lo que su texto más ancho y el sobrante se reparte parejo, para que ninguna cifra se recorte. */
function tabla(doc: Doc, ancho: number, encabezados: string[], filas: FilaTabla[], izquierda: readonly number[] = [0]): LayoutTabla {
  fuente(doc, true, TAM);
  const conMuestra = filas.some((f) => f.muestra);
  const natural = encabezados.map((e, i) => Math.max(...[e, ...filas.map((f) => f.celdas[i])].map((t) => doc.widthOfString(t))) + 2 * PAD_X + (i === 0 && conMuestra ? 10 : 0));
  const suma = natural.reduce((s, a) => s + a, 0);
  const columnas = natural.map((a, i) => ({
    ancho: suma <= ancho ? a + (ancho - suma) / natural.length : (a * ancho) / suma,
    align: izquierda.includes(i) ? ('left' as const) : ('right' as const),
  }));
  const t = medirTabla(doc, columnas, encabezados, filas);
  return { ...t, altoEncabezado: ALTO_FILA, altosFilas: t.altosFilas.map(() => ALTO_FILA) };
}

// ---------- bloques ----------

function medirEncabezado(doc: Doc, r: PeriodoImprimible): BloquePdf {
  const derecha = 110;
  const hTitulo = altoLinea(doc, true, 14);
  const h = altoLinea(doc, false, TAM);
  const estado = envolver(doc, r.encabezado.estado, ANCHO - derecha - 10);
  const alto = hTitulo + 2 + (estado.length + (r.encabezado.datosDesde ? 1 : 0)) * h + 6;
  return {
    elemento: { tipo: 'bloque', id: 'R0', alto },
    dibujar(d, x, y) {
      linea(d, r.encabezado.titulo, x - PAD_X, y, ANCHO - derecha, hTitulo, { negrita: true, tam: 14 });
      dibujarRenglones(d, estado, x, y + hTitulo + 2);
      if (r.encabezado.datosDesde) linea(d, r.encabezado.datosDesde, x - PAD_X, y + hTitulo + 2 + estado.length * h, ANCHO, h, { tam: TAM, color: GRIS });
      linea(d, 'Generado el', x + ANCHO - derecha, y, derecha + PAD_X, h, { tam: TAM, align: 'right' });
      linea(d, r.encabezado.generadoEl, x + ANCHO - derecha, y + h, derecha + PAD_X, h, { negrita: true, tam: TAM, align: 'right' });
      raya(d, x, y + alto, x + ANCHO, y + alto, 1, TINTA);
    },
  };
}

function medirResumen(doc: Doc, r: PeriodoImprimible): BloquePdf {
  const h = altoLinea(doc, false, TAM);
  const hMonto = altoLinea(doc, false, 15);
  const alto = 7 + h + hMonto + h + 7;
  const anchos = r.resumen.map((c) => {
    const negrita = c.negrita ?? false;
    return Math.max(fuente(doc, negrita, 15).widthOfString(c.monto), fuente(doc, negrita, TAM).widthOfString(c.etiqueta), doc.widthOfString(c.detalle)) + 1;
  });
  const hueco = (ANCHO - 24 - anchos.reduce((s, a) => s + a, 0)) / (anchos.length - 1);
  return {
    elemento: { tipo: 'bloque', id: 'R1', alto },
    dibujar(d, x, y) {
      d.save().rect(x, y, ANCHO, alto).lineWidth(0.75).strokeColor(LINEA_FILA).stroke().restore();
      let cx = x + 12;
      r.resumen.forEach((c, i) => {
        const ancho = anchos[i] + 2 * PAD_X;
        linea(d, c.etiqueta, cx - PAD_X, y + 7, ancho, h, { negrita: c.negrita, tam: TAM });
        linea(d, c.monto, cx - PAD_X, y + 7 + h, ancho, hMonto, { negrita: c.negrita, tam: 15 });
        if (c.detalle) linea(d, c.detalle, cx - PAD_X, y + 7 + h + hMonto, ancho, h, { tam: TAM, color: GRIS });
        cx += anchos[i] + hueco;
      });
    },
  };
}

/** Por forma de pago | Cortes de caja, lado a lado; un solo bloque. */
function medirPagoYCortes(doc: Doc, r: PeriodoImprimible): BloquePdf {
  const hueco = 18;
  const anchoIzq = ((ANCHO - hueco) * 1.35) / 2.35;
  const anchoDer = ANCHO - hueco - anchoIzq;
  const f = r.formaDePago;
  const metodos: FilaTabla[] = f.filas.map((x) => ({ celdas: x.celdas, muestra: x.metodo }));
  const armar = (desglose: FilaTabla[]) =>
    tabla(doc, anchoIzq, ['Método', 'Cobrado', '%', 'Gastos', 'Neto'], [
      ...metodos,
      ...(f.devoluciones ? [{ celdas: ['– Devoluciones', '', '', '', f.devoluciones.total] }, ...desglose] : []),
      { celdas: f.total, estilo: 'total' as const },
      ...(f.ivaIncluido ? [{ celdas: ['IVA incluido', '', '', '', f.ivaIncluido], estilo: 'gris' as const }] : []),
    ]);
  const centro = (l: LayoutTabla) => l.columnas.slice(1, 4).reduce((s, c) => s + c.ancho, 0);
  // Lo devuelto por método va en el mismo renglón; si no cabe (montos grandes o tres métodos), un renglón gris por método, como en Día.
  const devuelto = f.devoluciones?.porMetodo.map((x) => `${x.metodo} ${x.monto}`).join(' · ') ?? '';
  const junto = armar([]);
  const cabe = fuente(doc, false, junto.tam).widthOfString(devuelto) <= centro(junto) - 2 * PAD_X;
  const t = cabe ? junto : armar((f.devoluciones?.porMetodo ?? []).map((x) => ({ celdas: [`  ${x.metodo}`, '', '', '', x.monto], estilo: 'gris' as const })));
  const detalles: { fila: number; texto: string }[] = [
    ...(f.devoluciones && cabe ? [{ fila: metodos.length, texto: devuelto }] : []),
    ...(f.ivaIncluido ? [{ fila: t.filas.length - 1, texto: 'informativo · fuera del total' }] : []),
  ];
  const notas = f.notas.join(' ');
  const hNotas = altoTexto(doc, notas, anchoIzq, { tam: TAM_NOTA }, 4);

  const cortes = tabla(doc, anchoDer, ['', ''], r.cortes.filas.map((celdas) => ({ celdas })));
  const h = altoLinea(doc, false, TAM);
  const parrafos = r.cortes.parrafos.map((p) => envolver(doc, p, anchoDer));
  const hTitulo = altoTitulo(doc);
  const altoDer = altoTabla(cortes) - cortes.altoEncabezado + parrafos.reduce((s, p) => s + 4 + p.length * h, 0) + 1 + altoNota(doc);
  return {
    elemento: { tipo: 'bloque', id: 'R2', alto: hTitulo + Math.max(altoTabla(t) + 4 + hNotas, altoDer) },
    dibujar(d, x, y) {
      titulo(d, 'Por forma de pago', x, y, anchoIzq);
      const yt = y + hTitulo;
      const fin = dibujarTabla(d, t, x, yt);
      for (const q of detalles) linea(d, q.texto, x + t.columnas[0].ancho, yt + ALTO_FILA * (q.fila + 1), centro(t), ALTO_FILA, { tam: t.tam, color: GRIS, align: 'right' });
      parrafo(d, notas, x, fin + 4, anchoIzq, hNotas, { tam: TAM_NOTA, color: GRIS });

      const xd = x + anchoIzq + hueco;
      titulo(d, 'Cortes de caja', xd, y, anchoDer);
      let yd = dibujarFilas(d, cortes, xd, yt, 0, cortes.filas.length);
      for (const p of parrafos) {
        dibujarRenglones(d, p, xd, yd + 4);
        yd += 4 + p.length * h;
      }
      nota(d, xd, yd + 1, anchoDer, r.cortes.nota);
    },
  };
}

/** La gráfica aparta lo que queda de la hoja 1 (`libre`): así los días empiezan siempre en la 2, también a principios de mes. */
function medirGrafica(doc: Doc, g: NonNullable<PeriodoImprimible['grafica']>, libre: number): BloquePdf {
  const hTitulo = altoTitulo(doc);
  return {
    elemento: { tipo: 'bloque', id: 'R3', alto: Math.max(hTitulo + ALTO_GRAFICA + altoNota(doc), libre) },
    dibujar(d, x, y) {
      titulo(d, g.titulo, x, y, ANCHO);
      columnasApiladas(d, x, y + hTitulo, ANCHO, ALTO_GRAFICA, g.columnas);
      nota(d, x, y + hTitulo + ALTO_GRAFICA, ANCHO, g.nota);
    },
  };
}

function medirRenglones(doc: Doc, r: PeriodoImprimible): BloquePdf {
  const { encabezados, filas, total } = r.renglones;
  const ultima = encabezados.length - 1;
  const negritas = [encabezados.indexOf('Cobrado'), encabezados.indexOf('Neto')];
  const t = tabla(
    doc, ANCHO, encabezados,
    [...filas.map((f): FilaTabla => (f.vacia ? { celdas: f.celdas, estilo: 'gris' } : { celdas: f.celdas, negritas: f.sinCerrar ? [...negritas, ultima] : negritas })), { celdas: total, estilo: 'total' }],
    encabezados[ultima] === 'Corte' ? [0, ultima] : [0],
  );
  const b = bloqueTabla(doc, 'R4', r.renglones.titulo, t, r.renglones.nota);
  // La tabla empieza donde quepa entera: si no cabe bajo el resumen, va completa en la hoja siguiente.
  if (b.elemento.tipo === 'tabla') b.elemento.filasMinimas = t.filas.length;
  return b;
}

/** Los bloques del reporte en orden, ya medidos sobre `doc`. */
export function bloquesDelPeriodo(doc: Doc, r: PeriodoImprimible): BloquePdf[] {
  const arriba = [medirEncabezado(doc, r), medirResumen(doc, r), medirPagoYCortes(doc, r)];
  const usado = arriba.reduce((s, b) => s + (b.elemento.tipo === 'tabla' ? 0 : b.elemento.alto) + SEPARACION, 0);
  return [...arriba, ...(r.grafica ? [medirGrafica(doc, r.grafica, altoUtil(CARTA) - usado)] : []), medirRenglones(doc, r)];
}

/** PDF carta apaisado del reporte de Mes o de Año. */
export function renderizarPeriodo(r: PeriodoImprimible): Promise<Buffer> {
  const doc = nuevoDocumento(r.info.titulo, CARTA);
  const bloques = bloquesDelPeriodo(doc, r);
  const { antes, privada, despues } = r.pie;
  fuente(doc, false, TAM_NOTA);
  // 70 pt: «Página n de m» y su separación.
  const libre = ANCHO - 70 - doc.widthOfString(antes) - doc.widthOfString(despues);
  return componer(doc, bloques, `${antes}${recortar(doc, privada, libre)}${despues}`, CARTA);
}
