import { Column, Entity } from 'typeorm';
import { bigintNumero, centavos, Operativa } from './base';

export type DescuentoDetalle = { alcance: 'total' } | { alcance: 'tags'; tags: { tagId: string; centavos: number }[] };

@Entity('tickets')
export class Ticket extends Operativa {
  /** Nulo mientras está `en_espera` (E3). */
  @Column({ type: 'bigint', nullable: true, transformer: bigintNumero })
  folio!: number | null;

  @Column({ type: 'text', default: 'vigente' })
  estado!: string;

  @Column('uuid')
  titularId!: string;

  /** Exactamente uno de `cajeroId` y `autorSistema` (CHECK `tickets_autor_ck`, spec 020 F2). Nulo en un ticket cobrado en línea. */
  @Column({ type: 'uuid', nullable: true })
  cajeroId!: string | null;

  /** `'pasarela'`: el ticket lo escribió la confirmación de un pago en línea (spec 020 F2); siempre con método `en_linea`. */
  @Column({ name: 'autor_sistema', type: 'text', nullable: true })
  autorSistema!: string | null;

  @Column({ type: 'uuid', nullable: true })
  turnoId!: string | null;

  @Column('text')
  metodo!: string;

  @Column({ type: 'text', nullable: true })
  referencia!: string | null;

  @Column({ type: 'text', nullable: true })
  observaciones!: string | null;

  @Column({ type: 'boolean', default: false })
  requiereFactura!: boolean;

  /** SCRUM-85: la versión de los datos fiscales al cobrar: la imprime el ticket. Con factura, siempre; sin ella, solo en un proveedor. */
  @Column({ type: 'uuid', nullable: true })
  datosFiscalesId!: string | null;

  /** Copia de antes de SCRUM-85. Se sigue escribiendo por si hay que regresar a la API anterior, y solo se lee donde no hay versión (`fiscalesGuardados`). */
  @Column({ type: 'jsonb', nullable: true })
  datosFiscales!: Record<string, unknown> | null;

  @Column('uuid')
  tarifaId!: string;

  /** Día de inicio del periodo de la privada al cobrar (spec 007): congelado para que reimprimir dé el mismo PDF. */
  @Column({ type: 'int', default: 1 })
  diaInicioPeriodo!: number;

  @Column({ ...centavos, default: 0 })
  ajusteCentavos!: number;

  @Column({ type: 'text', nullable: true })
  ajusteMotivo!: string | null;

  @Column({ type: 'uuid', nullable: true })
  descuentoId!: string | null;

  @Column({ ...centavos, default: 0 })
  descuentoCentavos!: number;

  @Column({ type: 'text', nullable: true })
  descuentoMotivo!: string | null;

  @Column({ type: 'uuid', nullable: true })
  descuentoAutorizadoPor!: string | null;

  /** Descuento libre (spec 006): `{ alcance: 'total' }` o `{ alcance: 'tags', tags: [{ tagId, centavos }] }`; nulo sin descuento libre. */
  @Column({ type: 'jsonb', nullable: true })
  descuentoDetalle!: DescuentoDetalle | null;

  @Column(centavos)
  subtotalCentavos!: number;

  @Column(centavos)
  extrasCentavos!: number;

  @Column(centavos)
  baseIvaCentavos!: number;

  @Column({ type: 'int', default: 0 })
  ivaBp!: number;

  @Column(centavos)
  ivaCentavos!: number;

  @Column(centavos)
  totalCentavos!: number;

  /**
   * Spec 025: el cargo por servicio en línea (SPEI, $6.00 con IVA incluido), aparte del total: no es un renglón y no entra al corte, al 012
   * (solo como renglón informativo), a la proyección ni a los reembolsos. 0 fuera de `en_linea` (CHECK `tickets_cargo_servicio_ck`).
   */
  @Column({ ...centavos, default: 0 })
  cargoServicioCentavos!: number;

