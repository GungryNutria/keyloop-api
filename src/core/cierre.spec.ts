import {
  ajustarSaldo, calcularCierre, construirResumen, deltaPosterior, esperadoDelDia, mismoAjuste, reembolsosDelResumen, reembolsosEnEfectivo, saldoInicialDelDia, validarFechaCierre, type CifrasCierre,
} from './cierre';
import { DENOMINACIONES } from './denominaciones';
import { ErrorNegocio } from './errores';

const falla = (f: () => unknown): ErrorNegocio => {
  try {
    f();
  } catch (e) {
    if (e instanceof ErrorNegocio) return e;
    throw e;
  }
  throw new Error('no falló');
};

/** El monto en billetes y monedas (múltiplos de 50 centavos). */
const piezas = (monto: number): Record<string, number> => {
  const d: Record<string, number> = {};
  let resto = monto;
  for (const x of [...DENOMINACIONES].sort((a, b) => b - a)) {
    if (resto >= x) d[x] = Math.floor(resto / x);
    resto %= x;
  }
  return d;
};
/** Las cifras guardadas de un cierre de antes de la spec 053: sin desglose y con saldo = esperado − retiro. */
const ANTERIOR: CifrasCierre = {
  saldoInicial: 135_463, efectivoCobrado: 600_000, gastosEfectivo: 220_000, esperado: 515_463, contado: 515_463, diferencia: 0, retiroBanco: 400_000,
  saldoCalculado: 115_463, ajusteSaldo: 0, saldoAContinuar: 115_463, observaciones: null,
};

const base = { saldoInicial: 135_450, efectivoCobrado: 600_000, gastosEfectivo: 220_000, contado: 515_450, contadoDesglose: piezas(515_450), retiroBanco: 0 };
const contado = (n: number) => ({ contado: n, contadoDesglose: piezas(n) });

describe('cierre de caja: fórmulas (spec 011, R-2; spec 053, D5)', () => {
  it('AC-2: esperado, diferencia 0, saldo calculado = contado − retiro, saldo a continuar = calculado + ajuste', () => {
    const contadoDesglose = { '50000': 10, '10000': 1, '5000': 1, '200': 2, '50': 1 };
    expect(calcularCierre({ ...base, contadoDesglose, retiroBanco: 400_000, retiroDesglose: { '50000': 8 }, retiroRecibe: 'Persona Prueba' })).toEqual({
      saldoInicial: 135_450,
      efectivoCobrado: 600_000,
      gastosEfectivo: 220_000,
      esperado: 515_450,
      contado: 515_450,
      diferencia: 0,
      retiroBanco: 400_000,
      saldoCalculado: 115_450,
      ajusteSaldo: 0,
      saldoAContinuar: 115_450,
      observaciones: null,
      desglose: { contado: contadoDesglose, retiro: { '50000': 8 }, retiroRecibe: 'Persona Prueba', ajuste: null },
    });
  });

  it('acepta un ajuste al cerrar y saldo inicial negativo', () => {
    const c = calcularCierre({ saldoInicial: -500, efectivoCobrado: 0, gastosEfectivo: 0, ...contado(0), retiroBanco: 0, ajusteSaldo: -200, observaciones: 'x' });
    expect([c.esperado, c.diferencia, c.saldoCalculado, c.saldoAContinuar]).toEqual([-500, 500, 0, -200]);
  });

  it('Q5: observaciones obligatorias si hay diferencia (sobrante o faltante); en blanco no cuentan; se guardan recortadas', () => {
    for (const observaciones of [undefined, null, '', '   ']) {
      const e = falla(() => calcularCierre({ ...base, ...contado(515_500), observaciones }));
      expect([e.codigo, e.detalles]).toEqual(['OBSERVACIONES_REQUERIDAS', { diferencia: 50 }]);
    }
    expect(falla(() => calcularCierre({ ...base, ...contado(515_000) })).codigo).toBe('OBSERVACIONES_REQUERIDAS');
    expect(calcularCierre({ ...base, observaciones: '  ' }).observaciones).toBeNull();
    expect(calcularCierre({ ...base, ...contado(514_450), observaciones: '  faltó un billete  ' }).observaciones).toBe('faltó un billete');
  });

  it('AC-2: retiro mayor que el contado → RETIRO_MAYOR_QUE_CONTADO (422); igual al contado se permite', () => {
    const retira = (n: number) => () => calcularCierre({ ...base, retiroBanco: n, retiroDesglose: piezas(n), retiroRecibe: 'Persona Prueba' });
    expect(falla(retira(515_500)).codigo).toBe('RETIRO_MAYOR_QUE_CONTADO');
    expect(retira(515_450)().saldoCalculado).toBe(0);
  });

  it('montos capturados: enteros de centavos no negativos → MONTO_INVALIDO (422); el ajuste puede ser negativo', () => {
    for (const campo of ['contado', 'retiroBanco'] as const) {
      expect(falla(() => calcularCierre({ ...base, [campo]: -1 })).detalles).toEqual({ campo });
      expect(falla(() => calcularCierre({ ...base, [campo]: 1.5 })).codigo).toBe('MONTO_INVALIDO');
    }
    expect(falla(() => calcularCierre({ ...base, ajusteSaldo: Number.NaN })).detalles).toEqual({ campo: 'ajusteSaldo' });
    expect(falla(() => calcularCierre({ ...base, contado: Number.MAX_SAFE_INTEGER + 1 })).codigo).toBe('MONTO_INVALIDO');
  });

  it('D-13: los montos que salen de la base (efectivo, gastos, saldo inicial) inválidos son RangeError (500), no 422', () => {
    for (const campo of ['efectivoCobrado', 'gastosEfectivo'] as const) {
      expect(() => calcularCierre({ ...base, [campo]: -1 })).toThrow(RangeError);
      expect(() => calcularCierre({ ...base, [campo]: 1.5 })).toThrow(RangeError);
    }
    expect(() => calcularCierre({ ...base, saldoInicial: 0.1 })).toThrow(RangeError);
  });
});

