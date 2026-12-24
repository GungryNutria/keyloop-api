import { puede, type Rol } from '../../core/matriz';
import type { BitacoraService } from '../bitacora/bitacora.service';

/*
 * Spec 035 (R1 a R5): lo que solicita un administrador nace aprobado, en la misma transacción que su efecto. Quien llama toma antes los
 * candados del efecto (en el orden global de AGENTS.md), valida, inserta la solicitud YA aprobada con `resueltaAlNacer`, aplica el efecto
 * y deja `registrarAprobacionAutomatica`: nunca pasa por `pendiente`, y cualquier error revierte todo (la solicitud y la bitácora también).
 */

/** ¿Este rol aprueba al crear lo que solicita? (`solicitud.autoaprobar`: solo el administrador.) */
export function autoaprueba(rol: Rol): boolean {
  return puede('solicitud.autoaprobar', rol);
}

/** Los campos de una solicitud que nace aprobada por quien la pide; el `resolucion` CHECK exige `resuelta_por` con `estado <> 'pendiente'`. */
export function resueltaAlNacer(usuarioId: string): { estado: 'aprobada'; resueltaPor: string; resueltaEn: Date } {
  return { estado: 'aprobada', resueltaPor: usuarioId, resueltaEn: new Date() };
}

/**
 * La entrada `solicitud/aprobar` con `despues.automatica: true` (se conserva también la `solicitar_*` de cada tipo): la bitácora distingue
 * lo aprobado al nacer de una pendiente vieja que el administrador aprobó a mano. Firma el mismo usuario como solicitó y autorizó.
 */
export async function registrarAprobacionAutomatica(
  bitacora: BitacoraService,
  a: { solicitudId: string; privadaId: string; usuarioId: string; motivo: string; despues?: Record<string, unknown> },
): Promise<void> {
  await bitacora.registrar({
    entidad: 'solicitud', entidadId: a.solicitudId, privadaId: a.privadaId, accion: 'aprobar',
    despues: { estado: 'aprobada', ...a.despues, automatica: true }, motivo: a.motivo, usuarioId: a.usuarioId, autorizoId: a.usuarioId,
  });
}
