import { razonNoAutorizable } from './autorizacion';

describe('razonNoAutorizable (regla de dos personas)', () => {
  const caja = { usuarioId: 'u-caja', rol: 'cajero' as const };
  const sup = { usuarioId: 'u-sup', rol: 'supervisor' as const };
  const admin = { usuarioId: 'u-admin', rol: 'administrador' as const };
  const suspension = (solicitadaPor: string) => ({ tipo: 'suspension', solicitadaPor, registroDineroPor: null });

  it('quien solicitó no puede aprobar su propia solicitud (P1 de la spec 019: sin autoaprobación), aunque sea administrador', () => {
    expect(razonNoAutorizable(sup, suspension('u-sup'), undefined)).toBe('Nadie autoriza lo que solicitó.');
    expect(razonNoAutorizable(admin, suspension('u-admin'), undefined)).toBe('Nadie autoriza lo que solicitó.');
    // discriminante: otra persona con permiso sí puede
    expect(razonNoAutorizable(admin, suspension('u-sup'), undefined)).toBeNull();
    expect(razonNoAutorizable(sup, suspension('u-caja'), undefined)).toBeNull();
  });

  it('el cajero no autoriza', () => {
    expect(razonNoAutorizable(caja, suspension('u-sup'), undefined)).toBe('No tienes permiso para autorizar.');
  });

  it('nadie autoriza lo que cobró, y lo cobrado por un supervisor lo autoriza un administrador', () => {
    const anulacion = { tipo: 'anulacion', solicitadaPor: 'u-caja', registroDineroPor: 'u-sup' };
    expect(razonNoAutorizable(sup, anulacion, 'supervisor')).toBe('Nadie autoriza lo que cobró.');
    expect(razonNoAutorizable({ usuarioId: 'u-sup2', rol: 'supervisor' }, anulacion, 'supervisor')).toBe('Lo cobrado por un supervisor lo autoriza un administrador.');
    expect(razonNoAutorizable(admin, anulacion, 'supervisor')).toBeNull();
  });

  it('el ajuste de cierre exige además cierre.modificar: solo el administrador', () => {
    const ajuste = { tipo: 'cierre_ajuste', solicitadaPor: 'u-caja', registroDineroPor: null };
    expect(razonNoAutorizable(sup, ajuste, undefined)).toBe('No tienes permiso para autorizar.');
    expect(razonNoAutorizable(admin, ajuste, undefined)).toBeNull();
  });
});
