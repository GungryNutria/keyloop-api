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

/**
 * Spec 025 (ADR 0008): el medio del pago en línea. `tarjeta` es el checkout de la F2 (spec 020); `spei`, la transferencia con referencia de
 * Openpay (`method: bank_account`). El medio va en el pago, no en el ticket: el ticket sigue con método `en_linea` para los dos.
 */
export type MedioPago = 'tarjeta' | 'spei';
export const MEDIOS_PAGO: readonly MedioPago[] = ['tarjeta', 'spei'];

/**
 * ADR 0008 §2: los medios que ofrece el Pagar del portal. La tarjeta queda apagada (su código y sus pruebas siguen vivos): un pago nuevo
 * sale siempre con el primero de la lista. Constante global a propósito, no por privada ni variable de entorno.
 */
export const MEDIOS_PAGAR: readonly MedioPago[] = ['spei'];

/**
 * Spec 025 (decisión del Chief): el cargo por servicio en línea, $6.00 con IVA incluido, por pago SPEI. Va aparte del total del ticket
 * (`tickets.cargo_servicio_centavos`): no entra al corte, a la proyección, al reparto ni a los reembolsos. La tarjeta no lo lleva.
 */
export const CARGO_SERVICIO_CENTAVOS = 600;

/** El cargo por servicio de un pago nuevo con ese medio. */
export function cargoServicio(medio: MedioPago): number {
  return medio === 'spei' ? CARGO_SERVICIO_CENTAVOS : 0;
}

/** Lo que cobra la pasarela: el total del ticket (cuotas) más el cargo por servicio (H6 del T-0 025). */
export function importeDelPago(p: { totalCentavos: number; cargoServicioCentavos: number }): number {
  return p.totalCentavos + p.cargoServicioCentavos;
}

/** El `method` de Openpay que debe traer el cargo de cada medio (ADR 0008 §4). */
export const METODO_PASARELA: Record<MedioPago, string> = { tarjeta: 'card', spei: 'bank_account' };

/**
 * Q10 (F2) y Q7 (025): cuánto vive un intento antes de dejar pagar otro. En SPEI también es el `due_date` de la referencia (24 h).
 */
export const VIGENCIA_PAGO_MIN: Record<MedioPago, number> = { tarjeta: 30, spei: 24 * 60 };

/** Q11: intentos por cuenta de residente. */
export const LIMITES_PAGO = { porHora: 5, porDia: 10 } as const;

/** ¿Un intento más pasaría el límite? `enHora` y `enDia` son los intentos que ya hizo la cuenta en la última hora y en el último día. */
export function excedeLimite(enHora: number, enDia: number): boolean {
  return enHora >= LIMITES_PAGO.porHora || enDia >= LIMITES_PAGO.porDia;
}

/**
 * S18 (F2) y spec 025: tope por pago y tope diario por privada, en centavos y por medio, medidos sobre el importe (cuotas + cargo por
 * servicio, H6). Constantes a propósito, no variables de entorno.
 */
export const TOPES_PAGO: Record<MedioPago, { porPago: number; porDiaPrivada: number }> = {
  tarjeta: { porPago: 500_000, porDiaPrivada: 2_000_000 },
  spei: { porPago: 3_000_000, porDiaPrivada: 12_000_000 }, // spec 025, T-2 (Chief, mockups T-6): antes $15,000.00 y $60,000.00
};

/** S18: ¿el pago pasa el tope por pago de su medio? `importeCentavos`: cuotas + cargo. Justo en el tope, no. */
export function excedeTopePorPago(medio: MedioPago, importeCentavos: number): boolean {
  return importeCentavos > TOPES_PAGO[medio].porPago;
}

/**
 * S18: ¿con este pago la privada pasaría el tope del día de su medio? `delDia`: el importe que ya suman hoy sus pagos de ese medio no
 * rechazados ni expirados.
 */
export function excedeTopeDelDia(medio: MedioPago, delDia: number, importeCentavos: number): boolean {
  return delDia + importeCentavos > TOPES_PAGO[medio].porDiaPrivada;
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
  /** `method` (`card` en la F2; `bank_account` en SPEI, spec 025). */
  metodo: string;
  /** El cargo ya tiene un reembolso completado (`status = refunded` o `refund.status = completed`). */
  reembolsado: boolean;
  /**
   * T-4 (R5): `refund.amount` en centavos, si el reembolso completado lo trae. Ausente o nulo: se toma como reembolso total (un `refunded`
   * sin monto). Con él menor que el total congelado, el reembolso fue parcial (`reembolsoParcial`).
   */
  reembolsadoCentavos?: number | null;
}

