import { leerEnLinea, leerMarkdown } from './markdown';

const texto = (t: string) => ({ tipo: 'texto' as const, texto: t });

/** Los mismos ejemplos de keyloop-web (`residente/aviso-privacidad/markdown.test.ts`): lo que se lee en pantalla es lo que se imprime. */
describe('leerMarkdown', () => {
  it('encabezados por nivel, párrafos que juntan sus líneas y líneas en blanco como separador', () => {
    expect(leerMarkdown('# Uno\n\n## Dos\nTexto que\nsigue.\n\nOtro.\n')).toEqual([
      { tipo: 'titulo', nivel: 1, hijos: [texto('Uno')] }, { tipo: 'titulo', nivel: 2, hijos: [texto('Dos')] }, { tipo: 'parrafo', hijos: [texto('Texto que sigue.')] }, { tipo: 'parrafo', hijos: [texto('Otro.')] },
    ]);
  });
  it('listas con viñeta y numeradas; un párrafo pegado a la lista se corta antes de ella', () => {
    expect(leerMarkdown('Datos:\n- Nombre\n* Celular\n\n1. Uno\n2) Dos')).toEqual([
      { tipo: 'parrafo', hijos: [texto('Datos:')] }, { tipo: 'lista', ordenada: false, elementos: [[texto('Nombre')], [texto('Celular')]] }, { tipo: 'lista', ordenada: true, numeros: [1, 2], elementos: [[texto('Uno')], [texto('Dos')]] },
    ]);
  });
  it('una lista numerada conserva los números escritos, también con saltos', () => {
    expect(leerMarkdown('3. Tres\n5. Cinco\n\nTexto.\n\n6. Seis')).toEqual([
      { tipo: 'lista', ordenada: true, numeros: [3, 5], elementos: [[texto('Tres')], [texto('Cinco')]] }, { tipo: 'parrafo', hijos: [texto('Texto.')] }, { tipo: 'lista', ordenada: true, numeros: [6], elementos: [[texto('Seis')]] },
    ]);
  });
  it('una cita con negrita (la marca de borrador) y CRLF igual que LF', () => {
    expect(leerMarkdown('> **BORRADOR.** No está vigente.\n> Sigue.')).toEqual([{ tipo: 'cita', bloques: [{ tipo: 'parrafo', hijos: [{ tipo: 'negrita', hijos: [texto('BORRADOR.')] }, texto(' No está vigente. Sigue.')] }] }]);
    expect(leerMarkdown('# A\r\n\r\nB\r\n')).toEqual(leerMarkdown('# A\n\nB\n'));
  });
});

describe('leerEnLinea', () => {
  it('negritas y ligas; una liga con otro esquema y el HTML quedan como texto', () => {
    expect(leerEnLinea('Ve **esto**, [el sitio](https://ejemplo.com) o [entra](/residente).')).toEqual([
      texto('Ve '), { tipo: 'negrita', hijos: [texto('esto')] }, texto(', '), { tipo: 'liga', texto: 'el sitio', href: 'https://ejemplo.com' }, texto(' o '), { tipo: 'liga', texto: 'entra', href: '/residente' }, texto('.'),
    ]);
    expect(leerEnLinea('[a](javascript:alert(1))')).toEqual([texto('a'), texto(')')]);
    expect(leerEnLinea('[c](//otro.ejemplo)')).toEqual([texto('c')]);
    expect(leerEnLinea('<b>x</b>')).toEqual([texto('<b>x</b>')]);
  });
});
