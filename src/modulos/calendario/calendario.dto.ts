import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayUnique, IsArray, IsBoolean, IsIn, IsInt, IsISO8601, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, ValidateNested } from 'class-validator';
import { TIPOS_DIA, type TipoDia } from '../../core/calendario';

const FECHA = { context: { mensaje: 'La fecha va como AAAA-MM-DD.' } };
const NOTAS_LATIN1 = { context: { mensaje: 'Las notas solo admiten letras, números y signos del alfabeto latino (sin emojis).' } };
/** Más que un año completo; con motivos largos sigue cabiendo en los 100 kB de un cuerpo JSON. */
const MAX_DIAS = 400;

export class ConsultaCalendarioDto {
  /** El año que se muestra; sin él, el de hoy en la privada. */
  @IsOptional() @Type(() => Number) @IsInt() @Min(2020) @Max(2100) anio?: number;
}

export class DiaPorAgregarDto {
  @Matches(/^\d{4}-\d{2}-\d{2}$/, FECHA) @IsISO8601({ strict: true }, { context: { mensaje: 'La fecha no existe.' } }) fecha!: string;
  /** `inhabil` (por omisión): la oficina no abre. `posponer`: abre y se puede pagar, pero ese día no se hace corte; solo de lunes a jueves. */
  @ApiPropertyOptional({ enum: TIPOS_DIA, default: 'inhabil' })
  @IsOptional() @IsIn(TIPOS_DIA, { context: { mensaje: 'El tipo es inhabil o posponer.' } }) tipo?: TipoDia;
  /** En un día ya marcado, sin este campo conserva el que tenía; `null` lo quita. */
  @IsOptional() @IsString() @MaxLength(60) motivo?: string | null;
}

/** Lo que se quiere cambiar. Cabe el año completo en una petición, con el calendario activo o sin activar. */
export class CambioCalendarioDto {
  /** La `version` de la consulta con la que se marcaron los días; 0 si aún no había nada guardado. */
  @IsInt() @Min(0) @Max(2_147_483_647) versionVista!: number;
  /** Los días por marcar. Uno que ya está marcado queda con el tipo y el motivo de aquí, sin mandarlo en `quitar`. */
  @IsArray() @ArrayMaxSize(MAX_DIAS) @ValidateNested({ each: true }) @Type(() => DiaPorAgregarDto) agregar!: DiaPorAgregarDto[];
  /** Los `id` de los días que dejan de estar marcados. */
  @IsArray() @ArrayMaxSize(MAX_DIAS) @ArrayUnique() @IsUUID(undefined, { each: true }) quitar!: string[];
  /** `true`: el corte se empieza a recorrer desde el primer periodo cuyo corte fijo aún no llega. No se desactiva; repetirlo no cambia nada. */
  @IsOptional() @IsBoolean() activar?: boolean;
}

export class CorteVistoDto {
  /** AAAA-MM. */
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/) periodo!: string;
  @Matches(/^\d{4}-\d{2}-\d{2}$/, FECHA) corte!: string;
}

export class GuardarCalendarioDto extends CambioCalendarioDto {
  /** `periodo` y `corte` de cada uno de los `cambios` de la vista previa; vacío si ninguno cambia. Si ya no son esos, 409 `CALENDARIO_CAMBIO`. */
  @IsArray() @ArrayMaxSize(50) @ValidateNested({ each: true }) @Type(() => CorteVistoDto) cambiosVistos!: CorteVistoDto[];
  /** El pie del PDF: una nota por renglón, hasta 8. Sin este campo no cambian; `null` o vacío las quita. */
  @IsOptional() @IsString() @MaxLength(600) @Matches(/^[\x20-\x7E\xA0-\xFF\r\n]*$/, NOTAS_LATIN1) notas?: string | null;
}

export class DiaCalendarioDto {
  id!: string;
  /** AAAA-MM-DD; nunca es domingo. */
  fecha!: string;
  /** `inhabil`: la oficina no abre. `posponer`: abre y se puede pagar, pero ese día no se hace corte. */
  @ApiProperty({ enum: TIPOS_DIA })
  tipo!: TipoDia;
  motivo!: string | null;
  /** `false` si es hoy o ya pasó: no se puede quitar. */
  editable!: boolean;
}

/** Un periodo de cobro con su corte. */
export class MesCalendarioDto {
  /** AAAA-MM: el mes en que empieza. */
  periodo!: string;
  /** El día en que vence la mensualidad (el día de inicio del periodo). */
  inicio!: string;
  /** El corte fijo, sin recorrer. */
  corteBase!: string;
  /** El corte vigente: primer día sin servicio. Puede caer en el mes siguiente. Si el calendario aún no aplica a este periodo, es `corteBase`. */
  corte!: string;
  /** Último día para pagar en la oficina antes del corte: ni domingo ni `inhabil` (un `posponer` sí). Si el calendario no está activo, el día anterior al corte. */
  ultimoDiaPago!: string;
  /** Cuántos días se recorrió el corte; 0 si no se movió. */
  recorrido!: number;
  /** `true` si el corte es posterior a hoy: los días que se marquen aún pueden moverlo. */
  editable!: boolean;
}

/** SCRUM-92: el calendario de cobro de la privada activa en un año. */
export class CalendarioDto {
  /** 0 si nunca se ha guardado. Va en `versionVista`. */
  version!: number;
  /** AAAA-MM: primer periodo cuyo corte se recorre. Nulo si no está activo: los días se guardan, pero el corte sigue fijo. */
  aplicaDesde!: string | null;
  /** «Hoy» en la zona de la privada. */
  hoy!: string;
  anio!: number;
  notas!: string | null;
  /** Los días marcados del año, por fecha. */
  dias!: DiaCalendarioDto[];
  /** El periodo de diciembre del año anterior: su corte puede caer en enero. */
  mesAnterior!: MesCalendarioDto;
  /** Los 12 del año. */
  meses!: MesCalendarioDto[];
}

export class CambioDeCorteDto {
  /** AAAA-MM. */
  periodo!: string;
  /** Igual a `corte` si solo cambia el último día para pagar. */
  corteAntes!: string;
  /** El corte que quedaría; va en `cambiosVistos`. */
  corte!: string;
  ultimoDiaPagoAntes!: string;
  ultimoDiaPago!: string;
  /** TAGs (o casas, en cobro por casa) que hoy deben, siguen con servicio y lo perderían en este corte: a quienes les cambia la fecha. */
  cuentas!: number;
}

export class VistaPreviaCalendarioDto {
  version!: number;
  hoy!: string;
  /** Cómo quedaría. */
  aplicaDesde!: string | null;
  /** Los periodos a los que les cambia el corte o el último día para pagar; vacío si ninguno, o si el calendario no está activo ni se activa con esto. */
  cambios!: CambioDeCorteDto[];
  /** La suma de `cambios[].cuentas`. */
  @ApiProperty({ description: 'La suma de `cambios[].cuentas`.' })
  cuentas!: number;
}

export class DiaDeOtraPrivadaDto {
  fecha!: string;
  /** `inhabil`: la oficina no abre. `posponer`: abre y se puede pagar, pero ese día no se hace corte. */
  @ApiProperty({ enum: TIPOS_DIA })
  tipo!: TipoDia;
  motivo!: string | null;
}

/** Los días marcados de otra privada en el año, para llenar el borrador de la activa. */
export class CalendarioDeOtraPrivadaDto {
  privadaId!: string;
  nombre!: string;
  /** Todos los del año, también los que ya pasaron (esos no se pueden agregar). */
  dias!: DiaDeOtraPrivadaDto[];
}
