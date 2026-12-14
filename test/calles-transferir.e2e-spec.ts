import { Client } from 'pg';
import { escenarioHttp } from './arnes';

/** Spec 009: mover todas las unidades de una calle a otra (R-1 a R-4; AC-1 a AC-4) y el bloqueo de la baja contra el alta (N3). */
describe('transferir las unidades de una calle (spec 009)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  const V = '/api/v1';
  let calleUno: string;
  let idA: string; // UNO-A-101 (María)
  let idB: string; // UNO-B-204 (Ana y José)
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte']);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
    calleUno = (await e.api('caja.norte').get(`${V}/calles`)).body[0].id;
    const f1 = (await db.query('SELECT id, clave FROM unidades WHERE calle_id = $1', [calleUno])).rows as { id: string; clave: string }[];
    idA = f1.find((u) => u.clave === 'UNO-A-101')?.id as string;
    idB = f1.find((u) => u.clave === 'UNO-B-204')?.id as string;
  });
  afterAll(async () => {
    await db.end();
    await e.cerrar();
  });

  const admin = () => e.api('admin.demo');
  const crearCalle = async (nombre: string, claveCorta: string): Promise<string> => (await admin().post(`${V}/calles`, { nombre, claveCorta })).body.id;
  const alta = (calleId: string, edificio: string, interior: string) => e.api('caja.norte').post(`${V}/unidades`, { calleId, edificio, interior });
  const transferir = (origen: string, cuerpo: object, u = 'admin.demo') => e.api(u).post(`${V}/calles/${origen}/transferir`, cuerpo);
  const calles = async () => (await e.api('caja.norte').get(`${V}/calles`)).body as { id: string; nombre: string; unidades: number }[];
  const bitacora = async (entidad: string, id: string) => (await admin().get(`${V}/bitacora?entidad=${entidad}&entidadId=${id}`)).body.items as { accion: string; antes: unknown; despues: unknown }[];
  const unidadesBusqueda = async (q: string) =>
    (await e.api('caja.norte').get(`${V}/busqueda?q=${encodeURIComponent(q)}`)).body.resultados.filter((x: { tipo: string }) => x.tipo === 'unidad').map((x: { id: string }) => x.id);
  /** Todo lo que una transferencia podría cambiar: las unidades (con su sello de edición) y el tamaño de la bitácora. */
  const foto = async () => ({
    unidades: (await db.query('SELECT id, calle_id, clave, busqueda, estado, actualizado_en::text AS en FROM unidades ORDER BY id')).rows,
    calles: (await db.query('SELECT id, estado, actualizado_en::text AS en FROM calles ORDER BY id')).rows,
    bitacora: (await db.query('SELECT count(*)::int AS n FROM bitacora')).rows[0].n,
  });

  it('AC-4: 403 para cajero y supervisor; 400 si el destino es el origen; 404 si el destino está en baja o es de otra privada; nada cambia', async () => {
    const destino = await crearCalle('Calle Destino', 'DES');
    const cerrada = await crearCalle('Calle Cerrada', 'CER');
    expect((await admin().post(`${V}/calles/${cerrada}/baja`)).status).toBe(200);
    await admin().put(`${V}/sesion/privada`, { privadaId: e.ids.privadas.sur });
    const deSur = await crearCalle('Calle Ajena', 'AJE');
    await admin().put(`${V}/sesion/privada`, { privadaId: e.ids.privadas.norte });
    const antes = await foto();

    for (const u of ['caja.norte', 'super.norte']) expect([u, (await transferir(calleUno, { calleDestinoId: destino }, u)).status]).toEqual([u, 403]);
    const mismo = await transferir(calleUno, { calleDestinoId: calleUno.toUpperCase() });
    expect([mismo.status, mismo.body.codigo, mismo.body.campos?.[0]?.campo]).toEqual([400, 'VALIDACION', 'calleDestinoId']);
    expect((await transferir(calleUno, { calleDestinoId: 'no-es-uuid' })).status).toBe(400);
    expect((await transferir(calleUno, { calleDestinoId: destino, darDeBaja: 'si' })).status).toBe(400);
    for (const otro of [cerrada, deSur, '00000000-0000-4000-8000-000000000001']) {
      const r = await transferir(calleUno, { calleDestinoId: otro, darDeBaja: true });
      expect([otro, r.status, r.body.codigo]).toEqual([otro, 404, 'NO_ENCONTRADO']);
    }
    expect((await transferir(cerrada, { calleDestinoId: destino })).status).toBe(404); // origen en baja
    expect(await foto()).toEqual(antes);

    // R-4: conteo de unidades activas por calle.
    expect(await alta(destino, 'Torre A', '1')).toMatchObject({ status: 201 });
    const lista = await calles();
    expect(lista.find((c) => c.id === calleUno)?.unidades).toBe(2);
    expect(lista.find((c) => c.id === destino)?.unidades).toBe(1);
    expect(lista.map((c) => c.id)).not.toContain(cerrada);
  });

  it('AC-2: con choques (contra una activa y una en baja) responde 409 UNIDADES_EN_CONFLICTO y, al releer, nada cambió', async () => {
    const sur = await crearCalle('Calle Sur', 'SUR');
    const activa = (await alta(sur, 'Torre B', '204')).body;
    const enBaja = (await alta(sur, 'Torre A', '101')).body;
    await db.query("UPDATE unidades SET estado = 'baja' WHERE id = $1", [enBaja.id]); // el único (privada_id, clave) no es parcial
    const antes = await foto();

    const r = await transferir(calleUno, { calleDestinoId: sur, darDeBaja: true });
    expect([r.status, r.body.codigo]).toEqual([409, 'UNIDADES_EN_CONFLICTO']);
    const conflictos = [...r.body.detalles.conflictos].sort((x: { clave: string }, y: { clave: string }) => x.clave.localeCompare(y.clave));
    expect(conflictos).toEqual([
      { unidadId: idA, clave: 'UNO-A-101', claveDestino: 'SUR-A-101', existente: { id: enBaja.id, clave: 'SUR-A-101' } },
      { unidadId: idB, clave: 'UNO-B-204', claveDestino: 'SUR-B-204', existente: { id: activa.id, clave: 'SUR-B-204' } },
    ]);
    expect(r.body.mensaje).toMatch(/no se movió nada/);

    // Todo o nada: ninguna unidad, calle ni fila de bitácora cambió; la calle de origen sigue activa con sus 2 unidades.
    expect(await foto()).toEqual(antes);
    expect((await calles()).find((c) => c.id === calleUno)?.unidades).toBe(2);
    expect((await bitacora('calle', calleUno)).map((x) => x.accion)).not.toContain('transferir');
  });

  it('AC-1: mover Calle Uno a Avenida Sur cambia las claves a AVS-…, conserva id, titulares y TAGs, y la búsqueda usa el nombre nuevo', async () => {
    // Camino viejo: la baja con unidades se rechaza (B-1) y no mueve nada.
    const vieja = await admin().post(`${V}/calles/${calleUno}/baja`);
    expect([vieja.status, vieja.body.codigo, vieja.body.detalles]).toEqual([409, 'CALLE_CON_UNIDADES', { unidades: 2 }]);

    const avs = await crearCalle('Avenida Sur', 'AVS');
    const fichaAntes = (await e.api('caja.norte').get(`${V}/unidades/${idB}`)).body;
    expect(fichaAntes.titulares.length).toBe(2);
    const r = await transferir(calleUno, { calleDestinoId: avs });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({
      origen: { id: calleUno, nombre: 'Calle Uno', claveCorta: 'UNO', unidades: 0 },
      destino: { id: avs, nombre: 'Avenida Sur', claveCorta: 'AVS', unidades: 2 },
      unidades: [
        { id: idA, claveAntes: 'UNO-A-101', claveDespues: 'AVS-A-101' },
        { id: idB, claveAntes: 'UNO-B-204', claveDespues: 'AVS-B-204' },
      ].sort((x, y) => x.id.localeCompare(y.id)),
      origenEnBaja: false,
    });

    const fichaDespues = (await e.api('caja.norte').get(`${V}/unidades/${idB}`)).body;
    expect(fichaDespues).toEqual({ ...fichaAntes, clave: 'AVS-B-204', calle: 'Avenida Sur' }); // mismo id, titulares y TAGs
    expect((await e.api('admin.demo').get(`${V}/titulares/${e.ids.titulares.ana}`)).body.unidad).toEqual({ id: idB, clave: 'AVS-B-204' });
    expect(await unidadesBusqueda('avenida sur b 204')).toEqual([idB]);
    expect(await unidadesBusqueda('calle uno b 204')).toEqual([]);

    const lista = await calles();
    expect([lista.find((c) => c.id === calleUno)?.unidades, lista.find((c) => c.id === avs)?.unidades]).toEqual([0, 2]); // sin darDeBaja el origen sigue
    expect((await bitacora('unidad', idB))[0]).toMatchObject({ accion: 'editar', antes: { clave: 'UNO-B-204', calleId: calleUno }, despues: { clave: 'AVS-B-204', calleId: avs } });
    expect((await bitacora('calle', calleUno))[0]).toMatchObject({ accion: 'transferir', despues: { calleDestinoId: avs, unidades: 2 } });
  });

  it('AC-3: con darDeBaja la calle sale de GET /calles y la bitácora tiene N unidad/editar + calle/transferir + calle/baja', async () => {
    const nor = await crearCalle('Calle Norte', 'NOR');
    const destino = await crearCalle('Calle Poniente', 'PON');
    const u1 = (await alta(nor, 'Torre A', '1')).body;
    const u2 = (await alta(nor, 'Torre A', '2')).body;
    const r = await transferir(nor, { calleDestinoId: destino, darDeBaja: true });
    expect([r.status, r.body.origenEnBaja, r.body.unidades.map((x: { claveDespues: string }) => x.claveDespues).sort()]).toEqual([200, true, ['PON-A-1', 'PON-A-2']]);
    expect(r.body.origen).toEqual({ id: nor, nombre: 'Calle Norte', claveCorta: 'NOR', unidades: 0 });
    const lista = await calles();
    expect(lista.map((c) => c.id)).not.toContain(nor);
    expect(lista.find((c) => c.id === destino)?.unidades).toBe(2);
    expect((await bitacora('calle', nor)).map((x) => x.accion)).toEqual(['baja', 'transferir', 'crear']);
    for (const u of [u1, u2]) {
      expect((await bitacora('unidad', u.id)).map((x) => x.accion)).toEqual(['editar', 'crear']);
    }

    // Con 0 unidades responde 200 y aplica la baja.
    const vacia = await crearCalle('Calle Vacía', 'VAC');
    const v = await transferir(vacia, { calleDestinoId: destino, darDeBaja: true });
    expect([v.status, v.body.unidades, v.body.origenEnBaja]).toEqual([200, [], true]);
    expect((await calles()).map((c) => c.id)).not.toContain(vacia);
  });

  /** N3 (spec 004): la baja toma la calle FOR UPDATE y el alta de unidad FOR SHARE; nunca queda una unidad activa en una calle en baja. */
  describe('N3: baja de calle contra alta de unidad', () => {
    let tx: Client;
    beforeEach(async () => {
      tx = new Client({ connectionString: e.base.urlAdmin });
      await tx.connect();
    });
    afterEach(async () => {
      await tx.end();
    });
    /** Espera a que la petición HTTP quede bloqueada por el candado que tiene `tx`. */
    const esperarCandado = async () => {
      for (let i = 0; i < 200; i++) {
        const n = (await db.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'")).rows[0].n;
        if (n > 0) return;
        await new Promise((r) => setTimeout(r, 25));
      }
      throw new Error('la petición nunca esperó el candado');
    };

    it('la baja va primero: el alta espera y responde 404; no queda ninguna unidad en la calle', async () => {
      const c = await crearCalle('Calle Carrera Uno', 'CAR1');
      await tx.query('BEGIN');
      await tx.query('SELECT id FROM calles WHERE id = $1 FOR UPDATE', [c]); // lo que toma la baja
      await tx.query("UPDATE calles SET estado = 'baja' WHERE id = $1", [c]);
      const pendiente = alta(c, 'Torre A', '1').then((r) => r);
      await esperarCandado();
      await tx.query('COMMIT');
      const r = await pendiente;
      expect([r.status, r.body.codigo]).toEqual([404, 'NO_ENCONTRADO']);
      expect((await db.query('SELECT count(*)::int AS n FROM unidades WHERE calle_id = $1', [c])).rows[0].n).toBe(0);
    });

    it('el alta va primero: la baja espera, cuenta la unidad nueva y responde 409 CALLE_CON_UNIDADES', async () => {
      const c = await crearCalle('Calle Carrera Dos', 'CAR2');
      const { empresa_id, privada_id } = (await db.query('SELECT empresa_id, privada_id FROM calles WHERE id = $1', [c])).rows[0];
      await tx.query('BEGIN');
      await tx.query('SELECT id FROM calles WHERE id = $1 FOR SHARE', [c]); // lo que toma el alta
      await tx.query("INSERT INTO unidades (empresa_id, privada_id, calle_id, edificio, interior, clave, busqueda) VALUES ($1, $2, $3, 'A', '1', 'CAR2-A-1', 'calle carrera dos a 1')", [empresa_id, privada_id, c]);
      const pendiente = admin().post(`${V}/calles/${c}/baja`).then((r) => r);
      await esperarCandado();
      await tx.query('COMMIT');
      const r = await pendiente;
      expect([r.status, r.body.codigo, r.body.detalles]).toEqual([409, 'CALLE_CON_UNIDADES', { unidades: 1 }]);
      expect((await calles()).find((x) => x.id === c)?.unidades).toBe(1);
    });

    /**
     * Review 009, R-c: editar toma la calle FOR UPDATE antes de contar. Sin candado contaría 0 (el INSERT aún no se ve),
     * su UPDATE esperaría al FOR SHARE y, tras el COMMIT, cambiaría la clave corta con una unidad dentro (200).
     */
    it('el alta va primero: cambiar la clave corta espera, cuenta la unidad nueva y responde 409 CALLE_CON_UNIDADES', async () => {
      const c = await crearCalle('Calle Carrera Tres', 'CAR3');
      const { empresa_id, privada_id } = (await db.query('SELECT empresa_id, privada_id FROM calles WHERE id = $1', [c])).rows[0];
      await tx.query('BEGIN');
      await tx.query('SELECT id FROM calles WHERE id = $1 FOR SHARE', [c]); // lo que toma el alta
      await tx.query("INSERT INTO unidades (empresa_id, privada_id, calle_id, edificio, interior, clave, busqueda) VALUES ($1, $2, $3, 'A', '1', 'CAR3-A-1', 'calle carrera tres a 1')", [empresa_id, privada_id, c]);
      const pendiente = admin().patch(`${V}/calles/${c}`, { claveCorta: 'CAR9' }).then((r) => r);
      await esperarCandado();
      await tx.query('COMMIT');
      const r = await pendiente;
      expect([r.status, r.body.codigo, r.body.detalles]).toEqual([409, 'CALLE_CON_UNIDADES', { unidades: 1 }]);
      expect((await db.query('SELECT clave_corta FROM calles WHERE id = $1', [c])).rows[0].clave_corta).toBe('CAR3');
    });
  });
});