describe('ajuste de saldo (D-6)', () => {
  const c = ANTERIOR;

  it('fija el ajuste, recalcula el saldo a continuar sin tocar el resto y devuelve el motivo recortado (D-13)', () => {
    const a = ajustarSaldo(c, -15_463, ' redondeo de caja ');
    expect(a).toEqual({ cifras: { ...c, ajusteSaldo: -15_463, saldoAContinuar: 100_000 }, motivo: 'redondeo de caja' });
    expect(c.ajusteSaldo).toBe(0);
  });

  it('AC-4: sin motivo → MOTIVO_REQUERIDO; ajuste no entero → MONTO_INVALIDO', () => {
    for (const motivo of [undefined, null, '', '  ']) expect(falla(() => ajustarSaldo(c, 100, motivo)).codigo).toBe('MOTIVO_REQUERIDO');
    expect(falla(() => ajustarSaldo(c, 0.5, 'm')).codigo).toBe('MONTO_INVALIDO');
  });
});

describe('fecha del cierre (D-3)', () => {
  it('permite el primer cierre, el día siguiente y saltar días sin cerrar', () => {
    expect(() => validarFechaCierre('2026-12-07', '2026-12-07', null)).not.toThrow();
    expect(() => validarFechaCierre('2026-12-07', '2026-12-08', '2026-12-04')).not.toThrow();
  });

  it('FECHA_FUTURA, DIA_CERRADO y CIERRE_FUERA_DE_ORDEN', () => {
    expect(falla(() => validarFechaCierre('2026-12-09', '2026-12-08', null)).codigo).toBe('FECHA_FUTURA');
    expect(falla(() => validarFechaCierre('2026-12-04', '2026-12-08', '2026-12-04')).codigo).toBe('DIA_CERRADO');
    const e = falla(() => validarFechaCierre('2026-12-03', '2026-12-08', '2026-12-04'));
    expect([e.codigo, e.detalles]).toEqual(['CIERRE_FUERA_DE_ORDEN', { fecha: '2026-12-03', ultimoCierre: '2026-12-04' }]);
  });

  it('fechas mal formadas son error de programación', () => {
    expect(() => validarFechaCierre('2026-02-30', '2026-12-08', null)).toThrow(RangeError);
    expect(() => validarFechaCierre('2026-12-01', '2026-13-01', null)).toThrow(RangeError);
    expect(() => validarFechaCierre('2026-12-01', '2026-12-08', '2026/12/01')).toThrow(RangeError);
  });
});