/**
 * Qué hacer con un pago `pendiente` o `expirado` según su cargo (T-0 §4.4 C; ADR 0008 §4):
 * - `aplicar`: `completed` con monto (= total + cargo por servicio), moneda (MXN), `order_id` (= el pago) y método (el de su medio: `card`
 *   o `bank_account`) iguales a lo congelado (B1, S22);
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

export function decidirConfirmacion(
  pago: { id: string; estado: 'pendiente' | 'expirado'; medio: MedioPago; totalCentavos: number; cargoServicioCentavos: number; vencido: boolean },
  c: CargoVisto,
): DecisionConfirmacion {
  if (c.reembolsado || c.estado === 'refunded') return { tipo: 'reembolsado_fuera' };
  if (c.estado === 'completed') {
    if (c.moneda !== 'MXN' || c.ordenId !== pago.id || c.metodo !== METODO_PASARELA[pago.medio]) return { tipo: 'no_aplica', motivo: 'CARGO_DISTINTO' };
    if (c.importeCentavos !== importeDelPago(pago)) return { tipo: 'no_aplica', motivo: 'MONTO_DISTINTO' };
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
 * Q9 y T-0 §4.6 (ventana por medio, spec 025: la referencia SPEI dura 24 h y el dinero puede llegar tarde): qué concilia el barrido. Un `creando` se busca por `order_id` pasados unos minutos (el POST tarda a lo más 10 s); los
 * `creando`, `pendiente` y `expirado` solo dentro de la ventana (después, revisión manual); `por_reembolsar` siempre, con espera creciente.
 */
export const BARRIDO = { creandoTrasMin: 2, ventanaHoras: { tarjeta: 48, spei: 96 } } as const satisfies { creandoTrasMin: number; ventanaHoras: Record<MedioPago, number> };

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
const MOTIVOS_PROPIOS = ['MONTO_DISTINTO', 'CARGO_DISTINTO', 'REEMBOLSADO_FUERA', 'SIN_CARGO', 'TICKET_ANULADO'] as const;

/**
 * T-2b: por qué un pago no se aplicó, como código legible para el residente, a partir de `pagos_en_linea.motivo` (interno). Solo en
 * `por_reembolsar`, `reembolsado` y `rechazado` (y `CANCELADO` en un `expirado`, spec 025 T-2); nulo en los demás estados o sin motivo:
 * - `PAGO_YA_NO_APLICA:<codigo>` (el cobro ya no aplicaba al confirmar) → `<codigo>` (`MES_YA_PAGADO`, `TOTAL_CAMBIO`, `TAG_SUSPENDIDO`…);
 * - `MONTO_DISTINTO`, `CARGO_DISTINTO`, `REEMBOLSADO_FUERA`, `SIN_CARGO` y `TICKET_ANULADO` (T-4, Q4: la oficina anuló su ticket) → el mismo;
 * - `PASARELA:<detalle>` (Openpay o el banco no cobraron) → `PAGO_RECHAZADO`, sin el detalle técnico;
 * - cualquier otro → `OTRO`.
 */
export function motivoLegible(estado: EstadoPago, motivo: string | null): string | null {
  // Spec 025, T-2 (Q2-A): la referencia que canceló el residente.
  if (estado === 'expirado' && motivo === 'CANCELADO') return 'CANCELADO';
  if (motivo === null || !['por_reembolsar', 'reembolsado', 'rechazado'].includes(estado)) return null;
  const conflicto = /^PAGO_YA_NO_APLICA:([A-Z][A-Z0-9_]{0,59})$/.exec(motivo);
  if (conflicto) return conflicto[1];
  if ((MOTIVOS_PROPIOS as readonly string[]).includes(motivo)) return motivo;
  if (motivo.startsWith('PASARELA:')) return 'PAGO_RECHAZADO';
  return 'OTRO';
}

