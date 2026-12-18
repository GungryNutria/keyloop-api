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