describe('saldo inicial arrastrado (R-3, D-2)', () => {
  const ultimoCierre = { fecha: '2026-12-04', saldoAContinuar: 135_463 };

  it('AC-2 caso Excel: 1,354.63 + (6,000 − 2,200) del 05/12 = 5,154.63 el 07/12 (06/12 sin movimientos)', () => {
    const s = saldoInicialDelDia('2026-12-07', { tipo: 'arrastre', ultimoCierre, diasSinCerrar: [{ fecha: '2026-12-05', efectivoCobrado: 600_000, gastosEfectivo: 220_000 }] });
    expect(s).toEqual({
      centavos: 515_463,
      origen: 'arrastre',
      desdeCierre: '2026-12-04',
      diasSinCerrar: [{ fecha: '2026-12-05', efectivoCentavos: 600_000, gastosCentavos: 220_000, netoCentavos: 380_000 }],
    });
  });

  it('AC-2: sin días sin cerrar es el saldo a continuar del último cierre', () => {
    expect(saldoInicialDelDia('2026-12-05', { tipo: 'arrastre', ultimoCierre, diasSinCerrar: [] }).centavos).toBe(135_463);
  });

  it('varios días sin cerrar, desordenados y con neto negativo: se ordenan y suman', () => {
    const s = saldoInicialDelDia('2026-12-08', {
      tipo: 'arrastre',
      ultimoCierre,
      diasSinCerrar: [
        { fecha: '2026-12-07', efectivoCobrado: 0, gastosEfectivo: 50_000 },
        { fecha: '2026-12-05', efectivoCobrado: 100_000, gastosEfectivo: 0 },
      ],
    });
    expect(s.diasSinCerrar.map((d) => [d.fecha, d.netoCentavos])).toEqual([['2026-12-05', 100_000], ['2026-12-07', -50_000]]);
    expect(s.centavos).toBe(185_463);
  });

  it('SCRUM-82: sin cierre anterior, la caja inicial de Configuración (también negativa) más los días sin cerrar desde ese día, inclusive', () => {
    const de = (fecha: string, diasSinCerrar: { fecha: string; efectivoCobrado: number; gastosEfectivo: number }[] = []) =>
      saldoInicialDelDia(fecha, { tipo: 'configuracion', caja: { fecha: '2026-12-04', saldoInicial: -30_000 }, diasSinCerrar });
    expect(de('2026-12-04')).toEqual({ centavos: -30_000, origen: 'configuracion', desdeCierre: null, diasSinCerrar: [] });
    expect(de('2026-12-06', [{ fecha: '2026-12-04', efectivoCobrado: 80_000, gastosEfectivo: 10_000 }])).toMatchObject({ centavos: 40_000, origen: 'configuracion', desdeCierre: null, diasSinCerrar: [{ fecha: '2026-12-04', netoCentavos: 70_000 }] });
    expect(() => de('2026-12-03')).toThrow(RangeError);
    expect(() => de('2026-12-06', [{ fecha: '2026-12-03', efectivoCobrado: 1, gastosEfectivo: 0 }])).toThrow(RangeError);
    expect(() => validarFechaCierre('2026-12-04', '2026-12-06', null, '2026-12-04')).not.toThrow();
    expect(falla(() => validarFechaCierre('2026-12-03', '2026-12-06', null, '2026-12-04'))).toMatchObject({ codigo: 'CIERRE_FUERA_DE_ORDEN', detalles: { fecha: '2026-12-03', cajaDesde: '2026-12-04' } });
  });

  it('rechaza días fuera de rango, repetidos, montos inválidos y fecha no posterior al último cierre', () => {
    const arrastre = (fecha: string, dias: { fecha: string; efectivoCobrado: number; gastosEfectivo: number }[]) => () =>
      saldoInicialDelDia(fecha, { tipo: 'arrastre', ultimoCierre, diasSinCerrar: dias });
    const dia = (fecha: string, efectivoCobrado = 0, gastosEfectivo = 0) => ({ fecha, efectivoCobrado, gastosEfectivo });
    expect(arrastre('2026-12-04', [])).toThrow(RangeError);
    expect(arrastre('2026-12-07', [dia('2026-12-04')])).toThrow('fuera de rango');
    expect(arrastre('2026-12-07', [dia('2026-12-07')])).toThrow('fuera de rango');
    expect(arrastre('2026-12-07', [dia('2026-12-05'), dia('2026-12-05')])).toThrow('repetido');
    expect(arrastre('2026-12-07', [dia('2026-12-31x')])).toThrow(RangeError);
    // D-13: el arrastre sale de la base; un monto inválido es RangeError (500).
    expect(arrastre('2026-12-07', [dia('2026-12-05', -1)])).toThrow(RangeError);
    expect(arrastre('2026-12-07', [dia('2026-12-05', 0, 1.5)])).toThrow(RangeError);
    expect(() => saldoInicialDelDia('2026-12-07', { tipo: 'arrastre', ultimoCierre: { fecha: '2026-12-04', saldoAContinuar: 0.5 }, diasSinCerrar: [] })).toThrow(RangeError);
    expect(() => saldoInicialDelDia('2026-12-07', { tipo: 'arrastre', ultimoCierre: { fecha: 'x', saldoAContinuar: 0 }, diasSinCerrar: [] })).toThrow(RangeError);
    expect(() => saldoInicialDelDia('2026-12-7', { tipo: 'configuracion', caja: { fecha: '2026-12-01', saldoInicial: 0 }, diasSinCerrar: [] })).toThrow(RangeError);
  });

  it('SCRUM-82: sin cierre anterior, la caja inicial de Configuración (también negativa) más los días sin cerrar desde ese día, inclusive', () => {
    const de = (fecha: string, diasSinCerrar: { fecha: string; efectivoCobrado: number; gastosEfectivo: number }[] = []) =>
      saldoInicialDelDia(fecha, { tipo: 'configuracion', caja: { fecha: '2026-12-04', saldoInicial: -30_000 }, diasSinCerrar });
    expect(de('2026-12-04')).toEqual({ centavos: -30_000, origen: 'configuracion', desdeCierre: null, diasSinCerrar: [] });
    expect(de('2026-12-06', [{ fecha: '2026-12-04', efectivoCobrado: 80_000, gastosEfectivo: 10_000 }])).toMatchObject({ centavos: 40_000, origen: 'configuracion', desdeCierre: null, diasSinCerrar: [{ fecha: '2026-12-04', netoCentavos: 70_000 }] });
    expect(() => de('2026-12-03')).toThrow(RangeError);
    expect(() => de('2026-12-06', [{ fecha: '2026-12-03', efectivoCobrado: 1, gastosEfectivo: 0 }])).toThrow(RangeError);
    expect(() => validarFechaCierre('2026-12-04', '2026-12-06', null, '2026-12-04')).not.toThrow();
    expect(falla(() => validarFechaCierre('2026-12-03', '2026-12-06', null, '2026-12-04'))).toMatchObject({ codigo: 'CIERRE_FUERA_DE_ORDEN', detalles: { fecha: '2026-12-03', cajaDesde: '2026-12-04' } });
  });
});

