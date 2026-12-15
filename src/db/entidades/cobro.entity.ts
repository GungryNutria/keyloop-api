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

  @Column('uuid')
  cajeroId!: string;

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

  /** Copia de los datos fiscales al cobrar. */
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

  /** Renglón `reposicion`: el estado que tenía el TAG anterior (`activo` o `sacado`), para devolverlo si se anula el ticket. */
  @Column({ type: 'text', nullable: true })
  estadoAdminAnterior!: 'activo' | 'sacado' | null;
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

  @Column({ type: 'jsonb' })
  datosFiscales!: Record<string, unknown>;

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

  @Column({ type: 'uuid', nullable: true })
  gestionadaPor!: string | null;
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
