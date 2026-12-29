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

/** Los TAGs libres que la caja ve de una vez (spec 041, lupa de la caja): por omisión y tope. */
export const LIBRES_POR_OMISION = 20;
export const LIBRES_TOPE = 50;

/**
 * Los números de 8 dígitos que empiezan con `prefijo` (de 1 a 8 dígitos), como rango cerrado: así la búsqueda usa el índice único
 * `(privada_id, numero)` sin depender de la collation de `LIKE`.
 */
export function rangoDePrefijo(prefijo: string): { desde: string; hasta: string } {
  if (!/^\d{1,8}$/.test(prefijo)) throw new RangeError(`prefijo inválido: ${prefijo}`);
  return { desde: prefijo.padEnd(8, '0'), hasta: prefijo.padEnd(8, '9') };
}
