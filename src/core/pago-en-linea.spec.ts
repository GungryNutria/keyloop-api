import {
  BARRIDO, centavosDeImporte, decidirConfirmacion, esperaReembolsoMin, FRENO_CONSULTA_S, frenoLibre, REEMBOLSO_ALERTA_INTENTOS, tocaReembolso, type CargoVisto,
  ALERTAS_PAGO, alertaDeAplicado, decidirDevolucion, varianteDevolucion, barridoAtrasado, aDevolverSpei, CLAVE_RASTREO, formaDevolucion, enContracargo, eventoRevisaAplicado, reembolsoParcial, tocaRetenido, varianteContracargo, ESTADOS_SIN_CONCILIAR, TIPOS_ALERTA_PAGO, esAbierto, esTerminal, ESTADOS_PAGO, motivoLegible, EVENTOS_PAGO, excedeLimite, excedeTopeDelDia, excedeTopePorPago, importePasarela, LIMITES_PAGO, TOPES_PAGO, CARGO_SERVICIO_CENTAVOS, cargoServicio, importeDelPago, MEDIOS_PAGAR, MEDIOS_PAGO, METODO_PASARELA, VIGENCIA_PAGO_MIN, transicion, urlDePagoValida, type EstadoPago, type EventoPago,
} from './pago-en-linea';

/** AC-1 (spec 020 F2): la matriz completa de transiciones del pago en línea; las inválidas truenan. */
describe('pago en línea: máquina de estados (AC-1)', () => {
  /** Lo esperado, fila por fila: estado → evento → siguiente. Lo que no está aquí es inválido. */
  const VALIDAS: [EstadoPago, EventoPago, EstadoPago][] = [
    ['creando', 'cargo_creado', 'pendiente'],
    ['creando', 'cargo_rechazado', 'rechazado'],
    ['creando', 'vencio', 'expirado'],
    ['pendiente', 'cobrado', 'aplicado'],
    ['pendiente', 'no_aplica', 'por_reembolsar'],
    ['pendiente', 'fallido', 'rechazado'],
    ['pendiente', 'vencio', 'expirado'],
    ['expirado', 'cargo_creado', 'expirado'],
    ['expirado', 'cobrado', 'aplicado'],
    ['expirado', 'no_aplica', 'por_reembolsar'],
    ['expirado', 'fallido', 'rechazado'],
    ['aplicado', 'no_aplica', 'por_reembolsar'],
    ['por_reembolsar', 'reembolsado', 'reembolsado'],
    ['por_reembolsar', 'reembolso_fallido', 'por_reembolsar'],
  ];

  it('las 7 × 8 combinaciones: las válidas llegan a su estado y todas las demás truenan', () => {
    const esperado = new Map(VALIDAS.map(([e, ev, s]) => [`${e}/${ev}`, s]));
    let validas = 0;
    for (const e of ESTADOS_PAGO) {
      for (const ev of EVENTOS_PAGO) {
        const s = esperado.get(`${e}/${ev}`);
        if (s) {
          expect([e, ev, transicion(e, ev)]).toEqual([e, ev, s]);
          validas++;
        } else {
          expect(() => transicion(e, ev)).toThrow(`Transición inválida del pago en línea: ${e} --${ev}-->`);
        }
      }
    }
    expect(validas).toBe(VALIDAS.length);
  });

  it('nunca se rechaza dinero que ya llegó: aplicado y por_reembolsar no van a rechazado; expirado todavía se aplica', () => {
    const siguiente = (e: EstadoPago, ev: EventoPago) => {
      try {
        return transicion(e, ev);
      } catch {
        return null;
      }
    };
    for (const e of ['aplicado', 'por_reembolsar', 'reembolsado'] as EstadoPago[]) {
      for (const ev of EVENTOS_PAGO) expect([e, ev, siguiente(e, ev)]).not.toEqual([e, ev, 'rechazado']);
    }
    expect(transicion('expirado', 'cobrado')).toBe('aplicado');
  });

  it('terminales y abiertos', () => {
    expect(ESTADOS_PAGO.filter(esTerminal)).toEqual(['reembolsado', 'rechazado']);
    expect(ESTADOS_PAGO.filter(esAbierto)).toEqual(['creando', 'pendiente']);
  });
});