/**
 * T-4 (S19, §5.3 del análisis de seguridad): las alertas del pago en línea para supervisor y administrador. Nunca le llegan al residente.
 * - `MONTO_DISTINTO` / `CARGO_DISTINTO`: lo cobrado no corresponde al pago (S22; se reembolsa solo). `CARGO_DISTINTO` con variante `id`:
 *   Openpay devolvió otro cargo al consultar el nuestro (N2; no se toca nada);
 * - `REEMBOLSO_FALLIDO`: el reembolso falló `REEMBOLSO_ALERTA_INTENTOS` veces o más (sin saldo en Openpay, 4001, o sin respuesta);
 * - `REEMBOLSADO_FUERA`: un pago `aplicado` cuyo cargo se reembolsó en el dashboard de Openpay (S25). El ticket sigue vigente: la oficina
 *   decide si lo anula;
 * - `CONTRACARGO`: un pago `aplicado` con contracargo (Q5; variante: el estado del cargo o el tipo del webhook). Igual, no se toca solo;
 * - `SIN_CONCILIAR`: un pago `creando`, `pendiente` o `por_reembolsar` que lleva más de `ALERTAS_PAGO.sinConciliarHoras` en ese estado
 *   (fuera de la ventana del barrido o con el reembolso atorado): revisión manual;
 * - `ATORADO` (N3): el barrido no pudo conciliar el pago por un error que no es de negocio (la base, un bug): el dinero puede estar cobrado
 *   sin ticket ni reembolso;
 * - `TICKET_ANULADO` (Q4): la oficina anuló el ticket de un pago en línea y el pago pasó a reembolsarse;
 * - `DEVOLUCION_MANUAL` (spec 025, T-3; ADR 0008 §6): dinero SPEI que hay que devolver a mano (Openpay no devuelve SPEI). Variante vacía:
 *   el pago entero `por_reembolsar` (`MONTO_DISTINTO`, `PAGO_YA_NO_APLICA`, `TICKET_ANULADO`, la llegada tras cancelar o vencer);
 *   `devolucion:<id>`: una devolución por suspensión (019) sobre un cargo SPEI. Se cierra al registrar la devolución con su clave de rastreo.
 * Cada alerta se crea una sola vez por pago, tipo y variante, y la cierra a mano un supervisor o administrador, con motivo.
 */
export type TipoAlertaPago =
  | 'MONTO_DISTINTO' | 'CARGO_DISTINTO' | 'REEMBOLSO_FALLIDO' | 'REEMBOLSADO_FUERA' | 'CONTRACARGO' | 'SIN_CONCILIAR' | 'ATORADO' | 'TICKET_ANULADO' | 'DEVOLUCION_MANUAL';
export const TIPOS_ALERTA_PAGO: readonly TipoAlertaPago[] = [
  'MONTO_DISTINTO', 'CARGO_DISTINTO', 'REEMBOLSO_FALLIDO', 'REEMBOLSADO_FUERA', 'CONTRACARGO', 'SIN_CONCILIAR', 'ATORADO', 'TICKET_ANULADO', 'DEVOLUCION_MANUAL',
];

/** Umbrales de las alertas (S19, T-4): el barrido corre cada 15 min, así que 45 sin corrida son tres corridas perdidas. */
export const ALERTAS_PAGO = { sinConciliarHoras: 48, latidoMaxMin: 45, retenidoHoras: 24 } as const;

/** Los estados que, quietos más de `sinConciliarHoras`, llevan la alerta `SIN_CONCILIAR`. */
export const ESTADOS_SIN_CONCILIAR: readonly EstadoPago[] = ['creando', 'pendiente', 'por_reembolsar'];

/** ¿El barrido dejó de correr? Sin ninguna corrida registrada, o la última hace más de `latidoMaxMin` minutos. Justo en el umbral, no. */
export function barridoAtrasado(ultimaCorrida: Date | null, ahora: Date): boolean {
  return ultimaCorrida === null || ahora.getTime() - ultimaCorrida.getTime() > ALERTAS_PAGO.latidoMaxMin * 60_000;
}

/**
 * ¿Este webhook amerita revisar un pago ya `aplicado` (T-4, S25 y Q5)? Solo un reembolso (`charge.refunded`) o un contracargo
 * (`chargeback.*`): los reenvíos de `charge.succeeded` y cualquier otro tipo siguen sin consultar a Openpay (T-3, AC-9).
 */
export function eventoRevisaAplicado(evento: string | null): boolean {
  return evento === 'charge.refunded' || !!evento?.startsWith('chargeback.');
}

