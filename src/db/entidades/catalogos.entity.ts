import { Column, Entity, PrimaryColumn } from 'typeorm';
import { bigintNumero, centavos, Operativa } from './base';
import type { MetodoCaja } from '../../core/tipos';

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

/** Nivel opcional sobre la calle (spec 058). `baja` = no se lista; su nombre queda libre. */
@Entity('colonias')
export class Colonia extends Operativa {
  @Column('text')
  nombre!: string;

  @Column('text')
  nombreNorm!: string;

  @Column({ type: 'text', default: 'activa' })
  estado!: string;
}

@Entity('calles')
export class Calle extends Operativa {
  /** Nula si la privada no usa colonias o aún no se le asigna. */
  @Column({ type: 'uuid', nullable: true })
  coloniaId!: string | null;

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

/** Edificio de una calle (spec 058): de aquí sale el nombre que se muestra, nunca de `unidades.edificio`. */
@Entity('edificios')
export class Edificio extends Operativa {
  @Column('uuid')
  calleId!: string;

  @Column('text')
  nombre!: string;

  /** `normalizarEdificio(nombre)`: único por calle entre los activos. */
  @Column('text')
  nombreNorm!: string;

  /** Dentro del fraccionamiento: sí, no o sin capturar. */
  @Column({ type: 'boolean', nullable: true })
  dentroFraccionamiento!: boolean | null;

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

  /** Spec 028 (S11): lo reemplazó otro ciclo; se conserva por los tickets. Nulo en los que siguen vigentes. */
  @Column({ type: 'timestamptz', nullable: true })
  retiradoEn!: Date | null;
}

/** SCRUM-92: el calendario de cobro de una privada (una fila); sin `aplicaDesde` está capturado pero el corte sigue fijo. */
@Entity('calendarios_cobro')
export class CalendarioCobro extends Operativa {
  /** Día 1 del primer periodo cuyo corte se recorre. */
  @Column({ type: 'date', nullable: true })
  aplicaDesde!: string | null;

  /** Sube con cada guardado: detecta a dos personas a la vez. */
  @Column({ type: 'int', default: 1 })
  version!: number;

  /** El pie del PDF: una nota por renglón. */
  @Column({ type: 'text', nullable: true })
  notas!: string | null;
}

/** SCRUM-92: un día marcado: la oficina cierra o ese día no se hace corte. Los domingos, siempre cerrados, no se guardan. Quitarlo llena `retiradoEn`; no se borra. */
@Entity('calendario_dias')
export class DiaCalendario extends Operativa {
  @Column('date')
  fecha!: string;

  /** `inhabil` o `posponer` (`core/calendario.ts#TipoDia`). */
  @Column({ type: 'text', default: 'inhabil' })
  tipo!: string;

  @Column({ type: 'text', nullable: true })
  motivo!: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  retiradoEn!: Date | null;

  @Column({ type: 'uuid', nullable: true })
  retiradoPor!: string | null;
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

/**
 * Promo de una privada (spec 024): una por privada y tipo (`promos_privada_tipo_uq`): `mes_regalo` y, desde la spec 033, `porta_tag_gratis`. Sin fila = apagada.
 * No hay trigger de `actualizado_en`: todo UPDATE lo fija a mano.
 */
@Entity('promos')
export class Promo extends Operativa {
  @Column('text')
  tipo!: 'mes_regalo' | 'porta_tag_gratis';

  @Column({ type: 'boolean', default: false })
  activa!: boolean;

  /** Primer día en que aplica (AAAA-MM-DD, inclusive); nulo = sin límite. */
  @Column({ type: 'date', nullable: true })
  inicio!: string | null;

  /** Último día en que aplica (inclusive); nulo = sin límite. */
  @Column({ type: 'date', nullable: true })
  fin!: string | null;

  /** Métodos de caja con los que aplica (`efectivo`, `tarjeta`, `transferencia`; al menos uno). Migración `1797280450000-promo-metodos`. */
  @Column('text', { array: true })
  metodos!: MetodoCaja[];
}
