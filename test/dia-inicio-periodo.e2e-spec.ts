import { escenarioHttp, textoPdf } from './arnes';

/** Spec 007: día de inicio del periodo de punta a punta. Hoy es 2026-12-10 (no el 2026-12-05 de F1). */
describe('día de inicio del periodo (spec 007)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  const V = '/api/v1';
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte'], { hoy: '2026-12-10' });
  });
  afterAll(() => e.cerrar());

  const configurar = async (cambios: object) => expect((await e.api('admin.demo').patch(`${V}/configuracion`, cambios)).status).toBe(200);
  const entran = async (): Promise<string[]> => (await e.api('super.norte').post(`${V}/cargas/vista-previa`)).body.entran.map((x: { numero: string }) => x.numero);
  const pdf = async (id: string): Promise<Buffer> =>
    (await e.api('caja.norte').get(`${V}/tickets/${id}/pdf`).buffer(true).parse((res, cb) => {
      const trozos: Buffer[] = [];
      res.on('data', (c: Buffer) => trozos.push(c));
      res.on('end', () => cb(null, Buffer.concat(trozos)));
    })).body as Buffer;
  let llave = 0;
  const cobrar = async (borrador: object): Promise<string> => {
    const cuerpo = { metodo: 'efectivo', ...borrador };
    const previa = await e.api('caja.norte').post(`${V}/cobro/vista-previa`, cuerpo);
    const r = await e.api('caja.norte').post(`${V}/tickets`, { ...cuerpo, totalEsperadoCentavos: previa.body.totalCentavos }).set('Idempotency-Key', `dia-${++llave}`);
    expect(r.status).toBe(201);
    return r.body.id;
  };

  it('AC-5: hoy 2026-12-10, gracia 0, TAG pagado hasta 2026-11: no entra en la carga con día 1 y sí con día 15', async () => {
    await configurar({ mesesGracia: 0, diaInicioPeriodo: 1 });
    expect(await entran()).not.toContain('10000001'); // 10000001 de María, pagado hasta 2026-11
    await configurar({ diaInicioPeriodo: 15 });
    expect(await entran()).toContain('10000001');
    const tag = (await e.api('caja.norte').get(`${V}/titulares/${e.ids.titulares.maria}`)).body.tags.find((t: { numero: string }) => t.numero === '10000001');
    expect([tag.estadoCobranza, tag.mesesAtraso]).toEqual(['AVISAR', 0]);
    await configurar({ mesesGracia: 1, diaInicioPeriodo: 1 });
  });

  it('AC-11 y R-8: el PDF con día 15 dice "Cubre del…"; reimpreso tras cambiar el día sale idéntico; con día 1 no lleva la línea', async () => {
    await configurar({ diaInicioPeriodo: 15 });
    const con15 = await cobrar({ titularId: e.ids.titulares.maria, renglones: [{ tagId: e.ids.tags['norte:10000001'], esquema: 'mensual', desde: '2026-12', meses: 1 }] });
    const original = await pdf(con15);
    expect(textoPdf(original)).toContain('Cubre del 15/12/2026 al 15/01/2027');

    await configurar({ diaInicioPeriodo: 1 });
    expect((await pdf(con15)).equals(original)).toBe(true); // el día quedó congelado en el ticket

    const con1 = await cobrar({ titularId: e.ids.titulares.maria, renglones: [{ tagId: e.ids.tags['norte:10000002'], esquema: 'mensual', desde: '2026-10', meses: 1 }] });
    expect(textoPdf(await pdf(con1))).not.toContain('Cubre');
  });
});
