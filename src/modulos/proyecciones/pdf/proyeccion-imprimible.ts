import { porcentajeDecimas } from '../../../core/reporte-cierre';
import {
  etiquetaConfianza, type FuenteMezcla, type MesProyectado, type MetodoReparto, type MontosPorMetodo, repartoPorMetodo, type ResultadoProyeccion,
  totalDePrivadas,
} from '../../../core/proyeccion';
import type { MetodoGrafica } from '../../reportes/pdf/graficas';
import { dinero, fechaCorta, mesCorto, porcentaje, RAYA } from '../../reportes/pdf/reporte-imprimible';

/**
 * La corrida de la proyección ya formateada para el PDF ejecutivo (spec 014, R-8, D-12, D-15): sale solo de las filas guardadas en
 * `proyecciones_historial` (reimprimir da lo mismo aunque cambien tickets o tarifas). Mismo formato que el reporte de cierre (H-8):
 * dinero con centavos y un decimal solo en porcentajes.
 */

/** Una fila guardada (las columnas de `proyecciones_historial` que el PDF usa). */
export interface FilaGuardada {
  mesObjetivo: string;
  horizonte: number;
  xCentavos: number;
  yCentavos: number | null;
  zCentavos: number;
  probableCentavos: number;
  rangoMinCentavos: number;
  rangoMaxCentavos: number;
  confianzaDecimas: number;
  conteos: ResultadoProyeccion['conteos'];
  mezcla: { fuente: FuenteMezcla; ytd: MontosPorMetodo; anioAnterior: MontosPorMetodo };
  parametros: {
    errorDecimas: number;
    diaInicioPeriodo: number;
    modalidad: 'por_tag' | 'por_unidad';
    origenes: number;
    pGrupoDecimas: { al_corriente: number; atraso: number };
  };
}

export interface CorridaGuardada {
  fechaCorrida: string;
  /** Una o varias (corrida "Todas"), por nombre; cada una con sus 3 filas en orden de horizonte. */
  privadas: { nombre: string; filas: FilaGuardada[] }[];
  /** DV-7: nombres de las privadas que la corrida "Todas" dejó fuera por no tener tarifa vigente (guardados en la corrida). */
  omitidas: string[];
}

export interface MetaImpresion {
  generadoEl: { fecha: string; hora: string };
  generadoPor: string;
}

export interface MesImprimible {
  etiqueta: string;
  /** Textos de la tabla de indicadores, en el orden de `INDICADORES`. */
  celdas: string[];
  grafica: { x: number; y: number | null; z: number; estimado: number; rango: [number, number] };
}

export interface ProyeccionImprimible {
  info: { titulo: string };
  encabezado: { titulo: string; subtitulo: string; corrida: string; periodos: string };
  /** DV-7: "No incluidas: …" en la primera página si la corrida "Todas" omitió privadas; nulo si no. */
  aviso: string | null;
  indicadores: string[];
  meses: MesImprimible[];
  reparto: { titulo: string; total: string; segmentos: { metodo: MetodoGrafica; etiqueta: string; monto: string; porcentaje: string; centavos: number }[] };
  confianza: string[][];
  /** Solo en una corrida de varias privadas. */
  privadas: string[][] | null;
  cohorte: { filas: string[][]; total: string[] };
  supuestos: string[];
  pie: string;
}

export const INDICADORES = ['Recaudación teórica (X)', 'Cobrado en caja (Y)', 'Pendiente teórico (Z)', 'Probable de lo pendiente', 'Estimado (Y + probable)', 'Rango del estimado', 'Confianza'];
const ETIQUETA: Record<MetodoReparto, string> = { efectivo: 'Efectivo', tarjeta: 'Tarjeta', transferencia: 'Transferencia', sin_metodo: 'Sin método asignado' };
const NIVEL = { alta: 'alta', media: 'media', baja: 'baja' } as const;

/** La fila guardada como `MesProyectado` (el reparto se recalcula exacto con la mezcla guardada). */
function aMes(f: FilaGuardada): MesProyectado {
  const base = f.yCentavos ?? 0;
  return {
    mes: f.mesObjetivo.slice(0, 7),
    horizonte: f.horizonte as 1 | 2 | 3,
    xCentavos: f.xCentavos,
    yCentavos: f.yCentavos,
    zCentavos: f.zCentavos,
    probableCentavos: f.probableCentavos,
    estimadoCentavos: base + f.probableCentavos,
    rangoMinCentavos: f.rangoMinCentavos,
    rangoMaxCentavos: f.rangoMaxCentavos,
    errorDecimas: f.parametros.errorDecimas,
    confianzaDecimas: f.confianzaDecimas,
    etiqueta: etiquetaConfianza(f.confianzaDecimas),
    reparto: repartoPorMetodo(f.zCentavos, f.mezcla).segmentos,
  };
}

