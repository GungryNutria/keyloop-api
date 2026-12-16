import { HOY, TARIFA_NORTE, tag } from '../../test/f1-core';
import { casaDispareja, cubiertoPorCasa, pagadoInicialCasa, TagEnCasa, verificarCuotaInicial } from './casa';
import { ErrorNegocio } from './errores';
import { proponerCuotaCasa } from './propuesta';
import { BorradorTicket, calcularTicket, ContextoCobro, CuotaCasa } from './ticket';

/** Spec 008: cobro por casa en el núcleo (R-2, R-4, R-5; P-1, P-6, P-12, P-13). Casa U con cuota de $250.00. */
const ctx: ContextoCobro = {
  tarifa: { ...TARIFA_NORTE, mensualUnidad: 25000 },
  hoy: HOY,
  mesesGracia: 1,
  diasAviso: 7,
  metodosActivos: ['efectivo', 'tarjeta'],
  topeVigenciaEscolarMeses: 12,
  diaInicio: 1,
  diasParaPagar: 0,
};
const cuota = (pagadoHasta: string | null, desde: string, meses: number): CuotaCasa => ({ casa: { unidadId: 'U', pagadoHasta }, desde, meses });
const base = (b: Partial<BorradorTicket>): BorradorTicket => ({ renglones: [], metodo: 'efectivo', ...b });
const falla = (f: () => unknown): ErrorNegocio => {
  try {
    f();
  } catch (e) {
    if (e instanceof ErrorNegocio) return e;
    throw e;
  }
  throw new Error('no falló');
};

