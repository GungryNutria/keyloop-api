import { ErrorNegocio } from './errores';
import { EntradaEstado, estadoCobranza } from './estado-cobranza';
import { diferenciaMeses, Fecha, Mes, normalizarMes, periodoDe, siguienteMes, sumarMeses } from './meses';
import { tieneAdeudo } from './suspendido';
import type { EstadoAdmin, EstadoCobranza } from './tipos';

/*
 * Candado de TAG nuevo para titulares morosos (spec 026). Un titular con algo vencido (un TAG o la cuota de su casa) solo da de
 * alta otro TAG si en el mismo cobro paga todo lo vencido (R1); quien está dentro de su plazo no se bloquea (R2) y no hay
 * excepción por rol (R3). "Vencido" es la misma regla de cobranza que ya impide suspender a quien debe (R5): `tieneAdeudo`
 * (`core/suspendido.ts`) sobre `estado_cobranza` con la capa de reanudación. No es otra definición de moroso.
 */

/** Lo que cobra el TAG o la casa: P y el estado de hoy, y cómo los deja el cobro si se paga en este ticket. */
export interface CuentaVencible {
  tipo: 'tag' | 'casa';
  id: string;
  /** Número del TAG o clave de la casa, para el mensaje de la caja. */
  etiqueta: string | null;
  pagadoHasta: Mes | Fecha | null;
  /** Estado de cobranza de hoy, ya con la reanudación (`estadoConReanudacion`). */
  estado: EstadoCobranza;
  /** Solo si el ticket la paga: el pagado hasta y el estado que deja (`calcularTicket`). */
  trasCobro?: { pagadoHasta: Mes; estado: EstadoCobranza };
}

/**
 * Si el TAG cuenta para el candado: activo y cobrable por su cuenta. Un TAG cancelado o pendiente de activar, sin cobro, con
 * suspensión vigente (spec 019) o cubierto por la cuota de su casa (spec 008; ahí cuenta la casa) está fuera de cobro y no es adeudo.
 */
export function tagVencible(t: { estadoAdmin: EstadoAdmin; sinCobro: boolean; suspendido: boolean; cubiertoPorCasa: boolean }): boolean {
  return t.estadoAdmin === 'activo' && !t.sinCobro && !t.suspendido && !t.cubiertoPorCasa;
}

/** La privada para la regla de cobranza: todo `EntradaEstado` menos lo propio de la cuenta. */
export type ContextoVencido = Omit<EntradaEstado, 'pagadoHasta' | 'sinCobro'>;

/** Lo vencido de una cuenta que el ticket no cubre. */
export interface VencidoSinCubrir {
  tipo: 'tag' | 'casa';
  id: string;
  etiqueta: string | null;
  /** Primer mes vencido (P + 1). */
  desde: Mes;
  /** Último mes vencido: el periodo en curso si ya pasó su corte; si no, el anterior. */
  hasta: Mes;
  meses: number;
}

/**
 * El último mes vencido: el periodo en curso H si ya pasó su corte (deberlo es adeudo según `tieneAdeudo`); si no, H − 1.
 * Se mide con la misma regla: el estado de quien pagó hasta H − 1.
 */
function ultimoVencido(ctx: ContextoVencido): Mes {
  const h = periodoDe(ctx.hoy, ctx.diaInicio);
  const anterior = sumarMeses(h, -1);
  return tieneAdeudo(anterior, h, estadoCobranza({ ...ctx, pagadoHasta: anterior, sinCobro: false })) ? h : anterior;
}

/**
 * Lo vencido de la cuenta que el ticket deja sin pagar; nulo si no debía nada vencido o si el ticket lo paga todo. Decisión del Chief
 * (2026-12-21): para el candado, una cuenta que nunca registró un pago (P nulo: TAG importado sin pagos, plástico vendido sin mes o
 * casa sin cuota pagada) no tiene meses vencidos con fecha y no cuenta. `tieneAdeudo` no cambia: para suspender sí cuenta.
 */
export function vencidoSinCubrir(c: CuentaVencible, ctx: ContextoVencido): VencidoSinCubrir | null {
  const h = periodoDe(ctx.hoy, ctx.diaInicio);
  if (c.pagadoHasta === null || !tieneAdeudo(c.pagadoHasta, h, c.estado)) return null;
  if (c.trasCobro && !tieneAdeudo(c.trasCobro.pagadoHasta, h, c.trasCobro.estado)) return null;
  const hasta = ultimoVencido(ctx);
  const desde = siguienteMes(normalizarMes(c.pagadoHasta));
  return { tipo: c.tipo, id: c.id, etiqueta: c.etiqueta, desde, hasta, meses: Math.max(1, diferenciaMeses(desde, hasta) + 1) };
}

const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
/** «dic 2026». */
export const mesCorto = (m: Mes): string => `${MESES[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;

function describir(v: VencidoSinCubrir): string {
  const quien = v.tipo === 'casa' ? `cuota de la casa ${v.etiqueta ?? ''}`.trim() : `TAG ${v.etiqueta ?? ''}`.trim();
  const meses = v.meses === 1 ? `1 mes, ${mesCorto(v.desde)}` : `${v.meses} meses, de ${mesCorto(v.desde)} a ${mesCorto(v.hasta)}`;
  return `${quien} (${meses})`;
}

/**
 * Spec 026 (R1): un cobro que da de alta un TAG nuevo a un titular con algo vencido lleva todo lo vencido; si no, 422
 * `ADEUDO_VENCIDO` con lo que falta en `detalles.adeudos`. Sin altas no aplica (cobrar solo una parte de lo vencido sigue permitido).
 */
export function verificarAltaSinVencidos(altas: number, cuentas: readonly CuentaVencible[], ctx: ContextoVencido): void {
  if (altas === 0) return;
  const faltan = cuentas.map((c) => vencidoSinCubrir(c, ctx)).filter((v): v is VencidoSinCubrir => v !== null);
  if (faltan.length === 0) return;
  throw new ErrorNegocio(
    'ADEUDO_VENCIDO',
    `Tiene pagos vencidos: para dar de alta otro TAG, incluye en este cobro lo que debe (${faltan.map(describir).join('; ')}).`,
    {
      adeudos: faltan.map((v) => ({
        tipo: v.tipo,
        ...(v.tipo === 'tag' ? { tagId: v.id, numero: v.etiqueta } : { unidadId: v.id, clave: v.etiqueta }),
        desde: v.desde,
        hasta: v.hasta,
        meses: v.meses,
      })),
    },
  );
}
