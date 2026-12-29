import { escenarioHttp, conDesde } from './arnes';

/**
 * Spec 024 (sustituye a AC-49/REQ-50 de la 003): con la promo del mes de regalo vigente la anualidad cobra 11 en la caja con los
 * métodos que acepta la promo (por omisión efectivo y transferencia; decisión del Chief, 2026-12-29); con otro método o sin la promo,
 * 12. Ya no depende de la tarifa.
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

  it('(a) con la promo vigente cobra 11 ($990.00) con efectivo y transferencia; con tarjeta 12 (por omisión la promo no la acepta)', async () => {
    expect((await e.api('admin.demo').put(`${V}/promos/mes_regalo`, { activa: true })).status).toBe(200);
    expect([await previa('efectivo'), await previa('transferencia'), await previa('tarjeta')]).toEqual([[99000, 11, 1], [99000, 11, 1], [108000, 12, 0]]);

    // Una web anterior que calcula 11 con tarjeta manda 99000: la API cobra 12, responde 409 TOTAL_CAMBIO con la vista nueva y no emite ticket.
    const vieja = await e.api('caja.norte').post(`${V}/tickets`, await conDesde(e.api('caja.norte'), { ...borrador(), metodo: 'tarjeta', referencia: 'A0', totalEsperadoCentavos: 99000 })).set('Idempotency-Key', 'am-0');
    expect([vieja.status, vieja.body.codigo, vieja.body.detalles.vistaPrevia.totalCentavos, vieja.body.detalles.vistaPrevia.renglones[0].mesesRegalo]).toEqual([409, 'TOTAL_CAMBIO', 108000, 0]);
  });

  it('(a2) si el administrador marca la tarjeta, la anualidad con tarjeta cobra 11 y el ticket guarda 11 de 12; un PUT sin metodos los conserva', async () => {
    const marcar = await e.api('admin.demo').put(`${V}/promos/mes_regalo`, { activa: true, metodos: ['tarjeta', 'efectivo', 'transferencia'] });
    expect([marcar.status, marcar.body.metodos]).toEqual([200, ['efectivo', 'tarjeta', 'transferencia']]);
    expect([await previa('efectivo'), await previa('tarjeta')]).toEqual([[99000, 11, 1], [99000, 11, 1]]);

    const r = await e.api('caja.norte').post(`${V}/tickets`, await conDesde(e.api('caja.norte'), { ...borrador(), metodo: 'tarjeta', referencia: 'A1', totalEsperadoCentavos: 99000 })).set('Idempotency-Key', 'am-1');
    expect([r.status, r.body.totalCentavos, r.body.renglones[0].mesesRegalo]).toEqual([201, 99000, 1]);
    const detalle = await e.api('caja.norte').get(`${V}/tickets/${r.body.id}`);
    expect(detalle.body.renglones.map((x: { tipo: string; mesesCubiertos: number; mesesCobrados: number; mesesRegalo: number }) => [x.tipo, x.mesesCubiertos, x.mesesCobrados, x.mesesRegalo])).toEqual([['anual', 12, 11, 1]]);

    // Q7: el ticket ya emitido no depende del switch ni de los métodos actuales. Un PUT sin `metodos` (web anterior) no los borra.
    const apagar = await e.api('admin.demo').put(`${V}/promos/mes_regalo`, { activa: false });
    expect([apagar.status, apagar.body.metodos]).toEqual([200, ['efectivo', 'tarjeta', 'transferencia']]);
    expect((await e.api('caja.norte').get(`${V}/tickets/${r.body.id}`)).body.renglones[0].mesesRegalo).toBe(1);
  });
});
