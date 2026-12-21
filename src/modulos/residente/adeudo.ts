import type { Metodo } from '../../core/tipos';
import type { BorradorCon, PropuestaDto, VistaPreviaDto } from '../cobro/cobro.dto';
import type { AdeudoResidenteDto, ConceptoAdeudoDto } from './residente-pagos.dto';

/** Lo que el residente debe (spec 020): solo estos estados; OK y AVISAR no deben nada aunque la propuesta del panel los proponga. */
const DEBE = new Set(['MOROSO', 'SUSPENDER', 'SIN_PAGO']);

/**
 * El borrador del adeudo a partir de la propuesta del panel: solo mensualidades (nunca anualidad ni ciclo) de los TAGs y la casa que deben.
 * La propuesta ya deja fuera los TAGs y la casa con suspensión vigente (spec 019). Nulo si no debe nada.
 *
 * `metodo`: el de omisión de la privada, que siempre es uno de sus activos (REQ-124, `validarConfigMetodos`), así que la vista previa no
 * responde METODO_INACTIVO. Sin anualidad, el método no cambia ningún importe (solo la anualidad depende del método: con la promo del mes
 * de regalo, spec 024, cobra 11 en la caja y 12 en línea).
 */
export function borradorDeAdeudo<M extends Metodo>(p: PropuestaDto, metodo: M): BorradorCon<M> | null {
  const renglones = p.renglones
    .filter((r) => r.esquema === 'mensual' && r.desdeMes !== null && r.meses > 0 && DEBE.has(r.estadoActual))
    .map((r) => ({ tagId: r.tagId, esquema: 'mensual' as const, desde: r.desdeMes as string, meses: r.meses }));
  const casa = p.cuotaCasa && DEBE.has(p.cuotaCasa.estadoActual) ? { desde: p.cuotaCasa.desdeMes, meses: p.cuotaCasa.meses } : undefined;
  if (renglones.length === 0 && !casa) return null;
  return { titularId: p.titularId, renglones, ...(casa ? { cuotaCasa: casa } : {}), metodo };
}

/** El estado y la fecha límite de un concepto: por TAG (`tagId`) o de la casa (`null`). */
export type EstadoDeConcepto = (tagId: string | null) => Pick<ConceptoAdeudoDto, 'estadoCobranza' | 'ultimoDiaPago'>;

/** La respuesta del residente: los conceptos y los totales de la vista previa, sin ids internos de la caja. */
export function adeudoDeVista(v: VistaPreviaDto | null, estadoDe: EstadoDeConcepto): AdeudoResidenteDto {
  if (!v) return { conceptos: [], subtotalCentavos: 0, ivaCentavos: 0, totalCentavos: 0 };
  const conceptos = v.renglones.flatMap((r): ConceptoAdeudoDto[] =>
    (r.tipo === 'mensual' || r.tipo === 'cuota_unidad') && r.desdeMes && r.hastaMes
      ? [{
          tipo: r.tipo, tagId: r.tagId, numero: r.numero, unidad: r.unidadClave ?? null,
          desdeMes: r.desdeMes, hastaMes: r.hastaMes, meses: r.mesesCobrados ?? 0, ...estadoDe(r.tipo === 'mensual' ? r.tagId : null), precioUnitarioCentavos: r.precioUnitarioCentavos, importeCentavos: r.importeCentavos,
        }]
      : [],
  );
  return { conceptos, subtotalCentavos: v.subtotalCentavos, ivaCentavos: v.ivaCentavos, totalCentavos: v.totalCentavos };
}