describe('snapshot resumen versionado (D-5)', () => {
  const saldoInicial = saldoInicialDelDia('2026-12-07', { tipo: 'configuracion', caja: { fecha: '2026-12-01', saldoInicial: 10_000 }, diasSinCerrar: [] });
  const cifras: CifrasCierre = calcularCierre({ saldoInicial: 10_000, efectivoCobrado: 30_000, gastosEfectivo: 5_000, ...contado(35_000), retiroBanco: 20_000, retiroDesglose: { '20000': 1 }, retiroRecibe: 'Persona Prueba' });
  const tickets = [
    { id: 't1', folio: 1, metodo: 'efectivo' as const, totalCentavos: 10_000 },
    { id: 't2', folio: 2, metodo: 'efectivo' as const, totalCentavos: 20_000 },
    { id: 't3', folio: null, metodo: 'tarjeta' as const, totalCentavos: 7_500 },
  ];
  const gastos = [{ id: 'g1', folio: 1, concepto: 'Garrafón', montoCentavos: 5_000 }];

  it('versión 1 con saldo inicial y origen, cifras, desglose por método (todos, aunque vayan en cero), tickets y gastos', () => {
    const r = construirResumen({ fecha: '2026-12-07', saldoInicial, cifras, tickets, gastos });
    expect(r).toEqual({
      version: 1,
      fecha: '2026-12-07',
      saldoInicial,
      cifras,
      porMetodo: { efectivo: { tickets: 2, centavos: 30_000 }, tarjeta: { tickets: 1, centavos: 7_500 }, transferencia: { tickets: 0, centavos: 0 } },
      tickets,
      gastos,
    });
    expect(r.tickets[0]).not.toBe(tickets[0]);
    expect(JSON.parse(JSON.stringify(r))).toEqual(r);
  });

  it('AC-13 (spec 020 F2): un ticket en línea entra al desglose sin tocar el efectivo; antes tronaba con método desconocido', () => {
    const r = construirResumen({ fecha: '2026-12-07', saldoInicial, cifras, tickets: [...tickets, { id: 't4', folio: 4, metodo: 'en_linea', totalCentavos: 9_000 }], gastos });
    expect(r.porMetodo.en_linea).toEqual({ tickets: 1, centavos: 9_000 });
    expect(r.porMetodo.efectivo).toEqual({ tickets: 2, centavos: 30_000 });
    expect(r.cifras).toBe(cifras);
    // Sin pagos en línea el snapshot es el de siempre: sin la llave.
    expect('en_linea' in construirResumen({ fecha: '2026-12-07', saldoInicial, cifras, tickets, gastos }).porMetodo).toBe(false);
  });

  it('rechaza un snapshot que no cuadra con las cifras', () => {
    const arma = (p: Partial<Parameters<typeof construirResumen>[0]>) => () => construirResumen({ fecha: '2026-12-07', saldoInicial, cifras, tickets, gastos, ...p });
    expect(arma({ tickets: tickets.slice(1) })).toThrow('efectivo cobrado');
    expect(arma({ gastos: [] })).toThrow('gastos en efectivo');
    expect(arma({ saldoInicial: { ...saldoInicial, centavos: 1 } })).toThrow('saldo inicial');
    expect(arma({ fecha: '07/12/2026' })).toThrow(RangeError);
    expect(arma({ tickets: [{ id: 'x', folio: 1, metodo: 'cheque' as never, totalCentavos: 1 }] })).toThrow('método desconocido');
    expect(arma({ tickets: [{ ...tickets[0], totalCentavos: -1 }] })).toThrow(RangeError);
    expect(arma({ gastos: [{ ...gastos[0], montoCentavos: 0.5 }] })).toThrow(RangeError);
  });
});

