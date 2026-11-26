import { aplicarBp, Centavos, ivaCentavos } from './dinero';
import { ErrorNegocio } from './errores';
import { estadoCobranza } from './estado-cobranza';
import { verificarMetodoActivo } from './metodos-pago';
import { Fecha, Mes, normalizarMes, siguienteMes, sumarMeses, compararMeses, diferenciaMeses } from './meses';
import { Ciclo, mesesCobradosAnualidad, precioMensual, Tarifa } from './precios';
import type { EstadoAdmin, EstadoCobranza, Metodo, TipoTitular } from './tipos';

export interface TagCobro {
  tagId: string;
  titularId: string;
  tipoTitular: TipoTitular;
  pagadoHasta: Mes | Fecha | null;
  sinCobro: boolean;
  estadoAdmin: EstadoAdmin;
}

/** Un renglón de cobro por TAG. En `mensual`, `desde` es el primer mes que se paga. */
export type RenglonCobro =
  | { esquema: 'mensual'; tag: TagCobro; desde: Mes; meses: number }
  | { esquema: 'anual'; tag: TagCobro; desde: Mes }
  | { esquema: 'ciclo'; tag: TagCobro; ciclo: Ciclo };

export type TipoExtra = 'nuevo_tag' | 'reposicion' | 'porta_tag';

export interface Extra {
  tipo: TipoExtra;
  cantidad: number;
  tagId?: string;
}

export interface DescuentoCatalogo {
  tipo: 'monto' | 'porcentaje';
  /** Centavos si es `monto`; puntos base si es `porcentaje`. */
  valor: number;
  aplicaA: 'mensualidades' | TipoExtra;
}

export interface BorradorTicket {
  renglones: RenglonCobro[];
  extras?: Extra[];
  metodo: Metodo;
  sinPromocion?: boolean;
  requiereFactura?: boolean;
  /** Solo positivo (REQ-62); con motivo obligatorio. */
  ajuste?: { centavos: Centavos; motivo?: string };
  descuento?: DescuentoCatalogo;
}

export interface ContextoCobro {
  tarifa: Tarifa;
  hoy: Fecha;
  mesesGracia: number;
  diasAviso: number;
  /** Métodos de pago activos de la privada (REQ-124). */
  metodosActivos: readonly Metodo[];
}

export interface RenglonCalculado {
  tipo: 'mensual' | 'anual' | 'ciclo' | TipoExtra;
  tagId?: string;
  desdeMes?: Mes;
  hastaMes?: Mes;
  mesesCubiertos?: number;
  mesesCobrados?: number;
  cicloId?: string;
  cantidad: number;
  precioUnitarioCentavos: Centavos;
  importeCentavos: Centavos;
  pagadoHastaAnterior: Mes | null;
}

export interface TagResultante {
  tagId: string;
  pagadoHastaAnterior: Mes | null;
  pagadoHastaNuevo: Mes;
  estadoNuevo: EstadoCobranza;
}

export interface TicketCalculado {
  renglones: RenglonCalculado[];
  subtotalCentavos: Centavos;
  ajusteCentavos: Centavos;
  descuentoCentavos: Centavos;
  extrasCentavos: Centavos;
  baseIvaCentavos: Centavos;
  ivaBp: number;
  ivaCentavos: Centavos;
  totalCentavos: Centavos;
  tags: TagResultante[];
}

function verificarCobrable(tag: TagCobro): void {
  const id = { tagId: tag.tagId };
  if (tag.estadoAdmin === 'sacado') {
    throw new ErrorNegocio('TAG_SACADO', 'El TAG está sacado: un supervisor debe reintegrarlo antes de cobrarlo.', id);
  }
  if (tag.estadoAdmin !== 'activo') {
    throw new ErrorNegocio('TAG_NO_COBRABLE', 'Un TAG cancelado o pendiente de activar no se cobra por mensualidad.', id);
  }
  if (tag.sinCobro || tag.tipoTitular === 'visita_programada') {
    throw new ErrorNegocio('TAG_SIN_COBRO', 'Ese tipo de TAG no paga mensualidad ni ciclo.', id);
  }
}

