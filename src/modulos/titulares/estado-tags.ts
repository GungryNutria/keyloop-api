import type { EntityManager } from 'typeorm';
import type { Config } from '../../comun/config';
import { hoyEnZona } from '../../comun/hoy';
import { estadoCobranza } from '../../core/estado-cobranza';
import { diferenciaMeses, normalizarMes } from '../../core/meses';
import { Privada, Tag, Vehiculo } from '../../db/entidades';
import type { TagVistaDto } from './titulares.dto';

export interface ContextoEstado {
  hoy: string;
  mesesGracia: number;
  diasAviso: number;
}

/** Hoy y las reglas de vigencia de la privada activa. */
export async function contextoEstado(m: EntityManager, privadaId: string, config: Config): Promise<ContextoEstado> {
  const p = await m.findOneByOrFail(Privada, { id: privadaId });
  return { hoy: hoyEnZona(p.zonaHoraria, config.keyloopHoy), mesesGracia: p.mesesGracia, diasAviso: p.diasAviso };
}

/** El estado de cobranza se calcula al leer (REQ-99): no hay dónde capturarlo. */
export function vistaTag(t: Tag, c: ContextoEstado, vehiculos: readonly Vehiculo[] = []): TagVistaDto {
  const v = t.vehiculoId ? vehiculos.find((x) => x.id === t.vehiculoId) : undefined;
  const estado = estadoCobranza({ pagadoHasta: t.pagadoHasta, sinCobro: t.sinCobro, hoy: c.hoy, mesesGracia: c.mesesGracia, diasAviso: c.diasAviso });
  const atrasado = estado === 'MOROSO' || estado === 'SUSPENDER';
  return {
    id: t.id,
    numero: t.numero,
    pagadoHasta: t.pagadoHasta ? normalizarMes(t.pagadoHasta) : null,
    estadoCobranza: estado,
    mesesAtraso: atrasado ? diferenciaMeses(normalizarMes(t.pagadoHasta as string), normalizarMes(c.hoy)) : 0,
    estadoAdmin: t.estadoAdmin as TagVistaDto['estadoAdmin'],
    sinCobro: t.sinCobro,
    vehiculo: v ? { id: v.id, descripcion: v.marcaModelo ?? '', placas: v.placas } : null,
  };
}
