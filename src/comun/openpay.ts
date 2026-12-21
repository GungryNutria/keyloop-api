/**
 * Cliente mínimo de la API REST de Openpay México (spec 020 F2), sin SDK (el paquete `openpay` de npm no se publica desde 2020): `fetch`,
 * `AbortSignal.timeout` y un resultado tipado, como `whatsapp.ts`. No lanza ni escribe al log: nunca sale la llave, la cabecera
 * `Authorization`, el cuerpo ni los datos del cliente; el llamador decide qué hacer con un fallo.
 */

import { centavosDeImporte, importePasarela, METODO_PASARELA, type CargoVisto, type MedioPago } from '../core/pago-en-linea';

/** `apagado` (por omisión) no crea cargos; `sandbox` y `produccion` fijan la URL base: no hay variable de host libre (S2). */
export type ModoPagos = 'apagado' | 'sandbox' | 'produccion';

/** El host de la API de cada modo; también es el único host aceptado para la URL del formulario de pago (S4). */
export const HOST_OPENPAY: Record<Exclude<ModoPagos, 'apagado'>, string> = {
  sandbox: 'sandbox-api.openpay.mx',
  produccion: 'api.openpay.mx',
};

export interface CredencialesOpenpay {
  modo: Exclude<ModoPagos, 'apagado'>;
  merchantId: string;
  llavePrivada: string;
}

/** Openpay no siempre responde a tiempo; pasado esto, la llamada se corta. Un POST cortado deja el pago en `creando` (lo busca el barrido). */
export const TIMEOUT_OPENPAY_MS = 10_000;

/**
 * Lo que el servicio manda para crear un cargo: con tarjeta, con redirección al checkout hospedado (F2); con SPEI (spec 025), una
 * referencia de transferencia (`bank_account`) que vence en `venceEn`.
 */
export interface DatosCargo {
  /** Spec 025: el medio del pago; decide el `method` del cargo. */
  medio: MedioPago;
  /** `pagos_en_linea.id`: único entre todas las transacciones de la cuenta, así que repetirlo da 1006/409 en lugar de otro cargo. */
  ordenId: string;
  /** Texto exacto con 2 decimales (`importePasarela`). */
  importe: string;
  /** Sin datos personales (S17). */
  descripcion: string;
  cliente: { nombre: string; correo: string };
  /** `APP_ORIGEN` + la ruta de regreso del portal (nunca desde `Host`). Solo con tarjeta: SPEI no redirige. */
  urlRegreso: string;
  /** Solo SPEI: el `due_date` de la referencia (la vigencia del pago, 24 h). */
  venceEn?: Date;
  /** La IP del residente: Openpay la exige en `X-Forwarded-For` (antifraude). */
  ipCliente: string;
}

/** Spec 025: la referencia SPEI del cargo (`payment_method` de un `bank_account`). */
export interface ReferenciaSpeiOpenpay {
  /** `payment_method.clabe`: la CLABE a la que transfiere el residente. */
  clabe: string;
  /** `payment_method.bank`. */
  banco: string | null;
  /** `payment_method.name`: la referencia (va en el concepto de la transferencia). */
  referencia: string | null;
  /** `payment_method.agreement`: el convenio CIE. */
  convenio: string | null;
}

/** Lo que se guarda del cargo creado: nada de la tarjeta ni del cliente. */
export interface CargoCreado {
  id: string;
  estado: string;
  /** `payment_method.url`; el servicio la valida contra el host del modo antes de dársela al residente. */
  url: string | null;
  /** Spec 025: la referencia de un cargo SPEI; nula con tarjeta o si Openpay no trajo la CLABE. */
  spei: ReferenciaSpeiOpenpay | null;
}

export type ResultadoOpenpay<T> =
  | { ok: true; valor: T }
  /** `http`: Openpay respondió sin 2xx (`estado` = código HTTP, `codigo` = `error_code` si vino); `timeout` y `red`: sin respuesta. */
  | { ok: false; motivo: 'http' | 'timeout' | 'red'; estado: number | null; codigo: number | null };

/** Un cargo consultado (T-3): lo que decide la confirmación (`core/pago-en-linea.ts#decidirConfirmacion`) más lo que se guarda. */
export interface CargoConsultado extends CargoVisto {
  id: string;
  /** `authorization` (el número de autorización del banco), o nulo. */
  autorizacion: string | null;
  /** `operation_date` como fecha válida, o nula. */
  pagadoEn: Date | null;
  /** `payment_method.url`, si vino (el barrido la valida antes de guardarla, S4). */
  url: string | null;
  /**
   * Spec 025: la referencia de un cargo `bank_account` (CLABE de 18 dígitos), para cuando el barrido adopta un SPEI que se quedó en
   * `creando` (el POST se cortó); nula con tarjeta o sin CLABE válida.
   */
  spei: ReferenciaSpeiOpenpay | null;
}

