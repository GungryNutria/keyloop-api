import ExcelJS from 'exceljs';
import { Client } from 'pg';
import { convertir } from '../scripts/convertir-inovaccess';
import { escenarioHttp, esperarBloqueo, conDesde } from './arnes';

type Fila = (string | number)[];
type TagPrevia = { numero: string; estadoKeyloop: string; accion: string };

async function xlsx(hojas: Record<string, Fila[]>): Promise<Buffer> {
  const libro = new ExcelJS.Workbook();
  for (const [nombre, filas] of Object.entries(hojas)) {
    const ws = libro.addWorksheet(nombre);
    filas.forEach((f) => ws.addRow(f));
  }
  return Buffer.from(await libro.xlsx.writeBuffer());
}
const archivo = (titulares: Fila[], tags: Fila[]) => xlsx({
  Titulares: [['clave_externa', 'tipo', 'nombre', 'celular'], ...titulares],
  Tags: [['numero', 'titular', 'pagado_hasta', 'estatus'], ...tags],
});

/** El personal especial y las visitas importados quedan sin cobro con la misma regla del alta en caja (`sinCobroDeTipo`). Hoy: 2026-12-05. */
describe('importación sin cobro: personal especial y visitas (REQ-54, REQ-109)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  const V = '/api/v1';
  beforeEach(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte']);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
  });
  afterEach(async () => {
    await db.end();
    await e.cerrar();
  });

  const subir = async (datos: Buffer) => {
    const r = await e.api('admin.demo').enviarArchivo(`${V}/importaciones`, datos, 'archivo.xlsx');
    expect([r.status, r.body.errores]).toEqual([201, []]);
    return r.body;
  };
  const confirmar = async (id: string) => {
    const r = await e.api('admin.demo').post(`${V}/importaciones/${id}/confirmar`);
    expect(r.status).toBe(200);
    return r.body;
  };
  const avisosDeCobro = (previa: { advertencias: { motivo: string }[] }) => previa.advertencias.filter((a) => a.motivo.includes('con cobro'));
  const importar = async (datos: Buffer) => {
    const previa = await subir(datos);
    await confirmar(previa.id);
    return previa;
  };
  const previaDe = (previa: { tags: TagPrevia[] }) => Object.fromEntries(previa.tags.map((t) => [t.numero, [t.accion, t.estadoKeyloop]]));
  const enBase = async (numeros: string[]) =>
    Object.fromEntries((await db.query('SELECT numero, sin_cobro, sin_cobro_desde::text AS desde, pagado_hasta::text AS pagado FROM tags WHERE privada_id = $1 AND numero = ANY ($2)', [e.ids.privadas.norte, numeros])).rows.map((t) => [t.numero, [t.sin_cobro, t.desde, t.pagado]]));
  const precioEspecial = async (centavos: number) => {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars -- se descartan para crear la versión nueva
    const { id, vigenteDesde, ...precios } = (await e.api('admin.demo').get(`${V}/tarifas/vigente`)).body;
    expect((await e.api('admin.demo').post(`${V}/tarifas`, { ...precios, mensualPersonalEspecial: centavos })).status).toBe(201);
  };
  const cobrar = async (numero: string) => {
    const [t] = (await db.query('SELECT id, titular_id FROM tags WHERE privada_id = $1 AND numero = $2', [e.ids.privadas.norte, numero])).rows;
    return e.api('caja.norte').post(`${V}/tickets`, await conDesde(e.api('caja.norte'), { metodo: 'efectivo', totalEsperadoCentavos: 5000, titularId: t.titular_id, renglones: [{ tagId: t.id, esquema: 'mensual', meses: 1 }] })).set('Idempotency-Key', `cobro-${numero}`);
  };

  const TITULARES: Fila[] = [['S-1', 'personal_especial', 'Especial Importado Demo', ''], ['S-2', 'visita_programada', 'Visita Importada Demo', ''], ['S-3', 'proveedor', 'Proveedor Importado Demo', '8710000703']];
  const TAGS: Fila[] = [['66000001', 'S-1', '', 'OK'], ['66000002', 'S-2', '', 'OK'], ['66000003', 'S-3', '', 'OK']];

  it('con precio $0 entran sin cobro, igual que en caja; el proveedor sin meses sigue SIN PAGO; reimportar no cambia nada', async () => {
    const datos = await archivo(TITULARES, TAGS);
    const previa = await importar(datos);
    expect(previaDe(previa)).toEqual({ 66000001: ['nueva', 'OK'], 66000002: ['nueva', 'OK'], 66000003: ['nueva', 'SIN_PAGO'] });
    expect(previa.advertencias).toEqual([]);
    const alta = await e.api('super.norte').post(`${V}/titulares`, { tipo: 'personal_especial', nombre: 'Especial En Caja Demo', celular: '8710000143', dependenciaMotivo: 'Vigilancia Demo', tags: [{ numero: '66000009' }] });
    expect(alta.status).toBe(201);
    const t = await enBase(['66000001', '66000002', '66000003', '66000009']);
    expect(t).toEqual({ 66000001: [true, null, null], 66000002: [true, null, null], 66000003: [false, null, null], 66000009: [true, null, null] });

    const otra = await importar(datos);
    expect(otra.conteos).toMatchObject({ nuevas: 0, actualizadas: 0, conAdvertencia: 0 });
    expect(await enBase(['66000001', '66000002', '66000003', '66000009'])).toEqual(t);
  });

  it('con precio distinto de $0 el especial entra con cobro (SIN PAGO) y la visita no; el que ya estaba sin cobro no vuelve a cobrarse', async () => {
    await importar(await archivo([TITULARES[0]], [TAGS[0]]));
    await precioEspecial(5000);
    const previa = await importar(await archivo([...TITULARES, ['S-4', 'personal_especial', 'Especial Con Precio Demo', '']], [...TAGS, ['66000004', 'S-4', '', 'OK'], ['66000006', 'S-4', '', 'OK'], ['66000007', 'S-4', '', 'CANCELAR']]));
    // Un solo aviso para dos TAGs: el 66000001 ya está sin cobro y el 66000007 está cancelado.
    expect(previa.advertencias).toEqual([{ hoja: 'Tags', fila: 5, columna: 'titular', motivo: '2 TAGs de personal especial quedarán con cobro: su precio mensual vigente no es $0.' }]);
    expect(previaDe(previa)).toMatchObject({ 66000001: ['sinCambios', 'OK'], 66000002: ['nueva', 'OK'], 66000003: ['nueva', 'SIN_PAGO'], 66000004: ['nueva', 'SIN_PAGO'] });
    expect(await enBase(['66000001', '66000002', '66000004'])).toEqual({ 66000001: [true, null, null], 66000002: [true, null, null], 66000004: [false, null, null] });
  });

  it('sin tarifa vigente la importación no se detiene: el especial entra con cobro y la visita sin cobro', async () => {
    await db.query("UPDATE tarifas SET vigente_desde = vigente_desde + interval '50 years' WHERE privada_id = $1", [e.ids.privadas.norte]);
    const previa = await importar(await archivo(TITULARES, TAGS));
    expect(previa.advertencias).toEqual([{ hoja: 'Tags', fila: 2, columna: 'titular', motivo: '1 TAG de personal especial quedará con cobro: la privada no tiene tarifa vigente.' }]);
    expect(previaDe(previa)).toMatchObject({ 66000001: ['nueva', 'SIN_PAGO'], 66000002: ['nueva', 'OK'] });
    expect(await enBase(['66000001', '66000002'])).toEqual({ 66000001: [false, null, null], 66000002: [true, null, null] });
  });

  it('un TAG existente con cobro de un especial deja de cobrarse desde hoy, con lo pagado de antes y de después en la bitácora; el cobrado y el cancelado no cambian', async () => {
    const titulares: Fila[] = [['S-1', 'personal_especial', 'Especial Importado Demo', '']];
    const tags: Fila[] = [['66000011', 'S-1', '2026-08', 'OK'], ['66000012', 'S-1', '2026-11', 'OK'], ['66000013', 'S-1', '', 'CANCELAR']];
    await precioEspecial(5000);
    await importar(await archivo(titulares, tags));
    expect(await enBase(['66000011', '66000012', '66000013'])).toEqual({ 66000011: [false, null, '2026-08-01'], 66000012: [false, null, '2026-11-01'], 66000013: [false, null, null] });
    const cobro = await cobrar('66000012');
    expect([cobro.status, cobro.body.tags?.[0].pagadoHastaNuevo]).toEqual([201, '2026-12']);
    // Por SQL: la versión de hoy ya tiene un ticket y la API no la corrige (TARIFA_EN_USO).
    await db.query('UPDATE tarifas SET mensual_personal_especial = 0 WHERE privada_id = $1', [e.ids.privadas.norte]);

    const nuevos: Fila[] = [['66000011', 'S-1', '2026-09', 'OK'], ...tags.slice(1)];
    const previa = await subir(await archivo(titulares, nuevos));
    expect(avisosDeCobro(previa)).toEqual([]); // con precio $0 no hay aviso, aunque el cobrado siga con cobro
    expect(previaDe(previa)).toEqual({ 66000011: ['actualizada', 'OK'], 66000012: ['conservado', expect.any(String)], 66000013: ['sinCambios', expect.any(String)] });
    await confirmar(previa.id);
    expect(await enBase(['66000011', '66000012', '66000013'])).toEqual({ 66000011: [true, '2026-12-05', '2026-09-01'], 66000012: [false, null, '2026-12-01'], 66000013: [false, null, null] });
    const bitacora = await db.query("SELECT g.numero, b.antes, b.despues FROM bitacora b JOIN tags g ON g.id = b.entidad_id::uuid WHERE b.entidad = 'tag' AND b.accion = 'importar_sin_cobro'");
    expect(bitacora.rows).toEqual([{ numero: '66000011', antes: { sinCobro: false, sinCobroDesde: null, pagadoHasta: '2026-08' }, despues: { numero: '66000011', sinCobro: true, sinCobroDesde: '2026-12-05', pagadoHasta: '2026-09' } }]);
    expect((await subir(await archivo(titulares, nuevos))).conteos).toMatchObject({ nuevas: 0, actualizadas: 0 });
  });

  it('si la tarifa cambia entre la vista previa y la confirmación vale la del momento de confirmar, y los conteos dicen lo que pasó', async () => {
    await precioEspecial(5000);
    await importar(await archivo([TITULARES[0]], [TAGS[0]]));
    const datos = await archivo([TITULARES[0]], [TAGS[0], ['66000008', 'S-1', '', 'OK']]);

    // Vista previa con $0 y confirmación con precio: nadie deja de cobrarse.
    await precioEspecial(0);
    const gratis = await subir(datos);
    expect(previaDe(gratis)).toEqual({ 66000001: ['actualizada', 'OK'], 66000008: ['nueva', 'OK'] });
    expect(gratis.conteos).toMatchObject({ nuevas: 1, actualizadas: 1, sinCambios: 1 });
    await precioEspecial(5000);
    expect((await confirmar(gratis.id)).conteos).toMatchObject({ nuevas: 1, actualizadas: 0, sinCambios: 2 });
    expect(await enBase(['66000001', '66000008'])).toEqual({ 66000001: [false, null, null], 66000008: [false, null, null] });

    // Al revés: vista previa con precio y confirmación con $0.
    const conPrecio = await subir(datos);
    expect(conPrecio.conteos).toMatchObject({ nuevas: 0, actualizadas: 0, sinCambios: 3 });
    await precioEspecial(0);
    expect((await confirmar(conPrecio.id)).conteos).toMatchObject({ nuevas: 0, actualizadas: 2, sinCambios: 1 });
    expect(await enBase(['66000001', '66000008'])).toEqual({ 66000001: [true, '2026-12-05', null], 66000008: [true, '2026-12-05', null] });
  });

  it('una conversión de tipo en curso termina antes: el TAG nuevo queda con el cobro del tipo final', async () => {
    await importar(await archivo([TITULARES[2]], [TAGS[2]]));
    const previa = await subir(await archivo([TITULARES[2]], [TAGS[2], ['66000005', 'S-3', '', 'OK']]));
    const otra = new Client({ connectionString: e.base.urlAdmin });
    await otra.connect();
    try {
      // Como `convertirTipo`: el titular FOR UPDATE y luego su tipo.
      await otra.query('BEGIN');
      await otra.query("SELECT id FROM titulares WHERE privada_id = $1 AND clave_externa = 'S-3' FOR UPDATE", [e.ids.privadas.norte]);
      await otra.query("UPDATE titulares SET tipo = 'personal_especial' WHERE privada_id = $1 AND clave_externa = 'S-3'", [e.ids.privadas.norte]);
      const confirmacion = confirmar(previa.id);
      await esperarBloqueo(db);
      await otra.query('COMMIT');
      await confirmacion;
    } finally {
      await otra.end();
    }
    expect(await enBase(['66000005'])).toEqual({ 66000005: [true, null, null] });
  });

  it('si el archivo cambia el tipo de un titular que ya existe, advierte y no lo convierte: sus TAGs, también el nuevo, siguen con cobro', async () => {
    await importar(await archivo([TITULARES[2]], [TAGS[2]]));
    const previa = await importar(await archivo([['S-3', 'personal_especial', 'Proveedor Importado Demo', '']], [TAGS[2], ['66000005', 'S-3', '', 'OK']]));
    expect(previa.advertencias).toEqual([{ hoja: 'Titulares', fila: 2, columna: 'tipo', motivo: expect.stringContaining('El archivo dice personal_especial y en el sistema es proveedor') }]);
    expect(previaDe(previa)).toEqual({ 66000003: ['sinCambios', 'SIN_PAGO'], 66000005: ['nueva', 'SIN_PAGO'] });
    expect((await db.query("SELECT tipo FROM titulares WHERE privada_id = $1 AND clave_externa = 'S-3'", [e.ids.privadas.norte])).rows).toEqual([{ tipo: 'proveedor' }]);
    expect(await enBase(['66000003', '66000005'])).toEqual({ 66000003: [false, null, null], 66000005: [false, null, null] });
  });

  it('de punta a punta: la fila de proveedores marcada con --especiales queda sin cobro y la otra fila sin meses, SIN PAGO', async () => {
    const l = new ExcelJS.Workbook();
    const p = l.addWorksheet('proveedores');
    p.addRow(['NOMBRE', 'TELEFONO', 'TAG', 'ESTATUS', '2026-11']);
    p.addRow(['Servicio Marcado Demo', '', '66000021;66000022', 'OK']);
    p.addRow(['Sin Meses Demo', '8710000705', '66000023', 'OK']);
    const { plantilla } = await convertir(Buffer.from(await l.xlsx.writeBuffer()), { especiales: ['66000021', '66000022'] });
    await importar(plantilla);
    expect(await enBase(['66000021', '66000022', '66000023'])).toEqual({ 66000021: [true, null, null], 66000022: [true, null, null], 66000023: [false, null, null] });
  });
});
