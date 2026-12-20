import { AVISO_PRIVACIDAD_VIGENTE, esAvisoVigente, SHA256_HEX, VERSION_AVISO } from './aviso-privacidad';

describe('aviso de privacidad vigente (spec 023)', () => {
  it('la constante tiene una versión y un sha256 con el formato que acepta la base', () => {
    expect(AVISO_PRIVACIDAD_VIGENTE.version).toMatch(VERSION_AVISO);
    expect(AVISO_PRIVACIDAD_VIGENTE.sha256).toMatch(SHA256_HEX);
  });

  it('solo la misma versión con el mismo hash es la vigente', () => {
    const v = { version: '2026-12-19', sha256: 'a'.repeat(64), borrador: false };
    expect(esAvisoVigente({ version: '2026-12-19', sha256: 'a'.repeat(64) }, v)).toBe(true);
    expect(esAvisoVigente({ version: '2026-12-18', sha256: 'a'.repeat(64) }, v)).toBe(false);
    expect(esAvisoVigente({ version: '2026-12-19', sha256: 'b'.repeat(64) }, v)).toBe(false);
    expect(esAvisoVigente({ version: AVISO_PRIVACIDAD_VIGENTE.version, sha256: AVISO_PRIVACIDAD_VIGENTE.sha256 })).toBe(true);
  });

  it('los formatos rechazan lo que la base rechazaría', () => {
    expect('2026-12-19-2').toMatch(VERSION_AVISO);
    expect('2026-12-19x').not.toMatch(VERSION_AVISO);
    expect('A'.repeat(64)).not.toMatch(SHA256_HEX);
  });
});
