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
  return [
    `Solo residentes. Entran ${quienes} al corriente o con 1 periodo de atraso al inicio de cada periodo; quedan fuera los sacados, cancelados, por activar, sin cobro, sin pagos y con 2 o más periodos de atraso. No se suponen altas ni bajas.`,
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
}

/**
 * Los supuestos de la respuesta de `correr()`, con la misma regla de "varias" que el PDF (`proyeccionImprimible`): más de una privada
 * o alguna omitida (DV-7), aunque quede una sola. Sin privadas calculadas no hay supuestos.
 */
export function supuestosDeResultado(filasPorPrivada: FilaSupuestos[][], omitidas: readonly unknown[]): string[] {
  if (filasPorPrivada.length === 0) return [];
  return supuestosDeCorrida(filasPorPrivada.map((f) => f[0]), filasPorPrivada.length > 1 || omitidas.length > 0);
}
