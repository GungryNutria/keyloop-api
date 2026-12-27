import type { Centavos } from './dinero';
import { sinCobroDeTipo, type Tarifa } from './precios';
import type { TipoTitular } from './tipos';

/**
 * Ticket de entrega (spec 042): a quien no paga mensualidad (visita programada, o personal especial con precio $0) se le entrega el TAG con un
 * ticket que puede valer $0. Lo decide siempre el servidor por el tipo del titular; el cliente nunca pide «gratis», solo qué se cobra.
 */
export type EntregaTipo = 'personal_especial' | 'visita_programada';

/** El tipo que se congela en `tickets.entrega_tipo`; nulo si el titular paga mensualidad. */
export function entregaDe(tipo: TipoTitular, tarifa: Pick<Tarifa, 'mensualPersonalEspecial'> | null): EntregaTipo | null {
  return sinCobroDeTipo(tipo, tarifa) ? (tipo as EntregaTipo) : null;
}

const NOMBRE: Record<EntregaTipo, string> = { personal_especial: 'Personal especial', visita_programada: 'Visita programada' };

/** La leyenda del ticket, en pantalla y en el impreso. */
export const leyendaEntrega = (tipo: EntregaTipo, totalCentavos: Centavos): string => `${NOMBRE[tipo]}, ${totalCentavos === 0 ? 'sin cobro' : 'sin mensualidad'}`;
