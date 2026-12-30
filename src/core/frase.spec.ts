import { FRASE_MAX, fraseValida } from './frase';

describe('frase del día (spec 056, AC-11)', () => {
  it('acepta frases en español de 10 a 120 caracteres, con su puntuación', () => {
    for (const x of [
      'Un cobro bien hecho hoy es una aclaración menos mañana.', 'Empieza por lo más fácil: ya llevas uno.', 'Un equipo se nota cuando alguien pregunta: ¿te ayudo?',
      'Decir «lo reviso» y revisarlo vale mucho.', 'Hoy no tiene que ser perfecto; tiene que quedar claro.', '¡Ánimo, pingüino! (Ñandú también).', 'A las 8:30 ya vas al 100 %...', 'Bien hecho', `A${'b'.repeat(FRASE_MAX - 1)}`,
    ]) expect([x, fraseValida(x)]).toEqual([x, true]);
  });

  it('rechaza lo demás sin corregirlo', () => {
    for (const x of [
      '', 'Muy corta', `A${'b'.repeat(FRASE_MAX)}`, 'Hola <b>equipo</b> de hoy', 'Primera línea\nsegunda línea', 'Primera línea\r\nsegunda', 'Termina en salto.\n', 'Con\ttabulador aquí',
      'Visita https://ejemplo.test hoy', 'Visita www.ejemplo.test hoy', 'Visita ejemplo.com hoy mismo', 'Entra a javascript:alert(1) ya', 'Entra a 10.0.0.1 hoy mismo', 'Escribe a ana@ejemplo hoy',
      'Un buen día para todos 😀', '"Entre comillas completas"', "It's a good day today", ' Empieza con espacio', 'Termina con espacio ', 'Dos  espacios seguidos', '..........', '- Lista de cosas',
      'Espacio\u00a0duro aquí', 'Ancho\u200bcero escondido', 'Al revés \u202e escondido', 'Acento separado cafe\u0301', 'Entidad &lt;b&gt; aquí', 'Separador\u2028de línea',
    ]) expect([x, fraseValida(x)]).toEqual([x, false]);
  });
});
