import { FindOperator } from 'typeorm';
import type { Config } from '../../comun/config';
import type { ContextoSolicitud } from '../../db/contexto-solicitud';
import type { CobroService } from '../cobro/cobro.service';
import type { PdfService } from '../cobro/pdf/pdf.service';
import type { PagosDb } from '../../db/pagos';
import { ResidentePagosService } from './residente-pagos.service';

/** SCRUM-92: sin calendario de cobro (el corte fijo). */
jest.mock('../calendario/calendario', () => ({ calendarioDe: async () => null }));

// Sin el cobro ni pdfkit (ESM) reales: solo importa lo que el servicio les pide.
jest.mock('../cobro/cobro.service', () => ({ CobroService: class {} }));
jest.mock('../cobro/pdf/pdf.service', () => ({ PdfService: class {} }));

const TITULAR = { id: 'tit-1', empresaId: 'emp-1', privadaId: 'priv-1', unidadId: null };
/** Privada con efectivo inactivo: el método de omisión es transferencia. */
const PRIVADA = { id: 'priv-1', zonaHoraria: 'America/Mexico_City', mesesGracia: 0, diasAviso: 5, diaInicioPeriodo: 15, diasParaPagar: 10, metodoPagoOmision: 'transferencia', metodosPagoActivos: ['transferencia'] };

function armar() {
  const m = {
    findOneBy: jest.fn(async () => TITULAR),
    findOneByOrFail: jest.fn(async () => PRIVADA),
    find: jest.fn(async () => []),
    findAndCount: jest.fn(),
  };
  const contexto = {
    manager: () => m,
    sesionResidente: () => ({ titular: { id: TITULAR.id } }),
    ejecutarSistema: jest.fn((_m: unknown, _ctx: unknown, fn: () => Promise<unknown>) => fn()),
  };
  const cobro = {
    propuesta: jest.fn(async () => ({
      titularId: TITULAR.id,
      avisos: [], renglones: [{ tagId: 'tag-1', esquema: 'mensual', desdeMes: '2026-12', meses: 1, estadoActual: 'SUSPENDER' }],
      cuotaCasa: null,
    })),
    vistaPrevia: jest.fn(async () => ({
      renglones: [{ tipo: 'mensual', tagId: 'tag-1', numero: '10000001', desdeMes: '2026-12', hastaMes: '2026-12', mesesCobrados: 1, precioUnitarioCentavos: 9000, importeCentavos: 9000 }],
      subtotalCentavos: 9000, ivaCentavos: 0, totalCentavos: 9000,
    })),
  };
  const pdfs = { pdf: jest.fn(async () => ({ datos: Buffer.from('%PDF'), folio: 1 })) };
  const config = { keyloopHoy: '2026-12-28' } as unknown as Config;
  const pagosDb = { mediosDeTickets: jest.fn(async (_m: unknown, ids: readonly string[]) => new Map<string, 'tarjeta' | 'spei'>(ids.filter((id) => id === 't-spei').map((id) => [id, 'spei']))) };
  const s = new ResidentePagosService(contexto as unknown as ContextoSolicitud, cobro as unknown as CobroService, pdfs as unknown as PdfService, pagosDb as unknown as PagosDb, config);
  return { s, m, contexto, cobro, pdfs, pagosDb };
}

describe('ResidentePagosService (spec 020, F1)', () => {
  it('adeudo: la vista previa usa el método de omisión de la privada (efectivo inactivo) y corre en el contexto de sistema', async () => {
    const { s, cobro, contexto } = armar();
    const r = await s.adeudo();
    expect(cobro.vistaPrevia).toHaveBeenCalledWith(expect.objectContaining({ metodo: 'transferencia' }));
    expect(contexto.ejecutarSistema).toHaveBeenCalledWith(expect.anything(), { empresaId: 'emp-1', privadaId: 'priv-1' }, expect.any(Function));
    expect(r.conceptos).toEqual([expect.objectContaining({ tagId: 'tag-1', estadoCobranza: 'SUSPENDER', ultimoDiaPago: null })]);
    expect(r.totalCentavos).toBe(9000);
  });

  it('tickets: solo pide vigentes y anulados (nunca `descartado` ni `en_espera`) y no expone el cajero', async () => {
    const { s, m } = armar();
    const fila = { id: 't-1', folio: 7, estado: 'vigente', creadoEn: new Date('2026-12-20T17:00:00Z'), metodo: 'efectivo', totalCentavos: 9000, cajeroId: 'u-caja', cajero: { nombre: 'caja.norte' } };
    m.findAndCount.mockResolvedValue([[fila], 1]);
    const r = await s.tickets({ pagina: 2, tamano: 5 });
    const [, opciones] = m.findAndCount.mock.calls[0] as unknown as [unknown, { where: { titularId: string; estado: FindOperator<string[]> }; skip: number; take: number }];
    expect(opciones.where.titularId).toBe(TITULAR.id);
    expect(opciones.where.estado.type).toBe('in');
    expect([...opciones.where.estado.value].sort()).toEqual(['anulado', 'vigente']);
    expect([opciones.skip, opciones.take]).toEqual([5, 5]);
    expect(r.items).toEqual([{ id: 't-1', folio: 7, estado: 'vigente', fecha: '2026-12-20T17:00:00.000Z', metodo: 'efectivo', totalCentavos: 9000, medio: null }]);
    expect(JSON.stringify(r)).not.toMatch(/cajero|caja\.norte/);
  });

  it('tickets: `medio` sale del pago en línea que generó el ticket (spei) y es nulo en los de la caja (spec 025, TicketDto.medio)', async () => {
    const { s, m, pagosDb } = armar();
    const base = { estado: 'vigente', creadoEn: new Date('2026-12-20T17:00:00Z'), totalCentavos: 9000, cargoServicioCentavos: 0 };
    m.findAndCount.mockResolvedValue([[{ ...base, id: 't-spei', folio: 8, metodo: 'en_linea', cargoServicioCentavos: 600 }, { ...base, id: 't-caja', folio: 7, metodo: 'efectivo' }], 2]);
    const r = await s.tickets({});
    expect(pagosDb.mediosDeTickets).toHaveBeenCalledWith(m, ['t-spei', 't-caja']);
    expect(r.items.map((i) => [i.id, i.metodo, i.medio])).toEqual([['t-spei', 'en_linea', 'spei'], ['t-caja', 'efectivo', null]]);
  });

  it('pdf: un descartado responde 404 sin generar nada; uno propio pide la variante del residente', async () => {
    const { s, m, pdfs } = armar();
    m.findOneBy.mockResolvedValueOnce({ id: 't-2', estado: 'descartado', empresaId: 'emp-1', privadaId: 'priv-1' } as never);
    await expect(s.pdf('t-2', '80mm')).rejects.toMatchObject({ status: 404 });
    expect(pdfs.pdf).not.toHaveBeenCalled();
    m.findOneBy.mockResolvedValueOnce({ id: 't-3', estado: 'anulado', empresaId: 'emp-1', privadaId: 'priv-1' } as never);
    await s.pdf('t-3', 'carta');
    expect(pdfs.pdf).toHaveBeenCalledWith('t-3', 'carta', 'residente');
  });
});
