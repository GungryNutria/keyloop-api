import { AVISO_PRIVACIDAD_VIGENTE } from './aviso-privacidad';
import { DATO_PRIVADA, datosUsados, documentoDe, estaFirmado, faltanDatos, firmaDocumentos, MANIFIESTO, resolverTexto, revisarVariables, sigueValiendo } from './textos-firma';

const DATOS = { fraccionamientoNombre: 'Fraccionamiento Ejemplo' };

describe('textos que se firman (spec 045)', () => {
  it('quién firma y qué documento le toca', () => {
    expect(['residente', 'proveedor', 'escolar', 'personal_especial', 'visita_programada'].filter(firmaDocumentos)).toEqual(['residente', 'proveedor', 'escolar']);
    expect([documentoDe('reglamento', 'escolar'), documentoDe('aviso_privacidad', 'escolar')]).toEqual(['reglamento_escolar', 'aviso_privacidad']);
  });

  it('el aviso que se firma es el vigente del portal', () => {
    expect(MANIFIESTO.aviso_privacidad.at(-1)).toMatchObject({ version: AVISO_PRIVACIDAD_VIGENTE.version, sha256: AVISO_PRIVACIDAD_VIGENTE.sha256, borrador: AVISO_PRIVACIDAD_VIGENTE.borrador });
  });

  it('una variable que no existe, sin declarar, declarada de más o mal cerrada se nota', () => {
    expect(revisarVariables('En {{fraccionamiento}} y {{ fraccionamiento }}.', ['fraccionamiento'])).toEqual([]);
    expect(revisarVariables('{{colegios}} {{fraccionamiento}} {{fraccionamiento', [])).toEqual(['usa {{colegios}}, que no existe', 'usa {{fraccionamiento}} sin declararla', 'tiene llaves sin cerrar']);
    expect(revisarVariables('Nada', ['fraccionamiento'])).toEqual(['declara {{fraccionamiento}} y no la usa']);
  });

  it('las casetas y la asociación ya no son datos: solo las puede llevar una versión anterior, que no se edita', () => {
    const viejo = ['{{fraccionamiento}}: {{caseta_visitas}}', ['fraccionamiento', 'caseta_visitas']] as const;
    expect([revisarVariables(...viejo, true), revisarVariables(...viejo)]).toEqual([[], ['usa {{caseta_visitas}}, que no existe']]);
    for (const d of ['reglamento_residente', 'reglamento_proveedor', 'reglamento_escolar'] as const) {
      expect([d, MANIFIESTO[d].at(-1)?.variables, MANIFIESTO[d][0].version]).toEqual([d, ['fraccionamiento'], '2026-12-27']);
      // Lo firmado con un texto de ejemplo no cuenta como el aprobado.
      expect([['2026-12-27', '2026-12-28'], ['2026-12-28-2']].map((firmadas) => estaFirmado(firmadas, MANIFIESTO[d]))).toEqual([false, true]);
    }
  });

  it('dice qué dato falta, pone los que hay y guarda solo los que usó', () => {
    for (const vacio of [null, ' ']) expect(faltanDatos(['fraccionamiento'], { fraccionamientoNombre: vacio })).toEqual(['fraccionamientoNombre']);
    expect([faltanDatos(['fraccionamiento'], DATOS), faltanDatos([], { fraccionamientoNombre: null })]).toEqual([[], []]);
    expect(resolverTexto('{{fraccionamiento}}, {{ fraccionamiento }}.', DATOS)).toBe('Fraccionamiento Ejemplo, Fraccionamiento Ejemplo.');
    expect([datosUsados(['fraccionamiento'], DATOS), datosUsados([], DATOS)]).toEqual([DATOS, {}]);
  });

  it('un dato de la privada no puede cambiar el formato del texto', () => {
    for (const bien of ['Fraccionamiento Ñandú de la Peña', 'Caseta 2 (Norte)', "Asociación «x»".replace(/[«»]/g, '"'), 'A']) expect([bien, DATO_PRIVADA.test(bien)]).toEqual([bien, true]);
    for (const mal of ['', ' Caseta', '1. Caseta', '- Caseta', '# Caseta', '**Caseta**', 'Caseta\nDos', 'Caseta [x](y)', '{{asociacion}}', 'Caseta <b>', `A${'a'.repeat(120)}`]) expect([mal, DATO_PRIVADA.test(mal)]).toEqual([mal, false]);
  });

  it('una versión nueva solo se vuelve a firmar si lo exige; saltarse una que lo exigía cuenta', () => {
    const v = (...exige: boolean[]) => exige.map((e, i) => ({ version: `v${i + 1}`, exigeFirmarOtraVez: e }));
    expect([estaFirmado([], v(false)), estaFirmado(['v1'], v(true)), estaFirmado(['v1'], v(false, false)), estaFirmado(['v1'], v(false, true)), estaFirmado(['v1'], v(false, true, false)), estaFirmado(['v1', 'v2'], v(false, true, false))]).toEqual([false, true, true, false, false, true]);
    expect(sigueValiendo('borrada', v(false))).toBe(false);
  });
});
