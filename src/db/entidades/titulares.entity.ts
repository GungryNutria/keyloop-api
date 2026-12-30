import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm';
import { bigintNumero, Operativa } from './base';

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

/**
 * SCRUM-85, etapa 5: los datos de la persona que imprime un ticket. La escribe un trigger de `titulares` al dar de alta o cambiar uno de ellos; solo se
 * inserta. La vigente es la de `numero` mayor.
 */
@Entity('titulares_versiones')
export class TitularVersion {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column('uuid')
  empresaId!: string;

  @Column('uuid')
  privadaId!: string;

  @Column('uuid')
  titularId!: string;

  @Column('int')
  numero!: number;

  @Column('text')
  tipo!: string;

  @Column('text')
  nombre!: string;

  @Column({ type: 'text', nullable: true })
  celular!: string | null;

  @Column({ type: 'text', nullable: true })
  razonSocial!: string | null;

  @Column({ type: 'text', nullable: true })
  escuela!: string | null;

  @Column({ type: 'text', nullable: true })
  alumno!: string | null;

  @Column({ type: 'uuid', nullable: true })
  unidadId!: string | null;

  @Column({ type: 'timestamptz', default: () => 'now()' })
  creadoEn!: Date;

  @Column({ type: 'uuid', nullable: true })
  creadoPor!: string | null;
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

/**
 * SCRUM-85: cada fila es una versión y no cambia (trigger 42501), salvo `activo`: corregir inserta otra y apaga la anterior. Por eso `actualizado_en` no se
 * mueve al apagarla: dice desde cuándo son esos datos.
 */
@Entity('datos_fiscales')
export class DatosFiscales extends Operativa {
  @Column('uuid')
  titularId!: string;

  @Column('text')
  rfc!: string;

  @Column('text')
  razonSocial!: string;

  /** Este y los dos siguientes solo son nulos en una versión apagada: la que dejó un ticket sin factura de antes, que no los guardaba. */
  @Column({ type: 'text', nullable: true })
  regimen!: string;

  @Column({ type: 'text', nullable: true })
  cp!: string;

  @Column({ type: 'text', nullable: true })
  usoCfdi!: string;

  @Column({ type: 'text', nullable: true })
  correo!: string | null;

  @Column({ type: 'boolean', default: true })
  activo!: boolean;
}

/** Spec 045: la ficha de un archivo del titular; el archivo está en el almacén, en `clave` (nunca aquí). */
@Entity('documentos_titular')
export class DocumentoTitular extends Operativa {
  /** Nulo mientras es de un alta en espera (spec 050). */
  @Column({ type: 'uuid', nullable: true })
  titularId!: string | null;

  /** Spec 050: el alta en espera en la que se subió; se conserva al ligarlo al titular. */
  @Column({ type: 'uuid', nullable: true })
  altaId!: string | null;

  /** Spec 051: lo subió la persona en su celular, con ese enlace; `creadoPor` es quien hizo el QR. */
  @Column({ type: 'uuid', nullable: true })
  enlaceRegistroId!: string | null;

  @Column('text')
  clase!: string;

  /** Spec 050 (A4): qué es un `adicional`; nula en las demás clases. */
  @Column({ type: 'text', nullable: true })
  descripcion!: string | null;

  /** `pendiente`, `activo`, `en_espera` (de un alta sin titular todavía), `fallido`, `reemplazado` o `eliminado`. */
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

/**
 * Spec 050: un alta que todavía no existe (su `id` es el `altaId` de la web). Lo que se sube en el alta cuelga de ella hasta que el alta se confirma
 * y se liga al titular nuevo. Pasado `expira_en` ya no sirve y la purga le quita los datos personales.
 */
@Entity('altas_en_espera')
export class AltaEnEspera extends Operativa {
  @Column('text')
  tipo!: string;

  @Column({ type: 'text', nullable: true })
  tenencia!: string | null;

  @Column({ type: 'text', nullable: true })
  nombre!: string | null;

  @Column({ type: 'uuid', nullable: true })
  unidadId!: string | null;

  @Column('timestamptz')
  expiraEn!: Date;

  @Column({ type: 'uuid', nullable: true })
  titularId!: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  ligadaEn!: Date | null;

  @Column({ type: 'timestamptz', nullable: true })
  purgadaEn!: Date | null;

  /** Spec 051: quién la llena, `caja` o `residente` (un pre-registro, en su celular). Lo que sigue solo lo usan los pre-registros. */
  @Column('text')
  origen!: string;

