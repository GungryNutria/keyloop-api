/** Las expresiones SQL de las que sale la etiqueta (columnas o parámetros ya tipados). */
export interface ColumnasSuspension {
  pagadoHasta: string;
  sinCobro: string;
  hoy: string;
  gracia: string;
  aviso: string;
  dia: string;
  diasPagar: string;
}

/**
 * Equivalente SQL de `suspension` (`core/estado-cobranza.ts`; spec 017, D-3): NULL salvo en SUSPENDER (sobrecarga
 * `estado_cobranza` de 7 argumentos); 'MOROSO' si los periodos de atraso al corte (mes de hoy − (D + N) menos el mes
 * pagado, como `atrasoAlCorte`) menos la gracia son 2 o más; si no, 'SUSPENDIDO'. Lo usa el filtro `estado` de la
 * búsqueda, que se aplica antes del límite de 10. Cambia junto con la regla TS: `test/suspension.e2e-spec.ts`
 * compara las dos en la matriz de bordes.
 */
export function sqlSuspension(c: ColumnasSuspension): string {
  const corte = `(${c.hoy} - (${c.dia} + ${c.diasPagar}))`;
  const atraso = `((EXTRACT(YEAR FROM ${corte}) * 12 + EXTRACT(MONTH FROM ${corte})) - (EXTRACT(YEAR FROM ${c.pagadoHasta}) * 12 + EXTRACT(MONTH FROM ${c.pagadoHasta})))`;
  return `CASE WHEN estado_cobranza(${c.pagadoHasta}, ${c.sinCobro}, ${c.hoy}, ${c.gracia}, ${c.aviso}, ${c.dia}, ${c.diasPagar}) <> 'SUSPENDER' THEN NULL
    WHEN ${atraso} - ${c.gracia} >= 2 THEN 'MOROSO' ELSE 'SUSPENDIDO' END`;
}

/**
 * El estado hoy de un TAG activo (`g`, con su privada `pr`) para filtrar titulares: lo usan el filtro `estado` de `GET /busqueda` y la lista de
 * `GET /titulares` (spec 056). `hoy` es la expresión SQL de la fecha y `diasPagar` la de los días para pagar de hoy (`diasAlCorte`, con el corte
 * recorrido por el calendario): va como parámetro, nunca `privadas.dias_para_pagar`, que daría un corte distinto al de la ficha (SCRUM-92).
 * - `suspendido` (spec 019): con suspensión vigente (lo suspendió un supervisor o administrador).
 * - `moroso`: cualquier SUSPENDER, desde el primer corte (decisión del Chief del 2026-12-18), sin suspensión vigente. Un reanudado en su
 *   periodo no es Moroso aunque haya pasado el corte (`reanudado_vigente`).
 * - `sinPagos`: nunca ha pagado (SIN_PAGO).
 * Cambia junto con `resumenDeTags` (`titulares/estado-tags.ts`): `test/titulares-lista.e2e-spec.ts` compara las dos.
 */
export function sqlEstadoTag(hoy: string, diasPagar: string): { moroso: string; suspendido: string; sinPagos: string } {
  const suspendido = `suspendido_vigente(g.suspendido_desde, ${hoy}, pr.dia_inicio_periodo)`;
  const reanudado = `reanudado_vigente(g.reanudado_periodo, g.pagado_hasta, ${hoy}, pr.dia_inicio_periodo)`;
  const etiqueta = sqlSuspension({ pagadoHasta: 'g.pagado_hasta', sinCobro: 'g.sin_cobro', hoy, gracia: 'pr.meses_gracia', aviso: 'pr.dias_aviso', dia: 'pr.dia_inicio_periodo', diasPagar });
  return {
    suspendido,
    moroso: `(NOT ${suspendido} AND NOT ${reanudado} AND (${etiqueta}) IN ('SUSPENDIDO', 'MOROSO'))`,
    sinPagos: '(g.pagado_hasta IS NULL AND NOT g.sin_cobro)',
  };
}
