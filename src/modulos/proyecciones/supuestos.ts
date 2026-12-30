import { METODOS } from '../../core/metodos-pago';
import { aplicaConMetodo } from '../../core/promos';
import type { Metodo } from '../../core/tipos';
import { porcentaje } from '../reportes/pdf/reporte-imprimible';
import type { FilaGuardada } from './pdf/proyeccion-imprimible';

/** Lo que los supuestos leen de la primera fila (horizonte 1) de cada privada de la corrida. */
export type FilaSupuestos = Pick<FilaGuardada, 'mezcla' | 'parametros'>;

/**
 * Los supuestos de una corrida (spec 014, R-8), una sola fuente para el PDF (`proyeccionImprimible`) y la pantalla
 * (`ProyeccionDto.supuestos`). Sin "Fuera de la proyección": ese renglón sale de los conteos y lo arma cada consumidor.
 * `varias`: la corrida se lee como "Todas" (más de una privada, o alguna omitida aunque quede una).
 */
export function supuestosDeCorrida(primeras: FilaSupuestos[], varias: boolean): string[] {
  if (primeras.length === 0) throw new RangeError('la corrida no tiene privadas');
  const primera = primeras[0];
  const fuentes = new Set(primeras.map((f) => f.mezcla.fuente));
  const mezcla = fuentes.size > 1
    ? 'según la mezcla de cada privada'
    : { ytd: 'según la mezcla por método del año a la fecha', anio_anterior: 'según la mezcla por método del año anterior (aún no hay cobros este año)', sin_historial: 'como "sin método asignado" (aún no hay cobros con qué medir la mezcla)' }[primera.mezcla.fuente];
  const porCasa = primeras.some((f) => f.parametros.modalidad === 'por_unidad');
  const quienes = porCasa ? (varias ? 'los TAGs (o casas, donde se cobra por casa)' : 'las casas') : 'los TAGs';
  const anual = supuestoAnualidad(primeras, varias);
  // Spec 025 (modelo 3): Y siempre sumó también los tickets en línea, nunca el cargo por servicio; las corridas anteriores conservan su texto.
  const y = primeras.every((f) => (f.parametros.modelo ?? 0) >= 3)
    ? 'Y es lo cobrado en caja y en línea en el periodo, sin IVA, sin el cargo por servicio y neto de descuentos.'
    : 'Y es lo cobrado en caja en el periodo, sin IVA y neto de descuentos.';
  return [
    `Solo residentes. Entran ${quienes} al corriente o con 1 periodo de atraso al inicio de cada periodo; quedan fuera los sacados, cancelados, por activar, sin cobro, sin pagos y con 2 o más periodos de atraso. No se suponen altas ni bajas.`,
    `X es lo que esa cohorte paga habitualmente (el patrón de sus últimos pagos por la tarifa vigente). ${y} Z es la parte de X de quienes aún no pagan en el periodo: no es X menos Y.`,
    'Estimado = Y + lo probable de Z; el rango sale del error de los meses anteriores. Con adelantos o anualidades Y puede pasar de X, y con ello el estimado.',
    `Reparto de lo pendiente: 50 % por transferencia fijo y el otro 50 % ${mezcla}.`,
    varias
      ? 'La probabilidad de pago y el error se miden en cada privada con sus propios pagos; la confianza total se pondera por X y baja en cada mes siguiente.'
      : `Probabilidad de pago: ${porcentaje(primera.parametros.pGrupoDecimas.al_corriente)} al corriente y ${porcentaje(primera.parametros.pGrupoDecimas.atraso)} con 1 periodo de atraso. ` +
        `Confianza medida contra ${primera.parametros.origenes} ${primera.parametros.origenes === 1 ? 'periodo anterior' : 'periodos anteriores'}` +
        `${primera.parametros.origenes < 3 ? ' (con menos de 3 se supone un error del 50 %)' : ''}; baja en cada mes siguiente.`,
    varias ? 'Cada mes es el periodo de cobro de cada privada, anclado a su día de inicio.' : `Cada mes es el periodo de cobro que inicia el día ${primera.parametros.diaInicioPeriodo}.`,
    ...(anual === null ? [] : [anual]),
  ];
}

