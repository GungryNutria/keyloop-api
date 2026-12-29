import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsArray, IsBoolean, IsIn, IsISO8601, IsOptional, Matches } from 'class-validator';
import { METODOS_CAJA } from '../../core/metodos-pago';
import { TIPOS_PROMO, type TipoPromo } from '../../core/promos';
import type { MetodoCaja } from '../../core/tipos';

const FECHA = /^\d{4}-\d{2}-\d{2}$/;
const fechaFormato = { context: { mensaje: 'La fecha va como AAAA-MM-DD.' } };
const fechaExiste = { context: { mensaje: 'La fecha no existe.' } };

/** Una promo de la privada activa (specs 024 y 033). Sin fila guardada sale apagada y sin fechas. */
export class PromoDto {
  @ApiProperty({ enum: TIPOS_PROMO })
  tipo!: TipoPromo;
  /** El switch. Con el fin vencido sigue encendido (Q8): la pantalla dice "Terminó el …" con `aplicaHoy` en falso. */
  activa!: boolean;
  /** Primer día en que aplica (AAAA-MM-DD, inclusive); nulo = sin límite. */
  inicio!: string | null;
  /** Último día en que aplica (inclusive); nulo = sin límite. */
  fin!: string | null;
  /**
   * Métodos de pago de caja con los que aplica (al menos uno, en el orden efectivo, tarjeta, transferencia). Sin fila guardada salen
   * los de omisión: `mes_regalo` efectivo y transferencia; `porta_tag_gratis` los tres. El pago en línea nunca lleva promo.
   */
  @ApiProperty({ enum: METODOS_CAJA, isArray: true })
  metodos!: MetodoCaja[];
  /** Si la caja la aplica hoy (`hoy` de la privada): encendida y con hoy dentro de inicio..fin (con alguno de sus `metodos`). */
  aplicaHoy!: boolean;
  /**
   * Spec 033, solo en `porta_tag_gratis`: piezas de porta TAG regaladas en el mes calendario en curso de la privada (zona de la privada),
   * de tickets vigentes: renglones `porta_tag` con precio de tarifa mayor a cero e importe 0. Una anulación las descuenta. `mes_regalo` no lo trae.
   */
  regaladosMes?: number;
}

export class PromosDto {
  /** Hoy en la zona horaria de la privada (AAAA-MM-DD): la fecha con la que se calcula `aplicaHoy`. */
  hoy!: string;
  promos!: PromoDto[];
}

/** Encender, apagar o cambiar las fechas de una promo (`PUT /promos/:tipo`). Las fechas que no vienen (o nulas) quedan sin límite. */
export class GuardarPromoDto {
  @IsBoolean() activa!: boolean;
  @IsOptional() @Matches(FECHA, fechaFormato) @IsISO8601({ strict: true }, fechaExiste)
  inicio?: string | null;
  @IsOptional() @Matches(FECHA, fechaFormato) @IsISO8601({ strict: true }, fechaExiste)
  fin?: string | null;
  /**
   * Métodos de caja con los que aplica: `efectivo`, `tarjeta`, `transferencia`; al menos uno y sin repetir (400 `VALIDACION` en
   * `metodos`). Opcional: si no viene se conservan los guardados (una web anterior no los borra).
   */
  @ApiPropertyOptional({ enum: METODOS_CAJA, isArray: true })
  @IsOptional() @IsArray() @IsIn([...METODOS_CAJA], { each: true })
  metodos?: MetodoCaja[];
}