/** ¿El cargo está en contracargo (`chargeback_*`)? Entonces nunca se manda un `/refund` por él (B1): el banco ya movió el dinero. */
export function enContracargo(c: Pick<CargoVisto, 'estado'>): boolean {
  return c.estado.startsWith('chargeback');
}

/** Los estados y los webhooks de contracargo que se guardan tal cual como variante de la alerta; cualquier otro, con un valor fijo (R2). */
export const ESTADOS_CONTRACARGO = ['chargeback_pending', 'chargeback_accepted', 'chargeback_adjustment'] as const;
export const EVENTOS_CONTRACARGO = ['chargeback.created', 'chargeback.accepted', 'chargeback.rejected'] as const;

/**
 * R2: la variante de una alerta `CONTRACARGO` a partir del estado del cargo o del tipo del webhook, solo de una lista blanca: lo que manda
 * Openpay nunca llega crudo a la base (la variante tiene un CHECK de 60 caracteres y forma la llave de la alerta). Un estado desconocido da
 * `chargeback_otro`; un webhook desconocido, `chargeback.otro`.
 */
export function varianteContracargo(estadoOEvento: string): string {
  if ((ESTADOS_CONTRACARGO as readonly string[]).includes(estadoOEvento) || (EVENTOS_CONTRACARGO as readonly string[]).includes(estadoOEvento)) return estadoOEvento;
  return estadoOEvento.startsWith('chargeback.') ? 'chargeback.otro' : 'chargeback_otro';
}

/**
 * R5 y R6: ¿el reembolso completado del cargo es menor que lo cobrado? Se compara contra min(total congelado, importe cobrado): con un
 * `MONTO_DISTINTO` lo cobrado puede ser menos que el total, y devolverlo todo no es parcial. Un reembolso sin monto (`refunded` sin
 * `refund.amount`) se toma como total. Sin reembolso completado, no.
 */
export function reembolsoParcial(c: Pick<CargoVisto, 'reembolsado' | 'reembolsadoCentavos'> & Partial<Pick<CargoVisto, 'importeCentavos'>>, totalCentavos: number): boolean {
  return c.reembolsado && typeof c.reembolsadoCentavos === 'number' && c.reembolsadoCentavos < Math.min(totalCentavos, c.importeCentavos ?? totalCentavos);
}

/**
 * B1 (review #95): un `por_reembolsar` retenido por una alerta (contracargo o reembolso parcial; abierta o resuelta) no se reintenta solo;
 * el barrido lo consulta a lo más una vez cada `ALERTAS_PAGO.retenidoHoras` (mide con `consultado_en`). Sin consulta previa, sí toca.
 */
export function tocaRetenido(consultadoEn: Date | null, ahora: Date): boolean {
  return consultadoEn === null || ahora.getTime() - consultadoEn.getTime() >= ALERTAS_PAGO.retenidoHoras * 3_600_000;
}

/**
 * Lo devuelto por keyloop a la tarjeta de un pago (T-0 019): las devoluciones por suspensión `pendiente` (su `/refund` puede ir en vuelo)
 * y `hecha`, más el total congelado del pago. Un reembolso propio dispara `charge.refunded`: no es una alerta.
 */
export interface DevueltoPropio {
  centavos: number;
  totalCentavos: number;
}

/**
 * ¿El cargo tiene un reembolso que no es de keyloop? Lo reembolsado en Openpay (`refund.amount`; sin él, min(total, cobrado)) menos lo
 * devuelto propio (R5/R6 del T-0 019). Sin devoluciones propias, cualquier reembolso es externo (S25).
 */
export function reembolsoExterno(c: Pick<CargoVisto, 'estado' | 'reembolsado'> & Partial<Pick<CargoVisto, 'reembolsadoCentavos' | 'importeCentavos'>>, propias: DevueltoPropio): boolean {
  if (!c.reembolsado && c.estado !== 'refunded') return false;
  if (propias.centavos <= 0) return true;
  const tope = Math.min(propias.totalCentavos, c.importeCentavos ?? propias.totalCentavos);
  const reembolsado = typeof c.reembolsadoCentavos === 'number' ? c.reembolsadoCentavos : tope;
  return reembolsado > propias.centavos;
}

