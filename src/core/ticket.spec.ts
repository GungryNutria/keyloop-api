import { HOY, TARIFA_NORTE, tag } from '../../test/f1-core';
import { ErrorNegocio } from './errores';
import { METODOS_CAJA } from './metodos-pago';
import { piezasDeRegalo } from './promos';
import { BorradorTicket, calcularTicket, ContextoCobro, inicioAnualidad, mesesVencidos, RenglonCalculado } from './ticket';

const ctx: ContextoCobro = {
  tarifa: TARIFA_NORTE,
  hoy: HOY,
  mesesGracia: 1,
  diasAviso: 7,
  metodosActivos: ['efectivo', 'tarjeta'],
  topeVigenciaEscolarMeses: 12,
  diaInicio: 1,
  diasParaPagar: 0, calendario: null,
  mesRegalo: [],
  portaTagGratis: [],
};
const maria1 = tag('10000001', 'maria', 'residente', '2026-11');
const maria2 = tag('10000002', 'maria', 'residente', '2026-09');
const ana = tag('10000003', 'ana', 'residente', '2026-12');
const jose = tag('10000004', 'jose', 'residente', '2026-07');
const jardines = tag('10000010', 'jardines', 'proveedor', '2026-11');
const luis = tag('10000020', 'luis', 'escolar', '2027-07');
const escolarSinPago = tag('10000021', 'otro', 'escolar', null);
const visita = tag('10000040', 'visita', 'visita_programada', null, { sinCobro: true });