const NOMBRE_METODO: Record<Metodo, string> = { efectivo: 'efectivo', tarjeta: 'tarjeta', transferencia: 'transferencia', en_linea: 'en línea' };
const alguno = (metodos: readonly Metodo[]): string => new Intl.ListFormat('es', { type: 'disjunction' }).format(metodos.map((m) => NOMBRE_METODO[m]));

/**
 * Cuánto vale la anualidad y con qué muestra. Solo si alguna privada cobra por TAG (por casa no hay anualidad) y su corrida lo trae: una
 * corrida guardada se reimprime con los supuestos de su modelo (SCRUM-62, modelo 4: la parte que paga con un método sin mes de regalo;
 * spec 025, modelo 3: solo la parte en línea; modelo 2: ninguno).
 */
function supuestoAnualidad(primeras: FilaSupuestos[], varias: boolean): string | null {
  const conAnual = primeras.filter((f) => f.parametros.modalidad === 'por_tag' && f.parametros.pAnualEnLineaDecimas !== undefined);
  if (conAnual.length === 0) return null;
  if (conAnual.some((f) => f.parametros.pAnualSinPromoDecimas !== undefined)) return supuestoAnualidadPorMetodo(conAnual, varias);
  if (varias) return 'Anualidad: en línea vale siempre 12 meses, sin promo; la parte que se paga en línea se mide en cada privada con sus anualidades de los últimos 12 periodos.';
  const { anualidadMesesCobrados: amc, pAnualEnLineaDecimas: p, anualidades: a } = conAnual[0].parametros;
  const caja = `Anualidad: en caja vale ${amc ?? 12} meses y en línea siempre 12, sin promo.`;
  return a === undefined || a.total === 0
    ? `${caja} No hubo anualidades en los últimos 12 periodos: se suponen todas en caja.`
    : `${caja} Se supone que el ${porcentaje(p as number)} se paga en línea (${a.enLinea} de ${a.total} en los últimos 12 periodos).`;
}

function supuestoAnualidadPorMetodo(conAnual: FilaSupuestos[], varias: boolean): string {
  if (varias) return 'Anualidad: vale 11 meses si se paga con un método que acepta el mes de regalo vigente y 12 si no; cuántas pagan 12 se mide en cada privada con sus anualidades de los últimos 12 periodos.';
  const { pAnualSinPromoDecimas: p = 0, anualidades: a, metodosMesRegalo: regalo = [] } = conAnual[0].parametros;
  if (regalo.length === 0) return 'Anualidad: vale 12 meses con cualquier método; el mes de regalo no está vigente.';
  // En línea nunca lleva la promo: siempre está en `resto`.
  const resto = METODOS.filter((m) => !aplicaConMetodo(regalo, m));
  const vale = `Anualidad: por el mes de regalo vale 11 meses con ${alguno(regalo)} y 12 ${resto.length > 1 ? 'con ' : ''}${alguno(resto)}.`;
  return a === undefined || a.total === 0
    ? `${vale} No hubo anualidades en los últimos 12 periodos: se supone que todas llevan el mes de regalo.`
    : `${vale} Se supone que el ${porcentaje(p)} paga 12 (${a.sinPromo} de ${a.total} en los últimos 12 periodos).`;
}

/**
 * Los supuestos de la respuesta de `correr()`, con la misma regla de "varias" que el PDF (`proyeccionImprimible`): más de una privada
 * o alguna omitida (DV-7), aunque quede una sola. Sin privadas calculadas no hay supuestos.
 */
export function supuestosDeResultado(filasPorPrivada: FilaSupuestos[][], omitidas: readonly unknown[]): string[] {
  if (filasPorPrivada.length === 0) return [];
  return supuestosDeCorrida(filasPorPrivada.map((f) => f[0]), filasPorPrivada.length > 1 || omitidas.length > 0);
}
