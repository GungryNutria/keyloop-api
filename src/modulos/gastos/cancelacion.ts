import type { EntityManager } from 'typeorm';
import { ErrorApi } from '../../comun/error-api';
import { Gasto, type Solicitud } from '../../db/entidades';
import type { BitacoraService } from '../bitacora/bitacora.service';

/**
 * Rama `gasto_cancelacion` de `SolicitudesService.aprobar()` (spec 010, D-T4, D-1): el gasto pasa a `cancelado` con el motivo de
 * la solicitud, quién la pidió y quién la aprobó. No se borra y conserva su folio (R-4). Quien llama ya tomó el candado
 * COMPARTIDO del cierre (spec 057). Cancelar después del cierre se permite y se muestra como diferencia posterior (R-5, Q3).
 * Bloqueo: la solicitud (FOR UPDATE, en `paraResolver`) y luego el gasto FOR NO KEY UPDATE, que no choca con el FOR KEY SHARE de la
 * FK `solicitudes_gasto_id_fk`.
 */
export async function cancelarGastoAprobado(m: EntityManager, bitacora: BitacoraService, sol: Solicitud, autorizoId: string): Promise<void> {
  const [bloqueado] = await m.query('SELECT id FROM gastos WHERE id = $1 AND privada_id = $2 FOR NO KEY UPDATE', [sol.gastoId, sol.privadaId]);
  if (!bloqueado) throw new ErrorApi(404, 'NO_ENCONTRADO', 'No se encontró lo que buscas.');
  const gasto = await m.findOneByOrFail(Gasto, { id: sol.gastoId as string });
  if (gasto.estado !== 'registrado') throw new ErrorApi(409, 'GASTO_NO_REGISTRADO', 'El gasto ya está cancelado.', { detalles: { estado: gasto.estado } });
  const ahora = new Date();
  await m.update(Gasto, { id: gasto.id }, {
    estado: 'cancelado', canceladoEn: ahora, canceladoPor: sol.solicitadaPor, canceladoMotivo: sol.motivo, canceladoAutorizoPor: autorizoId,
    actualizadoEn: ahora, actualizadoPor: autorizoId,
  });
  await bitacora.registrar({
    entidad: 'gasto', entidadId: gasto.id, privadaId: sol.privadaId, accion: 'cancelar',
    antes: { estado: 'registrado', folio: gasto.folio }, despues: { estado: 'cancelado', folio: gasto.folio },
    motivo: sol.motivo, usuarioId: sol.solicitadaPor, autorizoId,
  });
}
