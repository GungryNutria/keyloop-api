import ExcelJS from 'exceljs';
import { Client } from 'pg';
import { esperarBloqueo, escenarioHttp } from './arnes';

const V = '/api/v1';
type Celda = string | number | null;
type Hojas = Record<string, Celda[][]>;
interface Previa {
  id: string; conteos: Record<string, number>; porHoja: Record<string, Record<string, number>>; errores: { hoja: string; fila: number; columna: string; motivo: string }[]; advertencias: { hoja: string; columna: string; motivo: string }[];
  noNormalizadas: { fila: number; direccion: string; motivo: string; nombre?: string }[]; noCoinciden: number; domicilios: Record<string, number>; unidadesNuevas: string[];
}

const TIT = ['clave_externa', 'tipo', 'nombre', 'celular', 'colonia', 'calle', 'edificio', 'interior', 'tenencia', 'domicilio_id'];
const TAGS = ['numero', 'titular', 'pagado_hasta'];
const DOM = ['colonia', 'calle', 'edificio', 'interior', 'dentro_fraccionamiento'];
const SIN_CAMBIOS = { coloniasNuevas: 0, callesNuevas: 0, callesActualizadas: 0, edificiosNuevos: 0, edificiosActualizados: 0, domiciliosNuevos: 0 };
const CASAS: Celda[][] = [
  ['Las Lomas', 'Calle Uno', 'Torre N', '1', 'Sí'], ['Las Lomas', 'Avenida Ficticia', 'Torre 31-2', '001', 'Sí'], ['Las Lomas', 'Avenida Ficticia', 'Torre 31-2', '2', ''],
  ['Los Pinos', 'Avenida Ficticia', 'Torre 31-2', '1', 'No'], ['Los Pinos', 'Avenida Ficticia', 'Torre 9', '5', 'No'], ['Los Pinos', 'Privada Olivo', '', '7', ''],
];

