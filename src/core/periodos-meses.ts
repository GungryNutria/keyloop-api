import { compararMeses, esMes, siguienteMes, type Mes } from './meses';

/** Un tramo de meses cubiertos, `AAAA-MM` en ambos extremos (iguales si es un solo mes). */
export interface PeriodoMeses {
  desde: Mes;
  hasta: Mes;
}

/**
 * Spec 037 (R-3): une los tramos de meses de los renglones de un ticket. Contiguos (dic y ene) o traslapados (dic-feb y ene-mar) se
 * vuelven uno; con un hueco de al menos un mes quedan separados. Sale ordenado por `desde`. Ejemplos:
 * - TAG A dic 2026 y TAG B dic 2026-mar 2027 → `dic 2026 – mar 2027`.
 * - TAG A oct 2026 y TAG B dic 2026 → `oct 2026`, `dic 2026` (septiembre... noviembre queda sin cubrir).
 * Un tramo con extremos que no son `AAAA-MM` lanza `RangeError`; uno invertido (`hasta` antes de `desde`) es un dato corrupto que se
 * descarta en vez de tumbar el reporte entero (los conceptos del ticket siguen saliendo).
 */
export function unirPeriodos(tramos: readonly PeriodoMeses[]): PeriodoMeses[] {
  for (const t of tramos) if (!esMes(t.desde) || !esMes(t.hasta)) throw new RangeError(`tramo de meses inválido: ${t.desde} – ${t.hasta}`);
  const validos = tramos.filter((t) => compararMeses(t.desde, t.hasta) <= 0).sort((a, b) => compararMeses(a.desde, b.desde) || compararMeses(a.hasta, b.hasta));
  const unidos: PeriodoMeses[] = [];
  for (const t of validos) {
    const ultimo = unidos[unidos.length - 1];
    if (ultimo && compararMeses(t.desde, siguienteMes(ultimo.hasta)) <= 0) {
      if (compararMeses(t.hasta, ultimo.hasta) > 0) ultimo.hasta = t.hasta;
    } else unidos.push({ desde: t.desde, hasta: t.hasta });
  }
  return unidos;
}
