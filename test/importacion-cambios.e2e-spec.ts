import { Logger } from '@nestjs/common';
import ExcelJS from 'exceljs';
import { Client } from 'pg';
import { escenarioHttp } from './arnes';

type Fila = (string | number)[];
const V = '/api/v1';
const COLUMNAS: Fila = ['clave_externa', 'tipo', 'nombre', 'celular', 'calle', 'edificio', 'interior', 'tenencia', 'razon_social', 'correo', 'escuela', 'puesto', 'alumno', 'nivel', 'dependencia_motivo', 'comentarios', 'con_factura'];

async function xlsx(hojas: Record<string, Fila[]>): Promise<Buffer> {
  const libro = new ExcelJS.Workbook();
  for (const [nombre, filas] of Object.entries(hojas)) {
    const ws = libro.addWorksheet(nombre);
    filas.forEach((f) => ws.addRow(f));
  }
  return Buffer.from(await libro.xlsx.writeBuffer());
}

/**
 * Spec 046: la vista previa dice a qué personas que ya existen les cambiarían los datos. Desde la 047, por el TAG solo se reconoce a la misma persona con el
 * nombre corregido; si es otra, se mueve el TAG (`importacion-mueve-tag`). Datos ficticios.
 */
describe('importar avisa los cambios a personas que ya existen (spec 046)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  let casa: Fila;
  let casaDeAna: string;
  let unidadDeAna: string;
  const logs: string[] = [];
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo']);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
    const [u] = (await db.query('SELECT u.id, c.nombre AS calle, u.edificio, u.interior FROM titulares t JOIN unidades u ON u.id = t.unidad_id JOIN calles c ON c.id = u.calle_id WHERE t.id = $1', [e.ids.titulares.ana])).rows;
    unidadDeAna = u.id;
    casaDeAna = `${u.calle}${u.edificio ? `, ${u.edificio}` : ''} ${u.interior}`;
    casa = [u.calle, u.edificio ?? '', u.interior, 'propietario'];
    for (const nivel of ['log', 'warn', 'error', 'debug'] as const) jest.spyOn(Logger.prototype, nivel).mockImplementation((...x: unknown[]) => void logs.push(x.map(String).join(' ')));
  });
  beforeEach(() => db.query("UPDATE titulares SET nombre = 'Ana Prueba', celular = '8710000091', razon_social = NULL, clave_externa = NULL, correo = NULL, tenencia = 'propietario', escuela = NULL, puesto = NULL, alumno = NULL, nivel = NULL, dependencia_motivo = NULL, comentarios = NULL, con_factura = false, estado = 'activo', unidad_id = $2 WHERE id = $1", [e.ids.titulares.ana, unidadDeAna]));
  afterAll(async () => {
    jest.restoreAllMocks();
    await db.end();
    await e.cerrar();
  });

  const previa = async (titulares: Fila[], tags: Fila[] = [], calles: Fila[] = []) => {
    const r = await e.api('admin.demo').enviarArchivo(`${V}/importaciones`, await xlsx({ ...(calles.length ? { Calles: [['nombre', 'clave_corta'], ...calles] } : {}), Titulares: [COLUMNAS, ...titulares], Tags: [['numero', 'titular'], ...tags] }), 'personas.xlsx');
    expect([r.status, r.body.codigo]).toEqual([201, undefined]);
    return r.body;
  };
  const deNombre = (r: { advertencias: { columna: string; motivo: string }[] }) => r.advertencias.filter((a) => a.columna === 'nombre');
  const ana = async () => (await db.query(
    `SELECT t.nombre, t.celular, t.razon_social AS "razonSocial", t.clave_externa AS "claveExterna", t.correo, t.tenencia, c.nombre || CASE WHEN u.edificio IS NULL THEN '' ELSE ', ' || u.edificio END || ' ' || u.interior AS casa
     FROM titulares t LEFT JOIN unidades u ON u.id = t.unidad_id LEFT JOIN calles c ON c.id = u.calle_id WHERE t.id = $1`, [e.ids.titulares.ana])).rows[0];

  it('una clave desconocida con el TAG de Ana: dice cómo se llamará, con sus datos de antes y después, y confirmar hace justo eso', async () => {
    const r = await previa([['X-9', 'residente', 'Ana Prueba Nueve', '8710000999', ...casa, 'Razón Nueve SA']], [['10000003', 'X-9']]);
    expect(r.errores).toEqual([]);
    expect(deNombre(r)).toEqual([{ hoja: 'Titulares', fila: 2, columna: 'nombre', motivo: 'El TAG 10000003 es de Ana Prueba. Al importar, esa persona pasará a llamarse Ana Prueba Nueve.' }]);
    const igual = { casa: casaDeAna, correo: null, tenencia: 'propietario' };
    expect(r.titularesQueCambian).toEqual({
      total: 1, otraPersona: 0,
      lista: [{
        titularId: e.ids.titulares.ana, fila: 2, reconocidoPor: 'tag', tag: '10000003', tagAjeno: null, otraPersona: false, enBaja: false, campos: ['nombre', 'celular', 'razonSocial', 'claveExterna'], otrosDatos: [], conserva: [],
        antes: { nombre: 'Ana Prueba', celular: '8710000091', razonSocial: null, claveExterna: null, ...igual }, despues: { nombre: 'Ana Prueba Nueve', celular: '8710000999', razonSocial: 'Razón Nueve SA', claveExterna: 'X-9', ...igual },
      }],
    });
    // Lo mismo al volver a abrirla, y la vista previa no cambió nada.
    expect((await e.api('admin.demo').get(`${V}/importaciones/${r.id}`)).body.titularesQueCambian).toEqual(r.titularesQueCambian);
    expect(await ana()).toEqual(r.titularesQueCambian.lista[0].antes);
    expect((await e.api('admin.demo').post(`${V}/importaciones/${r.id}/confirmar`)).status).toBe(200);
    expect(await ana()).toEqual(r.titularesQueCambian.lista[0].despues);
  });

  it('con otra casa en el archivo la advertencia lo dice, y se ven casa, correo, tenencia y qué otros datos cambian', async () => {
    const r = await previa(
      [['X-9', 'residente', 'Ana Prueba Nueve', '', 'Calle Mudanza', '', '15', 'inquilino', '', 'nueve@ejemplo.test', 'Escuela Nueve', 'docente', 'Alumno Nueve', 'primaria', 'Motivo nueve', 'Comentario nueve', 'si']], [['10000003', 'X-9']], [['Calle Mudanza', 'MUD']],
    );
    expect(deNombre(r).map((a) => a.motivo)).toEqual(['El TAG 10000003 es de Ana Prueba. Al importar, esa persona pasará a llamarse Ana Prueba Nueve y a vivir en Calle Mudanza 15.']);
    const [x] = r.titularesQueCambian.lista;
    expect(x).toMatchObject({
      campos: ['nombre', 'claveExterna', 'casa', 'correo', 'tenencia'], otrosDatos: ['conFactura', 'escuela', 'puesto', 'alumno', 'nivel', 'dependenciaMotivo', 'comentarios'],
      antes: { casa: casaDeAna, correo: null, tenencia: 'propietario' }, despues: { casa: 'Calle Mudanza 15', correo: 'nueve@ejemplo.test', tenencia: 'inquilino' },
    });
    // De los otros datos, solo el nombre del campo.
    expect(JSON.stringify(r.titularesQueCambian)).not.toMatch(/Escuela Nueve|Alumno Nueve|Motivo nueve|Comentario nueve/);
    expect((await e.api('admin.demo').post(`${V}/importaciones/${r.id}/confirmar`)).status).toBe(200);
    expect(await ana()).toEqual(x.despues);
    // Ya importado, el mismo archivo no cambia nada; y si solo cambia un «otro dato», la persona sale.
    const fila: Fila = ['X-9', 'residente', 'Ana Prueba Nueve', '', 'Calle Mudanza', '', '15', 'inquilino', '', '', '', '', '', '', '', ''];
    expect((await previa([fila], [['10000003', 'X-9']])).titularesQueCambian.total).toBe(0);
    const y = await previa([[...fila.slice(0, 15), 'Otro comentario']], [['10000003', 'X-9']]);
    expect([y.titularesQueCambian.total, y.titularesQueCambian.lista[0].campos, y.titularesQueCambian.lista[0].otrosDatos]).toEqual([1, [], ['comentarios']]);
  });

  it('todo lo que la confirmación escribe en una persona se anuncia: ninguna columna cambia en silencio', async () => {
    const fotoDe = async () => (await db.query('SELECT to_jsonb(t) AS t FROM titulares t WHERE id = $1', [e.ids.titulares.ana])).rows[0].t as Record<string, unknown>;
    const antes = await fotoDe();
    const r = await previa(
      [['X-9', 'residente', 'Ana Prueba Nueve', '8710000999', 'Calle Mudanza', '', '16', 'inquilino', 'Razón SA', 'nueve@ejemplo.test', 'Escuela', 'docente', 'Alumno', 'primaria', 'Motivo', 'Comentario', 'si']], [['10000003', 'X-9']], [['Calle Mudanza', 'MUD']],
    );
    await e.api('admin.demo').post(`${V}/importaciones/${r.id}/confirmar`);
    const despues = await fotoDe();
    const COLUMNA: Record<string, string> = { casa: 'unidad_id' };
    const anunciadas = [...r.titularesQueCambian.lista[0].campos, ...r.titularesQueCambian.lista[0].otrosDatos].map((c: string) => COLUMNA[c] ?? c.replace(/[A-Z]/g, (l) => `_${l.toLowerCase()}`));
    const cambiadas = Object.keys(antes).filter((k) => JSON.stringify(antes[k]) !== JSON.stringify(despues[k]) && !['busqueda', 'actualizado_en', 'actualizado_por'].includes(k));
    expect(cambiadas.sort()).toEqual(anunciadas.sort());
  });

  it('si tiene datos de facturación, la advertencia dice que los conserva, y se quedan con ella al confirmar', async () => {
    await db.query("INSERT INTO datos_fiscales (empresa_id, privada_id, titular_id, rfc, razon_social, regimen, cp, uso_cfdi, correo) SELECT empresa_id, privada_id, id, 'XAXX010101000', 'Ana Prueba', '612', '27000', 'G03', 'ana@ejemplo.test' FROM titulares WHERE id = $1", [e.ids.titulares.ana]);
    const r = await previa([['X-9', 'residente', 'Ana Prueba Nueve', '', ...casa]], [['10000003', 'X-9']]);
    expect(deNombre(r).map((a) => a.motivo)).toEqual(['El TAG 10000003 es de Ana Prueba. Al importar, esa persona pasará a llamarse Ana Prueba Nueve y conserva los datos de facturación de Ana Prueba.']);
    expect(r.titularesQueCambian.lista[0].conserva).toEqual(['datosFacturacion']);
    expect(JSON.stringify(r)).not.toMatch(/XAXX010101000|ana@ejemplo/);
    await e.api('admin.demo').post(`${V}/importaciones/${r.id}/confirmar`);
    expect((await db.query('SELECT rfc FROM datos_fiscales WHERE titular_id = $1 AND activo', [e.ids.titulares.ana])).rows).toEqual([{ rfc: 'XAXX010101000' }]);
    // Una vista previa guardada antes de que existiera el dato se sigue pudiendo abrir, sin él.
    await db.query("UPDATE importaciones SET resultado = resultado #- '{resumen,titularesQueCambian,lista,0,conserva}' WHERE id = $1", [r.id]);
    const vieja = await e.api('admin.demo').get(`${V}/importaciones/${r.id}`);
    expect([vieja.status, vieja.body.titularesQueCambian.total, 'conserva' in vieja.body.titularesQueCambian.lista[0]]).toEqual([200, 1, false]);
    // Un juego que ya no se usa no cuenta.
    await db.query('UPDATE datos_fiscales SET activo = false WHERE titular_id = $1', [e.ids.titulares.ana]);
    expect((await previa([['X-9', 'residente', 'Ana Prueba', '', ...casa]], [['10000003', 'X-9']])).titularesQueCambian.lista[0].conserva).toEqual([]);
  });

  it('una clave conocida con otro nombre y un TAG de otra persona: manda la clave, así que se avisa que le cambiará el nombre, y el TAG pasa a ella (spec 047)', async () => {
    const jose = e.ids.titulares.jose;
    await db.query("UPDATE titulares SET clave_externa = 'J-1', nombre = 'José Muestra' WHERE id = $1", [jose]);
    const r = await previa([['J-1', 'residente', 'Ana Prueba Nueve', '', ...casa]], [['10000003', 'J-1']]);
    expect([r.errores, r.tagsQueCambianDePersona]).toEqual([[], 1]);
    expect(r.advertencias.filter((a: { hoja: string }) => a.hoja === 'Tags').map((a: { motivo: string }) => a.motivo)).toEqual([expect.stringContaining('El TAG 10000003 pasa de Ana Prueba a Ana Prueba Nueve.')]);
    expect(deNombre(r).map((a) => a.motivo)).toEqual(['La clave J-1 es de José Muestra y el TAG 10000003 es de Ana Prueba. Al importar, José Muestra pasará a llamarse Ana Prueba Nueve.']);
    expect(r.titularesQueCambian).toMatchObject({ total: 1, otraPersona: 1, lista: [{ titularId: jose, reconocidoPor: 'clave', tag: null, tagAjeno: '10000003', otraPersona: true }] });
    // Con su mismo nombre no hay de qué avisar.
    expect(deNombre(await previa([['J-1', 'residente', 'JOSE MUESTRA', '', ...casa]], [['10000003', 'J-1']]))).toEqual([]);
    await db.query('UPDATE titulares SET clave_externa = NULL WHERE id = $1', [jose]);
  });

  it('si la persona está dada de baja, el aviso lo dice', async () => {
    await db.query("UPDATE titulares SET estado = 'baja' WHERE id = $1", [e.ids.titulares.ana]);
    const r = await previa([['X-9', 'residente', 'Ana Prueba Nueve', '', ...casa]], [['10000003', 'X-9']]);
    expect(deNombre(r).map((a) => a.motivo)).toEqual(['El TAG 10000003 es de Ana Prueba, que está dada de baja. Al importar, esa persona pasará a llamarse Ana Prueba Nueve.']);
    expect(r.titularesQueCambian.lista[0].enBaja).toBe(true);
  });

  it('mayúsculas, acentos y espacios no son otra persona: sale el cambio, sin advertencia', async () => {
    for (const nombre of ['ANA PRUEBA', 'Ána  Prueba', ' ana prueba ']) {
      const r = await previa([['X-9', 'residente', nombre, '', ...casa, '']], [['10000003', 'X-9']]);
      expect([nombre, deNombre(r)]).toEqual([nombre, []]);
      expect(r.titularesQueCambian).toMatchObject({ total: 1, otraPersona: 0, lista: [{ reconocidoPor: 'tag', otraPersona: false }] });
    }
  });

  it('por su clave también se ve lo que cambia; lo vacío del archivo no borra, y quien queda igual o es nuevo no sale', async () => {
    await db.query("UPDATE titulares SET clave_externa = 'A-1', razon_social = 'Ana SA' WHERE id = $1", [e.ids.titulares.ana]);
    const igual = await previa([['A-1', 'residente', 'Ana Prueba', '', ...casa, ''], ['N-1', 'residente', 'Persona Nueva', '8710000777', ...casa, '']]);
    expect([igual.titularesQueCambian, igual.titularesNuevos]).toEqual([{ total: 0, otraPersona: 0, lista: [] }, 1]);
    const r = await previa([['A-1', 'residente', 'Ana Prueba Gómez', '', ...casa, '']]);
    expect(deNombre(r)).toEqual([]); // el archivo dice con su clave que es ella
    const antes = { nombre: 'Ana Prueba', celular: '8710000091', razonSocial: 'Ana SA', claveExterna: 'A-1', casa: casaDeAna, correo: null, tenencia: 'propietario' };
    expect(r.titularesQueCambian).toEqual({
      total: 1, otraPersona: 0,
      lista: [{ titularId: e.ids.titulares.ana, fila: 2, reconocidoPor: 'clave', tag: null, tagAjeno: null, otraPersona: false, enBaja: false, campos: ['nombre'], otrosDatos: [], conserva: [], antes, despues: { ...antes, nombre: 'Ana Prueba Gómez' } }],
    });
  });

  it('el teléfono provisional nunca se muestra', async () => {
    await db.query("UPDATE titulares SET celular = '0000000000' WHERE id = $1", [e.ids.titulares.ana]);
    const r = await previa([['X-9', 'residente', 'Ana Prueba Nueve', '', ...casa, '']], [['10000003', 'X-9']]);
    expect(r.titularesQueCambian.lista[0]).toMatchObject({ antes: { celular: null }, despues: { celular: null }, campos: ['nombre', 'claveExterna'] });
    expect(JSON.stringify(r)).not.toContain('0000000000');
  });

  it('una fila con error no se importa: no sale como cambio', async () => {
    const r = await previa([['X-9', 'residente', 'Ana Prueba Nueve', '', 'Calle Que No Existe', '', '1', 'propietario', '']], [['10000003', 'X-9']]);
    expect([r.conteos.conError > 0, deNombre(r), r.titularesQueCambian.total]).toEqual([true, [], 0]);
  });

  it('si tiene documentos o firmas también lo dice; lo eliminado y lo que no se terminó no cuenta', async () => {
    const [ana, quien] = [e.ids.titulares.ana, e.ids.usuarios['admin.demo']];
    let n = 0;
    const documento = async (estado: string, origen: string) =>
      (await db.query(
        `INSERT INTO documentos_titular (empresa_id, privada_id, creado_por, titular_id, clase, estado, clave, huella, origen, bytes, activo_en, baja_en, baja_por, motivo_baja)
         SELECT empresa_id, privada_id, $2::uuid, id, $3, $4::text, $5, 'h', $6, CASE WHEN $4::text IN ('activo', 'eliminado') THEN 10 END, CASE WHEN $4::text IN ('activo', 'eliminado') THEN now() END,
           CASE WHEN $4::text = 'eliminado' THEN now() END, CASE WHEN $4::text = 'eliminado' THEN $2::uuid END, CASE WHEN $4::text = 'eliminado' THEN 'x' END FROM titulares WHERE id = $1 RETURNING id`,
        [ana, quien, origen === 'firma' ? 'reglamento' : 'ine', estado, `k-046-${++n}`, origen],
      )).rows[0].id as string;
    const conserva = async () => {
      const r = await previa([['X-9', 'residente', 'Ana Prueba Nueve', '', ...casa]], [['10000003', 'X-9']]);
      return [r.titularesQueCambian.lista[0].conserva, deNombre(r)[0].motivo.split('Ana Prueba Nueve')[1]];
    };
    await documento('eliminado', 'pdf');
    await documento('pendiente', 'pdf');
    await documento('pendiente', 'firma');
    expect(await conserva()).toEqual([[], '.']);
    const firmado = await documento('activo', 'firma');
    await db.query(
      `INSERT INTO firmas_titular (empresa_id, privada_id, creado_por, titular_id, clase, tipo_persona, version, huella_original, huella_texto, datos_privada, documento_id, medio, atendio_por, firmado_en, huella_firmado, trazo, impreso)
       SELECT empresa_id, privada_id, $2::uuid, id, 'reglamento', 'residente', '1', 'h', 'h', '{}', $3, 'caja', $2::uuid, now(), 'h', '{}', '{}' FROM titulares WHERE id = $1`, [ana, quien, firmado],
    );
    expect(await conserva()).toEqual([['firmas'], ' y conserva las firmas de Ana Prueba.']); // lo firmado no cuenta además como documento
    await documento('activo', 'pdf');
    await db.query('UPDATE datos_fiscales SET activo = true WHERE titular_id = $1', [ana]);
    expect(await conserva()).toEqual([['datosFacturacion', 'documentos', 'firmas'], ' y conserva los datos de facturación, los documentos y las firmas de Ana Prueba.']);
  });

  it('ni el log ni la bitácora llevan nombres ni teléfonos', async () => {
    const bitacora = JSON.stringify((await db.query("SELECT * FROM bitacora WHERE entidad = 'importacion'")).rows);
    expect(bitacora).toContain('vista_previa');
    for (const x of ['Ana Prueba', 'Ana Prueba Nueve', '8710000091', '8710000999']) expect([x, logs.join('\n').includes(x), bitacora.includes(x)]).toEqual([x, false, false]);
  });
});
