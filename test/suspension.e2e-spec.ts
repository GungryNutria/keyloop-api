import ExcelJS from 'exceljs';
import { escenarioHttp } from './arnes';

/**
 * Spec 017, S-2 (T-0 D-3; decisión del Chief del 2026-12-17): etiqueta derivada `suspension` en la ficha, la casa y la
 * búsqueda (`tagsMorosos`), y la comparación del ESTATUS de la importación. Con D = 15, N = 10 y gracia 0, los TAGs de
 * María (F1): 10000001 pagado hasta 2026-11 (vence el 15-dic) y 10000002 pagado hasta 2026-09.
 */
const V = '/api/v1';
type Escenario = Awaited<ReturnType<typeof escenarioHttp>>;
interface TagVista { numero: string; estadoCobranza: string; suspension: string | null }

const configurar = async (e: Escenario, cambios: object) => {
  const r = await e.api('admin.demo').patch(`${V}/configuracion`, cambios);
  expect([r.status, r.body.codigo]).toEqual([200, undefined]);
};
const ficha = async (e: Escenario, titular: string) => (await e.api('caja.norte').get(`${V}/titulares/${titular}`)).body;
const etiquetas = async (e: Escenario, titular: string) => (await ficha(e, titular)).tags.map((t: TagVista) => [t.numero, t.estadoCobranza, t.suspension]);
const buscar = async (e: Escenario, q: string) => (await e.api('caja.norte').get(`${V}/busqueda?q=${encodeURIComponent(q)}`)).body.resultados[0];
const entran = async (e: Escenario): Promise<string[]> => (await e.api('super.norte').post(`${V}/cargas/vista-previa`)).body.entran.map((x: { numero: string }) => x.numero);

async function xlsx(hojas: Record<string, string[][]>): Promise<Buffer> {
  const libro = new ExcelJS.Workbook();
  for (const [nombre, filas] of Object.entries(hojas)) {
    const ws = libro.addWorksheet(nombre);
    for (const f of filas) ws.addRow(f);
  }
  return Buffer.from(await libro.xlsx.writeBuffer());
}

describe('suspension (spec 017, D-3): hoy 2026-12-26, primer corte', () => {
  let e: Escenario;
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte'], { hoy: '2026-12-26' });
    await configurar(e, { mesesGracia: 0, diaInicioPeriodo: 15, diasParaPagar: 10 });
  });
  afterAll(() => e.cerrar());

  it('ficha: 1 corte sin pagar = SUSPENDIDO, 2 o más = MOROSO; fuera de SUSPENDER la etiqueta es nula', async () => {
    expect(await etiquetas(e, e.ids.titulares.maria)).toEqual([
      ['10000001', 'SUSPENDER', 'SUSPENDIDO'],
      ['10000002', 'SUSPENDER', 'MOROSO'],
    ]);
    expect(await etiquetas(e, e.ids.titulares.ana)).toEqual([['10000003', 'AVISAR', null]]);
    expect((await etiquetas(e, e.ids.titulares.visita)).map(([, , s]: unknown[]) => s)).toEqual([null]);
  });

  it('búsqueda: tagsEnSuspender cuenta los dos y tagsMorosos solo el de 2 cortes', async () => {
    expect(await buscar(e, 'ejemplo')).toMatchObject({ titularNombre: 'María Ejemplo', tagsEnSuspender: 2, tagsMorosos: 1 });
    expect(await buscar(e, 'prueba')).toMatchObject({ titularNombre: 'Ana Prueba', tagsEnSuspender: 0, tagsMorosos: 0 });
  });

  it('la etiqueta no cambia la carga: Suspendido y Moroso quedan fuera igual', async () => {
    const carga = await entran(e);
    expect(carga).not.toContain('10000001');
    expect(carga).not.toContain('10000002');
    expect(carga).toContain('10000003');
  });

  it('importación: ESTATUS MOROSO coincide con un Moroso de Keyloop; SUSPENDER coincide con Suspendido y Moroso', async () => {
    const archivo = await xlsx({
      Titulares: [['clave_externa', 'tipo', 'nombre', 'celular', 'calle', 'edificio', 'interior', 'tenencia'], ['S-9', 'residente', 'Etiqueta Demo', '8710000399', 'Calle Uno', 'Torre B', '204', 'propietario']],
      Tags: [
        ['numero', 'titular', 'pagado_hasta', 'estatus'],
        ['30000101', 'S-9', '2026-09', 'MOROSO'], // Keyloop SUSPENDER/MOROSO: coincide (antes era diferencia)
        ['30000102', 'S-9', '2026-11', 'MOROSO'], // Keyloop SUSPENDER/SUSPENDIDO: diferencia
        ['30000103', 'S-9', '2026-11', 'SUSPENDER'],
        ['30000104', 'S-9', '2026-09', 'SUSPENDER'],
      ],
    });
    const r = await e.api('admin.demo').enviarArchivo(`${V}/importaciones`, archivo, 'etiquetas.xlsx');
    expect(r.body.errores).toEqual([]);
    const por = Object.fromEntries(r.body.tags.map((t: { numero: string; estadoKeyloop: string; diferencia: boolean }) => [t.numero, [t.estadoKeyloop, t.diferencia]]));
    expect(por).toEqual({ 30000101: ['SUSPENDER', false], 30000102: ['SUSPENDER', true], 30000103: ['SUSPENDER', false], 30000104: ['SUSPENDER', false] });
    expect(r.body.diferenciasEstatus.porTag).toBe(1);
  });

  it('casa (por_unidad): UNO-A-101 (2026-11) SUSPENDIDO y UNO-B-204 (2026-08) MOROSO', async () => {
    const tarifa = await e.api('admin.demo').post(`${V}/tarifas`, {
      mensualResidente: 9000, mensualProveedor: 11500, mensualPersonalEspecial: 0, cicloEscolar: 20000, nuevoTag: 20000, reposicion: 15000, portaTag: 3000,
      anualidadMesesCobrados: 12, ivaBp: 1600, mensualUnidad: 25000,
    });
    expect(tarifa.status).toBe(201);
    expect((await e.api('admin.demo').patch(`${V}/configuracion`, { modalidadCobro: 'por_unidad' })).status).toBe(200);
    expect((await ficha(e, e.ids.titulares.maria)).casa).toMatchObject({ clave: 'UNO-A-101', pagadoHasta: '2026-11', estadoCobranza: 'SUSPENDER', suspension: 'SUSPENDIDO' });
    expect((await ficha(e, e.ids.titulares.jose)).casa).toMatchObject({ clave: 'UNO-B-204', pagadoHasta: '2026-08', estadoCobranza: 'SUSPENDER', suspension: 'MOROSO' });
  });
});

describe('suspension (spec 017, D-3): hoy 2027-01-26, segundo corte', () => {
  let e: Escenario;
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte'], { hoy: '2027-01-26' });
    await configurar(e, { mesesGracia: 0, diaInicioPeriodo: 15, diasParaPagar: 10 });
  });
  afterAll(() => e.cerrar());

  it('el TAG pagado hasta 2026-11 pasa a MOROSO el 26-ene; la búsqueda cuenta los dos como morosos', async () => {
    expect(await etiquetas(e, e.ids.titulares.maria)).toEqual([
      ['10000001', 'SUSPENDER', 'MOROSO'],
      ['10000002', 'SUSPENDER', 'MOROSO'],
    ]);
    expect(await buscar(e, 'ejemplo')).toMatchObject({ tagsEnSuspender: 2, tagsMorosos: 2 });
  });
});
