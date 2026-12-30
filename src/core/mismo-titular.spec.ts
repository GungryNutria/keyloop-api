import { esMismoTitular, type Persona, podriaSerLaMisma } from './mismo-titular';

const p = (nombre: string, celular: string | null = null, tipo = 'residente'): Persona => ({ nombre, celular, tipo });

describe('la misma persona o alguien distinto al importar (spec 047)', () => {
  it.each([
    ['mayúsculas, acentos y espacios', p('Ana Prueba'), p(' ÁNA   prueba ')],
    ['un nombre más completo', p('Ana Prueba'), p('Ana Prueba Gómez')],
    ['al revés y en otro orden', p('Gómez Prueba Ana'), p('Ana Prueba')],
    ['sin contar «de la»', p('Ana de la Prueba'), p('Ana Prueba')],
    ['una letra mal en palabras de cuatro o más', p('Jorge Martines'), p('Jorge Martínez Ruiz')],
    ['una letra de menos', p('Jorge Martnez'), p('Jorge Martínez')],
    ['mismo teléfono y mismo nombre de pila', p('José Ruiz', '8710000001'), p('José Muestra', '8710000001')],
  ])('la misma: %s', (_, a, b) => expect([esMismoTitular(a, b), esMismoTitular(b, a)]).toEqual([true, true]));

  it.each([
    ['otro nombre', p('Jorge Muestra'), p('Luisa Ficticia')],
    ['una pareja: mismo teléfono y nada en común', p('Jorge Muestra', '8710000001'), p('Luisa Ficticia', '8710000001')],
    ['solo el apellido', p('Jorge Muestra'), p('Luisa Muestra')],
    ['el mismo teléfono y el apellido, con otro nombre de pila', p('Jorge Martínez', '8710000001'), p('Luisa Martínez', '8710000001')],
    ['el mismo teléfono y una inicial', p('J. Muestra', '8710000001'), p('José Muestra', '8710000001')],
    ['mismo nombre de pila sin el mismo teléfono', p('José Ruiz', '8710000001'), p('José Muestra')],
    ['un solo nombre dentro del otro', p('Ana'), p('Ana Prueba')],
    ['dos en común, pero ninguno contiene al otro', p('Ana Prueba Uno'), p('Ana Prueba Dos')],
    ['otro tipo, con el mismo nombre y teléfono', p('Ana Prueba', '8710000001'), p('Ana Prueba', '8710000001', 'proveedor')],
    ['una inicial', p('J. Muñoz'), p('Jorge Martínez')],
    ['una letra en palabras cortas', p('Ana Paz Rey'), p('Ana Luz Rey')],
    ['Mario y María', p('Mario Muestra'), p('María Muestra')],
    ['Luis y Luisa', p('Luis Muestra'), p('Luisa Muestra')],
    ['dos letras distintas', p('Jorge Martinas'), p('Jorge Martinez')],
    ['una palabra repetida no cuenta dos veces', p('Ana Ana'), p('Ana Prueba')],
  ])('otra: %s', (_, a, b) => expect([esMismoTitular(a, b), esMismoTitular(b, a)]).toEqual([false, false]));

  it('avisa de la duda: teléfono, una palabra o una inicial en común', () => {
    expect(podriaSerLaMisma(p('J. Muñoz'), p('Jorge Martínez'))).toBe(true);
    expect(podriaSerLaMisma(p('Jorge Muestra'), p('Luisa Muestra'))).toBe(true);
    expect(podriaSerLaMisma(p('Jorge Uno', '8710000001'), p('Luisa Dos', '8710000001'))).toBe(true);
    expect(podriaSerLaMisma(p('Jorge Martínez', '8710000001'), p('Luisa Martínez', '8710000001'))).toBe(true);
    expect(podriaSerLaMisma(p('Jorge Uno', null), p('Luisa Dos', null))).toBe(false);
  });
});