/** El reembolso hecho: su id en la pasarela. */
export interface ReembolsoHecho {
  id: string | null;
}

/** El puerto de la pasarela (se inyecta con `PASARELA_PAGOS`; las pruebas usan un falso). */
export interface PasarelaPagos {
  crearCargo(d: DatosCargo): Promise<ResultadoOpenpay<CargoCreado>>;
  /** `GET /charges/:id`: la única fuente de verdad de un cobro (nunca el cuerpo del webhook). */
  consultarCargo(cargoId: string): Promise<ResultadoOpenpay<CargoConsultado>>;
  /** `GET /charges?order_id=`: el cargo de un pago cuyo POST nunca respondió, o nulo si Openpay no tiene ninguno. */
  buscarCargoPorOrden(ordenId: string): Promise<ResultadoOpenpay<CargoConsultado | null>>;
  /**
   * `POST /charges/:id/refund`: por el total del cargo (sin `amount`) o, con `importeCentavos`, parcial (la devolución por suspensión, T-0
   * 019). Sin llave de idempotencia: antes de reintentar, siempre un GET.
   */
  reembolsar(cargoId: string, descripcion: string, importeCentavos?: number): Promise<ResultadoOpenpay<ReembolsoHecho>>;
}

export const PASARELA_PAGOS = Symbol('PASARELA_PAGOS');

const base = (c: CredencialesOpenpay) => `https://${HOST_OPENPAY[c.modo]}/v1/${c.merchantId}`;

/** Basic con la llave privada como usuario y la contraseña vacía (documentación de Openpay). */
const autorizacion = (c: CredencialesOpenpay) => `Basic ${Buffer.from(`${c.llavePrivada}:`).toString('base64')}`;

async function pedirOpenpay(
  c: CredencialesOpenpay, ruta: string, opciones: { method: 'GET' | 'POST'; cuerpo?: unknown; ip?: string }, pedir: typeof fetch,
): Promise<ResultadoOpenpay<unknown>> {
  try {
    const r = await pedir(`${base(c)}${ruta}`, {
      method: opciones.method,
      headers: { Authorization: autorizacion(c), 'Content-Type': 'application/json', ...(opciones.ip ? { 'X-Forwarded-For': opciones.ip } : {}) },
      ...(opciones.cuerpo === undefined ? {} : { body: JSON.stringify(opciones.cuerpo) }),
      signal: AbortSignal.timeout(TIMEOUT_OPENPAY_MS),
    });
    const json = (await r.json().catch(() => null)) as { error_code?: unknown } | null;
    if (r.ok) return { ok: true, valor: json };
    return { ok: false, motivo: 'http', estado: r.status, codigo: typeof json?.error_code === 'number' ? json.error_code : null };
  } catch (e) {
    return { ok: false, motivo: (e as Error).name === 'TimeoutError' ? 'timeout' : 'red', estado: null, codigo: null };
  }
}

const texto = (x: unknown): string | null => (typeof x === 'string' && x ? x : null);

/**
 * Crea el cargo.
 * - Tarjeta (F2): `method: card`, `confirm: false` (Openpay responde `charge_pending` con la URL de su formulario), `send_email: false` (S17:
 *   el comprobante es el ticket de keyloop) y `redirect_url`.
 * - SPEI (spec 025): `method: bank_account`, `due_date` (la vigencia de la referencia) y `send_email: false`; Openpay responde
 *   `in_progress` con `payment_method{clabe, bank, name, agreement}`. TODO: Verify en el sandbox SPEI (T-10 de la 025): la forma de
 *   `due_date` que acepta y el `payment_method` de la respuesta.
 * Un 2xx sin `id` es un fallo `http`; un SPEI sin CLABE también (no hay a dónde transferir).
 * `amount` va como texto JSON exacto (`"360.00"`, sin flotantes): el sandbox lo aceptó (200 `charge_pending`, 2026-12-19) y devuelve
 * `payment_method.url` en `https://sandbox-api.openpay.mx/v1/<merchant>/charges/<cargo>/card_capture` (el host que valida S4).
 */
