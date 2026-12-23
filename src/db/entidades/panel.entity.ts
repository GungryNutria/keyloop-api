import { Column, Entity, PrimaryColumn, PrimaryGeneratedColumn } from 'typeorm';
import { Operativa } from './base';

@Entity('panel_personas')
export class PanelPersona extends Operativa {
  @Column('uuid')
  titularId!: string;

  @Column('int')
  bloque!: number;

  @Column('int')
  personId!: number;

  /**
   * Sin uso desde la spec 017 (S-5): `Person Name` sale del `personId`. Se conserva (NOT NULL, CHECK 0..99999) con `DEFAULT 0`
   * (migración 1797275750000): las filas nuevas no lo mandan y quedan en 0.
   */
  @Column({ type: 'int', default: 0 })
  numeroNombre!: number;
}

@Entity('cargas_panel')
export class CargaPanel extends Operativa {
  @Column({ type: 'timestamptz', default: () => 'now()' })
  generadaEn!: Date;

  @Column('uuid')
  generadaPor!: string;

  @Column('int')
  filas!: number;

  @Column('int')
  tags!: number;

  /** Spec 028: el switch de acceso de padres con el que se generó. */
  @Column({ type: 'boolean', default: false })
  padresSuspendidos!: boolean;

  @Column({ type: 'bytea' })
  archivo!: Buffer;
}

@Entity('carga_panel_tags')
export class CargaPanelTag {
  @PrimaryColumn('uuid')
  cargaId!: string;

  @PrimaryColumn('uuid')
  tagId!: string;

  @Column('uuid')
  empresaId!: string;

  @Column('uuid')
  privadaId!: string;

  @Column({ type: 'char', length: 8 })
  numero!: string;
}

@Entity('importaciones')
export class Importacion extends Operativa {
  @Column('text')
  archivoNombre!: string;

  @Column('text')
  archivoSha256!: string;

  @Column({ type: 'text', default: 'vista_previa' })
  estado!: string;

  @Column({ type: 'jsonb', nullable: true })
  conteos!: Record<string, unknown> | null;

  @Column({ type: 'jsonb', nullable: true })
  resultado!: Record<string, unknown> | null;

  @Column('uuid')
  creadaPor!: string;

  @Column({ type: 'timestamptz', nullable: true })
  confirmadaEn!: Date | null;
}

/**
 * Historial de pagos importado del Excel (spec 015, D-1): meses pagados por TAG y mes, solo conteos. Sin DELETE (D-2): una
 * celda retirada queda en 0, así que todo lector filtra `mesesPagados > 0` o usa `pagosPorPeriodo`.
 */
@Entity('historial_pagos_importado')
export class HistorialPagoImportado extends Operativa {
  @Column('uuid')
  tagId!: string;

  /** Día 1 del mes (AAAA-MM-01). */
  @Column('date')
  mes!: string;

  @Column('smallint')
  mesesPagados!: number;

  @Column('uuid')
  importacionId!: string;
}

/** Solo inserción: ver la migración de la bitácora (grants y trigger). */
@Entity('bitacora')
export class Bitacora {
  @PrimaryGeneratedColumn('increment')
  id!: number;

  /** Nulo solo en filas viejas (el `crear_operador` de producción, ADR 0004): la API no las ve. */
  @Column({ type: 'uuid', nullable: true })
  empresaId!: string | null;

  /** Nulo en eventos de empresa (usuarios, logo de empresa). */
  @Column({ type: 'uuid', nullable: true })
  privadaId!: string | null;

  @Column({ type: 'timestamptz', default: () => 'now()' })
  en!: Date;

  /** Exactamente uno de `usuarioId`, `cuentaResidenteId` y `autorSistema` (CHECK `bitacora_autor_ck`). */
  @Column({ type: 'uuid', nullable: true })
  usuarioId!: string | null;

  /** Autor "residente (app)": la cuenta de residente que completó el dato (spec 002). Sin FK: la cuenta se puede borrar y la bitácora no. */
  @Column({ type: 'uuid', nullable: true })
  cuentaResidenteId!: string | null;

  /** Spec 017 (D-5): autor "sistema" (`migracion`), sin usuario ni cuenta; lo escriben las migraciones, nunca la API. */
  @Column({ name: 'autor_sistema', type: 'text', nullable: true })
  autorSistema!: string | null;

  @Column({ type: 'uuid', nullable: true })
  autorizoId!: string | null;

  @Column('text')
  entidad!: string;

  @Column('text')
  entidadId!: string;

  @Column('text')
  accion!: string;

  @Column({ type: 'jsonb', nullable: true })
  antes!: unknown;

  @Column({ type: 'jsonb', nullable: true })
  despues!: unknown;

  @Column({ type: 'text', nullable: true })
  motivo!: string | null;
}
