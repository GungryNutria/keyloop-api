import { Column, Entity } from 'typeorm';
import type { CampoFirma, ClaseFirma } from '../../core/firma-pdf';
import { bigintNumero, DeEmpresa, Operativa } from './base';

@Entity('unidades')
export class Unidad extends Operativa {
  @Column('uuid')
  calleId!: string;

  @Column({ type: 'text', nullable: true })
  edificio!: string | null;

  @Column('text')
  interior!: string;

  @Column('text')
  clave!: string;

  @Column({ type: 'text', default: '' })
  busqueda!: string;

  @Column({ type: 'text', default: 'activa' })
  estado!: string;

  /** Cobro por casa (spec 008, R-2): periodo pagado por la casa (día 1); fuente de verdad que se espeja en sus TAGs cubiertos. Nulo en por TAG. */
  @Column({ type: 'date', nullable: true })
  pagadoHasta!: string | null;

  /** Spec 019: periodo (día 1) desde el que la casa está suspendida; fuente de verdad que `espejarCasa` copia a sus TAGs cubiertos. */
  @Column({ type: 'date', nullable: true })
  suspendidaDesde!: string | null;

  /** Spec 019: periodo (día 1) en que se reanudó la casa; se espeja en sus TAGs cubiertos (`reanudadoVigente`). */
  @Column({ type: 'date', nullable: true })
  reanudadaPeriodo!: string | null;
}

@Entity('titulares')
export class Titular extends Operativa {
  @Column('text')
  tipo!: string;

  /** Spec 038: llave del alta (`Idempotency-Key` de `POST /titulares`); nula si el alta no la mandó (ticket, importación, web anterior). Única por privada. */
  @Column({ type: 'text', nullable: true })
  idempotencyKey!: string | null;

  @Column('text')
  nombre!: string;

  @Column({ type: 'text', default: '' })
  busqueda!: string;

  @Column({ type: 'text', nullable: true })
  celular!: string | null;

  @Column({ type: 'text', nullable: true })
  correo!: string | null;

  @Column({ type: 'text', default: 'activo' })
  estado!: string;

  @Column({ type: 'text', nullable: true })
  motivoBaja!: string | null;

  @Column({ type: 'uuid', nullable: true })
  unidadId!: string | null;

  @Column({ type: 'text', nullable: true })
  tenencia!: string | null;

  @Column({ type: 'text', nullable: true })
  razonSocial!: string | null;

  @Column({ type: 'boolean', default: false })
  conFactura!: boolean;

  @Column({ type: 'text', nullable: true })
  escuela!: string | null;

  @Column({ type: 'text', nullable: true })
  puesto!: string | null;

  @Column({ type: 'text', nullable: true })
  alumno!: string | null;

  @Column({ type: 'text', nullable: true })
  nivel!: string | null;

  @Column({ type: 'text', nullable: true })
  dependenciaMotivo!: string | null;

  @Column({ type: 'text', nullable: true })
  comentarios!: string | null;

  /** Nota visible al cobrar (spec 004, R-6); hasta 300 caracteres. */
  @Column({ type: 'text', nullable: true })
  nota!: string | null;

  /** Llave natural de la importación (REQ-43). */
  @Column({ type: 'text', nullable: true })
  claveExterna!: string | null;

  /** Importación con la que se creó (REQ-46); nulo en los titulares dados de alta en Keyloop. */
  @Column({ type: 'uuid', nullable: true })
  importacionId!: string | null;
}

@Entity('vehiculos')
export class Vehiculo extends Operativa {
  @Column('uuid')
  titularId!: string;

  @Column({ type: 'text', nullable: true })
  marcaModelo!: string | null;

  @Column({ type: 'text', nullable: true })
  placas!: string | null;

  @Column({ type: 'text', nullable: true })
  placasNorm!: string | null;
}

@Entity('marbetes')
export class Marbete extends Operativa {
  @Column('text')
  folio!: string;

  @Column('text')
  categoria!: string;

  @Column({ type: 'text', default: 'disponible' })
  estado!: string;

  @Column({ type: 'uuid', nullable: true })
  vehiculoId!: string | null;
}

@Entity('marbete_asignaciones')
export class MarbeteAsignacion extends Operativa {
  @Column('uuid')
  marbeteId!: string;

  @Column('uuid')
  vehiculoId!: string;

  @Column({ type: 'timestamptz', default: () => 'now()' })
  desde!: Date;

