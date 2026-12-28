import { Turnos } from './turnos';

describe('Turnos', () => {
  it('nunca pasan más del cupo, respetan el orden y un error no se queda con el lugar', async () => {
    const turnos = new Turnos(2);
    let [ahora, maximo] = [0, 0];
    const orden: number[] = [];
    const trabajo = (i: number) => turnos.usar(async () => {
      orden.push(i);
      maximo = Math.max(maximo, ++ahora);
      await new Promise((r) => setTimeout(r, 5));
      ahora--;
      if (i % 2) throw new Error('falla');
      return i;
    });
    const r = await Promise.allSettled([0, 1, 2, 3, 4, 5].map(trabajo));
    expect([maximo, orden, r.map((x) => x.status === 'fulfilled')]).toEqual([2, [0, 1, 2, 3, 4, 5], [true, false, true, false, true, false]]);
    expect(await trabajo(8)).toBe(8);
  });
});