describe('movimientos posteriores al cierre (D-5, D-12, R-7)', () => {
  const mov = (tipo: 'ticket_anulado' | 'ticket_cobrado' | 'gasto_cancelado', folio: number, metodo: 'efectivo' | 'tarjeta' | 'transferencia' | null, montoCentavos: number, en: string) =>
    ({ tipo, folio, metodo, montoCentavos, en, hora: en.slice(11, 16) });

  it('AC-5: anulado en efectivo resta, cobrado en efectivo suma, gasto cancelado suma; otros métodos en $0.00; orden cronológico', () => {
    const d = deltaPosterior(115_463, [
      mov('gasto_cancelado', 15, null, 4_000, '2026-12-08T03:10:00.000Z'),
      mov('ticket_anulado', 1287, 'efectivo', 9_000, '2026-12-08T03:05:00.000Z'),
      mov('ticket_cobrado', 1290, 'tarjeta', 7_500, '2026-12-08T03:20:00.000Z'),
      mov('ticket_cobrado', 1289, 'efectivo', 12_000, '2026-12-08T03:20:00.000Z'),
      mov('ticket_anulado', 1280, 'transferencia', 5_000, '2026-12-08T03:30:00.000Z'),
    ]);
    expect(d.movimientos.map((x) => [x.tipo, x.folio, x.efectoCentavos, x.hora])).toEqual([
      ['ticket_anulado', 1287, -9_000, '03:05'],
      ['gasto_cancelado', 15, 4_000, '03:10'],
      ['ticket_cobrado', 1289, 12_000, '03:20'],
      ['ticket_cobrado', 1290, 0, '03:20'],
      ['ticket_anulado', 1280, 0, '03:30'],
    ]);
    expect([d.efectoCentavos, d.saldoConMovimientosCentavos]).toEqual([7_000, 122_463]);
  });

  it('AC-13 (spec 020 F2): un pago en línea cobrado o anulado después del cierre sale con efecto 0 (antes, RangeError)', () => {
    const d = deltaPosterior(1_000, [
      { tipo: 'ticket_cobrado', folio: 7, metodo: 'en_linea', montoCentavos: 18_000, en: '2026-12-08T03:20:00.000Z' },
      { tipo: 'ticket_anulado', folio: 3, metodo: 'en_linea', montoCentavos: 9_000, en: '2026-12-08T03:25:00.000Z' },
    ]);
    expect(d.movimientos.map((x) => x.efectoCentavos)).toEqual([0, 0]);
    expect([d.efectoCentavos, d.saldoConMovimientosCentavos]).toEqual([0, 1_000]);
  });

  it('sin movimientos: efecto 0 y el saldo calculado tal cual (no el saldo a continuar con ajuste)', () => {
    expect(deltaPosterior(-500, [])).toEqual({ movimientos: [], efectoCentavos: 0, saldoConMovimientosCentavos: -500 });
  });

  it('D-13: datos de la base inválidos son RangeError', () => {
    expect(() => deltaPosterior(0.5, [])).toThrow(RangeError);
    expect(() => deltaPosterior(0, [mov('ticket_anulado', 1, 'efectivo', -1, 'x')])).toThrow(RangeError);
    expect(() => deltaPosterior(0, [mov('ticket_cobrado', 1, null, 1, 'x')])).toThrow('método desconocido');
    expect(() => deltaPosterior(0, [mov('ticket_cobrado', 1, 'cheque' as never, 1, 'x')])).toThrow('método desconocido');
    expect(() => deltaPosterior(0, [mov('otro' as never, 1, 'efectivo', 1, 'x')])).toThrow('movimiento desconocido');
  });
});

