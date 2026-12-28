/**
 * Inventario de TAGs (spec 041): `inventario_tags` es el plástico (una fila por número) y `tags`, cada entrega a una persona. La caja solo
 * vende los que están Libres.
 */

/** Lo guardado. `retirado`: se deshizo su bloque; no se muestra ni se vende. */
export type EstadoInventario = 'libre' | 'entregado' | 'bloqueado' | 'retirado';
/** Lo que se ve: `entregado` es «En uso» si su asignación actual sigue o «No devuelto» si está cancelada. */
export const ESTADOS_VISIBLES = ['libre', 'en_uso', 'no_devuelto', 'bloqueado'] as const;
export type EstadoVisible = (typeof ESTADOS_VISIBLES)[number];
export const MOTIVOS_BLOQUEO = ['perdido', 'robado', 'danado'] as const;
export type MotivoBloqueo = (typeof MOTIVOS_BLOQUEO)[number];
export type EstadoDisponibilidad = 'LIBRE' | 'EN_USO' | 'NO_DEVUELTO' | 'BLOQUEADO' | 'NO_REGISTRADO';

export const TOPE_BLOQUE = 1000;
const ULTIMO_POSIBLE = 99_999_999;
export const TEXTO_MOTIVO: Record<MotivoBloqueo, string> = { perdido: 'perdido', robado: 'robado', danado: 'dañado' };

/** Si se puede vender un número: manda su asignación actual (`estadoAdmin` de `tags`, nulo si no tiene) y luego el inventario. */
export function disponibilidad(x: { asignacion: string | null; inventario: EstadoInventario | null }): EstadoDisponibilidad {
  if (x.asignacion !== null) return x.asignacion === 'cancelado' ? 'NO_DEVUELTO' : 'EN_USO';
  if (x.inventario === 'libre') return 'LIBRE';
  if (x.inventario === 'bloqueado') return 'BLOQUEADO';
  return x.inventario === 'entregado' ? 'NO_DEVUELTO' : 'NO_REGISTRADO';
}

export function estadoVisible(d: EstadoDisponibilidad): EstadoVisible | null {
  return ({ LIBRE: 'libre', EN_USO: 'en_uso', NO_DEVUELTO: 'no_devuelto', BLOQUEADO: 'bloqueado', NO_REGISTRADO: null } as const)[d];
}

/** Por qué no se vende, para quien está en la caja; nulo si está Libre. `gestiona`: tiene `inventario.gestionar` y lo puede arreglar. */
export function mensajeNoDisponible(d: EstadoDisponibilidad, x: { numero: string; titular: string | null; motivoBloqueo: MotivoBloqueo | null; gestiona: boolean }): string | null {
  switch (d) {
    case 'LIBRE': return null;
    case 'EN_USO': return `El TAG ${x.numero} ya existe y es de ${x.titular ?? 'otro titular'}.`;
    case 'NO_REGISTRADO': return `El TAG ${x.numero} no está en el inventario. ${x.gestiona ? 'Agrégalo en Inventario.' : 'Pide a un supervisor que lo agregue.'}`;
    case 'NO_DEVUELTO': return `El TAG ${x.numero} lo tuvo ${x.titular ?? 'otra persona'} y no está marcado como devuelto. Si ya lo tienes, ${x.gestiona ? 'márcalo en Inventario.' : 'avisa a un supervisor.'}`;
    case 'BLOQUEADO': return `El TAG ${x.numero} está bloqueado${x.motivoBloqueo ? ` (${TEXTO_MOTIVO[x.motivoBloqueo]})` : ''}. Usa otro.`;
  }
}

/** Último número de un bloque de `cantidad` desde `primero` (8 dígitos); nulo si se pasa de 99999999. */
export function ultimoDelBloque(primero: string, cantidad: number): string | null {
  if (!/^\d{8}$/.test(primero) || !Number.isInteger(cantidad) || cantidad < 1 || cantidad > TOPE_BLOQUE) throw new RangeError(`bloque inválido: ${primero} × ${cantidad}`);
  const ultimo = Number(primero) + cantidad - 1;
  return ultimo > ULTIMO_POSIBLE ? null : String(ultimo).padStart(8, '0');
}

