import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AVISO_PRIVACIDAD_VIGENTE } from '../core/aviso-privacidad';
import { TERMINOS_VIGENTES } from '../core/terminos';
import { cargarDocumentosLegales } from './documentos-legales';

describe('cargarDocumentosLegales (spec 055, AC-3)', () => {
  it.each([['aviso_privacidad', AVISO_PRIVACIDAD_VIGENTE], ['terminos', TERMINOS_VIGENTES]] as const)('el archivo vigente de %s tiene, byte por byte, el sha256 de su constante', (documento, v) => {
    const bytes = readFileSync(join(__dirname, '..', 'legal', documento, `${v.version}.md`));
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(v.sha256);
  });

  it('da versión, huella, borrador y el texto completo: quien recibe el texto puede recalcular su huella', () => {
    const d = cargarDocumentosLegales();
    expect(d).toEqual({ avisoPrivacidad: { ...AVISO_PRIVACIDAD_VIGENTE, texto: expect.any(String) }, terminos: { ...TERMINOS_VIGENTES, texto: expect.any(String) } });
    for (const x of [d.avisoPrivacidad, d.terminos]) expect(createHash('sha256').update(x.texto).digest('hex')).toBe(x.sha256);
  });

  it('con otra huella o sin el archivo de la versión vigente, no arranca', () => {
    expect(() => cargarDocumentosLegales(AVISO_PRIVACIDAD_VIGENTE, { ...TERMINOS_VIGENTES, sha256: 'a'.repeat(64) })).toThrow(`Texto legal inválido: terminos/${TERMINOS_VIGENTES.version}.md: no tiene la huella vigente`);
    expect(() => cargarDocumentosLegales({ ...AVISO_PRIVACIDAD_VIGENTE, version: '2099-01-01' })).toThrow('Texto legal inválido: aviso_privacidad/2099-01-01.md: no está');
  });
});
