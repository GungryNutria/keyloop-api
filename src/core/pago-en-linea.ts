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
 * `expirado` deja libre al titular cuando el POST a la pasarela nunca respondió; el barrido (T-3) sigue buscando el cargo por `order_id`, y
 * `expirado --cargo_creado--> expirado` le adjunta el `cargo_id` que encuentre sin cambiar de estado (el cobro, si llega, va aparte).
 */
const ARISTAS: Record<EstadoPago, Partial<Record<EventoPago, EstadoPago>>> = {
  creando: { cargo_creado: 'pendiente', cargo_rechazado: 'rechazado', vencio: 'expirado' },
  pendiente: { cobrado: 'aplicado', no_aplica: 'por_reembolsar', fallido: 'rechazado', vencio: 'expirado' },
  expirado: { cargo_creado: 'expirado', cobrado: 'aplicado', no_aplica: 'por_reembolsar', fallido: 'rechazado' },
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

/**
 * T-3: el cargo tal como lo deja el GET a la pasarela (`GET /charges/:id` o `?order_id=`), ya normalizado por el cliente. Nada de la
 * tarjeta ni del cliente (S16).
 */
export interface CargoVisto {
  /** `status` en minúsculas: `completed`, `charge_pending`, `in_progress`, `failed`, `cancelled`, `refunded`, `chargeback_*`… */
  estado: string;
  /** `amount` en centavos exactos, o nulo si no vino o no es un importe válido. */
  importeCentavos: number | null;
  /** `currency` en mayúsculas. */
  moneda: string;
  ordenId: string | null;
  /** `method` (`card` en la F2). */
  metodo: string;
  /** El cargo ya tiene un reembolso completado (`status = refunded` o `refund.status = completed`). */
  reembolsado: boolean;
}

/**
 * Qué hacer con un pago `pendiente` o `expirado` según su cargo (T-0 §4.4 C):
 * - `aplicar`: `completed` con monto, moneda (MXN), `order_id` (= el pago) y método (`card`) iguales a lo congelado (B1, S22);
 * - `no_aplica`: llegó dinero que no corresponde (`MONTO_DISTINTO` o `CARGO_DISTINTO`): se reembolsa, nunca se recalcula ni se rechaza;
 * - `reembolsado_fuera`: el cargo ya está reembolsado (alguien lo devolvió en el dashboard antes de aplicarlo): se cierra como reembolsado;
 * - `rechazar`: `failed` o `cancelled`;
 * - `vencer`: sigue sin pagarse y el pago `pendiente` ya pasó su vigencia (deja pagar otra vez; si se cobra tarde, se aplica o reembolsa);
 * - `esperar`: cualquier otro estado (`charge_pending`, `in_progress`, contracargos, desconocidos).
 */
export type DecisionConfirmacion =
  | { tipo: 'aplicar' }
  | { tipo: 'no_aplica'; motivo: 'MONTO_DISTINTO' | 'CARGO_DISTINTO' }
  | { tipo: 'reembolsado_fuera' }
  | { tipo: 'rechazar' }
  | { tipo: 'vencer' }
  | { tipo: 'esperar' };

export function decidirConfirmacion(pago: { id: string; estado: 'pendiente' | 'expirado'; totalCentavos: number; vencido: boolean }, c: CargoVisto): DecisionConfirmacion {
  if (c.reembolsado || c.estado === 'refunded') return { tipo: 'reembolsado_fuera' };
  if (c.estado === 'completed') {
    if (c.moneda !== 'MXN' || c.ordenId !== pago.id || c.metodo !== 'card') return { tipo: 'no_aplica', motivo: 'CARGO_DISTINTO' };
    if (c.importeCentavos !== pago.totalCentavos) return { tipo: 'no_aplica', motivo: 'MONTO_DISTINTO' };
    return { tipo: 'aplicar' };
  }
  if (c.estado === 'failed' || c.estado === 'cancelled') return { tipo: 'rechazar' };
  if ((c.estado === 'charge_pending' || c.estado === 'in_progress') && pago.estado === 'pendiente' && pago.vencido) return { tipo: 'vencer' };
  return { tipo: 'esperar' };
}

/** `amount` de la pasarela (número con hasta 2 decimales o su texto) a centavos exactos; nulo si no es un importe positivo válido. */
export function centavosDeImporte(x: unknown): number | null {
  const texto = typeof x === 'number' ? (Number.isFinite(x) ? x.toFixed(2) : '') : typeof x === 'string' ? x.trim() : '';
  const m = /^(\d{1,13})(?:\.(\d{1,2}))?$/.exec(texto);
  if (!m) return null;
  // Un número como 360.004 se redondea con toFixed: solo se acepta si toFixed no cambió el valor (no hay centavos fraccionarios).
  if (typeof x === 'number' && Math.abs(Number(texto) - x) > 1e-9) return null;
  const centavos = Number(m[1]) * 100 + Number((m[2] ?? '0').padEnd(2, '0'));
  return centavos > 0 ? centavos : null;
}

/** S9: a lo más una consulta a la pasarela por pago cada tanto (webhook y regreso; el barrido no espera). */
export const FRENO_CONSULTA_S = 5;

/** ¿El freno deja consultar otra vez? `consultadoEn`: la última consulta (nula si nunca). */
export function frenoLibre(consultadoEn: Date | null, ahora: Date): boolean {
  return consultadoEn === null || ahora.getTime() - consultadoEn.getTime() >= FRENO_CONSULTA_S * 1000;
}

/**
 * Q9 y T-0 §4.6: qué concilia el barrido. Un `creando` se busca por `order_id` pasados unos minutos (el POST tarda a lo más 10 s); los
 * `creando`, `pendiente` y `expirado` solo dentro de la ventana (después, revisión manual); `por_reembolsar` siempre, con espera creciente.
 */
export const BARRIDO = { creandoTrasMin: 2, ventanaHoras: 48 } as const;

/** A partir de cuántos reembolsos fallidos el pago lleva alerta (S19, §5.3). */
export const REEMBOLSO_ALERTA_INTENTOS = 3;

/** Minutos de espera antes del siguiente reintento de reembolso: 2, 4, 8… hasta 4 h. */
export function esperaReembolsoMin(intentos: number): number {
  return Math.min(240, 2 * 2 ** Math.max(0, intentos));
}

/** ¿Al barrido le toca reintentar el reembolso? `desde`: el último cambio del pago (el paso a `por_reembolsar` o el último fallo). */
export function tocaReembolso(intentos: number, desde: Date, ahora: Date): boolean {
  return ahora.getTime() - desde.getTime() >= esperaReembolsoMin(intentos) * 60_000;
}

/** Los motivos que la confirmación guarda tal cual (T-3) y que el residente ve con ese mismo código. */
const MOTIVOS_PROPIOS = ['MONTO_DISTINTO', 'CARGO_DISTINTO', 'REEMBOLSADO_FUERA', 'SIN_CARGO'] as const;

/**
 * T-2b: por qué un pago no se aplicó, como código legible para el residente, a partir de `pagos_en_linea.motivo` (interno). Solo en
 * `por_reembolsar`, `reembolsado` y `rechazado`; nulo en los demás estados o sin motivo:
 * - `PAGO_YA_NO_APLICA:<codigo>` (el cobro ya no aplicaba al confirmar) → `<codigo>` (`MES_YA_PAGADO`, `TOTAL_CAMBIO`, `TAG_SUSPENDIDO`…);
 * - `MONTO_DISTINTO`, `CARGO_DISTINTO`, `REEMBOLSADO_FUERA` y `SIN_CARGO` → el mismo;
 * - `PASARELA:<detalle>` (Openpay o el banco no cobraron) → `PAGO_RECHAZADO`, sin el detalle técnico;
 * - cualquier otro → `OTRO`.
 */
export function motivoLegible(estado: EstadoPago, motivo: string | null): string | null {
  if (motivo === null || !['por_reembolsar', 'reembolsado', 'rechazado'].includes(estado)) return null;
  const conflicto = /^PAGO_YA_NO_APLICA:([A-Z][A-Z0-9_]{0,59})$/.exec(motivo);
  if (conflicto) return conflicto[1];
  if ((MOTIVOS_PROPIOS as readonly string[]).includes(motivo)) return motivo;
  if (motivo.startsWith('PASARELA:')) return 'PAGO_RECHAZADO';
  return 'OTRO';
}
