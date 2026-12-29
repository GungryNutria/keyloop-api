import type { EntityManager } from 'typeorm';
import type { Config } from '../../comun/config';
import { ErrorApi } from '../../comun/error-api';
import type { SesionActual } from '../../comun/sesion';
import { ContextoSolicitud } from '../../db/contexto-solicitud';
import type { BitacoraService } from '../bitacora/bitacora.service';
import type { TarifasService } from '../catalogos/catalogos.service';
import type { TitularesService } from '../titulares/titulares.service';
import { CobroService, type TicketACrear } from './cobro.service';
import type { TicketsService } from './tickets.service';
import type { AnulacionTickets } from './anulacion';

/**
 * Spec 020 F2, T-1: `CobroService.crear` firma con `autor()` y, antes de tocar la base, exige que el sistema (la pasarela) cobre solo
 * `en_linea` y solo el borrador congelado, y que la caja nunca cobre `en_linea`. Sin base: el manager falso solo responde el cambio de
 * contexto; si la guarda no corriera, `crear` llegaría a `findOneBy` y tronaría con `LLEGO_A_LA_BASE` (por eso se compara el mensaje).
 */
function armar() {
  // Llegar a la base es pasar la guarda: aquí se detiene con un error propio.
  const findOneBy = jest.fn(async () => {
    throw new Error('LLEGO_A_LA_BASE');
  });
  const m = { query: jest.fn(async (sql: string) => (sql.startsWith('SELECT current_setting') ? [{}] : [])), findOneBy } as unknown as EntityManager;
  const contexto = new ContextoSolicitud();
  const cobro = new CobroService(contexto, {} as BitacoraService, {} as TitularesService, {} as TarifasService, {} as TicketsService, {} as Config, {} as AnulacionTickets);
  const ctx = { empresaId: 'emp-1', privadaId: 'priv-1', autor: 'pasarela' as const };
  const enPasarela = (d: Partial<TicketACrear>) =>
    contexto.ejecutarAutorSistema(m, ctx, () => cobro.crear({ ...BASE, ...d } as TicketACrear, 'en_linea:pago-1'));
  const enCaja = (d: Partial<TicketACrear>) => contexto.ejecutar(m, SESION, () => cobro.crear({ ...BASE, ...d } as TicketACrear, 'caja-1'));
  return { enPasarela, enCaja, findOneBy };
}

const BASE: TicketACrear = { titularId: 'tit-1', renglones: [{ tagId: 'tag-1', esquema: 'mensual', meses: 1 }], metodo: 'en_linea', totalEsperadoCentavos: 9000 };
const SESION = { usuarioId: 'u-1', empresaId: 'emp-1', privadaActivaId: 'priv-1', rol: 'cajero', privadas: ['priv-1'] } as unknown as SesionActual;
const SOLO_BORRADOR = /El sistema solo cobra en línea el borrador congelado/;

describe('CobroService.crear: autor del cobro y método (spec 020 F2, T-1)', () => {
  it.each<[string, Partial<TicketACrear>]>([
    ['(a) método efectivo', { metodo: 'efectivo' }],
    ['(a) método tarjeta', { metodo: 'tarjeta' }],
    ['(b) en_linea con extras', { extras: { portaTag: 1 } }],
    ['(c) en_linea con alta', { alta: { tags: [], vehiculos: [] } }],
    ['(d) en_linea con descuento', { descuento: { alcance: 'total', montoCentavos: 100, motivo: 'x' } }],
    ['(e) en_linea con ajuste', { ajuste: { montoCentavos: 100, motivo: 'x' } }],
    ['(f) en_linea que reactiva un TAG (spec 036: el pago en línea nunca reactiva)', { renglones: [{ tagId: 'tag-1', esquema: 'mensual', meses: 1, reanudar: { motivo: 'x' } }] }],
    ['(g) en_linea que reactiva la casa (spec 036)', { renglones: [], cuotaCasa: { meses: 1, reanudar: { motivo: 'x' } } }],
    ['(h) en_linea que sustituye a un ticket anulado (spec 040)', { sustituyeTicketId: 'tic-1' }],
  ])('el sistema no cobra %s: truena antes de leer la base', async (_, d) => {
    const { enPasarela, findOneBy } = armar();
    await expect(enPasarela(d)).rejects.toThrow(SOLO_BORRADOR);
    expect(findOneBy).not.toHaveBeenCalled();
  });

  it('el borrador congelado en_linea sí pasa la guarda (sigue a la base)', async () => {
    const { enPasarela } = armar();
    await expect(enPasarela({})).rejects.toThrow('LLEGO_A_LA_BASE');
  });

  it('la caja no cobra en_linea: 400 VALIDACION en metodo, antes de leer la base', async () => {
    const { enCaja, findOneBy } = armar();
    const error = (await enCaja({ metodo: 'en_linea' }).catch((x: unknown) => x)) as ErrorApi;
    expect(error).toBeInstanceOf(ErrorApi);
    expect([error.getStatus(), error.getResponse()]).toEqual([400, expect.objectContaining({ codigo: 'VALIDACION', campos: [expect.objectContaining({ campo: 'metodo' })] })]);
    expect(findOneBy).not.toHaveBeenCalled();
  });
});
