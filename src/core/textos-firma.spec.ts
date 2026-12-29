import { leerMarkdown } from './markdown';
import { AVISO_PRIVACIDAD_VIGENTE } from './aviso-privacidad';
import { datoEnTexto, datosUsados, documentoDe, estaFirmado, firmaDocumentos, MANIFIESTO, resolverTexto, revisarVariables, sigueValiendo } from './textos-firma';

const DATOS = { nombre: 'Privada Ejemplo' };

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

  it('el fraccionamiento es el nombre de la privada, tal cual, y se guarda solo lo que usó', () => {
    expect(resolverTexto('{{fraccionamiento}}, {{ fraccionamiento }}.', DATOS)).toBe('Privada Ejemplo, Privada Ejemplo.');
    expect([datosUsados(['fraccionamiento'], DATOS), datosUsados([], DATOS)]).toEqual([DATOS, {}]);
  });

  it('el nombre de la privada no puede cambiar el formato del texto: se quitan los signos del Markdown, las llaves y los saltos de renglón', () => {
    const raro = { nombre: '  **Privada** _Inventada_ #2 [Norte](https://x.test) `a` <b> {{fraccionamiento}} |~\\\n# Lomas (Etapa 2)  ' };
    const limpio = 'Privada Inventada 2 Norte(https://x.test) a b fraccionamiento Lomas (Etapa 2)';
    expect([datoEnTexto(raro.nombre), resolverTexto('en el fraccionamiento {{fraccionamiento}}.', raro), datosUsados(['fraccionamiento'], raro)]).toEqual([
      limpio, `en el fraccionamiento ${limpio}.`, { nombre: limpio },
    ]);
    expect(leerMarkdown(resolverTexto('En el fraccionamiento {{fraccionamiento}}.', raro))).toEqual([{ tipo: 'parrafo', hijos: [{ tipo: 'texto', texto: `En el fraccionamiento ${limpio}.` }] }]);
    expect(datoEnTexto('Privada Ñandú-Peña, A.C.')).toBe('Privada Ñandú-Peña, A.C.');
  });

  it('los reglamentos 2026-12-29 dicen «en el fraccionamiento <nombre>» y no exigen firmar otra vez: lo firmado con 2026-12-28-2 sigue valiendo', () => {
    for (const d of ['reglamento_residente', 'reglamento_proveedor', 'reglamento_escolar'] as const) {
      expect([d, MANIFIESTO[d].at(-1)]).toEqual([d, expect.objectContaining({ version: '2026-12-29', borrador: false, exigeFirmarOtraVez: false })]);
      expect([d, estaFirmado(['2026-12-28-2'], MANIFIESTO[d])]).toEqual([d, true]);
    }
  });

  it('una versión nueva solo se vuelve a firmar si lo exige; saltarse una que lo exigía cuenta', () => {
    const v = (...exige: boolean[]) => exige.map((e, i) => ({ version: `v${i + 1}`, exigeFirmarOtraVez: e }));
    expect([estaFirmado([], v(false)), estaFirmado(['v1'], v(true)), estaFirmado(['v1'], v(false, false)), estaFirmado(['v1'], v(false, true)), estaFirmado(['v1'], v(false, true, false)), estaFirmado(['v1', 'v2'], v(false, true, false))]).toEqual([false, true, true, false, false, true]);
    expect(sigueValiendo('borrada', v(false))).toBe(false);
  });
});
