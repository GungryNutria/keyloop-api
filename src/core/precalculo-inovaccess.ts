import { Mes, normalizarMes, sumarMeses } from './meses';
import { normalizarTexto } from './unidad';

/**
 * Pagado hasta de una fila de `RESIDENTES` o `proveedores` del Excel de INOVACCESS [E-inf, las valida Aron]:
 * cada columna de mes guarda cuántos meses se pagaron ese mes, y
 * pagado hasta = primer mes con pago + MESES − 1, con MESES el total pagado.
 * Sin pagos devuelve null (SIN PAGO).
 */
export function pagadoHastaDesdeColumnas(columnas: Readonly<Record<string, number>>): Mes | null {
  const pagos = Object.entries(columnas)
    .filter(([, n]) => Number.isFinite(n) && n > 0)
    .map(([mes, n]) => [normalizarMes(mes), n] as const)
    .sort(([a], [b]) => a.localeCompare(b));
  if (pagos.length === 0) return null;
  const total = pagos.reduce((s, [, n]) => s + n, 0);
  return sumarMeses(pagos[0][0], total - 1);
}

/**
 * ESTATUS del Excel: SACAR y CANCELAR → cancelado (spec 017, D-7: SACAR ya no es un estado); lo demás es activo (se guarda
 * aparte como referencia). Lo que distingue a SACAR es el motivo: `motivoDesdeEstatus`.
 */
export function estadoAdminDesdeEstatus(estatus: string): 'activo' | 'cancelado' {
  const t = normalizarTexto(estatus);
  if (t.startsWith('sacar') || t.startsWith('cancelar')) return 'cancelado';
  return 'activo';
}

/** Spec 017 (D-7): `motivo_estado` que fija el ESTATUS del Excel: `sacado` con SACAR; nulo con cualquier otro. */
export function motivoDesdeEstatus(estatus: string): 'sacado' | null {
  return normalizarTexto(estatus).startsWith('sacar') ? 'sacado' : null;
}

/** Clave para agrupar las filas de un mismo titular: nombre y teléfono normalizados [P]. */
export function claveAgrupacionTitular(nombre: string, telefono: string): string {
  return `${normalizarTexto(nombre)}|${telefono.replace(/\D/g, '')}`;
}
