/**
 * Cliente mínimo de la API REST de Openpay México (spec 020 F2), sin SDK (el paquete `openpay` de npm no se publica desde 2020): `fetch`,
 * `AbortSignal.timeout` y un resultado tipado, como `whatsapp.ts`. No lanza ni escribe al log: nunca sale la llave, la cabecera
 * `Authorization`, el cuerpo ni los datos del cliente; el llamador decide qué hacer con un fallo.
 */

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

/** Lo que el servicio manda para crear un cargo con redirección (checkout hospedado). */
export interface DatosCargo {
  /** `pagos_en_linea.id`: único entre todas las transacciones de la cuenta, así que repetirlo da 1006/409 en lugar de otro cargo. */
  ordenId: string;
  /** Texto exacto con 2 decimales (`importePasarela`). */
  importe: string;
  /** Sin datos personales (S17). */
  descripcion: string;
  cliente: { nombre: string; correo: string };
  /** `APP_ORIGEN` + la ruta de regreso del portal (nunca desde `Host`). */
  urlRegreso: string;
  /** La IP del residente: Openpay la exige en `X-Forwarded-For` (antifraude). */
  ipCliente: string;
}

/** Lo que se guarda del cargo creado: nada de la tarjeta ni del cliente. */
export interface CargoCreado {
  id: string;
  estado: string;
  /** `payment_method.url`; el servicio la valida contra el host del modo antes de dársela al residente. */
  url: string | null;
}

export type ResultadoOpenpay<T> =
  | { ok: true; valor: T }
  /** `http`: Openpay respondió sin 2xx (`estado` = código HTTP, `codigo` = `error_code` si vino); `timeout` y `red`: sin respuesta. */
  | { ok: false; motivo: 'http' | 'timeout' | 'red'; estado: number | null; codigo: number | null };

/** El puerto de la pasarela (se inyecta con `PASARELA_PAGOS`; las pruebas usan un falso). */
export interface PasarelaPagos {
  crearCargo(d: DatosCargo): Promise<ResultadoOpenpay<CargoCreado>>;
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

/**
 * Crea el cargo con redirección: `method: card`, `confirm: false` (Openpay responde `charge_pending` con la URL de su formulario),
 * `send_email: false` (S17: el comprobante es el ticket de keyloop) y `redirect_url`. Un 2xx sin `id` es un fallo `http`.
 * `amount` va como texto JSON exacto (`"360.00"`, sin flotantes): el sandbox lo aceptó (200 `charge_pending`, 2026-12-19) y devuelve
 * `payment_method.url` en `https://sandbox-api.openpay.mx/v1/<merchant>/charges/<cargo>/card_capture` (el host que valida S4).
 */
export async function crearCargo(c: CredencialesOpenpay, d: DatosCargo, pedir: typeof fetch = fetch): Promise<ResultadoOpenpay<CargoCreado>> {
  const r = await pedirOpenpay(c, '/charges', {
    method: 'POST',
    ip: d.ipCliente,
    cuerpo: {
      method: 'card', amount: d.importe, currency: 'MXN', description: d.descripcion, order_id: d.ordenId, confirm: false, send_email: false,
      redirect_url: d.urlRegreso, customer: { name: d.cliente.nombre, email: d.cliente.correo },
    },
  }, pedir);
  if (!r.ok) return r;
  const v = r.valor as { id?: unknown; status?: unknown; payment_method?: { url?: unknown } } | null;
  if (typeof v?.id !== 'string' || !v.id) return { ok: false, motivo: 'http', estado: null, codigo: null };
  return { ok: true, valor: { id: v.id, estado: typeof v.status === 'string' ? v.status : '', url: typeof v.payment_method?.url === 'string' ? v.payment_method.url : null } };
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
  return {
    crearCargo: (d) => {
      if (!c) throw new Error('El pago en línea está apagado (PAGOS_EN_LINEA_MODO): no hay pasarela.');
      return crearCargo(c, d, pedir);
    },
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
