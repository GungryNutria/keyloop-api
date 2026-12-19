import type { PropuestaDto, PropuestaRenglonDto } from '../cobro/cobro.dto';
import { borradorAPagar, borradorDelAviso } from './monto';

const renglon = (tagId: string, estadoActual: string, desdeMes: string | null, meses = 1): PropuestaRenglonDto =>
  ({ tagId, numero: tagId, estadoActual, suspensionActual: null, esquema: 'mensual', desdeMes, meses, vigenteHastaSugerida: null, rango: null, anualidad: null }) as unknown as PropuestaRenglonDto;
const casa = (estadoActual: string, desdeMes = '2027-01', meses = 1): NonNullable<PropuestaDto['cuotaCasa']> => ({
  unidadId: 'u-1', clave: 'UNO-A-101', pagadoHasta: '2026-12', estadoActual, suspensionActual: null, desdeMes, meses, precioUnitarioCentavos: 30000, tagsCubiertos: [],
});
const propuesta = (renglones: PropuestaRenglonDto[], cuotaCasa?: PropuestaDto['cuotaCasa']): PropuestaDto => ({ titularId: 'tit', nombre: 'María', renglones, avisos: [], ...(cuotaCasa ? { cuotaCasa } : {}) });

/** Spec 022 (H1): el monto del aviso y el de "ver lo que debo" salen del mismo módulo. */
describe('borradorAPagar (Q3)', () => {
  it('si debe: todo el adeudo (TAGs y casa)', () => {
    const r = borradorAPagar(propuesta([renglon('g1', 'MOROSO', '2026-11', 2), renglon('g2', 'OK', '2027-01')], casa('SUSPENDER', '2026-10', 3)), 'efectivo');
    expect(r).toEqual({ debe: true, borrador: { titularId: 'tit', renglones: [{ tagId: 'g1', esquema: 'mensual', desde: '2026-11', meses: 2 }], cuotaCasa: { desde: '2026-10', meses: 3 }, metodo: 'efectivo' } });
  });

  it('al corriente: la mensualidad que vence de cada TAG y de la casa', () => {
    expect(borradorAPagar(propuesta([renglon('g1', 'AVISAR', '2027-01'), renglon('g2', 'OK', '2027-02')], casa('OK')), 'tarjeta')).toEqual({
      debe: false,
      borrador: { titularId: 'tit', renglones: [{ tagId: 'g1', esquema: 'mensual', desde: '2027-01', meses: 1 }, { tagId: 'g2', esquema: 'mensual', desde: '2027-02', meses: 1 }], cuotaCasa: { desde: '2027-01', meses: 1 }, metodo: 'tarjeta' },
    });
  });

  it('sin nada que cobrar: nulo', () => {
    expect(borradorAPagar(propuesta([renglon('g1', 'OK', null)]), 'efectivo')).toBeNull();
  });
});

describe('borradorDelAviso (el de la 021, sin cambios)', () => {
  it('aviso 1 de casa: la mensualidad del periodo que vence; aviso 2 de casa: lo que debe', () => {
    expect(borradorDelAviso(propuesta([], casa('AVISAR')), { tipo: 'vence', periodo: '2027-01', unidadId: 'u-1' }, 'efectivo')).toMatchObject({ cuotaCasa: { desde: '2027-01', meses: 1 }, renglones: [] });
    expect(borradorDelAviso(propuesta([], casa('MOROSO', '2026-12', 1)), { tipo: 'plazo', periodo: '2026-12', unidadId: 'u-1' }, 'efectivo')).toMatchObject({ cuotaCasa: { desde: '2026-12', meses: 1 } });
    expect(borradorDelAviso(propuesta([], casa('OK')), { tipo: 'vence', periodo: '2027-01', unidadId: 'otra' }, 'efectivo')).toBeNull();
  });
  it('aviso por TAG: aviso 1 solo los TAGs de ese periodo; aviso 2 sin la casa', () => {
    const p = propuesta([renglon('g1', 'AVISAR', '2027-01'), renglon('g2', 'OK', '2027-02'), renglon('g3', 'MOROSO', '2026-12')], casa('MOROSO'));
    expect(borradorDelAviso(p, { tipo: 'vence', periodo: '2027-01', unidadId: null }, 'efectivo')?.renglones).toEqual([{ tagId: 'g1', esquema: 'mensual', desde: '2027-01', meses: 1 }]);
    expect(borradorDelAviso(p, { tipo: 'plazo', periodo: '2026-12', unidadId: null }, 'efectivo')).toEqual({ titularId: 'tit', renglones: [{ tagId: 'g3', esquema: 'mensual', desde: '2026-12', meses: 1 }], metodo: 'efectivo' });
  });
});