const falla = (f: () => unknown): ErrorNegocio => {
  try {
    f();
  } catch (e) {
    if (e instanceof ErrorNegocio) return e;
    throw e;
  }
  throw new Error('no falló');
};
const codigo = (f: () => unknown): string => {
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

  it('AC-41: la anualidad cobra 12 meses ($1,080.00) con cualquier método y deja el pagado hasta en dic 2027', () => {
    const anual = base({ renglones: [{ esquema: 'anual', tag: ana }] });
    const efectivo = calcularTicket(anual, ctx);
    expect(efectivo.totalCentavos).toBe(108000);
    expect(efectivo.tags[0].pagadoHastaNuevo).toBe('2027-12');
    expect(calcularTicket({ ...anual, metodo: 'tarjeta' }, ctx).totalCentavos).toBe(108000);
    expect(calcularTicket({ ...anual, metodo: 'transferencia' }, { ...ctx, metodosActivos: ['transferencia'] }).totalCentavos).toBe(108000);
  });

  it('spec 024 (a): con el mes de regalo vigente la anualidad cubre 12 y cobra 11 ($990.00) solo con los métodos que acepta la promo', () => {
    const anual = base({ renglones: [{ esquema: 'anual', tag: ana }] });
    const r = (metodo: 'efectivo' | 'tarjeta' | 'transferencia', mesRegalo: ContextoCobro['mesRegalo']) => {
      const t = calcularTicket({ ...anual, metodo }, { ...ctx, mesRegalo, metodosActivos: ['efectivo', 'tarjeta', 'transferencia'] });
      return [t.totalCentavos, t.renglones[0].mesesCobrados, t.renglones[0].mesesCubiertos];
    };
    // Por omisión (decisión del Chief, 2026-12-29): efectivo y transferencia sí; con tarjeta cobra los 12 meses.
    const omision = ['efectivo', 'transferencia'] as const;
    expect(r('efectivo', omision)).toEqual([99000, 11, 12]);
    expect(r('transferencia', omision)).toEqual([99000, 11, 12]);
    expect(r('tarjeta', omision)).toEqual([108000, 12, 12]);
    // Si el administrador marca la tarjeta, también la lleva; si solo marca tarjeta, el efectivo ya no.
    expect(r('tarjeta', METODOS_CAJA)).toEqual([99000, 11, 12]);
    expect([r('tarjeta', ['tarjeta']), r('efectivo', ['tarjeta'])]).toEqual([[99000, 11, 12], [108000, 12, 12]]);
  });

  it('spec 024 (b): la anualidad pagada en línea cobra siempre 12 meses, aunque la promo esté vigente', () => {
    const anual = base({ renglones: [{ esquema: 'anual', tag: ana }] });
    const promo: ContextoCobro = { ...ctx, mesRegalo: METODOS_CAJA, metodosActivos: ['efectivo', 'en_linea'] };
    const enLinea = calcularTicket({ ...anual, metodo: 'en_linea' }, promo);
    expect([enLinea.totalCentavos, enLinea.renglones[0].mesesCobrados, enLinea.renglones[0].mesesCubiertos]).toEqual([108000, 12, 12]);
    expect(calcularTicket({ ...anual, metodo: 'efectivo' }, promo).totalCentavos).toBe(99000);
  });

  it('spec 024 (c): sin la promo vigente la anualidad cobra 12 con cualquier método', () => {
    const anual = base({ renglones: [{ esquema: 'anual', tag: ana }] });
    const sin: ContextoCobro = { ...ctx, mesRegalo: [], metodosActivos: ['efectivo', 'tarjeta', 'transferencia', 'en_linea'] };
    for (const metodo of ['efectivo', 'tarjeta', 'transferencia', 'en_linea'] as const) {
      const t = calcularTicket({ ...anual, metodo }, sin);
      expect([metodo, t.totalCentavos, t.renglones[0].mesesCobrados]).toEqual([metodo, 108000, 12]);
    }
  });

  it('spec 025, T-2 (review #102, B1): la anualidad en línea con su inicio congelado no se corre al año siguiente si otro pago ya la cubrió', () => {
    const enLinea: ContextoCobro = { ...ctx, metodosActivos: ['en_linea'] };
    const anual = (t: typeof maria1, desde?: string, previa?: { desde: string; meses: number }) =>
      calcularTicket({ metodo: 'en_linea', renglones: [...(previa ? [{ esquema: 'mensual' as const, tag: t, ...previa }] : []), { esquema: 'anual', tag: t, ...(desde ? { desde } : {}) }] }, enLinea);
    // Como se congeló: dic-26..nov-27.
    expect(anual(maria1, '2026-12').renglones.map((x) => [x.tipo, x.desdeMes, x.hastaMes, x.importeCentavos])).toEqual([['anual', '2026-12', '2027-11', 108000]]);
    // Otro pago (la referencia B, o la caja) ya la cubrió: sin el inicio congelado, la misma transferencia compraba dic-27..nov-28.
    const cubierto = tag('10000001', 'maria', 'residente', '2027-11');
    expect(anual(cubierto).renglones.map((x) => [x.desdeMes, x.hastaMes])).toEqual([['2027-12', '2028-11']]);
    expect(codigo(() => anual(cubierto, '2026-12'))).toBe('MES_YA_PAGADO');
    // Mensualidad → anualidad: alguien pagó dic con mensualidad; la anualidad de dic ya no aplica.
    expect(codigo(() => anual(tag('10000001', 'maria', 'residente', '2026-12'), '2026-12'))).toBe('MES_YA_PAGADO');
    // Con sus vencidas: sigue a ellas (oct-nov + dic-26..nov-27); un hueco es ESQUEMA_INVALIDO.
    expect(anual(maria2, '2026-12', { desde: '2026-10', meses: 2 }).renglones.map((x) => [x.tipo, x.desdeMes, x.hastaMes])).toEqual([['mensual', '2026-10', '2026-11'], ['anual', '2026-12', '2027-11']]);
    expect(codigo(() => anual(maria1, '2027-02'))).toBe('ESQUEMA_INVALIDO');
  });

  it('spec 025, T-2 (follow-up): con el inicio congelado, la anualidad se valida por continuidad y no contra `hoy`: confirmar después del día de inicio no da ADEUDO_PENDIENTE', () => {
    const enLinea: ContextoCobro = { ...ctx, metodosActivos: ['en_linea'], hoy: '2027-01-02' }; // el periodo en curso ya es enero
    const calc = (t: typeof maria1, renglones: object[], c: ContextoCobro = enLinea) => calcularTicket({ metodo: 'en_linea', renglones: renglones as never }, c);
    // Caso A: sin vencidas al crearse (pagado hasta nov, anual dic-26..nov-27); hoy ya cuenta dic como vencida.
    const a = calc(maria1, [{ esquema: 'anual', tag: maria1, desde: '2026-12' }]);
    expect(a.renglones.map((x) => [x.tipo, x.desdeMes, x.hastaMes])).toEqual([['anual', '2026-12', '2027-11']]);
    // Caso B: con vencidas congeladas (oct-nov) y dic ya vencida hoy.
    const b = calc(maria2, [{ esquema: 'mensual', tag: maria2, desde: '2026-10', meses: 2 }, { esquema: 'anual', tag: maria2, desde: '2026-12' }]);
    expect(b.renglones.map((x) => [x.tipo, x.desdeMes, x.hastaMes])).toEqual([['mensual', '2026-10', '2026-11'], ['anual', '2026-12', '2027-11']]);
    // Siguen vigentes las defensas de continuidad: un pago que cubrió algo (MES_YA_PAGADO) y un hueco (ESQUEMA_INVALIDO).
    expect(codigo(() => calc(maria1, [{ esquema: 'anual', tag: tag('10000001', 'maria', 'residente', '2026-12'), desde: '2026-12' }]))).toBe('MES_YA_PAGADO');
    expect(codigo(() => calc(maria1, [{ esquema: 'anual', tag: maria1, desde: '2027-01' }]))).toBe('ESQUEMA_INVALIDO');
    expect(codigo(() => calc(maria2, [{ esquema: 'mensual', tag: maria2, desde: '2026-10', meses: 1 }, { esquema: 'anual', tag: maria2, desde: '2026-12' }]))).toBe('ESQUEMA_INVALIDO');
    // Discriminante: sin el inicio congelado (la caja), la regla de siempre: ese mismo día, la anualidad sin sus vencidas es ADEUDO_PENDIENTE.
    expect(codigo(() => calc(maria1, [{ esquema: 'anual', tag: maria1 }]))).toBe('ADEUDO_PENDIENTE');
  });

  it('spec 024: la promo solo toca el renglón anual; las mensualidades no cambian', () => {
    const promo: ContextoCobro = { ...ctx, mesRegalo: METODOS_CAJA };
    const mens = base({ renglones: [{ esquema: 'mensual', tag: maria1, desde: '2026-12', meses: 2 }] });
    expect(calcularTicket(mens, promo).totalCentavos).toBe(18000);
    expect(calcularTicket({ ...mens, metodo: 'tarjeta' }, promo).totalCentavos).toBe(18000);
    // Mensualidades vencidas + anualidad: solo la anualidad lleva el regalo.
    const t = calcularTicket(base({ renglones: [{ esquema: 'mensual', tag: maria2, desde: '2026-10', meses: 2 }, { esquema: 'anual', tag: maria2 }] }), promo);
    expect(t.renglones.map((x) => [x.tipo, x.mesesCubiertos, x.mesesCobrados])).toEqual([['mensual', 2, 2], ['anual', 12, 11]]);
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

  it('AC-87 (con descuento libre, spec 006): $30.00 menos sobre ($90 + $200 + $30) con factura: $290.00 × 1.16 = $336.40', () => {
    const t = calcularTicket(
      base({
        renglones: [{ esquema: 'mensual', tag: tag('10000005', 'maria', 'residente', null), desde: '2026-12', meses: 1 }],
        extras: [
          { tipo: 'nuevo_tag', cantidad: 1 },
          { tipo: 'porta_tag', cantidad: 1 },
        ],
        requiereFactura: true,
        descuento: { alcance: 'total', centavos: 3000, motivo: 'porta tag de cortesía' },
      }),
      ctx,
    );
    expect([t.descuentoCentavos, t.baseIvaCentavos, t.totalCentavos]).toEqual([3000, 29000, 33640]);
  });

  it('AC-14: un total de cero se rechaza', () => {
    expect(codigo(() => calcularTicket(base({}), ctx))).toBe('TOTAL_NO_POSITIVO');
    // Spec 042: $0 solo en una entrega con un TAG sin cobrar; `sinCobro` sin entrega se cobra, y una entrega no regala meses.
    const sinCobro = [{ tipo: 'nuevo_tag' as const, cantidad: 1, sinCobro: true }];
    expect(calcularTicket(base({ extras: sinCobro, entrega: true }), ctx).totalCentavos).toBe(0);
    expect(calcularTicket(base({ extras: sinCobro }), ctx).totalCentavos).toBeGreaterThan(0);
    expect(codigo(() => calcularTicket(base({ entrega: true }), ctx))).toBe('TOTAL_NO_POSITIVO');
  });

  describe('spec 006 AC-1: descuento libre', () => {
    const motivo = 'cliente frecuente';
    const m1 = { esquema: 'mensual' as const, tag: maria1, desde: '2026-12', meses: 1 }; // $90.00
    const m2 = { esquema: 'mensual' as const, tag: maria2, desde: '2026-10', meses: 3 }; // $270.00
    const porta = { tipo: 'porta_tag' as const, cantidad: 1 }; // $30.00

    it('del total: resta del subtotal y deja los extras', () => {
      const t = calcularTicket(base({ renglones: [m2], extras: [porta], descuento: { alcance: 'total', centavos: 5000, motivo } }), ctx);
      expect([t.descuentoCentavos, t.subtotalCentavos, t.extrasCentavos, t.baseIvaCentavos, t.totalCentavos]).toEqual([5000, 22000, 3000, 25000, 25000]);
    });

    it('ajuste + extras: resta primero del subtotal y después de los extras, sin negativos', () => {
      const t = calcularTicket(
        base({ renglones: [m1], extras: [porta], ajuste: { centavos: 1000, motivo: 'anterior' }, requiereFactura: true, descuento: { alcance: 'total', centavos: 11000, motivo } }),
        ctx,
      );
      expect([t.ajusteCentavos, t.descuentoCentavos, t.subtotalCentavos, t.extrasCentavos, t.baseIvaCentavos, t.ivaCentavos, t.totalCentavos]).toEqual([1000, 11000, 0, 2000, 2000, 320, 2320]);
      // B-2: base = renglones + ajuste − descuento
      expect(t.baseIvaCentavos).toBe(9000 + 3000 + 1000 - 11000);
    });

    it('tope del total: mensualidades + ajuste + extras − 1 (el total final queda > 0); pasarse es 422 con el máximo, nunca se topa', () => {
      const b = (centavos: number) => base({ renglones: [m2], extras: [porta], descuento: { alcance: 'total', centavos, motivo } });
      expect(calcularTicket(b(29999), ctx).totalCentavos).toBe(1);
      const e = falla(() => calcularTicket(b(30000), ctx));
      expect([e.codigo, e.detalles]).toEqual(['DESCUENTO_EXCEDE', { maximoCentavos: 29999 }]);
      expect(falla(() => calcularTicket(b(99999), ctx)).detalles).toEqual({ maximoCentavos: 29999 });
      // con factura, la base de 1 centavo no genera IVA y el total sigue siendo > 0
      expect(calcularTicket({ ...b(29999), requiereFactura: true }, ctx).totalCentavos).toBe(1);
      // sin nada que cobrar, el máximo es 0
      expect(falla(() => calcularTicket(base({ descuento: { alcance: 'total', centavos: 1, motivo } }), ctx)).detalles).toEqual({ maximoCentavos: 0 });
    });

    it('por TAG: un monto por TAG, sumados', () => {
      const t = calcularTicket(base({ renglones: [m1, m2], descuento: { alcance: 'tags', porTag: [{ tagId: '10000001', centavos: 1000 }, { tagId: '10000002', centavos: 2000 }], motivo } }), ctx);
      expect([t.descuentoCentavos, t.subtotalCentavos, t.totalCentavos]).toEqual([3000, 33000, 33000]);
      // un TAG puede quedar en cero si el ticket conserva algo que cobrar
      expect(calcularTicket(base({ renglones: [m1, m2], descuento: { alcance: 'tags', porTag: [{ tagId: '10000001', centavos: 9000 }], motivo } }), ctx).totalCentavos).toBe(27000);
    });

    it('tope por TAG: lo que paga ese TAG; pasarse es 422 con tagId y máximo', () => {
      const e = falla(() => calcularTicket(base({ renglones: [m1, m2], descuento: { alcance: 'tags', porTag: [{ tagId: '10000002', centavos: 100 }, { tagId: '10000001', centavos: 9001 }], motivo } }), ctx));
      expect([e.codigo, e.detalles]).toEqual(['DESCUENTO_EXCEDE', { tagId: '10000001', maximoCentavos: 9000 }]);
      // todos los TAGs al 100 % dejan el total en cero: también se rechaza, con el máximo del ticket
      const todo = falla(() => calcularTicket(base({ renglones: [m1], descuento: { alcance: 'tags', porTag: [{ tagId: '10000001', centavos: 9000 }], motivo } }), ctx));
      expect([todo.codigo, todo.detalles]).toEqual(['DESCUENTO_EXCEDE', { maximoCentavos: 8999 }]);
    });

    it('TAG ajeno, repetido o que solo lleva reposición se rechaza', () => {
      const d = (porTag: { tagId: string; centavos: number }[]) => ({ alcance: 'tags' as const, porTag, motivo });
      const ajeno = falla(() => calcularTicket(base({ renglones: [m1], descuento: d([{ tagId: '10000003', centavos: 100 }]) }), ctx));
      expect([ajeno.codigo, ajeno.detalles]).toEqual(['DESCUENTO_TAG_INVALIDO', { tagId: '10000003' }]);
      expect(codigo(() => calcularTicket(base({ renglones: [m1, m2], descuento: d([{ tagId: '10000001', centavos: 100 }, { tagId: '10000001', centavos: 100 }]) }), ctx))).toBe('DESCUENTO_TAG_INVALIDO');
      const soloReposicion = base({ renglones: [m2], extras: [{ tipo: 'reposicion', cantidad: 1, tagId: '10000001' }], descuento: d([{ tagId: '10000001', centavos: 100 }]) });
      expect(falla(() => calcularTicket(soloReposicion, ctx)).detalles).toEqual({ tagId: '10000001' });
    });

    it('sin justificación: 422 MOTIVO_REQUERIDO', () => {
      expect(codigo(() => calcularTicket(base({ renglones: [m1], descuento: { alcance: 'total', centavos: 100 } }), ctx))).toBe('MOTIVO_REQUERIDO');
      expect(codigo(() => calcularTicket(base({ renglones: [m1], descuento: { alcance: 'tags', porTag: [{ tagId: '10000001', centavos: 100 }], motivo: '   ' } }), ctx))).toBe('MOTIVO_REQUERIDO');
    });

    it('montos que no son enteros positivos, o sin TAGs, se rechazan', () => {
      for (const centavos of [0, -100, 1.5]) {
        expect(codigo(() => calcularTicket(base({ renglones: [m1], descuento: { alcance: 'total', centavos, motivo } }), ctx))).toBe('ESQUEMA_INVALIDO');
      }
      expect(codigo(() => calcularTicket(base({ renglones: [m1], descuento: { alcance: 'tags', porTag: [], motivo } }), ctx))).toBe('ESQUEMA_INVALIDO');
    });

    it('anualidad + vencidas: el tope del TAG suma ambos renglones', () => {
      const t6 = tag('10000006', 'maria', 'residente', '2026-08');
      const renglones = [{ esquema: 'mensual' as const, tag: t6, desde: '2026-09', meses: 3 }, { esquema: 'anual' as const, tag: t6 }]; // $270 + $1,080
      const d = (centavos: number) => base({ renglones, descuento: { alcance: 'tags', porTag: [{ tagId: '10000006', centavos }], motivo } });
      expect(calcularTicket(d(100000), ctx).totalCentavos).toBe(35000);
      expect(falla(() => calcularTicket(d(135000), ctx)).detalles).toEqual({ maximoCentavos: 134999 });
      expect(falla(() => calcularTicket(d(135001), ctx)).detalles).toEqual({ tagId: '10000006', maximoCentavos: 135000 });
    });
  });

  it('AC-45: el mes ya pagado se rechaza y los meses deben ser consecutivos', () => {
    expect(codigo(() => calcularTicket(base({ renglones: [{ esquema: 'mensual', tag: ana, desde: '2026-12', meses: 1 }] }), ctx))).toBe('MES_YA_PAGADO');
    expect(codigo(() => calcularTicket(base({ renglones: [{ esquema: 'mensual', tag: ana, desde: '2027-02', meses: 1 }] }), ctx))).toBe('ESQUEMA_INVALIDO');
  });

  it('AC-88: dos meses para 10000003 lo dejan en feb 2027; anualidad para 10000001, en nov 2027; ciclo para escolar sin pago, en jul 2027', () => {
    expect(calcularTicket(base({ renglones: [{ esquema: 'mensual', tag: ana, desde: '2027-01', meses: 2 }] }), ctx).tags[0].pagadoHastaNuevo).toBe('2027-02');
    expect(calcularTicket(base({ renglones: [{ esquema: 'anual', tag: maria1 }] }), ctx).tags[0].pagadoHastaNuevo).toBe('2027-11');
    const ciclo = calcularTicket(base({ renglones: [{ esquema: 'ciclo', tag: escolarSinPago, vigenteHasta: '2027-07-31', cicloId: 'c1' }] }), ctx);
    expect(ciclo.tags[0]).toMatchObject({ pagadoHastaNuevo: '2027-07', pagadoHastaAnterior: null });
    expect(ciclo.renglones[0]).toMatchObject({ desdeMes: '2026-12', hastaMes: '2027-07', mesesCubiertos: 8, importeCentavos: 20000, cicloId: 'c1', vigenteHasta: '2027-07-31' });
  });

  it('AC-85: Luis al 2027-06-10 cobra $200.00 hasta 2028-07-31 y queda pagado hasta jul 2028', () => {
    const t = calcularTicket(base({ renglones: [{ esquema: 'ciclo', tag: luis, vigenteHasta: '2028-07-31' }] }), { ...ctx, hoy: '2027-06-10' });
    expect(t.totalCentavos).toBe(20000);
    expect(t.tags[0].pagadoHastaNuevo).toBe('2028-07');
    expect(t.renglones[0]).toMatchObject({ desdeMes: '2027-08', vigenteHasta: '2028-07-31' });
  });

  it('AC-85: el cajero cambia la fecha a 2027-03-31 (precio $200.00, pagado hasta mar 2027) y las fechas inválidas se rechazan con el rango', () => {
    const r = (vigenteHasta: string) => base({ renglones: [{ esquema: 'ciclo', tag: escolarSinPago, vigenteHasta }] });
    const t = calcularTicket(r('2027-03-31'), ctx);
    expect([t.totalCentavos, t.tags[0].pagadoHastaNuevo, t.tags[0].estadoNuevo]).toEqual([20000, '2027-03', 'OK']);
    for (const mala of ['2026-12-01', '2026-12-05', '2028-01-31', '2027-12-06', '2027-02-30', '', 'mar 2027']) {
      expect([mala, codigo(() => calcularTicket(r(mala), ctx))]).toEqual([mala, 'VIGENCIA_INVALIDA']);
    }
    expect(calcularTicket(r('2027-12-05'), ctx).tags[0].pagadoHastaNuevo).toBe('2027-12'); // justo el tope de 12 meses
    expect(falla(() => calcularTicket(r('2028-01-31'), ctx)).detalles).toEqual({ tagId: '10000021', min: '2026-12-06', max: '2027-12-05' });
  });

  it('AC-85: no hace falta un ciclo configurado y manda el tope de la privada', () => {
    const corto = { ...ctx, topeVigenciaEscolarMeses: 3 };
    const r = (vigenteHasta: string) => base({ renglones: [{ esquema: 'ciclo', tag: escolarSinPago, vigenteHasta }] });
    expect(calcularTicket(r('2027-03-05'), corto).totalCentavos).toBe(20000);
    expect(codigo(() => calcularTicket(r('2027-03-06'), corto))).toBe('VIGENCIA_INVALIDA');
  });

  it('AC-85: la fecha debe pasar del fin del pagado hasta, y un escolar vencido arranca hoy', () => {
    const r = (vigenteHasta: string, c = ctx) => calcularTicket(base({ renglones: [{ esquema: 'ciclo', tag: luis, vigenteHasta }] }), c);
    expect(codigo(() => r('2027-07-31'))).toBe('VIGENCIA_INVALIDA'); // ya está pagado hasta jul 2027
    // spec 007 (D-8): jul 2027 cubre el 1 de ago, así que inicio 2027-08-02 + 12 meses = 2028-08-02 (antes 08-01)
    expect(codigo(() => r('2028-08-03'))).toBe('VIGENCIA_INVALIDA');
    expect(codigo(() => r('2027-08-01'))).toBe('VIGENCIA_INVALIDA'); // ese día ya está cubierto
    expect(r('2028-08-02').tags[0].pagadoHastaNuevo).toBe('2028-08');
    const vencido = r('2028-01-31', { ...ctx, hoy: '2027-10-15' }); // venció en jul: arranca hoy
    expect(vencido.renglones[0]).toMatchObject({ desdeMes: '2027-10', hastaMes: '2028-01', mesesCubiertos: 4 });
  });

  it('AC-81: visita programada, escolar por mes o anualidad, y ciclo para residente se rechazan', () => {
    expect(codigo(() => calcularTicket(base({ renglones: [{ esquema: 'mensual', tag: visita, desde: '2026-12', meses: 1 }] }), ctx))).toBe('TAG_SIN_COBRO');
    expect(codigo(() => calcularTicket(base({ renglones: [{ esquema: 'mensual', tag: luis, desde: '2027-08', meses: 1 }] }), ctx))).toBe('ESQUEMA_INVALIDO');
    expect(codigo(() => calcularTicket(base({ renglones: [{ esquema: 'anual', tag: luis }] }), ctx))).toBe('ESQUEMA_INVALIDO');
    expect(codigo(() => calcularTicket(base({ renglones: [{ esquema: 'ciclo', tag: ana, vigenteHasta: '2027-07-31' }] }), ctx))).toBe('ESQUEMA_INVALIDO');
    // sí se le puede cobrar la reposición ($150.00)
    expect(calcularTicket(base({ extras: [{ tipo: 'reposicion', cantidad: 1, tagId: '10000040' }] }), ctx).totalCentavos).toBe(15000);
  });

  it('AC-81: la anualidad es solo para residentes (proveedor, escolar y personal especial); sus mensualidades sí se cobran', () => {
    for (const otro of [jardines, luis, tag('p', 'x', 'personal_especial', null)]) {
      expect(codigo(() => calcularTicket(base({ renglones: [{ esquema: 'anual', tag: otro }] }), ctx))).toBe('ESQUEMA_INVALIDO');
    }
    expect(calcularTicket(base({ renglones: [{ esquema: 'mensual', tag: jardines, desde: '2026-12', meses: 3 }] }), ctx).totalCentavos).toBe(34500);
    const conMensual = [{ esquema: 'anual' as const, tag: jardines }, { esquema: 'mensual' as const, tag: jardines, desde: '2026-12', meses: 1 }];
    expect(codigo(() => calcularTicket(base({ renglones: conMensual }), ctx))).toBe('ESQUEMA_INVALIDO');
  });

  it('AC-109: cancelado o pendiente de activar no se cobra (spec 017: SACADO ya no existe)', () => {
    const r = (estadoAdmin: 'cancelado' | 'pendiente_activar') =>
      base({ renglones: [{ esquema: 'mensual', tag: { ...ana, estadoAdmin }, desde: '2027-01', meses: 1 }] });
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

  it('AC-41: la anualidad de un TAG sin pago empieza en el mes en curso; la de uno pagado a futuro, al mes siguiente', () => {
    const t = calcularTicket(base({ renglones: [{ esquema: 'anual', tag: tag('n', 'x', 'residente', null) }] }), ctx);
    expect(t.tags[0]).toMatchObject({ pagadoHastaAnterior: null, pagadoHastaNuevo: '2027-11' });
    expect(t.renglones[0]).toMatchObject({ desdeMes: '2026-12', hastaMes: '2027-11', mesesCubiertos: 12 });
    expect(calcularTicket(base({ renglones: [{ esquema: 'anual', tag: ana }] }), ctx).renglones[0]).toMatchObject({ desdeMes: '2027-01', hastaMes: '2027-12' });
  });

  it('inicio de la anualidad y meses vencidos', () => {
    expect(inicioAnualidad(null, HOY, 1)).toBe('2026-12');
    expect(inicioAnualidad('2026-08', HOY, 1)).toBe('2026-12');
    expect(inicioAnualidad('2026-12', HOY, 1)).toBe('2027-01');
    expect(mesesVencidos(null, HOY, 1)).toBeNull();
    expect(mesesVencidos('2026-11', HOY, 1)).toBeNull();
    expect(mesesVencidos('2026-08-01', HOY, 1)).toEqual({ desde: '2026-09', meses: 3 });
  });

  describe('spec 007: anclado al día de inicio (hoy 2026-12-05 cae en el periodo 2026-11 con día 15)', () => {
    const c15 = { ...ctx, diaInicio: 15 };
    it('inicio de la anualidad y meses vencidos usan el periodo en curso', () => {
      expect(inicioAnualidad(null, HOY, 15)).toBe('2026-11');
      expect(inicioAnualidad('2026-08', HOY, 15)).toBe('2026-11');
      expect(mesesVencidos('2026-08-01', HOY, 15)).toEqual({ desde: '2026-09', meses: 2 });
      expect(mesesVencidos('2026-10', HOY, 15)).toBeNull();
    });
    it('el estado nuevo del ticket se calcula con el día de inicio', () => {
      const r = { renglones: [{ esquema: 'mensual' as const, tag: maria1, desde: '2026-12', meses: 1 }] };
      expect(calcularTicket(base(r), ctx).tags[0].estadoNuevo).toBe('AVISAR');
      expect(calcularTicket(base(r), c15).tags[0].estadoNuevo).toBe('OK'); // vence el 2027-01-14
    });
    it('anualidad con día 15: arranca en el periodo en curso y exige los vencidos por periodo', () => {
      const t = calcularTicket(base({ renglones: [{ esquema: 'anual', tag: tag('n', 'x', 'residente', null) }] }), c15);
      expect(t.renglones[0]).toMatchObject({ desdeMes: '2026-11', hastaMes: '2027-10' });
      const t6 = tag('10000006', 'maria', 'residente', '2026-08');
      expect(falla(() => calcularTicket(base({ renglones: [{ esquema: 'anual', tag: t6 }] }), c15)).detalles).toEqual({ tagId: '10000006', desde: '2026-09', meses: 2 });
    });
    it('D-4: el ciclo escolar cubre del periodo del inicio al periodo de "Vigente hasta"', () => {
      const r = { renglones: [{ esquema: 'ciclo' as const, tag: escolarSinPago, vigenteHasta: '2027-07-31' }] };
      expect(calcularTicket(base(r), ctx).renglones[0]).toMatchObject({ desdeMes: '2026-12', hastaMes: '2027-07', mesesCubiertos: 8 });
      expect(calcularTicket(base(r), c15).renglones[0]).toMatchObject({ desdeMes: '2026-11', hastaMes: '2027-07', mesesCubiertos: 9 });
      expect(calcularTicket(base({ renglones: [{ esquema: 'ciclo', tag: escolarSinPago, vigenteHasta: '2027-07-10' }] }), c15).renglones[0]).toMatchObject({ hastaMes: '2027-06' });
    });
  });

  describe('AC-119: la anualidad no perdona los meses vencidos', () => {
    const t6 = tag('10000006', 'maria', 'residente', '2026-08');
    const mens = { esquema: 'mensual' as const, tag: t6, desde: '2026-09', meses: 3 };
    const anual = { esquema: 'anual' as const, tag: t6 };

    it('trae primero 3 mensualidades y luego la anualidad: $1,350.00 con cualquier método', () => {
      const t = calcularTicket(base({ renglones: [anual, mens] }), ctx);
      expect(t.totalCentavos).toBe(135000);
      expect(t.renglones.map((l) => [l.tipo, l.desdeMes, l.hastaMes, l.importeCentavos, l.pagadoHastaAnterior])).toEqual([
        ['mensual', '2026-09', '2026-11', 27000, '2026-08'],
        ['anual', '2026-12', '2027-11', 108000, '2026-11'],
      ]);
      expect(t.tags).toEqual([{ tagId: '10000006', pagadoHastaAnterior: '2026-08', pagadoHastaNuevo: '2027-11', estadoNuevo: 'OK' }]);
      expect(calcularTicket(base({ renglones: [mens, anual], metodo: 'tarjeta' }), ctx).totalCentavos).toBe(135000); // ya no hay "sin promoción"
    });

    it('no se puede quitar una mensualidad vencida y conservar la anualidad', () => {
      expect(codigo(() => calcularTicket(base({ renglones: [anual] }), ctx))).toBe('ADEUDO_PENDIENTE');
      expect(codigo(() => calcularTicket(base({ renglones: [anual, { ...mens, meses: 2 }] }), ctx))).toBe('ADEUDO_PENDIENTE');
      expect(falla(() => calcularTicket(base({ renglones: [anual] }), ctx)).detalles).toEqual({ tagId: '10000006', desde: '2026-09', meses: 3 });
    });

    it('las mensualidades que sobran o no empiezan donde deben, se rechazan', () => {
      expect(codigo(() => calcularTicket(base({ renglones: [anual, { ...mens, meses: 4 }] }), ctx))).toBe('ESQUEMA_INVALIDO');
      expect(codigo(() => calcularTicket(base({ renglones: [anual, { ...mens, desde: '2026-10' }] }), ctx))).toBe('ESQUEMA_INVALIDO');
      const alCorriente = { esquema: 'mensual' as const, tag: maria1, desde: '2026-12', meses: 1 };
      expect(codigo(() => calcularTicket(base({ renglones: [{ esquema: 'anual', tag: maria1 }, alCorriente] }), ctx))).toBe('ESQUEMA_INVALIDO');
    });
  });

  describe('spec 033: porta TAG gratis (D-1, D-2)', () => {
    // TARIFA_NORTE: mes $90, TAG nuevo $200, porta TAG $30. Un TAG nuevo con su primer mes: 200 + 90 = $290 sin porta TAG.
    const nuevo = tag('alta:0', 'nuevo', 'residente', null);
    const nuevo2 = tag('alta:1', 'nuevo', 'residente', null);
    const con = (extras: BorradorTicket['extras'], tags = [nuevo], c: Partial<ContextoCobro> = {}) =>
      calcularTicket(
        base({ renglones: tags.map((t) => ({ esquema: 'mensual' as const, tag: t, desde: '2026-12', meses: 1 })), extras: [{ tipo: 'nuevo_tag', cantidad: tags.length }, ...(extras ?? [])] }),
        { ...ctx, ...c },
      );
    const portas = (t: ReturnType<typeof con>) => t.renglones.filter((r) => r.tipo === 'porta_tag').map((r) => [r.cantidad, r.precioUnitarioCentavos, r.importeCentavos]);

    it('AC-1: sin promo, el del TAG nuevo y el suelto se cobran completos y en un solo renglón, igual que antes', () => {
      const viejo = con([{ tipo: 'porta_tag', cantidad: 1 }]);
      const nuevoCampo = con([{ tipo: 'porta_tag', cantidad: 1, deTagNuevo: true }]);
      expect([viejo.totalCentavos, portas(viejo)]).toEqual([32000, [[1, 3000, 3000]]]);
      expect(nuevoCampo).toEqual(viejo);
      expect(portas(con([{ tipo: 'porta_tag', cantidad: 1, deTagNuevo: true }, { tipo: 'porta_tag', cantidad: 2 }]))).toEqual([[3, 3000, 9000]]);
    });

    it('AC-2: con la promo, el del TAG nuevo sale en $0 con el precio de tarifa', () => {
      const t = con([{ tipo: 'porta_tag', cantidad: 1, deTagNuevo: true }], [nuevo], { portaTagGratis: METODOS_CAJA });
      expect([t.totalCentavos, t.extrasCentavos, portas(t)]).toEqual([29000, 20000, [[1, 3000, 0]]]);
    });

    it('AC-3: dos TAGs nuevos y un suelto: el regalado primero ($0) y el suelto después ($30); suma 61000 con los dos meses', () => {
      const t = con([{ tipo: 'porta_tag', cantidad: 2, deTagNuevo: true }, { tipo: 'porta_tag', cantidad: 1 }], [nuevo, nuevo2], { portaTagGratis: METODOS_CAJA });
      expect([t.totalCentavos, portas(t)]).toEqual([61000, [[2, 3000, 0], [1, 3000, 3000]]]);
      // El orden de los extras en el borrador no cambia el del resultado: el regalado va primero.
      const alReves = con([{ tipo: 'porta_tag', cantidad: 1 }, { tipo: 'porta_tag', cantidad: 2, deTagNuevo: true }], [nuevo, nuevo2], { portaTagGratis: METODOS_CAJA });
      expect(portas(alReves)).toEqual([[2, 3000, 0], [1, 3000, 3000]]);
    });

    it('el porta TAG gratis aplica solo con los métodos que acepta la promo: con otro método se cobra completo, en un solo renglón', () => {
      const extras: BorradorTicket['extras'] = [{ tipo: 'porta_tag', cantidad: 1, deTagNuevo: true }];
      const efectivo = con(extras, [nuevo], { portaTagGratis: ['efectivo'] });
      expect([efectivo.totalCentavos, portas(efectivo)]).toEqual([29000, [[1, 3000, 0]]]);
      const conTarjeta = calcularTicket(
        base({ metodo: 'tarjeta', renglones: [{ esquema: 'mensual', tag: nuevo, desde: '2026-12', meses: 1 }], extras: [{ tipo: 'nuevo_tag', cantidad: 1 }, ...extras] }),
        { ...ctx, portaTagGratis: ['efectivo'] },
      );
      expect([conTarjeta.totalCentavos, portas(conTarjeta)]).toEqual([32000, [[1, 3000, 3000]]]);
    });

    it('AC-5: el suelto jamás sale gratis, con la promo vigente y sin portaTagNuevo', () => {
      const t = con([{ tipo: 'porta_tag', cantidad: 3 }], [nuevo], { portaTagGratis: METODOS_CAJA });
      expect([t.totalCentavos, portas(t)]).toEqual([38000, [[3, 3000, 9000]]]);
    });

    it('la tarifa del porta TAG en $0 no abre un renglón aparte: sale en $0 como siempre y no es regalo', () => {
      const t = con([{ tipo: 'porta_tag', cantidad: 1, deTagNuevo: true }], [nuevo], { portaTagGratis: METODOS_CAJA, tarifa: { ...TARIFA_NORTE, portaTag: 0 } });
      expect(portas(t)).toEqual([[1, 0, 0]]);
      expect(piezasDeRegalo(t.renglones.find((r) => r.tipo === 'porta_tag') as RenglonCalculado)).toBe(0);
    });

    it('las piezas de regalo salen del renglón: solo el regalado cuenta', () => {
      const t = con([{ tipo: 'porta_tag', cantidad: 2, deTagNuevo: true }, { tipo: 'porta_tag', cantidad: 1 }], [nuevo, nuevo2], { portaTagGratis: METODOS_CAJA });
      expect(t.renglones.filter((r) => r.tipo === 'porta_tag').map(piezasDeRegalo)).toEqual([2, 0]);
    });

    it('el descuento libre se combina: el tope baja porque el porta TAG gratis suma $0 (AC-10 en el núcleo)', () => {
      const extras: BorradorTicket['extras'] = [{ tipo: 'porta_tag', cantidad: 1, deTagNuevo: true }];
      const d = (centavos: number) => base({ renglones: [{ esquema: 'mensual', tag: nuevo, desde: '2026-12', meses: 1 }], extras: [{ tipo: 'nuevo_tag', cantidad: 1 }, ...extras], descuento: { alcance: 'total', centavos, motivo: 'cortesía' } });
      // Con la promo el tope es 29000 - 1; sin ella, 32000 - 1.
      expect(calcularTicket(d(28999), { ...ctx, portaTagGratis: METODOS_CAJA }).totalCentavos).toBe(1);
      expect(codigo(() => calcularTicket(d(29000), { ...ctx, portaTagGratis: METODOS_CAJA }))).toBe('DESCUENTO_EXCEDE');
      expect(calcularTicket(d(29000), ctx).totalCentavos).toBe(3000);
    });

    it('solo el porta TAG gratis: total en cero, TOTAL_NO_POSITIVO', () => {
      expect(codigo(() => calcularTicket(base({ extras: [{ tipo: 'porta_tag', cantidad: 1, deTagNuevo: true }] }), { ...ctx, portaTagGratis: METODOS_CAJA }))).toBe('TOTAL_NO_POSITIVO');
    });
  });
});
