/**
 * Paginación pura del reporte de cierre (spec 012, R-8, D-7). Mide antes de dibujar: el renderizador pdfkit (T-1b)
 * solo coloca lo que este plan le dice, sin `addPage` incondicional.
 * - Salta de página solo si el elemento no cabe y la página ya tiene contenido.
 * - Un título va con su siguiente elemento (para una tabla: con su encabezado y la primera fila).
 * - Las tablas se parten por fila y repiten el encabezado en cada página.
 * - Una tabla empieza en una página solo si caben su encabezado y `filasMinimas` filas (o todas, si son menos).
 * - Con `ultimaFilaEsTotal`, un tramo nuevo nunca lleva sola la fila total: baja con ella la fila anterior.
 * - Nunca hay una página vacía: una página nace solo para colocar algo.
 * Un elemento más alto que la página se coloca en una página propia y se marca `desborda`.
 */

export type Elemento =
  | { tipo: 'titulo'; id: string; alto: number }
  | { tipo: 'bloque'; id: string; alto: number }
  | {
      tipo: 'tabla';
      id: string;
      altoEncabezado: number;
      altosFilas: readonly number[];
      /** Filas que deben caber junto al encabezado para empezar la tabla en una página (entero >= 1; por omisión 1). */
      filasMinimas?: number;
      /** La última fila es el total: nunca abre sola un tramo nuevo. */
      ultimaFilaEsTotal?: boolean;
    };

export interface Colocado {
  id: string;
  tipo: Elemento['tipo'];
  /** Desde el borde superior del área útil. */
  y: number;
  alto: number;
  /** Solo tablas: filas [desde, hasta) de este tramo; el encabezado va siempre. */
  filas?: { desde: number; hasta: number };
  /** Solo tablas: el tramo sigue una tabla empezada en una página anterior. */
  continuacion?: boolean;
  desborda?: true;
}

export interface Pagina {
  elementos: Colocado[];
}

export interface OpcionesPaginacion {
  /** Alto del área útil de la página (sin márgenes, encabezado ni pie). */
  altoPagina: number;
  /** Espacio entre elementos de una misma página; no se aplica arriba de la página. */
  separacion?: number;
}

export function paginar(elementos: readonly Elemento[], opciones: OpcionesPaginacion): Pagina[] {
  const { altoPagina, separacion = 0 } = opciones;
  medida('altoPagina', altoPagina);
  if (altoPagina === 0) throw new RangeError('altoPagina debe ser mayor que 0');
  medida('separacion', separacion);
  for (const e of elementos) {
    if (e.tipo === 'tabla') {
      medida(`${e.id}.altoEncabezado`, e.altoEncabezado);
      e.altosFilas.forEach((a, i) => medida(`${e.id}.altosFilas[${i}]`, a));
      if (e.filasMinimas !== undefined && !(Number.isInteger(e.filasMinimas) && e.filasMinimas >= 1))
        throw new RangeError(`${e.id}.filasMinimas debe ser un entero mayor o igual que 1`);
    } else medida(`${e.id}.alto`, e.alto);
  }

  const paginas: Pagina[] = [];
  let actual: Colocado[] | null = null;
  let fondo = 0;
  /** El elemento anterior fue un título que ya reservó lugar para este: no se separa de él. */
  let trasTitulo = false;

  const conContenido = (): boolean => actual !== null && actual.length > 0;
  const inicio = (): number => (conContenido() ? fondo + separacion : 0);
  const cabe = (alto: number): boolean => inicio() + alto <= altoPagina;
  const saltar = (): void => {
    actual = null;
  };
  const colocar = (c: Omit<Colocado, 'y'>): void => {
    const y = inicio();
    if (actual === null) {
      actual = [];
      paginas.push({ elementos: actual });
    }
    const colocado: Colocado = { ...c, y };
    if (y + c.alto > altoPagina) colocado.desborda = true;
    actual.push(colocado);
    fondo = y + c.alto;
  };
  /** Lo mínimo que debe quedar junto: el bloque completo, o el encabezado y las primeras `filasMinimas` filas de una tabla. */
  const minimo = (e: Elemento): number =>
    e.tipo === 'tabla' ? e.altosFilas.slice(0, e.filasMinimas ?? 1).reduce((s, a) => s + a, e.altoEncabezado) : e.alto;
  /** Un título (o una cadena de títulos) reserva lugar para sí y para lo mínimo del elemento que encabeza. */
  const necesario = (i: number): number => {
    let alto = minimo(elementos[i]);
    while (elementos[i].tipo === 'titulo' && i + 1 < elementos.length) alto += separacion + minimo(elementos[++i]);
    return alto;
  };

  elementos.forEach((e, i) => {
    if (e.tipo === 'tabla') {
      let desde = 0;
      do {
        // Solo el primer tramo puede compartir página: los de continuación empiezan siempre en una página nueva.
        if (!trasTitulo && conContenido() && !cabe(minimo(e))) saltar();
        // Primer tramo en una página con contenido previo. Bajo un título no aplica: saltar dejaría el título huérfano
        // (en el reporte no se da: los títulos de B4 y B6 van en `altoEncabezado`).
        const compartida = desde === 0 && !trasTitulo && conContenido();
        trasTitulo = false;
        const y = inicio();
        let alto = e.altoEncabezado;
        let hasta = desde;
        while (hasta < e.altosFilas.length && y + alto + e.altosFilas[hasta] <= altoPagina) alto += e.altosFilas[hasta++];
        // Ni una fila cabe en una página vacía (o bajo su título): se coloca una (desborda) para avanzar.
        if (hasta === desde && desde < e.altosFilas.length) alto += e.altosFilas[hasta++];
        // El total quedaría solo en el tramo siguiente: baja con él la fila anterior si aquí queda al menos una.
        if (e.ultimaFilaEsTotal && hasta === e.altosFilas.length - 1 && hasta - desde >= 2) alto -= e.altosFilas[--hasta];
        // Si eso deja el primer tramo bajo su mínimo, gana `filasMinimas`: la tabla entera salta de página.
        if (compartida && hasta - desde < Math.min(e.altosFilas.length, e.filasMinimas ?? 1)) {
          saltar();
          continue;
        }
        colocar({ id: e.id, tipo: 'tabla', alto, filas: { desde, hasta }, ...(desde > 0 ? { continuacion: true } : {}) });
        if (hasta < e.altosFilas.length) saltar();
        desde = hasta;
      } while (desde < e.altosFilas.length);
      return;
    }
    if (!trasTitulo && conContenido() && !cabe(necesario(i))) saltar();
    colocar({ id: e.id, tipo: e.tipo, alto: e.alto });
    trasTitulo = e.tipo === 'titulo';
  });
  return paginas;
}

function medida(campo: string, x: number): void {
  if (!Number.isFinite(x) || x < 0) throw new RangeError(`${campo} debe ser una medida finita no negativa`);
}
