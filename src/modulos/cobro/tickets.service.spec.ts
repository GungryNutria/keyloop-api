import type { Config } from '../../comun/config';
import type { ContextoSolicitud } from '../../db/contexto-solicitud';
import { Privada, Ticket, TicketRenglon, Titular } from '../../db/entidades';
import { TicketsService } from './tickets.service';

/** SCRUM-92: sin calendario de cobro (el corte fijo). */
jest.mock('../calendario/calendario', () => ({ calendarioDe: async () => null }));

/**
 * Spec 033 (D-2): dos renglones `porta_tag` empatan por tipo y el orden en que la base los devuelve no está definido. El detalle del
 * ticket pone primero el regalado (precio de tarifa e importe 0), como la vista previa, sea cual sea el orden de las filas.
 */
const renglon = (tipo: string, cantidad: number, importe: number) => ({
  tipo, tagId: null, desdeMes: null, hastaMes: null, mesesCubiertos: null, mesesCobrados: null, vigenteHasta: null, cantidad,
  precioUnitarioCentavos: 3000, importeCentavos: importe, pagadoHastaAnterior: null, unidadId: null,
});

async function detalle(filas: object[]) {
  const ticket = {
    id: 't1', privadaId: 'p1', titularId: 'ti1', cajeroId: null, autorSistema: 'pasarela', anuladoPor: null, anuladoAutorizoPor: null, creadoEn: new Date('2026-12-05T18:00:00Z'),
    descuentoDetalle: null, estado: 'vigente', metodo: 'en_linea',
  };
  const m = {
    findOneBy: async (e: unknown) => (e === Ticket ? ticket : null),
    findOneByOrFail: async (e: unknown) => (e === Titular ? { id: 'ti1', nombre: 'Titular' } : e === Privada ? { zonaHoraria: 'America/Monterrey', mesesGracia: 1, diasAviso: 7, diaInicioPeriodo: 1, diasParaPagar: 0 } : null),
    find: async (e: unknown) => (e === TicketRenglon ? filas : []),
  };
  const contexto = { manager: () => m, privadaActiva: () => 'p1', sesionOpcional: () => undefined };
  const config = { keyloopHoy: '2026-12-05' } as unknown as Config;
  const d = await new TicketsService(contexto as unknown as ContextoSolicitud, config).detalle('t1');
  return d.renglones.map((r) => [r.tipo, r.cantidad, r.importeCentavos, r.cantidadRegalo]);
}

describe('TicketsService.detalle: orden de los porta TAG (spec 033)', () => {
  const gratis = renglon('porta_tag', 2, 0);
  const suelto = renglon('porta_tag', 1, 3000);
  const esperado = [['porta_tag', 2, 0, 2], ['porta_tag', 1, 3000, 0]];

  it('el regalado va primero con las filas en un orden y en el otro', async () => {
    expect(await detalle([gratis, suelto])).toEqual(esperado);
    expect(await detalle([suelto, gratis])).toEqual(esperado);
  });

  it('los extras mantienen su orden: TAG nuevo, reposición y porta TAG, con el regalado antes del suelto', async () => {
    const nuevo = renglon('nuevo_tag', 1, 20000);
    const repo = renglon('reposicion', 1, 15000);
    const r = await detalle([suelto, repo, gratis, nuevo]);
    expect(r.map((x) => [x[0], x[2]])).toEqual([['nuevo_tag', 20000], ['reposicion', 15000], ['porta_tag', 0], ['porta_tag', 3000]]);
  });
});
