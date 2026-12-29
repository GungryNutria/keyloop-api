import type { Config } from '../../comun/config';
import type { ContextoSolicitud } from '../../db/contexto-solicitud';
import type { PagosDb } from '../../db/pagos';
import type { Solicitud, Ticket } from '../../db/entidades';
import type { BitacoraService } from '../bitacora/bitacora.service';
import { AnulacionTickets } from '../cobro/anulacion';
import { SolicitudesService } from './solicitudes.service';

const SESION = { usuarioId: 'u-super', rol: 'supervisor', empresaId: 'e', privadas: ['p1'], privadaActivaId: 'p1' };
const TICKET = { id: 'tk1', folio: '1042', estado: 'vigente', titularId: 't1', cajeroId: null, metodo: 'en_linea' } as unknown as Ticket;
const SOL = { id: 'sol1', ticketId: 'tk1', solicitadaPor: 'u-caja', motivo: 'Pagó dos veces', devolucionCentavos: null } as unknown as Solicitud;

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
  const anulacion = new AnulacionTickets(contexto as unknown as ContextoSolicitud, bitacora as unknown as BitacoraService, pagos as unknown as PagosDb);
  const s = new SolicitudesService(contexto as unknown as ContextoSolicitud, bitacora as unknown as BitacoraService, {} as Config, pagos as unknown as PagosDb, anulacion);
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

/**
 * Spec 025, T-3 (M7; follow-up del tester sobre el PR #105): la devolución por suspensión sobre un cargo SPEI. La base decide la `forma`
 * (trigger por el medio del pago) y la devuelve en `insertarDevolucion`; con `manual` el servicio alerta `DEVOLUCION_MANUAL` por lo aprobado,
 * sin los $6 del cargo por servicio, y lo deja en la bitácora. Con `openpay` (tarjeta), nada de eso: el barrido hace el `/refund`.
 */
describe('devolución por suspensión en línea: la rama manual de SPEI (spec 025, T-3, M7)', () => {
  const SUGERIDO = {
    enLineaCentavos: 18_000,
    desglose: [{ ticketId: 'tk1', metodo: 'en_linea', retenido: false, hasta: '2027-02', subtotalCentavos: 18_000 }],
    porCargo: [{ pagoId: 'pg1', ticketId: 'tk1', sugeridoCentavos: 18_000 }],
  };
  const SUSP = { id: 'sol9', solicitadaPor: 'u-caja', motivo: 'Se muda' } as unknown as Solicitud;
  const devolver = async (forma: 'manual' | 'openpay') => {
    const t = armar(null);
    const roles: string[] = [];
    Object.assign(t.pagos, {
      insertarDevolucion: jest.fn(async () => ({ id: 'dev-1', forma })),
    });
    t.pagos.alertar.mockImplementation(async (_m: unknown, a: { tipo: string }) => (roles.push(a.tipo), true));
    const s = new SolicitudesService(
      { sesion: () => SESION, manager: () => t.m, ejecutarAutorSistema: async (_m: unknown, _c: unknown, fn: () => unknown) => fn() } as unknown as ContextoSolicitud,
      t.bitacora as unknown as BitacoraService, {} as Config, t.pagos as unknown as PagosDb, {} as AnulacionTickets,
    );
    await (s as unknown as { devolverEnLinea(x: Solicitud, p: unknown, monto: number): Promise<void> }).devolverEnLinea(SUSP, SUGERIDO, 18_000);
    return { ...t, roles };
  };

  it('manual (SPEI): alerta DEVOLUCION_MANUAL devolucion:<id> por lo aprobado (18 000, sin los $6) y la bitácora con forma manual', async () => {
    const t = await devolver('manual');
    expect((t.pagos as unknown as { insertarDevolucion: jest.Mock }).insertarDevolucion.mock.calls[0][1]).toMatchObject({ pagoId: 'pg1', ticketId: 'tk1', montoCentavos: 18_000, sugeridoCentavos: 18_000 });
    expect(t.pagos.alertar.mock.calls.map((c) => c[1])).toEqual([{
      empresaId: 'e', privadaId: 'p1', pagoId: 'pg1', tipo: 'DEVOLUCION_MANUAL', variante: 'devolucion:dev-1',
      detalle: { devolucionId: 'dev-1', solicitudId: 'sol9', ticketId: 'tk1', motivo: 'SUSPENSION', aDevolverCentavos: 18_000 },
    }]);
    expect(t.bitacora.registrar).toHaveBeenCalledWith(expect.objectContaining({
      entidad: 'pago', entidadId: 'pg1', accion: 'devolver', usuarioId: 'u-caja', autorizoId: 'u-super',
      despues: expect.objectContaining({ devolucionId: 'dev-1', forma: 'manual', montoCentavos: 18_000 }),
    }));
  });

  it('openpay (tarjeta): sin alerta; la bitácora dice openpay', async () => {
    const t = await devolver('openpay');
    expect(t.pagos.alertar).not.toHaveBeenCalled();
    expect(t.bitacora.registrar).toHaveBeenCalledWith(expect.objectContaining({ despues: expect.objectContaining({ devolucionId: 'dev-1', forma: 'openpay', montoCentavos: 18_000 }) }));
  });
});

