import { pagadoHastaAlReanudar } from './conversion';
import { entraEnCarga } from './estado-cobranza';
import { diferenciaMeses } from './meses';
import {
  adeudoAlSuspender, estadoConReanudacion, naceSuspendido, reanudadoVigente, rechazoSuspension, suspendidoVigente, suspensionAutomatica, suspensionConReanudacion, tieneAdeudo, vistaSuspendido,
} from './suspendido';
import { estadoCobranza } from './estado-cobranza';

describe('suspender y reanudar (spec 019)', () => {
  describe('pagadoHastaAlReanudar(P, S0, H): se cobra desde H, S0..H−1 no se deben y el adeudo previo se conserva', () => {
    it('P < S0: la deuda P+1..S0−1 conserva sus meses y termina en H−1 (P\' = P + (H − S0))', () => {
      // S0 = 2026-09, H = 2026-12, P = 2026-05: debía 2026-06..2026-08 (3); al reanudar debe 3 + H = 4 meses.
      const p = pagadoHastaAlReanudar('2026-05', '2026-09', '2026-12');
      expect(p).toBe('2026-08');
      expect(diferenciaMeses(p, '2026-12')).toBe(4);
    });

    it('P = S0 − 1 (al corriente al suspender): debe solo H', () => {
      expect(pagadoHastaAlReanudar('2026-08', '2026-09', '2026-12')).toBe('2026-11');
    });

    it('P > H (prepago más allá de hoy): tampoco se recorre, P\' = H − 1 (regla vigente, pendiente de Aron)', () => {
      expect(pagadoHastaAlReanudar('2027-06', '2026-12', '2027-01')).toBe('2026-12');
    });

    it('P ≥ S0 (prepago): no se recorre, P\' = H − 1 (se pierde lo pagado de más)', () => {
      expect(pagadoHastaAlReanudar('2026-09', '2026-09', '2026-12')).toBe('2026-11');
      expect(pagadoHastaAlReanudar('2026-11', '2026-09', '2026-12')).toBe('2026-11');
      expect(pagadoHastaAlReanudar('2027-03', '2026-09', '2026-12')).toBe('2026-11');
    });

    it('P nulo (nunca pagó): P\' = H − 1', () => {
      expect(pagadoHastaAlReanudar(null, '2026-09', '2026-12')).toBe('2026-11');
    });

    it('H = S0 (se reanuda en el mismo periodo): con P < S0 no cambia; con P ≥ S0 queda en H − 1', () => {
      expect(pagadoHastaAlReanudar('2026-05', '2026-12', '2026-12')).toBe('2026-05');
      expect(pagadoHastaAlReanudar('2026-11', '2026-12', '2026-12')).toBe('2026-11');
      expect(pagadoHastaAlReanudar('2026-12', '2026-12', '2026-12')).toBe('2026-11');
    });

    it('acepta las fechas de día 1 de la base', () => {
      expect(pagadoHastaAlReanudar('2026-05-01', '2026-09-01', '2026-12')).toBe('2026-08');
    });

    it('cruza de año', () => {
      expect(pagadoHastaAlReanudar('2026-10', '2026-12', '2027-03')).toBe('2027-01');
    });
  });

  it('suspendidoVigente: desde ≤ periodo en curso (con el día de inicio de la privada)', () => {
    expect(suspendidoVigente(null, '2026-12-18', 1)).toBe(false);
    expect(suspendidoVigente('2026-12-01', '2026-12-18', 1)).toBe(true);
    expect(suspendidoVigente('2026-11', '2026-12-18', 1)).toBe(true);
    expect(suspendidoVigente('2027-01-01', '2026-12-18', 1)).toBe(false);
    // Con D = 15, el 2026-12-10 aún corre el periodo 2026-11: una suspensión desde 2026-12 todavía no está vigente.
    expect(suspendidoVigente('2026-12-01', '2026-12-10', 15)).toBe(false);
    expect(suspendidoVigente('2026-12-01', '2026-12-15', 15)).toBe(true);
  });

  it('adeudoAlSuspender: de P+1 a S0−1', () => {
    expect(adeudoAlSuspender('2026-05-01', '2026-09-01')).toEqual({ desde: '2026-06', hasta: '2026-08', meses: 3 });
    expect(adeudoAlSuspender('2026-08', '2026-09')).toBeNull();
    expect(adeudoAlSuspender('2026-10', '2026-09')).toBeNull();
    expect(adeudoAlSuspender(null, '2026-09')).toBeNull();
  });

  it('vistaSuspendido', () => {
    expect(vistaSuspendido(null, '2026-05', '2026-12-18', 1)).toBeNull();
    expect(vistaSuspendido('2026-12-01', '2026-10-01', '2026-12-18', 1)).toEqual({ desde: '2026-12', vigente: true, adeudoPrevio: { desde: '2026-11', hasta: '2026-11', meses: 1 }, automatica: false });
    // Spec 027: sin ningún pago registrado es la suspensión automática.
    expect(vistaSuspendido('2026-12-01', null, '2026-12-18', 1)).toEqual({ desde: '2026-12', vigente: true, adeudoPrevio: null, automatica: true });
  });

  it('spec 027: suspensión automática = suspendido sin pagos; nace suspendido el TAG activo, con cobro, sin pagos ni suspensión', () => {
    expect([suspensionAutomatica('2026-12-01', null), suspensionAutomatica('2026-12', '2026-11'), suspensionAutomatica(null, null)]).toEqual([true, false, false]);
    const t = { estadoAdmin: 'activo', sinCobro: false, pagadoHasta: null, suspendidoDesde: null };
    expect(naceSuspendido(t)).toBe(true);
    expect([
      naceSuspendido({ ...t, estadoAdmin: 'cancelado' }), naceSuspendido({ ...t, estadoAdmin: 'pendiente_activar' }), naceSuspendido({ ...t, sinCobro: true }),
      naceSuspendido({ ...t, pagadoHasta: '2026-11' }), naceSuspendido({ ...t, suspendidoDesde: '2026-12' }),
    ]).toEqual([false, false, false, false, false]);
  });

  describe('rechazoSuspension', () => {
    const base = { accion: 'suspender' as const, motivo: 'Lo pidió el residente', desdePedido: undefined, periodoHoy: '2026-12', desdeActual: null, pagadoHasta: '2026-11-01', estadoCobranza: 'MOROSO' as const };
    it('procede sin desde o con el periodo en curso', () => {
      expect(rechazoSuspension(base)).toBeNull();
      expect(rechazoSuspension({ ...base, desdePedido: '2026-12' })).toBeNull();
      expect(rechazoSuspension({ ...base, accion: 'reanudar', desdeActual: '2026-12-01' })).toBeNull();
    });
    it('motivo obligatorio', () => {
      expect(rechazoSuspension({ ...base, motivo: '  ' })?.codigo).toBe('MOTIVO_REQUERIDO');
      expect(rechazoSuspension({ ...base, motivo: undefined })?.estado).toBe(422);
    });
    it('desde distinto del periodo en curso: 400', () => {
      expect(rechazoSuspension({ ...base, desdePedido: '2027-01' })).toMatchObject({ estado: 400, codigo: 'VALIDACION' });
      expect(rechazoSuspension({ ...base, desdePedido: '2026-11' })).toMatchObject({ estado: 400, codigo: 'VALIDACION' });
    });
    it('no se suspende si debe meses anteriores a H (P < H − 1) o si nunca pagó; deber solo H o ir adelantado sí se permite', () => {
      expect(rechazoSuspension({ ...base, pagadoHasta: '2026-10' })).toMatchObject({ estado: 422, codigo: 'TIENE_ADEUDO' });
      expect(rechazoSuspension({ ...base, pagadoHasta: null })?.codigo).toBe('TIENE_ADEUDO');
      expect(rechazoSuspension({ ...base, pagadoHasta: '2026-11' })).toBeNull();
      expect(rechazoSuspension({ ...base, pagadoHasta: '2027-04' })).toBeNull();
      // reanudar no revisa el adeudo
      // (spec 027: con P nulo la suspensión es automática y no se reanuda: ver abajo)
      expect(rechazoSuspension({ ...base, accion: 'reanudar', desdeActual: '2026-12-01', pagadoHasta: '2026-05-01' })).toBeNull();
      expect([tieneAdeudo('2026-10-01', '2026-12', 'SUSPENDER'), tieneAdeudo('2026-11-01', '2026-12', 'MOROSO'), tieneAdeudo('2026-12', '2027-01', 'AVISAR')]).toEqual([true, false, false]);
    });

    it('después del corte de H sin pagarlo (SUSPENDER con P = H − 1) tampoco; dentro de la ventana D+1..D+N sí', () => {
      // D = 15, N = 10, gracia 0, P = 2026-11, H = 2026-12: el 20-dic está en la ventana (MOROSO), el 26-dic ya pasó el corte.
      const estado = (hoy: string) => estadoCobranza({ pagadoHasta: '2026-11', sinCobro: false, hoy, mesesGracia: 0, diasAviso: 7, diaInicio: 15, diasParaPagar: 10 });
      expect(estado('2026-12-20')).toBe('MOROSO');
      expect(estado('2026-12-26')).toBe('SUSPENDER');
      expect(rechazoSuspension({ ...base, estadoCobranza: estado('2026-12-20') })).toBeNull();
      expect(rechazoSuspension({ ...base, estadoCobranza: estado('2026-12-26') })?.codigo).toBe('TIENE_ADEUDO');
    });

    it('transiciones inválidas', () => {
      expect(rechazoSuspension({ ...base, desdeActual: '2026-12-01' })?.codigo).toBe('TRANSICION_INVALIDA');
      expect(rechazoSuspension({ ...base, accion: 'reanudar' })?.codigo).toBe('TRANSICION_INVALIDA');
    });

    it('spec 027 (P1): la suspensión automática no se reanuda (se reactiva cobrando); la manual sí', () => {
      const reanudar = { ...base, accion: 'reanudar' as const, desdeActual: '2026-12-01' };
      expect(rechazoSuspension({ ...reanudar, pagadoHasta: null })).toEqual(expect.objectContaining({ estado: 422, codigo: 'REACTIVAR_COBRANDO' }));
      expect(rechazoSuspension(reanudar)).toBeNull();
    });
  });

  it('reanudación vigente: en el periodo en que se reanudó y debiendo solo ese periodo, SUSPENDER cuenta como MOROSO (ventana)', () => {
    // D = 15: el 2026-12-26 corre el periodo 2026-12.
    expect(reanudadoVigente('2026-12-01', '2026-11-01', '2026-12-26', 15)).toBe(true);
    expect(reanudadoVigente('2026-12', '2026-10', '2026-12-26', 15)).toBe(false); // debe más que el periodo de la reanudación
    expect(reanudadoVigente('2026-12', '2026-12', '2026-12-26', 15)).toBe(false); // ya pagó
    expect(reanudadoVigente('2026-12', '2026-11', '2027-01-15', 15)).toBe(false); // ya corre el periodo siguiente
    expect(reanudadoVigente('2026-12', '2026-11', '2026-12-10', 15)).toBe(false); // aún corría 2026-11
    expect(reanudadoVigente(null, '2026-11', '2026-12-26', 15)).toBe(false);
    expect(reanudadoVigente('2026-12', null, '2026-12-26', 15)).toBe(false);
    expect(estadoConReanudacion('SUSPENDER', true)).toBe('MOROSO');
    expect(estadoConReanudacion('SUSPENDER', false)).toBe('SUSPENDER');
    expect(estadoConReanudacion('AVISAR', true)).toBe('AVISAR');
    expect(suspensionConReanudacion('SUSPENDIDO', true)).toBeNull();
    expect(suspensionConReanudacion('SUSPENDIDO', false)).toBe('SUSPENDIDO');
  });

  it('entraEnCarga: un suspendido no entra', () => {
    expect(entraEnCarga('OK', 'activo', true)).toBe(false);
    expect(entraEnCarga('OK', 'activo', false)).toBe(true);
  });
});