const confianzaTexto = (decimas: number) => `${porcentaje(decimas)} (${NIVEL[etiquetaConfianza(decimas)]})`;

export function proyeccionImprimible(c: CorridaGuardada, meta: MetaImpresion): ProyeccionImprimible {
  if (c.privadas.length === 0) throw new RangeError('la corrida no tiene privadas');
  // Con omitidas la corrida fue "Todas" aunque solo quede una privada: se imprime como tal (total y tabla por privada).
  const varias = c.privadas.length > 1 || c.omitidas.length > 0;
  const porPrivada = c.privadas.map((p) => p.filas.map(aMes));
  const etiquetas = porPrivada[0].map((m) => mesCorto(m.mes));
  // Una privada: sus meses; varias: el total por horizonte (D-9).
  const meses = varias
    ? totalDePrivadas(porPrivada.map((meses) => ({ meses }))).map((t, i) => ({ ...t, mes: porPrivada[0][i].mes }))
    : porPrivada[0];
  const primera = c.privadas[0].filas[0];

  const mesesImprimibles: MesImprimible[] = meses.map((m, i) => ({
    etiqueta: etiquetas[i],
    celdas: [
      dinero(m.xCentavos),
      m.yCentavos === null ? RAYA : dinero(m.yCentavos),
      dinero(m.zCentavos),
      dinero(m.probableCentavos),
      dinero(m.estimadoCentavos),
      `${dinero(m.rangoMinCentavos)} a ${dinero(m.rangoMaxCentavos)}`,
      confianzaTexto(m.confianzaDecimas),
    ],
    grafica: { x: m.xCentavos, y: m.yCentavos, z: m.zCentavos, estimado: m.estimadoCentavos, rango: [m.rangoMinCentavos, m.rangoMaxCentavos] },
  }));

  const m0 = meses[0];
  const segmentos = m0.reparto
    .filter((s) => s.metodo !== 'sin_metodo' || s.centavos > 0)
    .map((s) => ({ metodo: s.metodo, etiqueta: ETIQUETA[s.metodo], monto: dinero(s.centavos), porcentaje: porcentaje(s.porcentajeDecimas), centavos: s.centavos }));

  // Cohorte sumada entre privadas, con sus porcentajes recalculados.
  const conteos = c.privadas.map((p) => p.filas[0].conteos);
  const suma = (f: (k: ResultadoProyeccion['conteos']) => number) => conteos.reduce((s, k) => s + f(k), 0);
  const cohorte = suma((k) => k.alCorriente + k.atraso);
  const ex = (motivo: keyof ResultadoProyeccion['conteos']['excluidos']) => suma((k) => k.excluidos[motivo]);
  const filaCohorte = (etiqueta: string, n: number): string[] => [etiqueta, n.toLocaleString('en-US'), porcentaje(porcentajeDecimas(n, cohorte))];
  const excluidos = ex('sacado') + ex('cancelado') + ex('pendiente_activar') + ex('sin_cobro') + ex('sin_pago') + ex('atraso_2_o_mas');

  const fuentes = new Set(c.privadas.map((p) => p.filas[0].mezcla.fuente));
  const mezcla = fuentes.size > 1
    ? 'según la mezcla de cada privada'
    : { ytd: 'según la mezcla por método del año a la fecha', anio_anterior: 'según la mezcla por método del año anterior (aún no hay cobros este año)', sin_historial: 'como "sin método asignado" (aún no hay cobros con qué medir la mezcla)' }[primera.mezcla.fuente];
  const porCasa = c.privadas.some((p) => p.filas[0].parametros.modalidad === 'por_unidad');
  const unidad = porCasa ? (varias ? 'TAGs (o casas, donde se cobra por casa)' : 'casas') : 'TAGs';
  const supuestos = [
    `Solo residentes. Entran los ${unidad} al corriente o con 1 periodo de atraso al inicio de cada periodo; quedan fuera los sacados, cancelados, por activar, sin cobro, sin pagos y con 2 o más periodos de atraso. No se suponen altas ni bajas.`,
    'X es lo que esa cohorte paga habitualmente (el patrón de sus últimos pagos por la tarifa vigente). Y es lo cobrado en caja en el periodo, sin IVA y neto de descuentos. Z es la parte de X de quienes aún no pagan en el periodo: no es X menos Y.',
    'Estimado = Y + lo probable de Z; el rango sale del error de los meses anteriores. Con adelantos o anualidades Y puede pasar de X, y con ello el estimado.',
    `Reparto de lo pendiente: 50 % por transferencia fijo y el otro 50 % ${mezcla}.`,
    varias
      ? 'La probabilidad de pago y el error se miden en cada privada con sus propios pagos; la confianza total se pondera por X y baja en cada mes siguiente.'
      : `Probabilidad de pago: ${porcentaje(primera.parametros.pGrupoDecimas.al_corriente)} al corriente y ${porcentaje(primera.parametros.pGrupoDecimas.atraso)} con 1 periodo de atraso. ` +
        `Confianza medida contra ${primera.parametros.origenes} ${primera.parametros.origenes === 1 ? 'periodo anterior' : 'periodos anteriores'}` +
        `${primera.parametros.origenes < 3 ? ' (con menos de 3 se supone un error del 50 %)' : ''}; baja en cada mes siguiente.`,
    varias ? 'Cada mes es el periodo de cobro de cada privada, anclado a su día de inicio.' : `Cada mes es el periodo de cobro que inicia el día ${primera.parametros.diaInicioPeriodo}.`,
  ];

  const nombre = varias ? `Todas las privadas (${c.privadas.length})` : c.privadas[0].nombre;
  return {
    info: { titulo: `Proyección de ingresos · ${nombre}` },
    encabezado: {
      titulo: 'Proyección de ingresos',
      subtitulo: varias ? nombre : `${nombre} · ${porCasa ? 'cobro por casa' : 'cobro por TAG'}`,
      corrida: `Corrida del ${fechaCorta(c.fechaCorrida)}`,
      periodos: `${etiquetas[0]} a ${etiquetas[etiquetas.length - 1]}`,
    },
    aviso: c.omitidas.length > 0 ? `No incluidas: ${c.omitidas.map((n) => `${n} (sin tarifa vigente)`).join(', ')}.` : null,
    indicadores: INDICADORES,
    meses: mesesImprimibles,
    reparto: { titulo: `Lo pendiente (Z) de ${etiquetas[0]} por método`, total: dinero(m0.zCentavos), segmentos },
    confianza: meses.map((m, i) => [etiquetas[i], porcentaje(m.confianzaDecimas), NIVEL[etiquetaConfianza(m.confianzaDecimas)]]),
    privadas: varias
      ? c.privadas.map((p, i) => {
          const m = porPrivada[i][0];
          return [p.nombre, dinero(m.xCentavos), dinero(m.yCentavos ?? 0), dinero(m.zCentavos), dinero(m.estimadoCentavos), porcentaje(m.confianzaDecimas)];
        })
      : null,
    cohorte: {
      filas: [
        filaCohorte('Al corriente', suma((k) => k.alCorriente)),
        filaCohorte('Con 1 periodo de atraso', suma((k) => k.atraso)),
        filaCohorte('Con algún pago atípico (más de 24 meses)', suma((k) => k.outliers)),
      ],
      total: ['En la proyección', cohorte.toLocaleString('en-US'), porcentaje(cohorte === 0 ? 0 : 1000)],
    },
    supuestos: [...supuestos, `Fuera de la proyección: ${excluidos.toLocaleString('en-US')} (${[
      ['sacados', ex('sacado')], ['cancelados', ex('cancelado')], ['por activar', ex('pendiente_activar')], ['sin cobro', ex('sin_cobro')],
      ['sin pagos', ex('sin_pago')], ['con 2 o más periodos de atraso', ex('atraso_2_o_mas')],
    ].map(([t, n]) => `${t} ${n}`).join(', ')}).`],
    pie: `Proyección de ingresos · ${nombre} · corrida del ${fechaCorta(c.fechaCorrida)} · Generado el ${fechaCorta(meta.generadoEl.fecha)}, ${meta.generadoEl.hora} por ${meta.generadoPor}`,
  };
}
