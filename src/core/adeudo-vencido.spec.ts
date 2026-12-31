import { ContextoVencido, CuentaVencible, tagVencible, vencidoSinCubrir, verificarAltaSinVencidos } from './adeudo-vencido';
import { ErrorNegocio } from './errores';
import { estadoCobranza } from './estado-cobranza';
import { estadoConReanudacion, reanudadoVigente } from './suspendido';
import type { Mes } from './meses';

/** Spec 026: candado de TAG nuevo para titulares con algo vencido (R1 a R5). */
describe('candado de TAG nuevo con adeudo vencido (spec 026)', () => {
  // Como Demo Norte en F1: D = 1, N = 0, un mes de gracia, hoy 2026-12-05 (periodo en curso 2026-12).
  const F1: ContextoVencido = { hoy: '2026-12-05', diaInicio: 1, diasParaPagar: 0, calendario: null, mesesGracia: 1, diasAviso: 7 };
  const estado = (pagadoHasta: string | null, ctx: ContextoVencido = F1) => estadoCobranza({ ...ctx, pagadoHasta, sinCobro: false });
  const tag = (pagadoHasta: string | null, ctx: ContextoVencido = F1, extra: Partial<CuentaVencible> = {}): CuentaVencible => ({
    tipo: 'tag', id: 'tag-1', etiqueta: '10000002', pagadoHasta, estado: estado(pagadoHasta, ctx), ...extra,
  });
  const casa = (pagadoHasta: string | null, ctx: ContextoVencido = F1, extra: Partial<CuentaVencible> = {}): CuentaVencible => ({
    tipo: 'casa', id: 'casa-a', etiqueta: 'A-1', pagadoHasta, estado: estado(pagadoHasta, ctx), ...extra,
  });
  const pagado = (pagadoHasta: Mes, ctx: ContextoVencido = F1) => ({ trasCobro: { pagadoHasta, estado: estado(pagadoHasta, ctx) } });
  const rechazo = (altas: number, cuentas: CuentaVencible[], ctx: ContextoVencido = F1): ErrorNegocio | null => {
    try {
      verificarAltaSinVencidos(altas, cuentas, ctx);
      return null;
    } catch (e) {
      if (e instanceof ErrorNegocio) return e;
      throw e;
    }
  };

  it('R1: moroso (TAG con oct y nov vencidos) + alta sin pagar lo vencido → ADEUDO_VENCIDO con el TAG y sus meses', () => {
    const e = rechazo(1, [tag('2026-09-01')]);
    expect(e?.codigo).toBe('ADEUDO_VENCIDO');
    expect(e?.message).toBe('Tiene pagos vencidos: para dar de alta otro TAG, incluye en este cobro lo que debe (TAG 10000002 (2 meses, de oct 2026 a nov 2026)).');
    expect(e?.detalles).toEqual({ adeudos: [{ tipo: 'tag', tagId: 'tag-1', numero: '10000002', desde: '2026-10', hasta: '2026-11', meses: 2 }] });
  });

  it('R1: pagando en el mismo cobro todas las vencidas procede; con solo una parte, no', () => {
    expect(rechazo(1, [tag('2026-09-01', F1, pagado('2026-11'))])).toBeNull();
    expect(rechazo(1, [tag('2026-09-01', F1, pagado('2026-12'))])).toBeNull();
    const parcial = rechazo(1, [tag('2026-09-01', F1, pagado('2026-10'))]);
    expect(parcial?.codigo).toBe('ADEUDO_VENCIDO');
    // `detalles` dice todo lo vencido que debe ir en el cobro, no solo el resto.
    expect(parcial?.detalles).toEqual({ adeudos: [expect.objectContaining({ desde: '2026-10', hasta: '2026-11', meses: 2 })] });
  });

  it('R1: pide todas las cuentas vencidas: pagar un TAG no alcanza si otro sigue vencido', () => {
    const otro = tag('2026-10-01', F1, { id: 'tag-2', etiqueta: '10000005' });
    const e = rechazo(2, [tag('2026-09-01', F1, pagado('2026-11')), otro]);
    expect(e?.detalles).toEqual({ adeudos: [{ tipo: 'tag', tagId: 'tag-2', numero: '10000005', desde: '2026-11', hasta: '2026-11', meses: 1 }] });
    expect(e?.message).toContain('TAG 10000005 (1 mes, nov 2026)');
  });

  it('sin alta de TAG no aplica: cobrar solo una parte de lo vencido sigue permitido', () => {
    expect(rechazo(0, [tag('2026-09-01'), casa('2026-01-01')])).toBeNull();
  });

  it('R2: por pagar dentro del plazo no se bloquea (debe solo el periodo en curso, antes del corte)', () => {
    expect(estado('2026-11-01')).toBe('MOROSO');
    expect(rechazo(1, [tag('2026-11-01')])).toBeNull();
    expect(rechazo(1, [tag('2026-12-01')])).toBeNull();
    // D = 1, N = 10, sin gracia: del 2 al 11 de diciembre es la ventana; el 12 ya pasó el corte y diciembre está vencido.
    const ventana: ContextoVencido = { ...F1, hoy: '2026-12-11', diasParaPagar: 10, mesesGracia: 0 };
    expect(rechazo(1, [tag('2026-11-01', ventana)], ventana)).toBeNull();
    const pasado: ContextoVencido = { ...ventana, hoy: '2026-12-12' };
    expect(estado('2026-11-01', pasado)).toBe('SUSPENDER');
    expect(rechazo(1, [tag('2026-11-01', pasado)], pasado)?.detalles).toEqual({ adeudos: [expect.objectContaining({ desde: '2026-12', hasta: '2026-12', meses: 1 })] });
    expect(rechazo(1, [tag('2026-11-01', pasado, pagado('2026-12', pasado))], pasado)).toBeNull();
  });

  it('R5: el último mes vencido sigue la regla de cobranza (con día de inicio D = 15)', () => {
    // Periodo en curso 2026-11 (corre del 15-nov al 15-dic); hoy 20-dic ya es 2026-12 y, sin días para pagar ni gracia, está vencido.
    const d15: ContextoVencido = { hoy: '2026-12-20', diaInicio: 15, diasParaPagar: 0, calendario: null, mesesGracia: 0, diasAviso: 7 };
    expect(vencidoSinCubrir(tag('2026-10-01', d15), d15)).toEqual(expect.objectContaining({ desde: '2026-11', hasta: '2026-12', meses: 2 }));
    const d15Plazo: ContextoVencido = { ...d15, diasParaPagar: 10 };
    expect(vencidoSinCubrir(tag('2026-10-01', d15Plazo), d15Plazo)).toEqual(expect.objectContaining({ desde: '2026-11', hasta: '2026-11', meses: 1 }));
  });

  it('R4: en cobro por casa lo vencido es la cuota de la casa; pagándola procede', () => {
    const e = rechazo(1, [casa('2026-10-01')]);
    expect(e?.detalles).toEqual({ adeudos: [{ tipo: 'casa', unidadId: 'casa-a', clave: 'A-1', desde: '2026-11', hasta: '2026-11', meses: 1 }] });
    expect(e?.message).toContain('cuota de la casa A-1 (1 mes, nov 2026)');
    expect(rechazo(1, [casa('2026-10-01', F1, pagado('2026-11'))])).toBeNull();
    expect(rechazo(1, [casa('2026-11-01')])).toBeNull();
  });

  it('decisión del Chief: un TAG o una casa que nunca registró un pago (SIN_PAGO) no cuenta para el candado', () => {
    expect(estado(null)).toBe('SIN_PAGO');
    expect(rechazo(1, [tag(null)])).toBeNull();
    expect(rechazo(1, [casa(null)])).toBeNull();
    expect(vencidoSinCubrir(tag(null), F1)).toBeNull();
    // Sí cuenta lo vencido con fecha de otra cuenta del mismo titular.
    expect(rechazo(1, [tag(null, F1, { id: 'tag-9', etiqueta: '10000009' }), tag('2026-09-01')])?.detalles).toEqual({
      adeudos: [{ tipo: 'tag', tagId: 'tag-1', numero: '10000002', desde: '2026-10', hasta: '2026-11', meses: 2 }],
    });
  });

  it('spec 019: el periodo de una reanudación vigente es ventana de pago, no adeudo', () => {
    const pasado: ContextoVencido = { ...F1, hoy: '2026-12-12', diasParaPagar: 10, mesesGracia: 0 };
    const reanudado = estadoConReanudacion(estado('2026-11-01', pasado), reanudadoVigente('2026-12-01', '2026-11-01', pasado.hoy, pasado.diaInicio));
    expect(reanudado).toBe('MOROSO');
    expect(rechazo(1, [tag('2026-11-01', pasado, { estado: reanudado })], pasado)).toBeNull();
  });

  it('un TAG suspendido, cancelado, pendiente, sin cobro o cubierto por su casa no cuenta como adeudo', () => {
    const base = { estadoAdmin: 'activo' as const, sinCobro: false, suspendido: false, cubiertoPorCasa: false };
    expect(tagVencible(base)).toBe(true);
    expect(tagVencible({ ...base, suspendido: true })).toBe(false);
    expect(tagVencible({ ...base, estadoAdmin: 'cancelado' })).toBe(false);
    expect(tagVencible({ ...base, estadoAdmin: 'pendiente_activar' })).toBe(false);
    expect(tagVencible({ ...base, sinCobro: true })).toBe(false);
    expect(tagVencible({ ...base, cubiertoPorCasa: true })).toBe(false);
  });

  it('describe varias cuentas en un solo mensaje', () => {
    const e = rechazo(1, [tag('2026-09-01'), casa('2026-10-01')]);
    expect(e?.message).toBe(
      'Tiene pagos vencidos: para dar de alta otro TAG, incluye en este cobro lo que debe (TAG 10000002 (2 meses, de oct 2026 a nov 2026); cuota de la casa A-1 (1 mes, nov 2026)).',
    );
  });
});