  @Column({ type: 'timestamptz', nullable: true })
  hasta!: Date | null;

  @Column({ type: 'uuid', nullable: true })
  por!: string | null;

  @Column({ type: 'text', nullable: true })
  motivo!: string | null;
}

@Entity('tags')
export class Tag extends Operativa {
  @Column({ type: 'char', length: 8 })
  numero!: string;

  /** `reverse(numero)`: búsqueda por los últimos dígitos con un índice `text_pattern_ops`. */
  @Column({ type: 'text', generatedType: 'STORED', asExpression: 'reverse(numero)' })
  numeroRev!: string;

  /**
   * Spec 041: una fila es una asignación del número a una persona. `true` en la actual (una por número y privada, `tags_numero_uq`); `false`
   * en las anteriores, que quedan canceladas (CHECK) con sus tickets, su pagado hasta y su bitácora. Quien busca por número filtra por ella.
   */
  @Column({ type: 'boolean', default: true })
  asignacionActual!: boolean;

  @Column('uuid')
  titularId!: string;

  @Column({ type: 'uuid', nullable: true })
  unidadId!: string | null;

  @Column({ type: 'uuid', nullable: true })
  vehiculoId!: string | null;

  @Column({ type: 'date', nullable: true })
  pagadoHasta!: string | null;

  @Column({ type: 'date', nullable: true })
  pagadoHastaImportado!: string | null;

  @Column({ type: 'boolean', default: false })
  sinCobro!: boolean;

  /** Desde cuándo no se cobra por un cambio de tipo (spec 005); nulo si se cobra o si nació sin cobro. Solo con `sinCobro` (CHECK). */
  @Column({ type: 'date', nullable: true })
  sinCobroDesde!: string | null;

  @Column({ type: 'text', default: 'activo' })
  estadoAdmin!: string;

  /**
   * Spec 019: periodo (día 1, etiqueta "AAAA-MM") desde el que el TAG está suspendido (no cobra ni entra a la carga); nulo si no.
   * En una privada por casa es el espejo de `unidades.suspendida_desde`. No es `suspension = 'SUSPENDIDO'` (spec 017).
   */
  @Column({ type: 'date', nullable: true })
  suspendidoDesde!: string | null;

  /** Spec 019: periodo (día 1) en que se reanudó; en ese periodo SUSPENDER cuenta como ventana de pago (`reanudadoVigente`). */
  @Column({ type: 'date', nullable: true })
  reanudadoPeriodo!: string | null;

  @Column({ type: 'text', nullable: true })
  motivoEstado!: string | null;

  @Column({ type: 'text', nullable: true })
  estatusExcel!: string | null;

  @Column({ name: 'repone_a_tag_id', type: 'uuid', nullable: true })
  reponeATagId!: string | null;

  /** Cuándo pasó a `cancelado` (lo llena un disparador de la base); nulo si no está cancelado. */
  @Column({ name: 'baja_en', type: 'timestamptz', nullable: true })
  bajaEn!: Date | null;

  /** El ticket que dio de alta este TAG (TAG nuevo o reposición); nulo si vino de la importación o del alta sin cobro. */
  @Column({ name: 'creado_por_ticket_id', type: 'uuid', nullable: true })
  creadoPorTicketId!: string | null;

  @Column({ type: 'uuid', nullable: true })
  avisadoPor!: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  avisadoEn!: Date | null;

  @Column({ type: 'text', nullable: true })
  avisadoEstado!: string | null;
}

@Entity('datos_fiscales')
export class DatosFiscales extends Operativa {
  @Column('uuid')
  titularId!: string;

  @Column('text')
  rfc!: string;

  @Column('text')
  razonSocial!: string;

  @Column('text')
  regimen!: string;

  @Column('text')
  cp!: string;

  @Column('text')
  usoCfdi!: string;

  @Column({ type: 'text', nullable: true })
  correo!: string | null;

  @Column({ type: 'boolean', default: true })
  activo!: boolean;
}

/** Spec 045: la ficha de un archivo del titular; el archivo está en el almacén, en `clave` (nunca aquí). */
@Entity('documentos_titular')
export class DocumentoTitular extends Operativa {
  @Column('uuid')
  titularId!: string;

  @Column('text')
  clase!: string;

  /** `pendiente`, `activo`, `fallido`, `reemplazado` o `eliminado`. */
  @Column('text')
  estado!: string;

