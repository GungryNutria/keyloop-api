import { noReactivable, rechazoReactivar, SolicitudReactivar } from './reactivar';

describe('spec 017, S-4: noReactivable', () => {
  const t = (estadoAdmin: string, repuesto = false, anulado = false) => ({ estadoAdmin, repuesto, anulado });
  it.each([
    [t('cancelado'), null],
    [t('cancelado', true), 'REPUESTO'],
    [t('cancelado', false, true), 'ANULADO'],
    [t('cancelado', true, true), 'REPUESTO'],
    [{ ...t('cancelado', true, true), reasignado: true }, 'REASIGNADO'], // spec 041
    [t('activo', true, true), null],
    [t('pendiente_activar', false, true), null],
  ])('%j → %s', (entrada, esperado) => {
    expect(noReactivable(entrada)).toBe(esperado);
  });
});

describe('spec 017, S-4: rechazoReactivar (orden: motivo, transición, reasignado (spec 041), repuesto, anulado, titular en baja)', () => {
  const ok: SolicitudReactivar = { motivo: 'Volvió a pagar', estadoAdmin: 'cancelado', reasignado: false, repuesto: false, anulado: false, titularEnBaja: false };
  const codigo = (cambios: Partial<SolicitudReactivar>) => rechazoReactivar({ ...ok, ...cambios })?.codigo ?? null;

  it('un cancelado normal con motivo se reactiva', () => {
    expect(rechazoReactivar(ok)).toBeNull();
  });

  it.each<[Partial<SolicitudReactivar>, string]>([
    [{ motivo: undefined }, 'MOTIVO_REQUERIDO'],
    [{ motivo: null }, 'MOTIVO_REQUERIDO'],
    [{ motivo: '   ' }, 'MOTIVO_REQUERIDO'],
    [{ estadoAdmin: 'activo' }, 'TRANSICION_INVALIDA'],
    [{ estadoAdmin: 'pendiente_activar' }, 'TRANSICION_INVALIDA'],
    [{ reasignado: true }, 'TAG_REASIGNADO'],
    [{ repuesto: true }, 'TAG_REPUESTO_NO_REACTIVABLE'],
    [{ anulado: true }, 'TAG_ANULADO_NO_REACTIVABLE'],
    [{ titularEnBaja: true }, 'TITULAR_EN_BAJA'],
  ])('%j → %s', (cambios, esperado) => {
    expect(codigo(cambios)).toBe(esperado);
  });

  it('respeta el orden cuando fallan varias', () => {
    const todo = { motivo: '', estadoAdmin: 'activo', reasignado: true, repuesto: true, anulado: true, titularEnBaja: true };
    expect(codigo(todo)).toBe('MOTIVO_REQUERIDO');
    expect(codigo({ ...todo, motivo: 'x' })).toBe('TRANSICION_INVALIDA');
    expect(codigo({ ...todo, motivo: 'x', estadoAdmin: 'cancelado' })).toBe('TAG_REASIGNADO');
    expect(codigo({ ...todo, motivo: 'x', estadoAdmin: 'cancelado', reasignado: false })).toBe('TAG_REPUESTO_NO_REACTIVABLE');
    expect(codigo({ ...todo, motivo: 'x', estadoAdmin: 'cancelado', reasignado: false, repuesto: false })).toBe('TAG_ANULADO_NO_REACTIVABLE');
    expect(codigo({ ...todo, motivo: 'x', estadoAdmin: 'cancelado', reasignado: false, repuesto: false, anulado: false })).toBe('TITULAR_EN_BAJA');
  });

  it('códigos de estado HTTP: 409 para el titular en baja y el número reasignado', () => {
    expect(rechazoReactivar({ ...ok, titularEnBaja: true })?.estado).toBe(409);
    expect(rechazoReactivar({ ...ok, reasignado: true })?.estado).toBe(409);
    expect(rechazoReactivar({ ...ok, repuesto: true })?.estado).toBe(422);
  });
});
