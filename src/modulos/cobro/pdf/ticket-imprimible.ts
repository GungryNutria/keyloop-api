import type { TicketDetalleDto } from '../cobro.dto';

export type FormatoTicket = 'carta' | '80mm';

/** La única fuente de datos de los renderizadores del PDF (plan.md §Ticket en PDF). */
export interface TicketImprimible {
  formato: FormatoTicket;
  privada: string;
  /** PNG: en color para `carta`, monocromo para `80mm`; nulo si no hay logo. */
  logo: Buffer | null;
  folio: number | null;
  fecha: string;
  /** Momento del cobro: fija las fechas del PDF para que reimprimir dé exactamente el mismo archivo. */
  creadoEn: Date;
  titular: { nombre: string; domicilio: string | null; telefono: string | null };
  metodo: string;
  referencia: string | null;
  numeroDeTags: number;
  /** Una línea por renglón de cobro y por concepto. */
  lineas: { concepto: string; detalle: string; importe: string }[];
  subtotal: string;
  ajuste: string | null;
  descuento: string | null;
  extras: string | null;
  subtotalSinIva: string;
  iva: string | null;
  ivaTasa: string;
  total: string;
  observaciones: string | null;
  cajero: string;
  agradecimiento: string | null;
  publicidad: string | null;
  anulado: boolean;
}

const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];

/** `$1,500.00` */
export function pesos(centavos: number): string {
  const [e, d] = (centavos / 100).toFixed(2).split('.');
  return `$${e.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${d}`;
}

/** `dic 2026` */
export const mesLargo = (mes: string): string => `${MESES[Number(mes.slice(5, 7)) - 1]} ${mes.slice(0, 4)}`;

/** `5 dic 2026` */
export const fechaCorta = (f: string): string => `${Number(f.slice(8, 10))} ${MESES[Number(f.slice(5, 7)) - 1]} ${f.slice(0, 4)}`;

const NOMBRE_METODO: Record<string, string> = { efectivo: 'Efectivo', tarjeta: 'Tarjeta', transferencia: 'Transferencia' };

export function lineasDeTicket(t: TicketDetalleDto): TicketImprimible['lineas'] {
  return t.renglones.map((r) => {
    const rango = r.desdeMes && r.hastaMes ? (r.desdeMes === r.hastaMes ? mesLargo(r.hastaMes) : `${mesLargo(r.desdeMes)} a ${mesLargo(r.hastaMes)}`) : '';
    switch (r.tipo) {
      case 'mensual':
        return { concepto: `TAG ${r.numero}`, detalle: rango, importe: pesos(r.importeCentavos) };
      case 'anual':
        return { concepto: `TAG ${r.numero}`, detalle: `Anualidad ${rango}`, importe: pesos(r.importeCentavos) };
      case 'ciclo':
        return { concepto: `TAG ${r.numero}`, detalle: `Ciclo escolar hasta ${fechaCorta(r.vigenteHasta as string)}`, importe: pesos(r.importeCentavos) };
      case 'nuevo_tag':
        return { concepto: 'TAG nuevo', detalle: `${r.cantidad} × ${pesos(r.precioUnitarioCentavos)}`, importe: pesos(r.importeCentavos) };
      case 'reposicion':
        return { concepto: `Reposición${r.numero ? ` (TAG ${r.numero})` : ''}`, detalle: `${r.cantidad} × ${pesos(r.precioUnitarioCentavos)}`, importe: pesos(r.importeCentavos) };
      default:
        return { concepto: 'Porta tag', detalle: `${r.cantidad} × ${pesos(r.precioUnitarioCentavos)}`, importe: pesos(r.importeCentavos) };
    }
  });
}

export const nombreMetodo = (m: string): string => NOMBRE_METODO[m] ?? m;