/**
 * S25 y Q5: qué alerta lleva un pago `aplicado` según su cargo (el GET a Openpay). Nunca mueve el pago ni anula el ticket: la oficina decide.
 * - reembolsado (`refunded` o con reembolso completado) por más de lo que devolvió keyloop (`propias`, T-0 019) ⇒ `REEMBOLSADO_FUERA`;
 * - un estado de contracargo (`chargeback_*`) ⇒ `CONTRACARGO` con ese estado de variante;
 * - un webhook `chargeback.*` cuyo GET todavía no lo refleja ⇒ `CONTRACARGO` con el tipo del webhook de variante (solo es una alerta:
 *   perder un contracargo cuesta más que una alerta de más; el webhook exige el Basic de Openpay);
 * - cualquier otro ⇒ nada.
 */
export function alertaDeAplicado(
  c: Pick<CargoVisto, 'estado' | 'reembolsado'> & Partial<Pick<CargoVisto, 'reembolsadoCentavos' | 'importeCentavos'>>,
  evento: string | null,
  propias: DevueltoPropio = { centavos: 0, totalCentavos: 0 },
): { tipo: 'REEMBOLSADO_FUERA' | 'CONTRACARGO'; variante: string } | null {
  if (reembolsoExterno(c, propias)) return { tipo: 'REEMBOLSADO_FUERA', variante: '' };
  if (enContracargo(c)) return { tipo: 'CONTRACARGO', variante: varianteContracargo(c.estado) };
  if (evento?.startsWith('chargeback.')) return { tipo: 'CONTRACARGO', variante: varianteContracargo(evento) };
  return null;
}

/**
 * Devoluciones a la tarjeta por suspensión (T-0 019; tabla `pagos_en_linea_devoluciones`): `pendiente` hasta que el barrido hace el
 * `/refund` parcial (`hecha`) o la retiene (`retenida`: contracargo o algo en Openpay que no cuadra; se resuelve fuera del sistema).
 */
export type EstadoDevolucion = 'pendiente' | 'hecha' | 'retenida';
export const ESTADOS_DEVOLUCION: readonly EstadoDevolucion[] = ['pendiente', 'hecha', 'retenida'];

/**
 * La variante de las alertas `REEMBOLSADO_FUERA` y `SIN_CONCILIAR` que vienen de una devolución: `devolucion:<id>` (47 caracteres, ≤ 60).
 * Review #96 (RC-2): `alertar` deduplica por (pago, tipo, variante) aunque la alerta ya esté resuelta; con una variante fija, la 2.ª
 * devolución retenida o atorada del mismo pago quedaría en silencio. Las de `REEMBOLSO_FALLIDO` llevan el id solo (como antes). La de
 * `CONTRACARGO` sigue a nivel pago (su estado o evento): un contracargo es del cargo, no de la devolución, y una alerta por cargo basta.
 */
export function varianteDevolucion(id: string): string {
  return `devolucion:${id}`;
}

/**
 * Qué hace el barrido con una devolución `pendiente`, según el GET del cargo (antes de cualquier POST):
 * - contracargo (`chargeback_*`): se retiene con alerta `CONTRACARGO`; nunca `/refund` (B1: el banco ya movió el dinero);
 * - review #96 (RC-1, Q3): si ya hay devoluciones hechas sobre el cargo y un `/refund` anterior de esta falló (o dio timeout), se retiene
 *   con alerta `REEMBOLSO_FALLIDO` (variante = id): `refund.amount` puede ser solo el último parcial y no distingue si ese POST se aplicó;
 *   otro POST podría devolver dos veces. Un 2.º parcial rechazado también se resuelve fuera, no se reintenta;
 * - lo reembolsado en Openpay = lo ya hecho por keyloop: no se ha devuelto, `/refund` con `amount`;
 * - = lo hecho + esta devolución (y no hay otra pendiente del mismo pago): ya se reflejó (un `/refund` anterior respondió tarde), `hecha`;
 * - cualquier otra cosa (un reembolso de fuera, un monto que no cuadra, sin `refund.amount`, un cargo que no está `completed`): se retiene
 *   con alerta `REEMBOLSADO_FUERA` (variante `devolucion:<id>`); la oficina lo resuelve fuera.
 */
