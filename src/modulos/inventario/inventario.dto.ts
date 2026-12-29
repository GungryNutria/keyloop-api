import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsUUID, Matches, Max, Min } from 'class-validator';
import { LIBRES_TOPE, TOPE_BLOQUE } from '../../core/inventario';

const NUMERO = /^\d{8}$/;
const DE_8 = { message: 'Son 8 dígitos.' };

export class ConsultaInventarioDto {
  @IsOptional() @IsIn(['libre', 'en_uso', 'no_devuelto', 'bloqueado']) estado?: 'libre' | 'en_uso' | 'no_devuelto' | 'bloqueado';
  /** De 4 a 8 dígitos: los que terminan así. */
  @IsOptional() @Matches(/^\d{4,8}$/, { message: 'De 4 a 8 dígitos.' }) q?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) pagina?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) tamano?: number;
}

export class PersonaDeTagDto {
  titularId!: string;
  nombre!: string;
}

export class TagInventarioDto {
  numero!: string;
  /** `en_uso`: lo tiene alguien; `no_devuelto`: se canceló y nadie ha marcado que lo devolvió. */
  estado!: 'libre' | 'en_uso' | 'no_devuelto' | 'bloqueado';
  /** Solo en `bloqueado`. */
  motivoBloqueo!: 'perdido' | 'robado' | 'danado' | null;
  /** Quien lo tiene o, en `no_devuelto`, quien lo tuvo; nulo en los demás. */
  persona!: PersonaDeTagDto | null;
  /** Cuándo empezó el estado que se ve (ISO 8601). */
  desde!: string;
}

/** De toda la privada: no cambian con el filtro ni con la búsqueda. */
export class TotalesInventarioDto {
  todos!: number;
  libres!: number;
  enUso!: number;
  noDevueltos!: number;
  bloqueados!: number;
}

export class ListaInventarioDto {
  /** En orden de número. */
  items!: TagInventarioDto[];
  /** Los que cumplen el filtro y la búsqueda. */
  cantidad!: number;
  pagina!: number;
  tamano!: number;
  totales!: TotalesInventarioDto;
}

/** Una persona que tuvo el TAG. */
export class AsignacionDto {
  tagId!: string;
  titularId!: string;
  nombre!: string;
  /** ISO 8601. */
  desde!: string;
  /** Cuándo se canceló (ISO 8601); nulo si lo tiene. */
  hasta!: string | null;
  fin!: 'LO_TIENE' | 'DEVUELTO' | 'CANCELADO';
  /** Por qué se canceló; nulo si lo tiene. */
  motivo!: string | null;
}

/** El último cambio hecho en el inventario que dejó el TAG en su estado actual. */
export class CambioInventarioDto {
  nombre!: string;
  /** ISO 8601. */
  en!: string;
}

export class TagInventarioDetalleDto extends TagInventarioDto {
  /** Quién lo bloqueó, lo marcó devuelto o lo corrigió; nulo si el estado viene de una venta, una importación, un bloque o una cancelación. */
  cambio!: CambioInventarioDto | null;
  /** Lo que se puede hacer ahora con `POST /inventario/tags/:numero/estado`. */
  acciones!: ('devolver' | 'no_devuelto' | 'bloquear' | 'desbloquear')[];
  /** Quién lo ha tenido, de la más reciente a la más vieja. */
  asignaciones!: AsignacionDto[];
}

export class CambiarEstadoInventarioDto {
  /**
   * - `devolver`: uno no devuelto queda Libre y se puede vender a otra persona;
   * - `bloquear` (con `motivo`): uno libre o no devuelto ya no se vende;
   * - `desbloquear`: queda Libre;
   * - `no_devuelto`: corrige uno que se marcó devuelto (o se bloqueó) por error: de Libre vuelve a No devuelto con quien lo tuvo. Solo si desde
   *   entonces nadie más lo recibió.
   * Las cuatro quedan en la bitácora del inventario y, cuando el número deja de ser de alguien o vuelve a serlo, en el historial de esa persona.
   */
  @IsIn(['devolver', 'no_devuelto', 'bloquear', 'desbloquear']) accion!: 'devolver' | 'no_devuelto' | 'bloquear' | 'desbloquear';
  /** Obligatorio al bloquear (422 `MOTIVO_REQUERIDO`); en las demás se ignora. */
  @IsOptional() @IsIn(['perdido', 'robado', 'danado']) motivo?: 'perdido' | 'robado' | 'danado';
}

export class BloqueDto {
  @Matches(NUMERO, DE_8) primero!: string;
  /** Cuántos números seguidos, contando el primero. */
  @IsInt() @Min(1) @Max(TOPE_BLOQUE) cantidad!: number;
}