describe('pago en línea: límites (Q11) e importe', () => {
  it('el 6.º intento en una hora o el 11.º en un día pasa el límite; el 5.º y el 10.º no', () => {
    expect(LIMITES_PAGO).toEqual({ porHora: 5, porDia: 10 });
    expect([excedeLimite(4, 4), excedeLimite(5, 5), excedeLimite(0, 9), excedeLimite(0, 10)]).toEqual([false, true, false, true]);
  });

  it('el importe va como texto exacto desde centavos (sin flotantes)', () => {
    expect([12345, 1, 10, 100, 36000, 9007199254740991].map(importePasarela)).toEqual(['123.45', '0.01', '0.10', '1.00', '360.00', '90071992547409.91']);
    expect(importePasarela(29)).toBe('0.29'); // 0.29 * 100 = 28.999999999999996 en flotante
    for (const malo of [0, -100, 12.5, Number.NaN, 2 ** 53]) expect(() => importePasarela(malo)).toThrow('entero positivo');
  });
});

describe('pago en línea: topes (S18, decisión del Chief; spec 025 por medio)', () => {
  it('tarjeta: $5,000.00 por pago y $20,000.00 al día por privada; SPEI: $30,000.00 y $120,000.00 (spec 025, T-2)', () => {
    expect(TOPES_PAGO).toEqual({ tarjeta: { porPago: 500000, porDiaPrivada: 2000000 }, spei: { porPago: 3000000, porDiaPrivada: 12000000 } });
  });

  it('por pago: justo en el tope pasa; un centavo arriba, no', () => {
    expect([excedeTopePorPago('tarjeta', 1), excedeTopePorPago('tarjeta', 500000), excedeTopePorPago('tarjeta', 500001)]).toEqual([false, false, true]);
    expect([excedeTopePorPago('spei', 500001), excedeTopePorPago('spei', 3000000), excedeTopePorPago('spei', 3000001)]).toEqual([false, false, true]);
  });

  it('al día por privada: lo ya cobrado más este pago; justo en el tope pasa, un centavo arriba no', () => {
    expect([excedeTopeDelDia('tarjeta', 0, 500000), excedeTopeDelDia('tarjeta', 1500000, 500000), excedeTopeDelDia('tarjeta', 1500001, 500000), excedeTopeDelDia('tarjeta', 2000000, 1)]).toEqual([false, false, true, true]);
    expect([excedeTopeDelDia('spei', 9000000, 3000000), excedeTopeDelDia('spei', 9000001, 3000000), excedeTopeDelDia('spei', 12000000, 1)]).toEqual([false, true, true]);
  });

  it('H6: el tope se mide sobre el importe (cuotas + cargo): $29,994.00 de cuotas pasa con el cargo; $29,994.01 ya no', () => {
    const importe = (cuotas: number) => importeDelPago({ totalCentavos: cuotas, cargoServicioCentavos: cargoServicio('spei') });
    expect([excedeTopePorPago('spei', importe(2999400)), excedeTopePorPago('spei', importe(2999401))]).toEqual([false, true]);
    expect(excedeTopeDelDia('spei', 12000000 - importe(2999400), importe(2999401))).toBe(true);
  });
});

describe('pago en línea: medio, cargo por servicio y vigencia (spec 025, ADR 0008)', () => {
  it('el portal ofrece solo SPEI; la tarjeta sigue en el catálogo de medios', () => {
    expect(MEDIOS_PAGAR).toEqual(['spei']);
    expect(MEDIOS_PAGO).toEqual(['tarjeta', 'spei']);
  });

  it('el cargo es de $6.00 (IVA incluido) solo en SPEI; el importe es total + cargo', () => {
    expect(CARGO_SERVICIO_CENTAVOS).toBe(600);
    expect([cargoServicio('spei'), cargoServicio('tarjeta')]).toEqual([600, 0]);
    expect(importeDelPago({ totalCentavos: 36000, cargoServicioCentavos: 600 })).toBe(36600);
  });

  it('vigencia: 30 min la tarjeta y 24 h la referencia SPEI; barrido de 48 h y 96 h', () => {
    expect(VIGENCIA_PAGO_MIN).toEqual({ tarjeta: 30, spei: 1440 });
    expect(BARRIDO.ventanaHoras).toEqual({ tarjeta: 48, spei: 96 });
    expect(METODO_PASARELA).toEqual({ tarjeta: 'card', spei: 'bank_account' });
  });
});

