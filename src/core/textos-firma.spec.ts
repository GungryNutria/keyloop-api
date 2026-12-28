import { AVISO_PRIVACIDAD_VIGENTE } from './aviso-privacidad';
import { DATO_PRIVADA, datosUsados, documentoDe, estaFirmado, faltanDatos, firmaDocumentos, MANIFIESTO, resolverTexto, revisarVariables, sigueValiendo } from './textos-firma';

const DATOS = { fraccionamientoNombre: 'Fraccionamiento Ejemplo', casetaResidentes: 'Caseta Norte', casetaVisitas: null, asociacionColonos: ' ' };

describe('textos que se firman (spec 045)', () => {
  it('quién firma y qué documento le toca', () => {
    expect(['residente', 'proveedor', 'escolar', 'personal_especial', 'visita_programada'].filter(firmaDocumentos)).toEqual(['residente', 'proveedor', 'escolar']);
    expect([documentoDe('reglamento', 'escolar'), documentoDe('aviso_privacidad', 'escolar')]).toEqual(['reglamento_escolar', 'aviso_privacidad']);
  });

  it('el aviso que se firma es el vigente del portal', () => {
    expect(MANIFIESTO.aviso_privacidad.at(-1)).toMatchObject({ version: AVISO_PRIVACIDAD_VIGENTE.version, sha256: AVISO_PRIVACIDAD_VIGENTE.sha256, borrador: AVISO_PRIVACIDAD_VIGENTE.borrador });
  });

  it('una variable que no existe, sin declarar, declarada de más o mal cerrada se nota', () => {
    expect(revisarVariables('En {{fraccionamiento}} y {{ caseta_visitas }}.', ['fraccionamiento', 'caseta_visitas'])).toEqual([]);
    expect(revisarVariables('{{colegios}} {{asociacion}} {{fraccionamiento', ['caseta_visitas'])).toEqual(['usa {{colegios}}, que no existe', 'usa {{asociacion}} sin declararla', 'declara {{caseta_visitas}} y no la usa', 'tiene llaves sin cerrar']);
  });

  it('dice qué dato falta, pone los que hay y guarda solo los que usó', () => {
    expect(faltanDatos(['asociacion', 'fraccionamiento', 'caseta_visitas'], DATOS)).toEqual(['casetaVisitas', 'asociacionColonos']);
    expect(faltanDatos(['caseta_residentes'], DATOS)).toEqual([]);
    expect(resolverTexto('{{fraccionamiento}}: {{caseta_residentes}}, {{fraccionamiento}}', DATOS)).toBe('Fraccionamiento Ejemplo: Caseta Norte, Fraccionamiento Ejemplo');
    expect(datosUsados(['caseta_residentes'], DATOS)).toEqual({ casetaResidentes: 'Caseta Norte' });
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