export async function crearCargo(c: CredencialesOpenpay, d: DatosCargo, pedir: typeof fetch = fetch): Promise<ResultadoOpenpay<CargoCreado>> {
  const r = await pedirOpenpay(c, '/charges', {
    method: 'POST',
    ip: d.ipCliente,
    cuerpo: cuerpoCargo(d),
  }, pedir);
  if (!r.ok) return r;
  const v = r.valor as { id?: unknown; status?: unknown; payment_method?: Record<string, unknown> } | null;
  if (typeof v?.id !== 'string' || !v.id) return { ok: false, motivo: 'http', estado: null, codigo: null };
  const pm = typeof v.payment_method === 'object' && v.payment_method !== null ? v.payment_method : {};
  const spei = d.medio === 'spei' ? referenciaSpei(pm) : null;
  if (d.medio === 'spei' && !spei) return { ok: false, motivo: 'http', estado: null, codigo: null };
  return { ok: true, valor: { id: v.id, estado: typeof v.status === 'string' ? v.status : '', url: d.medio === 'tarjeta' ? texto(pm.url) : null, spei } };
}

function cuerpoCargo(d: DatosCargo): Record<string, unknown> {
  const comun = { method: METODO_PASARELA[d.medio], amount: d.importe, currency: 'MXN', description: d.descripcion, order_id: d.ordenId, send_email: false, customer: { name: d.cliente.nombre, email: d.cliente.correo } };
  if (d.medio === 'tarjeta') return { ...comun, confirm: false, redirect_url: d.urlRegreso };
  if (!d.venceEn) throw new Error('Un cargo SPEI necesita su vencimiento (due_date).');
  return { ...comun, due_date: d.venceEn.toISOString() };
}

/** La referencia SPEI de `payment_method`; nula sin una CLABE de 18 dígitos. Solo texto corto: lo que manda Openpay no llega crudo. */
function referenciaSpei(pm: Record<string, unknown>): ReferenciaSpeiOpenpay | null {
  const clabe = texto(pm.clabe);
  if (!clabe || !/^\d{18}$/.test(clabe)) return null;
  const corto = (x: unknown) => {
    const t = texto(x);
    return t && t.length <= 100 ? t : null;
  };
  return { clabe, banco: corto(pm.bank), referencia: corto(pm.name), convenio: corto(pm.agreement) };
}

/**
 * Normaliza una transacción de Openpay a lo que keyloop usa. Se queda solo con estos campos: nada de `card`, `customer` ni `holder_name`
 * (S16). Sin `id` no es un cargo.
 */
export function cargoConsultado(v: unknown): CargoConsultado | null {
  if (typeof v !== 'object' || v === null) return null;
  const t = v as Record<string, unknown>;
  const id = texto(t.id);
  if (!id) return null;
  const refund = (typeof t.refund === 'object' && t.refund !== null ? t.refund : {}) as Record<string, unknown>;
  const estado = (texto(t.status) ?? '').toLowerCase();
  const fecha = texto(t.operation_date);
  const pagadoEn = fecha && !Number.isNaN(new Date(fecha).getTime()) ? new Date(fecha) : null;
  const metodoDePago = (typeof t.payment_method === 'object' && t.payment_method !== null ? t.payment_method : {}) as Record<string, unknown>;
  const reembolsado = estado === 'refunded' || (texto(refund.status) ?? '').toLowerCase() === 'completed';
  // R5: el monto del reembolso completado, si viene (un reembolso parcial desde el dashboard); sin él, se toma como total.
  const reembolsadoCentavos = reembolsado && refund.amount !== undefined ? centavosDeImporte(refund.amount) : null;
  return {
    id, estado, importeCentavos: centavosDeImporte(t.amount), moneda: (texto(t.currency) ?? '').toUpperCase(), ordenId: texto(t.order_id), metodo: texto(t.method) ?? '',
    reembolsado, ...(reembolsadoCentavos !== null ? { reembolsadoCentavos } : {}),
    autorizacion: texto(t.authorization), pagadoEn, url: texto(metodoDePago.url),
    spei: texto(t.method) === METODO_PASARELA.spei ? referenciaSpei(metodoDePago) : null,
  };
}

const ID_CARGO = /^[A-Za-z0-9_-]{1,100}$/;

/** `GET /charges/:id`. Un id raro no sale a la red (lo guardamos nosotros, pero no se arma una ruta con lo que sea). */
export async function consultarCargo(c: CredencialesOpenpay, cargoId: string, pedir: typeof fetch = fetch): Promise<ResultadoOpenpay<CargoConsultado>> {
  if (!ID_CARGO.test(cargoId)) return { ok: false, motivo: 'http', estado: null, codigo: null };
  const r = await pedirOpenpay(c, `/charges/${cargoId}`, { method: 'GET' }, pedir);
  if (!r.ok) return r;
  const cargo = cargoConsultado(r.valor);
  return cargo ? { ok: true, valor: cargo } : { ok: false, motivo: 'http', estado: null, codigo: null };
}

