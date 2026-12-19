import type { Fecha } from '../../core/meses';

const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];

/** `2026-12-15` → `15 dic 2026`, como en la plantilla aprobada (mockup 04). */
export function fechaAviso(f: Fecha): string {
  const [a, m, d] = f.split('-');
  return `${Number(d)} ${MESES[Number(m) - 1]} ${a}`;
}

/** Variable {{2}} de `aviso_vencimiento_con_adeudo`: «del TAG 20000003», «de los TAGs 20000001 y 20000002», «de los TAGs a, b y c». */
export function pagoDeTags(numeros: string[]): string {
  if (numeros.length === 1) return `del TAG ${numeros[0]}`;
  return `de los TAGs ${numeros.slice(0, -1).join(', ')} y ${numeros[numeros.length - 1]}`;
}

/** Centavos → `$1,234.50`. */
export function pesosAviso(centavos: number): string {
  const c = Math.max(0, Math.round(centavos));
  return `$${Math.floor(c / 100).toLocaleString('en-US')}.${String(c % 100).padStart(2, '0')}`;
}
