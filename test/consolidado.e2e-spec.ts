import { escenarioHttp } from './arnes';

describe('lista de tickets y consolidado de la empresa (REQ-121, AC-116)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  const V = '/api/v1';
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte', 'caja2.norte', 'caja.sur', 'admin.poniente']);
    const cobrar = (u: string, titular: string, llave: string, extras: object, total: number) =>
      e.api(u).post(`${V}/tickets`, { titularId: titular, renglones: [], extras, metodo: 'efectivo', totalEsperadoCentavos: total }).set('Idempotency-Key', llave);
    await cobrar('caja.norte', e.ids.titulares.ana, 'a', { portaTag: 1 }, 3000);
    await cobrar('caja.norte', e.ids.titulares.ana, 'b', { nuevoTag: 1 }, 20000);
    await cobrar('caja2.norte', e.ids.titulares.jose, 'c', { portaTag: 2 }, 6000);
    await cobrar('caja.sur', e.ids.titulares.sur, 'd', { nuevoTag: 1 }, 20000);
  });
  afterAll(() => e.cerrar());

  const lista = (u: string, q = '') => e.api(u).get(`${V}/tickets${q}`);

  it('el cajero ve solo sus tickets; el supervisor, los de la privada activa', async () => {
    const mio = await lista('caja.norte');
    expect([mio.body.cantidad, mio.body.items.map((t: { folio: number }) => t.folio)]).toEqual([2, [40250, 40249]]);
    expect(mio.body.items.every((t: { cajeroId: string }) => t.cajeroId === e.ids.usuarios['caja.norte'])).toBe(true);
    expect(mio.body.totalesPorPrivada).toBeNull();
    const todos = await lista('super.norte');
    expect([todos.body.cantidad, todos.body.totalCentavos]).toEqual([3, 29000]);
    const filtrado = await lista('super.norte', `?cajeroId=${e.ids.usuarios['caja2.norte']}`);
    expect(filtrado.body.items.map((t: { folio: number }) => t.folio)).toEqual([40251]);
  });

  it('AC-116: privada=todas es solo del administrador y consolida Norte y Sur con su total', async () => {
    expect((await lista('super.norte', '?privada=todas')).status).toBe(403);
    expect((await lista('caja.norte', '?privada=todas')).status).toBe(403);
    const r = await lista('admin.demo', '?privada=todas');
    expect([r.status, r.body.cantidad, r.body.totalCentavos]).toEqual([200, 4, 49000]);
    expect([...r.body.totalesPorPrivada].sort((x: { nombre: string }, y: { nombre: string }) => x.nombre.localeCompare(y.nombre))).toEqual([
      { privadaId: e.ids.privadas.norte, nombre: 'Demo Norte', tickets: 3, totalCentavos: 29000 },
      { privadaId: e.ids.privadas.sur, nombre: 'Demo Sur', tickets: 1, totalCentavos: 20000 },
    ]);
    expect(r.body.items.map((t: { privada: { nombre: string }; folio: number }) => [t.privada.nombre, t.folio]).sort()).toEqual([['Demo Norte', 40249], ['Demo Norte', 40250], ['Demo Norte', 40251], ['Demo Sur', 1000]]);
  });

  it('con privada=activa (por omisión) el administrador solo ve la privada que tiene activa', async () => {
    const r = await lista('admin.demo');
    expect([r.body.cantidad, r.body.totalesPorPrivada]).toEqual([3, null]);
  });

  it('otra empresa no ve nada de Accesos Demo, tampoco en el consolidado', async () => {
    const r = await lista('admin.poniente', '?privada=todas');
    expect([r.status, r.body.cantidad, r.body.totalCentavos]).toEqual([200, 0, 0]);
    expect(r.body.totalesPorPrivada.map((p: { nombre: string }) => p.nombre)).toEqual(['Demo Poniente']);
  });

  it('filtros por estado y fechas, y paginación', async () => {
    expect((await lista('super.norte', '?estado=anulado')).body.cantidad).toBe(0);
    expect((await lista('super.norte', '?desde=2999-01-01')).body.cantidad).toBe(0);
    const pag = await lista('super.norte', '?tamano=2&pagina=2');
    expect([pag.body.items.length, pag.body.cantidad, pag.body.pagina]).toEqual([1, 3, 2]);
    expect((await lista('super.norte', '?desde=mañana')).status).toBe(400);
  });
});