describe('reembolsos en el cierre (spec 019, T-0 complementario)', () => {
  const base019 = { saldoInicial: 421_550, efectivoCobrado: 685_000, gastosEfectivo: 232_550, retiroBanco: 500_000, retiroDesglose: { '100000': 5 }, retiroRecibe: 'Persona Prueba' };

  it('AC-6: esperado = saldo + efectivo − gastos − reembolsos en efectivo (7,540.00; saldo a continuar 2,540.00)', () => {
    const c = calcularCierre({ ...base019, reembolsosEfectivo: 120_000, ...contado(754_000) });
    expect([c.reembolsosEfectivo, c.esperado, c.diferencia, c.saldoCalculado, c.saldoAContinuar]).toEqual([120_000, 754_000, 0, 254_000, 254_000]);
    // Sin reembolsos (0 o ausente) las cifras no llevan el campo: un día sin reembolsos se guarda igual que antes.
    expect('reembolsosEfectivo' in calcularCierre({ ...base019, ...contado(874_000), reembolsosEfectivo: 0 })).toBe(false);
    expect(() => calcularCierre({ ...base019, ...contado(874_000), reembolsosEfectivo: -1 })).toThrow(RangeError);
  });

  it('AC-6: el arrastre de los días sin cerrar resta sus reembolsos en efectivo', () => {
    const s = saldoInicialDelDia('2026-12-08', {
      tipo: 'arrastre',
      ultimoCierre: { fecha: '2026-12-04', saldoAContinuar: 10_000 },
      diasSinCerrar: [{ fecha: '2026-12-05', efectivoCobrado: 5_000, gastosEfectivo: 1_000, reembolsosEfectivo: 3_000 }, { fecha: '2026-12-06', efectivoCobrado: 1, gastosEfectivo: 0, reembolsosEfectivo: 0 }],
    });
    expect(s.diasSinCerrar).toEqual([
      { fecha: '2026-12-05', efectivoCentavos: 5_000, gastosCentavos: 1_000, reembolsosCentavos: 3_000, netoCentavos: 1_000 },
      { fecha: '2026-12-06', efectivoCentavos: 1, gastosCentavos: 0, netoCentavos: 1 },
    ]);
    expect(s.centavos).toBe(11_001);
    expect(() => saldoInicialDelDia('2026-12-08', { tipo: 'arrastre', ultimoCierre: { fecha: '2026-12-04', saldoAContinuar: 0 }, diasSinCerrar: [{ fecha: '2026-12-05', efectivoCobrado: 0, gastosEfectivo: 0, reembolsosEfectivo: -1 }] })).toThrow(RangeError);
  });

  it('AC-6: snapshot v2 con los reembolsos (efectivo y transferencia); sin reembolsos sigue siendo v1', () => {
    const saldoInicial = saldoInicialDelDia('2026-12-07', { tipo: 'configuracion', caja: { fecha: '2026-12-01', saldoInicial: 10_000 }, diasSinCerrar: [] });
    const cifras = calcularCierre({ saldoInicial: 10_000, efectivoCobrado: 0, gastosEfectivo: 0, reembolsosEfectivo: 4_000, ...contado(6_000), retiroBanco: 0 });
    const reembolsos = [
      { id: 'r1', metodo: 'efectivo' as const, montoCentavos: 4_000, concepto: 'Suspensión del TAG 10000001', ticketIds: ['k1'] },
      { id: 'r2', metodo: 'transferencia' as const, montoCentavos: 9_000, concepto: 'Suspensión de la casa UNO-A-101', ticketIds: ['k2', 'k3'] },
    ];
    const r = construirResumen({ fecha: '2026-12-07', saldoInicial, cifras, tickets: [], gastos: [], reembolsos });
    expect(r).toMatchObject({ version: 2, cifras: { reembolsosEfectivo: 4_000, esperado: 6_000 }, reembolsos });
    expect(reembolsosDelResumen(r)).toEqual(reembolsos);
    expect(reembolsosDelResumen(r)[0]).not.toBe(reembolsos[0]);
    const v1 = construirResumen({ fecha: '2026-12-07', saldoInicial, cifras: calcularCierre({ saldoInicial: 10_000, efectivoCobrado: 0, gastosEfectivo: 0, ...contado(10_000), retiroBanco: 0 }), tickets: [], gastos: [], reembolsos: [] });
    expect([v1.version, 'reembolsos' in v1, reembolsosDelResumen(v1)]).toEqual([1, false, []]);
    const arma = (p: object) => () => construirResumen({ fecha: '2026-12-07', saldoInicial, cifras, tickets: [], gastos: [], reembolsos, ...p });
    expect(arma({ reembolsos: reembolsos.slice(1) })).toThrow('reembolsos en efectivo');
    expect(arma({ reembolsos: [{ ...reembolsos[0], metodo: 'tarjeta' }] })).toThrow('método de reembolso');
    expect(arma({ reembolsos: [{ ...reembolsos[0], montoCentavos: -1 }] })).toThrow(RangeError);
  });
});

