export type Rol = 'cajero' | 'supervisor' | 'administrador' | 'operador';

/**
 * Qué puede hacer cada rol en una acción:
 * `no` no participa; `si` la hace; `captura`, `solicita` y `autoriza` son los pasos de la regla de dos personas;
 * `pendiente` la hace pero el resultado queda pendiente de activar (D-1);
 * `asignadas`, `empresa`, `turno`, `dia-mes` y `todo` son alcances.
 */
export type Nivel = 'no' | 'si' | 'captura' | 'solicita' | 'autoriza' | 'pendiente' | 'asignadas' | 'empresa' | 'turno' | 'dia-mes' | 'todo';

type Fila = readonly [cajero: Nivel, supervisor: Nivel, administrador: Nivel, operador: Nivel];

/** Única fuente de la matriz de permisos (spec 001, §Matriz). Cada endpoint declara el id de su acción. */
export const MATRIZ = {
  'ticket.cobrar': ['si', 'si', 'si', 'no'],
  'ticket.reimprimir': ['si', 'si', 'si', 'no'],
  'titular.alta': ['si', 'si', 'si', 'no'],
  'titular.altaSinCobro': ['no', 'si', 'si', 'no'],
  'reporte.sinCobro': ['no', 'si', 'si', 'no'],
  'fiscales.capturar': ['si', 'si', 'si', 'no'],
  'fiscales.editar': ['no', 'si', 'si', 'no'],
  'ticket.marcarFactura': ['si', 'si', 'si', 'no'],
  'titular.editar': ['no', 'si', 'si', 'no'],
  // Completar un dato opcional que está vacío no cambia nada ya registrado: también lo hace el cajero (REQ-129).
  'titular.completar': ['si', 'si', 'si', 'no'],
  'tag.estadoAdmin': ['no', 'si', 'si', 'no'],
  'tag.reponer': ['pendiente', 'si', 'si', 'no'],
  'tag.activarReposicion': ['no', 'autoriza', 'si', 'no'],
  'cobranza.ver': ['si', 'si', 'si', 'no'],
  'ticket.anular': ['solicita', 'autoriza', 'si', 'no'],
  'descuento.catalogo': ['si', 'si', 'si', 'no'],
  'descuento.libre': ['solicita', 'autoriza', 'si', 'no'],
  'marbete.asignar': ['si', 'si', 'si', 'no'],
  'marbete.reasignarBaja': ['no', 'si', 'si', 'no'],
  'gasto.registrar': ['captura', 'autoriza', 'si', 'no'],
  'gasto.cancelar': ['solicita', 'autoriza', 'si', 'no'],
  'turno.corte': ['si', 'si', 'si', 'no'],
  'cierre.dia': ['no', 'si', 'si', 'no'],
  'cierre.modificar': ['no', 'solicita', 'autoriza', 'no'],
  'panel.exportar': ['no', 'si', 'si', 'no'],
  'privada.elegir': ['asignadas', 'asignadas', 'empresa', 'no'],
  'reportes.ver': ['turno', 'dia-mes', 'todo', 'no'],
  'factura.gestionar': ['si', 'si', 'si', 'no'],
  'inventario.gestionar': ['no', 'si', 'si', 'no'],
  'config.administrar': ['no', 'no', 'si', 'no'],
  'usuarios.administrar': ['no', 'no', 'si', 'no'],
  'bitacora.ver': ['no', 'si', 'si', 'no'],
  'plataforma.altaEmpresa': ['no', 'no', 'no', 'si'],
  'plataforma.altaPrivada': ['no', 'no', 'no', 'si'],
} as const satisfies Record<string, Fila>;

export type Accion = keyof typeof MATRIZ;

const COLUMNA: Record<Rol, 0 | 1 | 2 | 3> = { cajero: 0, supervisor: 1, administrador: 2, operador: 3 };

export function nivel(accion: Accion, rol: Rol): Nivel {
  return MATRIZ[accion][COLUMNA[rol]];
}

/** Participa de alguna forma en la acción (cualquier nivel distinto de `no`). */
export function puede(accion: Accion, rol: Rol): boolean {
  return nivel(accion, rol) !== 'no';
}

/** Puede pedir la acción para que otro la autorice. */
export function puedeSolicitar(accion: Accion, rol: Rol): boolean {
  const n = nivel(accion, rol);
  return n === 'solicita' || n === 'captura' || n === 'si';
}

/** Puede aprobar o rechazar la solicitud de otro. */
export function puedeAutorizar(accion: Accion, rol: Rol): boolean {
  const n = nivel(accion, rol);
  return n === 'autoriza' || n === 'si';
}

export const ACCIONES = Object.keys(MATRIZ) as Accion[];
export const ROLES: readonly Rol[] = ['cajero', 'supervisor', 'administrador', 'operador'];
