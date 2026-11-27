import { estadoCobranza } from './estado-cobranza';
import { diferenciaMeses, Fecha, Mes, normalizarMes, siguienteMes, sumarMeses } from './meses';
import { Ciclo, cicloQueContiene, rangoVigenciaEscolar } from './precios';
import { inicioAnualidad, mesesVencidos, TagCobro } from './ticket';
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
  /** Ciclo escolar: fin del ciclo configurado que contiene el inicio de la nueva vigencia; null si no hay (REQ-96). */
  vigenteHastaSugerida: Fecha | null;
  /** Ciclo escolar: rango permitido de "Vigente hasta". */
  rango: { min: Fecha; max: Fecha } | null;
}

export interface ContextoPropuesta {
  hoy: Fecha;
  mesesGracia: number;
  diasAviso: number;
  ciclos: readonly Ciclo[];
  /** `privadas.tope_vigencia_escolar_meses` (12 por omisión). */
  topeVigenciaEscolarMeses: number;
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
      const { inicio, min, max } = rangoVigenciaEscolar(t.pagadoHasta, ctx.hoy, ctx.topeVigenciaEscolarMeses);
      return { ...base, esquema: 'ciclo', desde: null, meses: 0, vigenteHastaSugerida: cicloQueContiene(ctx.ciclos, inicio)?.fin ?? null, rango: { min, max } };
    }
    if (t.pagadoHasta === null) return { ...base, esquema: 'mensual', desde: mesHoy, meses: 1, vigenteHastaSugerida: null, rango: null };
    const desde = siguienteMes(normalizarMes(t.pagadoHasta));
    const meses = Math.max(1, diferenciaMeses(desde, mesHoy) + 1);
    return { ...base, esquema: 'mensual', desde, meses, vigenteHastaSugerida: null, rango: null };
  });
}

export interface PropuestaAnualidad {
  /** Mensualidades vencidas que van antes de la anualidad (REQ-59); null si no hay. */
  vencidas: { desde: Mes; meses: number } | null;
  anual: { desde: Mes; hasta: Mes };
}

/** Lo que arma el ticket cuando el cajero elige anualidad para un residente (REQ-59, AC-119). */
export function proponerAnualidad(tag: TagCobro, hoy: Fecha): PropuestaAnualidad {
  const desde = inicioAnualidad(tag.pagadoHasta, hoy);
  return { vencidas: mesesVencidos(tag.pagadoHasta, hoy), anual: { desde, hasta: sumarMeses(desde, 11) } };
}