describe('pago en línea: URL del formulario (S4)', () => {
  const HOST = 'sandbox-api.openpay.mx';
  it('solo https y el host exacto del modo', () => {
    expect(urlDePagoValida('https://sandbox-api.openpay.mx/v1/m/charges/tr1/card_capture', HOST)).toBe(true);
    for (const mala of [
      'http://sandbox-api.openpay.mx/v1/m/charges/tr1/card_capture',
      'https://otro.example/v1/m/charges/tr1/card_capture',
      'https://sandbox-api.openpay.mx.otro.example/x',
      'https://api.openpay.mx/v1/m/charges/tr1/card_capture',
      'https://sandbox-api.openpay.mx:8443/x',
      'https://usuario:clave@sandbox-api.openpay.mx/x',
      'javascript:alert(1)',
      'no es una url',
      '',
      null,
      undefined,
      42,
    ]) expect([mala, urlDePagoValida(mala, HOST)]).toEqual([mala, false]);
  });
});

describe('pago en línea: decisión de la confirmación (T-3, B1, S22)', () => {
  const ID = '11111111-1111-4111-8111-111111111111';
  const pendiente = { id: ID, estado: 'pendiente' as const, medio: 'tarjeta' as const, totalCentavos: 36000, cargoServicioCentavos: 0, vencido: false };
  const cobrado: CargoVisto = { estado: 'completed', importeCentavos: 36000, moneda: 'MXN', ordenId: ID, metodo: 'card', reembolsado: false };

  it('completed con monto, moneda, order_id y método iguales: aplicar (también desde expirado)', () => {
    expect(decidirConfirmacion(pendiente, cobrado)).toEqual({ tipo: 'aplicar' });
    expect(decidirConfirmacion({ ...pendiente, estado: 'expirado', vencido: true }, cobrado)).toEqual({ tipo: 'aplicar' });
  });

  it('AC-15 / S22: monto, moneda, order_id o método distintos nunca aplican: se reembolsan con su motivo', () => {
    expect(decidirConfirmacion(pendiente, { ...cobrado, importeCentavos: 35999 })).toEqual({ tipo: 'no_aplica', motivo: 'MONTO_DISTINTO' });
    expect(decidirConfirmacion(pendiente, { ...cobrado, importeCentavos: null })).toEqual({ tipo: 'no_aplica', motivo: 'MONTO_DISTINTO' });
    for (const distinto of [{ moneda: 'USD' }, { ordenId: 'otro' }, { ordenId: null }, { metodo: 'bank_account' }]) {
      expect([distinto, decidirConfirmacion(pendiente, { ...cobrado, ...distinto })]).toEqual([distinto, { tipo: 'no_aplica', motivo: 'CARGO_DISTINTO' }]);
    }
  });

  it('reembolsado fuera de keyloop (refunded o con refund completado): se cierra sin ticket', () => {
    expect(decidirConfirmacion(pendiente, { ...cobrado, reembolsado: true })).toEqual({ tipo: 'reembolsado_fuera' });
    expect(decidirConfirmacion(pendiente, { ...cobrado, estado: 'refunded' })).toEqual({ tipo: 'reembolsado_fuera' });
  });

  it('AC-16: failed y cancelled se rechazan', () => {
    for (const estado of ['failed', 'cancelled']) expect(decidirConfirmacion(pendiente, { ...cobrado, estado })).toEqual({ tipo: 'rechazar' });
  });

  it('AC-6: sin cobrar espera; un pendiente vencido pasa a expirado; un expirado sin cobrar sigue esperando', () => {
    for (const estado of ['charge_pending', 'in_progress']) {
      expect(decidirConfirmacion(pendiente, { ...cobrado, estado })).toEqual({ tipo: 'esperar' });
      expect(decidirConfirmacion({ ...pendiente, vencido: true }, { ...cobrado, estado })).toEqual({ tipo: 'vencer' });
      expect(decidirConfirmacion({ ...pendiente, estado: 'expirado', vencido: true }, { ...cobrado, estado })).toEqual({ tipo: 'esperar' });
    }
    for (const estado of ['chargeback_pending', 'algo_nuevo', '']) expect(decidirConfirmacion({ ...pendiente, vencido: true }, { ...cobrado, estado })).toEqual({ tipo: 'esperar' });
  });
});