/** Spec 058 (E2): importar residentes por domicilio. Todo es inventado. */
describe('importación por domicilio (spec 058, E2)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  const admin = () => e.api('admin.demo');
  const filas = async (sql: string, p: unknown[] = []) => (await db.query(sql, p)).rows;
  const subir = async (hojas: Hojas): Promise<Previa> => {
    const libro = new ExcelJS.Workbook();
    for (const [nombre, datos] of Object.entries(hojas)) libro.addWorksheet(nombre).addRows(datos);
    const r = await admin().enviarArchivo(`${V}/importaciones`, Buffer.from(await libro.xlsx.writeBuffer()), 'domicilios.xlsx');
    expect([r.status, r.body.codigo]).toEqual([201, undefined]);
    return r.body;
  };
  const confirmar = async (id: string) => admin().post(`${V}/importaciones/${id}/confirmar`);
  const importar = async (hojas: Hojas): Promise<Previa> => {
    const p = await subir(hojas);
    const r = await confirmar(p.id);
    expect([r.status, r.body.codigo]).toEqual([200, undefined]);
    return p;
  };
  const bajar = async (ruta: string, u = 'admin.demo') =>
    e.api(u).get(`${V}/${ruta}`).buffer(true).parse((res, cb) => {
      const partes: Buffer[] = [];
      res.on('data', (x: Buffer) => partes.push(x)).on('end', () => cb(null, Buffer.concat(partes)));
    });
  const hojaDe = async (ruta: string, n = 0): Promise<ExcelJS.CellValue[][]> => {
    const libro = new ExcelJS.Workbook();
    const r = await bajar(ruta);
    expect(r.status).toBe(200);
    await libro.xlsx.load(r.body as never);
    return libro.worksheets[n].getSheetValues().slice(1).map((f) => Array.from(f as ExcelJS.CellValue[]).slice(1).map((x) => x ?? null));
  };
  const cargarCatalogo = () => importar({ Domicilios: [DOM, ...CASAS] });
  const casa = async (colonia: string, calle: string, interior: string): Promise<string> =>
    (await filas("SELECT u.id FROM unidades u JOIN calles c ON c.id = u.calle_id JOIN colonias o ON o.id = c.colonia_id WHERE u.estado = 'activa' AND o.nombre = $1 AND c.nombre = $2 AND u.interior = $3", [colonia, calle, interior]))[0].id;
  /** Lo que no debe cambiar si una fila se rechaza o la confirmación falla. */
  const foto = async () => {
    const res: Record<string, unknown> = {};
    for (const t of ['colonias', 'calles', 'edificios', 'unidades', 'titulares', 'vehiculos', 'tags', 'historial_pagos_importado']) res[t] = (await filas(`SELECT count(*)::int AS n, md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) AS h FROM ${t} x`))[0];
    return res;
  };
  const persona = (clave: string, d: Partial<Record<'colonia' | 'calle' | 'edificio' | 'interior' | 'id' | 'nombre' | 'tipo', string>>): Celda[] =>
    [clave, d.tipo ?? 'residente', d.nombre ?? `Persona ${clave}`, '', d.colonia ?? '', d.calle ?? '', d.edificio ?? '', d.interior ?? '', 'propietario', d.id ?? ''];

  beforeEach(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte']);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
  });
  afterEach(async () => {
    await db.end();
    await e.cerrar();
  });

  it('AC-15a: el catálogo crea los niveles, da su colonia a la calle que ya existía y, repetido, no cambia nada; la lista trae los ids', async () => {
    const antes = await filas('SELECT id, clave, calle_id, interior FROM unidades ORDER BY id');
    const p = await cargarCatalogo();
    expect(p.errores).toEqual([]);
    expect(p.domicilios).toEqual({ coloniasNuevas: 2, callesNuevas: 3, callesActualizadas: 1, edificiosNuevos: 4, edificiosActualizados: 0, domiciliosNuevos: 6 });
    // Ningún domicilio de antes cambia, ni su id ni su clave.
    expect(await filas('SELECT id, clave, calle_id, interior FROM unidades WHERE id = ANY ($1::uuid[]) ORDER BY id', [antes.map((x) => x.id)])).toEqual(antes);
    expect(await filas("SELECT o.nombre AS colonia, c.nombre, c.clave_corta FROM calles c JOIN colonias o ON o.id = c.colonia_id ORDER BY 1, 2")).toEqual([
      { colonia: 'Las Lomas', nombre: 'Avenida Ficticia', clave_corta: 'AVENIDAFIC' }, { colonia: 'Las Lomas', nombre: 'Calle Uno', clave_corta: 'UNO' },
      { colonia: 'Los Pinos', nombre: 'Avenida Ficticia', clave_corta: 'AVENIDAFI2' }, { colonia: 'Los Pinos', nombre: 'Privada Olivo', clave_corta: 'PRIVADAOLI' },
    ]);
    const dentro = await filas("SELECT e.nombre, e.dentro_fraccionamiento AS d FROM edificios e JOIN calles c ON c.id = e.calle_id WHERE c.nombre = 'Avenida Ficticia' ORDER BY 1, 2");
    expect(dentro).toEqual([{ nombre: 'Torre 31-2', d: false }, { nombre: 'Torre 31-2', d: true }, { nombre: 'Torre 9', d: false }]);

    const lista = await hojaDe('domicilios/catalogo.xlsx');
    expect(lista[0]).toEqual(['colonia', 'calle', 'edificio', 'departamento', 'domicilio_id', 'colonia_id', 'calle_id', 'edificio_id']);
    const [{ n }] = await filas("SELECT count(*)::int AS n FROM unidades WHERE estado = 'activa' AND privada_id = $1", [e.ids.privadas.norte]);
    expect(lista).toHaveLength(n + 1);
    const cero = lista.find((x) => x[3] === '001') as string[];
    expect(cero.slice(0, 5)).toEqual(['Las Lomas', 'Avenida Ficticia', 'Torre 31-2', '001', await casa('Las Lomas', 'Avenida Ficticia', '001')]);
    expect((await hojaDe('domicilios/catalogo.xlsx', 1)).slice(1, 3)).toEqual([['privada', 'Demo Norte'], ['fecha', expect.stringMatching(/^\d{4}-\d\d-\d\d$/)]]);
    for (const u of ['caja.norte', 'super.norte']) for (const ruta of ['domicilios/catalogo.xlsx', `importaciones/${p.id}/no-coinciden.xlsx`]) expect([u, ruta, (await e.api(u).get(`${V}/${ruta}`)).status]).toEqual([u, ruta, 403]);

    const foto1 = await foto();
    // Escrito de otra forma, y con los encabezados de la lista que se descarga: es lo mismo.
    const otra = await importar({ Domicilios: [['Colonia', 'Calle', 'Edificio', 'Departamento', 'Dentro'], ...CASAS.map((f) => [`  ${String(f[0]).toUpperCase()}`, f[1], String(f[2]).replace('Torre', 'edificio'), f[3], f[4]])] });
    expect([otra.domicilios, otra.conteos]).toMatchObject([SIN_CAMBIOS, { nuevas: 0, actualizadas: 0, sinCambios: 6, conError: 0 }]);
    expect(await foto()).toEqual(foto1);
    // «Dentro» sí se puede corregir después; vacío no lo borra.
    const corrige = await importar({ Domicilios: [DOM, ['Los Pinos', 'Avenida Ficticia', 'Torre 9', '5', 'Sí'], ['Las Lomas', 'Avenida Ficticia', 'Torre 31-2', '2', '']] });
    expect(corrige.domicilios).toEqual({ ...SIN_CAMBIOS, edificiosActualizados: 1 });
    expect(await filas("SELECT dentro_fraccionamiento AS d FROM edificios WHERE nombre LIKE 'Torre 9' OR (nombre = 'Torre 31-2' AND calle_id = $1)", [(await filas("SELECT id FROM calles WHERE clave_corta = 'AVENIDAFIC'"))[0].id])).toEqual([{ d: true }, { d: true }]);
  });

  it('catálogo: lo ambiguo, lo repetido y lo dado de baja se reporta y no se toca', async () => {
    const calleUno = (await filas("SELECT id FROM calles WHERE nombre = 'Calle Uno' AND privada_id = $1", [e.ids.privadas.norte]))[0].id;
    const r = await importar({ Domicilios: [DOM,
      ['Las Lomas', 'Calle Uno', 'Torre N', '1', ''], ['Los Pinos', 'Calle Uno', 'Torre N', '1', ''], // ya existe sin colonia y viene en dos
      ['Las Lomas', 'Paseo Nuevo', 'A', '1', 'Sí'], ['Las Lomas', 'Paseo Nuevo', 'Torre A', '2', 'No'], // el edificio, Sí y No
      ['Las Lomas', 'Paseo Nuevo', 'B', '1', ''], ['las lomas', 'paseo nuevo', 'torre b', '01', ''], // repetido
      ['', 'Sin Colonia', 'B', '1', ''], ['Las Lomas', '', 'B', '1', ''], ['Las Lomas', 'Paseo Nuevo', 'B', '', ''], ['Las Lomas', 'Paseo Nuevo', 'B', '3', 'tal vez'],
    ] });
    expect(r.errores.map((x) => [x.fila, x.columna])).toEqual([[2, 'colonia'], [3, 'colonia'], [4, 'dentro_fraccionamiento'], [5, 'dentro_fraccionamiento'], [7, 'interior'], [8, 'colonia'], [9, 'calle'], [10, 'interior'], [11, 'dentro_fraccionamiento']]);
    expect(r.domicilios).toEqual({ coloniasNuevas: 1, callesNuevas: 1, callesActualizadas: 0, edificiosNuevos: 1, edificiosActualizados: 0, domiciliosNuevos: 1 });
    expect((await filas('SELECT colonia_id FROM calles WHERE id = $1', [calleUno]))[0].colonia_id).toBeNull();
    await db.query("UPDATE unidades SET estado = 'baja' WHERE clave = 'PASEONUEVO-B-1'");
    const baja = await subir({ Domicilios: [DOM, ['Las Lomas', 'Paseo Nuevo', 'B', '1', '']] });
    expect(baja.errores.map((x) => x.motivo)).toEqual(['El domicilio está dado de baja: el archivo no lo reactiva.']);
    await db.query("UPDATE calles SET estado = 'baja' WHERE nombre = 'Paseo Nuevo'");
    const otra = await subir({ Domicilios: [DOM, ['Las Lomas', 'Paseo Nuevo', 'B', '1', '']] });
    expect([otra.errores, otra.advertencias.map((x) => x.columna), otra.unidadesNuevas]).toEqual([[], ['calle'], ['PASEONUEV2-B-1']]);
  });

  it('AC-15b: por domicilio_id liga esa casa sin crear nada; si no sirve o no coincide con sus textos, no entra ni con sus vehículos y TAGs', async () => {
    await cargarCatalogo();
    const [buena, segunda, enBaja, conCeros] = [await casa('Las Lomas', 'Avenida Ficticia', '2'), await casa('Los Pinos', 'Avenida Ficticia', '1'), await casa('Los Pinos', 'Privada Olivo', '7'), await casa('Las Lomas', 'Avenida Ficticia', '001')];
    await db.query("UPDATE unidades SET estado = 'baja' WHERE id = $1", [enBaja]);
    const [{ id: ajena }] = await filas(`WITH c AS (INSERT INTO calles (empresa_id, privada_id, nombre, nombre_norm, clave_corta) SELECT empresa_id, id, 'Ajena', 'ajena', 'AJE' FROM privadas WHERE id = $1 RETURNING *)
      INSERT INTO unidades (empresa_id, privada_id, calle_id, interior, clave, busqueda) SELECT empresa_id, privada_id, id, '1', 'AJE-1', 'ajena 1' FROM c RETURNING id`, [e.ids.privadas.sur]);
    const antes = await foto();
    const nada = '3f0c1f2e-0000-4000-8000-000000000001';
    const malas: [string, Parameters<typeof persona>[1], string, RegExp][] = [
      ['M-1', { id: nada }, 'domicilio_id', /no existe en esta privada/], ['M-2', { id: ajena }, 'domicilio_id', /no existe en esta privada/], ['M-3', { id: 'casa 7' }, 'domicilio_id', /no es válido/],
      ['M-4', { id: enBaja }, 'domicilio_id', /dado de baja/], ['M-5', { id: buena, colonia: 'Los Pinos' }, 'colonia', /No coincide/], ['M-6', { id: buena, calle: 'Calle Uno' }, 'calle', /No coincide/],
      ['M-7', { id: buena, edificio: 'Torre 9' }, 'edificio', /No coincide/], ['M-8', { id: buena, interior: '3' }, 'interior', /No coincide/], ['M-9', { id: nada, tipo: 'visita_programada' }, 'domicilio_id', /no existe/],
    ];
    const hojas: Hojas = {
      Titulares: [TIT, persona('B-1', { id: buena }), persona('B-2', { id: segunda.toUpperCase(), colonia: 'los pinos', calle: 'AVENIDA FICTICIA', edificio: '31-2', interior: 'depto 01' }), persona('B-3', { id: conCeros, interior: '1' }), ...malas.map(([c, d]) => persona(c, d))],
      Vehiculos: [['titular', 'marca_modelo', 'placas'], ['B-1', 'Auto Demo', 'AAA-1'], ['M-1', 'Auto Demo', 'MMM-1']],
      Tags: [TAGS, ['20000001', 'B-1', '2026-11'], ...malas.map(([c], i) => [`2000010${i}`, c, '2026-11'])],
    };
    const p = await subir(hojas);
    expect(p.unidadesNuevas).toEqual([]);
    const deTitulares = p.errores.filter((x) => x.hoja === 'Titulares');
    expect(deTitulares.map((x) => x.columna)).toEqual(malas.map((x) => x[2]));
    deTitulares.forEach((x, i) => expect(x.motivo).toMatch(malas[i][3]));
    expect(deTitulares[0].motivo).toBe(deTitulares[1].motivo);
    expect(p.errores.filter((x) => x.hoja !== 'Titulares').map((x) => x.motivo)).toEqual(Array(malas.length + 1).fill('Su titular no entró: revisa su domicilio.'));
    expect((await confirmar(p.id)).status).toBe(200);
    expect(await filas("SELECT clave_externa AS c, unidad_id AS u FROM titulares WHERE clave_externa ~ '^[BM]-[0-9]$' ORDER BY 1")).toEqual([{ c: 'B-1', u: buena }, { c: 'B-2', u: segunda }, { c: 'B-3', u: conCeros }]);
    expect(await filas("SELECT numero FROM tags WHERE numero LIKE '200000%' OR numero LIKE '200001%'")).toEqual([{ numero: '20000001' }]);
    const despues = await foto();
    for (const t of ['colonias', 'calles', 'edificios', 'unidades']) expect(despues[t]).toEqual(antes[t]);
    // Otra vez el mismo archivo: nada nuevo ni duplicado.
    const otra = await importar(hojas);
    expect(otra.conteos).toMatchObject({ nuevas: 0, actualizadas: 0, conError: p.conteos.conError });
    expect(await foto()).toEqual(despues);
  });

  it('AC-12: por texto, en una privada con colonias, es exacto y único: nunca crea la casa', async () => {
    await cargarCatalogo();
    await db.query("UPDATE unidades SET estado = 'baja' WHERE id = $1", [await casa('Los Pinos', 'Privada Olivo', '7')]);
    const antes = await foto();
    const av = { calle: 'Avenida Ficticia' };
    const casos: [Parameters<typeof persona>[1], string | null][] = [
      [{ ...av, colonia: 'Las Lomas', edificio: 'Torre 31-2', interior: '1' }, null], [{ ...av, edificio: '9', interior: '5' }, null], // sin colonia, pero es única
      [{ ...av, edificio: '31-2', interior: '1' }, 'colonia'], // hay dos
      [{ ...av, colonia: 'Inventada', edificio: '9', interior: '5' }, 'colonia'], [{ calle: 'Otra Calle', edificio: '9', interior: '5' }, 'calle'], [{ colonia: 'Los Pinos', calle: 'Calle Uno', edificio: 'N', interior: '1' }, 'calle'],
      [{ ...av, edificio: '99', interior: '5' }, 'edificio'], [{ ...av, interior: '5' }, 'edificio'], [{ ...av, edificio: '9', interior: '6' }, 'interior'], [{ calle: 'Privada Olivo', interior: '7' }, 'interior'], [{}, 'calle'],
    ];
    const p = await importar({ Titulares: [TIT, ...casos.map(([d], i) => persona(`T-${i}`, d)), persona('T-SIN', { tipo: 'visita_programada' })] });
    expect(p.errores.map((x) => [x.fila, x.columna])).toEqual(casos.flatMap(([, c], i) => (c ? [[i + 2, c]] : [])));
    expect([p.noCoinciden, p.unidadesNuevas]).toEqual([9, []]);
    expect((await filas("SELECT clave_externa AS c, unidad_id IS NOT NULL AS u FROM titulares WHERE clave_externa LIKE 'T-%' ORDER BY 1"))).toEqual([{ c: 'T-0', u: true }, { c: 'T-1', u: true }, { c: 'T-SIN', u: false }]);
    expect((await foto()).unidades).toEqual(antes.unidades);
  });

  it('AC-15c y AC-15e: a quien ya existía no le cambia nada, y la lista trae cada fila una vez, como texto', async () => {
    await cargarCatalogo();
    const buena = await casa('Las Lomas', 'Avenida Ficticia', '2');
    await importar({ Titulares: [TIT, persona('P-1', { id: buena })], Vehiculos: [['titular', 'marca_modelo', 'placas'], ['P-1', 'Auto Demo', 'PPP-1']], Tags: [TAGS, ['20000011', 'P-1', '2026-10']], Historial: [['tag', 'mes', 'meses_pagados'], ['20000011', '2025-01', 1]] });
    const antes = await foto();
    const p = await subir({
      Titulares: [TIT, persona('P-1', { calle: 'Avenida Ficticia', colonia: 'Las Lomas', edificio: '31-2', interior: '999', nombre: '=HYPERLINK("http://x","Otra")' }), persona('P-2', { calle: '+Calle', interior: '@1', nombre: 'Persona Dos' })],
      Vehiculos: [['titular', 'marca_modelo', 'placas'], ['P-1', 'Otro Auto', 'PPP-2']],
      Tags: [TAGS, ['20000011', 'P-1', '2027-01'], ['20000012', 'P-1', '2027-01'], ['20000013', 'P-2', '2027-01']],
      Historial: [['tag', 'mes', 'meses_pagados'], ['20000011', '2025-01', 5], ['20000012', '2025-01', 1]],
    });
    // El nombre sale en la vista previa; no se guarda en el resumen ni sale al consultarla.
    expect(p.noNormalizadas.map((x) => [x.fila, x.nombre])).toEqual([[2, '=HYPERLINK("http://x","Otra")'], [3, 'Persona Dos']]);
    const sinNombre = p.noNormalizadas.map(({ fila, direccion, motivo }) => ({ fila, direccion, motivo }));
    const consulta = async () => (await admin().get(`${V}/importaciones/${p.id}`)).body;
    expect((await consulta()).noNormalizadas).toEqual(sinNombre);
    expect((await filas("SELECT resultado #> '{resumen,noNormalizadas}' AS n FROM importaciones WHERE id = $1", [p.id]))[0].n).toEqual(sinNombre);
    expect((await confirmar(p.id)).status).toBe(200);
    expect(await foto()).toEqual(antes);
    const lista = await hojaDe(`importaciones/${p.id}/no-coinciden.xlsx`);
    expect(lista).toEqual([
      ['fila', 'clave', 'nombre', 'domicilio', 'domicilio_id', 'motivo', 'tags_fuera'],
      ['2', 'P-1', '=HYPERLINK("http://x","Otra")', 'Las Lomas / Avenida Ficticia / 31-2 / 999', null, 'El departamento o casa no está en el catálogo.', '20000011, 20000012'],
      ['3', 'P-2', 'Persona Dos', '+Calle / @1', null, 'La calle no está en el catálogo.', '20000013'],
    ]);
    // De otra privada no se ve, y una importación anterior no tiene lista.
    await db.query("UPDATE importaciones SET resultado = resultado - 'noCoinciden' WHERE id = $1", [p.id]);
    expect((await consulta()).noNormalizadas).toEqual(sinNombre);
    expect((await admin().get(`${V}/importaciones/${p.id}/no-coinciden.xlsx`)).status).toBe(404);
    await db.query('UPDATE importaciones SET privada_id = $2 WHERE id = $1', [p.id, e.ids.privadas.sur]);
    expect((await admin().get(`${V}/importaciones/${p.id}/no-coinciden.xlsx`)).status).toBe(404);
  });

  it('AC-13 y AC-15d: renombrar el edificio entre la vista previa y la confirmación no afecta; dar de baja la casa, 409 y nada guardado', async () => {
    await cargarCatalogo();
    const [una, dos] = [await casa('Las Lomas', 'Avenida Ficticia', '2'), await casa('Los Pinos', 'Avenida Ficticia', '5')];
    const p = await subir({ Titulares: [TIT, persona('R-1', { id: una })] });
    await db.query("UPDATE edificios SET nombre = 'Magnolia', nombre_norm = 'magnolia' WHERE id = (SELECT edificio_id FROM unidades WHERE id = $1)", [una]);
    await db.query("UPDATE unidades SET edificio = 'Magnolia', clave = 'AVENIDAFIC-MAGNOLIA-2' WHERE id = $1", [una]);
    expect((await confirmar(p.id)).status).toBe(200);
    expect(await filas("SELECT unidad_id FROM titulares WHERE clave_externa = 'R-1'")).toEqual([{ unidad_id: una }]);

    const otra = await subir({ Domicilios: [DOM, ['Los Pinos', 'Calle Extra', 'Z', '1', '']], Titulares: [TIT, persona('R-2', { id: una }), persona('R-3', { id: dos })], Tags: [TAGS, ['20000021', 'R-2', '2026-11']] });
    await db.query("UPDATE unidades SET estado = 'baja' WHERE id = $1", [dos]);
    const antes = await foto();
    const r = await confirmar(otra.id);
    expect([r.status, r.body.codigo]).toEqual([409, 'DOMICILIO_CAMBIO']);
    expect(await foto()).toEqual(antes);
    // Y si la baja va en curso, la confirmación la espera.
    await db.query("UPDATE unidades SET estado = 'activa' WHERE id = $1", [dos]);
    const tx = new Client({ connectionString: e.base.urlAdmin });
    await tx.connect();
    try {
      await tx.query('BEGIN');
      await tx.query("UPDATE unidades SET estado = 'baja' WHERE id = $1", [dos]);
      const pendiente = confirmar(otra.id).then((x) => x);
      await esperarBloqueo(db);
      await tx.query('COMMIT');
      expect((await pendiente).status).toBe(409);
    } finally {
      await tx.end();
    }
    expect((await filas("SELECT count(*)::int AS n FROM titulares WHERE clave_externa IN ('R-2', 'R-3')"))[0].n).toBe(0);
  });

  it('AC-14: una vista previa de la versión anterior se confirma, con casa nueva y con casa que ya existía', async () => {
    const p = await subir({ Calles: [['nombre', 'clave_corta'], ['Calle Extra', 'EXT']], Titulares: [TIT, persona('V-1', { calle: 'Calle Extra', edificio: 'Z', interior: '1' }), persona('V-2', { calle: 'Calle Uno', edificio: 'B', interior: '204' })] });
    await db.query(
      `UPDATE importaciones SET resultado = (resultado - 'noCoinciden') #- '{plan,colonias}' #- '{plan,edificios}'
         || jsonb_build_object('plan', (resultado -> 'plan') - 'colonias' - 'edificios' || jsonb_build_object(
           'calles', (SELECT jsonb_agg(x - 'colonia' - 'id') FROM jsonb_array_elements(resultado #> '{plan,calles}') x),
           'unidades', (SELECT jsonb_agg(x - 'colonia') FROM jsonb_array_elements(resultado #> '{plan,unidades}') x),
           'titulares', (SELECT jsonb_agg(x - 'unidadId') FROM jsonb_array_elements(resultado #> '{plan,titulares}') x))) WHERE id = $1`, [p.id]);
    expect((await confirmar(p.id)).status).toBe(200);
    expect(await filas("SELECT t.clave_externa AS c, u.clave FROM titulares t JOIN unidades u ON u.id = t.unidad_id WHERE t.clave_externa LIKE 'V-%' ORDER BY 1")).toEqual([{ c: 'V-1', clave: 'EXT-Z-1' }, { c: 'V-2', clave: 'UNO-B-204' }]);
  });

  it('clave corta en la hoja Calles: con casas no se cambia, ni en la vista previa ni si se agregaron después; sin casas sí', async () => {
    const [{ id: uno }] = await filas("SELECT id FROM calles WHERE clave_corta = 'UNO' AND privada_id = $1", [e.ids.privadas.norte]);
    await db.query("UPDATE privadas SET modalidad_cobro = 'por_unidad' WHERE id = $1", [e.ids.privadas.norte]);
    const antes = await foto();
    const hojas = { Calles: [['nombre', 'clave_corta'], ['Calle Uno', 'NVA']], Titulares: [TIT, persona('C-1', { calle: 'Calle Uno', edificio: 'B', interior: '204' })] };
    const p = await subir(hojas);
    expect([p.errores, p.porHoja.Calles, p.unidadesNuevas]).toEqual([
      [{ hoja: 'Calles', fila: 2, columna: 'clave_corta', motivo: 'La calle tiene 2 casas con la clave corta UNO: no se puede cambiar. Escribe UNO.' }], { nuevas: 0, actualizadas: 0, sinCambios: 0, conError: 1 }, [],
    ]);
    expect(await foto()).toEqual(antes);
    // Lo demás del archivo entra, y a la casa que ya estaba.
    expect((await confirmar(p.id)).status).toBe(200);
    expect(await filas("SELECT u.clave, u.calle_id FROM titulares t JOIN unidades u ON u.id = t.unidad_id WHERE t.clave_externa = 'C-1'")).toEqual([{ clave: 'UNO-B-204', calle_id: uno }]);

    // Sin casas sí se puede; si entre la vista previa y confirmar alguien agrega una, no se guarda nada.
    const vacia = (await admin().post(`${V}/calles`, { nombre: 'Calle Vacía', claveCorta: 'VAC' })).body.id;
    const corta = async () => (await filas('SELECT clave_corta FROM calles WHERE id = $1', [vacia]))[0].clave_corta;
    await importar({ Calles: [['nombre', 'clave_corta'], ['Calle Vacía', 'VA2']] });
    expect(await corta()).toBe('VA2');
    const [tarde, nueva] = [await subir({ Calles: [['nombre', 'clave_corta'], ['Calle Vacía', 'VA3']] }), await subir({ Calles: [['nombre', 'clave_corta'], ['Calle Reciente', 'RE1']] })];
    await admin().post(`${V}/unidades`, { calleId: vacia, interior: '1' });
    const reciente = (await admin().post(`${V}/calles`, { nombre: 'Calle Reciente', claveCorta: 'RE9' })).body.id;
    await admin().post(`${V}/unidades`, { calleId: reciente, interior: '1' });
    const antes2 = await foto();
    for (const x of [tarde, nueva]) expect((await confirmar(x.id)).body.codigo).toBe('DOMICILIO_CAMBIO');
    expect(await foto()).toEqual(antes2);
  });

  it('AC-10 y colonias en Calles: sin colonias crea la casa como siempre; la misma calle cabe en dos colonias', async () => {
    const p = await importar({ Titulares: [TIT, persona('L-1', { calle: 'Calle Uno', edificio: 'Torre Q', interior: '08' })], Tags: [TAGS, ['20000031', 'L-1', '2026-11']] });
    expect([p.errores, p.unidadesNuevas, p.noCoinciden]).toEqual([[], ['UNO-Q-8'], 0]);
    // La persona ya existe y su calle no: como hasta hoy, sus TAGs sí entran en una privada sin colonias.
    const previa = await subir({ Titulares: [TIT, persona('L-1', { calle: 'No Existe', interior: '1' })], Tags: [TAGS, ['20000031', 'L-1', '2026-12']] });
    expect([previa.errores.map((x) => x.hoja), previa.conteos.actualizadas, previa.noCoinciden]).toEqual([['Titulares'], 1, 1]);
    const hoja = [['nombre', 'clave_corta', 'colonia'], ['Paseo Doble', 'PD1', 'Las Lomas'], ['Paseo Doble', 'PD2', 'Los Pinos']];
    expect((await importar({ Calles: hoja })).conteos).toMatchObject({ nuevas: 2, conError: 0 });
    expect((await importar({ Calles: hoja })).conteos).toMatchObject({ nuevas: 0, actualizadas: 0, sinCambios: 2 });
    expect((await subir({ Calles: [['nombre', 'clave_corta'], ['Paseo Doble', 'PD1']] })).errores.map((x) => x.motivo)).toEqual(['Hay más de una calle con ese nombre: escribe la colonia.']);
    expect(await filas("SELECT o.nombre, c.clave_corta FROM calles c JOIN colonias o ON o.id = c.colonia_id WHERE c.nombre = 'Paseo Doble' ORDER BY 1")).toEqual([{ nombre: 'Las Lomas', clave_corta: 'PD1' }, { nombre: 'Los Pinos', clave_corta: 'PD2' }]);
  });

  it.each(['las importaciones', 'la caja'])('dos confirmaciones del mismo catálogo y una caja que agrega lo mismo, primero %s: un solo domicilio de cada uno', async (primero) => {
    const [a, b] = [await subir({ Domicilios: [DOM, ...CASAS] }), await subir({ Domicilios: [DOM, ...CASAS] })];
    const pedir = {
      a: () => confirmar(a.id).then((x) => x), b: () => confirmar(b.id).then((x) => x),
      caja: () => e.api('caja.norte').post(`${V}/unidades`, { colonia: 'Los Pinos', calle: 'Avenida Ficticia', edificio: 'Torre 9', interior: '5' }).then((x) => x),
    };
    // Las tres esperan el mismo candado, que Postgres da en orden de llegada: el cruce es de verdad y siempre el mismo.
    const tx = new Client({ connectionString: e.base.urlAdmin });
    await tx.connect();
    await tx.query('BEGIN');
    await tx.query("SELECT pg_advisory_xact_lock(hashtext('domicilios:' || $1::text))", [e.ids.privadas.norte]);
    const r: Record<string, ReturnType<typeof pedir.a>> = {};
    for (const [n, k] of (primero === 'la caja' ? ['caja', 'a', 'b'] as const : ['a', 'b', 'caja'] as const).entries()) {
      r[k] = pedir[k]();
      await esperarBloqueo(db, n + 1);
    }
    await tx.query('COMMIT');
    await tx.end();
    const ver = async (k: string) => { const x = await r[k]; return [x.status, x.body.codigo]; };
    if (primero === 'la caja') {
      // La caja se quedó con la clave corta que la vista previa le daba a otra calle: no se guarda nada y hay que volver a subir.
      expect([await ver('caja'), await ver('a'), await ver('b')]).toEqual([[201, undefined], [409, 'DOMICILIO_CAMBIO'], [409, 'DOMICILIO_CAMBIO']]);
      expect(await filas('SELECT nombre_norm FROM colonias')).toEqual([{ nombre_norm: 'los pinos' }]);
      await importar({ Domicilios: [DOM, ...CASAS] });
    } else expect([await ver('a'), await ver('b'), await ver('caja')]).toEqual([[200, undefined], [409, 'IMPORTACION_DESACTUALIZADA'], [409, 'UNIDAD_DUPLICADA']]);
    const repetidas = await filas(`SELECT c.colonia_id, c.nombre_norm, u.edificio_id, u.interior, count(*) FROM unidades u JOIN calles c ON c.id = u.calle_id WHERE u.estado = 'activa' GROUP BY 1, 2, 3, 4 HAVING count(*) > 1`);
    expect(repetidas).toEqual([]);
    expect(await filas("SELECT nombre_norm, count(*)::int AS n FROM colonias GROUP BY 1 ORDER BY 1")).toEqual([{ nombre_norm: 'las lomas', n: 1 }, { nombre_norm: 'los pinos', n: 1 }]);
    expect((await subir({ Domicilios: [DOM, ...CASAS] })).domicilios).toEqual(SIN_CAMBIOS);
  });

  it('AC-11 y volumen: 5,177 domicilios y 6,000 titulares por id, todo o nada y repetible', async () => {
    const casas: Celda[][] = Array.from({ length: 5177 }, (_, i) => {
      const edificio = i % 180;
      const calle = edificio % 14;
      return [calle < 7 ? 'Colonia Uno' : 'Colonia Dos', `Vialidad ${calle === 13 ? 0 : calle}`, `Torre ${edificio}`, String(100 + Math.floor(i / 180)), edificio % 2 ? 'Sí' : 'No'];
    });
    const p = await importar({ Domicilios: [DOM, ...casas] });
    expect([p.conteos.conError, p.domicilios]).toEqual([0, { coloniasNuevas: 2, callesNuevas: 14, callesActualizadas: 0, edificiosNuevos: 180, edificiosActualizados: 0, domiciliosNuevos: 5177 }]);
    const segunda = await importar({ Domicilios: [DOM, ...casas] });
    expect(segunda.domicilios).toEqual(SIN_CAMBIOS);
    const lista = (await hojaDe('domicilios/catalogo.xlsx')).slice(1).filter((x) => x[0]) as string[][];
    expect(lista).toHaveLength(5177);
    const hojas: Hojas = {
      Titulares: [TIT, ...Array.from({ length: 6000 }, (_, i) => { const x = lista[i % 5177]; return persona(`Z-${i}`, { id: x[4], colonia: x[0], calle: x[1], edificio: x[2], interior: x[3] }); })],
      Tags: [TAGS, ...Array.from({ length: 6000 }, (_, i) => [String(30000000 + i), `Z-${i}`, '2026-11'])],
    };
    const t0 = Date.now();
    const r = await subir(hojas);
    const t1 = Date.now();
    expect([r.conteos.nuevas, r.conteos.conError, r.unidadesNuevas]).toEqual([12000, 0, []]);
    expect((await confirmar(r.id)).status).toBe(200);
    if (process.env.TEST_LOG) process.stderr.write(`6,000 titulares por id: vista previa ${t1 - t0} ms, confirmar ${Date.now() - t1} ms\n`);
    expect((await filas("SELECT count(*)::int AS n FROM titulares t JOIN unidades u ON u.id = t.unidad_id AND u.estado = 'activa' WHERE t.clave_externa LIKE 'Z-%'"))[0].n).toBe(6000);
    expect((await subir(hojas)).conteos).toMatchObject({ nuevas: 0, actualizadas: 0, conError: 0 });
  }, 180000);
});