  @Column('text')
  clave!: string;

  /** SHA-256 de lo recibido. */
  @Column('text')
  huella!: string;

  /** `pdf` o `fotos`. */
  @Column('text')
  origen!: string;

  @Column({ type: 'int', nullable: true })
  paginas!: number | null;

  @Column({ type: 'bigint', nullable: true, transformer: bigintNumero })
  bytes!: number | null;

  @Column({ type: 'timestamptz', nullable: true })
  activoEn!: Date | null;

  /** Cuándo lo reemplazaron o eliminaron. */
  @Column({ type: 'timestamptz', nullable: true })
  bajaEn!: Date | null;

  @Column({ type: 'uuid', nullable: true })
  bajaPor!: string | null;

  @Column({ type: 'text', nullable: true })
  motivoBaja!: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  objetoBorradoEn!: Date | null;
}

/** Spec 045: una versión del PDF que se firma (aviso o reglamento), de la empresa. Publicada no cambia: un trigger lo impide. */
@Entity('documentos_firma')
export class DocumentoFirma extends DeEmpresa {
  @Column('text')
  clase!: ClaseFirma;

  /** De quién es el reglamento; nulo en el aviso, que es de todos. */
  @Column({ type: 'text', nullable: true })
  tipoPersona!: string | null;

  @Column({ type: 'text', nullable: true })
  versionAviso!: string | null;

  /** `pendiente`, `fallida`, `borrador`, `descartada`, `vigente` o `retirada`. */
  @Column('text')
  estado!: string;

  /** Consecutiva por documento; nula hasta publicar. */
  @Column({ type: 'int', nullable: true })
  version!: number | null;

  @Column('text')
  clave!: string;

  /** SHA-256 del PDF subido. */
  @Column('text')
  huella!: string;

  @Column({ type: 'bigint', transformer: bigintNumero })
  bytes!: number;

  @Column('int')
  paginas!: number;

  @Column({ type: 'jsonb' })
  hojas!: { ancho: number; alto: number }[];

  @Column({ type: 'jsonb' })
  campos!: CampoFirma[];

  @Column({ type: 'boolean', default: false })
  exigeFirmarOtraVez!: boolean;

  @Column({ type: 'timestamptz', nullable: true })
  publicadaEn!: Date | null;

  @Column({ type: 'uuid', nullable: true })
  publicadaPor!: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  retiradaEn!: Date | null;

  @Column({ type: 'uuid', nullable: true })
  retiradaPor!: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  objetoBorradoEn!: Date | null;
}

/** Spec 045: qué versión se imprimió para que alguien la firme en papel (`creadoPor`, `creadoEn`). Solo se inserta. */
@Entity('firmas_impresiones')
export class ImpresionFirma extends Operativa {
  @Column('uuid')
  titularId!: string;

  @Column('uuid')
  documentoFirmaId!: string;
}

/** Spec 045: la evidencia de una firma. Solo se inserta. */
@Entity('firmas_titular')
export class FirmaTitular extends Operativa {
  @Column('uuid')
  titularId!: string;

  @Column('uuid')
  documentoFirmaId!: string;

  /** El firmado, en `documentos_titular`. */
  @Column('uuid')
  documentoId!: string;

  @Column('text')
  clase!: string;

  /** El tipo que tenía la persona al firmar. */
  @Column('text')
  tipoPersona!: string;

  @Column('int')
  version!: number;

  /** `caja`, `celular` o `papel`. */
  @Column('text')
  medio!: string;

  @Column('uuid')
  atendioPor!: string;

  /** En papel, cuándo se subió. */
  @Column('timestamptz')
  firmadoEn!: Date;

  @Column('text')
  huellaOriginal!: string;

  @Column('text')
  huellaFirmado!: string;

  /** Solo números; nulo en papel. */
  @Column({ type: 'jsonb', nullable: true })
  trazo!: Record<string, unknown> | null;

  /** Los textos que se imprimieron, tal cual; nulo en papel. */
  @Column({ type: 'jsonb', nullable: true })
  impreso!: Record<string, unknown> | null;

  @Column({ type: 'int', nullable: true })
  paginasMostradas!: number | null;

  @Column({ type: 'uuid', nullable: true })
  impresionId!: string | null;

  /** La firma en papel que esta corrige. */
  @Column({ type: 'uuid', nullable: true })
  reemplazaA!: string | null;
}