  /**
   * Spec 040 (parte B): el ticket anulado al que sustituye este; nulo en los demás. Mismo titular y misma privada, y a lo más un sustituto
   * por anulado (`tickets_sustituye_uq`): si el sustituto se anula, el nuevo sustituye a ese.
   */
  @Column({ type: 'uuid', nullable: true })
  sustituyeTicketId!: string | null;

  /**
   * Spec 042: el tipo del titular si no pagaba mensualidad al emitirse el ticket; nulo en los demás. Congelado: la leyenda y el título del impreso
   * salen de aquí. Solo con él el total puede ser $0 (CHECK `tickets_total_positivo_ck`).
   */
  @Column({ type: 'text', nullable: true })
  entregaTipo!: 'personal_especial' | 'visita_programada' | null;

  /**
   * Spec 043: lo que del total venía del ticket anulado al que sustituye (ya entró en su día); lo que entró con este es total − saldo. 0 en los demás.
   */
  @Column({ ...centavos, default: 0 })
  saldoAplicadoCentavos!: number;

  /**
   * Spec 043: un anulado cuyo cobro sigue contando en su día (la devolución sale aparte, el día en que se entrega). Falso en los anulados de
   * antes y en los pagos en línea, que se cuentan como si no se hubieran cobrado; spec 052: un pago en línea anulado sin autorización sí lo conserva.
   */
  @Column({ type: 'boolean', default: false })
  conservaCobro!: boolean;

  /**
   * Spec 052: se anuló con «Anular y cobrar de nuevo», sin solicitud ni autorización (`anulado_autorizo_por` nulo); su sustituto se cobró en la
   * misma operación. Sale en la sección «Anulados y cobrados de nuevo sin autorización» del corte y del reporte.
   */
  @Column({ type: 'boolean', default: false })
  anulacionSinAutorizacion!: boolean;

  @Column('text')
  idempotencyKey!: string;

  @Column({ type: 'timestamptz', nullable: true })
  anuladoEn!: Date | null;

  @Column({ type: 'uuid', nullable: true })
  anuladoPor!: string | null;

  @Column({ type: 'text', nullable: true })
  anuladoMotivo!: string | null;

  @Column({ type: 'uuid', nullable: true })
  anuladoAutorizoPor!: string | null;
}

@Entity('ticket_renglones')
export class TicketRenglon extends Operativa {
  @Column('uuid')
  ticketId!: string;

  @Column({ type: 'uuid', nullable: true })
  tagId!: string | null;

  /** Renglón `cuota_unidad` (spec 008): la casa que paga la cuota; nulo en los demás renglones. */
  @Column({ type: 'uuid', nullable: true })
  unidadId!: string | null;

  @Column('text')
  tipo!: string;

  @Column({ type: 'date', nullable: true })
  desdeMes!: string | null;

  @Column({ type: 'date', nullable: true })
  hastaMes!: string | null;

  @Column({ type: 'int', nullable: true })
  mesesCubiertos!: number | null;

  @Column({ type: 'int', nullable: true })
  mesesCobrados!: number | null;

  @Column({ type: 'uuid', nullable: true })
  cicloId!: string | null;

  /** Fecha que eligió el cajero en un renglón de ciclo escolar (REQ-96). */
  @Column({ type: 'date', nullable: true })
  vigenteHasta!: string | null;

  @Column({ type: 'int', default: 1 })
  cantidad!: number;

  @Column(centavos)
  precioUnitarioCentavos!: number;

  @Column(centavos)
  importeCentavos!: number;

  @Column({ type: 'date', nullable: true })
  pagadoHastaAnterior!: string | null;

  /** Renglón `reposicion`: el estado que tenía el TAG anterior (`activo` o, antes de la spec 017, `sacado`), para devolverlo si se anula el ticket (`sacado` vuelve a `cancelado`, D-6). */
  @Column({ type: 'text', nullable: true })
  estadoAdminAnterior!: 'activo' | 'sacado' | null;

  /** Spec 036: el periodo (día 1) en que estaba suspendido el TAG o la casa que este renglón reactivó; solo en el primer renglón de servicio del TAG o en la cuota. */
  @Column({ type: 'date', nullable: true })
  suspendidoDesdeAnterior!: string | null;

