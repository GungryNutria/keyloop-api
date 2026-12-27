import { escenarioHttp, textoPdf, conDesde } from './arnes';

/**
 * Cruce de la spec 035 (aprobación automática del administrador) con la 034 (ticket PDF): el PDF y su reimpresión de un ticket cobrado
 * con descuento autoaprobado y de uno anulado en el mismo momento por un administrador, en 80 mm y en carta. F1 al 2026-12-05
 * (mensual 9,000). Datos sintéticos.
 */
const V = '/api/v1';

describe('ticket en PDF con aprobación automática (035 x 034)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let llave = 0;
  const tag = (n: string) => e.ids.tags[`norte:${n}`];

  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte']);
  });
  afterAll(() => e.cerrar());

  const cobrar = async (borrador: object, total: number) => {
    const r = await e.api('admin.demo').post(`${V}/tickets`, await conDesde(e.api('admin.demo'), { metodo: 'efectivo', totalEsperadoCentavos: total, ...borrador })).set('Idempotency-Key', `pa-${++llave}`);
    expect([r.status, r.body.codigo]).toEqual([201, undefined]);
    return r.body as { id: string; solicitudDescuentoEstado: string | null };
  };
  const pdf = (u: string, id: string, formato: 'carta' | '80mm') =>
    e.api(u).get(`${V}/tickets/${id}/pdf?formato=${formato}`).buffer(true).parse((res, cb) => {
      const trozos: Buffer[] = [];
      res.on('data', (c: Buffer) => trozos.push(c));
      res.on('end', () => cb(null, Buffer.concat(trozos)));
    });
  const texto = async (u: string, id: string, formato: 'carta' | '80mm') => {
    const r = await pdf(u, id, formato);
    expect(r.status).toBe(200);
    expect((r.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
    return textoPdf(r.body as Buffer);
  };
  const faltan = (t: string, esperados: string[]) => esperados.filter((x) => !t.includes(x));

  it.each(['80mm', 'carta'] as const)('descuento autoaprobado (%s): el PDF lleva el descuento y la reimpresión sale idéntica, también para el supervisor', async (formato) => {
    const t = await cobrar({ titularId: e.ids.titulares.jose, renglones: [{ tagId: tag('10000004'), esquema: 'mensual', meses: 1 }], descuento: { alcance: 'total', montoCentavos: 500, motivo: 'Cortesía' } }, 8_500);
    expect(t.solicitudDescuentoEstado).toBe('aprobada');
    const original = await texto('admin.demo', t.id, formato);
    expect(faltan(original, ['Descuento', '10000004'])).toEqual([]);
    expect(original).not.toContain('ANULADO');
    expect(await texto('admin.demo', t.id, formato)).toBe(original);
    expect(await texto('super.norte', t.id, formato)).toBe(original);
  });

  it.each(['80mm', 'carta'] as const)('anulado al instante por el administrador (%s): sello ANULADO, fecha y motivo, reimpresión idéntica y los renglones del original', async (formato) => {
    const t = await cobrar({ titularId: e.ids.titulares.ana, renglones: [{ tagId: tag('10000003'), esquema: 'mensual', meses: 1 }] }, 9_000);
    const original = await texto('admin.demo', t.id, formato);
    const a = await e.api('admin.demo').post(`${V}/tickets/${t.id}/solicitar-anulacion`, { motivo: 'cobro duplicado', devolucion: { montoCentavos: 0 } });
    expect([a.status, a.body.codigo]).toEqual([201, undefined]);
    const anulado = await texto('admin.demo', t.id, formato);
    expect(faltan(anulado, ['ANULADO', 'Motivo: cobro duplicado'])).toEqual([]);
    expect(anulado).toMatch(/Anulado \d{1,2} \w{3} 2026/);
    expect(anulado.indexOf('ANULADO')).toBeLessThan(anulado.indexOf('Folio'));
    expect(await texto('admin.demo', t.id, formato)).toBe(anulado);
    expect(await texto('super.norte', t.id, formato)).toBe(anulado);
    expect(anulado).toContain(original.slice(original.indexOf('10000003'), original.indexOf('10000003') + 8));
  });

  it.each(['80mm', 'carta'] as const)('con descuento autoaprobado y luego anulado al instante (%s): conserva el descuento y suma el sello', async (formato) => {
    const t = await cobrar({ titularId: e.ids.titulares.maria, renglones: [{ tagId: tag('10000001'), esquema: 'mensual', meses: 1 }], descuento: { alcance: 'total', montoCentavos: 500, motivo: 'Cortesía' } }, 8_500);
    const a = await e.api('admin.demo').post(`${V}/tickets/${t.id}/solicitar-anulacion`, { motivo: 'error de captura', devolucion: { montoCentavos: 0 } });
    expect([a.status, a.body.codigo]).toEqual([201, undefined]);
    const x = await texto('admin.demo', t.id, formato);
    expect(faltan(x, ['Descuento', 'ANULADO', 'Motivo: error de captura'])).toEqual([]);
    expect(await texto('super.norte', t.id, formato)).toBe(x);
  });
});
