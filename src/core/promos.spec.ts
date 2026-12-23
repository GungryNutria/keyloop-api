import { errorFechasPromo, MESES_ANUALIDAD, mesesCobradosAnualidad, mesesDeRegalo, piezasDeRegalo, promoVigente, TIPOS_PROMO } from './promos';

describe('promos (spec 024)', () => {
  const promo = (activa: boolean, inicio: string | null = null, fin: string | null = null) => ({ activa, inicio, fin });

  it('sin fila o con el switch apagado no aplica, aunque la fecha caiga en el rango', () => {
    expect(promoVigente(null, '2026-12-21')).toBe(false);
    expect(promoVigente(undefined, '2026-12-21')).toBe(false);
    expect(promoVigente(promo(false), '2026-12-21')).toBe(false);
    expect(promoVigente(promo(false, '2026-12-01', '2026-12-31'), '2026-12-21')).toBe(false);
  });

  it('encendida y sin fechas aplica siempre', () => {
    expect(promoVigente(promo(true), '2026-12-21')).toBe(true);
    expect(promoVigente(promo(true), '2099-01-01')).toBe(true);
  });

  it('los dos bordes cuentan; fuera de inicio..fin no aplica (Q8: el fin vencido no apaga el switch, solo deja de aplicar)', () => {
    const p = promo(true, '2027-01-01', '2027-01-31');
    expect(['2026-12-31', '2027-01-01', '2027-01-15', '2027-01-31', '2027-02-01'].map((f) => promoVigente(p, f))).toEqual([false, true, true, true, false]);
    expect(promoVigente(promo(true, '2027-01-01', null), '2026-12-31')).toBe(false);
    expect(promoVigente(promo(true, '2027-01-01', null), '2030-01-01')).toBe(true);
    expect(promoVigente(promo(true, null, '2026-12-20'), '2026-12-20')).toBe(true);
    expect(promoVigente(promo(true, null, '2026-12-20'), '2026-12-21')).toBe(false);
  });

  it('rechaza una fecha de cobro inválida', () => {
    expect(() => promoVigente(promo(true), '2026-02-30')).toThrow(RangeError);
    expect(() => promoVigente(promo(true), '2026-12')).toThrow(RangeError);
  });

  it('la anualidad cobra 11 con el regalo en efectivo, transferencia y tarjeta; en línea siempre 12', () => {
    expect(MESES_ANUALIDAD).toBe(12);
    expect((['efectivo', 'transferencia', 'tarjeta', 'en_linea'] as const).map((m) => mesesCobradosAnualidad(m, true))).toEqual([11, 11, 11, 12]);
    expect((['efectivo', 'transferencia', 'tarjeta', 'en_linea'] as const).map((m) => mesesCobradosAnualidad(m, false))).toEqual([12, 12, 12, 12]);
  });

  it('mesesRegalo sale del renglón congelado (Q7): cubiertos − cobrados solo en la anualidad', () => {
    expect(mesesDeRegalo({ tipo: 'anual', mesesCubiertos: 12, mesesCobrados: 11 })).toBe(1);
    expect(mesesDeRegalo({ tipo: 'anual', mesesCubiertos: 12, mesesCobrados: 12 })).toBe(0);
    // Tickets de antes de la 024 con la tarifa en 10: dos meses de regalo.
    expect(mesesDeRegalo({ tipo: 'anual', mesesCubiertos: 12, mesesCobrados: 10 })).toBe(2);
    // El ciclo cubre varios meses y cobra 1: no es regalo.
    expect(mesesDeRegalo({ tipo: 'ciclo', mesesCubiertos: 7, mesesCobrados: 1 })).toBe(0);
    expect(mesesDeRegalo({ tipo: 'mensual', mesesCubiertos: 3, mesesCobrados: 3 })).toBe(0);
    expect(mesesDeRegalo({ tipo: 'nuevo_tag', mesesCubiertos: null, mesesCobrados: null })).toBe(0);
    expect(mesesDeRegalo({ tipo: 'anual', mesesCubiertos: null, mesesCobrados: 11 })).toBe(0);
  });

  it('spec 033: las piezas de regalo salen del renglón (porta_tag con precio > 0 e importe 0), nunca de un descuento ni de otro tipo', () => {
    const r = (tipo: string, cantidad: number, precio: number, importe: number) => ({ tipo, cantidad, precioUnitarioCentavos: precio, importeCentavos: importe });
    expect(piezasDeRegalo(r('porta_tag', 2, 3000, 0))).toBe(2);
    expect(piezasDeRegalo(r('porta_tag', 1, 3000, 3000))).toBe(0);
    // Tarifa en $0: sale en $0 pero no es regalo.
    expect(piezasDeRegalo(r('porta_tag', 1, 0, 0))).toBe(0);
    expect(piezasDeRegalo(r('nuevo_tag', 1, 20000, 0))).toBe(0);
    expect(piezasDeRegalo(r('mensual', 1, 9000, 0))).toBe(0);
  });

  it('spec 033: los tipos de promo, con mes_regalo primero (la web anterior lo busca por tipo)', () => {
    expect(TIPOS_PROMO).toEqual(['mes_regalo', 'porta_tag_gratis']);
  });

  it('valida las fechas de la promo', () => {
    expect(errorFechasPromo(null, null)).toBeNull();
    expect(errorFechasPromo('2027-01-01', '2027-01-01')).toBeNull();
    expect(errorFechasPromo('2027-01-02', '2027-01-01')).toEqual({ campo: 'fin', mensaje: 'El fin no puede ser anterior al inicio.' });
    expect(errorFechasPromo('2027-02-30', null)?.campo).toBe('inicio');
    expect(errorFechasPromo(null, '2027-13-01')?.campo).toBe('fin');
  });
});
