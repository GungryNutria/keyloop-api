import { razonNoAutorizable } from './autorizacion';

describe('razonNoAutorizable (regla de dos personas)', () => {
  const caja = { usuarioId: 'u-caja', rol: 'cajero' as const };
  const sup = { usuarioId: 'u-sup', rol: 'supervisor' as const };
  const admin = { usuarioId: 'u-admin', rol: 'administrador' as const };
  const suspension = (solicitadaPor: string) => ({ tipo: 'suspension', solicitadaPor, registroDineroPor: null });

  it('spec 035: quien solicitó no aprueba lo suyo si es supervisor; el administrador sí (R1, R4)', () => {
    // La spec 019 (P1) lo prohibía también al administrador; la 035 lo abre solo a ese rol.
    expect(razonNoAutorizable(sup, suspension('u-sup'), undefined)).toBe('Nadie autoriza lo que solicitó.');
    expect(razonNoAutorizable(admin, suspension('u-admin'), undefined)).toBeNull();
    // discriminante: otra persona con permiso sí puede
    expect(razonNoAutorizable(admin, suspension('u-sup'), undefined)).toBeNull();
    expect(razonNoAutorizable(sup, suspension('u-caja'), undefined)).toBeNull();
  });

  it('el cajero no autoriza', () => {
    expect(razonNoAutorizable(caja, suspension('u-sup'), undefined)).toBe('No tienes permiso para autorizar.');
  });

  it('el supervisor no autoriza lo que cobró y lo cobrado por un supervisor lo autoriza un administrador; el administrador autoriza lo que él cobró (035)', () => {
    const anulacion = { tipo: 'anulacion', solicitadaPor: 'u-caja', registroDineroPor: 'u-sup' };
    expect(razonNoAutorizable(sup, anulacion, 'supervisor')).toBe('Nadie autoriza lo que cobró.');
    expect(razonNoAutorizable({ usuarioId: 'u-sup2', rol: 'supervisor' }, anulacion, 'supervisor')).toBe('Lo cobrado por un supervisor lo autoriza un administrador.');
    expect(razonNoAutorizable(admin, anulacion, 'supervisor')).toBeNull();
    // un cajero pide anular un ticket que cobró el administrador: ese administrador lo aprueba (decisión de la 035); un supervisor no
    const cobradoPorAdmin = { tipo: 'anulacion', solicitadaPor: 'u-caja', registroDineroPor: 'u-admin' };
    expect(razonNoAutorizable(admin, cobradoPorAdmin, 'administrador')).toBeNull();
    expect(razonNoAutorizable(sup, { ...cobradoPorAdmin, registroDineroPor: 'u-sup' }, 'administrador')).toBe('Nadie autoriza lo que cobró.');
  });

  it('el ajuste de cierre exige además cierre.modificar: solo el administrador', () => {
    const ajuste = { tipo: 'cierre_ajuste', solicitadaPor: 'u-caja', registroDineroPor: null };
    expect(razonNoAutorizable(sup, ajuste, undefined)).toBe('No tienes permiso para autorizar.');
    expect(razonNoAutorizable(admin, ajuste, undefined)).toBeNull();
  });
});
