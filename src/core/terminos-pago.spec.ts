import { SHA256_HEX, VERSION_AVISO } from './aviso-privacidad';
import { sonTerminosVigentes, TERMINOS_PAGO_VIGENTES } from './terminos-pago';

describe('términos y política de reembolsos del pago en línea vigentes (spec 020 F2, T-2b)', () => {
  it('la constante tiene una versión y un sha256 con el formato que acepta la base, y sigue en borrador (texto de ejemplo)', () => {
    expect(TERMINOS_PAGO_VIGENTES.version).toMatch(VERSION_AVISO);
    expect(TERMINOS_PAGO_VIGENTES.sha256).toMatch(SHA256_HEX);
    expect(TERMINOS_PAGO_VIGENTES.borrador).toBe(true);
  });

  it('solo la versión vigente es vigente', () => {
    const v = { version: '2026-12-19', sha256: 'a'.repeat(64), borrador: false };
    expect([sonTerminosVigentes('2026-12-19', v), sonTerminosVigentes('2026-12-18', v), sonTerminosVigentes('2026-12-19-2', v)]).toEqual([true, false, false]);
    expect(sonTerminosVigentes(TERMINOS_PAGO_VIGENTES.version)).toBe(true);
  });
});
