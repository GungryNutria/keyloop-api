import { sinCobroDeTipo } from './precios';
import type { TipoTitular } from './tipos';

describe('sinCobroDeTipo (spec 005, R-4; regla de alta REQ-54, REQ-109)', () => {
  const gratis = { mensualPersonalEspecial: 0 };
  const conPrecio = { mensualPersonalEspecial: 5000 };

  it('la visita programada nunca se cobra, haya o no tarifa', () => {
    expect([sinCobroDeTipo('visita_programada', gratis), sinCobroDeTipo('visita_programada', conPrecio), sinCobroDeTipo('visita_programada', null)]).toEqual([true, true, true]);
  });

  it('el personal especial queda sin cobro solo con precio $0', () => {
    expect(sinCobroDeTipo('personal_especial', gratis)).toBe(true);
    expect(sinCobroDeTipo('personal_especial', conPrecio)).toBe(false);
    expect(sinCobroDeTipo('personal_especial', null)).toBe(false);
  });

  it('residente, proveedor y escolar siempre se cobran', () => {
    for (const tipo of ['residente', 'proveedor', 'escolar'] as TipoTitular[]) {
      expect([tipo, sinCobroDeTipo(tipo, gratis), sinCobroDeTipo(tipo, conPrecio), sinCobroDeTipo(tipo, null)]).toEqual([tipo, false, false, false]);
    }
  });
});
