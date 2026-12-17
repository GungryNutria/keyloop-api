import { Transform } from 'class-transformer';
import { IsBoolean, IsOptional, IsString, MaxLength } from 'class-validator';

export class ConsultaBusquedaDto {
  @IsString() @MaxLength(100) q!: string;
  /** Incluye titulares dados de baja y TAGs cancelados (REQ-9). */
  @IsOptional()
  @Transform(({ value }) => value === 'true' || value === true)
  @IsBoolean()
  incluirBajas?: boolean;
}

export type TipoResultado = 'titular' | 'tag' | 'vehiculo' | 'unidad' | 'ticket' | 'marbete';

export class ResultadoBusquedaDto {
  tipo!: TipoResultado;
  /** Id de lo encontrado (TAG, vehículo, unidad, ticket, marbete o titular). */
  id!: string;
  titulo!: string;
  /** Qué coincidió: "TAG", "placas", "celular", "nombre", "unidad", "folio" o "marbete". */
  coincide!: string;
  /** Coincidencia exacta de TAG o folio (REQ-38). */
  exacta!: boolean;
  /** El titular que se abre al elegir el resultado (REQ-37); nulo en unidades sin titular. */
  titularId!: string | null;
  titularNombre!: string | null;
  tipoTitular!: string | null;
  domicilio!: string | null;
  numeroDeTags!: number;
  /** TAGs activos en SUSPENDER (fuera de la carga): Suspendidos + Morosos. */
  tagsEnSuspender!: number;
  /** Spec 017 (D-3): de `tagsEnSuspender`, los que llevan 2 cortes o más sin pagar (`suspension` MOROSO). Suspendidos = `tagsEnSuspender − tagsMorosos`. */
  tagsMorosos!: number;
}

export class RespuestaBusquedaDto {
  resultados!: ResultadoBusquedaDto[];
}