export type DecisionDevolucion =
  | { tipo: 'reembolsar' }
  | { tipo: 'hecha' }
  | { tipo: 'retener'; alerta: 'CONTRACARGO' | 'REEMBOLSADO_FUERA' | 'REEMBOLSO_FALLIDO'; variante: string };

export function decidirDevolucion(
  d: { id: string; montoCentavos: number; hechasCentavos: number; otrasPendientes: boolean; intentos: number },
  c: Pick<CargoVisto, 'estado' | 'reembolsado'> & Partial<Pick<CargoVisto, 'reembolsadoCentavos'>>,
): DecisionDevolucion {
  if (enContracargo(c)) return { tipo: 'retener', alerta: 'CONTRACARGO', variante: varianteContracargo(c.estado) };
  if (d.hechasCentavos > 0 && d.intentos > 0) return { tipo: 'retener', alerta: 'REEMBOLSO_FALLIDO', variante: d.id };
  const reembolsado = c.reembolsado || c.estado === 'refunded';
  const visto = !reembolsado ? 0 : typeof c.reembolsadoCentavos === 'number' ? c.reembolsadoCentavos : null;
  const fuera = { tipo: 'retener', alerta: 'REEMBOLSADO_FUERA', variante: varianteDevolucion(d.id) } as const;
  if (!reembolsado && c.estado !== 'completed') return fuera;
  if (visto === d.hechasCentavos) return { tipo: 'reembolsar' };
  if (visto === d.hechasCentavos + d.montoCentavos && !d.otrasPendientes) return { tipo: 'hecha' };
  return fuera;
}

/**
 * Spec 025, T-3 (ADR 0008 §6): cómo sale una devolución por suspensión (`pagos_en_linea_devoluciones.forma`). `openpay`: el barrido hace el
 * `/refund` parcial a la tarjeta (019). `manual`: un cargo SPEI (Openpay no devuelve SPEI); la oficina transfiere y registra la clave de
 * rastreo. La decide la base al insertar, por el medio del pago.
 */
export type FormaDevolucion = 'openpay' | 'manual';
export const FORMAS_DEVOLUCION: readonly FormaDevolucion[] = ['openpay', 'manual'];

/**
 * La forma de devolver lo de un pago de ese medio, como el trigger `pagos_en_linea_devoluciones_forma`: falla cerrado, solo la tarjeta va
 * a Openpay; SPEI (o cualquier otro medio) a mano. La usa el barrido (`devolver()`) como segunda guarda, diga lo que diga la fila.
 */
export function formaDevolucion(medio: MedioPago | string): FormaDevolucion {
  return medio === 'tarjeta' ? 'openpay' : 'manual';
}

/** Q-4 de los mockups 025: la clave de rastreo de la transferencia de la devolución manual (alfanumérica, de 1 a 30). */
export const CLAVE_RASTREO = /^[A-Za-z0-9]{1,30}$/;

/**
 * Spec 025, T-3 (ADR 0008 §6, T-0 «reglas de los $6»): cuánto se le devuelve a mano al residente de un pago SPEI que no se aplicó
 * (`por_reembolsar` o ya `reembolsado`), en centavos:
 * - `MONTO_DISTINTO` / `CARGO_DISTINTO`: lo que llegó (`recibidoCentavos`; nulo si no se sabe): no corresponde al pago, se devuelve tal cual;
 * - cualquier otro motivo (`PAGO_YA_NO_APLICA:<codigo>`, `TICKET_ANULADO`, la llegada tras cancelar o vencer que ya no procede): el importe
 *   (total + el cargo de $6), porque la causa no es del residente.
 * Nulo con tarjeta (la devuelve Openpay) o en otro estado. La devolución por suspensión no pasa por aquí: es lo aprobado, sin los $6.
 */
export function aDevolverSpei(p: { medio: MedioPago; estado: EstadoPago; motivo: string | null; totalCentavos: number; cargoServicioCentavos: number; recibidoCentavos: number | null }): number | null {
  if (p.medio !== 'spei' || (p.estado !== 'por_reembolsar' && p.estado !== 'reembolsado')) return null;
  if (p.motivo === 'MONTO_DISTINTO' || p.motivo === 'CARGO_DISTINTO') return p.recibidoCentavos;
  // Un SPEI que Openpay marcó reembolsado fuera de keyloop no se devuelve a mano.
  if (p.motivo === 'REEMBOLSADO_FUERA') return null;
  return importeDelPago(p);
}