describe('suspender con un pago en línea abierto (spec 025): sinPagoEnCurso', () => {
  const armarSusp = (abiertos: { id: string; medio: 'spei' | 'tarjeta' }[]) => {
    const orden: string[] = [];
    const pagos = {
      candadoPrivada: jest.fn(async () => void orden.push('candado')),
      abiertosDeObjetivo: jest.fn(async () => (orden.push('abiertos'), abiertos)),
    };
    const s = new SolicitudesService(
      { sesion: () => SESION, manager: () => ({}) } as unknown as ContextoSolicitud, { registrar: jest.fn() } as unknown as BitacoraService, {} as Config, pagos as unknown as PagosDb, {} as AnulacionTickets,
    );
    const revisar = (objetivo: object, bloquear: boolean) => (s as unknown as { sinPagoEnCurso(o: object, b: boolean): Promise<void> }).sinPagoEnCurso(objetivo, bloquear);
    return { orden, pagos, revisar };
  };
  const codigo = (p: Promise<unknown>) => p.then(() => 'ok', (e: { getStatus?: () => number; getResponse?: () => { codigo: string; mensaje: string } }) => `${e.getStatus?.()} ${e.getResponse?.().codigo} ${e.getResponse?.().mensaje}`);

  it('sin pagos abiertos pasa; con uno, 409 PAGO_EN_CURSO con el sujeto (TAG o casa) y la mención del SPEI', async () => {
    expect(await codigo(armarSusp([]).revisar({ tagId: 't1' }, false))).toBe('ok');
    expect(await codigo(armarSusp([{ id: 'p', medio: 'spei' }]).revisar({ tagId: 't1' }, false))).toMatch(/^409 PAGO_EN_CURSO Ese TAG tiene un pago en línea en curso \(una referencia de transferencia SPEI/);
    expect(await codigo(armarSusp([{ id: 'p', medio: 'tarjeta' }]).revisar({ unidadId: 'u1' }, false))).toMatch(/^409 PAGO_EN_CURSO Esa casa tiene un pago en línea en curso\. Espera/);
  });

  it('al aprobar toma antes el candado de la privada que mira los pagos; al solicitar no lo toma', async () => {
    const aprobar = armarSusp([]);
    await aprobar.revisar({ tagId: 't1' }, true);
    expect(aprobar.orden).toEqual(['candado', 'abiertos']);
    const solicitar = armarSusp([]);
    await solicitar.revisar({ tagId: 't1' }, false);
    expect(solicitar.orden).toEqual(['abiertos']);
  });
});
