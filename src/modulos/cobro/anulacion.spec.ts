import type { ContextoSolicitud } from '../../db/contexto-solicitud';
import type { PagosDb } from '../../db/pagos';
import type { Ticket } from '../../db/entidades';
import type { BitacoraService } from '../bitacora/bitacora.service';
import { AnulacionTickets, type AnulacionDecidida } from './anulacion';

const SESION = { usuarioId: 'u-caja', rol: 'cajero', empresaId: 'e', privadas: ['p1'], privadaActivaId: 'p1' };
const TICKET = { id: 'tk1', folio: 1042, estado: 'vigente', titularId: 't1', cajeroId: null, metodo: 'en_linea', totalCentavos: 36000, empresaId: 'e' } as unknown as Ticket;

/** Spec 052: el módulo compartido de anular, con un manager falso (sin TAGs ni casa). */
function armar(pago: { id: string; estado: string } | null) {
  const sql: string[] = [];
  const m = {
    query: jest.fn(async (q: string) => {
      sql.push(q);
      return q.includes('modalidad_cobro') ? [{ modalidad_cobro: 'por_tag' }] : [];
    }),
    createQueryBuilder: () => {
      const qb = { setLock: () => qb, where: () => qb, orderBy: () => qb, getOneOrFail: async () => ({ ...TICKET }), getMany: async () => [] };
      return qb;
    },
    find: jest.fn(async () => []),
    findOneBy: jest.fn(async () => null),
    findOneByOrFail: jest.fn(async () => ({ modalidadCobro: 'por_tag' })),
    update: jest.fn(async () => ({})),
    insert: jest.fn(async () => ({})),
  };
  const contexto = { sesion: () => SESION, manager: () => m, ejecutarAutorSistema: jest.fn(async (_m: unknown, _c: unknown, fn: () => unknown) => fn()) };
  const pagos = { paraAnular: jest.fn(async () => pago), pasar: jest.fn(async () => ({})), alertar: jest.fn(async () => true) };
  const bitacora = { registrar: jest.fn(async () => undefined) };
  const a = new AnulacionTickets(contexto as unknown as ContextoSolicitud, bitacora as unknown as BitacoraService, pagos as unknown as PagosDb);
  return { a, m, sql, pagos, bitacora };
}

const SIN_AUTORIZACION: AnulacionDecidida = { motivo: 'Se cobró otro mes', solicitadaPor: 'u-caja', autorizoPor: null, solicitudId: null, devolucion: null, conservaCobro: true, sinAutorizacion: true };

describe('anular sin autorización (spec 052)', () => {
  it('en línea: el cobro se conserva, el pago no vuelve por Openpay y el ticket queda marcado sin quien autorizó', async () => {
    const t = armar({ id: 'pg1', estado: 'aplicado' });
    const b = await t.a.bloquear('tk1', () => new Error('no vigente'));
    await t.a.aplicar(b, { regresos: [], regresoCasa: null }, SIN_AUTORIZACION);
    expect([t.pagos.pasar.mock.calls.length, t.pagos.alertar.mock.calls.length]).toEqual([0, 0]);
    expect(t.m.update).toHaveBeenCalledWith(expect.anything(), { id: 'tk1' }, expect.objectContaining({
      estado: 'anulado', conservaCobro: true, anulacionSinAutorizacion: true, anuladoPor: 'u-caja', anuladoAutorizoPor: null, anuladoMotivo: 'Se cobró otro mes',
    }));
    expect(t.bitacora.registrar).toHaveBeenCalledWith(expect.objectContaining({
      entidad: 'ticket', accion: 'anular', usuarioId: 'u-caja', autorizoId: null, despues: expect.objectContaining({ estado: 'anulado', sinAutorizacion: true }),
    }));
    expect(t.m.insert).not.toHaveBeenCalled(); // sin devolución al anular: lo que sobre sale al cobrar el nuevo
  });

  it('con solicitud sigue como siempre: el pago en línea pasa a por_reembolsar', async () => {
    const t = armar({ id: 'pg1', estado: 'aplicado' });
    const b = await t.a.bloquear('tk1', () => new Error('no vigente'));
    await t.a.aplicar(b, { regresos: [], regresoCasa: null }, { ...SIN_AUTORIZACION, autorizoPor: 'u-super', solicitudId: 'sol1', conservaCobro: false, sinAutorizacion: false });
    expect(t.pagos.pasar).toHaveBeenCalledWith(expect.anything(), 'pg1', 'no_aplica', { motivo: 'TICKET_ANULADO' });
    expect(t.m.update).toHaveBeenCalledWith(expect.anything(), { id: 'tk1' }, expect.objectContaining({ anulacionSinAutorizacion: false, anuladoAutorizoPor: 'u-super' }));
  });

  it('con el cobro: el titular FOR SHARE va después del ticket y antes que los TAGs; sin el cobro no se toma', async () => {
    const con = armar(null);
    await con.a.bloquear('tk1', () => new Error('no vigente'), { tagIds: [] });
    expect(con.sql.some((q) => q.includes('FROM titulares') && q.includes('FOR SHARE'))).toBe(true);
    const sin = armar(null);
    await sin.a.bloquear('tk1', () => new Error('no vigente'));
    expect(sin.sql.some((q) => q.includes('FROM titulares'))).toBe(false);
  });

  it('simular: SAVEPOINT, la función y ROLLBACK TO SAVEPOINT, también si falla', async () => {
    const t = armar(null);
    expect(await t.a.simular(async () => 7)).toBe(7);
    await expect(t.a.simular(async () => Promise.reject(new Error('falló')))).rejects.toThrow('falló');
    expect(t.sql).toEqual([
      'SAVEPOINT anular_y_cobrar', 'ROLLBACK TO SAVEPOINT anular_y_cobrar', 'RELEASE SAVEPOINT anular_y_cobrar',
      'SAVEPOINT anular_y_cobrar', 'ROLLBACK TO SAVEPOINT anular_y_cobrar', 'RELEASE SAVEPOINT anular_y_cobrar',
    ]);
  });
});