describe('casa (spec 008)', () => {
  const residente: TagEnCasa = { tipoTitular: 'residente', titularActivo: true, unidadId: 'U', sinCobro: false, estadoAdmin: 'activo' };

  it('P-1: cubre solo TAGs con cobro, no cancelados, de residentes activos con casa y en por_unidad; los sacados también', () => {
    expect(cubiertoPorCasa('por_unidad', residente)).toBe(true);
    expect(cubiertoPorCasa('por_unidad', { ...residente, estadoAdmin: 'sacado' })).toBe(true);
    expect(cubiertoPorCasa('por_unidad', { ...residente, estadoAdmin: 'pendiente_activar' })).toBe(true);
    expect(cubiertoPorCasa('por_tag', residente)).toBe(false);
    expect(cubiertoPorCasa('por_unidad', { ...residente, tipoTitular: 'proveedor' })).toBe(false);
    expect(cubiertoPorCasa('por_unidad', { ...residente, titularActivo: false })).toBe(false);
    expect(cubiertoPorCasa('por_unidad', { ...residente, unidadId: null })).toBe(false);
    expect(cubiertoPorCasa('por_unidad', { ...residente, sinCobro: true })).toBe(false);
    expect(cubiertoPorCasa('por_unidad', { ...residente, estadoAdmin: 'cancelado' })).toBe(false);
  });

  it('P-13: la casa arranca con el pagado más reciente de sus TAGs; sin pagos, nulo; dispareja si difieren', () => {
    expect(pagadoInicialCasa(['2026-08-01', '2026-11', null, '2026-09-01'])).toBe('2026-11');
    expect(pagadoInicialCasa([null, null])).toBeNull();
    expect(pagadoInicialCasa([])).toBeNull();
    expect(casaDispareja(['2026-08-01', '2026-08'])).toBe(false);
    expect(casaDispareja(['2026-08-01', '2026-09-01'])).toBe(true);
    expect(casaDispareja(['2026-08-01', null])).toBe(true);
    expect(casaDispareja([null])).toBe(false);
  });

  it('P-6: casa sin pagos que compra plástico sin cuota ⇒ CUOTA_CASA_REQUERIDA; con cuota, o con pagos, o sin plástico, pasa', () => {
    expect(falla(() => verificarCuotaInicial(null, 1, 0, 'U'))).toMatchObject({ codigo: 'CUOTA_CASA_REQUERIDA', detalles: { unidadId: 'U' } });
    expect(() => verificarCuotaInicial(null, 2, 1, 'U')).not.toThrow();
    expect(() => verificarCuotaInicial('2026-08-01', 1, 0, 'U')).not.toThrow();
    expect(() => verificarCuotaInicial(null, 0, 0, 'U')).not.toThrow();
  });

  it('R-4: 4 cuotas desde sep sobre una casa pagada hasta ago: renglón cuota_unidad, la casa queda en dic (AVISAR) y ningún TAG cambia', () => {
    const t = calcularTicket(base({ cuota: cuota('2026-08-01', '2026-09', 4) }), ctx);
    expect(t.renglones).toEqual([
      { tipo: 'cuota_unidad', unidadId: 'U', desdeMes: '2026-09', hastaMes: '2026-12', mesesCubiertos: 4, mesesCobrados: 4, cantidad: 1, precioUnitarioCentavos: 25000, importeCentavos: 100000, pagadoHastaAnterior: '2026-08' },
    ]);
    expect([t.subtotalCentavos, t.totalCentavos, t.tags]).toEqual([100000, 100000, []]);
    expect(t.casa).toEqual({ unidadId: 'U', pagadoHastaAnterior: '2026-08', pagadoHastaNuevo: '2026-12', estadoNuevo: 'AVISAR' });
  });

  it('R-4: la cuota va consecutiva a lo pagado por la casa (MES_YA_PAGADO, ESQUEMA_INVALIDO con unidadId) y con meses enteros ≥ 1', () => {
    expect(falla(() => calcularTicket(base({ cuota: cuota('2026-08-01', '2026-08', 1) }), ctx))).toMatchObject({ codigo: 'MES_YA_PAGADO', detalles: { unidadId: 'U', mes: '2026-08' } });
    expect(falla(() => calcularTicket(base({ cuota: cuota('2026-08-01', '2026-10', 1) }), ctx))).toMatchObject({ codigo: 'ESQUEMA_INVALIDO', detalles: { unidadId: 'U' } });
    expect(falla(() => calcularTicket(base({ cuota: cuota(null, '2026-12', 0) }), ctx))).toMatchObject({ codigo: 'ESQUEMA_INVALIDO', detalles: { unidadId: 'U' } });
    expect(falla(() => calcularTicket(base({ cuota: cuota(null, '2026-12', 1.5) }), ctx)).codigo).toBe('ESQUEMA_INVALIDO');
  });

  it('casa sin pagos: cualquier mes inicial vale (como la mensualidad); la cuota sin precio en la tarifa vale $0 ⇒ TOTAL_NO_POSITIVO', () => {
    const t = calcularTicket(base({ cuota: cuota(null, '2026-12', 1) }), ctx);
    expect(t.casa).toEqual({ unidadId: 'U', pagadoHastaAnterior: null, pagadoHastaNuevo: '2026-12', estadoNuevo: 'AVISAR' });
    const sinPrecio = { ...ctx, tarifa: TARIFA_NORTE };
    expect(falla(() => calcularTicket(base({ cuota: cuota(null, '2026-12', 1) }), sinPrecio)).codigo).toBe('TOTAL_NO_POSITIVO');
  });

  it('cuota + plásticos: la cuota va primero, luego los TAGs nuevos; el total suma los dos', () => {
    const t = calcularTicket(base({ cuota: cuota('2026-11-01', '2026-12', 1), extras: [{ tipo: 'nuevo_tag', cantidad: 2 }] }), ctx);
    expect(t.renglones.map((r) => [r.tipo, r.importeCentavos])).toEqual([['cuota_unidad', 25000], ['nuevo_tag', 40000]]);
    expect([t.subtotalCentavos, t.extrasCentavos, t.totalCentavos]).toEqual([25000, 40000, 65000]);
  });

  it('P-12: a la cuota le aplica el descuento del total; el descuento por TAG no tiene TAG al que aplicar', () => {
    const t = calcularTicket(base({ cuota: cuota('2026-11-01', '2026-12', 2), descuento: { alcance: 'total', centavos: 10000, motivo: 'Cortesía' } }), { ...ctx, hoy: '2027-01-05' });
    expect([t.descuentoCentavos, t.subtotalCentavos, t.totalCentavos]).toEqual([10000, 40000, 40000]);
    const porTag = () => calcularTicket(base({ cuota: cuota('2026-11-01', '2026-12', 1), descuento: { alcance: 'tags', porTag: [{ tagId: 'X', centavos: 100 }], motivo: 'x' } }), ctx);
    expect(falla(porTag).codigo).toBe('DESCUENTO_TAG_INVALIDO');
  });

  it('R-4/AC-5: la mensualidad, la anualidad o el ciclo de un TAG cubierto por su casa ⇒ 422 TAG_CUBIERTO_POR_CASA', () => {
    const cubierto = tag('10000003', 'ana', 'residente', '2026-12', { cubiertoPorCasa: true });
    for (const r of [{ esquema: 'mensual', tag: cubierto, desde: '2027-01', meses: 1 }, { esquema: 'anual', tag: cubierto }] as BorradorTicket['renglones']) {
      expect(falla(() => calcularTicket(base({ renglones: [r] }), ctx))).toMatchObject({ codigo: 'TAG_CUBIERTO_POR_CASA', detalles: { tagId: '10000003' } });
    }
    // Sin la marca, el mismo TAG se cobra como siempre (por TAG).
    expect(calcularTicket(base({ renglones: [{ esquema: 'mensual', tag: { ...cubierto, cubiertoPorCasa: false }, desde: '2027-01', meses: 1 }] }), ctx).totalCentavos).toBe(9000);
  });

  it('sin cuota el ticket no trae `casa` (por TAG idéntico)', () => {
    const t = calcularTicket(base({ renglones: [{ esquema: 'mensual', tag: tag('10000001', 'maria', 'residente', '2026-11'), desde: '2026-12', meses: 1 }] }), ctx);
    expect('casa' in t).toBe(false);
  });
});

describe('proponerCuotaCasa (spec 008, R-5)', () => {
  const c = { hoy: HOY, mesesGracia: 1, diasAviso: 7, diaInicio: 1, diasParaPagar: 0 };
  it('casa atrasada: de P+1 al periodo en curso; al corriente, el mes siguiente; sin pagos, el periodo en curso', () => {
    expect(proponerCuotaCasa('2026-08-01', c)).toEqual({ estado: 'SUSPENDER', desde: '2026-09', meses: 4 });
    expect(proponerCuotaCasa('2026-12-01', c)).toEqual({ estado: 'AVISAR', desde: '2027-01', meses: 1 });
    expect(proponerCuotaCasa('2027-03', c)).toEqual({ estado: 'OK', desde: '2027-04', meses: 1 });
    expect(proponerCuotaCasa(null, c)).toEqual({ estado: 'SIN_PAGO', desde: '2026-12', meses: 1 });
  });
  it('con día de inicio 15 el periodo en curso del 5 dic es nov (spec 007)', () => {
    expect(proponerCuotaCasa(null, { ...c, diaInicio: 15 })).toEqual({ estado: 'SIN_PAGO', desde: '2026-11', meses: 1 });
    expect(proponerCuotaCasa('2026-09-01', { ...c, diaInicio: 15 })).toMatchObject({ desde: '2026-10', meses: 2 });
  });
});
