import type { EntityManager } from 'typeorm';
import { ErrorApi } from '../../comun/error-api';
import { type Calendario, MAXIMO_RECORRIDO, type TipoDia } from '../../core/calendario';
import { normalizarMes } from '../../core/meses';

/**
 * El calendario de cobro activo de la privada, con todos sus días vigentes; nulo si no tiene o aún no aplica (corte fijo). Todo lector del estado de
 * cobranza lo pide aquí, una vez por petición. Funciona con cualquier rol que lea la privada, también el residente y el de sistema.
 */
export async function calendarioDe(m: EntityManager, privadaId: string): Promise<Calendario | null> {
  const [fila]: { aplica_desde: string; dias: Record<string, TipoDia> }[] = await m.query(
    `SELECT c.aplica_desde::text AS aplica_desde,
       (SELECT coalesce(json_object_agg(d.fecha, d.tipo), '{}') FROM calendario_dias d WHERE d.privada_id = c.privada_id AND d.retirado_en IS NULL) AS dias
     FROM calendarios_cobro c WHERE c.privada_id = $1 AND c.aplica_desde IS NOT NULL`,
    [privadaId],
  );
  return fila ? { aplicaDesde: normalizarMes(fila.aplica_desde), dias: new Map(Object.entries(fila.dias)) } : null;
}

/** 422: lo da guardar días y también cambiar el día de inicio o los días para pagar. */
export function errorCorteMuyTarde(x: { periodo: string; corteBase: string; corte: string }): ErrorApi {
  return new ErrorApi(422, 'CORTE_MUY_TARDE', `Con esos días, un corte se recorrería más de ${MAXIMO_RECORRIDO} días. Quita alguno.`, { detalles: x });
}
