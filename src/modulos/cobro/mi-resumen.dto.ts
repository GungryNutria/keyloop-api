import type { Metodo } from '../../core/tipos';

export class MetodoMiResumenDto {
  /** Uno de caja: un pago en línea no tiene cajero. */
  metodo!: Metodo;
  tickets!: number;
  /** Lo que entró con ellos (spec 043), sin restar devoluciones. */
  entroCentavos!: number;
}

/** Los tickets que cobró quien consulta: los mismos que le lista `GET /tickets` en esas fechas. */
export class MisTicketsDto {
  /** Todos, también los anulados y las entregas en $0: la `cantidad` de `GET /tickets`. Es la suma de `metodos` y `sinCobro`. */
  tickets!: number;
  /** El `totalCentavos` de `GET /tickets`: las devoluciones no se restan. */
  entroCentavos!: number;
  /** Solo los métodos con tickets, siempre en el mismo orden. */
  metodos!: MetodoMiResumenDto[];
  /** Los que no cuentan como dinero: las entregas en $0 y los anulados que no conservan su cobro. */
  sinCobro!: number;
}

export class DiaRitmoDto {
  /** AAAA-MM-DD, en la zona de la privada. */
  fecha!: string;
  atenciones!: number;
}

/** Atenciones: anular y cobrar de nuevo cuenta una sola vez, el día del ticket original. Una entrega en $0 también es una atención. */
export class MiRitmoDto {
  /** Las de hoy, que no entran en el promedio. */
  hoy!: number;
  /** Los días con al menos una atención en los 30 anteriores a hoy, del más antiguo al más reciente. */
  dias!: DiaRitmoDto[];
  /** Atenciones por día con actividad, redondeado; nulo con menos de 5 días. */
  promedio!: number | null;
  /** Cuántos días con actividad hay en `dias`, también cuando todavía no hay promedio. */
  diasDelPromedio!: number;
}

export class MiResumenDto {
  hoy!: MisTicketsDto;
  /** El mes calendario de hoy. */
  mes!: MisTicketsDto;
  ritmo!: MiRitmoDto;
}
