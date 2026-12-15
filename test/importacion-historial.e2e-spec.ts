import ExcelJS from 'exceljs';
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import { pagosPorPeriodo } from '../src/modulos/importacion/historial-pagos';
import { crearDs, escenarioHttp, probar } from './arnes';

type Fila = (string | number)[];
const ENCABEZADO: Fila = ['tag', 'mes', 'meses_pagados'];

async function xlsx(hojas: Record<string, Fila[]>): Promise<Buffer> {
  const libro = new ExcelJS.Workbook();
  for (const [nombre, filas] of Object.entries(hojas)) {
    const ws = libro.addWorksheet(nombre);
    filas.forEach((f) => ws.addRow(f));
  }
  return Buffer.from(await libro.xlsx.writeBuffer());
}

/**
 * Spec 015 (T-1): hoja Historial en la importación. Datos sintéticos sobre F1 (Demo Norte). Orden de las pruebas: primero sin
 * tickets (arranque null) y al final con un ticket que fija el arranque (corte, AC-4 y AC-6).
 */
describe('importación del historial de pagos (spec 015)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  let ds: DataSource;
  const V = '/api/v1';
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte']);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
    ds = crearDs(e.base.urlApp);
    await ds.initialize();
  });
  afterAll(async () => {
    await ds.destroy();
    await db.end();
    await e.cerrar();
  });

  const subir = (datos: Buffer, u = 'admin.demo', nombre = 'historial.xlsx', q = '') => e.api(u).enviarArchivo(`${V}/importaciones${q}`, datos, nombre);
  const confirmar = (id: string, u = 'admin.demo') => e.api(u).post(`${V}/importaciones/${id}/confirmar`);
  const tagId = (numero: string) => e.ids.tags[`norte:${numero}`];
  /** El historial guardado de Demo Norte (superusuario: sin RLS) como `numero mes = meses`. */
  const guardado = async (): Promise<string[]> =>
    (await db.query(
      `SELECT g.numero || ' ' || to_char(h.mes, 'YYYY-MM') || ' = ' || h.meses_pagados AS x FROM historial_pagos_importado h JOIN tags g ON g.id = h.tag_id
       WHERE h.privada_id = $1 ORDER BY g.numero, h.mes`,
      [e.ids.privadas.norte],
    )).rows.map((r) => r.x);
  /** Lo que el historial nunca debe cambiar (B-2, B-3, AC-5, AC-6): TAGs, su estado de cobranza y los tickets. */
  const foto = async () => ({
    tags: (await db.query(
      `SELECT g.numero, g.pagado_hasta::text, g.estado_admin, g.actualizado_en::text,
         estado_cobranza(g.pagado_hasta, g.sin_cobro, DATE '2026-12-05', p.meses_gracia, p.dias_aviso, p.dia_inicio_periodo) AS estado
       FROM tags g JOIN privadas p ON p.id = g.privada_id ORDER BY g.privada_id, g.numero`,
    )).rows,
    tickets: (await db.query("SELECT metodo, count(*)::int AS n, sum(total_centavos)::text AS total FROM tickets WHERE estado = 'vigente' GROUP BY metodo ORDER BY metodo")).rows,
    renglones: (await db.query('SELECT count(*)::int AS n, coalesce(sum(importe_centavos), 0)::text AS total FROM ticket_renglones')).rows,
  });
  /** Un ticket vigente con un renglón mensual del TAG, con su `creado_en` (hora local de Monterrey). */
  const ticket = async (numero: string, creadoEn: string, folio: number) => {
    const [t] = (await db.query(
      `INSERT INTO tickets (empresa_id, privada_id, folio, titular_id, cajero_id, tarifa_id, metodo, subtotal_centavos, extras_centavos, base_iva_centavos, iva_centavos, total_centavos, idempotency_key, creado_en)
       SELECT g.empresa_id, g.privada_id, $3, g.titular_id, $4, (SELECT id FROM tarifas WHERE privada_id = g.privada_id LIMIT 1), 'efectivo', 9000, 0, 9000, 0, 9000, gen_random_uuid()::text, $2::timestamptz
       FROM tags g WHERE g.id = $1 RETURNING id, empresa_id, privada_id`,
      [tagId(numero), creadoEn, folio, e.ids.usuarios['caja.norte']],
    )).rows;
    await db.query(
      `INSERT INTO ticket_renglones (empresa_id, privada_id, ticket_id, tag_id, tipo, meses_cubiertos, meses_cobrados, cantidad, precio_unitario_centavos, importe_centavos, creado_en)
       VALUES ($1, $2, $3, $4, 'mensual', 1, 1, 1, 9000, 9000, $5::timestamptz)`,
      [t.empresa_id, t.privada_id, t.id, tagId(numero), creadoEn],
    );
  };
  const pagos = () => probar(ds, { empresaId: e.ids.empresas.innovaccess, privadas: [e.ids.privadas.norte], privadaId: e.ids.privadas.norte, rol: 'administrador' }, (m) => pagosPorPeriodo(m, e.ids.privadas.norte));

  const PRIMERO: Fila[] = [
    ENCABEZADO,
    ['10000001', '2023-01', 1], ['10000001', '2023-02', 1], ['10000001', '2023-03', 12], ['10000002', '2023-01', 3],
    ['10000004', '2023-06', 1], ['10000004', '2023-07', 1],
    ['1000001', '2023-01', 1], // TAG de 7 dígitos
    ['10000001', '2023-13', 1], // mes inválido
    ['10000001', '2022-01', 1], // anterior a marzo 2022
    ['99999999', '2023-01', 1], ['99999999', '2023-02', 1], // TAG inexistente (2 celdas, 1 TAG)
    ['10000001', '2023-01', 5], // repetido: gana la primera fila
    ['10000002', '2023-02', 1.5], // valor inválido
  ];

  it('AC-7: supervisor y cajero 403 SIN_PERMISO en vista previa y confirmación; el administrador 201/200', async () => {
    const archivo = await xlsx({ Historial: [ENCABEZADO, ['10000010', '2023-01', 1]] });
    for (const u of ['super.norte', 'caja.norte']) {
      const r = await subir(archivo, u);
      expect([u, r.status, r.body.codigo]).toEqual([u, 403, 'SIN_PERMISO']);
    }
    const previa = await subir(archivo);
    expect(previa.status).toBe(201);
    for (const u of ['super.norte', 'caja.norte']) expect([u, (await confirmar(previa.body.id, u)).status]).toEqual([u, 403]);
    // Se deja sin confirmar: no escribe nada.
    expect(await guardado()).toEqual([]);
  });

  it('AC-9, AC-14, S-6: un archivo con solo Historial: agregados por celda y motivo, sin filas por celda y sin sumar en conteos', async () => {
    const antes = await foto();
    const r = await subir(await xlsx({ Historial: PRIMERO }));
    expect(r.status).toBe(201);
    expect(r.body.conteos).toEqual({ nuevas: 0, actualizadas: 0, sinCambios: 0, conError: 0, conAdvertencia: 0, conservados: 0 });
    expect(r.body.historial).toEqual({
      rango: { desde: '2023-01', hasta: '2023-07' }, arranque: null, hastaGuardado: '2023-07', diaInicio: 1, zonaHoraria: 'America/Monterrey',
      nuevas: 6, actualizadas: 0, aCero: 0, sinCambios: 0,
      omitidas: { traslape: 0, tagInexistente: 2, valorInvalido: 1, anteriorA2022: 1, tagRepetido: 1, tagInvalido: 1, mesInvalido: 1 },
      tagsInexistentes: ['99999999'], tagsInexistentesTotal: 1,
    });
    expect(r.body.errores).toEqual([]);
    expect(JSON.stringify(r.body).length).toBeLessThan(200 * 1024);
    // La vista previa no escribe en el historial (R-4); `ver` devuelve el mismo resumen sin el plan.
    expect(await guardado()).toEqual([]);
    const visto = await e.api('admin.demo').get(`${V}/importaciones/${r.body.id}`);
    expect(visto.body.historial).toEqual(r.body.historial);
    expect(visto.body.plan).toBeUndefined();

    const ok = await confirmar(r.body.id);
    expect(ok.status).toBe(200);
    expect(ok.body.historial).toBeUndefined(); // S-8
    expect(await guardado()).toEqual(['10000001 2023-01 = 1', '10000001 2023-02 = 1', '10000001 2023-03 = 12', '10000002 2023-01 = 3', '10000004 2023-06 = 1', '10000004 2023-07 = 1']);
    // B-2, B-3: ni los TAGs (ni su estado de cobranza) ni los tickets cambian.
    expect(await foto()).toEqual(antes);
  });

  it('AC-10: la bitácora de vista previa y confirmación trae los conteos del historial, sin datos personales ni lista de TAGs', async () => {
    const filas = (await db.query("SELECT accion, despues FROM bitacora WHERE entidad = 'importacion' AND despues ? 'historial' ORDER BY id")).rows;
    expect(filas.map((f) => f.accion)).toEqual(['vista_previa', 'vista_previa', 'confirmar']);
    expect(filas[1].despues.historial).toMatchObject({ nuevas: 6, omitidas: { tagInexistente: 2 }, tagsInexistentesTotal: 1 });
    expect(filas[1].despues.historial.tagsInexistentes).toBeUndefined();
    expect(filas[2].despues.historial).toEqual({
      arranque: null, desde: '2023-01', hasta: '2023-07', nuevas: 6, actualizadas: 0, aCero: 0, tagsSinAlta: 0,
      omitidas: { traslape: 0, tagInexistente: 2, valorInvalido: 1, anteriorA2022: 1, tagRepetido: 1, tagInvalido: 1, mesInvalido: 1 },
    });
  });

  it('AC-3: confirmar el mismo archivo otra vez no cambia nada; una celda cambiada se actualiza, la retirada o en 0 pasa a 0 y la inválida se conserva', async () => {
    const otra = await subir(await xlsx({ Historial: PRIMERO }));
    expect(otra.body.historial).toMatchObject({ nuevas: 0, actualizadas: 0, aCero: 0, sinCambios: 6 });
    const antes = await guardado();
    expect((await confirmar(otra.body.id)).status).toBe(200);
    expect(await guardado()).toEqual(antes);

    const cambiado = await subir(await xlsx({
      Historial: [ENCABEZADO, ['10000001', '2023-01', 1], ['10000001', '2023-02', 2], ['10000002', '2023-01', 'abc'], ['10000004', '2023-06', 1], ['10000004', '2023-07', 0]],
    }));
    // 10000001 2023-03 ya no viene y 10000004 2023-07 trae un 0 explícito (sin pago): ambas pasan a 0; 10000002 2023-01 trae texto (se conserva el 3).
    expect(cambiado.body.historial).toMatchObject({ nuevas: 0, actualizadas: 1, aCero: 2, sinCambios: 2, omitidas: { valorInvalido: 1 } });
    const fotoAntes = await foto();
    expect((await confirmar(cambiado.body.id)).status).toBe(200);
    expect(await guardado()).toEqual(['10000001 2023-01 = 1', '10000001 2023-02 = 2', '10000001 2023-03 = 0', '10000002 2023-01 = 3', '10000004 2023-06 = 1', '10000004 2023-07 = 0']);
    expect(await foto()).toEqual(fotoAntes);
    const [ultima] = (await db.query("SELECT despues FROM bitacora WHERE entidad = 'importacion' AND accion = 'confirmar' ORDER BY id DESC LIMIT 1")).rows;
    expect(ultima.despues.historial).toMatchObject({ nuevas: 0, actualizadas: 1, aCero: 2, omitidas: { traslape: 0, valorInvalido: 1 } });
  });

  it('AC-9: un TAG que entra con la hoja Tags del mismo archivo recibe su historial; CSV con hoja=Historial también se reconoce', async () => {
    const r = await subir(await xlsx({
      Titulares: [['clave_externa', 'tipo', 'nombre'], ['V-015', 'visita_programada', 'Visita Sintetica']],
      Tags: [['numero', 'titular'], ['10000099', 'V-015']],
      Historial: [ENCABEZADO, ['10000099', '2024-01', 12]],
    }));
    expect(r.body.conteos).toMatchObject({ nuevas: 2, conError: 0 });
    expect(r.body.historial).toMatchObject({ nuevas: 1, omitidas: { tagInexistente: 0 }, tagsInexistentes: [] });
    const csv = await subir(Buffer.from('tag,mes,meses_pagados\r\n10000010,2024-01,1\r\n', 'utf8'), 'admin.demo', 'h.csv');
    expect(csv.status).toBe(201);
    expect(csv.body.historial).toMatchObject({ nuevas: 1, rango: { desde: '2024-01', hasta: '2024-01' } });
  });

  it('AC-2: otra privada no ve el historial de Demo Norte (RLS)', async () => {
    const ver = (privadaId: string) =>
      probar(ds, { empresaId: e.ids.empresas.innovaccess, privadas: [privadaId], privadaId, rol: 'administrador' }, async (m) => (await m.query('SELECT count(*)::int AS n FROM historial_pagos_importado'))[0].n as number);
    expect(await ver(e.ids.privadas.norte)).toBe(6);
    expect(await ver(e.ids.privadas.sur)).toBe(0);
  });

  it('AC-6 y AC-4: con un ticket en 2023-06 el arranque es 2023-06; lo del arranque en adelante es traslape y pagosPorPeriodo no lo duplica', async () => {
    await ticket('10000004', '2023-06-15T12:00:00-06:00', 900001);
    // Changed-path AC-4: 10000004 se importó sin tickets (2023-06 y 2023-07); ahora 2023-06 sale solo como ticket.
    const serie = await pagos();
    expect(serie.arranque).toBe('2023-06');
    expect(serie.pagos.filter((p) => p.tagId === tagId('10000004'))).toEqual([{ tagId: tagId('10000004'), mes: '2023-06', meses: 1, origen: 'ticket' }]);
    expect(serie.pagos.filter((p) => p.tagId === tagId('10000001'))).toEqual([
      { tagId: tagId('10000001'), mes: '2023-01', meses: 1, origen: 'importado' },
      { tagId: tagId('10000001'), mes: '2023-02', meses: 2, origen: 'importado' },
    ]);
    expect(Object.keys(serie.pagos[0]).sort()).toEqual(['mes', 'meses', 'origen', 'tagId']); // sin importes, método ni ticket

    const antes = await foto();
    const r = await subir(await xlsx({ Historial: [ENCABEZADO, ['10000003', '2023-04', 1], ['10000003', '2023-05', 1], ['10000003', '2023-06', 1], ['10000003', '2023-07', 1]] }));
    expect(r.body.historial).toMatchObject({ arranque: { mes: '2023-06', tickets: 1 }, hastaGuardado: '2023-05', nuevas: 2, omitidas: { traslape: 2 } });
    expect((await confirmar(r.body.id)).status).toBe(200);
    expect((await guardado()).filter((x) => x.startsWith('10000003'))).toEqual(['10000003 2023-04 = 1', '10000003 2023-05 = 1']);
    expect(await foto()).toEqual(antes);
  });

  it('todo el archivo en traslape: nada que guardar', async () => {
    const r = await subir(await xlsx({ Historial: [ENCABEZADO, ['10000010', '2023-08', 1]] }));
    expect(r.body.historial).toMatchObject({ hastaGuardado: null, nuevas: 0, omitidas: { traslape: 1 } });
    expect((await confirmar(r.body.id)).status).toBe(200);
    expect((await guardado()).some((x) => x.startsWith('10000010'))).toBe(false);
  });
});
