import ExcelJS from 'exceljs';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { convertir } from '../scripts/convertir-inovaccess';
import { ImportacionService } from '../src/modulos/importacion/importacion.service';
import { escenarioHttp } from './arnes';

type Fila = (string | number)[];

async function xlsx(hojas: Record<string, Fila[]>): Promise<Buffer> {
  const libro = new ExcelJS.Workbook();
  for (const [nombre, filas] of Object.entries(hojas)) {
    const ws = libro.addWorksheet(nombre);
    filas.forEach((f) => ws.addRow(f));
  }
  return Buffer.from(await libro.xlsx.writeBuffer());
}
const csv = (filas: Fila[]): Buffer => Buffer.from(filas.map((f) => f.map((c) => (String(c).includes(',') ? `"${c}"` : c)).join(',')).join('\r\n'), 'utf8');

const TITULARES: Fila[] = [
  ['clave_externa', 'tipo', 'nombre', 'celular', 'calle', 'edificio', 'interior', 'tenencia'],
  ['R-1', 'residente', 'Residente Uno', '8710000101', 'Calle Uno', 'Torre B', '204', 'propietario'],
];
// AC-23: 10 filas, un TAG repetido dentro del archivo y uno de 7 dígitos
const TAGS_10: Fila[] = [
  ['numero', 'titular', 'pagado_hasta', 'estatus'],
  ...['20000001', '20000002', '20000003', '20000004', '20000005', '20000006', '20000007', '20000004', '2000001'].map((n, i) => [n, 'R-1', i % 2 ? '2026-10' : '2026-12', 'OK']),
  ['20000008', 'R-1', '2026-11', 'MOROSO'],
];

