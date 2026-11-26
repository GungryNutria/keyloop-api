import { estadoCobranza } from './estado-cobranza';
import { diferenciaMeses, Fecha, Mes, normalizarMes, siguienteMes } from './meses';
import { Ciclo, cicloPropuesto } from './precios';
import type { TagCobro } from './ticket';
import type { EstadoCobranza } from './tipos';

export interface TagParaPropuesta extends TagCobro {
  numero: string;
}

export interface ItemPropuesta {
  tagId: string;
  numero: string;
  estado: EstadoCobranza;
  esquema: 'mensual' | 'ciclo';
  /** Mensual: primer mes propuesto y cuántos. */
  desde: Mes | null;
  meses: number;
  /** Ciclo propuesto; null si no hay ciclo configurado (el cobro se rechaza con SIN_CICLO). */
  ciclo: Ciclo | null;
}

export interface ContextoPropuesta {
  hoy: Fecha;
  mesesGracia: number;
  diasAviso: number;
  ciclos: readonly Ciclo[];
}

/**
 * Propuesta de cobro de un titular (REQ-60, D-2, D-8, REQ-96, REQ-115):
 * sus TAGs cobrables en MOROSO, SUSPENDER o SIN PAGO; si ninguno debe, todos los cobrables.
 * Excluye sin cobro, sacados, cancelados y pendientes de activar.
 */
export function proponerCobro(tags: readonly TagParaPropuesta[], ctx: ContextoPropuesta): ItemPropuesta[] {
  const mesHoy = normalizarMes(ctx.hoy);
  const cobrables = tags
    .filter((t) => t.estadoAdmin === 'activo' && !t.sinCobro && t.tipoTitular !== 'visita_programada')
    .map((t) => ({
      t,
      estado: estadoCobranza({
        pagadoHasta: t.pagadoHasta,
        sinCobro: false,
        hoy: ctx.hoy,
        mesesGracia: ctx.mesesGracia,
        diasAviso: ctx.diasAviso,
      }),
    }))
    .sort((a, b) => a.t.numero.localeCompare(b.t.numero));

  const deudores = cobrables.filter((c) => c.estado === 'MOROSO' || c.estado === 'SUSPENDER' || c.estado === 'SIN_PAGO');
  return (deudores.length > 0 ? deudores : cobrables).map(({ t, estado }): ItemPropuesta => {
    const base = { tagId: t.tagId, numero: t.numero, estado };
    if (t.tipoTitular === 'escolar') {
      return { ...base, esquema: 'ciclo', desde: null, meses: 0, ciclo: cicloPropuesto(ctx.ciclos, ctx.hoy, t.pagadoHasta) ?? null };
    }
    if (t.pagadoHasta === null) return { ...base, esquema: 'mensual', desde: mesHoy, meses: 1, ciclo: null };
    const desde = siguienteMes(normalizarMes(t.pagadoHasta));
    const meses = Math.max(1, diferenciaMeses(desde, mesHoy) + 1);
    return { ...base, esquema: 'mensual', desde, meses, ciclo: null };
  });
}