describe('esperadoDelDia (spec 019: una sola fórmula para la vista del día y el cierre)', () => {
  const base = { saldoInicial: 10_000, efectivoCobrado: 63_000, gastosEfectivo: 3_000 };

  it('solo el reembolso en efectivo resta; la transferencia no', () => {
    const efectivo = { metodo: 'efectivo', montoCentavos: 30_000 };
    const transferencia = { metodo: 'transferencia', montoCentavos: 18_000 };
    expect(esperadoDelDia({ ...base, reembolsos: [efectivo, transferencia] })).toEqual({ reembolsosEfectivo: 30_000, esperado: 40_000 });
    expect(esperadoDelDia({ ...base, reembolsos: [transferencia] })).toEqual({ reembolsosEfectivo: 0, esperado: 70_000 });
    expect(esperadoDelDia({ ...base, reembolsos: [efectivo, { ...efectivo, montoCentavos: 5_000 }] })).toEqual({ reembolsosEfectivo: 35_000, esperado: 35_000 });
    expect(reembolsosEnEfectivo([transferencia, transferencia])).toBe(0);
  });

  it('sin reembolsos es la fórmula de siempre y coincide con calcularCierre', () => {
    const { esperado } = esperadoDelDia({ ...base, reembolsos: [] });
    expect(esperado).toBe(70_000);
    expect(calcularCierre({ ...base, ...contado(esperado), retiroBanco: 0 }).esperado).toBe(esperado);
    const con = esperadoDelDia({ ...base, reembolsos: [{ metodo: 'efectivo', montoCentavos: 30_000 }] });
    expect(calcularCierre({ ...base, reembolsosEfectivo: con.reembolsosEfectivo, ...contado(con.esperado), retiroBanco: 0 }).esperado).toBe(con.esperado);
  });
});