describe('importación (AC-23, AC-24, AC-25, AC-55, AC-91, AC-104, REQ-39 a REQ-45, REQ-101)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  const V = '/api/v1';
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte']);
  });
  afterAll(() => e.cerrar());

  const subir = (nombre: string, datos: Buffer, q = '') => e.api('admin.demo').enviarArchivo(`${V}/importaciones${q}`, datos, nombre);
  const confirmar = (id: string) => e.api('admin.demo').post(`${V}/importaciones/${id}/confirmar`);
  const ficha = async (titular: string) => (await e.api('caja.norte').get(`${V}/titulares/${titular}`)).body;
  const buscarTag = async (n: string) => (await e.api('caja.norte').get(`${V}/busqueda?q=${n}`)).body.resultados.find((r: { tipo: string }) => r.tipo === 'tag');

  it('solo el administrador importa; la plantilla trae las 5 hojas (Historial: spec 015, D-4)', async () => {
    expect((await e.api('super.norte').get(`${V}/importaciones/plantilla`)).status).toBe(403);
    expect((await e.api('caja.norte').enviarArchivo(`${V}/importaciones`, Buffer.from('x'), 'a.xlsx')).status).toBe(403);
    const r = await e.api('admin.demo').get(`${V}/importaciones/plantilla`).buffer(true).parse((res, cb) => {
      const t: Buffer[] = [];
      res.on('data', (c: Buffer) => t.push(c));
      res.on('end', () => cb(null, Buffer.concat(t)));
    });
    const libro = new ExcelJS.Workbook();
    await libro.xlsx.load(r.body as ArrayBuffer);
    expect(libro.worksheets.map((w) => w.name)).toEqual(['Calles', 'Titulares', 'Vehiculos', 'Tags', 'Historial']);
  });

  it('archivos ilegibles o sin columnas: 400 ARCHIVO_INVALIDO y nada se guarda', async () => {
    for (const [nombre, datos] of [['x.xlsx', Buffer.from('no soy un excel')], ['x.txt', Buffer.from('a')], ['vacio.csv', Buffer.from('')], ['mal.csv', csv([['a', 'b'], [1, 2]])]] as [string, Buffer][]) {
      const r = await subir(nombre, datos);
      expect([nombre, r.status, r.body.codigo]).toEqual([nombre, 400, 'ARCHIVO_INVALIDO']);
    }
    expect((await subir('sin-columna.xlsx', await xlsx({ Tags: [['numero'], ['20000001']] }))).body.campos[0].campo).toBe('Tags.titular');
    expect((await e.api('admin.demo').post(`${V}/importaciones`, {})).status).toBe(400);
    expect((await e.api('admin.demo').get(`${V}/importaciones`)).body).toEqual([]);
  });

  it('AC-23: 10 filas con un TAG repetido y uno de 7 dígitos: 8 válidas y 2 errores con hoja, fila, columna y motivo; no se guarda nada', async () => {
    await confirmar((await subir('base.xlsx', await xlsx({ Titulares: TITULARES, Calles: [['nombre', 'clave_corta'], ['Calle Uno', 'UNO']] }))).body.id); // el titular R-1 existe
    const r = await subir('tags.xlsx', await xlsx({ Tags: TAGS_10 }));
    expect(r.status).toBe(201);
    expect(r.body.conteos).toEqual({ nuevas: 8, actualizadas: 0, sinCambios: 0, conError: 2, conAdvertencia: 0, conservados: 0 });
    expect(r.body.errores).toEqual([
      { hoja: 'Tags', fila: 9, columna: 'numero', motivo: 'El TAG está repetido en el archivo.' },
      { hoja: 'Tags', fila: 10, columna: 'numero', motivo: 'El TAG debe tener exactamente 8 dígitos.' },
    ]);
    expect(await buscarTag('20000001')).toBeUndefined(); // la vista previa no guardó nada

    // CSV con el mismo contenido: el mismo resultado
    const c = await subir('tags.csv', csv(TAGS_10));
    expect([c.body.conteos, c.body.errores]).toEqual([r.body.conteos, r.body.errores]);
    expect((await subir('tags-2.csv', csv(TAGS_10), '?hoja=Tags')).body.conteos).toEqual(r.body.conteos);
  });

  it('AC-24: al confirmar se crean 8 TAGs y queda el registro con 8 nuevos y 2 con error', async () => {
    const r = await subir('tags.xlsx', await xlsx({ Tags: TAGS_10 }));
    const ok = await confirmar(r.body.id);
    expect([ok.status, ok.body.estado, ok.body.conteos]).toEqual([200, 'confirmada', { nuevas: 8, actualizadas: 0, sinCambios: 0, conError: 2, conAdvertencia: 0, conservados: 0 }]);
    expect((await buscarTag('20000001')).titularNombre).toBe('Residente Uno');
    expect((await buscarTag('20000004')).titulo).toBe('TAG 20000004');
    expect((await buscarTag('2000001'))).toBeUndefined();
    const registro = (await e.api('admin.demo').get(`${V}/importaciones/${r.body.id}`)).body;
    expect(registro).toMatchObject({ estado: 'confirmada', archivoNombre: 'tags.xlsx', conteos: { nuevas: 8, conError: 2 } });
    expect((await e.api('admin.demo').get(`${V}/importaciones`)).body[0]).toMatchObject({ id: r.body.id, estado: 'confirmada' });
    expect((await confirmar(r.body.id)).body.codigo).toBe('IMPORTACION_RESUELTA');
    const log = await e.api('super.norte').get(`${V}/bitacora?entidad=importacion`);
    expect(log.body.items[0]).toMatchObject({ accion: 'confirmar', usuarioId: e.ids.usuarios['admin.demo'] });
  });

  it('AC-25: reimportar el mismo archivo no duplica (0 nuevos, 8 sin cambios); si cambia el pagado hasta de una fila, 1 actualizado', async () => {
    const igual = await subir('tags.xlsx', await xlsx({ Tags: TAGS_10 }));
    expect(igual.body.conteos).toEqual({ nuevas: 0, actualizadas: 0, sinCambios: 8, conError: 2, conAdvertencia: 0, conservados: 0 });
    expect((await confirmar(igual.body.id)).status).toBe(200);
    const cambio = TAGS_10.map((f) => (f[0] === '20000002' ? ['20000002', 'R-1', '2027-03', 'OK'] : f));
    const otra = await subir('tags-2.xlsx', await xlsx({ Tags: cambio }));
    expect(otra.body.conteos).toEqual({ nuevas: 0, actualizadas: 1, sinCambios: 7, conError: 2, conAdvertencia: 0, conservados: 0 });
    await confirmar(otra.body.id);
    const f = await ficha((await buscarTag('20000002')).titularId);
    expect(f.tags.find((t: { numero: string }) => t.numero === '20000002').pagadoHasta).toBe('2027-03');
    expect(f.tags.filter((t: { numero: string }) => t.numero.startsWith('2000000')).length).toBe(8);
    expect(f.ultimosTickets).toEqual([]); // no se crea ningún ticket histórico
  });

  it('un TAG que ya es de otro titular se avisa y pasa al del archivo (spec 047)', async () => {
    // R-2 ya existe en Keyloop (por su clave)
    await confirmar((await subir('r2.xlsx', await xlsx({ Titulares: [TITULARES[0], ['R-2', 'visita_programada', 'Otro', '8710000102']] }))).body.id);
    const r = await subir('robo.xlsx', await xlsx({ Titulares: [TITULARES[0], ['R-2', 'visita_programada', 'Otro', '8710000102']], Tags: [['numero', 'titular'], ['20000001', 'R-2'], ['20000099', 'R-2']] }));
    expect(r.body.errores).toEqual([]);
    expect([r.body.advertencias, r.body.tagsQueCambianDePersona.lista]).toEqual([[], [expect.objectContaining({ fila: 2, numero: '20000001', loTiene: 'Residente Uno', pasaA: 'Otro', ficha: 'existente' })]]);
    expect([r.body.conteos.nuevas, r.body.conteos.actualizadas, r.body.conteos.conError, r.body.tagsQueCambianDePersona.total]).toEqual([1, 1, 0, 1]);
  });

  it('REQ-128: otra clave para la misma persona, que ya tiene su fila, es error ("ya corresponde a")', async () => {
    const r = await subir('ancla-doble.xlsx', await xlsx({ Titulares: [...TITULARES, ['R-9', 'residente', 'Residente Uno', '8710000101', 'Calle Uno', 'Torre B', '204', 'propietario']], Tags: [['numero', 'titular'], ['20000001', 'R-9']] }));
    expect(r.body.errores).toEqual(expect.arrayContaining([expect.objectContaining({ hoja: 'Titulares', fila: 3, columna: 'clave_externa', motivo: expect.stringContaining('Residente Uno') })]));
  });

  it('AC-104: direcciones normalizadas: 2 unidades nuevas, una calle fuera del catálogo es error y reimportar no duplica unidades', async () => {
    const calles: Fila[] = [['nombre', 'clave_corta'], ['Calle Tres', 'TRES'], ['Calle Cuatro', 'CUA']];
    const tit: Fila[] = [
      ['clave_externa', 'tipo', 'nombre', 'celular', 'calle', 'edificio', 'interior', 'tenencia'],
      ['D-1', 'residente', 'Dirección Uno', '8710000201', 'Calle Tres', 'Torre B', '204', 'propietario'],
      ['D-2', 'residente', 'Dirección Dos', '8710000202', 'calle tres', 'torre b', '0204', 'inquilino'],
      ['D-3', 'residente', 'Dirección Tres', '8710000203', 'Calle Tres', 'Torre A', '101', 'propietario'],
      ['D-4', 'residente', 'Dirección Cuatro', '8710000204', 'Calle Inexistente', '', '5', 'propietario'],
    ];
    const r = await subir('dir.xlsx', await xlsx({ Calles: calles, Titulares: tit }));
    expect(r.body.unidadesNuevas.sort()).toEqual(['TRES-A-101', 'TRES-B-204']);
    expect(r.body.errores).toEqual([{ hoja: 'Titulares', fila: 5, columna: 'calle', motivo: 'La calle no está en el catálogo.' }]);
    expect(r.body.noNormalizadas).toEqual([expect.objectContaining({ fila: 5, direccion: 'Calle Inexistente / 5' })]);
    await confirmar(r.body.id);
    const busca = (await e.api('caja.norte').get(`${V}/busqueda?q=${encodeURIComponent('torre b 204 tres')}`)).body.resultados;
    const unidad = busca.find((x: { tipo: string }) => x.tipo === 'unidad');
    expect(unidad.titulo).toBe('Unidad TRES-B-204');
    const ficha204 = (await e.api('caja.norte').get(`${V}/unidades/${unidad.id}`)).body;
    expect(ficha204.titulares.map((x: { nombre: string }) => x.nombre).sort()).toEqual(['Dirección Dos', 'Dirección Uno']);
    const otra = await subir('dir.xlsx', await xlsx({ Calles: calles, Titulares: tit }));
    expect(otra.body.unidadesNuevas).toEqual([]);
    expect(otra.body.conteos).toEqual({ nuevas: 0, actualizadas: 0, sinCambios: 2 + 3, conError: 1, conAdvertencia: 0, conservados: 0 });
    await confirmar(otra.body.id);
    expect((await e.api('caja.norte').get(`${V}/busqueda?q=${encodeURIComponent('tres b 204')}`)).body.resultados.filter((x: { tipo: string }) => x.tipo === 'unidad')).toHaveLength(1);
  });

  it('spec 004 AC-4: la importación no reutiliza una calle en baja; la hoja Calles crea otra con el mismo nombre', async () => {
    const vieja = (await e.api('admin.demo').post(`${V}/calles`, { nombre: 'Calle Retirada', claveCorta: 'RET' })).body;
    expect((await e.api('admin.demo').post(`${V}/calles/${vieja.id}/baja`)).status).toBe(200);
    const tit: Fila[] = [
      ['clave_externa', 'tipo', 'nombre', 'celular', 'calle', 'edificio', 'interior', 'tenencia'],
      ['B-1', 'residente', 'Baja Uno', '8710000401', 'Calle Retirada', 'Torre A', '1', 'propietario'],
    ];
    const sinCatalogo = await subir('baja.xlsx', await xlsx({ Titulares: tit }));
    expect(sinCatalogo.body.errores).toEqual([{ hoja: 'Titulares', fila: 2, columna: 'calle', motivo: 'La calle no está en el catálogo.' }]);
    // Con la hoja Calles la calle es nueva (no "actualizada"): el ON CONFLICT usa el único parcial de las activas.
    const r = await subir('baja-calles.xlsx', await xlsx({ Calles: [['nombre', 'clave_corta'], ['Calle Retirada', 'RT2']], Titulares: tit }));
    expect([r.body.errores, r.body.porHoja.Calles, r.body.unidadesNuevas]).toEqual([[], { nuevas: 1, actualizadas: 0, sinCambios: 0, conError: 0 }, ['RT2-A-1']]);
    expect((await confirmar(r.body.id)).status).toBe(200);
    const activas = (await e.api('caja.norte').get(`${V}/calles`)).body.filter((c: { nombre: string }) => c.nombre === 'Calle Retirada');
    expect(activas).toEqual([{ id: expect.any(String), nombre: 'Calle Retirada', claveCorta: 'RT2', unidades: 1 }]);
    expect(activas[0].id).not.toBe(vieja.id);
    const unidad = (await e.api('caja.norte').get(`${V}/busqueda?q=${encodeURIComponent('retirada a 1')}`)).body.resultados.find((x: { tipo: string }) => x.tipo === 'unidad');
    expect(unidad.titulo).toBe('Unidad RT2-A-1');
  });

  it('AC-55 y AC-91: cada TAG con su pagado hasta y vigencia, ESTATUS contra el estado de Keyloop, SACAR y CANCELAR fijan el estado (spec 017: SACAR → cancelado con motivo sacado) y REVISIÓN se ignora', async () => {
    const r = await subir('est.xlsx', await xlsx({
      Titulares: [['clave_externa', 'tipo', 'nombre', 'celular', 'calle', 'edificio', 'interior', 'tenencia', 'REVISIÓN'], ['S-1', 'residente', 'Estatus Demo', '8710000301', 'Calle Uno', 'Torre B', '204', 'propietario', 'REVISAR']],
      Tags: [
        ['numero', 'titular', 'pagado_hasta', 'estatus', 'REVISIÓN'],
        ['30000001', 'S-1', '2026-12', 'OK', 'x'], // Keyloop: AVISAR (al 2026-12-05)
        ['30000002', 'S-1', '2026-10', 'OK', ''], // Keyloop: SUSPENDER... atraso 2 con gracia 1
        ['30000003', 'S-1', '2026-11', 'MOROSO', ''], // coincide
        ['30000004', 'S-1', '2026-07', 'SUSPENDER', ''], // coincide
        ['30000005', 'S-1', '2026-12', 'SACAR', ''],
        ['30000006', 'S-1', '2026-12', 'CANCELAR', ''],
        ['30000007', 'S-1', '', '', ''],
      ],
    }));
    expect(r.body.errores).toEqual([]);
    const por = Object.fromEntries(r.body.tags.map((t: { numero: string }) => [t.numero, t]));
    expect(por['30000001']).toMatchObject({ pagadoHasta: '2026-12', estadoKeyloop: 'AVISAR', estatusExcel: 'OK', diferencia: true });
    expect(por['30000002']).toMatchObject({ pagadoHasta: '2026-10', estadoKeyloop: 'SUSPENDER', diferencia: true });
    expect(por['30000003']).toMatchObject({ estadoKeyloop: 'MOROSO', diferencia: false });
    expect(por['30000004']).toMatchObject({ estadoKeyloop: 'SUSPENDER', diferencia: false });
    expect(por['30000005']).toMatchObject({ estadoAdmin: 'cancelado', diferencia: false });
    expect(por['30000006']).toMatchObject({ estadoAdmin: 'cancelado' });
    expect(por['30000007']).toMatchObject({ pagadoHasta: null, estadoKeyloop: 'SIN_PAGO', estatusExcel: null });
    expect(r.body.diferenciasEstatus.porTag).toBe(2);
    expect(r.body.diferenciasEstatus.totales.excel).toMatchObject({ OK: 2, MOROSO: 1, SUSPENDER: 1, SACAR: 1, CANCELAR: 1 });
    expect(r.body.diferenciasEstatus.totales.keyloop).toMatchObject({ AVISAR: 3, MOROSO: 1, SUSPENDER: 2, SIN_PAGO: 1 });

    expect((await confirmar(r.body.id)).status).toBe(200); // las diferencias no bloquean
    const f = await ficha((await buscarTag('30000001')).titularId);
    const t = Object.fromEntries(f.tags.map((x: { numero: string }) => [x.numero, x]));
    expect(t['30000001']).toMatchObject({ pagadoHasta: '2026-12', estadoCobranza: 'AVISAR', estadoAdmin: 'activo' }); // después de importar, el estado es el calculado
    expect(t['30000005']).toMatchObject({ estadoAdmin: 'cancelado', motivoEstado: 'sacado', noReactivable: null });
    expect(t['30000006']).toMatchObject({ estadoAdmin: 'cancelado', motivoEstado: null });
    expect(t['30000007']).toMatchObject({ estadoCobranza: 'SIN_PAGO', pagadoHasta: null });
    expect(f.ultimosTickets).toEqual([]);
  });

  it('el celular es opcional en visita y personal especial (vacío entra vacío; mal escrito, vacío con advertencia) y en proveedor y escolar entra el provisional con advertencia (003/REQ-15)', async () => {
    const hoja: Fila[] = [
      ['clave_externa', 'tipo', 'nombre', 'celular', 'calle', 'edificio', 'interior', 'tenencia', 'razon_social', 'alumno', 'nivel'],
      ['C-1', 'visita_programada', 'Visita Sin Celular', '', '', '', '', '', '', '', ''],
      ['C-2', 'personal_especial', 'Especial Sin Celular', '', '', '', '', '', '', '', ''],
      ['C-3', 'visita_programada', 'Visita Mal', '871', '', '', '', '', '', '', ''],
      ['C-4', 'proveedor', 'Proveedor Sin Celular', '', '', '', '', '', 'PSC SA', '', ''],
      ['C-5', 'escolar', 'Escolar Sin Celular', '', '', '', '', '', '', 'Alumno', 'primaria'],
    ];
    const r = await subir('celular.xlsx', await xlsx({ Titulares: hoja }));
    expect(r.body.errores).toEqual([]);
    expect(r.body.advertencias).toEqual([
      { hoja: 'Titulares', fila: 4, columna: 'celular', motivo: expect.stringContaining('871') },
      { hoja: 'Titulares', fila: 5, columna: 'celular', motivo: 'Teléfono: vacío. Se importa con teléfono provisional.' },
      { hoja: 'Titulares', fila: 6, columna: 'celular', motivo: 'Teléfono: vacío. Se importa con teléfono provisional.' },
    ]);
    expect(r.body.conteos).toMatchObject({ nuevas: 5, conError: 0, conAdvertencia: 3 });
  });

  it('AC-24: si el guardado falla a la mitad, no queda nada (se crean 0)', async () => {
    const servicio = e.app.get(ImportacionService);
    const tags: Fila[] = [['numero', 'titular'], ...Array.from({ length: 2500 }, (_, i) => [String(40000000 + i), 'R-1'])];
    const r = await subir('grande.xlsx', await xlsx({ Tags: tags }));
    expect(r.body.conteos.nuevas).toBe(2500);
    servicio.fallaSimuladaEnLote = 2; // lotes de 1,000: falla al guardar el segundo
    const falla = await confirmar(r.body.id);
    servicio.fallaSimuladaEnLote = null;
    expect(falla.status).toBe(500);
    expect(await buscarTag('40000000')).toBeUndefined();
    expect(await buscarTag('40002499')).toBeUndefined();
    expect((await e.api('admin.demo').get(`${V}/importaciones/${r.body.id}`)).body.estado).toBe('vista_previa'); // se puede reintentar
    const ok = await confirmar(r.body.id);
    expect(ok.status).toBe(200);
    expect((await buscarTag('40002499')).titulo).toBe('TAG 40002499');
  }, 60_000);

  it('el Excel convertido de INOVACCESS (ficticio) se previsualiza y se importa; las filas malas salen como error', async () => {
    const { plantilla } = await convertir(readFileSync(join(__dirname, 'fixtures', 'inovaccess-ficticio.xlsx')), { cicloFin: '2027-07' });
    const r = await subir('plantilla-innovaccess.xlsx', plantilla);
    expect(r.status).toBe(201);
    // "Sin Calle Demo" no tiene calle (y su TAG queda sin titular válido); el resto entra
    expect(r.body.errores.map((x: { hoja: string; columna: string }) => `${x.hoja}.${x.columna}`).sort()).toEqual(['Tags.titular', 'Titulares.calle']);
    expect(r.body.conteos.conError).toBe(2);
    expect(r.body.unidadesNuevas.sort()).toEqual(['DOS-12', 'DOS-13', 'DOS-14', 'DOS-30', 'DOS-31', 'UNO-LOCAL1']); // UNO-A-101 y UNO-B-204 ya existen en F1
    expect((await confirmar(r.body.id)).status).toBe(200);
    const maria = (await e.api('caja.norte').get(`${V}/busqueda?q=50000001`)).body.resultados[0];
    expect(maria).toMatchObject({ tipo: 'tag', titularNombre: 'María Ejemplo', domicilio: 'Calle Uno, B, 204' });
    const f = await ficha(maria.titularId);
    expect(f.tags.map((t: { numero: string; pagadoHasta: string }) => [t.numero, t.pagadoHasta])).toEqual([['50000001', '2026-08'], ['50000002', '2026-11']]);
    expect(f.vehiculos.map((v: { placas: string }) => v.placas)).toEqual(['ABC-123-A']);
  });
});
