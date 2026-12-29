import { Column, Entity, PrimaryColumn, PrimaryGeneratedColumn } from 'typeorm';
import { Auditoria, DeEmpresa } from './base';

@Entity('empresas')
export class Empresa extends Auditoria {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column('text')
  nombre!: string;

  @Column({ type: 'text', default: 'activa' })
  estado!: string;
}

@Entity('privadas')
export class Privada extends DeEmpresa {
  @Column('text')
  nombre!: string;

  /** REQ-96: tope de "Vigente hasta" de un escolar, en meses desde el inicio de la nueva vigencia (1 a 24). */
  @Column({ type: 'int', default: 12 })
  topeVigenciaEscolarMeses!: number;

  /** REQ-124: métodos de pago activos (al menos uno) y el que viene preseleccionado. */
  @Column({ type: 'text', array: true, default: () => "'{efectivo,tarjeta}'" })
  metodosPagoActivos!: string[];

  @Column({ type: 'text', default: 'efectivo' })
  metodoPagoOmision!: string;

  @Column('text')
  organizacionCarga!: string;

  @Column({ type: 'text', default: 'por_tag' })
  modalidadCobro!: string;

  @Column({ type: 'text', default: 'America/Monterrey' })
  zonaHoraria!: string;

  @Column({ type: 'int', default: 1 })
  mesesGracia!: number;

  @Column({ type: 'int', default: 7 })
  diasAviso!: number;

  /** Día (1 a 28) en que inicia el periodo de cobro; el periodo lleva el nombre del mes en que empieza (spec 007, R-1). */
  @Column({ type: 'int', default: 1 })
  diaInicioPeriodo!: number;

  /** Días para pagar desde el inicio del periodo (spec 017, R-2): el corte es el día D + N; 0 = sin días para pagar. */
  @Column({ type: 'int', default: 0 })
  diasParaPagar!: number;

  /** Spec 021: recordatorios de pago por WhatsApp encendidos en esta privada (apagados por omisión). */
  @Column({ type: 'boolean', default: false })
  recordatoriosActivos!: boolean;

  /** Hora local de la privada (6 a 20) a la que sale la corrida diaria de recordatorios. */
  @Column({ type: 'int', default: 9 })
  recordatoriosHora!: number;

  /** Aviso 1: días antes del vencimiento (0 a 15; 3 por omisión, Q2). */
  @Column({ type: 'int', default: 3 })
  avisoVenceDias!: number;

  /** Aviso 2 (moroso dentro del plazo) encendido; apagado por omisión (Q3). */
  @Column({ type: 'boolean', default: false })
  avisoPlazoActivo!: boolean;

  /** Aviso 2: días antes del último día para pagar (0 a 15; 2 por omisión, Q3). */
  @Column({ type: 'int', default: 2 })
  avisoPlazoDias!: number;

  @Column({ type: 'text', default: 'carta' })
  formatoTicket!: string;

  @Column({ type: 'text', nullable: true })
  textoAgradecimiento!: string | null;

  @Column({ type: 'text', nullable: true })
  textoPublicitario!: string | null;

  /** Sin uso: los reglamentos que se firman (spec 045) toman el nombre de la privada. Se conserva la columna y lo que tenga. */
  @Column({ type: 'text', nullable: true })
  fraccionamientoNombre!: string | null;

  /** Sin uso desde que los reglamentos solo llevan el fraccionamiento (spec 045); igual las dos siguientes. */
  @Column({ type: 'text', nullable: true })
  casetaResidentes!: string | null;

  @Column({ type: 'text', nullable: true })
  casetaVisitas!: string | null;

  @Column({ type: 'text', nullable: true })
  asociacionColonos!: string | null;

  /** 10 dígitos o nulo (nulo = no se imprime en el ticket, REQ-34). */
  @Column({ type: 'text', nullable: true })
  telefonoEmergencia!: string | null;

  /** Spec 028: el acceso de los padres de familia está suspendido (salen de la carga; la cobranza no cambia). */
  @Column({ type: 'boolean', default: false })
  padresSuspendidos!: boolean;

  /** Cuándo y quién cambió el switch por última vez; nulos si nunca se ha usado. */
  @Column({ type: 'timestamptz', nullable: true })
  padresCambioEn!: Date | null;

  @Column({ type: 'uuid', nullable: true })
  padresCambioPor!: string | null;

  @Column({ type: 'jsonb', default: () => "'{}'" })
  categoriasCarga!: Record<string, unknown>;

  @Column({ type: 'text', default: 'activa' })
  estado!: string;
}

/** `privada_id` nulo = logo de la empresa (REQ-118). */
@Entity('logos')
export class Logo extends DeEmpresa {
  @Column({ type: 'uuid', nullable: true })
  privadaId!: string | null;

  @Column({ type: 'bytea' })
  logoColor!: Buffer;

  @Column({ type: 'bytea' })
  logoMono!: Buffer;

  @Column('text')
  tipoOriginal!: string;
}

@Entity('usuarios')
export class Usuario extends Auditoria {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column('uuid')
  empresaId!: string;

  @Column({ type: 'text', unique: true })
  usuario!: string;

  @Column('text')
  nombre!: string;

  @Column('text')
  rol!: string;

  @Column('text')
  hash!: string;

  @Column({ type: 'boolean', default: true })
  activo!: boolean;
}

@Entity('usuario_privadas')
export class UsuarioPrivada {
  @PrimaryColumn('uuid')
  usuarioId!: string;

  @PrimaryColumn('uuid')
  privadaId!: string;

  @Column('uuid')
  empresaId!: string;
}

@Entity('sesiones')
export class Sesion {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  /** Copia de la empresa del usuario; permite aplicar RLS. */
  @Column('uuid')
  empresaId!: string;

  @Column('uuid')
  usuarioId!: string;

  @Column({ type: 'text', unique: true })
  tokenSha256!: string;

  @Column({ type: 'uuid', nullable: true })
  privadaActivaId!: string | null;

  @Column({ type: 'timestamptz', default: () => 'now()' })
  creadaEn!: Date;

  @Column({ type: 'timestamptz', default: () => 'now()' })
  ultimaActividad!: Date;

  @Column({ type: 'timestamptz' })
  expiraEn!: Date;
}

@Entity('intentos_acceso')
export class IntentoAcceso {
  @PrimaryGeneratedColumn('increment')
  id!: number;

  @Column('text')
  usuario!: string;

  @Column({ type: 'timestamptz', default: () => 'now()' })
  en!: Date;

  @Column('boolean')
  exito!: boolean;
}
