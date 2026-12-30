import ExcelJS from 'exceljs';
import { Client } from 'pg';
import { derivarUnidad } from '../src/core/unidad';
import { conContexto } from '../src/db/contexto';
import { impresoDe } from '../src/modulos/firmas/persona';
import { clienteResidenteWeb, conDesde, crearDs, escenarioHttp, escenarioResidente, esperarBloqueo, textoPdf } from './arnes';

const V = '/api/v1';

/** Spec 058 (E1): domicilios de cuatro niveles. Todos los nombres son inventados. */
describe('domicilios (spec 058, E1)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  let calleUno: string;
  const caja = () => e.api('caja.norte');
  const admin = () => e.api('admin.demo');
  const agregar = (d: object, u = 'caja.norte') => e.api(u).post(`${V}/unidades`, d);
  const filas = async (sql: string, p: unknown[] = []) => (await db.query(sql, p)).rows;
  const cuantos = async () => (await filas('SELECT (SELECT count(*) FROM colonias)::int AS colonias, (SELECT count(*) FROM calles)::int AS calles, (SELECT count(*) FROM edificios)::int AS edificios, (SELECT count(*) FROM unidades)::int AS unidades'))[0];
  const calles = async (consulta = '?detalle=true') => (await caja().get(`${V}/calles${consulta}`)).body as { id: string; nombre: string; claveCorta: string; unidades: number; edificios: number; coloniaId: string | null; colonia: string | null }[];
  const buscar = async (q: string) => (await caja().get(`${V}/busqueda?q=${encodeURIComponent(q)}`)).body.resultados as { tipo: string; id: string; titulo: string; domicilio: string | null }[];

  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte', 'caja.sur']);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
    calleUno = (await calles(''))[0].id;
  });
  afterEach(async () => {
    // Lo derivado nunca se separa de sus relaciones, sin importar por dónde se escribió.
    const malas = (await filas(`SELECT u.clave, u.busqueda, u.interior, u.edificio, e.nombre AS edificio_real, c.nombre, c.clave_corta
      FROM unidades u JOIN calles c ON c.id = u.calle_id LEFT JOIN edificios e ON e.id = u.edificio_id`)).filter((u) => {
      const d = derivarUnidad({ nombre: u.nombre, claveCorta: u.clave_corta }, u.edificio_real, u.interior);
      return d.clave !== u.clave || d.busqueda !== u.busqueda || (u.edificio === null) !== (u.edificio_real === null);
    });
    expect(malas).toEqual([]);
  });
  afterAll(async () => {
    await db.end();
    await e.cerrar();
  });

  it('la caja agrega de una vez colonia, calle, edificio y casa; después las elige de las listas', async () => {
    const r = await agregar({ colonia: 'Las Lomas', calle: 'Prol. Jacaranda', edificio: 'Torre Álamo', interior: 'Depto 0204' });
    expect([r.status, r.body.clave]).toEqual([201, 'PROLJACARA-ALAMO-204']);
    const [colonia] = (await caja().get(`${V}/colonias`)).body;
    expect(colonia).toEqual({ id: expect.any(String), nombre: 'Las Lomas', calles: 1 });
    const [calle] = await calles(`?coloniaId=${colonia.id}`);
    expect(calle).toEqual({ id: expect.any(String), nombre: 'Prol. Jacaranda', claveCorta: 'PROLJACARA', unidades: 1, edificios: 1, coloniaId: colonia.id, colonia: 'Las Lomas' });
    const { body } = await caja().get(`${V}/calles/${calle.id}/edificios`);
    expect(body).toEqual({ edificios: [{ id: expect.any(String), nombre: 'Torre Álamo', dentroFraccionamiento: null, unidades: 1 }], sinEdificio: 0 });
    const edificioId = body.edificios[0].id;
    // Elegido de las listas, y con nombres escritos de otra forma: se usan los que ya existen.
    expect((await agregar({ coloniaId: colonia.id, calleId: calle.id, edificioId, interior: '10' })).status).toBe(201);
    expect((await agregar({ colonia: ' las  LOMAS', calle: 'prol. jacaranda', edificio: 'alamo', interior: '9' })).body.clave).toBe('PROLJACARA-ALAMO-9');
    expect((await caja().get(`${V}/calles/${calle.id}/unidades?edificioId=${edificioId}`)).body.map((u: object) => ({ ...u, id: 0 }))).toEqual(
      [['9', '9'], ['10', '10'], ['Depto 0204', '204']].map(([interior, n]) => ({ id: 0, interior, clave: `PROLJACARA-ALAMO-${n}`, conResidentes: false })),
    );
    expect((await filas("SELECT entidad, accion FROM bitacora WHERE entidad IN ('colonia', 'edificio') OR (entidad = 'calle' AND entidad_id = $1) ORDER BY id", [calle.id]))).toEqual(['colonia', 'calle', 'edificio'].map((entidad) => ({ entidad, accion: 'crear' })));
  });

  it('la misma calle en otra colonia es otra calle con otra clave corta; en una privada con colonias, una calle nueva pide la suya', async () => {
    const r = await agregar({ colonia: 'Los Pinos', calle: 'Prol. Jacaranda', edificio: 'Torre Álamo', interior: '204' });
    expect([r.status, r.body.clave]).toEqual([201, 'PROLJACAR2-ALAMO-204']);
    const sin = await agregar({ calle: 'Calle Sin Colonia', interior: '1' });
    expect([sin.status, sin.body.campos[0].campo]).toEqual([400, 'coloniaId']);
    expect((await calles('')).filter((c) => c.nombre === 'Prol. Jacaranda').map((c) => Object.keys(c))).toEqual(Array(2).fill(['id', 'nombre', 'claveCorta', 'unidades'])); // sin `detalle`, como antes
  });

  it('calle y casa sin edificio solo en una calle nueva o sin edificios; todo o nada', async () => {
    const r = await agregar({ colonia: 'Las Lomas', calle: 'Privada Olivo', interior: '7' });
    expect([r.status, r.body.clave]).toEqual([201, 'PRIVADAOLI-7']);
    const olivo = (await calles()).find((c) => c.nombre === 'Privada Olivo') as { id: string };
    expect((await agregar({ calleId: olivo.id, interior: '8' })).status).toBe(201);
    expect((await caja().get(`${V}/calles/${olivo.id}/edificios`)).body).toEqual({ edificios: [], sinEdificio: 2 });
    expect((await caja().get(`${V}/calles/${olivo.id}/unidades`)).body.map((u: { interior: string }) => u.interior)).toEqual(['7', '8']);
    const antes = await cuantos();
    const obligatorio = await agregar({ calleId: calleUno, interior: '8' });
    expect([obligatorio.status, obligatorio.body.campos[0].campo]).toEqual([400, 'edificio']);
    // Falla en el último nivel: tampoco quedan los de arriba.
    expect((await agregar({ colonia: 'Colonia Fantasma', calle: 'Calle Fantasma', edificio: 'X', interior: ' ' })).status).toBe(400);
    expect((await agregar({ colonia: 'Colonia Fantasma', calleId: calleUno, edificio: 'X', interior: '1' })).status).toBe(404); // esa calle no es de esa colonia
    for (const d of [{ calleId: calleUno, calle: 'Otra' }, { calleId: calleUno, edificioId: calleUno, edificio: 'A' }, { calleId: calleUno, coloniaId: calleUno, colonia: 'A' }, {}]) expect([d, (await agregar({ ...d, interior: '1' })).status]).toEqual([d, 400]);
    expect(await cuantos()).toEqual(antes);
  });

  it('AC-2c: una casa en baja se reactiva con su mismo id, la más reciente, y toma el edificio elegido', async () => {
    const vieja = (await agregar({ calleId: calleUno, edificio: 'Torre R', interior: '1' })).body.id;
    await db.query("UPDATE unidades SET estado = 'baja', actualizado_en = now() - interval '1 day' WHERE id = $1", [vieja]);
    const [reciente] = await filas("INSERT INTO unidades (empresa_id, privada_id, calle_id, edificio, interior, clave, busqueda, estado) SELECT empresa_id, privada_id, calle_id, edificio, interior, clave, busqueda, 'baja' FROM unidades WHERE id = $1 RETURNING id", [vieja]);
    const r = await agregar({ calleId: calleUno, edificio: 'R', interior: '01' });
    expect([r.status, r.body]).toEqual([201, { id: reciente.id, clave: 'UNO-R-1' }]);
    const repetida = await agregar({ calleId: calleUno, edificio: 'R', interior: '1' });
    expect([repetida.status, repetida.body.detalles.existente.id]).toEqual([409, reciente.id]);
    expect((await filas('SELECT estado FROM unidades WHERE id = $1', [vieja]))[0].estado).toBe('baja');
  });

  describe('AC-6: dos cajas a la vez', () => {
    it('agregan la misma colonia, calle, edificio y casa: una fila de cada una, un 201 y un 409 con el mismo id', async () => {
      const antes = await cuantos();
      const nuevo = { colonia: 'Colonia Doble', calle: 'Calle Doble', edificio: 'Torre D', interior: '1' };
      const r = await Promise.all(['caja.norte', 'super.norte', 'admin.demo', 'caja.norte'].map((u) => agregar(nuevo, u)));
      expect(r.map((x) => x.status).sort()).toEqual([201, 409, 409, 409]);
      const id = r.find((x) => x.status === 201)?.body.id;
      for (const x of r.filter((y) => y.status === 409)) expect([x.body.codigo, x.body.detalles.existente.id]).toEqual(['UNIDAD_DUPLICADA', id]);
      expect(await cuantos()).toEqual({ colonias: antes.colonias + 1, calles: antes.calles + 1, edificios: antes.edificios + 1, unidades: antes.unidades + 1 });
    });

    it('dos calles nuevas que darían la misma clave corta no la comparten', async () => {
      const r = await Promise.all(['Colonia C', 'Colonia D'].map((colonia) => agregar({ colonia, calle: 'Calle Gemela', edificio: 'A', interior: '1' })));
      expect([r.map((x) => x.status), r.map((x) => x.body.clave).sort()]).toEqual([[201, 201], ['CALLEGEME2-A-1', 'CALLEGEMEL-A-1']]);
    });

    it('contra quien no toma el candado (importación, API anterior) espera y usa lo que ya quedó', async () => {
      const tx = new Client({ connectionString: e.base.urlAdmin });
      await tx.connect();
      try {
        await tx.query('BEGIN');
        const [u] = (await tx.query("INSERT INTO unidades (empresa_id, privada_id, calle_id, edificio, interior, clave, busqueda) SELECT empresa_id, privada_id, id, 'Torre W', '1', 'UNO-W-1', 'calle uno w 1' FROM calles WHERE id = $1 RETURNING id", [calleUno])).rows;
        const pendiente = agregar({ calleId: calleUno, edificio: 'w', interior: '1' }).then((x) => x);
        await esperarBloqueo(db);
        await tx.query('COMMIT');
        const r = await pendiente;
        expect([r.status, r.body.detalles.existente.id]).toEqual([409, u.id]);
        expect((await filas("SELECT count(*)::int AS n FROM edificios WHERE calle_id = $1 AND nombre_norm = 'w'", [calleUno]))[0].n).toBe(1);
      } finally {
        await tx.end();
      }
    });
  });

  it('AC-7: agregan los tres roles; editar o dar de baja una calle, solo el administrador; de otra privada, 404', async () => {
    for (const u of ['caja.norte', 'super.norte', 'admin.demo']) expect([u, (await agregar({ calleId: calleUno, edificio: 'Torre S', interior: u }, u)).status]).toEqual([u, 201]);
    for (const u of ['caja.norte', 'super.norte']) {
      expect((await e.api(u).patch(`${V}/calles/${calleUno}`, { nombre: 'X' })).status).toBe(403);
      expect((await e.api(u).post(`${V}/calles/${calleUno}/baja`)).status).toBe(403);
    }
    const [colonia] = (await caja().get(`${V}/colonias`)).body;
    const [edificio] = (await caja().get(`${V}/calles/${calleUno}/edificios`)).body.edificios;
    const [olivo] = (await calles()).filter((c) => c.nombre === 'Privada Olivo');
    const sur = e.api('caja.sur');
    expect((await sur.get(`${V}/colonias`)).body).toEqual([]);
    for (const ruta of [`calles?coloniaId=${colonia.id}`, `calles/${calleUno}/edificios`, `calles/${calleUno}/unidades`]) expect([ruta, (await sur.get(`${V}/${ruta}`)).status]).toEqual([ruta, 404]);
    for (const d of [{ calleId: calleUno, edificio: 'A' }, { coloniaId: colonia.id, calle: 'Nueva' }]) expect((await agregar({ ...d, interior: '1' }, 'caja.sur')).status).toBe(404);
    // Un edificio que no es de esa calle.
    expect((await agregar({ calleId: olivo.id, edificioId: edificio.id, interior: '1' })).status).toBe(404);
    expect((await caja().get(`${V}/calles/${olivo.id}/unidades?edificioId=${edificio.id}`)).status).toBe(404);
    // Sin sesión del panel no hay catálogo.
    for (const ruta of ['colonias', 'calles', `calles/${calleUno}/edificios`, `calles/${calleUno}/unidades`]) expect([ruta, (await clienteResidenteWeb(e.app).get(`${V}/${ruta}`)).status]).toEqual([ruta, 401]);
  });

  it('PATCH /unidades: elige otro edificio de la lista, y al cambiar solo de calle conserva el nombre del edificio', async () => {
    const id = (await agregar({ calleId: calleUno, edificio: 'Torre P', interior: '1' })).body.id;
    const { edificios } = (await caja().get(`${V}/calles/${calleUno}/edificios`)).body as { edificios: { id: string; nombre: string }[] };
    const editar = (d: object) => e.api('super.norte').patch(`${V}/unidades/${id}`, d);
    expect((await editar({ edificioId: edificios.find((x) => x.nombre === 'Torre S')?.id })).body).toEqual({ id, clave: 'UNO-S-1' });
    const otra = (await admin().post(`${V}/calles`, { nombre: 'Calle Destino', claveCorta: 'DES' })).body.id;
    expect((await editar({ calleId: otra })).body.clave).toBe('DES-S-1');
    expect((await caja().get(`${V}/unidades/${id}`)).body).toMatchObject({ calle: 'Calle Destino', edificio: 'Torre S' });
    expect((await editar({ edificioId: edificios[0].id })).status).toBe(404);
  });

  it('AC-5: renombrar un edificio cambia ficha, búsqueda, PDF, firma y aviso de la importación aunque `unidades.edificio` conserve el texto viejo', async () => {
    const { maria } = e.ids.titulares;
    const [u] = await filas('SELECT id, edificio_id, edificio FROM unidades WHERE id = (SELECT unidad_id FROM titulares WHERE id = $1)', [maria]);
    const ticket = await caja().post(`${V}/tickets`, await conDesde(caja(), {
      titularId: maria, metodo: 'efectivo', totalEsperadoCentavos: 36000,
      renglones: [{ tagId: e.ids.tags['norte:10000001'], esquema: 'mensual', meses: 1 }, { tagId: e.ids.tags['norte:10000002'], esquema: 'mensual', meses: 3 }],
    })).set('Idempotency-Key', 'dom-1');
    expect(ticket.status).toBe(201);
    await db.query('ALTER TABLE unidades DISABLE TRIGGER unidades_edificio_liga');
    await db.query("UPDATE unidades SET edificio = 'TEXTO VIEJO' WHERE id = $1", [u.id]);
    await db.query("UPDATE edificios SET nombre = 'Magnolia' WHERE id = $1", [u.edificio_id]);
    const ds = crearDs(e.base.urlApp, 1);
    await ds.initialize();
    try {
      expect((await caja().get(`${V}/unidades/${u.id}`)).body.edificio).toBe('Magnolia');
      expect((await buscar('10000001'))[0].domicilio).toBe('Calle Uno, Magnolia, 101');
      const pdf = await caja().get(`${V}/tickets/${ticket.body.id}/pdf`).buffer(true).parse((res, cb) => {
        const partes: Buffer[] = [];
        res.on('data', (x: Buffer) => partes.push(x)).on('end', () => cb(null, Buffer.concat(partes)));
      });
      const texto = textoPdf(pdf.body as Buffer);
      expect([texto.includes('Magnolia'), texto.includes('VIEJO')]).toEqual([true, false]);
      const { norte } = e.ids.privadas;
      const impreso = await conContexto(ds, { empresaId: e.ids.empresas.innovaccess, privadas: [norte], privadaId: norte, rol: 'cajero' }, (m) => impresoDe(m, { privadaId: norte, nombre: 'María', unidadId: u.id }));
      expect(impreso.domicilio).toBe('Calle Uno, edificio Magnolia, int. 101, Demo Norte');
    } finally {
      await ds.destroy();
      await db.query("UPDATE edificios SET nombre = 'A' WHERE id = $1", [u.edificio_id]);
      await db.query('UPDATE unidades SET edificio = $2 WHERE id = $1', [u.id, u.edificio]);
      await db.query('ALTER TABLE unidades ENABLE TRIGGER unidades_edificio_liga');
    }
  });

  it('la importación de hoy no elige entre dos calles iguales y conserva la colonia de la que actualiza', async () => {
    const importar = async (hojas: Record<string, string[][]>) => {
      const libro = new ExcelJS.Workbook();
      for (const [nombre, datos] of Object.entries(hojas)) libro.addWorksheet(nombre).addRows(datos);
      return admin().enviarArchivo(`${V}/importaciones`, Buffer.from(await libro.xlsx.writeBuffer()), 'domicilios.xlsx');
    };
    const titular = (clave: string, calle: string, celular: string) => [clave, 'residente', `Persona ${clave}`, celular, calle, 'Torre N', '1', 'propietario'];
    const TIT = ['clave_externa', 'tipo', 'nombre', 'celular', 'calle', 'edificio', 'interior', 'tenencia'];
    const antes = await cuantos();
    const r = await importar({
      Calles: [['nombre', 'clave_corta'], ['Privada Olivo', 'PRIVADAOLI'], ['Prol. Jacaranda', 'PJ']],
      Titulares: [TIT, titular('D-1', 'Privada Olivo', '8710000911'), titular('D-2', 'Prol. Jacaranda', '8710000912')],
    });
    expect(r.body.errores.map((x: { hoja: string; fila: number; columna: string }) => [x.hoja, x.fila, x.columna])).toEqual([['Calles', 3, 'nombre'], ['Titulares', 3, 'calle']]);
    const bien = await importar({ Calles: [['nombre', 'clave_corta'], ['PRIVADA OLIVO', 'PRIVADAOLI']], Titulares: [TIT, titular('D-1', 'Privada Olivo', '8710000911')] });
    await db.query("UPDATE calles SET clave_corta = 'PRIVADAOLI' WHERE nombre_norm = 'privada olivo'");
    expect((await admin().post(`${V}/importaciones/${bien.body.id}/confirmar`)).status).toBe(200);
    expect(await cuantos()).toEqual({ ...antes, edificios: antes.edificios + 1, unidades: antes.unidades + 1 });
    const olivo = (await calles()).find((c) => c.nombre === 'Privada Olivo') as { id: string; colonia: string; unidades: number };
    expect([olivo.colonia, olivo.unidades]).toEqual(['Las Lomas', 3]);
    const { edificios } = (await caja().get(`${V}/calles/${olivo.id}/edificios`)).body;
    expect((await caja().get(`${V}/calles/${olivo.id}/unidades?edificioId=${edificios[0].id}`)).body).toMatchObject([{ clave: 'PRIVADAOLI-N-1', conResidentes: true }]);
  });

  it('dar de baja una calle vacía se lleva sus edificios vacíos, y mover sus casas conserva «dentro del fraccionamiento»', async () => {
    const [de, a] = [(await admin().post(`${V}/calles`, { nombre: 'Calle Origen', claveCorta: 'ORI' })).body.id, (await admin().post(`${V}/calles`, { nombre: 'Calle Llegada', claveCorta: 'LLE' })).body.id];
    const id = (await agregar({ calleId: de, edificio: 'Torre M', interior: '1' })).body.id;
    await db.query('UPDATE edificios SET dentro_fraccionamiento = true WHERE calle_id = $1', [de]);
    expect((await admin().post(`${V}/calles/${de}/transferir`, { calleDestinoId: a, darDeBaja: true })).status).toBe(200);
    expect(await filas('SELECT estado FROM edificios WHERE calle_id = $1', [de])).toEqual([{ estado: 'baja' }]);
    expect(await filas('SELECT e.calle_id, e.nombre, e.dentro_fraccionamiento AS dentro, u.edificio FROM unidades u JOIN edificios e ON e.id = u.edificio_id WHERE u.id = $1', [id])).toEqual([{ calle_id: a, nombre: 'Torre M', dentro: true, edificio: 'Torre M' }]);
  });

  it('AC-8: con 5,177 casas vacías, «204» da primero la casa ocupada y su gente; las vacías quedan al final', async () => {
    const [c] = await filas("INSERT INTO calles (empresa_id, privada_id, nombre, nombre_norm, clave_corta) SELECT empresa_id, privada_id, 'Avenida Ficticia', 'avenida ficticia', 'AAA' FROM calles WHERE id = $1 RETURNING id", [calleUno]);
    await db.query(
      `INSERT INTO unidades (empresa_id, privada_id, calle_id, edificio, interior, clave, busqueda)
       SELECT c.empresa_id, c.privada_id, c.id, 'Torre ' || (i / 300), (i % 300)::text, 'AAA-' || (i / 300) || '-' || (i % 300), 'avenida ficticia ' || (i / 300) || ' ' || (i % 300)
       FROM calles c, generate_series(300, 5476) i WHERE c.id = $1`, [c.id]);
    const r = await buscar('204');
    expect(r).toHaveLength(10);
    expect(r.slice(0, 3).map((x) => x.titulo)).toEqual(['Unidad UNO-B-204', 'Ana Prueba', 'José Muestra']);
    expect(r.slice(3).every((x) => x.tipo === 'unidad' && x.titulo.startsWith('Unidad AAA-'))).toBe(true);
    // Con muchas ocupadas también sale la gente, no solo las casas.
    await db.query(
      `INSERT INTO titulares (empresa_id, privada_id, tipo, nombre, busqueda, unidad_id, tenencia, celular)
       SELECT empresa_id, privada_id, 'residente', 'Vecino ' || clave, 'vecino ' || lower(clave), id, 'propietario', '8720000' || lpad((row_number() OVER ())::text, 3, '0') FROM unidades WHERE calle_id = $1 AND interior = '204'`, [c.id]);
    expect((await buscar('204')).map((x) => x.tipo)).toEqual(Array(5).fill(['unidad', 'titular']).flat());
  });

  it('cada casa se encuentra con su propio texto: edificios con guion, interiores con ceros; y sin tardar con 5,000 casas', async () => {
    const [c] = await filas("INSERT INTO calles (empresa_id, privada_id, nombre, nombre_norm, clave_corta) SELECT empresa_id, privada_id, 'Paseo Inventado', 'paseo inventado', 'PAS' FROM calles WHERE id = $1 RETURNING id", [calleUno]);
    const calle = { nombre: 'Paseo Inventado', claveCorta: 'PAS' };
    const textos = ['31-2', 'Torre 07', '12-B', 'Edificio Ñ-3', 'C'].flatMap((edificio) => ['001', '010', 'Casa 9', '12-A', '0B', '204'].map((interior) => ({ edificio, interior, ...derivarUnidad(calle, edificio, interior) })));
    for (const u of textos) {
      await db.query('INSERT INTO unidades (empresa_id, privada_id, calle_id, edificio, interior, clave, busqueda) SELECT empresa_id, privada_id, id, $2, $3, $4, $5 FROM calles WHERE id = $1', [c.id, u.edificio, u.interior, u.clave, u.busqueda]);
    }
    const perdidas: string[] = [];
    for (const u of textos) {
      const q = `Paseo Inventado ${u.edificio} ${u.interior}`;
      if (!(await buscar(q)).some((x) => x.titulo === `Unidad ${u.clave}`)) perdidas.push(q);
    }
    expect(perdidas).toEqual([]);
    expect((await buscar('31-2 001')).map((x) => x.titulo)).toContain('Unidad PAS-31-2-1');
    // Los últimos dígitos de un celular o de un TAG no se confunden con una casa.
    expect((await buscar('0204')).filter((x) => x.tipo === 'unidad')).toEqual([]);

    const ms: Record<string, number> = {};
    for (const q of ['avenida', '20', '204', 'torre 5-1', 'avenida 007', '0012', 'vecino', 'avenida ficticia', 'avenida ficticia 5 7']) {
      const t: number[] = [];
      for (let i = 0; i < 5; i++) {
        const t0 = process.hrtime.bigint();
        await buscar(q);
        t.push(Number(process.hrtime.bigint() - t0) / 1e6);
      }
      ms[q] = Math.round(t.sort((a, b) => a - b)[2]);
    }
    if (process.env.TEST_LOG) process.stderr.write(`búsqueda con 5,200 casas (mediana, ms): ${JSON.stringify(ms)}\n`);
    expect(Math.max(...Object.values(ms))).toBeLessThan(300);
  });

  it('la casa escrita completa va primero, vacía u ocupada: de ahí la elige el selector de la web', async () => {
    const insertar = async (nombre: string, claveCorta: string, casas: [string | null, string][]) => {
      const [c] = await filas('INSERT INTO calles (empresa_id, privada_id, nombre, nombre_norm, clave_corta) SELECT empresa_id, privada_id, $2, lower($2), $3 FROM calles WHERE id = $1 RETURNING id', [calleUno, nombre, claveCorta]);
      for (const [edificio, interior] of casas) {
        const d = derivarUnidad({ nombre, claveCorta }, edificio, interior);
        await db.query('INSERT INTO unidades (empresa_id, privada_id, calle_id, edificio, interior, clave, busqueda) SELECT empresa_id, privada_id, id, $2, $3, $4, $5 FROM calles WHERE id = $1', [c.id, edificio, interior, d.clave, d.busqueda]);
      }
    };
    const n = (de: number, a: number) => Array.from({ length: a - de + 1 }, (_, i) => String(de + i));
    // En cada edificio, 1 a 9 vacías y 10 a 19 (o 100 a 109) ocupadas: las ocupadas llenan los 10 lugares.
    await insertar('Calzada Imaginaria', 'IMAGINARIA', ['Torre C', '31-2', '07'].flatMap((e2) => n(1, 19).map((i): [string, string] => [e2, i])));
    await insertar('Casa Quimera', 'QUIMERA', n(1, 19).map((i): [null, string] => [null, i]));
    await insertar('Ronda Supuesta', 'SUPUESTA', [['1', '12'], ['12', '1'], ...n(100, 109).map((i): [string, string] => ['12', i])]);
    await db.query(
      `INSERT INTO titulares (empresa_id, privada_id, tipo, nombre, busqueda, unidad_id, tenencia, celular)
       SELECT empresa_id, privada_id, 'residente', 'Habitante ' || clave, 'habitante ' || lower(clave), id, 'propietario', '8730000' || lpad((row_number() OVER ())::text, 3, '0')
       FROM unidades WHERE clave ~ '^(IMAGINARIA|QUIMERA|SUPUESTA)-' AND length(interior) >= 2 AND clave <> 'SUPUESTA-1-12'`);
    // «Calle» no cuenta, y tampoco estorba si es todo el nombre de la calle.
    await insertar('Calle Siete', 'SIETE', n(1, 21).map((i): [string, string] => ['7', i]));
    for (const [nombre, clave] of [['Calle', 'SOLOCALLE'], ['Casa', 'SOLOCASA'], ['Torre', 'SOLOTORRE']]) await insertar(nombre, clave, n(1, 19).map((i): [null, string] => [null, i]));
    await db.query(
      `INSERT INTO titulares (empresa_id, privada_id, tipo, nombre, busqueda, unidad_id, tenencia, celular)
       SELECT empresa_id, privada_id, 'residente', 'Habitante ' || clave, 'habitante ' || lower(clave), id, 'propietario', '8750000' || lpad((row_number() OVER ())::text, 3, '0')
       FROM unidades WHERE clave ~ '^(SIETE|SOLO[A-Z]+)-' AND interior <> '1'`);
    const primera = async (q: string) => [q, (await buscar(q))[0]?.titulo];
    for (const [q, clave] of [
      ['calzada imaginaria c 1', 'IMAGINARIA-C-1'], ['Calzada Imaginaria, Torre C, 1', 'IMAGINARIA-C-1'], ['depto 1 torre C calzada imaginaria', 'IMAGINARIA-C-1'], ['IMAGINARIA-C-1', 'IMAGINARIA-C-1'],
      ['calzada imaginaria 31-2 1', 'IMAGINARIA-31-2-1'], ['calzada imaginaria 31-2 001', 'IMAGINARIA-31-2-1'], ['calzada imaginaria c 001', 'IMAGINARIA-C-1'], ['calzada imaginaria 07 1', 'IMAGINARIA-07-1'], ['calzada imaginaria 7 1', 'IMAGINARIA-07-1'],
      ['casa quimera 1', 'QUIMERA-1'], ['ronda supuesta 1 12', 'SUPUESTA-1-12'], ['ronda supuesta 12 1', 'SUPUESTA-12-1'], ['calzada imaginaria c 10', 'IMAGINARIA-C-10'],
      ['siete 7 1', 'SIETE-7-1'], ['calle siete 7 1', 'SIETE-7-1'], ['siete torre 7 depto 1', 'SIETE-7-1'], ['calle 1', 'SOLOCALLE-1'], ['casa 1', 'SOLOCASA-1'], ['torre 1', 'SOLOTORRE-1'],
    ]) expect(await primera(q)).toEqual([q, `Unidad ${clave}`]);
    expect((await buscar('calzada imaginaria c 10'))[1].titulo).toBe('Habitante IMAGINARIA-C-10');
    // Lo parcial sigue con las ocupadas primero.
    expect((await buscar('calzada imaginaria')).map((x) => x.tipo)).toEqual(Array(5).fill(['unidad', 'titular']).flat());
  });
});

