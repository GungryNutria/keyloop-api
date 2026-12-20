import type { Config } from '../../comun/config';
import type { ContextoSolicitud } from '../../db/contexto-solicitud';
import type { PagosDb } from '../../db/pagos';
import type { Solicitud, Ticket } from '../../db/entidades';
import type { BitacoraService } from '../bitacora/bitacora.service';
import { SolicitudesService } from './solicitudes.service';

const SESION = { usuarioId: 'u-super', rol: 'supervisor', empresaId: 'e', privadas: ['p1'], privadaActivaId: 'p1' };
const TICKET = { id: 'tk1', folio: '1042', estado: 'vigente', titularId: 't1', cajeroId: null } as unknown as Ticket;
const SOL = { id: 'sol1', ticketId: 'tk1', solicitadaPor: 'u-caja', motivo: 'Pagó dos veces' } as unknown as Solicitud;

/**
 * Spec 020 F2, T-4 (Q4; mutante 2 del tester sobre el PR #95): anular un ticket «En línea» pasa su pago a `por_reembolsar`
 * (`no_aplica`, `TICKET_ANULADO`) con el rol `pasarela`, sin depender solo del e2e. Un ticket de caja (sin TAGs ni casa) con un manager falso.
 */
function armar(pago: { id: string; estado: string; totalCentavos: number; cargoId: string | null } | null) {
  const orden: string[] = [];
  let rol: string | null = null;
  const m = {
    query: jest.fn(async (sql: string) => {
      orden.push(sql.includes('FOR SHARE') ? 'privada' : 'query');
      return sql.includes('modalidad_cobro') ? [{ modalidad_cobro: 'por_tag' }] : [];
    }),
    createQueryBuilder: () => {
      const qb = { setLock: () => qb, where: () => qb, getOneOrFail: async () => ({ ...TICKET }), getMany: async () => [] };
      return qb;
    },
    find: jest.fn(async () => []),
    findOneBy: jest.fn(async () => null),
    findOneByOrFail: jest.fn(async () => ({ modalidadCobro: 'por_tag' })),
    update: jest.fn(async () => ({})),
  };
  const contexto = {
    sesion: () => SESION,
    manager: () => m,
    ejecutarAutorSistema: jest.fn(async (_m: unknown, ctx: { autor: string }, fn: () => unknown) => {
      rol = ctx.autor;
      try {
        return await fn();
      } finally {
        rol = null;
      }
    }),
  };
  const pagos = {
    paraAnular: jest.fn(async () => {
      orden.push(`paraAnular:${rol}`);
      return pago;
    }),
    pasar: jest.fn(async (_m: unknown, id: string, evento: string, cambios: object) => void orden.push(`pasar:${rol}:${id}:${evento}:${JSON.stringify(cambios)}`)),
    alertar: jest.fn(async (_m: unknown, a: { tipo: string }) => {
      orden.push(`alertar:${rol}:${a.tipo}`);
      return true;
    }),
  };
  const bitacora = { registrar: jest.fn(async () => undefined) };
  const s = new SolicitudesService(contexto as unknown as ContextoSolicitud, bitacora as unknown as BitacoraService, {} as Config, pagos as unknown as PagosDb);
  return { anular: () => (s as unknown as { anular(x: Solicitud): Promise<void> }).anular(SOL), orden, pagos, bitacora, m };
}

describe('anular un ticket con pago en línea (spec 020 F2, T-4, Q4)', () => {
  it('aplicado: el pago pasa a por_reembolsar (no_aplica, TICKET_ANULADO) con alerta, como pasarela; el pago se toma antes que la privada', async () => {
    const t = armar({ id: 'pg1', estado: 'aplicado', totalCentavos: 36000, cargoId: 'tr1' });
    await t.anular();
    expect(t.orden.filter((x) => !x.startsWith('query'))).toEqual([
      'paraAnular:pasarela', 'privada', 'pasar:pasarela:pg1:no_aplica:{"motivo":"TICKET_ANULADO"}', 'alertar:pasarela:TICKET_ANULADO',
    ]);
    expect(t.pagos.alertar.mock.calls[0][1]).toEqual({
      empresaId: 'e', privadaId: 'p1', pagoId: 'pg1', tipo: 'TICKET_ANULADO', detalle: { ticketId: 'tk1', folio: 1042, solicitudId: 'sol1', totalCentavos: 36000 },
    });
    expect(t.bitacora.registrar).toHaveBeenCalledWith(expect.objectContaining({
      entidad: 'pago', entidadId: 'pg1', accion: 'no_aplica', usuarioId: 'u-caja', autorizoId: 'u-super', motivo: 'Pagó dos veces',
      despues: expect.objectContaining({ estado: 'por_reembolsar', motivo: 'TICKET_ANULADO', ticketId: 'tk1' }),
    }));
    // El ticket se anula igual que uno de caja.
    expect(t.m.update).toHaveBeenCalledWith(expect.anything(), { id: 'tk1' }, expect.objectContaining({ estado: 'anulado' }));
  });

  it('sin pago en línea, o con el pago ya por reembolsar o reembolsado: se anula el ticket y el pago no se toca', async () => {
    for (const pago of [null, { id: 'pg1', estado: 'por_reembolsar', totalCentavos: 36000, cargoId: 'tr1' }, { id: 'pg1', estado: 'reembolsado', totalCentavos: 36000, cargoId: 'tr1' }]) {
      const t = armar(pago);
      await t.anular();
      expect([pago?.estado ?? null, t.pagos.pasar.mock.calls.length, t.pagos.alertar.mock.calls.length]).toEqual([pago?.estado ?? null, 0, 0]);
      expect(t.bitacora.registrar.mock.calls.some((c: unknown[]) => (c[0] as { entidad: string }).entidad === 'pago')).toBe(false);
      expect(t.m.update).toHaveBeenCalledWith(expect.anything(), { id: 'tk1' }, expect.objectContaining({ estado: 'anulado' }));
    }
  });
});
