import { CICLOS_NORTE, HOY, tag } from '../../test/f1-core';
import { proponerAnualidad, proponerCobro, TagParaPropuesta } from './propuesta';

const ctx = { hoy: HOY, mesesGracia: 1, diasAviso: 7, ciclos: CICLOS_NORTE, topeVigenciaEscolarMeses: 12, diaInicio: 1, diasParaPagar: 0, calendario: null };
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

  it('si algunos deben, entran con ellos solo los que vencen en el periodo que vence (spec 022; antes REQ-60/D-2 dejaba fuera a todos los al corriente)', () => {
    // Hoy 5-dic, D = 1: vence ene 2027. '1' (pagado dic, AVISAR) vence ese periodo y entra con el moroso '2'.
    const items = proponerCobro([t('1', 'm', 'residente', '2026-12'), t('2', 'm', 'residente', '2026-11')], ctx);
    expect(items.map((i) => [i.numero, i.estado, i.desde, i.meses])).toEqual([['1', 'AVISAR', '2027-01', 1], ['2', 'MOROSO', '2026-12', 1]]);
    // Los al corriente que vencen después no entran: OK (pagado ene) ni AVISAR de otro periodo (pagado ene con 40 días de aviso, vence feb).
    const c28 = { ...ctx, hoy: '2026-12-28' };
    const tags = [t('1', 'm', 'residente', '2026-12'), t('2', 'm', 'residente', '2026-11'), t('3', 'm', 'residente', '2027-01')];
    expect(proponerCobro(tags, c28).map((i) => [i.numero, i.estado])).toEqual([['1', 'AVISAR'], ['2', 'MOROSO']]);
    expect(proponerCobro(tags, { ...c28, diasAviso: 40 }).map((i) => [i.numero, i.estado])).toEqual([['1', 'AVISAR'], ['2', 'MOROSO']]);
    expect(proponerCobro([tags[2]], { ...c28, diasAviso: 40 })[0].estado).toBe('AVISAR'); // discriminante: '3' sí está en AVISAR
    // Sin deudores, todos los cobrables (como antes).
    expect(proponerCobro([tags[0], tags[2]], c28).map((i) => i.numero)).toEqual(['1', '3']);
  });

  it('excluye sin cobro, cancelados, pendientes y visitas (REQ-115, REQ-93)', () => {
    const items = proponerCobro(
      [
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
    const renueva = (hoy: string, ciclos = ctx.ciclos) => proponerCobro([t('20', 'l', 'escolar', '2027-07')], { ...ctx, hoy, ciclos })[0];
    // Spec 028 (S10): el ciclo de la privada es el 2026-2027 hasta que termina; la renovación empieza después de su fin y no trae sugerencia.
    expect([renueva('2027-06-10').vigenteHastaSugerida, renueva('2027-06-10').rango]).toEqual([null, { min: '2027-08-02', max: '2028-08-02' }]);
    // Con el ciclo ya actualizado por el administrador, sí.
    const pagado = renueva('2027-06-10', [ctx.ciclos[1]]);
    // spec 007 (D-8): jul 2027 cubre hasta el 1 de ago, así que el rango arranca el 2 (antes el 1)
    expect([pagado.vigenteHastaSugerida, pagado.rango]).toEqual(['2028-07-31', { min: '2027-08-02', max: '2028-08-02' }]);
  });

  it('REQ-95: sin ciclo configurado la sugerencia es null y el cobro sigue siendo posible', () => {
    const [i] = proponerCobro([t('21', 'o', 'escolar', null)], { ...ctx, ciclos: [] });
    expect([i.vigenteHastaSugerida, i.rango]).toEqual([null, { min: '2026-12-06', max: '2027-12-05' }]);
  });

  it('AC-119: la propuesta de anualidad trae primero las mensualidades vencidas', () => {
    expect(proponerAnualidad(tag('6', 'm', 'residente', '2026-08'), HOY, 1)).toEqual({
      vencidas: { desde: '2026-09', meses: 3 },
      anual: { desde: '2026-12', hasta: '2027-11' },
    });
    expect(proponerAnualidad(tag('1', 'm', 'residente', '2026-11'), HOY, 1)).toEqual({ vencidas: null, anual: { desde: '2026-12', hasta: '2027-11' } });
    expect(proponerAnualidad(tag('3', 'a', 'residente', '2026-12'), HOY, 1)).toEqual({ vencidas: null, anual: { desde: '2027-01', hasta: '2027-12' } });
    expect(proponerAnualidad(tag('5', 'm', 'residente', null), HOY, 1).anual).toEqual({ desde: '2026-12', hasta: '2027-11' });
  });

  it('un TAG pagado a futuro propone solo el mes siguiente', () => {
    const [i] = proponerCobro([t('1', 'm', 'residente', '2027-03')], ctx);
    expect([i.desde, i.meses]).toEqual(['2027-04', 1]);
  });

  it('spec 007: con día 15 la propuesta usa el periodo en curso (2026-11 al 2026-12-05)', () => {
    const c15 = { ...ctx, diaInicio: 15 };
    const items = proponerCobro([t('10000002', 'maria', 'residente', '2026-09'), t('10000001', 'maria', 'residente', '2026-11')], c15);
    // 10000001 (pagado nov) vence el 15-dic: AVISAR del periodo que vence, entra junto al que debe (spec 022).
    expect(items.map((i) => [i.numero, i.estado, i.desde, i.meses])).toEqual([['10000001', 'AVISAR', '2026-12', 1], ['10000002', 'SUSPENDER', '2026-10', 2]]);
    expect(proponerCobro([t('5', 'm', 'residente', null)], c15)[0]).toMatchObject({ desde: '2026-11', meses: 1 });
    expect(proponerAnualidad(tag('6', 'm', 'residente', '2026-08'), HOY, 15)).toEqual({ vencidas: { desde: '2026-09', meses: 2 }, anual: { desde: '2026-11', hasta: '2027-10' } });
    const [escolar] = proponerCobro([t('20', 'l', 'escolar', '2027-07')], { ...c15, hoy: '2027-06-10' });
    expect(escolar.rango).toEqual({ min: '2027-08-16', max: '2028-08-16' });
  });
});