  /** Spec 036: el pagado hasta que tenía suspendido (antes de recalcularlo al reanudar); nulo si nunca había pagado. Solo con `suspendidoDesdeAnterior`. */
  @Column({ type: 'date', nullable: true })
  pagadoHastaSuspendido!: string | null;
}

@Entity('solicitudes')
export class Solicitud extends Operativa {
  @Column('text')
  tipo!: string;

  @Column({ type: 'text', default: 'pendiente' })
  estado!: string;

  @Column({ type: 'uuid', nullable: true })
  ticketId!: string | null;

  @Column({ type: 'uuid', nullable: true })
  tagId!: string | null;

  @Column({ type: 'bigint', nullable: true, transformer: bigintNumero })
  montoCentavos!: number | null;

  @Column('text')
  motivo!: string;

  @Column('uuid')
  solicitadaPor!: string;

  /** Quien cobró o registró el dinero (principio 2: no puede autorizar). */
  @Column({ type: 'uuid', nullable: true })
  registroDineroPor!: string | null;

  /** Solo en `gasto_cancelacion` (spec 010, D-T4): el gasto que se cancela. */
  @Column({ type: 'uuid', nullable: true })
  gastoId!: string | null;

  /** Solo en `cierre_ajuste` (spec 011, D-T4): el cierre cuyo saldo se ajusta; el ajuste acumulado va en `montoCentavos`. */
  @Column({ type: 'uuid', nullable: true })
  cierreId!: string | null;

  /** Solo en `cierre_ajuste` de un cierre con desglose (spec 053): las piezas que suma o quita, con signo; suman `montoCentavos`. */
  @Column({ type: 'jsonb', nullable: true })
  ajusteDesglose!: Record<string, number> | null;

  /**
   * Solo en `cierre_ajuste` (SCRUM-91): lo que metió (+) o quitó (−) esa solicitud, el acumulado nuevo menos el que tenía el corte. Es para mostrarse:
   * al autorizar se aplica el acumulado. Nulo en las de antes.
   */
  @Column({ type: 'bigint', nullable: true, transformer: bigintNumero })
  movimientoCentavos!: number | null;

  /** Las piezas de ese movimiento, con signo; nulo en las de antes y en un cierre sin desglose. */
  @Column({ type: 'jsonb', nullable: true })
  movimientoDesglose!: Record<string, number> | null;

  /** Solo en `suspension` (spec 019) de una casa: la unidad que se suspende al aprobar (la de un TAG va en `tagId`). */
  @Column({ type: 'uuid', nullable: true })
  unidadId!: string | null;

  /** Solo en `anulacion` (spec 043): lo que pidió devolver quien la solicitó (0 = nada); nulo en las de antes y en un pago en línea. */
  @Column({ type: 'bigint', nullable: true, transformer: bigintNumero })
  devolucionCentavos!: number | null;

  @Column({ type: 'text', nullable: true })
  devolucionMetodo!: 'efectivo' | 'transferencia' | null;

  @Column({ type: 'uuid', nullable: true })
  resueltaPor!: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  resueltaEn!: Date | null;

  @Column({ type: 'text', nullable: true })
  motivoRechazo!: string | null;
}

@Entity('turnos')
export class Turno extends Operativa {
  @Column('uuid')
  cajeroId!: string;

  @Column({ type: 'timestamptz', default: () => 'now()' })
  abiertoEn!: Date;

  @Column({ type: 'timestamptz', nullable: true })
  cerradoEn!: Date | null;

  @Column({ type: 'jsonb', nullable: true })
  resumen!: Record<string, unknown> | null;
}

@Entity('solicitudes_factura')
export class SolicitudFactura extends Operativa {
  @Column('uuid')
  ticketId!: string;

  /** SCRUM-85: la versión con que se atendió. Nula mientras está pendiente: usa la vigente del titular (`versionVigente`). */
  @Column({ type: 'uuid', nullable: true })
  datosFiscalesId!: string | null;

