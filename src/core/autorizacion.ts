import { type Accion, type Rol, puede, puedeAutorizar } from './matriz';

/** Tipos cuya autorización exige además su propia acción de la matriz; `cierre_ajuste` → `cierre.modificar`: solo el administrador (spec 011, D-T5). */
export const ACCION_DEL_TIPO: Partial<Record<string, Accion>> = { gasto_cancelacion: 'gasto.cancelar', cierre_ajuste: 'cierre.modificar' };

export interface Autorizador {
  usuarioId: string;
  rol: Rol;
}

export interface SolicitudAutorizable {
  tipo: string;
  solicitadaPor: string;
  registroDineroPor: string | null;
}

/**
 * Por qué `quien` no puede autorizar la solicitud (principio 2, AC-71, AC-72); nulo si puede. Regla de dos personas: nadie autoriza lo
 * que solicitó ni lo que cobró, y lo cobrado por un supervisor lo autoriza un administrador. `rolCobrador` es el rol de
 * `registroDineroPor` (indefinido si no hay dinero de por medio, como en una suspensión).
 * Spec 035: el administrador (`solicitud.autoaprobar`) queda exento de las dos primeras: también aprueba o rechaza lo suyo que ya estaba
 * pendiente. Se juzga con el rol de este momento, no con el que tenía al pedirla.
 */
export function razonNoAutorizable(quien: Autorizador, sol: SolicitudAutorizable, rolCobrador: string | undefined): string | null {
  if (!puede('solicitud.autorizar', quien.rol)) return 'No tienes permiso para autorizar.';
  // Revisión por tipo (spec 010, H-E): la acción de la matriz del tipo también debe dejar autorizar a ese rol.
  const accion = ACCION_DEL_TIPO[sol.tipo];
  if (accion && !puedeAutorizar(accion, quien.rol)) return 'No tienes permiso para autorizar.';
  if (!puede('solicitud.autoaprobar', quien.rol)) {
    if (quien.usuarioId === sol.solicitadaPor) return 'Nadie autoriza lo que solicitó.';
    if (quien.usuarioId === sol.registroDineroPor) return 'Nadie autoriza lo que cobró.';
  }
  if (rolCobrador === 'supervisor' && quien.rol !== 'administrador') return 'Lo cobrado por un supervisor lo autoriza un administrador.';
  return null;
}
