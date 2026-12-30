import { IsOptional, Matches } from 'class-validator';
import { PersonaDto } from '../solicitudes/solicitudes.dto';
import { FormaDePagoPeriodoDto, TablaResultadosDto } from './reportes.dto';

/** Contrato de los reportes de Mes y Año (spec 054). El dinero va en centavos y se calcula en vivo, igual que en el reporte de Día. */

export class ConsultaReporteMesDto {
  /** Mes calendario (AAAA-MM); por omisión, el mes en curso en la zona de la privada. Un mes futuro da 422 `FECHA_FUTURA`. */
  @IsOptional()
  @Matches(/^[1-9]\d{3}-(0[1-9]|1[0-2])$/, { context: { mensaje: 'El mes va como AAAA-MM.' } })
  mes?: string;
}

export class ConsultaReporteAnioDto {
  /** Año calendario (AAAA); por omisión, el año en curso en la zona de la privada. Un año futuro da 422 `FECHA_FUTURA`. */
  @IsOptional()
  @Matches(/^[1-9]\d{3}$/, { context: { mensaje: 'El año va como AAAA.' } })
  anio?: string;
}

/** Un día (en Mes) o un mes (en Año). La suma de las filas es el total del periodo. */
export class FilaPeriodoDto {
  /** AAAA-MM-DD en Mes, AAAA-MM en Año. */
  clave!: string;
  efectivoCentavos!: number;
  tarjetaCentavos!: number;
  transferenciaCentavos!: number;
  enLineaCentavos!: number;
  /** Suma de los cuatro métodos. */
  cobradoCentavos!: number;
  /** Gastos registrados (sin cancelados), en positivo. */
  gastosCentavos!: number;
  /** Lo devuelto (efectivo, transferencia y en línea) el día en que se entregó, en positivo. */
  devolucionesCentavos!: number;
  /** Cobrado − gastos − devoluciones. */
  netoCentavos!: number;
  /** Tickets cobrados, con el mismo conteo que la productividad de Día (sin las entregas en $0). «Anular y cobrar de nuevo» cuenta como 2. */
  tickets!: number;
  /** Días de la fila con su corte cerrado: 0 o 1 en Mes. */
  cortes!: number;
  /** Días de la fila sin cerrar (la regla de `CortesPeriodoDto.diasSinCerrar`): 0 o 1 en Mes. Su suma es la del periodo. */
  diasSinCerrar!: number;
}

/**
 * Lo que sale de los cortes cerrados del periodo; nunca se suma con las cifras en vivo. `retiroCentavos`, `faltantesCentavos` y
 * `sobrantesCentavos` son nulos si no hay ningún día cerrado (no se sabe, que no es lo mismo que $0).
 */
export class CortesPeriodoDto {
  diasCerrados!: number;
  /**
   * Días anteriores a hoy y posteriores al primer cierre de la privada (o desde que se configuró su caja; SCRUM-82), sin corte y con movimiento de efectivo en la caja (cobros, gastos o
   * devoluciones en efectivo): los mismos que arrastra el corte. 0 si la privada nunca ha cerrado ni configurado su caja. Hoy no cuenta: está en curso. Uno anterior al
   * último cierre ya no se puede cerrar.
   */
  diasSinCerrar!: number;
  /** Retiros para corte. */
  retiroCentavos!: number | null;
  /** Suma de lo que faltó, en positivo. Va aparte de los sobrantes: sumados se cancelarían. */
  faltantesCentavos!: number | null;
  /** Suma de lo que sobró, en positivo. */
  sobrantesCentavos!: number | null;
  /** Días cerrados cuyo efectivo cobrado, gastos o devoluciones en efectivo ya no son los que guardó su corte. */
  diasConCambios!: number;
  /** En los días cerrados: el neto en efectivo en vivo menos el que guardó el corte, con signo (la suma del efecto posterior de cada Día). */
  efectoPosteriorCentavos!: number;
  /** Spec 057: cortes del periodo con al menos una corrección. */
  cortesCorregidos!: number;
  /** Spec 057: lo que faltó y lo que sobró con las cifras de cuando se cerró; iguales a las de arriba si ninguna corrección las cambió. */
  faltantesAlCerrarCentavos!: number | null;
  sobrantesAlCerrarCentavos!: number | null;
  /** Spec 057: el primer corte del periodo cambió por corregir uno anterior al periodo, que no está en `cortesCorregidos`. */
  cambioDesdeAntes!: boolean;
}

/** `GET /reportes/mes` y `GET /reportes/anio` (spec 054). Un periodo sin movimientos responde 200 con ceros. */
export class ReportePeriodoDto {
  tipo!: 'mes' | 'anio';
  /** AAAA-MM en Mes, AAAA en Año. */
  periodo!: string;
  /** Primer día del periodo (AAAA-MM-DD). */
  desde!: string;
  /** Último día incluido (AAAA-MM-DD): el fin del periodo, u hoy si está en curso. */
  hasta!: string;
  /** Hoy en la zona de la privada. */
  hoy!: string;
  /** El periodo incluye hoy: sus cifras todavía cambian. */
  enCurso!: boolean;
  privada!: PersonaDto;
  empresa!: string;
  zonaHoraria!: string;
  /** Fecha local del primer ticket o gasto de la privada; nula si no hay ninguno. Antes de ella las filas van en cero porque no hay datos. */
  datosDesde!: string | null;
  /** Filas de `resultados` y de `formaDePago`: métodos activos más los que tienen cobros en el periodo (y efectivo si hay gastos). */
  metodos!: ('efectivo' | 'tarjeta' | 'transferencia' | 'en_linea')[];
  /** La misma tabla que MTD o YTD de Día; `reembolsos`, `cargoServicio` e `ivaIncluido` solo vienen si los hubo en el periodo. */
  resultados!: TablaResultadosDto;
  formaDePago!: FormaDePagoPeriodoDto;
  /** Suma de `filas[].tickets`. */
  tickets!: number;
  cortes!: CortesPeriodoDto;
  /** Ascendente y sin huecos de `desde` a `hasta`: un día por fila en Mes, un mes en Año (también los que van en cero). */
  filas!: FilaPeriodoDto[];
}