  /** Copia de antes de SCRUM-85. Se sigue escribiendo por si hay que regresar a la API anterior, y solo se lee donde no hay versión (`fiscalesGuardados`). */
  @Column({ type: 'jsonb', nullable: true })
  datosFiscales!: Record<string, unknown> | null;

  @Column(centavos)
  baseCentavos!: number;

  @Column(centavos)
  ivaCentavos!: number;

  @Column(centavos)
  totalCentavos!: number;

  @Column({ type: 'text', default: 'pendiente' })
  estado!: string;

  @Column({ type: 'text', nullable: true })
  folioFiscal!: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  emitidaEn!: Date | null;

  @Column({ type: 'text', nullable: true })
  motivoCancelacion!: string | null;

  /** Spec 044: por qué se rechazó. */
  @Column({ type: 'text', nullable: true })
  motivoRechazo!: string | null;

  @Column({ type: 'uuid', nullable: true })
  gestionadaPor!: string | null;

  /** Cuándo la marcaron hecha, rechazada o cancelada ante el SAT (la última vez). */
  @Column({ type: 'timestamptz', nullable: true })
  gestionadaEn!: Date | null;
}

/** Gasto en efectivo de la caja (spec 010, R-1, D-4). Nunca se borra: se cancela por solicitud y conserva su folio. */
@Entity('gastos')
export class Gasto extends Operativa {
  /** Consecutivo por privada (serie `gasto` de `series_folio`), desde 1. */
  @Column({ type: 'bigint', transformer: bigintNumero })
  folio!: number;

  @Column(centavos)
  montoCentavos!: number;

  @Column('text')
  concepto!: string;

  /** Quién autorizó el gasto, como texto libre (Q2). */
  @Column({ type: 'text', nullable: true })
  autorizo!: string | null;

  /** Quien registró el gasto (el dinero que salió de su caja). */
  @Column('uuid')
  usuarioId!: string;

  @Column({ type: 'text', default: 'registrado' })
  estado!: 'registrado' | 'cancelado';

  @Column('text')
  idempotencyKey!: string;

  @Column({ type: 'timestamptz', nullable: true })
  canceladoEn!: Date | null;

  /** Quien solicitó la cancelación. */
  @Column({ type: 'uuid', nullable: true })
  canceladoPor!: string | null;

  @Column({ type: 'text', nullable: true })
  canceladoMotivo!: string | null;

  @Column({ type: 'uuid', nullable: true })
  canceladoAutorizoPor!: string | null;
}

/**
 * Cierre de caja de un día local y privada (spec 011, R-1, D-4, D-5). Sin estado: la fila existe solo si el día está cerrado. Las cifras
 * cumplen las fórmulas por CHECK; `resumen` es el snapshot congelado al cerrar (no cambia con un ajuste ni con movimientos posteriores).
 */
@Entity('cierres_caja')
export class CierreCaja extends Operativa {
  /** Día calendario local de la privada (AAAA-MM-DD). */
  @Column('date')
  fecha!: string;

  @Column(centavos)
  saldoInicialCentavos!: number;

  @Column(centavos)
  efectivoCobradoCentavos!: number;

  @Column(centavos)
  gastosEfectivoCentavos!: number;

  /** Spec 019: reembolsos en efectivo del día (el esperado los resta). */
  @Column({ ...centavos, default: 0 })
  reembolsosEfectivoCentavos!: number;

  @Column(centavos)
  esperadoCentavos!: number;

  @Column(centavos)
  contadoCentavos!: number;

  @Column(centavos)
  diferenciaCentavos!: number;

  @Column(centavos)
  retiroBancoCentavos!: number;

  @Column(centavos)
  saldoCalculadoCentavos!: number;

  /** Ajuste acumulado (D-6): el saldo a continuar es el saldo calculado más este ajuste. */
  @Column({ ...centavos, default: 0 })
  ajusteSaldoCentavos!: number;

  /** De aquí se arrastra el saldo inicial del día siguiente (D-13), no de `resumen`. */
  @Column({ ...centavos, name: 'saldo_a_continuar_centavos' })
  saldoAContinuarCentavos!: number;

