import type { PropuestaDto, PropuestaRenglonDto } from '../cobro/cobro.dto';
import { estadoCobranza } from '../../core/estado-cobranza';
import { sumarMeses } from '../../core/meses';
import { borradorAPagar, borradorDelAviso, periodoQueVence } from './monto';

const renglon = (tagId: string, estadoActual: string, desdeMes: string | null, meses = 1): PropuestaRenglonDto =>
  ({ tagId, numero: tagId, estadoActual, suspensionActual: null, esquema: 'mensual', desdeMes, meses, vigenteHastaSugerida: null, rango: null, anualidad: null }) as unknown as PropuestaRenglonDto;
const casa = (estadoActual: string, desdeMes = '2027-01', meses = 1): NonNullable<PropuestaDto['cuotaCasa']> => ({
  unidadId: 'u-1', clave: 'UNO-A-101', pagadoHasta: '2026-12', estadoActual, suspensionActual: null, desdeMes, meses, precioUnitarioCentavos: 30000, tagsCubiertos: [],
});
const propuesta = (renglones: PropuestaRenglonDto[], cuotaCasa?: PropuestaDto['cuotaCasa']): PropuestaDto => ({ titularId: 'tit', nombre: 'María', renglones, avisos: [], ...(cuotaCasa ? { cuotaCasa } : {}) });

/** Spec 022 (H1): el monto del aviso y el de "ver lo que debo" salen del mismo módulo. */
describe('periodoQueVence', () => {
  it('el siguiente al mes de hoy − D: el día D todavía es del periodo anterior', () => {
    expect([['2026-12-12', 15], ['2026-12-15', 15], ['2026-12-16', 15], ['2026-12-30', 1], ['2027-01-01', 1], ['2027-01-02', 1]].map(([h, d]) => periodoQueVence(h as string, d as number)))
      .toEqual(['2026-12', '2026-12', '2027-01', '2027-01', '2027-01', '2027-02']);
  });
  it('es el periodo de quien está en AVISAR (pagado hasta el anterior) para cualquier D y día', () => {
    for (const d of [1, 5, 15, 28]) {
      for (const hoy of ['2026-12-01', '2026-12-04', '2026-12-05', '2026-12-06', '2026-12-28', '2026-12-29', '2026-12-31', '2027-02-28']) {
        const periodo = periodoQueVence(hoy, d);
        const reglas = { sinCobro: false, hoy, mesesGracia: 1, diasAviso: 7, diaInicio: d, diasParaPagar: 0 };
        expect([d, hoy, estadoCobranza({ ...reglas, pagadoHasta: sumarMeses(periodo, -1) })]).toEqual([d, hoy, 'AVISAR']);
        expect([d, hoy, estadoCobranza({ ...reglas, pagadoHasta: periodo })]).toEqual([d, hoy, 'OK']);
        expect([d, hoy, estadoCobranza({ ...reglas, pagadoHasta: sumarMeses(periodo, -2) })]).toEqual([d, hoy, 'MOROSO']);
      }
    }
  });
});

