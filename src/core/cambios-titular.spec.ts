import { avisoOtraPersona, camposQueCambian, pareceOtraPersona } from './cambios-titular';

describe('cambios de un titular al importar (spec 046)', () => {
  const ana = { nombre: 'Ana Prueba', celular: null, razonSocial: null, claveExterna: 'A-1' };
  it('dice qué campos cambian', () => {
    expect(camposQueCambian(ana, ana)).toEqual([]);
    expect(camposQueCambian(ana, { nombre: 'ANA PRUEBA', celular: '8710000091', razonSocial: 'Ana SA', claveExterna: 'A-2' })).toEqual(['nombre', 'celular', 'razonSocial', 'claveExterna']);
  });
  it('es otra persona solo si se reconoció por el TAG y el nombre es otro, sin contar mayúsculas, acentos ni espacios', () => {
    expect(['ANA PRUEBA', 'Ána  Prueba', ' ana prueba ', 'Importada Nueve', 'Ana Prueba Gómez'].map((n) => pareceOtraPersona(true, 'Ana Prueba', n))).toEqual([false, false, false, true, true]);
    expect(pareceOtraPersona(false, 'Ana Prueba', 'Importada Nueve')).toBe(false);
    expect(avisoOtraPersona('10000003', 'Ana Prueba', 'Importada Nueve')).toBe('El TAG 10000003 es de Ana Prueba. Al importar, esa persona pasará a llamarse Importada Nueve.');
  });
});