  /** Lo capturado además de nombre, tenencia y unidad. Nulo al ligarla, cancelarla o purgarla. */
  @Column({ type: 'jsonb', nullable: true })
  datos!: DatosPreRegistro | null;

  @Column({ type: 'timestamptz', nullable: true })
  terminadoEn!: Date | null;

  /** Quién la tiene en la caja. El candado es por sesión: el mismo usuario en dos equipos tampoco guarda a la vez. */
  @Column({ type: 'uuid', nullable: true })
  tomadoPor!: string | null;

  @Column({ type: 'uuid', nullable: true })
  tomadoSesion!: string | null;

  @Column({ type: 'timestamptz', nullable: true })
  tomadoEn!: Date | null;
}

/** Spec 051: el borrador de un pre-registro. Nunca lleva nota, facturación ni TAGs. */
export interface DatosPreRegistro {
  celular?: string;
  correo?: string;
  razonSocial?: string;
  puesto?: string;
  alumno?: string;
  nivel?: string;
  escuela?: string;
  /** Ausente: no ha pasado por ese paso. Vacío: dijo que no tiene. */
  vehiculos?: { marcaModelo?: string; placas?: string }[];
}

/** Spec 045: a quién y qué texto, ya con los datos de la privada. Los textos viven en `src/legal`. */
abstract class SobreUnTexto extends Operativa {
  /** Nulo mientras es de un alta en espera (spec 050). Pasar de nulo a un id es lo único que la base deja cambiar. */
  @Column({ type: 'uuid', nullable: true })
  titularId!: string | null;

  /** Spec 050: el alta en espera en la que se hizo; se conserva al ligarla al titular. */
  @Column({ type: 'uuid', nullable: true })
  altaId!: string | null;

  @Column('text')
  clase!: string;

  /** El tipo que tenía la persona. */
  @Column('text')
  tipoPersona!: string;

  @Column('text')
  version!: string;

  /** SHA-256 del archivo de esa versión. */
  @Column('text')
  huellaOriginal!: string;

  /** SHA-256 del texto que se mostró o se imprimió. */
  @Column('text')
  huellaTexto!: string;

  /** Los datos de la privada que llevaba. */
  @Column({ type: 'jsonb' })
  datosPrivada!: Record<string, string | null>;
}

/** Spec 045: qué texto se imprimió para firmar en papel (`creadoPor`, `creadoEn`). Solo se inserta y, si fue en un alta, se liga. */
@Entity('firmas_impresiones')
export class ImpresionFirma extends SobreUnTexto {
  /** El nombre, el domicilio y quien atendió que llevaba la hoja: es lo que la persona firma, aunque después se corrijan. */
  @Column({ type: 'jsonb' })
  impreso!: { nombre: string; domicilio: string; atendio: string; fecha: string };
}

/** Spec 045: la evidencia de una firma. Solo se inserta y, si fue en un alta, se liga. */
@Entity('firmas_titular')
export class FirmaTitular extends SobreUnTexto {
  /** El firmado, en `documentos_titular`. */
  @Column('uuid')
  documentoId!: string;

  /** `caja`, `celular` o `papel`. */
  @Column('text')
  medio!: string;

  @Column('uuid')
  atendioPor!: string;

  /** En papel, cuándo se subió. */
  @Column('timestamptz')
  firmadoEn!: Date;

  /** SHA-256 del PDF guardado. */
  @Column('text')
  huellaFirmado!: string;

  /** Solo números; nulo en papel. */
  @Column({ type: 'jsonb', nullable: true })
  trazo!: Record<string, unknown> | null;

  /** Los textos que se imprimieron, tal cual. En papel, los de la hoja, con la fecha vacía: se escribe a mano. */
  @Column({ type: 'jsonb' })
  impreso!: Record<string, unknown>;

  @Column({ type: 'uuid', nullable: true })
  impresionId!: string | null;

  /** La firma en papel que esta corrige. */
  @Column({ type: 'uuid', nullable: true })
  reemplazaA!: string | null;

  /** G5: solo en el celular, el código con que se firmó y desde dónde. */
  @Column({ type: 'uuid', nullable: true })
  enlaceId!: string | null;

  @Column({ type: 'text', nullable: true })
  ip!: string | null;

  @Column({ type: 'text', nullable: true })
  navegador!: string | null;
}
