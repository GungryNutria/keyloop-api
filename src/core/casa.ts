import { ErrorNegocio } from './errores';
import { compararMeses, Fecha, Mes, normalizarMes } from './meses';
import type { EstadoAdmin, TipoTitular } from './tipos';

/** Modalidad de cobro de la privada (spec 008, R-1): por TAG (la de siempre) o por casa (`por_unidad`). */
export type ModalidadCobro = 'por_tag' | 'por_unidad';

export interface TagEnCasa {
  tipoTitular: TipoTitular;
  /** El titular está activo (no dado de baja). */
  titularActivo: boolean;
  /** `titulares.unidad_id`: la casa se toma del titular, no del TAG (los TAGs importados no la tienen). */
  unidadId: string | null;
  sinCobro: boolean;
  estadoAdmin: EstadoAdmin;
}

/**
 * Si la cuota de la casa cubre el TAG (spec 008, P-1): solo en `por_unidad`, TAGs no cancelados y con cobro de titulares
 * residentes activos con casa. Los sacados también se cubren (se espejan). Es la misma regla que el SQL de
 * `modulos/unidades/casa.ts#tagsCubiertos`: si cambia una, cambia la otra.
 */
export function cubiertoPorCasa(modalidad: ModalidadCobro, t: TagEnCasa): boolean {
  return modalidad === 'por_unidad' && t.tipoTitular === 'residente' && t.titularActivo && t.unidadId !== null && !t.sinCobro && t.estadoAdmin !== 'cancelado';
}

const mes = (x: Mes | Fecha | null): Mes | null => (x === null ? null : normalizarMes(x));

/** Pagado hasta con que arranca una casa al activar el cobro por casa o al importar (P-13, P-14): el más reciente de sus TAGs. */
export function pagadoInicialCasa(pagados: readonly (Mes | Fecha | null)[]): Mes | null {
  return pagados.map(mes).reduce<Mes | null>((mayor, p) => (p !== null && (mayor === null || compararMeses(p, mayor) > 0) ? p : mayor), null);
}

/** La casa tiene TAGs con pagados distintos (un TAG sin pago cuenta como distinto): se avisa al activar el cobro por casa (P-13). */
export function casaDispareja(pagados: readonly (Mes | Fecha | null)[]): boolean {
  return new Set(pagados.map(mes)).size > 1;
}

/**
 * P-6: a una casa que nunca ha pagado, la venta de plásticos cubiertos le cobra al menos un mes de cuota.
 * `plasticos`: TAGs nuevos cubiertos por la casa en el ticket; `mesesCuota`: meses de cuota del ticket (0 si no lleva).
 */
export function verificarCuotaInicial(pagadoHastaCasa: Mes | Fecha | null, plasticos: number, mesesCuota: number, unidadId: string): void {
  if (pagadoHastaCasa === null && plasticos > 0 && mesesCuota < 1) {
    throw new ErrorNegocio('CUOTA_CASA_REQUERIDA', 'La casa no tiene pagos: la venta del TAG lleva al menos un mes de cuota de la casa.', { unidadId });
  }
}
