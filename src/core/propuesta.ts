import type { Calendario } from './calendario';
import { estadoCobranza } from './estado-cobranza';
import { periodoQueVence } from './fechas-cobranza';
import { diferenciaMeses, Fecha, Mes, normalizarMes, periodoDe, siguienteMes, sumarMeses } from './meses';
import { Ciclo, cicloDeLaPrivada, cicloQueContiene, rangoVigenciaEscolar } from './precios';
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
  /** Ciclo escolar: fin del ciclo de la privada (`cicloDeLaPrivada`) si contiene el inicio de la nueva vigencia; null si no hay (REQ-96). */
  vigenteHastaSugerida: Fecha | null;
  /** Ciclo escolar: rango permitido de "Vigente hasta". */
  rango: { min: Fecha; max: Fecha } | null;
}

export interface ContextoPropuesta {
  hoy: Fecha;
  mesesGracia: number;
  diasAviso: number;
  /** Los no retirados. */
  ciclos: readonly Ciclo[];
  /** `privadas.tope_vigencia_escolar_meses` (12 por omisión). */
  topeVigenciaEscolarMeses: number;
  /** `privadas.dia_inicio_periodo` (1 a 28; spec 007). */
  diaInicio: number;
  /** `privadas.dias_para_pagar` (spec 017): el corte a SUSPENDER es el día D + N. */
  diasParaPagar: number;
  /** El calendario de cobro activo (SCRUM-92); nulo: corte fijo. */
  calendario: Calendario | null;
}

/**
 * Propuesta de cobro de un titular (REQ-60, D-2, D-8, REQ-96, REQ-115):
 * sus TAGs cobrables en MOROSO, SUSPENDER o SIN PAGO más los que están en AVISAR del periodo que vence (`periodoQueVence`); si ninguno
 * debe, todos los cobrables. Excluye sin cobro, cancelados y pendientes de activar.
 *
 * Decisión del Chief (2026-12-19): antes REQ-60 solo proponía a los deudores, así que el TAG por vencer de un titular con otro
 * moroso no salía en la caja, ni en el aviso 1 de la 021 (total 0), ni saldría en el Pagar del portal (020 F2), y el día del corte también
 * quedaba moroso. Un TAG al corriente que vence después (OK, o AVISAR de un periodo más adelante) sigue fuera si alguno debe.
 */
export function proponerCobro(tags: readonly TagParaPropuesta[], ctx: ContextoPropuesta): ItemPropuesta[] {
  const mesHoy = periodoDe(ctx.hoy, ctx.diaInicio);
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
        diaInicio: ctx.diaInicio,
        diasParaPagar: ctx.diasParaPagar,
        calendario: ctx.calendario,
      }),
    }))
    .sort((a, b) => a.t.numero.localeCompare(b.t.numero));

  // Spec 028 (S9, S10): solo sugiere el ciclo de la privada; una renovación que empieza después de su fin no trae sugerencia.
  const ciclo = cicloDeLaPrivada(ctx.ciclos, ctx.hoy);
  const debe = (c: (typeof cobrables)[number]) => c.estado === 'MOROSO' || c.estado === 'SUSPENDER' || c.estado === 'SIN_PAGO';
  const periodo = periodoQueVence(ctx.hoy, ctx.diaInicio);
  const vence = (c: (typeof cobrables)[number]) => c.estado === 'AVISAR' && c.t.pagadoHasta !== null && siguienteMes(normalizarMes(c.t.pagadoHasta)) === periodo;
  return (cobrables.some(debe) ? cobrables.filter((c) => debe(c) || vence(c)) : cobrables).map(({ t, estado }): ItemPropuesta => {
    const base = { tagId: t.tagId, numero: t.numero, estado };
    if (t.tipoTitular === 'escolar') {
      const { inicio, min, max } = rangoVigenciaEscolar(t.pagadoHasta, ctx.hoy, ctx.topeVigenciaEscolarMeses, ctx.diaInicio);
      return { ...base, esquema: 'ciclo', desde: null, meses: 0, vigenteHastaSugerida: cicloQueContiene(ciclo ? [ciclo] : [], inicio)?.fin ?? null, rango: { min, max } };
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
export function proponerAnualidad(tag: TagCobro, hoy: Fecha, diaInicio: number): PropuestaAnualidad {
  const desde = inicioAnualidad(tag.pagadoHasta, hoy, diaInicio);
  return { vencidas: mesesVencidos(tag.pagadoHasta, hoy, diaInicio), anual: { desde, hasta: sumarMeses(desde, 11) } };
}

export interface PropuestaCuotaCasa {
  estado: EstadoCobranza;
  /** Primer mes propuesto y cuántos: la misma regla que la mensualidad de un TAG (REQ-60). */
  desde: Mes;
  meses: number;
}

/**
 * Cuota de la casa propuesta (spec 008, R-5): del mes siguiente al pagado por la casa hasta el periodo en curso (al menos uno);
 * sin pagos, el periodo en curso. El estado es el de la casa, con la misma regla (y el mismo día de inicio) que un TAG.
 */
export function proponerCuotaCasa(pagadoHasta: Mes | Fecha | null, ctx: Pick<ContextoPropuesta, 'hoy' | 'mesesGracia' | 'diasAviso' | 'diaInicio' | 'diasParaPagar' | 'calendario'>): PropuestaCuotaCasa {
  const estado = estadoCobranza({ pagadoHasta, sinCobro: false, hoy: ctx.hoy, mesesGracia: ctx.mesesGracia, diasAviso: ctx.diasAviso, diaInicio: ctx.diaInicio, diasParaPagar: ctx.diasParaPagar, calendario: ctx.calendario });
  const mesHoy = periodoDe(ctx.hoy, ctx.diaInicio);
  if (pagadoHasta === null) return { estado, desde: mesHoy, meses: 1 };
  const desde = siguienteMes(normalizarMes(pagadoHasta));
  return { estado, desde, meses: Math.max(1, diferenciaMeses(desde, mesHoy) + 1) };
}
