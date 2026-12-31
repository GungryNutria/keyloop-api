import type { EntityManager } from 'typeorm';
import type { Config } from '../../comun/config';
import type { SesionActual } from '../../comun/sesion';
import type { CuentaVencible } from '../../core/adeudo-vencido';
import { ErrorNegocio } from '../../core/errores';
import type { ContextoCobro, TicketCalculado } from '../../core/ticket';
import { ContextoSolicitud } from '../../db/contexto-solicitud';
import type { Tag, Titular } from '../../db/entidades';
import type { BitacoraService } from '../bitacora/bitacora.service';
import type { TarifasService } from '../catalogos/catalogos.service';
import type { TitularesService } from '../titulares/titulares.service';
import { CobroService } from './cobro.service';
import type { TicketsService } from './tickets.service';
import type { AnulacionTickets } from './anulacion';

/**
 * Spec 026: qué cuentas del titular entran al candado (`vencibles`) y cómo se cruzan con lo que paga el ticket (`candadoVencidos`). Sin
 * base: el manager falso devuelve los TAGs del titular. La regla pura está en `core/adeudo-vencido.spec.ts`; aquí, el armado del servicio.
 */
const SESION = { usuarioId: 'u-1', empresaId: 'emp-1', privadaActivaId: 'priv-1', rol: 'cajero', privadas: ['priv-1'] } as unknown as SesionActual;
// Como F1: hoy 2026-12-05, D = 1, N = 0, gracia 1 (periodo en curso 2026-12; pagado hasta sep ⇒ oct y nov vencidos).
const CTX = { hoy: '2026-12-05', mesesGracia: 1, diasAviso: 7, diaInicio: 1, diasParaPagar: 0, calendario: null } as ContextoCobro;

type Privado = {
  vencibles(titular: Titular, modalidad: string, casa: unknown, ctx: ContextoCobro, deEsteTicket: Set<string>): Promise<CuentaVencible[]>;
  candadoVencidos(calc: TicketCalculado, r: unknown): void;
};

const tag = (id: string, extra: Partial<Tag> = {}): Tag =>
  ({ id, numero: id.toUpperCase(), titularId: 'tit-1', pagadoHasta: '2026-09-01', sinCobro: false, estadoAdmin: 'activo', suspendidoDesde: null, reanudadoPeriodo: null, ...extra }) as Tag;
const TITULAR = { id: 'tit-1', tipo: 'residente', estado: 'activo', unidadId: 'u-a' } as Titular;
const casa = (extra: object = {}) => ({ unidad: { id: 'u-a', clave: 'A-1', pagadoHasta: '2026-09-01', suspendidaDesde: null, reanudadaPeriodo: null, ...extra }, tags: [] });

function armar(tags: Tag[]) {
  const find = jest.fn(async () => tags);
  const m = { query: jest.fn(async () => [{}]), find } as unknown as EntityManager;
  const contexto = new ContextoSolicitud();
  const cobro = new CobroService(contexto, {} as BitacoraService, {} as TitularesService, {} as TarifasService, {} as TicketsService, {} as Config, {} as AnulacionTickets) as unknown as Privado;
  const en = <T>(fn: () => Promise<T>) => contexto.ejecutar(m, SESION, fn);
  return { cobro, en, find };
}