describe('pago en línea: confirmación de un SPEI (spec 025, ADR 0008 §4)', () => {
  const ID = '22222222-2222-4222-8222-222222222222';
  const spei = { id: ID, estado: 'pendiente' as const, medio: 'spei' as const, totalCentavos: 36000, cargoServicioCentavos: 600, vencido: false };
  const cobrado: CargoVisto = { estado: 'completed', importeCentavos: 36600, moneda: 'MXN', ordenId: ID, metodo: 'bank_account', reembolsado: false };

  it('aplica con bank_account y el importe = total + cargo', () => {
    expect(decidirConfirmacion(spei, cobrado)).toEqual({ tipo: 'aplicar' });
    expect(decidirConfirmacion({ ...spei, estado: 'expirado', vencido: true }, cobrado)).toEqual({ tipo: 'aplicar' });
  });

  it('el total sin el cargo, de menos o de más es MONTO_DISTINTO', () => {
    for (const importeCentavos of [36000, 36599, 36601, 72000]) {
      expect([importeCentavos, decidirConfirmacion(spei, { ...cobrado, importeCentavos })]).toEqual([importeCentavos, { tipo: 'no_aplica', motivo: 'MONTO_DISTINTO' }]);
    }
  });

  it('un cargo con tarjeta sobre un pago SPEI (o al revés) es CARGO_DISTINTO', () => {
    expect(decidirConfirmacion(spei, { ...cobrado, metodo: 'card' })).toEqual({ tipo: 'no_aplica', motivo: 'CARGO_DISTINTO' });
    expect(decidirConfirmacion({ ...spei, medio: 'tarjeta', cargoServicioCentavos: 0 }, { ...cobrado, importeCentavos: 36000 })).toEqual({ tipo: 'no_aplica', motivo: 'CARGO_DISTINTO' });
  });

  it('la referencia in_progress vencida pasa a expirado; si después se paga, aplica', () => {
    expect(decidirConfirmacion({ ...spei, vencido: true }, { ...cobrado, estado: 'in_progress' })).toEqual({ tipo: 'vencer' });
    expect(decidirConfirmacion({ ...spei, estado: 'expirado', vencido: true }, cobrado)).toEqual({ tipo: 'aplicar' });
  });
});

describe('pago en línea: importe de la pasarela a centavos', () => {
  it('números y textos con hasta 2 decimales, exactos', () => {
    expect([360, 360.5, 0.29, 1234.56, '360.00', '0.29', '7', ' 12.3 '].map(centavosDeImporte)).toEqual([36000, 36050, 29, 123456, 36000, 29, 700, 1230]);
  });
  it('lo demás es nulo: cero, negativos, más de 2 decimales, no finitos, otros tipos', () => {
    for (const malo of [0, -1, 360.004, Number.NaN, Number.POSITIVE_INFINITY, '360.001', '-5', '1e3', '', 'abc', null, undefined, {}, '0.00']) {
      expect([malo, centavosDeImporte(malo)]).toEqual([malo, null]);
    }
  });
});

describe('pago en línea: freno, barrido y reintentos (T-3)', () => {
  const t0 = new Date('2026-12-19T12:00:00Z');
  const mas = (ms: number) => new Date(t0.getTime() + ms);

  it('S9: el freno deja una consulta cada 5 s por pago', () => {
    expect(FRENO_CONSULTA_S).toBe(5);
    expect([frenoLibre(null, t0), frenoLibre(t0, mas(4999)), frenoLibre(t0, mas(5000))]).toEqual([true, false, true]);
  });

  it('ventana del barrido y alerta de reembolsos', () => {
    expect(BARRIDO).toEqual({ creandoTrasMin: 2, ventanaHoras: { tarjeta: 48, spei: 96 } });
    expect(REEMBOLSO_ALERTA_INTENTOS).toBe(3);
  });

  it('los reintentos de reembolso esperan 2, 4, 8… minutos, hasta 4 h', () => {
    expect([0, 1, 2, 3, 6, 7, 20].map(esperaReembolsoMin)).toEqual([2, 4, 8, 16, 128, 240, 240]);
    expect([tocaReembolso(0, t0, mas(119_999)), tocaReembolso(0, t0, mas(120_000)), tocaReembolso(2, t0, mas(7 * 60_000)), tocaReembolso(2, t0, mas(8 * 60_000))]).toEqual([false, true, false, true]);
  });
});