  @Column({ type: 'text', nullable: true })
  observaciones!: string | null;

  @Column({ type: 'text', nullable: true })
  motivoAjuste!: string | null;

  /** Quien pidió el ajuste (el supervisor de la solicitud, o el administrador que lo aplicó directo). */
  @Column({ type: 'uuid', nullable: true })
  ajusteSolicitadoPor!: string | null;

  /** El administrador que aplicó o autorizó el ajuste. */
  @Column({ type: 'uuid', nullable: true })
  ajusteAutorizoPor!: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  ajustadoEn!: Date | null;

  /**
   * Spec 053: piezas por denominación (`{"20000": 3}`, llaves en centavos). Nulo = cierre sin desglose: su saldo calculado es esperado −
   * retiro; con desglose es contado − retiro.
   */
  @Column({ type: 'jsonb', nullable: true })
  contadoDesglose!: Record<string, number> | null;

  @Column({ type: 'jsonb', nullable: true })
  retiroDesglose!: Record<string, number> | null;

  /** Quien recibió el retiro para corte. */
  @Column({ type: 'text', nullable: true })
  retiroRecibe!: string | null;

  /** Con signo: piezas que el ajuste suma o quita. */
  @Column({ type: 'jsonb', nullable: true })
  ajusteDesglose!: Record<string, number> | null;

  @Column('uuid')
  cerradoPor!: string;

  @Column({ type: 'timestamptz', default: () => 'now()' })
  cerradoEn!: Date;

  @Column('jsonb')
  resumen!: object;

  /** Spec 057: la sube la base con cada cambio (trigger `cierres_caja_congelado`). */
  @Column({ type: 'int', default: 1 })
  version!: number;

  /** Spec 057: suma de sus correcciones, con signo. */
  @Column({ ...centavos, default: 0 })
  correccionCentavos!: number;

  /** Las piezas de esa suma; nulo si ninguna. */
  @Column({ type: 'jsonb', nullable: true })
  correccionDesglose!: Record<string, number> | null;

  /** Spec 057: lo que cambió su saldo inicial (y su esperado) por corregir el corte anterior. */
  @Column({ ...centavos, default: 0 })
  saldoInicialCorreccionCentavos!: number;
}

/**
 * SCRUM-82: el dinero con el que empieza la caja de una privada, contado por piezas en Configuración antes del primer corte (después ya no cambia). Una fila
 * por privada; las que ya tenían cortes no la tienen. Sin DELETE.
 */
@Entity('cajas_iniciales')
export class CajaInicial extends Operativa {
  /** Día local desde el que cuenta la caja: el de la primera configuración. No cambia. */
  @Column('date')
  fecha!: string;

  /** Lo que se contó. */
  @Column(centavos)
  montoCentavos!: number;

  @Column('jsonb')
  desglose!: Record<string, number>;

  /** Con cuánto empezó `fecha`: lo contado − el neto en efectivo de `fecha` hasta que se contó. Puede ser negativo. */
  @Column(centavos)
  saldoInicialCentavos!: number;

  /** La sube la base con cada cambio (trigger `cajas_iniciales_abierta`). */
  @Column({ type: 'int', default: 1 })
  version!: number;
}

/** Spec 057: una corrección de un corte cerrado (quién y cuándo son `creadoPor` y `creadoEn`), con las cifras de antes. Solo SELECT e INSERT. */
@Entity('cierres_correcciones')
export class CierreCorreccion extends Operativa {
  @Column('uuid')
  cierreId!: string;

  /** El corte siguiente, que recibió el cambio; nulo si no había. */
  @Column({ type: 'uuid', nullable: true })
  siguienteId!: string | null;

  @Column(centavos)
  montoCentavos!: number;

  @Column('jsonb')
  desglose!: Record<string, number>;

  @Column('text')
  motivo!: string;

  @Column('jsonb')
  antes!: object;

  @Column({ type: 'jsonb', nullable: true })
  siguienteAntes!: object | null;