/** `GET /charges?order_id=`: Openpay responde una lista; `order_id` es único en la cuenta, así que a lo más hay uno. */
export async function buscarCargoPorOrden(c: CredencialesOpenpay, ordenId: string, pedir: typeof fetch = fetch): Promise<ResultadoOpenpay<CargoConsultado | null>> {
  const r = await pedirOpenpay(c, `/charges?order_id=${encodeURIComponent(ordenId)}`, { method: 'GET' }, pedir);
  if (!r.ok) return r;
  if (!Array.isArray(r.valor)) return { ok: false, motivo: 'http', estado: null, codigo: null };
  const cargo = r.valor.map(cargoConsultado).find((x) => x !== null && x.ordenId === ordenId) ?? null;
  return { ok: true, valor: cargo };
}

/**
 * `POST /charges/:id/refund`: sin `amount` Openpay devuelve el total del cargo; con `importeCentavos`, un reembolso parcial con `amount`
 * como texto exacto (`importePasarela`, igual que el cargo). TODO: Verify en el sandbox (T-8 del T-0 019): el parcial con `amount`, un
 * segundo parcial sobre el mismo cargo, el `status` después de un parcial y la forma de `refund.amount` con varios reembolsos.
 */
export async function reembolsar(c: CredencialesOpenpay, cargoId: string, descripcion: string, pedir: typeof fetch = fetch, importeCentavos?: number): Promise<ResultadoOpenpay<ReembolsoHecho>> {
  if (!ID_CARGO.test(cargoId)) return { ok: false, motivo: 'http', estado: null, codigo: null };
  const cuerpo = importeCentavos === undefined ? { description: descripcion } : { description: descripcion, amount: importePasarela(importeCentavos) };
  const r = await pedirOpenpay(c, `/charges/${cargoId}/refund`, { method: 'POST', cuerpo }, pedir);
  if (!r.ok) return r;
  const v = r.valor as { id?: unknown } | null;
  return { ok: true, valor: { id: texto(v?.id) } };
}

/**
 * S3: el smoke de llaves después de cada deploy: un GET autenticado de solo lectura (el último cargo) contra la URL base del modo. Una
 * llave de sandbox contra producción (o al revés) da 401.
 */
export async function verificarLlaves(c: CredencialesOpenpay, pedir: typeof fetch = fetch): Promise<ResultadoOpenpay<null>> {
  const r = await pedirOpenpay(c, '/charges?limit=1', { method: 'GET' }, pedir);
  return r.ok ? { ok: true, valor: null } : r;
}

/** Texto corto del fallo para el log: `409 (openpay 1006)`, `401`, `timeout` o `red`. Nunca la llave, el cuerpo ni datos del cliente. */
export function describirFalloOpenpay(r: Extract<ResultadoOpenpay<unknown>, { ok: false }>): string {
  if (r.motivo !== 'http') return r.motivo;
  return `${r.estado ?? 'sin id'}${r.codigo ? ` (openpay ${r.codigo})` : ''}`;
}

/** La pasarela real; con el modo `apagado` no hay credenciales y cualquier llamada es un error de programación (el servicio no llega aquí). */
export function pasarelaOpenpay(c: CredencialesOpenpay | null, pedir: typeof fetch = fetch): PasarelaPagos {
  const conLlaves = (): CredencialesOpenpay => {
    if (!c) throw new Error('El pago en línea está apagado (PAGOS_EN_LINEA_MODO): no hay pasarela.');
    return c;
  };
  return {
    crearCargo: (d) => crearCargo(conLlaves(), d, pedir),
    consultarCargo: (id) => consultarCargo(conLlaves(), id, pedir),
    buscarCargoPorOrden: (orden) => buscarCargoPorOrden(conLlaves(), orden, pedir),
    reembolsar: (id, descripcion, importe) => reembolsar(conLlaves(), id, descripcion, pedir, importe),
  };
}

/**
 * El resultado del smoke de llaves (CLI `pagos-verificar`, S3) como código de salida: 0 si las llaves del modo responden, 1 si no (401
 * de una llave de otro ambiente, red, timeout) y 2 con el modo apagado (no hay nada que verificar: no cuenta como verde).
 */
export async function smokeLlaves(c: CredencialesOpenpay | null, pedir: typeof fetch = fetch): Promise<{ codigo: 0 | 1 | 2; mensaje: string }> {
  if (!c) return { codigo: 2, mensaje: 'PAGOS_EN_LINEA_MODO=apagado: no hay llaves que verificar.' };
  const r = await verificarLlaves(c, pedir);
  if (r.ok) return { codigo: 0, mensaje: `Llaves de Openpay válidas para el modo ${c.modo} (${HOST_OPENPAY[c.modo]}).` };
  return { codigo: 1, mensaje: `Las llaves de Openpay no responden en el modo ${c.modo} (${HOST_OPENPAY[c.modo]}): ${describirFalloOpenpay(r)}.` };
}
