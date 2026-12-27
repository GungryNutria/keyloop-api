/** Por qué un TAG cancelado no se puede reactivar (spec 017, S-4, D-9); nulo si se puede o si no está cancelado. */
export type NoReactivable = 'REASIGNADO' | 'REPUESTO' | 'ANULADO';

export interface TagParaReactivar {
  estadoAdmin: string;
  /** Spec 041: el número ya no es de esta persona: se devolvió, se bloqueó o se entregó otra vez (`tags.asignacion_actual` es falso). */
  reasignado?: boolean;
  /** Otro TAG lo reemplazó (`tags.repone_a_tag_id` apunta a él). */
  repuesto: boolean;
  /** Lo dio de alta un ticket (`creado_por_ticket_id`) que se anuló. */
  anulado: boolean;
}

/**
 * Un cancelado se reactiva salvo que lo haya repuesto otro TAG (volverían a estar los dos) o que su alta se haya anulado (el
 * cobro que lo creó ya no existe). Tampoco si su número ya no es suyo (spec 041). Gana REASIGNADO y luego REPUESTO. Fuera de `cancelado` es nulo: no hay qué reactivar.
 */
export function noReactivable(t: TagParaReactivar): NoReactivable | null {
  if (t.estadoAdmin !== 'cancelado') return null;
  if (t.reasignado) return 'REASIGNADO';
  if (t.repuesto) return 'REPUESTO';
  if (t.anulado) return 'ANULADO';
  return null;
}

export interface SolicitudReactivar {
  motivo: string | null | undefined;
  estadoAdmin: string;
  /** Spec 041: su número se devolvió, se bloqueó o se entregó otra vez (`tags.asignacion_actual` es falso). */
  reasignado: boolean;
  repuesto: boolean;
  anulado: boolean;
  titularEnBaja: boolean;
}

/** Por qué se rechaza la reactivación: el estado HTTP, el código estable y el mensaje del contrato (spec 017, S-4). */
export interface RechazoReactivar {
  estado: 409 | 422;
  codigo: 'MOTIVO_REQUERIDO' | 'TRANSICION_INVALIDA' | 'TAG_REASIGNADO' | 'TAG_REPUESTO_NO_REACTIVABLE' | 'TAG_ANULADO_NO_REACTIVABLE' | 'TITULAR_EN_BAJA';
  mensaje: string;
}

/**
 * Reglas de `accion: 'reactivar'` en este orden: motivo, que esté cancelado, reasignado, repuesto, anulado y titular en baja. Nulo si se
 * puede reactivar. El servicio toma los candados antes y lanza el rechazo como `ErrorApi`.
 */
export function rechazoReactivar(s: SolicitudReactivar): RechazoReactivar | null {
  if (typeof s.motivo !== 'string' || s.motivo.trim() === '') return { estado: 422, codigo: 'MOTIVO_REQUERIDO', mensaje: 'El cambio de estado necesita un motivo.' };
  if (s.estadoAdmin !== 'cancelado') return { estado: 422, codigo: 'TRANSICION_INVALIDA', mensaje: `No se puede reactivar un TAG que está ${s.estadoAdmin}.` };
  if (s.reasignado) return { estado: 409, codigo: 'TAG_REASIGNADO', mensaje: 'Ese TAG se devolvió, se bloqueó o se entregó otra vez: esta asignación no se reactiva.' };
  const porque = noReactivable(s);
  if (porque === 'REPUESTO') return { estado: 422, codigo: 'TAG_REPUESTO_NO_REACTIVABLE', mensaje: 'Lo reemplazó otro TAG: no se reactiva.' };
  if (porque === 'ANULADO') return { estado: 422, codigo: 'TAG_ANULADO_NO_REACTIVABLE', mensaje: 'Se anuló el ticket que lo dio de alta: no se reactiva.' };
  if (s.titularEnBaja) return { estado: 409, codigo: 'TITULAR_EN_BAJA', mensaje: 'El titular está dado de baja: no se puede reactivar su TAG.' };
  return null;
}
