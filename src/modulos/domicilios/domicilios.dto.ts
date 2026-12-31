import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsObject, IsOptional, IsString, IsUUID, Length, Matches, ValidateNested } from 'class-validator';

export class NombreColoniaDto {
  @IsString() @Length(1, 80) nombre!: string;
}

export class CrearEdificioDto {
  @IsString() @Length(1, 40) nombre!: string;
  /** Nulo o ausente: sin dato. */
  @IsOptional() @IsBoolean() dentroFraccionamiento?: boolean | null;
}

/** Lo que no se manda no cambia; `dentroFraccionamiento: null` lo deja sin dato. Para cambiarlo de calle, `POST /domicilios/mover`. */
export class EditarEdificioDto {
  @IsOptional() @IsString() @Length(1, 40) nombre?: string;
  @IsOptional() @IsBoolean() dentroFraccionamiento?: boolean | null;
}

export class BajaNivelDto {
  /** También lo que tiene adentro, si está vacío. Sin él, 409 `DOMICILIO_CON_VACIOS` con los conteos. */
  @IsOptional() @IsBoolean() incluirVacios?: boolean;
}

/** Lo que se dio de baja junto con el nivel. */
export class BajaHechaDto {
  id!: string;
  calles!: number;
  edificios!: number;
  domicilios!: number;
}

export class BajaVaciasDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(1000) @IsUUID(undefined, { each: true }) unidadIds!: string[];
}

export class BajaVaciasHechaDto {
  /** Las que se dieron de baja ahora; las que ya lo estaban no se cuentan. */
  bajas!: number;
}

export class OrigenDto {
  @IsIn(['calle', 'edificio']) nivel!: 'calle' | 'edificio';
  @IsUUID() id!: string;
}

export class DestinoDto {
  @IsIn(['colonia', 'calle', 'edificio']) nivel!: 'colonia' | 'calle' | 'edificio';
  @IsUUID() id!: string;
}

export class MovimientoPedidoDto {
  @IsObject() @ValidateNested() @Type(() => OrigenDto) origen!: OrigenDto;
  /** Un nivel arriba: se mueve. El mismo nivel: se junta con él. */
  @IsObject() @ValidateNested() @Type(() => DestinoDto) destino!: DestinoDto;
}

export class ParejaDto {
  @IsUUID() origenId!: string;
  @IsUUID() destinoId!: string;
}

export class VistaPreviaMoverPedidoDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(200) @IsObject({ each: true }) @ValidateNested({ each: true }) @Type(() => MovimientoPedidoDto) movimientos!: MovimientoPedidoDto[];
  /** Las `coincidencias` que la persona confirmó como la misma calle o el mismo edificio. */
  @IsOptional() @IsArray() @ArrayMaxSize(1000) @IsObject({ each: true }) @ValidateNested({ each: true }) @Type(() => ParejaDto) juntar?: ParejaDto[];
  /** Al terminar se da de baja; tiene que haber quedado sin nada activo adentro. */
  @IsOptional() @IsObject() @ValidateNested() @Type(() => DestinoDto) darDeBaja?: DestinoDto;
}

export class MoverPedidoDto extends VistaPreviaMoverPedidoDto {
  /** La de la vista previa. */
  @Matches(/^[0-9a-f]{64}$/) huella!: string;
}

export class NombreIdDto {
  id!: string;
  nombre!: string;
}

export class NivelVistoDto extends NombreIdDto {
  nivel!: 'colonia' | 'calle' | 'edificio';
}

export class FilaMovidaDto {
  /** `sinEdificio`: las casas de la calle que no están en un edificio; `id` y `nombre` van nulos. */
  nivel!: 'calle' | 'edificio' | 'sinEdificio';
  id!: string | null;
  nombre!: string | null;
  /** El nombre del nivel de arriba; nulo: la calle no tiene colonia. */
  antes!: string | null;
  despues!: string | null;
  domicilios!: number;
  /** Titulares activos. */
  residentes!: number;
  /** Con cuál se junta; nulo si solo se mueve o si falta confirmar. */
  @ApiPropertyOptional({ type: () => NombreIdDto, nullable: true }) seJuntaCon!: NombreIdDto | null;
}

export class MovimientoVistoDto {
  origen!: NivelVistoDto;
  destino!: NivelVistoDto;
  domicilios!: number;
  residentes!: number;
  /** Una por edificio al juntar una calle con otra; en los demás casos, una sola. */
  filas!: FilaMovidaDto[];
}

export class LadoCoincidenciaDto extends NombreIdDto {
  /** Su colonia o su calle. */
  padre!: string | null;
  domicilios!: number;
  residentes!: number;
}

/** Dos calles o edificios del mismo nombre. Si son el mismo, se manda `{ origenId: origen.id, destinoId: destino.id }` en `juntar`. */
export class CoincidenciaDto {
  nivel!: 'calle' | 'edificio';
  origen!: LadoCoincidenciaDto;
  destino!: LadoCoincidenciaDto;
}

export class LadoRepetidoDto {
  unidadId!: string;
  clave!: string;
  /** Edificio y calle donde está hoy: «Torre 4, Calle Uno». */
  domicilio!: string;
  interior!: string;
  residentes!: number;
  /** Con titular activo, TAG sin cancelar o alta vigente: no se puede dar de baja. Puede ser `true` con 0 residentes. */
  ocupada!: boolean;
}

export class RepetidoDto {
  /** `false`: no son el mismo domicilio, pero quedarían con la misma clave. */
  mismoDomicilio!: boolean;
  clave!: string;
  origen!: LadoRepetidoDto;
  destino!: LadoRepetidoDto;
}

/** Al juntar manda el dato del destino: aquí, los edificios en que el del origen era otro. */
export class DentroDistintoDto {
  edificioId!: string;
  nombre!: string;
  origen!: boolean;
  queda!: boolean;
}

export class SinDestinoDto {
  nivel!: 'calle' | 'edificio' | 'sinEdificio';
  id!: string | null;
  nombre!: string | null;
  domicilios!: number;
  residentes!: number;
}

export class VistaPreviaMoverDto {
  domicilios!: number;
  residentes!: number;
  movimientos!: MovimientoVistoDto[];
  /** Falta decir si son el mismo. Las de adentro de una calle salen cuando esa calle ya está confirmada. */
  coincidencias!: CoincidenciaDto[];
  /** Detienen todo hasta corregirlos. */
  repetidos!: RepetidoDto[];
  dentroDistinto!: DentroDistintoDto[];
  /** Con `darDeBaja`: lo que se quedaría adentro. */
  sinDestino!: SinDestinoDto[];
  /** `true` si ya se puede aplicar tal cual. */
  listo!: boolean;
  huella!: string;
}

export class MovidoDto {
  domicilios!: number;
  residentes!: number;
  /** Los niveles que quedaron en baja: los que se juntaron y `darDeBaja`. */
  dadosDeBaja!: NivelVistoDto[];
}

export class ColoniaEditadaDto extends NombreIdDto {}

export class EdificioEditadoDto extends NombreIdDto {
  dentroFraccionamiento!: boolean | null;
}
