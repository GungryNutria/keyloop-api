import { Client } from 'pg';
import sharp from 'sharp';
import { paginasPdf } from './pdf-paginas';
import { escenarioHttp } from './arnes';

const V = '/api/v1';
const RUTA = `${V}/configuracion/calendario`;
const MESES = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
/** El título de cada mes, la muestra de la leyenda y los cortes. */
const AZUL = '1f365c';

/** SCRUM-92, AC-12: la hoja sale de la misma respuesta que el GET. Todo es inventado. */
describe('PDF del calendario de cobro', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  const bajar = async (usuario = 'admin.demo', anio = 2027) => {
    const r = await e.api(usuario).get(`${RUTA}/pdf?anio=${anio}`).buffer(true).parse((res, listo) => {
      const t: Buffer[] = [];
      res.on('data', (c: Buffer) => t.push(c));
      res.on('end', () => listo(null, Buffer.concat(t)));
    });
    return r as unknown as { status: number; headers: Record<string, string>; body: Buffer };
  };
  /** Los días en bloque azul: cada celda es `rect`, su color y `f`, y su número va dentro. El mes es el del último título arriba de esa columna. */
  const cortesDe = (pdf: Buffer): string[] => {
    const [pagina] = paginasPdf(pdf);
    const titulos = MESES.map((m) => pagina.lineas.find((l) => l.texto === m) as { x: number; y: number });
    const bloques = [...pdf.toString('latin1').matchAll(/([\d.]+) ([\d.]+) ([\d.]+) ([\d.]+) re\n\/DeviceRGB cs\n([\d.]+) ([\d.]+) ([\d.]+) scn\nf\n/g)]
      .map((m) => ({ x: Number(m[1]), y: Number(m[2]), ancho: Number(m[3]), alto: Number(m[4]), color: m.slice(5).map((c) => Math.round(Number(c) * 255).toString(16).padStart(2, '0')).join('') }))
      .filter((b) => b.color === AZUL && b.ancho < 40);
    return bloques.flatMap((b) => {
      const n = pagina.lineas.find((l) => /^\d+$/.test(l.texto) && l.x >= b.x && l.x <= b.x + b.ancho && l.y >= b.y && l.y <= b.y + b.alto);
      const columna = Math.floor((b.x - 28) / 186.5);
      const i = titulos.reduce((ultimo, t, k) => (k % 4 === columna && t.y < b.y ? k : ultimo), -1);
      return n && i >= 0 ? [`2027-${String(i + 1).padStart(2, '0')}-${n.texto.padStart(2, '0')}`] : [];
    }).sort();
  };

  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'caja.norte'], { hoy: '2027-01-10' });
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
    expect((await e.api('admin.demo').patch(`${V}/configuracion`, { mesesGracia: 0, diaInicioPeriodo: 15, diasParaPagar: 10 })).status).toBe(200);
  });
  afterAll(async () => {
    await db.end();
    await e.cerrar();
  });

  it('sin días capturados lo dice; el cajero también la baja', async () => {
    const r = await bajar('caja.norte');
    expect([r.status, r.headers['content-type'], r.headers['content-disposition']]).toEqual([200, 'application/pdf', 'attachment; filename="calendario-2027.pdf"']);
    const [p, ...mas] = paginasPdf(r.body);
    expect(mas).toEqual([]);
    expect(p.texto).toContain('Sin días inhábiles capturados.');
    expect(p.texto).toContain('BORRADOR, sin activar');
    // El borrador enseña los cortes como quedarían al activar hoy; la consulta sigue con los fijos.
    expect(cortesDe(r.body).slice(0, 3)).toEqual(['2027-01-26', '2027-03-01', '2027-03-29']);
    expect((await e.api('caja.norte').get(`${RUTA}?anio=2027`)).body.meses[1].corte).toBe('2027-02-26');
  });

  it('AC-12: una página, los 12 meses y los 12 cortes del GET, con el logo y las notas más largas', async () => {
    const logo = await sharp({ create: { width: 400, height: 90, channels: 3, background: '#336699' } }).png().toBuffer();
    expect((await e.api('admin.demo').subir(`${V}/configuracion/logo?ambito=privada`, logo)).status).toBeLessThan(300);
    const agregar = ['2027-02-01', '2027-03-15', '2027-03-25', '2027-03-26', '2027-03-29', '2027-09-16', '2027-12-24', '2027-12-25', '2027-12-27'].map((fecha): { fecha: string; tipo?: string } => ({ fecha }));
    agregar.push({ fecha: '2027-08-26', tipo: 'posponer' }, { fecha: '2027-04-07', tipo: 'posponer' });
    const cambio = { versionVista: 0, agregar, quitar: [], activar: true };
    const vista = (await e.api('admin.demo').post(`${RUTA}/vista-previa`, cambio)).body;
    const notas = [...Array(7).fill('Los sábados la oficina abre por la mañana'), 'W'.repeat(300)].join('\n');
    const g = await e.api('admin.demo').put(RUTA, { ...cambio, notas, cambiosVistos: vista.cambios.map((c: { periodo: string; corte: string }) => ({ periodo: c.periodo, corte: c.corte })) });
    expect([g.status, g.body.codigo]).toEqual([200, undefined]);

    const { body: pdf } = await bajar();
    const paginas = paginasPdf(pdf);
    expect(paginas).toHaveLength(1);
    const [p] = paginas;
    for (const t of [...MESES, '2027', 'Calendario de pago · Demo Norte', 'Vence la mensualidad', 'Días para pagar', 'Corte: primer día sin servicio', 'Oficina cerrada', 'Abre, pero no hay corte', 'Vi, Sá y Do nunca hay corte']) expect(p.lineas.map((l) => l.texto)).toContain(t);
    expect(p.lineas.filter((l) => l.texto.startsWith('Los sábados'))).toHaveLength(7);
    expect(Math.max(...p.lineas.map((l) => l.y))).toBeLessThan(612 - 28);
    const cortes = (await e.api('caja.norte').get(`${RUTA}?anio=2027`)).body.meses.map((m: { corte: string }) => m.corte);
    expect(cortes).toEqual(expect.arrayContaining(['2027-03-01', '2027-03-30', '2027-08-30', '2027-12-28']));
    expect(cortesDe(pdf)).toEqual(cortes);
    expect(p.texto).not.toContain('BORRADOR');
    // El borde punteado: los dos pospuestos y la muestra de la leyenda.
    expect(pdf.toString('latin1').match(/\[2 1\.5\] 0 d/g)).toHaveLength(3);
  });
});