describe('motivoLegible (T-2b)', () => {
  it('traduce el motivo interno a un código para el residente, solo en por_reembolsar, reembolsado y rechazado', () => {
    const casos: [EstadoPago, string | null, string | null][] = [
      ['por_reembolsar', 'PAGO_YA_NO_APLICA:MES_YA_PAGADO', 'MES_YA_PAGADO'],
      ['reembolsado', 'PAGO_YA_NO_APLICA:TOTAL_CAMBIO', 'TOTAL_CAMBIO'],
      ['reembolsado', 'MONTO_DISTINTO', 'MONTO_DISTINTO'],
      ['por_reembolsar', 'CARGO_DISTINTO', 'CARGO_DISTINTO'],
      ['reembolsado', 'REEMBOLSADO_FUERA', 'REEMBOLSADO_FUERA'],
      ['rechazado', 'SIN_CARGO', 'SIN_CARGO'],
      // T-4 (Q4): la oficina anuló el ticket.
      ['por_reembolsar', 'TICKET_ANULADO', 'TICKET_ANULADO'],
      ['reembolsado', 'TICKET_ANULADO', 'TICKET_ANULADO'],
      // El detalle técnico de la pasarela no se le muestra.
      ['rechazado', 'PASARELA:http 400 (1001)', 'PAGO_RECHAZADO'],
      ['rechazado', 'PASARELA:failed', 'PAGO_RECHAZADO'],
      // Un código mal formado tras el prefijo, o algo desconocido.
      ['reembolsado', 'PAGO_YA_NO_APLICA:no es un código', 'OTRO'],
      ['rechazado', 'ALGO_NUEVO', 'OTRO'],
      ['rechazado', null, null],
      // En los demás estados no hay motivo (p. ej. URL_PAGO_INVALIDA de un pendiente es interno).
      ['pendiente', 'URL_PAGO_INVALIDA', null],
      ['aplicado', 'PAGO_YA_NO_APLICA:MES_YA_PAGADO', null],
      ['expirado', 'SIN_CARGO', null],
      ['creando', 'X', null],
      // Spec 025, T-2 (Q2-A): el residente canceló la referencia; solo en `expirado` (aplicado tarde, ya no).
      ['expirado', 'CANCELADO', 'CANCELADO'],
      ['aplicado', 'CANCELADO', null],
    ];
    for (const [estado, motivo, esperado] of casos) expect([estado, motivo, motivoLegible(estado, motivo)]).toEqual([estado, motivo, esperado]);
  });
});

