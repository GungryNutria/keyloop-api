import { encajarTrazo, nombreIncompleto, paraFuente, revisarTrazo } from './firmas';

describe('trazo (spec 045)', () => {
  const bien = { ancho: 400, alto: 200, lineas: [[[20, 100], [120, 60.5], [380, 150]], [[200, 20], [200, 180]]] };
  it('acepta números dentro del recuadro', () => expect(revisarTrazo(bien)).toEqual(bien));
  it('rechaza el vacío, el punto, el enorme y lo que no son números', () => {
    const malos: unknown[] = [
      null, 'x', {}, { ...bien, lineas: [] }, { ...bien, lineas: [[]] }, { ...bien, lineas: [[[5, 5]]] }, { ...bien, lineas: [[[5, 5], [6, 6]]] }, { ...bien, lineas: [[['1', 2], [300, 100]]] },
      { ...bien, lineas: [[[Number.NaN, 2], [300, 100]]] }, { ...bien, lineas: [[[0, 0], [401, 100]]] }, { ...bien, lineas: [[[-1, 0], [300, 100]]] }, { ...bien, lineas: [[[0, 0, 9], [300, 100]]] }, { ...bien, ancho: 0 }, { ...bien, ancho: 1e9 },
      { ...bien, lineas: [Array.from({ length: 5001 }, (_, i) => [i % 400, i % 200])] }, { ...bien, lineas: Array(301).fill([[0, 0], [300, 100]]) },
    ];
    expect(malos.map(revisarTrazo)).toEqual(malos.map(() => null));
  });
  it('se dibuja centrado, sin deformarse, con lo de arriba arriba', () => {
    expect(encajarTrazo({ ancho: 100, alto: 100, lineas: [[[10, 10], [50, 30]]] }, 200, 200)).toEqual([[[0, 50], [200, 150]]]);
  });
});

describe('texto que la fuente puede escribir', () => {
  it('conserva los acentos y cambia lo que no tiene por lo más parecido', () => {
    const juego = new Set([...' ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyzáéíóúñÑüÜ?-'].map((c) => c.codePointAt(0) as number));
    expect(paraFuente('José Ñandú', juego)).toBe('José Ñandú');
    expect(paraFuente('Zoé Łucja Đặng\n Ngô 李 😀', juego)).toBe('Zoé Lucja Dang Ngo ? ?');
    expect(paraFuente(' al borde ', juego)).toBe(' al borde ');
  });
});

describe('nombreIncompleto', () => {
  it('el primer nombre y la inicial de lo que sigue; si es una sola palabra, su inicial', () => {
    expect(['María Ejemplo Ficticia', '  José   luis Prueba', 'Ángel Ñandú', 'Jardines', 'ñandú', ''].map(nombreIncompleto)).toEqual(['María E.', 'José L.', 'Ángel Ñ.', 'J.', 'Ñ.', '']);
  });
});
