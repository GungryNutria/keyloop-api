import { CICLOS_NORTE, HOY, tag } from '../../test/f1-core';
import { proponerAnualidad, proponerCobro, TagParaPropuesta } from './propuesta';

const ctx = { hoy: HOY, mesesGracia: 1, diasAviso: 7, ciclos: CICLOS_NORTE, topeVigenciaEscolarMeses: 12 };
const t = (numero: string, ...args: Parameters<typeof tag> extends [string, ...infer R] ? R : never): TagParaPropuesta => ({
  ...tag(numero, ...args),
  numero,
});

describe('propuesta de cobro', () => {
  it('AC-40 y AC-108: María trae sus TAGs MOROSO y SUSPENDER con los meses propuestos', () => {
    const items = proponerCobro([t('10000002', 'maria', 'residente', '2026-09'), t('10000001', 'maria', 'residente', '2026-11')], ctx);
    expect(items.map((i) => [i.numero, i.estado, i.desde, i.meses])).toEqual([
      ['10000001', 'MOROSO', '2026-12', 1],
      ['10000002', 'SUSPENDER', '2026-10', 3],
    ]);
  });

  it('AC-108 y AC-45: Ana al corriente trae su TAG con el mes siguiente (ene 2027)', () => {
    const [i] = proponerCobro([t('10000003', 'ana', 'residente', '2026-12')], ctx);
    expect([i.estado, i.desde, i.meses]).toEqual(['AVISAR', '2027-01', 1]);
  });

  it('un TAG sin pago propone el mes en curso', () => {
    const [i] = proponerCobro([t('10000005', 'maria', 'residente', null)], ctx);
    expect([i.estado, i.desde, i.meses]).toEqual(['SIN_PAGO', '2026-12', 1]);
  });

  it('si algunos deben, los que están al corriente no entran (D-2)', () => {
    const items = proponerCobro([t('1', 'm', 'residente', '2026-12'), t('2', 'm', 'residente', '2026-11')], ctx);
    expect(items.map((i) => i.numero)).toEqual(['2']);
  });

  it('excluye sin cobro, sacados, cancelados, pendientes y visitas (REQ-115, REQ-93)', () => {
    const items = proponerCobro(
      [
        t('1', 'm', 'residente', '2026-11', { estadoAdmin: 'sacado' }),
        t('2', 'm', 'residente', '2026-11', { estadoAdmin: 'cancelado' }),
        t('3', 'm', 'residente', null, { estadoAdmin: 'pendiente_activar' }),
        t('4', 'm', 'personal_especial', null, { sinCobro: true }),
        t('5', 'm', 'visita_programada', null),
      ],
      ctx,
    );
    expect(items).toEqual([]);
  });

  it('AC-85: "Vigente hasta" se precarga con el fin del ciclo que contiene el inicio de la nueva vigencia, con su rango', () => {
    const sinPago = proponerCobro([t('21', 'o', 'escolar', null)], ctx)[0];
    expect([sinPago.esquema, sinPago.vigenteHastaSugerida, sinPago.rango]).toEqual(['ciclo', '2027-07-31', { min: '2026-12-06', max: '2027-12-05' }]);
    const pagado = proponerCobro([t('20', 'l', 'escolar', '2027-07')], { ...ctx, hoy: '2027-06-10' })[0];
    expect([pagado.vigenteHastaSugerida, pagado.rango]).toEqual(['2028-07-31', { min: '2027-08-01', max: '2028-08-01' }]);
  });

  it('REQ-95: sin ciclo configurado la sugerencia es null y el cobro sigue siendo posible', () => {
    const [i] = proponerCobro([t('21', 'o', 'escolar', null)], { ...ctx, ciclos: [] });
    expect([i.vigenteHastaSugerida, i.rango]).toEqual([null, { min: '2026-12-06', max: '2027-12-05' }]);
  });

  it('AC-119: la propuesta de anualidad trae primero las mensualidades vencidas', () => {
    expect(proponerAnualidad(tag('6', 'm', 'residente', '2026-08'), HOY)).toEqual({
      vencidas: { desde: '2026-09', meses: 3 },
      anual: { desde: '2026-12', hasta: '2027-11' },
    });
    expect(proponerAnualidad(tag('1', 'm', 'residente', '2026-11'), HOY)).toEqual({ vencidas: null, anual: { desde: '2026-12', hasta: '2027-11' } });
    expect(proponerAnualidad(tag('3', 'a', 'residente', '2026-12'), HOY)).toEqual({ vencidas: null, anual: { desde: '2027-01', hasta: '2027-12' } });
    expect(proponerAnualidad(tag('5', 'm', 'residente', null), HOY).anual).toEqual({ desde: '2026-12', hasta: '2027-11' });
  });

  it('un TAG pagado a futuro propone solo el mes siguiente', () => {
    const [i] = proponerCobro([t('1', 'm', 'residente', '2027-03')], ctx);
    expect([i.desde, i.meses]).toEqual(['2027-04', 1]);
  });
});
