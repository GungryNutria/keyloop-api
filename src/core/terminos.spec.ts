import { createHash } from 'node:crypto';
import { SHA256_HEX, VERSION_AVISO } from './aviso-privacidad';
import { esVersionTerminosVigente, sonTerminosCondicionesVigentes, TERMINOS_VIGENTES, VERSION_TERMINOS_PROVISIONAL } from './terminos';

describe('términos y condiciones vigentes (spec 025, T-5)', () => {
  it('el Pagar compara solo la versión contra la vigente: la del texto de pago anterior (2026-12-19) ya no vale', () => {
    const v = { version: '2027-01-01', sha256: 'a'.repeat(64), borrador: false };
    expect([esVersionTerminosVigente('2027-01-01', v), esVersionTerminosVigente('2026-12-19', v), esVersionTerminosVigente('2027-01-01-2', v)]).toEqual([true, false, false]);
    expect(esVersionTerminosVigente(TERMINOS_VIGENTES.version)).toBe(true);
    expect(esVersionTerminosVigente('2026-12-19')).toBe(false);
  });

  it('la vigente tiene el formato que acepta la base', () => {
    expect(TERMINOS_VIGENTES.version).toMatch(VERSION_AVISO);
    expect(TERMINOS_VIGENTES.sha256).toMatch(SHA256_HEX);
  });

  it('mientras sea borrador, es la versión provisional 2026-12-21 con el hash del archivo provisional («PROVISIONAL» + LF)', () => {
    if (!TERMINOS_VIGENTES.borrador) return;
    expect(TERMINOS_VIGENTES.version).toBe('2026-12-21');
    expect(TERMINOS_VIGENTES.sha256).toBe(createHash('sha256').update('PROVISIONAL\n').digest('hex'));
  });

  it('guarda (review #104 B2): el texto definitivo es una versión nueva, nunca otro hash para la provisional', () => {
    expect(VERSION_TERMINOS_PROVISIONAL).toBe('2026-12-21');
    if (TERMINOS_VIGENTES.borrador) return;
    expect(TERMINOS_VIGENTES.version).not.toBe(VERSION_TERMINOS_PROVISIONAL);
  });

  it('solo la misma versión con el mismo hash es la vigente', () => {
    const v = { version: '2026-12-21', sha256: 'a'.repeat(64), borrador: false };
    expect(sonTerminosCondicionesVigentes({ version: '2026-12-21', sha256: 'a'.repeat(64) }, v)).toBe(true);
    expect(sonTerminosCondicionesVigentes({ version: '2026-12-20', sha256: 'a'.repeat(64) }, v)).toBe(false);
    expect(sonTerminosCondicionesVigentes({ version: '2026-12-21', sha256: 'b'.repeat(64) }, v)).toBe(false);
    expect(sonTerminosCondicionesVigentes({ version: TERMINOS_VIGENTES.version, sha256: TERMINOS_VIGENTES.sha256 })).toBe(true);
  });
});
