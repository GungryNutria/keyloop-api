/** Por qué un TAG cancelado no se puede reactivar (spec 017, S-4, D-9); nulo si se puede o si no está cancelado. */
export type NoReactivable = 'REPUESTO' | 'ANULADO';

export interface TagParaReactivar {
  estadoAdmin: string;
  /** Otro TAG lo reemplazó (`tags.repone_a_tag_id` apunta a él). */
  repuesto: boolean;
  /** Lo dio de alta un ticket (`creado_por_ticket_id`) que se anuló. */
  anulado: boolean;
}

/**
 * Un cancelado se reactiva salvo que lo haya repuesto otro TAG (volverían a estar los dos) o que su alta se haya anulado (el
 * cobro que lo creó ya no existe). Si se cumplen las dos, gana REPUESTO. Fuera de `cancelado` es nulo: no hay qué reactivar.
 */
export function noReactivable(t: TagParaReactivar): NoReactivable | null {
  if (t.estadoAdmin !== 'cancelado') return null;
  if (t.repuesto) return 'REPUESTO';
  if (t.anulado) return 'ANULADO';
  return null;
}