describe('borradorAPagar (Q3, anclado al periodo que vence)', () => {
  const P = '2027-01';
  const avisoTags = (p: PropuestaDto) => borradorDelAviso(p, { tipo: 'vence', periodo: P, unidadId: null }, 'efectivo');
  const avisoCasa = (p: PropuestaDto) => borradorDelAviso(p, { tipo: 'vence', periodo: P, unidadId: 'u-1' }, 'efectivo');

  it('debe: el adeudo (TAGs y casa) más lo por vencer del periodo; lo pagado más allá no', () => {
    const r = borradorAPagar(propuesta([renglon('g1', 'MOROSO', '2026-11', 2), renglon('g2', 'AVISAR', P), renglon('g3', 'OK', '2027-02')], casa('SUSPENDER', '2026-10', 3)), P, 'efectivo');
    expect(r).toEqual({
      variante: 'debe', siguiente: null,
      borrador: { titularId: 'tit', renglones: [{ tagId: 'g1', esquema: 'mensual', desde: '2026-11', meses: 2 }, { tagId: 'g2', esquema: 'mensual', desde: P, meses: 1 }], cuotaCasa: { desde: '2026-10', meses: 3 }, metodo: 'efectivo' },
    });
  });

  it('debe por TAG y la casa por vencer: se suman', () => {
    const r = borradorAPagar(propuesta([renglon('g1', 'MOROSO', '2026-12')], casa('AVISAR', P)), P, 'efectivo');
    expect(r?.borrador).toEqual({ titularId: 'tit', renglones: [{ tagId: 'g1', esquema: 'mensual', desde: '2026-12', meses: 1 }], cuotaCasa: { desde: P, meses: 1 }, metodo: 'efectivo' });
  });

  it('por vencer por TAG: el borrador ES el del aviso 1 (mismo total); un TAG de otro periodo no entra', () => {
    const p = propuesta([renglon('g1', 'AVISAR', P), renglon('g2', 'AVISAR', P), renglon('g3', 'OK', '2027-02')]);
    const r = borradorAPagar(p, P, 'efectivo');
    expect(r).toEqual({ variante: 'por_vencer', borrador: avisoTags(p), siguiente: null });
    expect(r?.borrador).toEqual({ titularId: 'tit', renglones: [{ tagId: 'g1', esquema: 'mensual', desde: P, meses: 1 }, { tagId: 'g2', esquema: 'mensual', desde: P, meses: 1 }], metodo: 'efectivo' });
    expect(borradorAPagar(p, '2027-02', 'efectivo')?.borrador?.renglones.map((x) => x.tagId)).toEqual(['g3']);
  });

  it('por vencer por casa: el borrador ES el del aviso 1 de la casa (la cuota una vez, sin TAGs)', () => {
    const p = propuesta([], casa('AVISAR', P));
    expect(borradorAPagar(p, P, 'efectivo')).toEqual({ variante: 'por_vencer', borrador: avisoCasa(p), siguiente: null });
    expect(avisoCasa(p)).toEqual({ titularId: 'tit', renglones: [], cuotaCasa: { desde: P, meses: 1 }, metodo: 'efectivo' });
  });

  describe('solo la cuota de la casa (renglones vacíos), en las 3 variantes', () => {
    it('debe', () => {
      expect(borradorAPagar(propuesta([], casa('MOROSO', '2026-11', 2)), P, 'tarjeta')).toEqual({
        variante: 'debe', siguiente: null, borrador: { titularId: 'tit', renglones: [], cuotaCasa: { desde: '2026-11', meses: 2 }, metodo: 'tarjeta' },
      });
    });
    it('por vencer', () => {
      expect(borradorAPagar(propuesta([], casa('AVISAR', P)), P, 'tarjeta')).toEqual({
        variante: 'por_vencer', siguiente: null, borrador: { titularId: 'tit', renglones: [], cuotaCasa: { desde: P, meses: 1 }, metodo: 'tarjeta' },
      });
    });
    it('al corriente: la mensualidad solo si empieza en el periodo que vence; si ya lo pagó, sin monto y desde cuándo le toca', () => {
      expect(borradorAPagar(propuesta([], casa('OK', P)), P, 'tarjeta')).toEqual({
        variante: 'al_corriente', siguiente: null, borrador: { titularId: 'tit', renglones: [], cuotaCasa: { desde: P, meses: 1 }, metodo: 'tarjeta' },
      });
      expect(borradorAPagar(propuesta([], casa('OK', '2027-02')), P, 'tarjeta')).toEqual({ variante: 'al_corriente', borrador: null, siguiente: '2027-02' });
    });
  });

  it('al corriente por TAG, todo pagado más allá: sin monto; el siguiente es el más próximo', () => {
    expect(borradorAPagar(propuesta([renglon('g1', 'OK', '2027-03'), renglon('g2', 'OK', '2027-02')]), P, 'efectivo')).toEqual({ variante: 'al_corriente', borrador: null, siguiente: '2027-02' });
  });

  it('sin nada que cobrar ni mostrar: nulo', () => {
    expect(borradorAPagar(propuesta([renglon('g1', 'OK', null)]), P, 'efectivo')).toBeNull();
    expect(borradorAPagar(propuesta([]), P, 'efectivo')).toBeNull();
  });
});

describe('borradorDelAviso (el de la 021, sin cambios)', () => {
  it('aviso 1 de casa: la mensualidad del periodo que vence; aviso 2 de casa: lo que debe', () => {
    expect(borradorDelAviso(propuesta([], casa('AVISAR')), { tipo: 'vence', periodo: '2027-01', unidadId: 'u-1' }, 'efectivo')).toEqual({ titularId: 'tit', renglones: [], cuotaCasa: { desde: '2027-01', meses: 1 }, metodo: 'efectivo' });
    expect(borradorDelAviso(propuesta([], casa('MOROSO', '2026-12', 1)), { tipo: 'plazo', periodo: '2026-12', unidadId: 'u-1' }, 'efectivo')).toMatchObject({ cuotaCasa: { desde: '2026-12', meses: 1 } });
    expect(borradorDelAviso(propuesta([], casa('OK')), { tipo: 'vence', periodo: '2027-01', unidadId: 'otra' }, 'efectivo')).toBeNull();
  });
  it('aviso por TAG: aviso 1 solo los TAGs de ese periodo; aviso 2 sin la casa', () => {
    const p = propuesta([renglon('g1', 'AVISAR', '2027-01'), renglon('g2', 'OK', '2027-02'), renglon('g3', 'MOROSO', '2026-12')], casa('MOROSO'));
    expect(borradorDelAviso(p, { tipo: 'vence', periodo: '2027-01', unidadId: null }, 'efectivo')).toEqual({ titularId: 'tit', renglones: [{ tagId: 'g1', esquema: 'mensual', desde: '2027-01', meses: 1 }], metodo: 'efectivo' });
    expect(borradorDelAviso(p, { tipo: 'plazo', periodo: '2026-12', unidadId: null }, 'efectivo')).toEqual({ titularId: 'tit', renglones: [{ tagId: 'g3', esquema: 'mensual', desde: '2026-12', meses: 1 }], metodo: 'efectivo' });
  });
});
