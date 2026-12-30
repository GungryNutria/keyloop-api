import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { leerMarkdown } from '../core/markdown';
import { DOCUMENTOS_FIRMA, type DocumentoFirma, MANIFIESTO, type VersionTexto } from '../core/textos-firma';
import { cargarTextos, sha256 } from './textos-firma';

describe('cargarTextos (spec 045)', () => {
  const carpeta = mkdtempSync(join(tmpdir(), 'textos-'));
  afterAll(() => rmSync(carpeta, { recursive: true, force: true }));
  const vacio = Object.fromEntries(DOCUMENTOS_FIRMA.map((d) => [d, []])) as unknown as Record<DocumentoFirma, VersionTexto[]>;
  const escribir = (version: string, texto: string, x: Partial<VersionTexto> = {}): VersionTexto => {
    mkdirSync(join(carpeta, 'reglamento_escolar'), { recursive: true });
    writeFileSync(join(carpeta, 'reglamento_escolar', `${version}.md`), texto);
    return { version, sha256: sha256(texto), borrador: false, exigeFirmarOtraVez: false, variables: [], ...x };
  };
  const cargar = (versiones: VersionTexto[], produccion = false) => cargarTextos(produccion, { ...vacio, reglamento_escolar: versiones }, carpeta);

  it('los del repositorio están completos, y no sobra ningún archivo sin su renglón', () => {
    const c = cargarTextos(false);
    for (const d of DOCUMENTOS_FIRMA) {
      expect([d, c.vigente(d)?.version]).toEqual([d, MANIFIESTO[d].at(-1)?.version]);
      expect(readdirSync(join(__dirname, '..', 'legal', d)).sort()).toEqual(MANIFIESTO[d].map((v) => `${v.version}.md`).sort());
    }
  });

  it('cambiar el archivo sin cambiar de versión, un archivo que falta o una variable desconocida no dejan arrancar, y se dicen todos', () => {
    const cambiado = { ...escribir('2027-01-01', 'Texto uno'), sha256: sha256('Texto original') };
    const desconocida = escribir('2027-01-02', 'En {{colegio}}');
    const sinDeclarar = escribir('2027-01-03', 'En {{fraccionamiento}}');
    const ausente = { ...cambiado, version: '2027-01-04' };
    expect(() => cargar([cambiado, desconocida, sinDeclarar, ausente])).toThrow(/2027-01-01\.md: cambió sin cambiar de versión.*2027-01-02\.md: usa \{\{colegio\}\}, que no existe.*2027-01-03\.md: usa \{\{fraccionamiento\}\} sin declararla.*2027-01-04\.md: no está/s);
    // También en un borrador, y también en producción.
    expect(() => cargar([{ ...cambiado, borrador: true }], true)).toThrow(/cambió/);
  });

  it('un texto con letras que la fuente del PDF no tiene no deja arrancar, y se dice cuáles', () => {
    expect(() => cargar([escribir('2027-01-10', 'Señal ≥ 3 → «Łódź» 😀, bien: áéñ “x” – …')])).toThrow(/2027-01-10\.md: el PDF no puede escribir ≥ → Ł ź 😀$/);
    expect(cargar([escribir('2027-01-11', 'Acento suelto: Zoe\u0301\n\ty «bien» “x” – … • €')]).vigente('reglamento_escolar')?.version).toBe('2027-01-11');
  });

  it('un borrador no se usa en producción ni impide arrancar; la anterior sigue vigente', () => {
    const versiones = [escribir('2027-02-01', 'Definitivo'), escribir('2027-02-02', 'Borrador', { borrador: true })];
    expect([cargar(versiones, true), cargar(versiones, false)].map((c) => c.vigente('reglamento_escolar')?.version)).toEqual(['2027-02-01', '2027-02-02']);
    const solo = cargar([versiones[1]], true);
    expect([solo.vigente('reglamento_escolar'), solo.versiones('reglamento_escolar')]).toEqual([undefined, []]);
  });

  it('en producción se firman el aviso y los tres reglamentos aprobados, sin los de ejemplo', () => {
    const c = cargarTextos(true);
    expect(DOCUMENTOS_FIRMA.map((d) => c.versiones(d).map((v) => v.version))).toEqual([['2026-12-20', '2026-12-29'], ['2026-12-28-2', '2026-12-29'], ['2026-12-28-2', '2026-12-29'], ['2026-12-28-2', '2026-12-29']]);
  });

  it('los reglamentos aprobados conservan su numeración, que salta: «1.-» es texto del párrafo, no una lista que se vuelva a numerar', () => {
    const numeros = (d: DocumentoFirma) =>
      leerMarkdown(cargarTextos(true).vigente(d)?.texto as string).flatMap((b) => (b.tipo === 'titulo' ? ['|'] : b.tipo === 'parrafo' && b.hijos[0].tipo === 'texto' ? /^\d+(\.-|-\.)/.exec(b.hijos[0].texto)?.[0] ?? [] : [])).join(' ');
    expect(numeros('reglamento_residente')).toBe('| | | 1.- 2.- 3.- 6.- 7.- | 1.- 2.- | 1.- 2.- 3.- 5.- | 1.- 2.- 3-. | 1.- 2.-');
    expect(numeros('reglamento_proveedor')).toBe('| | | 1.- 2.- 3.- 4.- 5.- 6.- 7.- 8.- | 1.- 2.- | 1.- 2.- 3.- 5.- | 1.- 2.- | 1.- 2.-');
    expect(numeros('reglamento_escolar')).toBe('| | | 1.- 2.- 3.- 4.- 5.- 6.- 7.- | 1.- 2.- | 1.- 2.- 3.- 5.- 6.- | 1.- 2.- | 1.- 2.-');
  });
});
