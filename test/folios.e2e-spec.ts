import { escenarioHttp } from './arnes';

describe('folios consecutivos con varias cajas a la vez (AC-13, AC-114, RNF-6)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  const V = '/api/v1';
  beforeAll(async () => {
    e = await escenarioHttp(['caja.norte', 'caja2.norte', 'caja.ambas', 'caja.sur']);
  });
  afterAll(() => e.cerrar());

  const portaTag = (u: string, titular: string, llave: string) =>
    e.api(u).post(`${V}/tickets`, { titularId: titular, renglones: [], extras: { portaTag: 1 }, metodo: 'efectivo', totalEsperadoCentavos: 3000 }).set('Idempotency-Key', llave);

  it('AC-13: 3 cajeros registran 50 tickets cada uno a la vez: folios 40249 a 40398 sin repetidos ni huecos', async () => {
    const respuestas = await Promise.all(
      ['caja.norte', 'caja2.norte', 'caja.ambas'].flatMap((u) => Array.from({ length: 50 }, (_, i) => portaTag(u, e.ids.titulares.ana, `${u}-${i}`))),
    );
    expect(respuestas.map((r) => r.status)).toEqual(Array(150).fill(201));
    const folios = respuestas.map((r) => r.body.folio as number).sort((a, b) => a - b);
    expect(folios).toEqual(Array.from({ length: 150 }, (_, i) => 40249 + i));
    expect(new Set(respuestas.map((r) => r.body.id)).size).toBe(150);
  });

  it('AC-114: con Demo Sur activa el ticket toma el folio 1000 y el siguiente de Demo Norte sigue en 40399', async () => {
    await e.api('caja.ambas').put(`${V}/sesion/privada`, { privadaId: e.ids.privadas.sur });
    const sur = await portaTag('caja.ambas', e.ids.titulares.sur, 'sur-1');
    expect([sur.status, sur.body.folio]).toEqual([201, 1000]);
    const otro = await portaTag('caja.sur', e.ids.titulares.sur, 'sur-2');
    expect(otro.body.folio).toBe(1001);
    await e.api('caja.ambas').put(`${V}/sesion/privada`, { privadaId: e.ids.privadas.norte });
    expect((await portaTag('caja.ambas', e.ids.titulares.ana, 'norte-siguiente')).body.folio).toBe(40399);
    // un titular de Demo Sur no se puede cobrar desde Demo Norte
    expect((await portaTag('caja.ambas', e.ids.titulares.sur, 'cruzado')).status).toBe(404);
  });

  it('la misma llave en paralelo no duplica el ticket', async () => {
    const [a, b] = await Promise.all([portaTag('caja.norte', e.ids.titulares.ana, 'paralela'), portaTag('caja.norte', e.ids.titulares.ana, 'paralela')]);
    const ok = [a, b].filter((r) => r.status === 201);
    expect(ok.length).toBeGreaterThanOrEqual(1);
    const reintento = await portaTag('caja.norte', e.ids.titulares.ana, 'paralela');
    expect([reintento.status, reintento.body.id]).toEqual([201, ok[0].body.id]);
  });
});
