import ExcelJS from 'exceljs';
import { Client } from 'pg';
import { conDesde, escenarioHttp, esperarBloqueo } from './arnes';

const V = '/api/v1';
type Conteos = Record<'nuevas' | 'actualizadas' | 'sinCambios' | 'conError' | 'conservados', number>;
interface Previa { id: string; conteos: Conteos; tags: { numero: string; accion: string }[] }

/** Confirmar una vista previa que ya no corresponde a lo guardado (SCRUM-90): recargar y volver a subir, o dos personas con el mismo archivo. Todo es inventado. */
describe('dos vistas previas del mismo archivo', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  const admin = () => e.api('admin.demo');
  const N = 10;
  const libro = async (hojas: Record<string, (string | number)[][]>) => {
    const l = new ExcelJS.Workbook();
    for (const [nombre, filas] of Object.entries(hojas)) l.addWorksheet(nombre).addRows(filas);
    return Buffer.from(await l.xlsx.writeBuffer());
  };
  /** Las seis hojas, para que la importación escriba en todas sus tablas. Un vehículo de cada tres no trae placas. */
  const completo = () => {
    const i = Array.from({ length: N }, (_, x) => x + 1);
    return libro({
      Domicilios: [['colonia', 'calle', 'edificio', 'interior', 'dentro_fraccionamiento'], ...i.map((x) => ['Las Lomas', 'Avenida Ficticia', 'Torre A', String(x), 'Sí'])],
      Titulares: [['clave_externa', 'tipo', 'nombre', 'celular', 'colonia', 'calle', 'edificio', 'interior', 'tenencia'], ...i.map((x) => [`N-${x}`, 'residente', `Persona Nueva ${x}`, `871000${1000 + x}`, 'Las Lomas', 'Avenida Ficticia', 'Torre A', String(x), 'propietario'])],
      Vehiculos: [['titular', 'marca_modelo', 'placas'], ...i.map((x) => [`N-${x}`, 'Auto Demo', x % 3 ? `NVA${100 + x}` : ''])],
      Tags: [['numero', 'titular', 'placas', 'pagado_hasta'], ...i.map((x) => [String(83000000 + x), `N-${x}`, x % 3 ? `NVA${100 + x}` : '', '2026-10'])],
      Historial: [['tag', 'mes', 'meses_pagados'], ...i.map((x) => [String(83000000 + x), '2025-05', 1])],
    });
  };
  const subir = async (archivo: Buffer, nombre = 'personas.xlsx'): Promise<Previa> => {
    const r = await admin().enviarArchivo(`${V}/importaciones`, archivo, nombre);
    expect([r.status, r.body.codigo, r.body.errores]).toEqual([201, undefined, []]);
    return r.body;
  };
  const confirmar = (id: string) => admin().post(`${V}/importaciones/${id}/confirmar`).then((r) => r);
  /** Todas las tablas de la base, salvo las de la sesión. */
  const foto = async () => {
    const res: Record<string, string> = {};
    const tablas = (await db.query("SELECT table_name AS t FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name NOT IN ('sesiones', 'intentos_acceso')")).rows;
    for (const { t } of tablas) res[t] = (await db.query(`SELECT count(*) || ':' || md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) AS h FROM "${t}" x`)).rows[0].h;
    return res;
  };
  const cuantos = async () =>
    (await db.query(`SELECT (SELECT count(*)::int FROM titulares WHERE clave_externa LIKE 'N-%') AS titulares, (SELECT count(*)::int FROM vehiculos v JOIN titulares t ON t.id = v.titular_id WHERE t.clave_externa LIKE 'N-%') AS vehiculos,
      (SELECT count(*)::int FROM tags WHERE numero LIKE '830000%') AS tags, (SELECT count(*)::int FROM inventario_tags WHERE numero LIKE '830000%') AS plasticos, (SELECT count(*)::int FROM historial_pagos_importado) AS historial,
      (SELECT count(*)::int FROM colonias) AS colonias, (SELECT count(*)::int FROM calles WHERE nombre = 'Avenida Ficticia') AS calles, (SELECT count(*)::int FROM edificios WHERE nombre = 'Torre A' AND colonia.id IS NOT NULL) AS edificios,
      (SELECT count(*)::int FROM unidades u JOIN calles c ON c.id = u.calle_id WHERE c.nombre = 'Avenida Ficticia') AS casas FROM (SELECT id FROM colonias LIMIT 1) colonia`)).rows[0];
  const UNA_VEZ = { titulares: N, vehiculos: N, tags: N, plasticos: N, historial: N, colonias: 1, calles: 1, edificios: 1, casas: N };

  beforeEach(async () => {
    e = await escenarioHttp(['admin.demo', 'caja.norte', 'super.norte']);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
    await db.query('DELETE FROM historial_pagos_importado');
  });
  afterEach(async () => {
    await db.end();
    await e.cerrar();
  });

  it('una tras otra: la segunda es 409 y no cambia ninguna tabla; al volver a subir, todo sale sin cambios', async () => {
    const archivo = await completo();
    const [a, b] = [await subir(archivo, 'uno.xlsx'), await subir(archivo, 'dos.xlsx')];
    expect((await confirmar(a.id)).status).toBe(200);
    expect(await cuantos()).toEqual(UNA_VEZ);
    const antes = await foto();
    const r = await confirmar(b.id);
    expect([r.status, r.body]).toEqual([409, {
      codigo: 'IMPORTACION_DESACTUALIZADA', mensaje: 'Después de esta vista previa se guardó otra importación: no se guardó nada. Vuelve a subir el archivo para ver qué cambiaría ahora.',
      detalles: { importacionId: a.id, archivoNombre: 'uno.xlsx', confirmadaEn: expect.stringMatching(/Z$/) },
    }]);
    expect(await foto()).toEqual(antes);

    const c = await subir(archivo);
    expect(c.conteos).toMatchObject({ nuevas: 0, actualizadas: 0, sinCambios: 4 * N, conservados: 0 });
    const hecha = await confirmar(c.id);
    expect([hecha.status, hecha.body.conteos.conservados, hecha.body.omitidos]).toEqual([200, 0, []]);
    expect(await cuantos()).toEqual(UNA_VEZ);
  });

  it('a la vez: una entra completa y la otra es 409', async () => {
    const archivo = await completo();
    const [a, b] = [await subir(archivo), await subir(archivo)];
    // Las dos esperan el mismo candado antes de leer: el cruce es de verdad.
    const tx = new Client({ connectionString: e.base.urlAdmin });
    await tx.connect();
    await tx.query('BEGIN');
    await tx.query("SELECT pg_advisory_xact_lock(hashtext('domicilios:' || $1::text))", [e.ids.privadas.norte]);
    const los2 = Promise.all([confirmar(a.id), confirmar(b.id)]);
    await esperarBloqueo(db, 2);
    await tx.query('COMMIT');
    await tx.end();
    const r = await los2;
    expect(r.map((x) => [x.status, x.body.codigo]).sort()).toEqual([[200, undefined], [409, 'IMPORTACION_DESACTUALIZADA']]);
    expect(await cuantos()).toEqual(UNA_VEZ);
    expect((await db.query('SELECT estado, count(*)::int AS n FROM importaciones GROUP BY 1 ORDER BY 1')).rows).toEqual([{ estado: 'confirmada', n: 1 }, { estado: 'vista_previa', n: 1 }]);
    expect((await db.query("SELECT count(*)::int AS n FROM bitacora WHERE entidad = 'importacion' AND accion = 'confirmar'")).rows[0].n).toBe(1);
  });

  it('una vista previa guardada antes de este cambio se decide por las fechas; la de otra privada no estorba', async () => {
    const archivo = await completo();
    const [a, b] = [await subir(archivo), await subir(archivo)];
    await db.query("UPDATE importaciones SET resultado = resultado - 'confirmadasAntes'");
    await db.query("INSERT INTO importaciones (empresa_id, privada_id, archivo_nombre, archivo_sha256, estado, creada_por, confirmada_en) SELECT empresa_id, id, 'sur.xlsx', 'x', 'confirmada', $2, now() + interval '1 hour' FROM privadas WHERE id = $1", [e.ids.privadas.sur, e.ids.usuarios['admin.demo']]);
    expect((await confirmar(a.id)).status).toBe(200);
    expect((await confirmar(b.id)).body.codigo).toBe('IMPORTACION_DESACTUALIZADA');
    expect(await cuantos()).toEqual(UNA_VEZ);
  });

  it('un vehículo que la caja registró después de la vista previa no se duplica: se completa o queda igual, y se cuenta así', async () => {
    const { ana } = e.ids.titulares;
    const [casa] = (await db.query('SELECT c.nombre AS calle, u.edificio, u.interior FROM titulares t JOIN unidades u ON u.id = t.unidad_id JOIN calles c ON c.id = u.calle_id WHERE t.id = $1', [ana])).rows;
    await db.query("UPDATE titulares SET clave_externa = 'K-ANA' WHERE id = $1", [ana]);
    const suyos = async () => (await db.query('SELECT marca_modelo AS marca, placas FROM vehiculos WHERE titular_id = $1 ORDER BY placas NULLS LAST, marca_modelo', [ana])).rows;
    await db.query('UPDATE tags SET vehiculo_id = NULL WHERE titular_id = $1', [ana]);
    await db.query('DELETE FROM vehiculos WHERE titular_id = $1', [ana]);
    const v = await subir(await libro({
      Titulares: [['clave_externa', 'tipo', 'nombre', 'celular', 'calle', 'edificio', 'interior', 'tenencia'], ['K-ANA', 'residente', 'Ana Prueba', '', casa.calle, casa.edificio ?? '', casa.interior, 'propietario']],
      Vehiculos: [['titular', 'marca_modelo', 'placas'], ['K-ANA', 'Auto Rojo', 'ANA1111'], ['K-ANA', 'Auto Azul', 'ANA2222'], ['K-ANA', 'Moto', ''], ['K-ANA', 'Moto', '']],
    }));
    for (const d of [{ marcaModelo: 'Auto Rojo', placas: 'ANA1111' }, { marcaModelo: 'Auto Azul' }, { marcaModelo: 'Moto' }]) expect((await e.api('caja.norte').post(`${V}/titulares/${ana}/vehiculos`, d)).status).toBeLessThan(300);
    const r = await confirmar(v.id);
    expect([r.status, r.body.codigo]).toEqual([200, undefined]);
    expect(await suyos()).toEqual([{ marca: 'Auto Rojo', placas: 'ANA1111' }, { marca: 'Auto Azul', placas: 'ANA2222' }, { marca: 'Moto', placas: null }, { marca: 'Moto', placas: null }]);
    expect(r.body.conteos).toMatchObject({ nuevas: v.conteos.nuevas - 3, actualizadas: v.conteos.actualizadas + 1, sinCambios: v.conteos.sinCambios + 2, conservados: 0 });
  });

  it('«se conservaron porque tienen cobros» cuenta solo los TAGs con un cobro vigente', async () => {
    const { maria } = e.ids.titulares;
    const [casa] = (await db.query('SELECT c.nombre AS calle, u.edificio, u.interior FROM titulares t JOIN unidades u ON u.id = t.unidad_id JOIN calles c ON c.id = u.calle_id WHERE t.id = $1', [maria])).rows;
    await db.query("UPDATE titulares SET clave_externa = 'K-MARIA' WHERE id = $1", [maria]);
    const archivo = await libro({
      Titulares: [['clave_externa', 'tipo', 'nombre', 'celular', 'calle', 'edificio', 'interior', 'tenencia'], ['K-MARIA', 'residente', 'María Ejemplo', '', casa.calle, casa.edificio ?? '', casa.interior, 'propietario']],
      Tags: [['numero', 'titular', 'pagado_hasta'], ['10000001', 'K-MARIA', '2028-01'], ['10000420', 'K-MARIA', '2026-10']],
    });
    const v = await subir(archivo);
    const caja = e.api('caja.norte');
    const ticket = await caja.post(`${V}/tickets`, await conDesde(caja, { titularId: maria, metodo: 'efectivo', totalEsperadoCentavos: 9000, renglones: [{ tagId: e.ids.tags['norte:10000001'], esquema: 'mensual', meses: 1 }] })).set('Idempotency-Key', 'dos-previas');
    expect([ticket.status, ticket.body.codigo]).toEqual([201, undefined]);
    expect((await e.api('super.norte').post(`${V}/inventario/tags/10000420/estado`, { accion: 'bloquear', motivo: 'perdido' })).status).toBe(200);
    const r = await confirmar(v.id);
    expect([r.status, r.body.conteos.conservados, r.body.omitidos.length]).toEqual([200, 1, 1]);
    expect((await e.api('super.norte').post(`${V}/inventario/tags/10000420/estado`, { accion: 'desbloquear' })).status).toBe(200);
    const otra = await subir(archivo);
    expect([otra.conteos.conservados, otra.tags.find((t) => t.numero === '10000001')?.accion]).toEqual([1, 'conservado']);
  });
});
