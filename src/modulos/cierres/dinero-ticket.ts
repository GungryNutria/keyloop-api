import type { Ticket } from '../../db/entidades';

/**
 * Qué dinero cuenta un ticket en un día (spec 043), igual en el corte (011), en el reporte (012) y en la lista de tickets:
 * - cuenta el día en que se cobró si está vigente o si se anuló conservando su cobro (`conserva_cobro`): la devolución sale aparte, el día en
 *   que se entrega. Un anulado de antes de la 043 o un pago en línea anulado no cuenta, como siempre;
 * - cuenta lo que ENTRÓ: el total menos el saldo que venía del ticket anulado al que sustituye, que ya contó en su día.
 * `t` es el alias de `tickets` con su punto (`'t.'`), o vacío.
 */
export const CUENTA = (t = ''): string => `(${t}estado = 'vigente' OR ${t}conserva_cobro)`;
export const ENTRO = (t = ''): string => `(${t}total_centavos - ${t}saldo_aplicado_centavos)`;
/** `CUENTA` y `ENTRO` de una fila ya leída: lo que entró, o 0 si el ticket no cuenta. */
export const entroDe = (t: Pick<Ticket, 'estado' | 'conservaCobro' | 'totalCentavos' | 'saldoAplicadoCentavos'>): number =>
  t.estado === 'vigente' || t.conservaCobro ? t.totalCentavos - t.saldoAplicadoCentavos : 0;