function cobrarMensual(r: Extract<RenglonCobro, { esquema: 'mensual' }>, tarifa: Tarifa): RenglonCalculado {
  const precio = precioMensual(tarifa, r.tag.tipoTitular);
  if (r.tag.tipoTitular === 'escolar' || precio === null) {
    throw new ErrorNegocio('ESQUEMA_INVALIDO', 'Un escolar se cobra por ciclo escolar, no por mes.', { tagId: r.tag.tagId });
  }
  if (!Number.isInteger(r.meses) || r.meses < 1) {
    throw new ErrorNegocio('ESQUEMA_INVALIDO', 'Los meses a pagar deben ser un entero de 1 o más.', { tagId: r.tag.tagId });
  }
  verificarConsecutivo(r.tag, r.desde);
  return {
    tipo: 'mensual',
    tagId: r.tag.tagId,
    desdeMes: normalizarMes(r.desde),
    hastaMes: sumarMeses(r.desde, r.meses - 1),
    mesesCubiertos: r.meses,
    mesesCobrados: r.meses,
    cantidad: 1,
    precioUnitarioCentavos: precio,
    importeCentavos: precio * r.meses,
    pagadoHastaAnterior: r.tag.pagadoHasta === null ? null : normalizarMes(r.tag.pagadoHasta),
  };
}

/** REQ-61 y REQ-60: los meses son consecutivos a partir del pagado hasta y nunca se repite uno pagado. */
function verificarConsecutivo(tag: TagCobro, desde: Mes): void {
  if (tag.pagadoHasta === null) return;
  const siguiente = siguienteMes(normalizarMes(tag.pagadoHasta));
  const cmp = compararMeses(desde, siguiente);
  if (cmp < 0) {
    throw new ErrorNegocio('MES_YA_PAGADO', 'Ese mes ya está pagado.', { tagId: tag.tagId, mes: normalizarMes(desde) });
  }
  if (cmp > 0) {
    throw new ErrorNegocio('ESQUEMA_INVALIDO', 'Los meses pagados deben ser consecutivos al pagado hasta.', { tagId: tag.tagId });
  }
}

function cobrarAnual(
  r: Extract<RenglonCobro, { esquema: 'anual' }>,
  tarifa: Tarifa,
  metodo: Metodo,
  sinPromocion: boolean,
): RenglonCalculado {
  if (r.tag.tipoTitular !== 'residente') {
    throw new ErrorNegocio('ESQUEMA_INVALIDO', 'La anualidad aplica solo a residentes.', { tagId: r.tag.tagId });
  }
  verificarConsecutivo(r.tag, r.desde);
  const cobrados = mesesCobradosAnualidad(tarifa, metodo, sinPromocion);
  return {
    tipo: 'anual',
    tagId: r.tag.tagId,
    desdeMes: normalizarMes(r.desde),
    hastaMes: sumarMeses(r.desde, 11),
    mesesCubiertos: 12,
    mesesCobrados: cobrados,
    cantidad: 1,
    precioUnitarioCentavos: tarifa.mensualResidente,
    importeCentavos: tarifa.mensualResidente * cobrados,
    pagadoHastaAnterior: r.tag.pagadoHasta === null ? null : normalizarMes(r.tag.pagadoHasta),
  };
}

function cobrarCiclo(r: Extract<RenglonCobro, { esquema: 'ciclo' }>, tarifa: Tarifa): RenglonCalculado {
  if (r.tag.tipoTitular !== 'escolar') {
    throw new ErrorNegocio('ESQUEMA_INVALIDO', 'El ciclo escolar aplica solo a escolares.', { tagId: r.tag.tagId });
  }
  const hasta = normalizarMes(r.ciclo.fin);
  const anterior = r.tag.pagadoHasta === null ? null : normalizarMes(r.tag.pagadoHasta);
  if (anterior !== null && compararMeses(anterior, hasta) >= 0) {
    throw new ErrorNegocio('MES_YA_PAGADO', 'Ese ciclo ya está pagado.', { tagId: r.tag.tagId, mes: hasta });
  }
  const desde = anterior === null ? normalizarMes(r.ciclo.inicio) : siguienteMes(anterior);
  return {
    tipo: 'ciclo',
    tagId: r.tag.tagId,
    desdeMes: desde,
    hastaMes: hasta,
    mesesCubiertos: diferenciaMeses(desde, hasta) + 1,
    mesesCobrados: 1,
    cicloId: r.ciclo.id,
    cantidad: 1,
    precioUnitarioCentavos: tarifa.cicloEscolar,
    importeCentavos: tarifa.cicloEscolar,
    pagadoHastaAnterior: anterior,
  };
}

function precioExtra(tarifa: Tarifa, tipo: TipoExtra): Centavos {
  return tipo === 'nuevo_tag' ? tarifa.nuevoTag : tipo === 'reposicion' ? tarifa.reposicion : tarifa.portaTag;
}