describe('pago en línea: alertas (T-4, S19, S25, Q5)', () => {
  it('9 tipos (spec 025, T-3: DEVOLUCION_MANUAL); umbrales de 48 h y 45 min; los estados quietos que alertan', () => {
    expect(TIPOS_ALERTA_PAGO).toEqual(['MONTO_DISTINTO', 'CARGO_DISTINTO', 'REEMBOLSO_FALLIDO', 'REEMBOLSADO_FUERA', 'CONTRACARGO', 'SIN_CONCILIAR', 'ATORADO', 'TICKET_ANULADO', 'DEVOLUCION_MANUAL']);
    expect(ALERTAS_PAGO).toEqual({ sinConciliarHoras: 48, latidoMaxMin: 45, retenidoHoras: 24 });
    expect(ESTADOS_SIN_CONCILIAR).toEqual(['creando', 'pendiente', 'por_reembolsar']);
  });

  it('barrido atrasado: sin corrida, o más de 45 min desde la última; justo a los 45, no', () => {
    const ahora = new Date('2026-12-20T12:00:00Z');
    const hace = (ms: number) => new Date(ahora.getTime() - ms);
    expect(barridoAtrasado(null, ahora)).toBe(true);
    expect(barridoAtrasado(hace(45 * 60_000), ahora)).toBe(false);
    expect(barridoAtrasado(hace(45 * 60_000 + 1), ahora)).toBe(true);
    expect(barridoAtrasado(hace(15 * 60_000), ahora)).toBe(false);
  });

  it('S25 y Q5: la alerta de un aplicado según su cargo (refunded primero; contracargo por estado o por webhook); lo demás, nada', () => {
    const c = (estado: string, reembolsado = false) => ({ estado, reembolsado });
    const casos: [ReturnType<typeof c>, string | null, ReturnType<typeof alertaDeAplicado>][] = [
      [c('refunded', true), 'charge.refunded', { tipo: 'REEMBOLSADO_FUERA', variante: '' }],
      [c('refunded'), null, { tipo: 'REEMBOLSADO_FUERA', variante: '' }],
      [c('completed', true), null, { tipo: 'REEMBOLSADO_FUERA', variante: '' }],
      [c('chargeback_pending', true), 'chargeback.created', { tipo: 'REEMBOLSADO_FUERA', variante: '' }],
      [c('chargeback_pending'), null, { tipo: 'CONTRACARGO', variante: 'chargeback_pending' }],
      [c('chargeback_accepted'), 'charge.succeeded', { tipo: 'CONTRACARGO', variante: 'chargeback_accepted' }],
      [c('completed'), 'chargeback.created', { tipo: 'CONTRACARGO', variante: 'chargeback.created' }],
      [c('completed'), 'charge.refunded', null],
      [c('completed'), 'charge.succeeded', null],
      [c('completed'), null, null],
      [c('cancelled'), null, null],
    ];
    for (const [cargo, evento, esperado] of casos) expect([cargo, evento, alertaDeAplicado(cargo, evento)]).toEqual([cargo, evento, esperado]);
  });

  it('R2: la variante de CONTRACARGO sale de una lista blanca; lo desconocido, a un valor fijo', () => {
    const casos: [string, string][] = [
      ['chargeback.created', 'chargeback.created'], ['chargeback.accepted', 'chargeback.accepted'], ['chargeback.rejected', 'chargeback.rejected'],
      ['chargeback_pending', 'chargeback_pending'], ['chargeback_accepted', 'chargeback_accepted'], ['chargeback_adjustment', 'chargeback_adjustment'],
      ['chargeback.nuevo', 'chargeback.otro'], ['chargeback.' + 'x'.repeat(100), 'chargeback.otro'], ['chargeback_raro', 'chargeback_otro'], ['chargeback', 'chargeback_otro'],
    ];
    for (const [entrada, esperado] of casos) expect([entrada, varianteContracargo(entrada)]).toEqual([entrada, esperado]);
    expect(alertaDeAplicado({ estado: 'completed', reembolsado: false }, 'chargeback.x' + 'y'.repeat(70))).toEqual({ tipo: 'CONTRACARGO', variante: 'chargeback.otro' });
    expect(alertaDeAplicado({ estado: 'chargeback_nuevo', reembolsado: false }, null)).toEqual({ tipo: 'CONTRACARGO', variante: 'chargeback_otro' });
    expect([enContracargo({ estado: 'chargeback_accepted' }), enContracargo({ estado: 'completed' }), enContracargo({ estado: 'refunded' })]).toEqual([true, false, false]);
  });

  it('R5: reembolso parcial solo con un reembolso completado por menos del total; sin monto, total', () => {
    const casos: [{ reembolsado: boolean; reembolsadoCentavos?: number | null }, boolean][] = [
      [{ reembolsado: true, reembolsadoCentavos: 35999 }, true], [{ reembolsado: true, reembolsadoCentavos: 36000 }, false], [{ reembolsado: true, reembolsadoCentavos: 40000 }, false],
      [{ reembolsado: true }, false], [{ reembolsado: true, reembolsadoCentavos: null }, false], [{ reembolsado: false, reembolsadoCentavos: 100 }, false],
    ];
    for (const [c, esperado] of casos) expect([c, reembolsoParcial(c, 36000)]).toEqual([c, esperado]);
  });

  it('B1: un retenido se vuelve a consultar a las 24 h (justo a las 24, sí); sin consulta previa, de inmediato', () => {
    const ahora = new Date('2026-12-20T12:00:00Z');
    const hace = (ms: number) => new Date(ahora.getTime() - ms);
    expect([tocaRetenido(null, ahora), tocaRetenido(hace(24 * 3_600_000 - 1), ahora), tocaRetenido(hace(24 * 3_600_000), ahora)]).toEqual([true, false, true]);
  });

  it('solo un webhook de reembolso o de contracargo revisa un aplicado; los reenvíos de charge.succeeded no (T-3, AC-9)', () => {
    const casos: [string | null, boolean][] = [
      ['charge.refunded', true], ['chargeback.created', true], ['chargeback.rejected', true], ['chargeback.accepted', true],
      ['charge.succeeded', false], ['charge.created', false], ['charge.failed', false], ['charge.cancelled', false], ['chargeback', false],
      ['verification', false], ['', false], [null, false],
    ];
    for (const [evento, esperado] of casos) expect([evento, eventoRevisaAplicado(evento)]).toEqual([evento, esperado]);
  });

  it('R6: el parcial se compara contra min(total, cobrado): devolver todo lo cobrado de un MONTO_DISTINTO menor no es parcial', () => {
    expect(reembolsoParcial({ reembolsado: true, reembolsadoCentavos: 30_000, importeCentavos: 30_000 }, 36_000)).toBe(false);
    expect(reembolsoParcial({ reembolsado: true, reembolsadoCentavos: 29_999, importeCentavos: 30_000 }, 36_000)).toBe(true);
    expect(reembolsoParcial({ reembolsado: true, reembolsadoCentavos: 36_000, importeCentavos: 40_000 }, 36_000)).toBe(false);
    expect(reembolsoParcial({ reembolsado: true, reembolsadoCentavos: 35_999, importeCentavos: null }, 36_000)).toBe(true);
  });

  it('T-0 019 (R5/R6): un charge.refunded por lo que devolvió keyloop (pendiente + hecha) no alerta; por más, REEMBOLSADO_FUERA', () => {
    const propias = (centavos: number) => ({ centavos, totalCentavos: 36_000 });
    const parcial = (reembolsadoCentavos: number | undefined, estado = 'completed') => ({ estado, reembolsado: true, importeCentavos: 36_000, ...(reembolsadoCentavos === undefined ? {} : { reembolsadoCentavos }) });
    expect(alertaDeAplicado(parcial(9_000), 'charge.refunded', propias(9_000))).toBeNull();
    expect(alertaDeAplicado(parcial(5_000), 'charge.refunded', propias(9_000))).toBeNull();
    expect(alertaDeAplicado(parcial(9_001), 'charge.refunded', propias(9_000))).toEqual({ tipo: 'REEMBOLSADO_FUERA', variante: '' });
    // Sin monto: se toma como min(total, cobrado).
    expect(alertaDeAplicado(parcial(undefined, 'refunded'), 'charge.refunded', propias(36_000))).toBeNull();
    expect(alertaDeAplicado(parcial(undefined, 'refunded'), 'charge.refunded', propias(9_000))).toEqual({ tipo: 'REEMBOLSADO_FUERA', variante: '' });
    // A3 (R6): con un cobro menor al total (MONTO_DISTINTO), el tope es min(total, cobrado): sin monto, todo lo cobrado ya es propio.
    const menor = (reembolsadoCentavos?: number) => ({ estado: 'refunded', reembolsado: true, importeCentavos: 30_000, ...(reembolsadoCentavos === undefined ? {} : { reembolsadoCentavos }) });
    expect(alertaDeAplicado(menor(), 'charge.refunded', propias(30_000))).toBeNull();
    expect(alertaDeAplicado(menor(), 'charge.refunded', propias(29_999))).toEqual({ tipo: 'REEMBOLSADO_FUERA', variante: '' });
    expect(alertaDeAplicado({ ...menor(), importeCentavos: null }, 'charge.refunded', propias(30_000))).toEqual({ tipo: 'REEMBOLSADO_FUERA', variante: '' });
    expect(alertaDeAplicado(menor(30_000), 'charge.refunded', propias(30_000))).toBeNull();
    // Sin devoluciones propias, como antes (S25); y un contracargo sigue alertando aunque el reembolso sea propio.
    expect(alertaDeAplicado(parcial(9_000), 'charge.refunded')).toEqual({ tipo: 'REEMBOLSADO_FUERA', variante: '' });
    expect(alertaDeAplicado({ ...parcial(9_000), estado: 'chargeback_pending' }, null, propias(9_000))).toEqual({ tipo: 'CONTRACARGO', variante: 'chargeback_pending' });
  });

  it('T-0 019: decidirDevolucion: contracargo retiene sin /refund; nada nuevo en Openpay, /refund; ya reflejado, hecha; lo demás, retiene', () => {
    const d = (hechasCentavos = 0, otrasPendientes = false, intentos = 0) => ({ id: 'dev-1', montoCentavos: 9_000, hechasCentavos, otrasPendientes, intentos });
    const cargo = (estado: string, reembolsadoCentavos?: number | null) => ({ estado, reembolsado: reembolsadoCentavos !== undefined, ...(reembolsadoCentavos === undefined ? {} : { reembolsadoCentavos }) });
    const fuera = { tipo: 'retener', alerta: 'REEMBOLSADO_FUERA', variante: 'devolucion:dev-1' } as const;
    const fallido = { tipo: 'retener', alerta: 'REEMBOLSO_FALLIDO', variante: 'dev-1' } as const;
    const casos: [ReturnType<typeof d>, ReturnType<typeof cargo>, ReturnType<typeof decidirDevolucion>][] = [
      [d(), cargo('chargeback_pending'), { tipo: 'retener', alerta: 'CONTRACARGO', variante: 'chargeback_pending' }],
      [d(9_000), cargo('chargeback_accepted', 9_000), { tipo: 'retener', alerta: 'CONTRACARGO', variante: 'chargeback_accepted' }],
      [d(), cargo('completed'), { tipo: 'reembolsar' }],
      [d(5_000), cargo('completed', 5_000), { tipo: 'reembolsar' }],
      [d(), cargo('completed', 9_000), { tipo: 'hecha' }],
      [d(5_000), cargo('refunded', 14_000), { tipo: 'hecha' }],
      [d(0, true), cargo('completed', 9_000), fuera],
      [d(), cargo('completed', 4_000), fuera],
      [d(), cargo('refunded', null), fuera],
      [d(), cargo('cancelled'), fuera],
      // D6: Openpay dice menos de lo que keyloop ya devolvió: no cuadra, se retiene (nunca otro /refund).
      [d(5_000), cargo('completed', 4_000), fuera],
      [d(5_000), cargo('completed'), fuera],
      // RC-1 (review #96, B1): con devoluciones hechas y un /refund anterior fallido (o con timeout), se retiene aunque el monto cuadre.
      [d(5_000, false, 1), cargo('completed', 5_000), fallido],
      [d(5_000, false, 1), cargo('completed', 14_000), fallido],
      // Sin hechas, un /refund fallido se reintenta (el GET distingue: solo hay un reembolso posible en el cargo).
      [d(0, false, 2), cargo('completed'), { tipo: 'reembolsar' }],
      [d(0, false, 2), cargo('completed', 9_000), { tipo: 'hecha' }],
      // El contracargo gana a todo.
      [d(5_000, false, 1), cargo('chargeback_pending', 5_000), { tipo: 'retener', alerta: 'CONTRACARGO', variante: 'chargeback_pending' }],
    ];
    for (const [entrada, c, esperado] of casos) expect([entrada, c, decidirDevolucion(entrada, c)]).toEqual([entrada, c, esperado]);
  });

  it('RC-2 (review #96): la variante de una devolución lleva su id y cabe en el CHECK (≤ 60)', () => {
    const id = '0f8c2a4e-1b2c-4d5e-8f90-123456789abc';
    expect(varianteDevolucion(id)).toBe(`devolucion:${id}`);
    expect(varianteDevolucion(id).length).toBeLessThanOrEqual(60);
  });
});

