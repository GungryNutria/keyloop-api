import { ErrorNegocio } from './errores';
import type { Metodo, MetodoCaja } from './tipos';

/** Métodos de ticket, en el orden fijo del corte y el reporte. `en_linea` (spec 020 F2) lo pone solo la pasarela de pago. */
export const METODOS: readonly Metodo[] = ['efectivo', 'tarjeta', 'transferencia', 'en_linea'];

/** Los que la caja puede cobrar y la privada configurar (REQ-124): nunca `en_linea`. */
export const METODOS_CAJA: readonly MetodoCaja[] = ['efectivo', 'tarjeta', 'transferencia'];

export function esMetodoCaja(m: string): m is MetodoCaja {
  return (METODOS_CAJA as readonly string[]).includes(m);
}

export interface ConfigMetodos {
  activos: readonly Metodo[];
  omision: Metodo;
}

/** REQ-124: al menos un método activo, sin repetidos ni desconocidos, y la omisión es uno de los activos. */
export function validarConfigMetodos(c: ConfigMetodos): ErrorNegocio | null {
  if (c.activos.length === 0) return new ErrorNegocio('METODOS_INVALIDOS', 'Debe haber al menos un método de pago activo.');
  if (c.activos.some((m) => !esMetodoCaja(m)) || new Set(c.activos).size !== c.activos.length) {
    return new ErrorNegocio('METODOS_INVALIDOS', 'Los métodos de pago deben ser efectivo, tarjeta o transferencia, sin repetir.');
  }
  if (!c.activos.includes(c.omision)) {
    return new ErrorNegocio('METODOS_INVALIDOS', 'El método por omisión debe ser uno de los activos.');
  }
  return null;
}

/** REQ-16: el ticket usa un método activo de la privada; si no, 422 METODO_INACTIVO. */
export function verificarMetodoActivo(metodo: Metodo, activos: readonly Metodo[]): void {
  if (!activos.includes(metodo)) {
    throw new ErrorNegocio('METODO_INACTIVO', 'Ese método de pago no está activo en la privada.', { metodo });
  }
}

/** Métodos que muestra el corte: los activos (aunque vayan en cero) y los desactivados que tengan tickets (REQ-124). */
export function metodosDelCorte(activos: readonly Metodo[], conTickets: readonly Metodo[]): Metodo[] {
  return METODOS.filter((m) => activos.includes(m) || conTickets.includes(m));
}
