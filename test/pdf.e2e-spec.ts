import sharp from 'sharp';
import { crearDs, escenarioHttp, textoPdf } from './arnes';
import { conContexto } from '../src/db/contexto';
import { Ticket } from '../src/db/entidades';

describe('ticket en PDF (REQ-47, REQ-118, RNF-4, RNF-17, AC-113)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  const V = '/api/v1';
  let ticketId: string;
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte', 'caja.sur']);
    const r = await e.api('caja.norte').post(`${V}/tickets`, {
      titularId: e.ids.titulares.maria, metodo: 'tarjeta', referencia: 'AUT-77', observaciones: 'Pago de prueba', totalEsperadoCentavos: 36000,
      renglones: [{ tagId: e.ids.tags['norte:10000001'], esquema: 'mensual', meses: 1 }, { tagId: e.ids.tags['norte:10000002'], esquema: 'mensual', meses: 3 }],
    }).set('Idempotency-Key', 'pdf-1');
    ticketId = r.body.id;
  });
  afterAll(() => e.cerrar());

  const pdf = (u: string, id = ticketId) => e.api(u).get(`${V}/tickets/${id}/pdf`).buffer(true).parse((res, cb) => {
    const trozos: Buffer[] = [];
    res.on('data', (c: Buffer) => trozos.push(c));
    res.on('end', () => cb(null, Buffer.concat(trozos)));
  });

  it('carta: lleva privada, folio, fecha, titular, método, TAGs con sus meses con año, totales y atendió', async () => {
    const r = await pdf('caja.norte');
    expect([r.status, r.headers['content-type']]).toEqual([200, 'application/pdf']);
    const buf = r.body as Buffer;
    expect(buf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(buf.toString('latin1')).toMatch(/\/MediaBox \[0 0 612 792\]/);
    const texto = textoPdf(buf);
    for (const esperado of ['Demo Norte', 'Ticket No. 40249', 'María Ejemplo', 'Calle Uno, A, 101', 'Tarjeta (ref. AUT-77)', 'TAGs en el ticket: 2', 'TAG 10000001', 'dic 2026', 'TAG 10000002', 'oct 2026 a dic 2026', '$360.00', 'TOTAL', 'Observaciones: Pago de prueba', 'Atendió: caja.norte']) {
      expect([esperado, texto.includes(esperado)]).toEqual([esperado, true]);
    }
    expect(texto).not.toContain('ANULADO');
  });

  it('RNF-4: el PDF de F1 se genera en menos de 300 ms', async () => {
    await pdf('caja.norte'); // calentamiento
    const ms: number[] = [];
    for (let i = 0; i < 5; i++) {
      const t0 = Date.now();
      await pdf('caja.norte');
      ms.push(Date.now() - t0);
    }
    expect(Math.max(...ms)).toBeLessThan(300);
  });

  it('REQ-47: reimprimir cualquier ticket sale idéntico; lo ve su cajero y S/A, no otro cajero ni otra privada', async () => {
    const a = (await pdf('caja.norte')).body as Buffer;
    const b = (await pdf('super.norte')).body as Buffer;
    expect(a.equals(b)).toBe(true); // el mismo archivo, byte a byte
    expect((await pdf('caja.sur')).status).toBe(404);
    expect((await pdf('caja.norte', '00000000-0000-4000-8000-000000000001')).status).toBe(404);
  });

  it('AC-113: con logo de la empresa, carta lo lleva en color y 80 mm en monocromo; sin logo, solo el nombre', async () => {
    expect((await pdf('caja.norte')).body.toString('latin1')).not.toContain('/Subtype /Image');
    const logo = await sharp({ create: { width: 400, height: 200, channels: 4, background: '#336699' } }).png().toBuffer();
    expect((await e.api('admin.demo').subir(`${V}/configuracion/logo?ambito=empresa`, logo)).status).toBe(204);
    const carta = (await pdf('caja.norte')).body as Buffer;
    expect(carta.toString('latin1')).toContain('/Subtype /Image');

    expect((await e.api('admin.demo').patch(`${V}/configuracion`, { formatoTicket: '80mm' })).status).toBe(200);
    const mm = (await pdf('caja.norte')).body as Buffer;
    expect(mm.toString('latin1')).toMatch(/\/MediaBox \[0 0 226\.77 \d+/);
    expect(mm.toString('latin1')).toContain('/Subtype /Image');
    expect(textoPdf(mm)).toContain('Ticket No. 40249');
    expect(mm.length).toBeLessThan(carta.length + 200_000);
  });

  it('un ticket anulado dice ANULADO', async () => {
    const ds = crearDs(e.base.urlApp, 2);
    await ds.initialize();
    await conContexto(ds, { empresaId: e.ids.empresas.innovaccess, privadas: [e.ids.privadas.norte], rol: 'supervisor' }, (m) =>
      m.update(Ticket, { id: ticketId }, { estado: 'anulado', anuladoEn: new Date(), anuladoMotivo: 'prueba' }),
    );
    await ds.destroy();
    expect(textoPdf((await pdf('super.norte')).body as Buffer)).toContain('ANULADO');
    expect((await e.api('super.norte').get(`${V}/tickets/${ticketId}`)).body).toMatchObject({ estado: 'anulado', anuladoMotivo: 'prueba' });
  });
});
