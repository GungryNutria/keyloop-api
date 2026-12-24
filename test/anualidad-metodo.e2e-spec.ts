import { escenarioHttp, conDesde } from './arnes';

/**
 * Spec 024 (sustituye a AC-49/REQ-50 de la 003): con la promo del mes de regalo vigente la anualidad cobra 11 en la caja con efectivo,
 * transferencia y tarjeta; sin la promo, 12 con cualquier método. Ya no depende de la tarifa.
 */
describe('anualidad y la promo del mes de regalo según el método (spec 024)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  const V = '/api/v1';
  const borrador = () => ({ titularId: e.ids.titulares.ana, renglones: [{ tagId: e.ids.tags['norte:10000003'], esquema: 'anual' }] });
  const previa = async (metodo: string) => {
    const r = await e.api('caja.norte').post(`${V}/cobro/vista-previa`, { ...borrador(), metodo });
    return [r.body.totalCentavos, r.body.renglones[0].mesesCobrados, r.body.renglones[0].mesesRegalo];
  };
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'caja.norte']);
    const metodos = await e.api('admin.demo').patch(`${V}/configuracion`, { metodosPago: { activos: ['efectivo', 'tarjeta', 'transferencia'], porOmision: 'efectivo' } });
    expect(metodos.status).toBe(200);
  });
  afterAll(() => e.cerrar());

  it('spec 025, review #102 (B1-c): la caja ignora un `desde` en la anualidad y usa el inicio de la anualidad (solo el borrador en línea lo congela)', async () => {
    const vista = async (renglon: object) => {
      const r = await e.api('caja.norte').post(`${V}/cobro/vista-previa`, { ...borrador(), renglones: [{ ...borrador().renglones[0], ...renglon }], metodo: 'efectivo' });
      return [r.status, r.body.codigo, r.body.totalCentavos, r.body.renglones?.[0]?.desdeMes, r.body.renglones?.[0]?.hastaMes];
    };
    const sinDesde = await vista({});
    expect(sinDesde[0]).toBe(200);
    // Mutante B1-c (pasar `desde` también en la caja): un inicio que no sigue a lo pagado daría MES_YA_PAGADO o un hueco, o movería el año.
    for (const desde of ['2020-01', '2031-06']) expect([desde, await vista({ desde })]).toEqual([desde, sinDesde]);
  });

  it('(c) sin la promo la anualidad cobra 12 ($1,080.00) con efectivo, transferencia y tarjeta', async () => {
    expect([await previa('efectivo'), await previa('transferencia'), await previa('tarjeta')]).toEqual([[108000, 12, 0], [108000, 12, 0], [108000, 12, 0]]);
  });

  it('(a) con la promo vigente cobra 11 ($990.00) también con tarjeta, y el ticket con tarjeta guarda 11 de 12 con su mes de regalo', async () => {
    expect((await e.api('admin.demo').put(`${V}/promos/mes_regalo`, { activa: true })).status).toBe(200);
    // Discriminante: con la regla vieja (REQ-50) la tarjeta cobraba $1,080.00 aunque hubiera bonificación.
    expect([await previa('efectivo'), await previa('transferencia'), await previa('tarjeta')]).toEqual([[99000, 11, 1], [99000, 11, 1], [99000, 11, 1]]);

    const r = await e.api('caja.norte').post(`${V}/tickets`, await conDesde(e.api('caja.norte'), { ...borrador(), metodo: 'tarjeta', referencia: 'A1', totalEsperadoCentavos: 99000 })).set('Idempotency-Key', 'am-1');
    expect([r.status, r.body.totalCentavos, r.body.renglones[0].mesesRegalo]).toEqual([201, 99000, 1]);
    const detalle = await e.api('caja.norte').get(`${V}/tickets/${r.body.id}`);
    expect(detalle.body.renglones.map((x: { tipo: string; mesesCubiertos: number; mesesCobrados: number; mesesRegalo: number }) => [x.tipo, x.mesesCubiertos, x.mesesCobrados, x.mesesRegalo])).toEqual([['anual', 12, 11, 1]]);

    // Q7: el ticket ya emitido no depende del switch actual.
    expect((await e.api('admin.demo').put(`${V}/promos/mes_regalo`, { activa: false })).status).toBe(200);
    expect((await e.api('caja.norte').get(`${V}/tickets/${r.body.id}`)).body.renglones[0].mesesRegalo).toBe(1);
  });
});
