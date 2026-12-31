import type { PropuestaDto, PropuestaRenglonDto } from '../cobro/cobro.dto';
import { estadoCobranza } from '../../core/estado-cobranza';
import { sumarMeses } from '../../core/meses';
import { pagoDeTags } from './formato';
import { borradorAPagar } from '../pagos/a-pagar';
import { borradorDelAviso, montoDelAviso, periodoQueVence } from './monto';

const renglon = (tagId: string, estadoActual: string, desdeMes: string | null, meses = 1): PropuestaRenglonDto =>
  ({ tagId, numero: tagId, estadoActual, suspensionActual: null, esquema: 'mensual', desdeMes, meses, vigenteHastaSugerida: null, rango: null, anualidad: null, reanuda: null }) as unknown as PropuestaRenglonDto;
const casa = (estadoActual: string, desdeMes = '2027-01', meses = 1): NonNullable<PropuestaDto['cuotaCasa']> => ({
  unidadId: 'u-1', clave: 'UNO-A-101', pagadoHasta: '2026-12', estadoActual, suspensionActual: null, desdeMes, meses, precioUnitarioCentavos: 30000, tagsCubiertos: [], reanuda: null,
});
const propuesta = (renglones: PropuestaRenglonDto[], cuotaCasa?: PropuestaDto['cuotaCasa']): PropuestaDto => ({ titularId: 'tit', nombre: 'María', renglones, avisos: [], ...(cuotaCasa ? { cuotaCasa } : {}) });

/** El monto del aviso 1 y el del Pagar del portal (020 F2) salen del mismo módulo. */
describe('periodoQueVence', () => {
  it('el siguiente al mes de hoy − D: el día D todavía es del periodo anterior', () => {
    expect([['2026-12-12', 15], ['2026-12-15', 15], ['2026-12-16', 15], ['2026-12-30', 1], ['2027-01-01', 1], ['2027-01-02', 1]].map(([h, d]) => periodoQueVence(h as string, d as number)))
      .toEqual(['2026-12', '2026-12', '2027-01', '2027-01', '2027-01', '2027-02']);
  });
  it('es el periodo de quien está en AVISAR (pagado hasta el anterior) para cualquier D y día', () => {
    for (const d of [1, 5, 15, 28]) {
      for (const hoy of ['2026-12-01', '2026-12-04', '2026-12-05', '2026-12-06', '2026-12-28', '2026-12-29', '2026-12-31', '2027-02-28']) {
        const periodo = periodoQueVence(hoy, d);
        const reglas = { sinCobro: false, hoy, mesesGracia: 1, diasAviso: 7, diaInicio: d, diasParaPagar: 0, calendario: null };
        expect([d, hoy, estadoCobranza({ ...reglas, pagadoHasta: sumarMeses(periodo, -1) })]).toEqual([d, hoy, 'AVISAR']);
        expect([d, hoy, estadoCobranza({ ...reglas, pagadoHasta: periodo })]).toEqual([d, hoy, 'OK']);
        expect([d, hoy, estadoCobranza({ ...reglas, pagadoHasta: sumarMeses(periodo, -2) })]).toEqual([d, hoy, 'MOROSO']);
      }
    }
  });
});

describe('TAG por vencer junto al moroso (spec 022, decisión del Chief)', () => {
  const P = '2027-01';
  it('aviso 1 por TAG: lo que vence MÁS lo que deben sus otros TAGs, en el orden de la propuesta; el mismo borrador que el Pagar del portal', () => {
    const p = propuesta([renglon('g1', 'AVISAR', P), renglon('g2', 'MOROSO', '2026-11', 2), renglon('g3', 'OK', '2027-02')]);
    const aviso = borradorDelAviso(p, { tipo: 'vence', periodo: P, unidadId: null }, 'efectivo');
    expect(aviso).toEqual({ titularId: 'tit', renglones: [{ tagId: 'g1', esquema: 'mensual', desde: P, meses: 1 }, { tagId: 'g2', esquema: 'mensual', desde: '2026-11', meses: 2 }], metodo: 'efectivo' });
    expect(borradorAPagar(p, P, 'efectivo', true)).toEqual({ variante: 'debe', siguiente: null, borrador: aviso });
  });
  it('sin ningún TAG que venza en el periodo no hay aviso 1 (lo que debe va en el aviso 2)', () => {
    expect(borradorDelAviso(propuesta([renglon('g1', 'MOROSO', '2026-12'), renglon('g2', 'OK', '2027-02')]), { tipo: 'vence', periodo: P, unidadId: null }, 'efectivo')).toBeNull();
  });
});