describe('CobroService: cuentas del candado de TAG nuevo (spec 026)', () => {
  it('por TAG: solo los TAGs activos cobrables que no dio de alta este ticket; sin casa', async () => {
    const { cobro, en } = armar([
      tag('vencido'),
      tag('cancelado', { estadoAdmin: 'cancelado' }),
      tag('pendiente', { estadoAdmin: 'pendiente_activar' }),
      tag('sin-cobro', { sinCobro: true }),
      tag('suspendido', { suspendidoDesde: '2026-12-01' }),
      tag('suspension-futura', { suspendidoDesde: '2027-01-01' }),
      tag('nuevo', { pagadoHasta: null }),
    ]);
    const cuentas = await en(() => cobro.vencibles({ ...TITULAR, unidadId: null } as Titular, 'por_tag', null, CTX, new Set(['nuevo'])));
    expect(cuentas.map((c) => [c.tipo, c.id, c.etiqueta, c.estado])).toEqual([
      ['tag', 'vencido', 'VENCIDO', 'SUSPENDER'],
      ['tag', 'suspension-futura', 'SUSPENSION-FUTURA', 'SUSPENDER'],
    ]);
  });

  it('visita programada: sus TAGs no se cobran y ni se leen', async () => {
    const { cobro, en, find } = armar([tag('t1')]);
    expect(await en(() => cobro.vencibles({ ...TITULAR, tipo: 'visita_programada' } as Titular, 'por_tag', null, CTX, new Set()))).toEqual([]);
    expect(find).not.toHaveBeenCalled();
  });

  it('por casa: los TAGs cubiertos no cuentan, la casa sí (salvo suspendida vigente)', async () => {
    const { cobro, en } = armar([tag('cubierto'), tag('sin-cobro', { sinCobro: true })]);
    const cuentas = await en(() => cobro.vencibles(TITULAR, 'por_unidad', casa(), CTX, new Set()));
    expect(cuentas.map((c) => [c.tipo, c.id, c.etiqueta, c.pagadoHasta])).toEqual([['casa', 'u-a', 'A-1', '2026-09-01']]);
    expect(await en(() => cobro.vencibles(TITULAR, 'por_unidad', casa({ suspendidaDesde: '2026-12-01' }), CTX, new Set()))).toEqual([]);
  });

  it('la reanudación vigente (spec 019) entra en el estado: el periodo reanudado es ventana de pago', async () => {
    const pasado = { ...CTX, hoy: '2026-12-12', mesesGracia: 0, diasParaPagar: 10 } as ContextoCobro;
    const { cobro, en } = armar([tag('normal', { pagadoHasta: '2026-11-01' }), tag('reanudado', { pagadoHasta: '2026-11-01', reanudadoPeriodo: '2026-12-01' })]);
    const cuentas = await en(() => cobro.vencibles({ ...TITULAR, unidadId: null } as Titular, 'por_tag', null, pasado, new Set()));
    expect(cuentas.map((c) => [c.id, c.estado])).toEqual([['normal', 'SUSPENDER'], ['reanudado', 'MOROSO']]);
    expect(await en(() => cobro.vencibles(TITULAR, 'por_unidad', casa({ pagadoHasta: '2026-11-01', reanudadaPeriodo: '2026-12-01' }), pasado, new Set())))
      .toEqual([expect.objectContaining({ tipo: 'casa', estado: 'MOROSO' })]);
  });

  describe('candadoVencidos', () => {
    const { cobro } = armar([]);
    const tagCuenta: CuentaVencible = { tipo: 'tag', id: 'tag-1', etiqueta: '10000002', pagadoHasta: '2026-09-01', estado: 'SUSPENDER' };
    const casaCuenta: CuentaVencible = { tipo: 'casa', id: 'u-a', etiqueta: 'A-1', pagadoHasta: '2026-09-01', estado: 'SUSPENDER' };
    const resuelto = (vencibles: CuentaVencible[], altas = 1) => ({ ctx: CTX, altasDeExistente: altas, vencibles });
    const calc = (tags: { tagId: string; hasta: string }[], casaHasta?: { unidadId: string; hasta: string }) =>
      ({
        tags: tags.map((t) => ({ tagId: t.tagId, pagadoHastaAnterior: '2026-09', pagadoHastaNuevo: t.hasta, estadoNuevo: 'MOROSO' })),
        ...(casaHasta ? { casa: { unidadId: casaHasta.unidadId, pagadoHastaAnterior: '2026-09', pagadoHastaNuevo: casaHasta.hasta, estadoNuevo: 'MOROSO' } } : {}),
      }) as unknown as TicketCalculado;
    const codigo = (f: () => void): string | null => {
      try {
        f();
        return null;
      } catch (e) {
        if (e instanceof ErrorNegocio) return e.codigo;
        throw e;
      }
    };

    it('el TAG vencido pagado en el ticket (por su id) libera el alta; pagar otro TAG no', () => {
      expect(codigo(() => cobro.candadoVencidos(calc([{ tagId: 'tag-1', hasta: '2026-11' }]), resuelto([tagCuenta])))).toBeNull();
      expect(codigo(() => cobro.candadoVencidos(calc([{ tagId: 'tag-2', hasta: '2026-11' }]), resuelto([tagCuenta])))).toBe('ADEUDO_VENCIDO');
      expect(codigo(() => cobro.candadoVencidos(calc([{ tagId: 'tag-1', hasta: '2026-10' }]), resuelto([tagCuenta])))).toBe('ADEUDO_VENCIDO');
    });

    it('la casa se cruza con la cuota del ticket, solo si es la misma casa; un TAG con el mismo id que la casa no la paga', () => {
      expect(codigo(() => cobro.candadoVencidos(calc([], { unidadId: 'u-a', hasta: '2026-11' }), resuelto([casaCuenta])))).toBeNull();
      expect(codigo(() => cobro.candadoVencidos(calc([], { unidadId: 'u-b', hasta: '2026-11' }), resuelto([casaCuenta])))).toBe('ADEUDO_VENCIDO');
      expect(codigo(() => cobro.candadoVencidos(calc([{ tagId: 'u-a', hasta: '2026-11' }]), resuelto([casaCuenta])))).toBe('ADEUDO_VENCIDO');
    });

    it('sin altas de un titular existente no aplica', () => {
      expect(codigo(() => cobro.candadoVencidos(calc([]), resuelto([tagCuenta, casaCuenta], 0)))).toBeNull();
    });
  });
});