/**
 * Cuenta de un ticket (REQ-58, REQ-59, REQ-98, D-8). La hace siempre el servidor con esta función.
 * Lanza ErrorNegocio con los códigos de plan.md §Contratos.
 */
export function calcularTicket(borrador: BorradorTicket, ctx: ContextoCobro): TicketCalculado {
  const { tarifa } = ctx;
  const extras = borrador.extras ?? [];
  verificarMetodoActivo(borrador.metodo, ctx.metodosActivos);

  if (new Set(borrador.renglones.map((r) => r.tag.titularId)).size > 1) {
    throw new ErrorNegocio('TITULARES_DISTINTOS', 'Un ticket es de un solo titular.');
  }
  if (new Set(borrador.renglones.map((r) => r.tag.tagId)).size < borrador.renglones.length) {
    throw new ErrorNegocio('ESQUEMA_INVALIDO', 'Un TAG aparece más de una vez en el ticket.');
  }

  const lineasTag = borrador.renglones.map((r) => {
    verificarCobrable(r.tag);
    if (r.esquema === 'mensual') return cobrarMensual(r, tarifa);
    if (r.esquema === 'anual') return cobrarAnual(r, tarifa, borrador.metodo, borrador.sinPromocion ?? false);
    return cobrarCiclo(r, tarifa);
  });

  const lineasExtra: RenglonCalculado[] = extras.map((e) => {
    if (!Number.isInteger(e.cantidad) || e.cantidad < 1) {
      throw new ErrorNegocio('ESQUEMA_INVALIDO', 'La cantidad de un concepto debe ser un entero de 1 o más.');
    }
    const precio = precioExtra(tarifa, e.tipo);
    return {
      tipo: e.tipo,
      tagId: e.tagId,
      cantidad: e.cantidad,
      precioUnitarioCentavos: precio,
      importeCentavos: precio * e.cantidad,
      pagadoHastaAnterior: null,
    };
  });

  const ajuste = borrador.ajuste?.centavos ?? 0;
  if (ajuste < 0) throw new ErrorNegocio('AJUSTE_NEGATIVO', 'Las rebajas se hacen con un descuento, no con un ajuste negativo.');
  if (ajuste > 0 && !borrador.ajuste?.motivo?.trim()) {
    throw new ErrorNegocio('MOTIVO_REQUERIDO', 'El ajuste necesita un motivo.');
  }

  const suma = (ls: RenglonCalculado[]): Centavos => ls.reduce((s, l) => s + l.importeCentavos, 0);
  const mensualidades = suma(lineasTag);
  const d = borrador.descuento;
  const baseDescuento = d ? (d.aplicaA === 'mensualidades' ? mensualidades : suma(lineasExtra.filter((l) => l.tipo === d.aplicaA))) : 0;
  const descuento = d ? Math.min(baseDescuento, d.tipo === 'monto' ? d.valor : aplicarBp(baseDescuento, d.valor)) : 0;

  const descuentoEnMensualidades = d?.aplicaA === 'mensualidades' ? descuento : 0;
  const subtotal = mensualidades + ajuste - descuentoEnMensualidades;
  const extrasTotal = suma(lineasExtra) - (descuento - descuentoEnMensualidades);
  const baseIva = subtotal + extrasTotal;
  const iva = borrador.requiereFactura ? ivaCentavos(baseIva, tarifa.ivaBp) : 0;
  const total = baseIva + iva;
  if (total <= 0) throw new ErrorNegocio('TOTAL_NO_POSITIVO', 'El total del ticket debe ser mayor a cero.');

  return {
    renglones: [...lineasTag, ...lineasExtra],
    subtotalCentavos: subtotal,
    ajusteCentavos: ajuste,
    descuentoCentavos: descuento,
    extrasCentavos: extrasTotal,
    baseIvaCentavos: baseIva,
    ivaBp: tarifa.ivaBp,
    ivaCentavos: iva,
    totalCentavos: total,
    tags: lineasTag.map((l) => ({
      tagId: l.tagId as string,
      pagadoHastaAnterior: l.pagadoHastaAnterior,
      pagadoHastaNuevo: l.hastaMes as Mes,
      estadoNuevo: estadoCobranza({
        pagadoHasta: l.hastaMes as Mes,
        sinCobro: false,
        hoy: ctx.hoy,
        mesesGracia: ctx.mesesGracia,
        diasAviso: ctx.diasAviso,
      }),
    })),
  };
}
