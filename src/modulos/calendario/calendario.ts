import type { EntityManager } from 'typeorm';
import type { Calendario } from '../../core/calendario';
import { normalizarMes } from '../../core/meses';

/**
 * El calendario de cobro activo de la privada, con todos sus días vigentes; nulo si no tiene o aún no aplica (corte fijo). Todo lector del estado de
 * cobranza lo pide aquí, una vez por petición. Funciona con cualquier rol que lea la privada, también el residente y el de sistema.
 */
export async function calendarioDe(m: EntityManager, privadaId: string): Promise<Calendario | null> {
  const [fila]: { aplica_desde: string; inhabiles: string[] }[] = await m.query(
    `SELECT c.aplica_desde::text AS aplica_desde,
       ARRAY(SELECT d.fecha::text FROM dias_inhabiles d WHERE d.privada_id = c.privada_id AND d.retirado_en IS NULL) AS inhabiles
     FROM calendarios_cobro c WHERE c.privada_id = $1 AND c.aplica_desde IS NOT NULL`,
    [privadaId],
  );
  return fila ? { aplicaDesde: normalizarMes(fila.aplica_desde), inhabiles: new Set(fila.inhabiles) } : null;
}