export function siguienteNumero(ultimo: string): string | null {
  return Number(ultimo) >= ULTIMO_POSIBLE ? null : String(Number(ultimo) + 1).padStart(8, '0');
}

export const ACCIONES_INVENTARIO = ['devolver', 'no_devuelto', 'bloquear', 'desbloquear'] as const;
export type AccionInventario = (typeof ACCIONES_INVENTARIO)[number];

/**
 * A dónde lleva cada acción; nulo si no aplica en ese estado. Un TAG en uso no se toca: primero se cancela en la ficha de la persona.
 * `no_devuelto` corrige uno que se marcó devuelto o se bloqueó por error: vuelve con quien lo tuvo, si desde entonces nadie más lo recibió
 * (`recuperable`). Uno bloqueado se desbloquea antes.
 */
export function transicionInventario(accion: AccionInventario, desde: EstadoVisible, recuperable: boolean): EstadoVisible | null {
  switch (accion) {
    case 'devolver': return desde === 'no_devuelto' ? 'libre' : null;
    case 'bloquear': return desde === 'libre' || desde === 'no_devuelto' ? 'bloqueado' : null;
    case 'desbloquear': return desde === 'bloqueado' ? 'libre' : null;
    case 'no_devuelto': return desde === 'libre' && recuperable ? 'no_devuelto' : null;
  }
}

// --- inventario base (spec 049) ---

/** Lo más que puede faltar entre dos números registrados para que sea un hueco. Un salto mayor es un paquete de otra serie. */
export const MAX_HUECO = 100;
export const SIGUIENTES_POR_OMISION = 2000;
export const TOPE_SIGUIENTES = 10_000;
/** Tope de números nuevos de una vez, con los huecos. */
export const TOPE_BASE = 50_000;

export interface PlanBase {
  /** Huecos con al menos un número por rellenar. */
  huecos: number;
  /** Los números que los rellenan. */
  rellenados: number[];
  /** Los del tramo que son nuevos. */
  generados: number[];
  /** Los que faltan aquí, pero los tiene otra privada: no se crean. */
  ajenos: number;
}

/**
 * Qué números faltan: los huecos entre los `registrados` y los `siguientes` a partir de `desde`. El tramo cuenta como registrado al buscar huecos, así que
 * repetir lo mismo no encuentra nada nuevo. Los de `deOtraPrivada` se saltan: el plástico es uno solo y se podría vender dos veces.
 * Los retirados (se deshizo su bloque) son números que faltan, como cualquier otro: no acortan un salto, o deshacer un tramo lo traería de regreso.
 */
export function planearBase(registrados: readonly number[], tramo: { desde: number; siguientes: number }, deOtraPrivada: ReadonlySet<number> = new Set()): PlanBase {
  const plan: PlanBase = { huecos: 0, rellenados: [], generados: [], ajenos: 0 };
  const ya = new Set(registrados);
  const agregar = (n: number, a: number[]) => {
    if (deOtraPrivada.has(n)) plan.ajenos++;
    else a.push(n);
  };
  const delTramo = Array.from({ length: tramo.siguientes }, (_, i) => tramo.desde + i);
  for (const n of delTramo) if (!ya.has(n)) agregar(n, plan.generados);
  const todos = [...new Set([...registrados, ...delTramo])].sort((a, b) => a - b);
  for (let i = 1; i < todos.length; i++) {
    const faltan = todos[i] - todos[i - 1] - 1;
    if (faltan < 1 || faltan > MAX_HUECO) continue;
    const antes = plan.rellenados.length;
    for (let n = todos[i - 1] + 1; n < todos[i]; n++) agregar(n, plan.rellenados);
    if (plan.rellenados.length > antes) plan.huecos++;
  }
  return plan;
}

/** Un número guardado como entero, con sus 8 dígitos; nulo si no cabe. */
export const comoNumero = (n: number): string | null => (n >= 0 && n <= ULTIMO_POSIBLE ? String(n).padStart(8, '0') : null);
