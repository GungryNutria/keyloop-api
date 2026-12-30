import type { EntityManager } from 'typeorm';
import { ErrorApi } from '../../comun/error-api';
import { aceptaFactura, type DatosFiscalesCompletos, type EstadoFactura, normalizarFiscales, siguienteEstadoFactura } from '../../core/datos-fiscales';
import { SolicitudFactura, type Ticket } from '../../db/entidades';
import { ligar, versionVigente } from '../titulares/fiscales';

/** Spec 044: la factura que pide un ticket. La solicitud nace con él y anularlo la cambia. */

/** Los datos con que se pide. 422 antes de tomar folio: el tipo de persona no factura, faltan datos o la privada no tiene IVA. */
export function datosParaFacturar(tipoTitular: string, d: Parameters<typeof normalizarFiscales>[0] | null | undefined, ivaBp: number): DatosFiscalesCompletos {
  if (!aceptaFactura(tipoTitular)) throw new ErrorApi(422, 'FACTURA_NO_DISPONIBLE', 'Solo se factura a residentes y proveedores.');
  const r = normalizarFiscales(d ?? {});
  if (!r.valido) throw new ErrorApi(422, 'DATOS_FISCALES_REQUERIDOS', 'Faltan los datos de facturación.', { campos: r.campos });
  if (ivaBp <= 0) throw new ErrorApi(422, 'IVA_SIN_CONFIGURAR', 'Falta configurar el IVA. Avisa al administrador.');
  return r.datos;
}

/**
 * Al anular el ticket: la pendiente ya no se hace, y queda con los datos vigentes en ese momento; la hecha queda por cancelar ante el SAT, con los suyos. El
 * bloqueo de la fila espera a quien la esté atendiendo. No bloquea al titular: aquí ya se tienen los TAGs, que van después de él.
 */
export async function anularFactura(m: EntityManager, ticket: Pick<Ticket, 'id' | 'requiereFactura' | 'titularId'>, usuarioId: string): Promise<EstadoFactura | null> {
  if (!ticket.requiereFactura) return null;
  const f = await m.createQueryBuilder(SolicitudFactura, 'f').setLock('pessimistic_write').where('f.ticketId = :id', { id: ticket.id }).getOne();
  const estado = f && siguienteEstadoFactura(f.estado as EstadoFactura, 'anular_ticket');
  if (!f || !estado) return null;
  const vigente = f.estado === 'pendiente' ? await versionVigente(m, ticket.titularId) : null;
  await m.update(SolicitudFactura, { id: f.id }, { ...(vigente ? ligar(vigente) : {}), estado, motivoCancelacion: 'Se anuló el ticket', actualizadoEn: new Date(), actualizadoPor: usuarioId });
  return estado;
}
