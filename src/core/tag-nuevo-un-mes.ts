import { Centavos } from './dinero';
import { ErrorNegocio } from './errores';
import { precioMensual, Tarifa } from './precios';
import type { TipoTitular } from './tipos';

/*
 * TAG nuevo con al menos un mes de servicio (spec 032). En la caja, el alta de un TAG nuevo exige cobrar en el mismo ticket al menos un
 * mes de servicio de ese TAG: mensualidad, anualidad o ciclo escolar (R1). No aplica a quien no paga servicio (tarifa en $0 o sin cobro)
 * ni a la reposición, que no es un alta (R2); tampoco a un TAG que cubre la cuota de su casa, donde el servicio es la cuota de la casa y
 * no del TAG (R3). Sin excepciones por rol (R4). No toca TAGs que ya existen ni la importación.
 */

/** Un TAG que el ticket da de alta, con lo que decide si debe llevar servicio. */
export interface AltaDelTicket {
  /** Posición en `alta.tags` (la que la web conoce como `tagIndiceAlta`). */
  indice: number;
  numero: string | null;
  tipoTitular: TipoTitular;
  /** El TAG no paga servicio (visita programada o personal especial a $0). */
  sinCobro: boolean;
  /** Spec 008: la cuota de su casa lo cubre; el servicio es el de la casa. */
  cubiertoPorCasa: boolean;
  /** El ticket trae un renglón de mensualidad, anualidad o ciclo de este TAG. */
  conServicio: boolean;
}

/** Precio del servicio del tipo en la tarifa vigente: la mensualidad o, para el escolar, el ciclo. Nulo si el tipo no paga servicio. */
export function precioDeServicio(tarifa: Tarifa, tipo: TipoTitular): Centavos | null {
  return tipo === 'escolar' ? tarifa.cicloEscolar : precioMensual(tarifa, tipo);
}

/** R2 y R3: el alta no exige servicio si no paga (sin cobro o precio $0) o si lo cubre su casa. */
export function altaExentaDeServicio(a: Pick<AltaDelTicket, 'tipoTitular' | 'sinCobro' | 'cubiertoPorCasa'>, tarifa: Tarifa): boolean {
  if (a.sinCobro || a.cubiertoPorCasa) return true;
  const precio = precioDeServicio(tarifa, a.tipoTitular);
  return precio === null || precio === 0;
}

/** R1: cada TAG nuevo sujeto a la regla lleva su servicio en el ticket; si no, 422 `TAG_NUEVO_SIN_MES` con los TAGs que faltan. */
export function verificarAltasConServicio(altas: readonly AltaDelTicket[], tarifa: Tarifa): void {
  const faltan = altas.filter((a) => !a.conServicio && !altaExentaDeServicio(a, tarifa));
  if (faltan.length === 0) return;
  const quienes = faltan.map((a) => (a.numero ? `TAG ${a.numero}` : `TAG nuevo ${a.indice + 1}`));
  throw new ErrorNegocio(
    'TAG_NUEVO_SIN_MES',
    faltan.length === 1
      ? `Un TAG nuevo se da de alta con al menos un mes de servicio: agrega a este cobro la mensualidad, la anualidad o el ciclo escolar del ${quienes[0]}.`
      : `Un TAG nuevo se da de alta con al menos un mes de servicio: agrega a este cobro la mensualidad, la anualidad o el ciclo escolar de cada uno (${quienes.join(', ')}).`,
    { tags: faltan.map((a) => ({ tagIndiceAlta: a.indice, numero: a.numero })) },
  );
}

/** Lo que el ticket cobra de servicio a un TAG nuevo y cuánto de eso le descuenta el descuento libre por TAG. */
export interface ServicioDeAlta {
  indice: number;
  numero: string | null;
  /** Suma de sus renglones de mensualidad, anualidad o ciclo (antes de descuento). 0 si no lleva (exento o sin servicio). */
  servicioCentavos: Centavos;
  /** Descuento por TAG (alcance `tags`) que recibe este TAG; 0 con alcance `total` o sin descuento. */
  descuentoCentavos: Centavos;
}

const pesos = (c: Centavos): string => `$${(c / 100).toFixed(2)}`;

/**
 * R5: ningún descuento deja en $0 el servicio de un TAG nuevo; uno parcial sí. Dos formas de llegar a $0 que no son ambiguas:
 * (a) alcance `tags`: el descuento de ese TAG iguala su servicio; (b) alcance `total` que absorbe todo lo que el ticket cobra de
 * servicio (`servicioTotalCentavos` = mensualidades + cuota + ajuste): ahí todo servicio queda en $0, el del TAG nuevo también.
 * Con alcance `total` que deja algo, el descuento no se reparte entre TAGs (se resta del subtotal junto), así que no se mide por TAG.
 * 422 `DESCUENTO_TAG_NUEVO_EN_CERO`: distinto de `TAG_NUEVO_SIN_MES` porque el remedio es otro (bajar el descuento, no agregar un mes).
 */
export function verificarDescuentoSobreServicio(
  altas: readonly ServicioDeAlta[],
  total: { descuentoCentavos: Centavos; servicioTotalCentavos: Centavos } | null,
): void {
  const conServicio = altas.filter((a) => a.servicioCentavos > 0);
  const enCero = conServicio.filter((a) => a.descuentoCentavos >= a.servicioCentavos || (total !== null && total.descuentoCentavos >= total.servicioTotalCentavos));
  if (enCero.length === 0) return;
  const quien = (a: ServicioDeAlta): string => (a.numero ? `TAG ${a.numero}` : `TAG nuevo ${a.indice + 1}`);
  const porTotal = total !== null && total.descuentoCentavos >= total.servicioTotalCentavos;
  const consejo = porTotal
    ? `baja el descuento a ${pesos(total.servicioTotalCentavos - 1)} como máximo`
    : `baja el descuento de ${enCero.length === 1 ? 'ese TAG' : 'esos TAGs'} (${enCero.map((a) => `${quien(a)}: ${pesos(a.servicioCentavos - 1)} como máximo`).join('; ')})`;
  throw new ErrorNegocio(
    'DESCUENTO_TAG_NUEVO_EN_CERO',
    `El descuento deja en $0 el servicio de un TAG nuevo (${enCero.map(quien).join(', ')}): el TAG nuevo debe pagar al menos una parte de su mes. Para continuar, ${consejo}.`,
    {
      tags: enCero.map((a) => ({
        tagIndiceAlta: a.indice,
        numero: a.numero,
        servicioCentavos: a.servicioCentavos,
        maximoDescuentoCentavos: porTotal ? (total as { servicioTotalCentavos: Centavos }).servicioTotalCentavos - 1 : a.servicioCentavos - 1,
      })),
    },
  );
}
