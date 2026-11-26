import { CICLOS_NORTE, HOY, TARIFA_NORTE, tag } from '../../test/f1-core';
import { ErrorNegocio } from './errores';
import { BorradorTicket, calcularTicket, ContextoCobro } from './ticket';

const ctx: ContextoCobro = { tarifa: TARIFA_NORTE, hoy: HOY, mesesGracia: 1, diasAviso: 7, metodosActivos: ['efectivo', 'tarjeta'] };
const maria1 = tag('10000001', 'maria', 'residente', '2026-11');
const maria2 = tag('10000002', 'maria', 'residente', '2026-09');
const ana = tag('10000003', 'ana', 'residente', '2026-12');
const jose = tag('10000004', 'jose', 'residente', '2026-07');
const jardines = tag('10000010', 'jardines', 'proveedor', '2026-11');
const luis = tag('10000020', 'luis', 'escolar', '2027-07');
const escolarSinPago = tag('10000021', 'otro', 'escolar', null);
const visita = tag('10000040', 'visita', 'visita_programada', null, { sinCobro: true });

const codigo = (f: () => unknown) => {
  try {
    f();
  } catch (e) {
    return e instanceof ErrorNegocio ? e.codigo : 'OTRO';
  }
  return 'NINGUNO';
};
const base = (b: Partial<BorradorTicket>): BorradorTicket => ({ renglones: [], metodo: 'efectivo', ...b });