describe('corte por denominación (spec 053)', () => {
  // Esperado $1,000; contado $950 (1 de 500, 4 de 100, 1 de 50): faltan $50.
  const dia = { saldoInicial: 20_000, efectivoCobrado: 90_000, gastosEfectivo: 10_000, contado: 95_000, retiroBanco: 0, observaciones: 'Faltó un billete' };
  const contadoDesglose = { '50000': 1, '10000': 4, '5000': 1 };
  const conRetiro = { ...dia, contadoDesglose, retiroBanco: 60_000, retiroDesglose: { '50000': 1, '10000': 1 }, retiroRecibe: ' Persona Prueba ' };

  it('AC-2: el saldo sale de lo contado y el faltante no se arrastra', () => {
    expect(calcularCierre({ ...dia, contadoDesglose })).toMatchObject({ esperado: 100_000, diferencia: -5_000, saldoCalculado: 95_000, saldoAContinuar: 95_000 });
  });

  it('T4: sin desglose no se cierra, aunque lo demás cuadre; el mensaje pide recargar la página', () => {
    for (const sin of [undefined, null]) {
      const e = falla(() => calcularCierre({ ...dia, contado: 100_000, contadoDesglose: sin }));
      expect([e.codigo, e.detalles, e.message]).toEqual(['DESGLOSE_REQUERIDO', { campo: 'contadoDesglose' }, 'La caja ahora se cuenta por billetes y monedas. Recarga la página para cerrar el día.']);
    }
    expect(calcularCierre({ ...dia, contado: 0, contadoDesglose: {} }).saldoCalculado).toBe(0); // la caja vacía sí se cuenta
  });

  it('R-2: retiro con su desglose y quien recibe (recortado)', () => {
    const c = calcularCierre(conRetiro);
    expect([c.saldoCalculado, c.desglose]).toEqual([35_000, { contado: contadoDesglose, retiro: { '50000': 1, '10000': 1 }, retiroRecibe: 'Persona Prueba', ajuste: null }]);
    expect(calcularCierre({ ...dia, contadoDesglose, retiroDesglose: {} }).desglose?.retiro).toBeNull();
  });

  it.each<[string, object, string, object | undefined]>([
    ['R-1: el total no coincide', { contadoDesglose: { '50000': 1 } }, 'DESGLOSE_NO_COINCIDE', { campo: 'contadoDesglose', desgloseCentavos: 50_000, declaradoCentavos: 95_000 }],
    ['AC-3: más piezas de las contadas aunque el total alcance', { retiroDesglose: { '20000': 3 } }, 'RETIRO_MAYOR_QUE_CONTADO', { retiroBanco: 60_000, contado: 95_000, denominaciones: [{ denominacionCentavos: 20_000, contadas: 0, retiradas: 3 }] }],
    ['el retiro no suma', { retiroDesglose: { '50000': 1 } }, 'DESGLOSE_NO_COINCIDE', { campo: 'retiroDesglose', desgloseCentavos: 50_000, declaradoCentavos: 60_000 }],
    ['retiro sin desglose', { retiroDesglose: null }, 'DESGLOSE_REQUERIDO', { campo: 'retiroDesglose' }],
    ['AC-4: retiro sin nombre', { retiroRecibe: '  ' }, 'RETIRO_SIN_RECIBE', undefined],
    ['nombre sin retiro', { retiroBanco: 0, retiroDesglose: null }, 'RETIRO_SIN_MONTO', undefined],
    ['desglose de un retiro en 0', { retiroBanco: 0, retiroRecibe: null }, 'DESGLOSE_NO_COINCIDE', { campo: 'retiroDesglose', desgloseCentavos: 60_000, declaradoCentavos: 0 }],
    ['retiro desglosado sin contar', { contadoDesglose: null }, 'DESGLOSE_REQUERIDO', { campo: 'contadoDesglose' }],
    ['nombre sin contar', { contadoDesglose: null, retiroDesglose: null }, 'DESGLOSE_REQUERIDO', { campo: 'contadoDesglose' }],
  ])('%s', (_, cambio, codigo, detalles) => {
    const e = falla(() => calcularCierre({ ...conRetiro, ...cambio }));
    expect([e.codigo, e.detalles]).toEqual([codigo, detalles]);
  });

  it('R-3: el ajuste va por denominación, suma o resta, y ninguna queda en negativo', () => {
    const c = calcularCierre(conRetiro);
    const a = ajustarSaldo(c, -4_000, 'x', { '5000': -1, '1000': 1 }).cifras;
    expect([a.saldoCalculado, a.ajusteSaldo, a.saldoAContinuar, a.desglose?.ajuste]).toEqual([35_000, -4_000, 31_000, { '5000': -1, '1000': 1 }]);
    const e = falla(() => ajustarSaldo(c, -50_000, 'x', { '50000': -1 }));
    expect([e.codigo, e.detalles]).toEqual(['AJUSTE_MAYOR_QUE_SALDO', { denominaciones: [{ denominacionCentavos: 50_000, enCaja: 0, ajuste: -1 }] }]);
    expect(falla(() => ajustarSaldo(c, -4_000, 'x')).codigo).toBe('DESGLOSE_REQUERIDO');
    expect(falla(() => ajustarSaldo(c, 1, 'x', { '50': 1 })).codigo).toBe('DESGLOSE_NO_COINCIDE');
    expect(falla(() => ajustarSaldo(ANTERIOR, 50, 'x', { '50': 1 })).codigo).toBe('DESGLOSE_NO_APLICA');
    expect(ajustarSaldo(a, 0, 'x', {}).cifras.desglose?.ajuste).toBeNull();
  });

  it('D8: una diferencia de menos de 50 centavos se guarda sin pedir observaciones', () => {
    const con = (efectivoCobrado: number) => () => calcularCierre({ ...dia, efectivoCobrado, observaciones: undefined, contadoDesglose });
    // Contado 95,000 con saldo inicial 20,000 y gastos 10,000: cuadra con 85,000 cobrados.
    expect([85_049, 84_951].map((x) => { const c = con(x)(); return [c.diferencia, c.observaciones]; })).toEqual([[-49, null], [49, null]]);
    for (const x of [85_050, 84_950]) expect(falla(con(x)).codigo).toBe('OBSERVACIONES_REQUERIDAS');
  });

  it('mismoAjuste: el mismo total en otras piezas sí es un cambio', () => {
    const c = calcularCierre(conRetiro);
    const a = ajustarSaldo(c, 5_000, 'x', { '5000': 1 }).cifras;
    expect([mismoAjuste(a, ajustarSaldo(a, 5_000, 'x', { '5000': 1 }).cifras), mismoAjuste(a, ajustarSaldo(a, 5_000, 'x', { '1000': 5 }).cifras), mismoAjuste(c, a)]).toEqual([true, false, false]);
  });
});
