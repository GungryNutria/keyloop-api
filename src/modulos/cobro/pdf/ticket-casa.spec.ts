import type { RenglonVistaDto } from '../cobro.dto';
import { armarTicket, EntradaTicket } from './ticket-imprimible';

/** Spec 008 (R-8, P-17): el ticket de la cuota de la casa lleva "N cuotas de la casa <clave>", la cuadrícula y solo los plásticos vendidos. */
const cuota = (desde: string, hasta: string, meses: number): RenglonVistaDto => ({
  tipo: 'cuota_unidad', tagId: null, numero: null, sinNumero: false, desdeMes: desde, hastaMes: hasta, mesesCubiertos: meses, mesesCobrados: meses, mesesRegalo: 0, cantidadRegalo: 0, vigenteHasta: null,
  cantidad: 1, precioUnitarioCentavos: 25000, importeCentavos: 25000 * meses, unidadId: 'u', unidadClave: 'UNO-B-204',
});
const nuevoTag = (cantidad: number): RenglonVistaDto => ({
  tipo: 'nuevo_tag', tagId: null, numero: null, sinNumero: false, desdeMes: null, hastaMes: null, mesesCubiertos: null, mesesCobrados: null, mesesRegalo: 0, cantidadRegalo: 0, vigenteHasta: null,
  cantidad, precioUnitarioCentavos: 20000, importeCentavos: 20000 * cantidad,
});

const base: EntradaTicket = {
  formato: '80mm', privada: 'Demo Norte', logo: null, folio: 40251, fecha: '6 dic 2026 11:05', creadoEn: new Date('2026-12-06T17:05:00Z'), anulado: null,
  titular: { tipo: 'residente', nombre: 'Ana Prueba', razonSocial: null, escuela: null, alumno: null, celular: null },
  domicilio: { calle: 'Calle Uno', edificio: 'B', interior: '204' }, fiscal: null, metodo: 'efectivo', referencia: null,
  renglones: [cuota('2026-09', '2026-12', 4)],
  reemplazos: new Map(), creados: [], vehiculos: new Map(), ciclo: null,
  ajusteCentavos: 0, descuentoCentavos: 0, baseIvaCentavos: 100000, ivaBp: 1600, ivaCentavos: 0, totalCentavos: 100000, observaciones: null, cajero: 'caja.norte',
  agradecimiento: null, emergencia: null, publicidad: null, diaInicio: 1,
};
const marcados = (t: ReturnType<typeof armarTicket>) => (t.periodo?.marcados ?? []).flatMap((m, i) => (m ? [i + 1] : []));

describe('armarTicket: cuota de la casa (spec 008, P-17)', () => {
  it('4 cuotas de sep a dic: cuadrícula de la casa, sin TAGs ni cubre (día 1)', () => {
    const t = armarTicket(base);
    expect([t.periodo?.texto, marcados(t), t.cubre, t.numeroDeTags, t.tarjetas]).toEqual(['sep a dic 2026', [9, 10, 11, 12], null, 0, []]);
    expect(t.importes).toEqual([{ etiqueta: '4 cuotas de la casa UNO-B-204', valor: '$1,000.00' }]);
  });

  it('una cuota y dos plásticos: "1 cuota de la casa", "TAG nuevo x2" y solo los TAGs vendidos en el ticket', () => {
    const t = armarTicket({ ...base, renglones: [cuota('2026-12', '2026-12', 1), nuevoTag(2)], creados: ['10000071', '10000072'], totalCentavos: 65000 });
    expect(t.importes).toEqual([{ etiqueta: '1 cuota de la casa UNO-B-204', valor: '$250.00' }, { etiqueta: 'TAG nuevo x2', valor: '$400.00' }]);
    expect([t.periodo?.texto, t.tarjetas, t.numeroDeTags]).toEqual(['dic 2026', ['10000071', '10000072'], 2]);
  });

  it('día de inicio 15: "Cubre del 15/09/2026 al 15/01/2027"', () => {
    expect(armarTicket({ ...base, diaInicio: 15 }).cubre).toBe('Cubre del 15/09/2026 al 15/01/2027');
  });

  it('solo plásticos (casa al corriente): sin cuadrícula, sin línea de cuota', () => {
    const t = armarTicket({ ...base, renglones: [nuevoTag(1)], creados: ['10000071'], totalCentavos: 20000 });
    expect([t.periodo, t.importes, t.tarjetas]).toEqual([null, [{ etiqueta: 'TAG nuevo', valor: '$200.00' }], ['10000071']]);
  });

  it('más de 12 cuotas: sin cuadrícula; sin clave guardada, la etiqueta queda genérica', () => {
    const sinClave = { ...cuota('2026-01', '2027-01', 13), unidadClave: undefined };
    const t = armarTicket({ ...base, renglones: [sinClave] });
    expect([t.periodo, t.importes[0].etiqueta]).toEqual([null, '13 cuotas de la casa']);
  });
});
