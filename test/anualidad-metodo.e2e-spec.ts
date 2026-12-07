import { escenarioHttp } from './arnes';

/** AC-49 (003/REQ-50): la vista previa recalcula la anualidad según el método, antes de confirmar. */
describe('anualidad según el método de pago (AC-49)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  const V = '/api/v1';
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'caja.norte']);
  });
  afterAll(() => e.cerrar());

  it('con la tarifa en 11 meses, la vista previa pasa de $990 a $1,080 al cambiar a tarjeta y el ticket cobra lo mismo', async () => {
    const t = await e.api('admin.demo').post(`${V}/tarifas`, {
      mensualResidente: 9000, mensualProveedor: 11500, mensualPersonalEspecial: 0, cicloEscolar: 20000, nuevoTag: 20000, reposicion: 15000,
      portaTag: 3000, anualidadMesesCobrados: 11, ivaBp: 1600,
    });
    expect(t.status).toBe(201);
    const borrador = { titularId: e.ids.titulares.ana, renglones: [{ tagId: e.ids.tags['norte:10000003'], esquema: 'anual' }] };
    const previa = async (metodo: string) => (await e.api('caja.norte').post(`${V}/cobro/vista-previa`, { ...borrador, metodo })).body.totalCentavos;
    expect([await previa('efectivo'), await previa('tarjeta')]).toEqual([99000, 108000]);

    const r = await e.api('caja.norte').post(`${V}/tickets`, { ...borrador, metodo: 'tarjeta', referencia: 'A1', totalEsperadoCentavos: 108000 }).set('Idempotency-Key', 'am-1');
    expect([r.status, r.body.totalCentavos]).toEqual([201, 108000]);
  });
});