describe('spec 025, T-3: devolución manual de SPEI (ADR 0008 §6)', () => {
  const spei = { medio: 'spei' as const, estado: 'por_reembolsar' as const, totalCentavos: 36_000, cargoServicioCentavos: 600, recibidoCentavos: 36_000 };

  it('SPEI siempre a mano; la tarjeta por Openpay', () => {
    // Falla cerrado (B1 del review #105): lo que no sea tarjeta, a mano.
    expect([formaDevolucion('spei'), formaDevolucion('tarjeta'), formaDevolucion('paypal')]).toEqual(['manual', 'openpay', 'manual']);
  });

  it('MONTO_DISTINTO (y CARGO_DISTINTO): se devuelve lo que llegó, no el importe', () => {
    expect(aDevolverSpei({ ...spei, motivo: 'MONTO_DISTINTO' })).toBe(36_000);
    expect(aDevolverSpei({ ...spei, motivo: 'MONTO_DISTINTO', recibidoCentavos: 50_000 })).toBe(50_000);
    expect(aDevolverSpei({ ...spei, motivo: 'CARGO_DISTINTO', recibidoCentavos: 12_345 })).toBe(12_345);
    expect(aDevolverSpei({ ...spei, motivo: 'MONTO_DISTINTO', recibidoCentavos: null })).toBeNull();
  });

  it('PAGO_YA_NO_APLICA y TICKET_ANULADO: el total más los $6 (la causa no es del residente), también ya reembolsado', () => {
    expect(aDevolverSpei({ ...spei, motivo: 'PAGO_YA_NO_APLICA:MES_YA_PAGADO' })).toBe(36_600);
    expect(aDevolverSpei({ ...spei, motivo: 'TICKET_ANULADO' })).toBe(36_600);
    expect(aDevolverSpei({ ...spei, estado: 'reembolsado', motivo: 'TICKET_ANULADO' })).toBe(36_600);
  });

  it('nulo con tarjeta, en otro estado o reembolsado fuera de keyloop', () => {
    expect(aDevolverSpei({ ...spei, medio: 'tarjeta', cargoServicioCentavos: 0, motivo: 'TICKET_ANULADO' })).toBeNull();
    expect(aDevolverSpei({ ...spei, estado: 'aplicado', motivo: null })).toBeNull();
    expect(aDevolverSpei({ ...spei, estado: 'reembolsado', motivo: 'REEMBOLSADO_FUERA' })).toBeNull();
  });

  it('Q-4: la clave de rastreo es alfanumérica, de 1 a 30', () => {
    for (const ok of ['A', 'MBAN01002612210012345678', 'a'.repeat(30), '0123456789']) expect([ok, CLAVE_RASTREO.test(ok)]).toEqual([ok, true]);
    for (const no of ['', 'a'.repeat(31), 'ABC-123', 'ABC 123', 'Ñ1', 'ab_c']) expect([no, CLAVE_RASTREO.test(no)]).toEqual([no, false]);
  });
});