describe('montoDelAviso: la plantilla del aviso 1 (spec 022, T-1b)', () => {
  const P = '2027-01';
  const aviso1 = { tipo: 'vence' as const, periodo: P, unidadId: null };
  it('titular mixto: lo pendiente son solo los TAGs que deben (MOROSO, SUSPENDER o SIN_PAGO) y los números que vencen, en el orden de la propuesta', () => {
    const p = propuesta([renglon('g1', 'AVISAR', P), renglon('g2', 'MOROSO', '2026-11', 2), renglon('g3', 'SUSPENDER', '2026-09', 4), renglon('g4', 'AVISAR', P), renglon('g5', 'SIN_PAGO', '2026-12')]);
    const m = montoDelAviso(p, aviso1, 'efectivo');
    expect(m?.borrador).toEqual(borradorDelAviso(p, aviso1, 'efectivo'));
    expect(m?.pendiente).toEqual({
      titularId: 'tit', metodo: 'efectivo',
      renglones: [{ tagId: 'g2', esquema: 'mensual', desde: '2026-11', meses: 2 }, { tagId: 'g3', esquema: 'mensual', desde: '2026-09', meses: 4 }, { tagId: 'g5', esquema: 'mensual', desde: '2026-12', meses: 1 }],
    });
    expect(m?.numerosQueVencen).toEqual(['g1', 'g4']);
  });
  it('sin adeudo (o aviso de casa, o aviso 2): sin pendiente, la plantilla de siempre', () => {
    expect(montoDelAviso(propuesta([renglon('g1', 'AVISAR', P), renglon('g2', 'OK', '2027-02')]), aviso1, 'efectivo')?.pendiente).toBeNull();
    expect(montoDelAviso(propuesta([renglon('g1', 'MOROSO', '2026-12')], casa('AVISAR', P)), { ...aviso1, unidadId: 'u-1' }, 'efectivo')?.pendiente).toBeNull();
    expect(montoDelAviso(propuesta([renglon('g1', 'MOROSO', '2026-12'), renglon('g2', 'AVISAR', P)]), { tipo: 'plazo', periodo: '2026-12', unidadId: null }, 'efectivo')?.pendiente).toBeNull();
    expect(montoDelAviso(propuesta([renglon('g1', 'MOROSO', '2026-12')]), aviso1, 'efectivo')).toBeNull();
  });
  it('pagoDeTags: la variable {{2}} en singular y en plural', () => {
    expect([pagoDeTags(['20000003']), pagoDeTags(['1', '2']), pagoDeTags(['1', '2', '3'])]).toEqual(['del TAG 20000003', 'de los TAGs 1 y 2', 'de los TAGs 1, 2 y 3']);
  });
  it('r8: un renglón no mensual (ciclo escolar) con `desdeMes` del periodo no entra a lo que vence (la propuesta nunca lo arma: el ciclo trae desde null)', () => {
    const ciclo = { ...renglon('e1', 'AVISAR', P), esquema: 'ciclo' } as PropuestaRenglonDto;
    const p = propuesta([renglon('g1', 'AVISAR', P), ciclo]);
    expect(borradorDelAviso(p, aviso1, 'efectivo')?.renglones.map((r) => r.tagId)).toEqual(['g1']);
    expect(borradorAPagar(p, P, 'efectivo', true)?.borrador?.renglones.map((r) => r.tagId)).toEqual(['g1']);
    expect(borradorDelAviso(propuesta([ciclo]), aviso1, 'efectivo')).toBeNull();
  });
});

describe('borradorDelAviso (el de la 021)', () => {
  it('aviso 1 de casa: la mensualidad del periodo que vence; aviso 2 de casa: lo que debe', () => {
    expect(borradorDelAviso(propuesta([], casa('AVISAR')), { tipo: 'vence', periodo: '2027-01', unidadId: 'u-1' }, 'efectivo')).toEqual({ titularId: 'tit', renglones: [], cuotaCasa: { desde: '2027-01', meses: 1 }, metodo: 'efectivo' });
    expect(borradorDelAviso(propuesta([], casa('MOROSO', '2026-12', 1)), { tipo: 'plazo', periodo: '2026-12', unidadId: 'u-1' }, 'efectivo')).toMatchObject({ cuotaCasa: { desde: '2026-12', meses: 1 } });
    expect(borradorDelAviso(propuesta([], casa('OK')), { tipo: 'vence', periodo: '2027-01', unidadId: 'otra' }, 'efectivo')).toBeNull();
  });
  it('aviso por TAG: aviso 1 los TAGs de ese periodo y los que deben (no los de otro periodo ni la casa); aviso 2 sin la casa', () => {
    const p = propuesta([renglon('g1', 'AVISAR', '2027-01'), renglon('g2', 'OK', '2027-02'), renglon('g3', 'MOROSO', '2026-12')], casa('MOROSO'));
    expect(borradorDelAviso(p, { tipo: 'vence', periodo: '2027-01', unidadId: null }, 'efectivo')).toEqual({
      titularId: 'tit', renglones: [{ tagId: 'g1', esquema: 'mensual', desde: '2027-01', meses: 1 }, { tagId: 'g3', esquema: 'mensual', desde: '2026-12', meses: 1 }], metodo: 'efectivo',
    });
    expect(borradorDelAviso(p, { tipo: 'plazo', periodo: '2026-12', unidadId: null }, 'efectivo')).toEqual({ titularId: 'tit', renglones: [{ tagId: 'g3', esquema: 'mensual', desde: '2026-12', meses: 1 }], metodo: 'efectivo' });
  });
});
