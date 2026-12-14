import { Column, Entity, PrimaryColumn } from 'typeorm';
import { bigintNumero, centavos, Operativa } from './base';

@Entity('series_folio')
export class SerieFolio {
  @PrimaryColumn('uuid')
  privadaId!: string;

  @PrimaryColumn({ type: 'text', default: 'ticket' })
  serie!: string;

  @Column('uuid')
  empresaId!: string;

  @Column({ type: 'bigint', transformer: bigintNumero })
  siguiente!: number;
}

@Entity('calles')
export class Calle extends Operativa {
  @Column('text')
  nombre!: string;

  @Column('text')
  nombreNorm!: string;

  @Column('text')
  claveCorta!: string;

  /** `baja` = eliminada (spec 004): no se lista ni se usa para unidades nuevas; su nombre queda libre. */
  @Column({ type: 'text', default: 'activa' })
  estado!: string;
}

/** Una fila por versión de precios (REQ-94). */
@Entity('tarifas')
export class Tarifa extends Operativa {
  @Column('date')
  vigenteDesde!: string;

  @Column(centavos)
  mensualResidente!: number;

  @Column(centavos)
  mensualProveedor!: number;

  @Column(centavos)
  mensualPersonalEspecial!: number;

  @Column(centavos)
  cicloEscolar!: number;

  @Column(centavos)
  nuevoTag!: number;

  @Column(centavos)
  reposicion!: number;

  @Column(centavos)
  portaTag!: number;

  @Column({ type: 'int', default: 12 })
  anualidadMesesCobrados!: number;

  @Column({ type: 'int', default: 1600 })
  ivaBp!: number;

  /** Cuota mensual por casa (spec 008, R-3); 0 por omisión. */
  @Column({ ...centavos, default: 0 })
  mensualUnidad!: number;
}

@Entity('ciclos_escolares')
export class CicloEscolar extends Operativa {
  @Column('text')
  nombre!: string;

  @Column('date')
  inicio!: string;

  @Column('date')
  fin!: string;
}

@Entity('descuentos')
export class Descuento extends Operativa {
  @Column('text')
  nombre!: string;

  @Column('text')
  tipo!: string;

  /** Centavos si `tipo` es `monto`; puntos base si es `porcentaje`. */
  @Column(centavos)
  valor!: number;

  @Column('text')
  aplicaA!: string;

  @Column({ type: 'boolean', default: true })
  activo!: boolean;
}