describe('ticket', () => {
  it('AC-40: María paga dic para uno y oct a dic para el otro: 4 × $90 = $360.00', () => {
    const t = calcularTicket(
      base({
        renglones: [
          { esquema: 'mensual', tag: maria1, desde: '2026-12', meses: 1 },
          { esquema: 'mensual', tag: maria2, desde: '2026-10', meses: 3 },
        ],
      }),
      ctx,
    );
    expect(t.totalCentavos).toBe(36000);
    expect(t.ivaCentavos).toBe(0);
    expect(t.tags.map((x) => [x.tagId, x.pagadoHastaNuevo, x.estadoNuevo])).toEqual([
      ['10000001', '2026-12', 'AVISAR'],
      ['10000002', '2026-12', 'AVISAR'],
    ]);
    expect(t.renglones[1]).toMatchObject({ desdeMes: '2026-10', hastaMes: '2026-12', mesesCubiertos: 3 });
  });

  it('AC-41: anualidad cobra 11 meses; con tarjeta o sin promoción, 12', () => {
    const anual = base({ renglones: [{ esquema: 'anual', tag: ana, desde: '2027-01' }] });
    const efectivo = calcularTicket(anual, ctx);
    expect(efectivo.totalCentavos).toBe(99000);
    expect(efectivo.tags[0].pagadoHastaNuevo).toBe('2027-12');
    expect(calcularTicket({ ...anual, metodo: 'transferencia' }, { ...ctx, metodosActivos: ['transferencia'] }).totalCentavos).toBe(99000);
    expect(calcularTicket({ ...anual, metodo: 'tarjeta' }, ctx).totalCentavos).toBe(108000);
    expect(calcularTicket({ ...anual, sinPromocion: true }, ctx).totalCentavos).toBe(108000);
    expect(calcularTicket({ ...anual, metodo: 'tarjeta' }, { ...ctx, tarifa: { ...TARIFA_NORTE, anualidadTarjetaSinPromo: false } }).totalCentavos).toBe(99000);
  });

  it('AC-42: Jardines paga 3 meses: $345.00 y queda en feb 2027; una tarifa nueva no toca el ticket emitido', () => {
    const t = calcularTicket(base({ renglones: [{ esquema: 'mensual', tag: jardines, desde: '2026-12', meses: 3 }] }), ctx);
    expect(t.totalCentavos).toBe(34500);
    expect(t.tags[0].pagadoHastaNuevo).toBe('2027-02');
    expect(t.renglones[0].precioUnitarioCentavos).toBe(11500);
    const nueva = calcularTicket(base({ renglones: [{ esquema: 'mensual', tag: jardines, desde: '2026-12', meses: 3 }] }), {
      ...ctx,
      tarifa: { ...TARIFA_NORTE, mensualProveedor: 12000 },
    });
    expect(nueva.totalCentavos).toBe(36000);
  });

  it('AC-43: TAG nuevo + primer mes + nuevo TAG + porta tag + factura: $320.00 + $51.20 = $371.20', () => {
    const nuevo = tag('10000005', 'maria', 'residente', null);
    const t = calcularTicket(
      base({
        renglones: [{ esquema: 'mensual', tag: nuevo, desde: '2026-12', meses: 1 }],
        extras: [
          { tipo: 'nuevo_tag', cantidad: 1 },
          { tipo: 'porta_tag', cantidad: 1 },
        ],
        requiereFactura: true,
      }),
      ctx,
    );
    expect([t.baseIvaCentavos, t.ivaCentavos, t.totalCentavos]).toEqual([32000, 5120, 37120]);
    expect(t.tags[0]).toMatchObject({ pagadoHastaNuevo: '2026-12', estadoNuevo: 'AVISAR' });
  });

  it('AC-87: el porta tag de cortesía lo deja en $0.00: ($90 + $200) × 1.16 = $336.40', () => {
    const t = calcularTicket(
      base({
        renglones: [{ esquema: 'mensual', tag: tag('10000005', 'maria', 'residente', null), desde: '2026-12', meses: 1 }],
        extras: [
          { tipo: 'nuevo_tag', cantidad: 1 },
          { tipo: 'porta_tag', cantidad: 1 },
        ],
        requiereFactura: true,
        descuento: { tipo: 'porcentaje', valor: 10000, aplicaA: 'porta_tag' },
      }),
      ctx,
    );
    expect(t.descuentoCentavos).toBe(3000);
    expect(t.totalCentavos).toBe(33640);
  });

  it('descuento de catálogo sobre mensualidades (monto y porcentaje, sin pasar de la base)', () => {
    const r = [{ esquema: 'mensual' as const, tag: maria2, desde: '2026-10', meses: 3 }];
    expect(calcularTicket(base({ renglones: r, descuento: { tipo: 'porcentaje', valor: 1000, aplicaA: 'mensualidades' } }), ctx)).toMatchObject({
      descuentoCentavos: 2700,
      subtotalCentavos: 24300,
    });
    expect(calcularTicket(base({ renglones: r, descuento: { tipo: 'monto', valor: 5000, aplicaA: 'mensualidades' } }), ctx).totalCentavos).toBe(22000);
    expect(calcularTicket(base({ renglones: r, extras: [{ tipo: 'porta_tag', cantidad: 1 }], descuento: { tipo: 'monto', valor: 99999, aplicaA: 'mensualidades' } }), ctx)).toMatchObject({
      descuentoCentavos: 27000,
      totalCentavos: 3000,
    });
  });

  it('AC-14: un total de cero se rechaza', () => {
    const r = [{ esquema: 'mensual' as const, tag: ana, desde: '2027-01', meses: 1 }];
    expect(codigo(() => calcularTicket(base({ renglones: r, descuento: { tipo: 'porcentaje', valor: 10000, aplicaA: 'mensualidades' } }), ctx))).toBe('TOTAL_NO_POSITIVO');
    expect(codigo(() => calcularTicket(base({}), ctx))).toBe('TOTAL_NO_POSITIVO');
  });

  it('AC-45: el mes ya pagado se rechaza y los meses deben ser consecutivos', () => {
    expect(codigo(() => calcularTicket(base({ renglones: [{ esquema: 'mensual', tag: ana, desde: '2026-12', meses: 1 }] }), ctx))).toBe('MES_YA_PAGADO');
    expect(codigo(() => calcularTicket(base({ renglones: [{ esquema: 'mensual', tag: ana, desde: '2027-02', meses: 1 }] }), ctx))).toBe('ESQUEMA_INVALIDO');
    expect(codigo(() => calcularTicket(base({ renglones: [{ esquema: 'anual', tag: ana, desde: '2026-12' }] }), ctx))).toBe('MES_YA_PAGADO');
  });

  it('AC-88: dos meses para 10000003 lo dejan en feb 2027; anualidad para 10000001, en nov 2027; ciclo para escolar sin pago, en jul 2027', () => {
    expect(calcularTicket(base({ renglones: [{ esquema: 'mensual', tag: ana, desde: '2027-01', meses: 2 }] }), ctx).tags[0].pagadoHastaNuevo).toBe('2027-02');
    expect(calcularTicket(base({ renglones: [{ esquema: 'anual', tag: maria1, desde: '2026-12' }] }), ctx).tags[0].pagadoHastaNuevo).toBe('2027-11');
    const ciclo = calcularTicket(base({ renglones: [{ esquema: 'ciclo', tag: escolarSinPago, ciclo: CICLOS_NORTE[0] }] }), ctx);
    expect(ciclo.tags[0]).toMatchObject({ pagadoHastaNuevo: '2027-07', pagadoHastaAnterior: null });
    expect(ciclo.renglones[0]).toMatchObject({ desdeMes: '2026-08', mesesCubiertos: 12, importeCentavos: 20000, cicloId: 'c1' });
  });

  it('AC-85: el ciclo siguiente cuesta $200.00 y deja el pagado hasta en jul 2028; el ya pagado se rechaza', () => {
    const t = calcularTicket(base({ renglones: [{ esquema: 'ciclo', tag: luis, ciclo: CICLOS_NORTE[1] }] }), { ...ctx, hoy: '2027-06-10' });
    expect(t.totalCentavos).toBe(20000);
    expect(t.tags[0].pagadoHastaNuevo).toBe('2028-07');
    expect(t.renglones[0].desdeMes).toBe('2027-08');
    expect(codigo(() => calcularTicket(base({ renglones: [{ esquema: 'ciclo', tag: luis, ciclo: CICLOS_NORTE[0] }] }), ctx))).toBe('MES_YA_PAGADO');
  });

  it('AC-81: visita programada, escolar por mes o anualidad, y ciclo para residente se rechazan', () => {
    expect(codigo(() => calcularTicket(base({ renglones: [{ esquema: 'mensual', tag: visita, desde: '2026-12', meses: 1 }] }), ctx))).toBe('TAG_SIN_COBRO');
    expect(codigo(() => calcularTicket(base({ renglones: [{ esquema: 'mensual', tag: luis, desde: '2027-08', meses: 1 }] }), ctx))).toBe('ESQUEMA_INVALIDO');
    expect(codigo(() => calcularTicket(base({ renglones: [{ esquema: 'anual', tag: luis, desde: '2027-08' }] }), ctx))).toBe('ESQUEMA_INVALIDO');
    expect(codigo(() => calcularTicket(base({ renglones: [{ esquema: 'ciclo', tag: ana, ciclo: CICLOS_NORTE[0] }] }), ctx))).toBe('ESQUEMA_INVALIDO');
    // sí se le puede cobrar la reposición ($150.00)
    expect(calcularTicket(base({ extras: [{ tipo: 'reposicion', cantidad: 1, tagId: '10000040' }] }), ctx).totalCentavos).toBe(15000);
  });

  it('AC-109: SACADO no se cobra; cancelado o pendiente de activar tampoco', () => {
    const r = (estadoAdmin: 'sacado' | 'cancelado' | 'pendiente_activar') =>
      base({ renglones: [{ esquema: 'mensual', tag: { ...ana, estadoAdmin }, desde: '2027-01', meses: 1 }] });
    expect(codigo(() => calcularTicket(r('sacado'), ctx))).toBe('TAG_SACADO');
    expect(codigo(() => calcularTicket(r('cancelado'), ctx))).toBe('TAG_NO_COBRABLE');
    expect(codigo(() => calcularTicket(r('pendiente_activar'), ctx))).toBe('TAG_NO_COBRABLE');
  });

  it('D-8: un ticket es de un solo titular y un TAG no se repite', () => {
    const dos = [
      { esquema: 'mensual' as const, tag: ana, desde: '2027-01', meses: 1 },
      { esquema: 'mensual' as const, tag: jose, desde: '2026-08', meses: 1 },
    ];
    expect(codigo(() => calcularTicket(base({ renglones: dos }), ctx))).toBe('TITULARES_DISTINTOS');
    expect(codigo(() => calcularTicket(base({ renglones: [dos[0], dos[0]] }), ctx))).toBe('ESQUEMA_INVALIDO');
  });

  it('REQ-62: ajuste positivo con motivo; sin motivo o negativo se rechaza', () => {
    const r = [{ esquema: 'mensual' as const, tag: ana, desde: '2027-01', meses: 1 }];
    const t = calcularTicket(base({ renglones: r, ajuste: { centavos: 1000, motivo: 'otros' } }), ctx);
    expect([t.ajusteCentavos, t.subtotalCentavos, t.totalCentavos]).toEqual([1000, 10000, 10000]);
    expect(codigo(() => calcularTicket(base({ renglones: r, ajuste: { centavos: 1000 } }), ctx))).toBe('MOTIVO_REQUERIDO');
    expect(codigo(() => calcularTicket(base({ renglones: r, ajuste: { centavos: -1000, motivo: 'x' } }), ctx))).toBe('AJUSTE_NEGATIVO');
  });

  it('valida meses, cantidades y el método activo de la privada (AC-36)', () => {
    expect(codigo(() => calcularTicket(base({ renglones: [{ esquema: 'mensual', tag: ana, desde: '2027-01', meses: 0 }] }), ctx))).toBe('ESQUEMA_INVALIDO');
    expect(codigo(() => calcularTicket(base({ extras: [{ tipo: 'porta_tag', cantidad: 0 }] }), ctx))).toBe('ESQUEMA_INVALIDO');
    expect(codigo(() => calcularTicket(base({ metodo: 'transferencia', extras: [{ tipo: 'porta_tag', cantidad: 1 }] }), ctx))).toBe('METODO_INACTIVO');
  });

  it('cobra a un personal especial con precio mayor a cero, y un sin cobro se rechaza', () => {
    const pedro = tag('10000050', 'pedro', 'personal_especial', null);
    const ctxPe = { ...ctx, tarifa: { ...TARIFA_NORTE, mensualPersonalEspecial: 5000 } };
    expect(calcularTicket(base({ renglones: [{ esquema: 'mensual', tag: pedro, desde: '2026-12', meses: 2 }] }), ctxPe).totalCentavos).toBe(10000);
    expect(codigo(() => calcularTicket(base({ renglones: [{ esquema: 'mensual', tag: { ...pedro, sinCobro: true }, desde: '2026-12', meses: 1 }] }), ctxPe))).toBe('TAG_SIN_COBRO');
  });

  it('anualidad solo para residentes y un TAG sin pago empieza donde diga el ticket', () => {
    expect(codigo(() => calcularTicket(base({ renglones: [{ esquema: 'anual', tag: jardines, desde: '2026-12' }] }), ctx))).toBe('ESQUEMA_INVALIDO');
    const t = calcularTicket(base({ renglones: [{ esquema: 'anual', tag: tag('n', 'x', 'residente', null), desde: '2026-12' }] }), ctx);
    expect(t.tags[0]).toMatchObject({ pagadoHastaAnterior: null, pagadoHastaNuevo: '2027-11' });
  });
});