it('AC-7: una sesión del portal no entra a las rutas de domicilios, y en la base solo ve el edificio de su casa', async () => {
  const p = await escenarioResidente();
  try {
    await p.nuevoResidente('8710000931');
    const { token } = await p.activar('8710000931');
    expect((await p.api(token).get(`${V}/residente/mi-cuenta`)).status).not.toBe(401); // la sesión sí sirve en el portal
    for (const ruta of ['colonias', 'calles']) expect([ruta, (await p.api(token).get(`${V}/${ruta}`)).status]).toEqual([ruta, 401]);
    const ds = crearDs(p.base.urlApp, 1);
    await ds.initialize();
    const { norte } = p.ids.privadas;
    await p.admin.query("INSERT INTO colonias (empresa_id, privada_id, nombre, nombre_norm) VALUES ($1, $2, 'Norte', 'norte')", [p.ids.empresas.innovaccess, norte]);
    const visto = await conContexto(ds, { empresaId: p.ids.empresas.innovaccess, privadas: [norte], privadaId: norte, rol: 'residente', titularId: p.ids.titulares.ana }, async (m) => [await m.query('SELECT nombre FROM edificios'), await m.query('SELECT nombre FROM colonias')]);
    await ds.destroy();
    expect(visto).toEqual([[{ nombre: 'B' }], []]);
  } finally {
    await p.cerrar();
  }
});
