import type { EntityManager, SelectQueryBuilder } from 'typeorm';
import { Solicitud } from '../../db/entidades';
import type { ConsultaHistorialDto } from './solicitudes.dto';

/**
 * Spec 035 (R6, T-3): la consulta del Historial. Las resueltas de la privada (`estado <> 'pendiente'`, el predicado del índice parcial
 * `solicitudes_historial_idx`) por `resuelta_en` descendente y `id` descendente. `desde` y `hasta` son días locales de la privada: la zona
 * se aplica a los LÍMITES, no a la columna (con `resuelta_en::date` se usaría la zona del servidor y se perdería el índice). Se exporta
 * para que la prueba de rendimiento (AC-17) haga `EXPLAIN` de esta misma consulta.
 */
export function consultaHistorial(m: EntityManager, privadaId: string, zona: string, q: ConsultaHistorialDto): SelectQueryBuilder<Solicitud> {
  const qb = m.createQueryBuilder(Solicitud, 'x').where('x.privadaId = :p', { p: privadaId }).andWhere("x.estado <> 'pendiente'");
  if (q.tipo) qb.andWhere('x.tipo = :tipo', { tipo: q.tipo });
  if (q.resultado) qb.andWhere('x.estado = :resultado', { resultado: q.resultado });
  if (q.desde) qb.andWhere('x.resueltaEn >= (CAST(CAST(:desde AS date) AS timestamp) AT TIME ZONE :tz)', { desde: q.desde, tz: zona });
  if (q.hasta) qb.andWhere('x.resueltaEn < (CAST(CAST(:hasta AS date) + 1 AS timestamp) AT TIME ZONE :tz)', { hasta: q.hasta, tz: zona });
  // La marca se deriva (aprobada y resuelta por quien la pidió): ver `SolicitudDto.autoaprobada`.
  if (q.autoaprobada === 'true') qb.andWhere("x.estado = 'aprobada' AND x.resueltaPor = x.solicitadaPor");
  if (q.autoaprobada === 'false') qb.andWhere("NOT (x.estado = 'aprobada' AND x.resueltaPor = x.solicitadaPor)");
  return qb.orderBy('x.resueltaEn', 'DESC').addOrderBy('x.id', 'DESC');
}
