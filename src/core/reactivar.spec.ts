import { noReactivable } from './reactivar';

describe('spec 017, S-4: noReactivable', () => {
  const t = (estadoAdmin: string, repuesto = false, anulado = false) => ({ estadoAdmin, repuesto, anulado });
  it.each([
    [t('cancelado'), null],
    [t('cancelado', true), 'REPUESTO'],
    [t('cancelado', false, true), 'ANULADO'],
    [t('cancelado', true, true), 'REPUESTO'],
    [t('activo', true, true), null],
    [t('pendiente_activar', false, true), null],
  ])('%j → %s', (entrada, esperado) => {
    expect(noReactivable(entrada)).toBe(esperado);
  });
});
