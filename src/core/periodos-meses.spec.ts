import { unirPeriodos } from './periodos-meses';

const t = (desde: string, hasta: string) => ({ desde, hasta });

describe('unirPeriodos (spec 037, R-3, AC-2)', () => {
  it('sin tramos: vacío', () => {
    expect(unirPeriodos([])).toEqual([]);
  });

  it('un solo mes y un solo tramo', () => {
    expect(unirPeriodos([t('2026-12', '2026-12')])).toEqual([t('2026-12', '2026-12')]);
    expect(unirPeriodos([t('2026-12', '2027-03')])).toEqual([t('2026-12', '2027-03')]);
  });

  it('traslapados: TAG A dic y TAG B dic a mar dan «dic a mar»', () => {
    expect(unirPeriodos([t('2026-12', '2026-12'), t('2026-12', '2027-03')])).toEqual([t('2026-12', '2027-03')]);
    expect(unirPeriodos([t('2027-01', '2027-03'), t('2026-12', '2027-02')])).toEqual([t('2026-12', '2027-03')]);
  });

  it('un tramo contenido en otro no lo acorta', () => {
    expect(unirPeriodos([t('2026-01', '2026-12'), t('2026-05', '2026-06')])).toEqual([t('2026-01', '2026-12')]);
  });

  it('contiguos (sin hueco), también al cruzar el año', () => {
    expect(unirPeriodos([t('2026-10', '2026-12'), t('2027-01', '2027-02')])).toEqual([t('2026-10', '2027-02')]);
    expect(unirPeriodos([t('2026-11', '2026-11'), t('2026-12', '2026-12')])).toEqual([t('2026-11', '2026-12')]);
  });

  it('con hueco de un mes o más quedan separados y ordenados: TAG A oct y TAG B dic', () => {
    expect(unirPeriodos([t('2026-12', '2026-12'), t('2026-10', '2026-10')])).toEqual([t('2026-10', '2026-10'), t('2026-12', '2026-12')]);
    expect(unirPeriodos([t('2026-10', '2026-11'), t('2027-01', '2027-01')])).toEqual([t('2026-10', '2026-11'), t('2027-01', '2027-01')]);
  });

  it('cuota de casa y TAG con el mismo mes, y un ciclo escolar con su rango', () => {
    expect(unirPeriodos([t('2026-12', '2026-12'), t('2026-12', '2026-12')])).toEqual([t('2026-12', '2026-12')]);
    expect(unirPeriodos([t('2026-08', '2027-06'), t('2026-12', '2026-12')])).toEqual([t('2026-08', '2027-06')]);
  });

  it('no modifica la entrada', () => {
    const entrada = [t('2026-12', '2027-01'), t('2026-10', '2026-12')];
    unirPeriodos(entrada);
    expect(entrada).toEqual([t('2026-12', '2027-01'), t('2026-10', '2026-12')]);
  });

  it('defensa: un tramo invertido (dato corrupto) se descarta sin tumbar el reporte; uno con formato inválido lanza RangeError', () => {
    expect(unirPeriodos([t('2027-03', '2026-12'), t('2026-12', '2026-12')])).toEqual([t('2026-12', '2026-12')]);
    expect(unirPeriodos([t('2027-03', '2026-12')])).toEqual([]);
    expect(() => unirPeriodos([t('2026-12-01', '2026-12')])).toThrow(RangeError);
    expect(() => unirPeriodos([t('2026-13', '2026-13')])).toThrow(RangeError);
  });
});