  @Column('text')
  idempotencyKey!: string;
}

/**
 * Reembolso al aprobar una solicitud de suspensión (spec 019, T-0 complementario): se entrega en ese momento (P2) con el método que
 * elige quien aprueba; el efectivo sale de la caja del día (cierre 011). Solo SELECT e INSERT: no se edita ni se borra.
 */
@Entity('reembolsos')
export class Reembolso extends Operativa {
  @Column('uuid')
  solicitudId!: string;

  /** El TAG o (en una privada por casa) la casa suspendida: exactamente uno. */
  @Column({ type: 'uuid', nullable: true })
  tagId!: string | null;

  @Column({ type: 'uuid', nullable: true })
  unidadId!: string | null;

  @Column(centavos)
  montoCentavos!: number;

  /** El tope: lo que sugirió el sistema al aprobar. */
  @Column(centavos)
  sugeridoCentavos!: number;

  @Column('text')
  metodo!: 'efectivo' | 'transferencia';

  /** Los tickets de los meses reembolsados: ninguno se puede anular (409 `TICKET_CON_REEMBOLSO`). */
  @Column('uuid', { array: true })
  ticketIds!: string[];

  /** Meses no usados (H, P], día 1. */
  @Column('date')
  desdeMes!: string;

  @Column('date')
  hastaMes!: string;

  @Column('int')
  meses!: number;

  @Column('uuid')
  solicitadoPor!: string;

  @Column('uuid')
  autorizoPor!: string;
}

/**
 * Spec 043: dinero que salió por un ticket anulado (`ticketId`): al autorizar la anulación (`anulacion`, con su solicitud) o al cobrar el
 * que lo sustituye si costó menos (`sobrante`, con ese ticket). Cuenta en el corte del día de `creado_en`. Solo SELECT e INSERT.
 */
@Entity('devoluciones_ticket')
export class DevolucionTicket extends Operativa {
  @Column('uuid')
  ticketId!: string;

  @Column('text')
  tipo!: 'anulacion' | 'sobrante';

  @Column({ type: 'uuid', nullable: true })
  solicitudId!: string | null;

  @Column({ type: 'uuid', nullable: true })
  ticketNuevoId!: string | null;

  @Column(centavos)
  montoCentavos!: number;

  @Column('text')
  metodo!: 'efectivo' | 'transferencia';

  @Column('uuid')
  solicitadoPor!: string;

  @Column('uuid')
  autorizoPor!: string;
}

/**
 * Una fila del histórico de proyecciones (spec 014, R-9, D-13): corrida × privada × mes objetivo. Solo SELECT e INSERT (una corrida
 * no se edita). Lo que el PDF de la corrida y la calibración necesitan; sin la matriz.
 */
@Entity('proyecciones_historial')
export class ProyeccionHistorial extends Operativa {
  @Column('uuid')
  corridaId!: string;

  /** Día local de la privada en que se corrió (AAAA-MM-DD). */
  @Column('date')
  fechaCorrida!: string;

  /** Periodo objetivo (día 1). */
  @Column('date')
  mesObjetivo!: string;

  @Column('smallint')
  horizonte!: number;

  @Column(centavos)
  xCentavos!: number;

  /** Solo en M (horizonte 1). */
  @Column({ ...centavos, nullable: true })
  yCentavos!: number | null;

  @Column(centavos)
  zCentavos!: number;

  @Column(centavos)
  probableCentavos!: number;

  @Column(centavos)
  rangoMinCentavos!: number;

  @Column(centavos)
  rangoMaxCentavos!: number;

  @Column('smallint')
  confianzaDecimas!: number;

  @Column('jsonb')
  conteos!: object;

  @Column('jsonb')
  mezcla!: object;

  @Column('jsonb')
  parametros!: object;

  /** DV-7: privadas que la corrida "Todas" dejó fuera (sin tarifa vigente); la misma lista en cada fila de la corrida. */
  @Column('jsonb')
  omitidas!: { privadaId: string; nombre: string; motivo: 'SIN_TARIFA' }[];
}