export class CrearBloqueDto extends BloqueDto {
  /** `nuevos` de la vista previa que se confirma (0 si solo hay `enUsoSinRegistrar`): si ya son otros, 409 `BLOQUE_CAMBIO` y no se agrega nada. */
  @IsInt() @Min(0) @Max(TOPE_BLOQUE) nuevosEsperados!: number;
}

export class VistaPreviaBloqueDto {
  primero!: string;
  ultimo!: string;
  cantidad!: number;
  /** Los que se agregarían, Libres. */
  nuevos!: number;
  /** Los que ya tiene alguien y faltaban en el inventario: se registran en uso, no Libres. Normalmente 0. */
  enUsoSinRegistrar!: number;
  /** Los que ya están en el inventario, en cualquier estado: no cambian. */
  yaRegistrados!: number;
  /** Los primeros 10 de `yaRegistrados`. */
  numerosRegistrados!: string[];
}

export class QuienAgregoDto {
  id!: string;
  nombre!: string;
}

export class BloqueAgregadoDto {
  id!: string;
  primero!: string;
  ultimo!: string;
  /** Los que eran nuevos y nacieron Libres. 0 si el bloque solo registró números que ya tenía alguien. */
  agregados!: number;
  /** ISO 8601. */
  en!: string;
  por!: QuienAgregoDto | null;
  /** Los que «Deshacer» quitaría: los libres que nunca se han entregado. Con 0 no se puede deshacer. */
  porQuitar!: number;
  /** Los que ya se quitaron al deshacerlo; 0 si no se ha deshecho. */
  quitados!: number;
  /** Los que agregó y se quedan aunque se deshaga: vendidos, devueltos o bloqueados. `agregados` = `porQuitar` + `quitados` + `seQuedan`. */
  seQuedan!: number;
  /** Cuándo se deshizo (ISO 8601); nulo si no. */
  deshechoEn!: string | null;
}

export class ListaBloquesDto {
  /** Los 50 más recientes, el último primero. */
  items!: BloqueAgregadoDto[];
  /** El que sigue del último bloque sin deshacer, para proponerlo; nulo si no hay bloques. */
  siguienteNumero!: string | null;
}

export class BloqueDeshechoDto {
  id!: string;
  quitados!: number;
  seQuedaron!: number;
}

export class ConsultaDisponibilidadDto {
  @Matches(NUMERO, DE_8) numero!: string;
  /** El ticket anulado al que sustituye el cobro (spec 040): el TAG que canceló esa anulación sí se puede usar otra vez. */
  @IsOptional() @IsUUID() sustituyeTicketId?: string;
  /**
   * Spec 052: el ticket VIGENTE que el cobro anula y sustituye en la misma operación («Anular y cobrar de nuevo»): se responde como si ya estuviera
   * anulado (sin escribir nada), así que el TAG que esa anulación cancelaría sí se puede usar otra vez. Excluyente con `sustituyeTicketId` (400).
   */
  @IsOptional() @IsUUID() anulaTicketId?: string;
}

export class DisponibilidadTagDto {
  numero!: string;
  /** Si la caja lo puede vender en este cobro. */
  disponible!: boolean;
  estado!: 'LIBRE' | 'EN_USO' | 'NO_DEVUELTO' | 'BLOQUEADO' | 'NO_REGISTRADO';
  /** Quien lo tiene o lo tuvo (`EN_USO`, `NO_DEVUELTO`). */
  persona!: PersonaDeTagDto | null;
  motivoBloqueo!: 'perdido' | 'robado' | 'danado' | null;
  /** Por qué no se vende y qué hacer, según el rol; nulo si está disponible. */
  mensaje!: string | null;
}

/** La lupa de la caja (`GET /tags/libres`): los TAGs Libres de la privada activa, los que la caja puede vender. */
export class ConsultaLibresDto {
  /** De 1 a 8 dígitos: los que empiezan así. Sin él, todos los Libres. */
  @IsOptional() @Matches(/^\d{1,8}$/, { context: { mensaje: 'De 1 a 8 dígitos.' } }) q?: string;
  /** Cuántos devolver: 20 por omisión, hasta 50. */
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(LIBRES_TOPE) limite?: number;
}

export class TagLibreDto {
  numero!: string;
}

export class TagsLibresDto {
  /** Los primeros `limite` Libres que coinciden, en orden de número. */
  items!: TagLibreDto[];
  /** Cuántos Libres coinciden en total (puede ser más que `items`). */
  total!: number;
  limite!: number;
}
