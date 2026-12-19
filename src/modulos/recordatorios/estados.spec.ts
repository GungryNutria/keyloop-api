import { desenlace, esLimiteMeta } from './estados';
import { fechaAviso, pesosAviso } from './formato';

describe('desenlace de un envío (spec 021, T-3)', () => {
  it('2xx: enviado con su wamid', () => {
    expect(desenlace({ ok: true, wamid: 'wamid.1' })).toEqual({ estado: 'enviado', wamid: 'wamid.1', error: null, pausar: false, agotado: false });
  });

  it('timeout y red: incierto y nunca se reintenta', () => {
    expect(desenlace({ ok: false, motivo: 'timeout', estado: null, metaCodigo: null })).toMatchObject({ estado: 'incierto', error: 'timeout', agotado: true, pausar: false });
    expect(desenlace({ ok: false, motivo: 'red', estado: null, metaCodigo: null })).toMatchObject({ estado: 'incierto', error: 'red', agotado: true });
  });

  it('un rechazo de Meta: fallido que se reintenta; 429 o 130429 además pausan la corrida', () => {
    expect(desenlace({ ok: false, motivo: 'http', estado: 400, metaCodigo: 131026 })).toEqual({ estado: 'fallido', wamid: null, error: '400 (meta 131026)', pausar: false, agotado: false });
    expect(desenlace({ ok: false, motivo: 'http', estado: 429, metaCodigo: null })).toMatchObject({ estado: 'fallido', pausar: true, agotado: false });
    expect(desenlace({ ok: false, motivo: 'http', estado: 400, metaCodigo: 130429 })).toMatchObject({ estado: 'fallido', pausar: true });
    expect(esLimiteMeta({ ok: false, motivo: 'http', estado: 503, metaCodigo: null })).toBe(false);
    expect(esLimiteMeta({ ok: true, wamid: null })).toBe(false);
  });

  it('celular inválido: fallido sin reintento', () => {
    expect(desenlace({ ok: false, motivo: 'celular', estado: null, metaCodigo: null })).toMatchObject({ estado: 'fallido', error: 'celular', agotado: true, pausar: false });
  });

  it('formato de la plantilla: fecha corta en español y pesos con centavos', () => {
    expect([fechaAviso('2026-12-15'), fechaAviso('2027-01-01')]).toEqual(['15 dic 2026', '1 ene 2027']);
    expect([pesosAviso(60000), pesosAviso(123456), pesosAviso(5)]).toEqual(['$600.00', '$1,234.56', '$0.05']);
  });
});
