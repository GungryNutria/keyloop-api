import { Client } from 'pg';
import { escenarioHttp } from './arnes';

/**
 * Spec 049: rellenar los huecos y generar los siguientes. En Demo Norte solo quedan los 8 TAGs que tiene alguien (10000001 a 4, 10, 20, 40 y 50): 4 huecos con 42
 * números. En Demo Sur, el 10000001. Datos ficticios.
 */
const V = '/api/v1';
const HUECOS = { huecos: 4, rellenados: 42 };
describe('inventario base (spec 049)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  let llave = 0;
  beforeEach(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte']);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
    await db.query("DELETE FROM inventario_tags WHERE estado = 'libre'");
    await db.query("UPDATE inventario_tags SET origen = 'existente', bloque_id = NULL");
    await db.query('DELETE FROM inventario_bloques');
  });
  afterEach(async () => {
    await db.end();
    await e.cerrar();
  });

  type Resp = { status: number; body: Record<string, unknown> & { codigo?: string; id?: string } };
  const admin = () => e.api('admin.demo');
  const revisar = (d: object = {}, u = 'admin.demo') => e.api(u).post(`${V}/inventario/base/vista-previa`, d);
  const crear = (nuevosEsperados: number, d: object = {}, key = `base-${++llave}`, u = 'admin.demo') => e.api(u).post(`${V}/inventario/base`, { ...d, nuevosEsperados }).set('Idempotency-Key', key);
  const deshacer = (id: string, u = 'admin.demo') => e.api(u).post(`${V}/inventario/bloques/${id}/deshacer`);
  const forma = (r: Resp) => [r.status, r.body.codigo];
  const estadoDe = async (numero: string) => (await db.query('SELECT estado, origen FROM inventario_tags WHERE privada_id = $1 AND numero = $2', [e.ids.privadas.norte, numero])).rows[0];
  const foto = async () => (await db.query("SELECT numero, estado, origen, bloque_id, estado_desde, motivo_bloqueo FROM inventario_tags WHERE privada_id = $1 AND estado <> 'retirado' ORDER BY 1", [e.ids.privadas.norte])).rows;
  const meter = (numeros: string[], privada = e.ids.privadas.norte, estado = 'entregado', motivo: string | null = null) =>
    db.query("INSERT INTO inventario_tags (empresa_id, privada_id, numero, estado, motivo_bloqueo, origen) SELECT empresa_id, id, n, $3, $4, 'existente' FROM privadas, unnest($2::text[]) AS n WHERE id = $1", [privada, numeros, estado, motivo]);
  const vender = async (numero: string) => {
    const r = await e.api('caja.norte').post(`${V}/titulares`, { tipo: 'visita_programada', nombre: 'Laura Muestra', celular: '8710000299', tags: [{ numero }] });
    expect([r.status, r.body.codigo]).toEqual([201, undefined]);
  };

  it('AC-1, AC-2 y AC-6: la vista previa dice todo y no escribe; crear hace justo eso, en un solo bloque que se distingue, y queda en la bitácora', async () => {
    const antes = await foto();
    const v = await revisar();
    expect([v.status, v.body]).toEqual([200, {
      registrados: 8, ultimoRegistrado: '10000050', desdeSugerido: '10000051', ...HUECOS, siguientes: 2000, primero: '10000051', ultimo: '10002050', yaRegistrados: 0, enOtraPrivada: 0, nuevos: 2042,
    }]);
    expect(await foto()).toEqual(antes);
    const r = await crear(2042, {}, 'la-misma');
    expect([r.status, r.body]).toEqual([201, {
      id: expect.any(String), tipo: 'base', primero: '10000005', ultimo: '10002050', agregados: 2042, rellenados: 42, generados: 0, pasados: 0, en: expect.any(String), por: { id: e.ids.usuarios['admin.demo'], nombre: 'admin.demo' },
      porQuitar: 2042, quitados: 0, seQuedan: 0, deshechoEn: null,
    }]);
    // AC-3: los que ya estaban, idénticos.
    const viejos = new Set(antes.map((x) => x.numero));
    const despues = await foto();
    expect([despues.filter((x) => viejos.has(x.numero)), despues.length]).toEqual([antes, 2050]);
    expect([await estadoDe('10000005'), await estadoDe('10002050'), await estadoDe('10002051')]).toEqual([{ estado: 'libre', origen: 'generado' }, { estado: 'libre', origen: 'generado' }, undefined]);
    expect((await admin().get(`${V}/inventario/tags/10000005`)).body).toMatchObject({ estado: 'libre', origen: 'generado', generadoEn: r.body.en });
    expect((await admin().get(`${V}/inventario/tags?tamano=5`)).body.items.slice(-2)).toEqual([
      expect.objectContaining({ numero: '10000004', origen: 'existente', generadoEn: null }), expect.objectContaining({ numero: '10000005', origen: 'generado', generadoEn: r.body.en }),
    ]);
    expect((await admin().get(`${V}/inventario/tags`)).body.totales).toMatchObject({ todos: 2050, libres: 2042, enUso: 8 });
    expect((await admin().get(`${V}/inventario/bloques`)).body).toEqual({ items: [r.body], siguienteNumero: null }); // regla 2: el inventario base no cuenta
    expect((await admin().get(`${V}/bitacora?entidad=inventario_bloque`)).body.items).toEqual([
      expect.objectContaining({ entidadId: r.body.id, accion: 'crear_base', despues: { ...HUECOS, siguientes: 2000, primero: '10000051', ultimo: '10002050', agregados: 2042 } }),
    ]);
    // AC-4: la misma llave devuelve el mismo; con otra, no falta nada y la serie no se alarga sola.
    expect((await crear(2042, {}, 'la-misma')).body).toEqual(r.body);
    const repetida = await revisar();
    expect([...forma(repetida), repetida.body.detalles]).toEqual([422, 'BASE_SIN_NUEVOS', {
      registrados: 2050, ultimoRegistrado: '10000050', desdeSugerido: '10000051', huecos: 0, rellenados: 0, siguientes: 2000, primero: '10000051', ultimo: '10002050', yaRegistrados: 2000, enOtraPrivada: 0, nuevos: 0,
    }]);
    expect(forma(await crear(2042))).toEqual([422, 'BASE_SIN_NUEVOS']);
    expect(await foto()).toEqual(despues);
    // La caja ya los vende.
    await vender('10000005');
    expect(await estadoDe('10000005')).toEqual({ estado: 'entregado', origen: 'generado' });
    expect((await admin().get(`${V}/inventario/tags/10000005`)).body).toMatchObject({ estado: 'en_uso', origen: 'generado', generadoEn: null });
    // Regla 1: tampoco se alarga por haber vendido el último de los generados.
    await vender('10002050');
    expect(forma(await revisar())).toEqual([422, 'BASE_SIN_NUEVOS']);
  });

  it('un hueco es de hasta 100 números que faltan; uno más ya es otra serie', async () => {
    await meter(['20000000', '20000101', '20000203', '20000205']); // faltan 100, 101 y 1
    const r = await revisar({ siguientes: 0 });
    expect(r.body).toMatchObject({ registrados: 12, ultimoRegistrado: '20000205', huecos: 6, rellenados: 143, siguientes: 0, primero: null, ultimo: null, nuevos: 143 });
    const b = await crear(143, { siguientes: 0 });
    expect(b.body).toMatchObject({ primero: '10000005', ultimo: '20000204', agregados: 143, rellenados: 143 });
    expect(await Promise.all(['20000001', '20000100', '20000102', '20000202', '20000204'].map(async (n) => (await estadoDe(n))?.estado))).toEqual(['libre', 'libre', undefined, undefined, 'libre']);
  });

  it('cuenta los TAGs en cualquier estado (cancelado, bloqueado, libre, y el que tiene alguien sin estar en el inventario) y no cambia ninguno', async () => {
    await db.query("UPDATE tags SET estado_admin = 'cancelado' WHERE privada_id = $1 AND numero = '10000004'", [e.ids.privadas.norte]);
    await meter(['10000030'], e.ids.privadas.norte, 'bloqueado', 'robado');
    await meter(['10000060'], e.ids.privadas.norte, 'libre');
    await db.query("DELETE FROM inventario_tags WHERE privada_id = $1 AND numero = '10000050'", [e.ids.privadas.norte]); // lo tiene alguien
    const v = await revisar({ siguientes: 10 });
    expect(v.body).toMatchObject({ registrados: 10, ultimoRegistrado: '10000060', huecos: 6, rellenados: 41 + 9, primero: '10000061', nuevos: 60 });
    await crear(60, { siguientes: 10 });
    expect(await Promise.all(['10000004', '10000030', '10000060', '10000050'].map(estadoDe))).toEqual([
      { estado: 'entregado', origen: 'existente' }, { estado: 'bloqueado', origen: 'existente' }, { estado: 'libre', origen: 'existente' }, { estado: 'entregado', origen: 'existente' },
    ]);
  });

  it('desde otro número: los que ya están se cuentan y se ignoran, y repetirlo no agrega nada', async () => {
    await meter(['10000105']);
    const d = { siguientes: 20, desde: '10000100' };
    // 10000051 a 10000099 es un hueco entre el 50 y el tramo.
    const v = await revisar(d);
    expect(v.body).toMatchObject({ huecos: 5, rellenados: 42 + 49, primero: '10000100', ultimo: '10000119', yaRegistrados: 1, nuevos: 42 + 49 + 19 });
    await crear(110, d);
    expect(forma(await revisar(d))).toEqual([422, 'BASE_SIN_NUEVOS']);
    // Lejos, el salto no se rellena.
    expect((await revisar({ siguientes: 5, desde: '30000001' })).body).toMatchObject({ huecos: 0, nuevos: 5 });
  });

  it('un número que ya está en otra privada no se genera: el plástico es uno y se podría vender dos veces', async () => {
    const sur = e.ids.privadas.sur;
    await meter(['10000005', '10000052'], sur, 'libre');
    await meter(['10000053'], sur, 'bloqueado', 'perdido');
    await meter(['10000054'], sur, 'retirado');
    const v = await revisar({ siguientes: 5 });
    expect(v.body).toMatchObject({ huecos: 4, rellenados: 41, enOtraPrivada: 3, nuevos: 41 + 3 });
    await crear(44, { siguientes: 5 });
    expect(await Promise.all(['10000005', '10000051', '10000052', '10000053', '10000054'].map(async (n) => (await estadoDe(n))?.estado))).toEqual([undefined, 'libre', undefined, undefined, 'libre']);
    expect([await revisar({ siguientes: 5 })].map((r) => [...forma(r), r.body.detalles])).toEqual([[422, 'BASE_SIN_NUEVOS', expect.objectContaining({ enOtraPrivada: 3, nuevos: 0 })]]);
    expect(forma(await e.api('caja.norte').post(`${V}/titulares`, { tipo: 'visita_programada', nombre: 'Laura Muestra', celular: '8710000299', tags: [{ numero: '10000052' }] }))[0]).not.toBe(201);
  });

  it('AC-5: deshacer es de una vez y solo del administrador; se queda lo vendido, devuelto o bloqueado, y volver a crear repone lo retirado', async () => {
    const { id } = (await crear(142, { siguientes: 100 })).body as { id: string };
    await vender('10000005');
    await vender('10000060');
    await db.query("UPDATE tags SET estado_admin = 'cancelado' WHERE privada_id = $1 AND numero = '10000060'", [e.ids.privadas.norte]);
    expect((await e.api('super.norte').post(`${V}/inventario/tags/10000060/estado`, { accion: 'devolver' })).status).toBe(200);
    expect((await e.api('super.norte').post(`${V}/inventario/tags/10000061/estado`, { accion: 'bloquear', motivo: 'danado' })).status).toBe(200);
    const no = await deshacer(id, 'super.norte');
    expect([...forma(no), no.body.detalles]).toEqual([403, 'SIN_PERMISO', { accion: 'inventario.base', rolRequerido: ['administrador'] }]);
    const r = await deshacer(id);
    expect([r.status, r.body]).toEqual([200, { id, quitados: 139, seQuedaron: 3 }]);
    expect((await admin().get(`${V}/inventario/bloques`)).body.items[0]).toMatchObject({ tipo: 'base', agregados: 142, porQuitar: 0, quitados: 139, seQuedan: 3, deshechoEn: expect.any(String) });
    expect(forma(await deshacer(id))).toEqual([409, 'BLOQUE_SIN_LIBRES']);
    expect((await foto()).map((x) => x.numero)).toHaveLength(8 + 3);
    // Lo retirado no estorba: el tramo es el mismo y solo se reponen los que se quitaron.
    const otra = await revisar({ siguientes: 100, desde: '10000051' });
    expect(otra.body).toMatchObject({ rellenados: 41, yaRegistrados: 2, nuevos: 139 });
    expect((await crear(139, { siguientes: 100, desde: '10000051' })).body).toMatchObject({ agregados: 139, porQuitar: 139 });
    expect(await estadoDe('10000006')).toEqual({ estado: 'libre', origen: 'generado' });
    expect(await estadoDe('10000061')).toMatchObject({ estado: 'bloqueado' });
  });

  it('si se deshace sin haber usado ninguno, la vista previa vuelve a ser la misma: lo retirado no cuenta como TAG', async () => {
    const antes = (await revisar()).body;
    await deshacer(((await crear(2042)).body as { id: string }).id);
    expect((await revisar()).body).toEqual(antes);
  });

  it('un retirado no cuenta para medir los huecos; el que queda dentro de uno se vuelve a crear', async () => {
    await meter(['20000000', '20000160', '20000170']); // faltan 159 y 9
    await meter(['20000080', '20000165'], e.ids.privadas.norte, 'retirado');
    expect((await revisar({ siguientes: 0 })).body).toMatchObject({ registrados: 11, huecos: 5, rellenados: 42 + 9 });
    await crear(51, { siguientes: 0 });
    expect(await Promise.all(['20000080', '20000165'].map(estadoDe))).toEqual([{ estado: 'retirado', origen: 'existente' }, { estado: 'libre', origen: 'generado' }]);
  });

  it('deshacer los siguientes no los trae de regreso cuando después se registra un paquete más adelante', async () => {
    await crear(42, { siguientes: 0 });
    await deshacer(((await crear(2000)).body as { id: string }).id); // 10000051 a 10002050
    const p = await admin().post(`${V}/inventario/bloques`, { primero: '10002085', cantidad: 10, nuevosEsperados: 10 }).set('Idempotency-Key', 'mas-adelante'); // 2,035 después del 10000050
    expect(p.status).toBe(201);
    expect((await revisar()).body).toMatchObject({ ultimoRegistrado: '10002094', huecos: 0, rellenados: 0, primero: '10002095', nuevos: 2000 });
  });

  describe('un paquete real que se encima con los generados (hasta el 10000150)', () => {
    let base: string;
    const paquete = async (primero: string, cantidad: number, nuevosEsperados: number) => {
      const r = await e.api('super.norte').post(`${V}/inventario/bloques`, { primero, cantidad, nuevosEsperados }).set('Idempotency-Key', `paq-${++llave}`);
      expect([r.status, r.body.codigo]).toEqual([201, undefined]);
      return r.body as { id: string };
    };
    const vista = async (primero: string, cantidad: number) => e.api('super.norte').post(`${V}/inventario/bloques/vista-previa`, { primero, cantidad });
    const bloque = async (id: string) => (await admin().get(`${V}/inventario/bloques`)).body.items.find((b: { id: string }) => b.id === id);
    beforeEach(async () => {
      base = ((await crear(142, { siguientes: 100 })).body as { id: string }).id;
    });

    it('reglas 2 y 3: los generados sin usar pasan a ser del paquete sin cambiar de estado; deshacer la base ya no los quita, y deshacer el paquete sí', async () => {
      await vender('10000101');
      expect((await e.api('super.norte').post(`${V}/inventario/tags/10000102/estado`, { accion: 'bloquear', motivo: 'danado' })).status).toBe(200);
      const antes = await foto();
      expect((await vista('10000101', 100)).body).toEqual({ primero: '10000101', ultimo: '10000200', cantidad: 100, nuevos: 50, generados: 48, enUsoSinRegistrar: 0, yaRegistrados: 2, numerosRegistrados: ['10000101', '10000102'] });
      const p = await paquete('10000101', 100, 50);
      expect(p).toMatchObject({ tipo: 'bloque', agregados: 98, generados: 48, rellenados: 0, pasados: 0, porQuitar: 98, seQuedan: 0 });
      const pasaron = (n: string) => n >= '10000103' && n <= '10000150';
      expect((await foto()).slice(0, antes.length)).toEqual(antes.map((x) => (pasaron(x.numero) ? { ...x, origen: 'bloque', bloque_id: p.id } : x)));
      expect((await admin().get(`${V}/inventario/tags/10000103`)).body).toMatchObject({ estado: 'libre', origen: 'bloque', generadoEn: null });
      // 142 = 92 por quitar + 48 del paquete + el vendido y el bloqueado.
      expect(await bloque(base)).toMatchObject({ agregados: 142, porQuitar: 92, pasados: 48, seQuedan: 2 });
      expect((await admin().get(`${V}/inventario/bloques`)).body.siguienteNumero).toBe('10000201');
      expect((await revisar({ siguientes: 0 })).body.detalles).toMatchObject({ ultimoRegistrado: '10000200', desdeSugerido: '10000201' });
      expect((await admin().get(`${V}/bitacora?entidad=inventario_bloque`)).body.items[0]).toMatchObject({ entidadId: p.id, accion: 'crear', despues: { agregados: 98, generados: 48 } });

      expect((await deshacer(base)).body).toEqual({ id: base, quitados: 92, seQuedaron: 2 });
      expect(await bloque(base)).toMatchObject({ porQuitar: 0, quitados: 92, pasados: 48, seQuedan: 2 });
      expect([await estadoDe('10000103'), await estadoDe('10000150'), (await estadoDe('10000100')).estado]).toEqual([{ estado: 'libre', origen: 'bloque' }, { estado: 'libre', origen: 'bloque' }, 'retirado']);
      expect((await deshacer(p.id, 'super.norte')).body).toEqual({ id: p.id, quitados: 98, seQuedaron: 0 });
      expect((await estadoDe('10000103')).estado).toBe('retirado');
    });

    it('regla 3: se registra aunque todos fueran generados; repetirlo ya es BLOQUE_SIN_NUEVOS', async () => {
      expect((await vista('10000101', 50)).body).toMatchObject({ nuevos: 0, generados: 50, yaRegistrados: 0, numerosRegistrados: [] });
      expect(await paquete('10000101', 50, 0)).toMatchObject({ agregados: 50, generados: 50, porQuitar: 50 });
      const r = await vista('10000101', 50);
      expect([r.status, r.body]).toEqual([422, { codigo: 'BLOQUE_SIN_NUEVOS', mensaje: 'Esos TAGs ya están registrados. No hace falta agregarlos.' }]);
    });

    it('si los generados son de dos inventarios base, a cada uno se le descuentan los suyos', async () => {
      const otra = ((await crear(20, { siguientes: 20, desde: '10000151' })).body as { id: string }).id;
      await paquete('10000141', 20, 0);
      expect([(await bloque(base)).pasados, (await bloque(otra)).pasados]).toEqual([10, 10]);
    });
  });

  it('solo el administrador; y lo que no se puede: sin llave, si cambió, más de 8 dígitos, fuera de tope o sin TAGs', async () => {
    for (const u of ['caja.norte', 'super.norte']) expect([u, forma(await revisar({}, u)), forma(await crear(1, {}, 'x', u))]).toEqual([u, [403, 'SIN_PERMISO'], [403, 'SIN_PERMISO']]);
    expect(forma(await admin().post(`${V}/inventario/base`, { nuevosEsperados: 2042 }))).toEqual([400, 'VALIDACION']);
    const antes = await foto();
    const cambio = await crear(2041);
    expect([...forma(cambio), cambio.body.detalles]).toEqual([409, 'INVENTARIO_CAMBIO', { nuevos: 2042, nuevosEsperados: 2041 }]);
    for (const mal of [{ siguientes: -1 }, { siguientes: 10_001 }, { siguientes: 1.5 }, { desde: '1000005' }, { desde: '1000005a' }]) expect([mal, (await revisar(mal)).status]).toEqual([mal, 400]);
    expect((await revisar({ siguientes: 10, desde: '99999990' })).body.ultimo).toBe('99999999');
    expect(forma(await revisar({ siguientes: 11, desde: '99999990' }))).toEqual([422, 'BLOQUE_FUERA_DE_RANGO']);
    expect(await foto()).toEqual(antes);
    // Miles de números sueltos, cada uno a 100 del otro.
    await db.query("INSERT INTO inventario_tags (empresa_id, privada_id, numero, estado, origen) SELECT empresa_id, id, (40000000 + n * 101)::text, 'entregado', 'existente' FROM privadas, generate_series(0, 500) AS n WHERE id = $1", [e.ids.privadas.norte]);
    expect(forma(await revisar({ siguientes: 0 }))).toEqual([422, 'BASE_DEMASIADO_GRANDE']);
    await db.query('DELETE FROM inventario_tags');
    await db.query('UPDATE tags SET estado_admin = \'cancelado\', asignacion_actual = false');
    expect(forma(await revisar())).toEqual([422, 'INVENTARIO_VACIO']);
    expect((await revisar({ desde: '50000001', siguientes: 3 })).body).toMatchObject({ registrados: 0, ultimoRegistrado: null, huecos: 0, nuevos: 3 });
  });

  it('dos a la vez: uno lo crea y el otro se entera de que cambió; con la misma llave, los dos reciben el mismo', async () => {
    const dos = await Promise.all([crear(2042), crear(2042)]);
    expect(dos.map((r) => r.status).sort()).toEqual([201, 422]);
    const [{ n }] = (await db.query('SELECT count(*)::int AS n FROM inventario_bloques')).rows;
    expect(n).toBe(1);
    const d = { siguientes: 5, desde: '60000001' };
    const misma = await Promise.all([crear(5, d, 'doble-clic'), crear(5, d, 'doble-clic')]);
    expect([misma.map((r) => r.status), misma[0].body.id]).toEqual([[201, 201], misma[1].body.id]);
  });

  it('con miles de TAGs, miles de huecos y 2,000 siguientes, en segundos', async () => {
    // Uno de cada dos números en 80 grupos separados por 10,000, y un TAG suelto.
    await db.query(
      `INSERT INTO inventario_tags (empresa_id, privada_id, numero, estado, origen)
       SELECT empresa_id, id, (71000000 + g * 10000 + n * 2)::text, 'entregado', 'importacion' FROM privadas, generate_series(0, 79) AS g, generate_series(0, 78) AS n WHERE id = $1
       UNION ALL SELECT empresa_id, id, '72500000', 'entregado', 'importacion' FROM privadas WHERE id = $1`, [e.ids.privadas.norte]);
    const v = (await revisar()).body;
    expect(v).toMatchObject({ registrados: 8 + 6321, ultimoRegistrado: '72500000', huecos: 4 + 80 * 78, rellenados: 42 + 6240, primero: '72500001', ultimo: '72502000', nuevos: 8282 });
    const t0 = performance.now();
    const r = await crear(v.nuevos);
    const ms = performance.now() - t0;
    console.log(`Inventario base de ${v.nuevos} números: ${ms.toFixed(0)} ms`);
    expect([r.status, r.body.agregados, ms < 5_000]).toEqual([201, 8282, true]);
    expect((await deshacer(r.body.id as string)).body).toMatchObject({ quitados: 8282, seQuedaron: 0 });
  });
});
