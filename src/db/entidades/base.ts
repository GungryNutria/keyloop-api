import { Column, PrimaryGeneratedColumn, ValueTransformer } from 'typeorm';

/** `bigint` de Postgres llega como texto; los montos y folios son centavos enteros que caben en un number. */
export const bigintNumero: ValueTransformer = {
  to: (v?: number | null) => v,
  from: (v: string | null) => (v === null || v === undefined ? v : Number(v)),
};

export const centavos = { type: 'bigint', transformer: bigintNumero } as const;

export abstract class Auditoria {
  @Column({ type: 'timestamptz', default: () => 'now()' })
  creadoEn!: Date;

  @Column({ type: 'uuid', nullable: true })
  creadoPor!: string | null;

  @Column({ type: 'timestamptz', default: () => 'now()' })
  actualizadoEn!: Date;

  @Column({ type: 'uuid', nullable: true })
  actualizadoPor!: string | null;
}

/** Tabla de empresa: lleva solo `empresa_id`. */
export abstract class DeEmpresa extends Auditoria {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column('uuid')
  empresaId!: string;
}

/** Tabla operativa: lleva `empresa_id` y `privada_id` (ADR 0002). */
export abstract class Operativa extends DeEmpresa {
  @Column('uuid')
  privadaId!: string;
}
