/**
 * Pago en línea con tarjeta (spec 020 F2): la máquina de estados de `pagos_en_linea`, los límites del Pagar y el importe exacto que
 * recibe la pasarela. Puro: el servicio decide el evento; aquí solo se valida que el paso exista.
 */

export type EstadoPago = 'creando' | 'pendiente' | 'expirado' | 'aplicado' | 'por_reembolsar' | 'reembolsado' | 'rechazado';

/**
 * Lo que mueve un pago:
 * - `cargo_creado`: la pasarela creó el cargo (o el barrido lo encontró por `order_id`);
 * - `cargo_rechazado`: la pasarela no creó el cargo, o el barrido no lo encontró;
 * - `vencio`: pasó `expira_en` sin cobro (el barrido o un Pagar nuevo del mismo titular);
 * - `cobrado`: la confirmación (GET) dice `completed` y el ticket se aplicó;
 * - `no_aplica`: llegó el dinero pero el ticket ya no aplica (conflicto con la caja, tarifa o monto distinto), o se anuló el ticket (Q4);
 * - `fallido`: la confirmación dice `failed` o `cancelled`;
 * - `reembolsado`: el reembolso salió (o el GET ya dice `refunded`);
 * - `reembolso_fallido`: el reembolso falló (4001, red); se reintenta.
 */
export type EventoPago = 'cargo_creado' | 'cargo_rechazado' | 'vencio' | 'cobrado' | 'no_aplica' | 'fallido' | 'reembolsado' | 'reembolso_fallido';

export const ESTADOS_PAGO: readonly EstadoPago[] = ['creando', 'pendiente', 'expirado', 'aplicado', 'por_reembolsar', 'reembolsado', 'rechazado'];
export const EVENTOS_PAGO: readonly EventoPago[] = ['cargo_creado', 'cargo_rechazado', 'vencio', 'cobrado', 'no_aplica', 'fallido', 'reembolsado', 'reembolso_fallido'];

/** Los abiertos: a lo más uno por titular y uno por casa (únicos parciales de la migración). */
export const ESTADOS_ABIERTOS: readonly EstadoPago[] = ['creando', 'pendiente'];

/**
 * Las aristas (T-0 §3 de la F2). Nunca se rechaza dinero que ya llegó: desde `expirado` todavía se aplica o se reembolsa. `creando` →
 * `expirado` deja libre al titular cuando el POST a la pasarela nunca respondió; el barrido (T-3) sigue buscando el cargo por `order_id`.
 */
const ARISTAS: Record<EstadoPago, Partial<Record<EventoPago, EstadoPago>>> = {
  creando: { cargo_creado: 'pendiente', cargo_rechazado: 'rechazado', vencio: 'expirado' },
  pendiente: { cobrado: 'aplicado', no_aplica: 'por_reembolsar', fallido: 'rechazado', vencio: 'expirado' },
  expirado: { cobrado: 'aplicado', no_aplica: 'por_reembolsar', fallido: 'rechazado' },
  aplicado: { no_aplica: 'por_reembolsar' },
  por_reembolsar: { reembolsado: 'reembolsado', reembolso_fallido: 'por_reembolsar' },
  reembolsado: {},
  rechazado: {},
};

/** El estado siguiente; truena si el paso no existe (un bug del llamador, nunca un dato del cliente). */
export function transicion(estado: EstadoPago, evento: EventoPago): EstadoPago {
  const siguiente = ARISTAS[estado][evento];
  if (!siguiente) throw new Error(`Transición inválida del pago en línea: ${estado} --${evento}-->`);
  return siguiente;
}

export function esTerminal(estado: EstadoPago): boolean {
  return Object.keys(ARISTAS[estado]).length === 0;
}

export function esAbierto(estado: EstadoPago): boolean {
  return ESTADOS_ABIERTOS.includes(estado);
}

/** Q10: cuánto vive un intento antes de dejar pagar otro. */
export const VIGENCIA_PAGO_MIN = 30;

/** Q11: intentos por cuenta de residente. */
export const LIMITES_PAGO = { porHora: 5, porDia: 10 } as const;

/** ¿Un intento más pasaría el límite? `enHora` y `enDia` son los intentos que ya hizo la cuenta en la última hora y en el último día. */
export function excedeLimite(enHora: number, enDia: number): boolean {
  return enHora >= LIMITES_PAGO.porHora || enDia >= LIMITES_PAGO.porDia;
}

/** S18 (decisión del Chief, 2026-12-19): tope por pago y tope diario por privada, en centavos. Constantes a propósito, no variables de entorno. */
export const TOPES_PAGO = { porPago: 500_000, porDiaPrivada: 2_000_000 } as const;

/** S18: ¿el pago pasa el tope por pago? Justo en el tope, no. */
export function excedeTopePorPago(totalCentavos: number): boolean {
  return totalCentavos > TOPES_PAGO.porPago;
}

/** S18: ¿con este pago la privada pasaría su tope del día? `delDia`: lo que ya suman hoy sus pagos no rechazados ni expirados. */
export function excedeTopeDelDia(delDia: number, totalCentavos: number): boolean {
  return delDia + totalCentavos > TOPES_PAGO.porDiaPrivada;
}

/** El `amount` de la pasarela como texto exacto desde centavos (12345 → "123.45"), sin pasar por flotantes. */
export function importePasarela(centavos: number): string {
  if (!Number.isSafeInteger(centavos) || centavos <= 0) throw new Error('El importe de un pago en línea es un entero positivo de centavos.');
  return `${Math.trunc(centavos / 100)}.${String(centavos % 100).padStart(2, '0')}`;
}

/**
 * S4: la URL del formulario de pago se acepta solo si es `https:` y su host es exactamente el de la pasarela del modo. Cualquier otra
 * (respuesta manipulada o un bug) no se le da al residente.
 */
export function urlDePagoValida(url: unknown, host: string): url is string {
  if (typeof url !== 'string') return false;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && u.host === host && !u.username && !u.password;
  } catch {
    return false;
  }
}
