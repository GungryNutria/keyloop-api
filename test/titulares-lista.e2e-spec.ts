import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { cliente, escenarioHttp } from './arnes';

/**
 * Spec 056, E1: `GET /titulares`, la lista de Caja. Hoy 2026-12-05, periodo desde el día 1 y sin meses de gracia: pagado hasta 2026-12 está al
 * corriente y hasta 2026-11 ya es moroso. Todos los datos son inventados.
 */
const V = '/api/v1';
type Fila = {
  id: string; nombre: string; tipo: string; unidad: string | null; tags: string[]; tagsTotal: number; tagsActivos: number; tagsMorosos: number; tagsSuspendidos: number;
  accesoPadresSuspendido: boolean; estado: string;
};
type Pagina = { items: Fila[]; total: number; morosos: number; suspendidos: number; pagina: number; tamano: number };
type TagDe = { pagado?: string | null; suspendido?: string; reanudado?: string; admin?: string; sinCobro?: boolean };
type Encontrado = { tipo: string; titularId: string | null; numeroDeTags: number; tagsEnSuspender: number; tagsSuspendidos: number; accesoPadresSuspendido: boolean };
type TagFicha = { numero: string; estadoCobranza: string; estadoAdmin: string; suspendido: { vigente: boolean } | null; accesoPadresSuspendido: boolean };

describe('lista de titulares (spec 056, AC-1 a AC-3)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  let numero = 81000000;
  let norte: string;

  /** Un titular de prueba con sus TAGs, escritos directo en la base para tener cada estado. */
  const titular = async (nombre: string, tags: TagDe[] = [], o: { privada?: string; tipo?: string; estado?: string; puesto?: string; unidad?: string } = {}): Promise<string> => {
    const id = randomUUID();
    const privada = o.privada ?? norte;
    await db.query(
      `INSERT INTO titulares (id, empresa_id, privada_id, tipo, nombre, busqueda, celular, correo, estado, puesto, unidad_id, nota)
       VALUES ($1, $2, $3, $4, $5, lower($5), '8719990001', 'nadie@demo.test', $6, $7, $8, 'Nota inventada')`,
      [id, e.ids.empresas.innovaccess, privada, o.tipo ?? 'proveedor', nombre, o.estado ?? 'activo', o.puesto ?? null, o.unidad ?? null],
    );
    for (const t of tags) {
      await db.query(
        `INSERT INTO tags (empresa_id, privada_id, numero, titular_id, unidad_id, pagado_hasta, suspendido_desde, reanudado_periodo, estado_admin, sin_cobro) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [e.ids.empresas.innovaccess, privada, String(++numero), id, o.unidad ?? null, t.pagado === undefined ? '2026-12-01' : t.pagado, t.suspendido ?? null, t.reanudado ?? null, t.admin ?? 'activo', t.sinCobro ?? false],
      );
    }
    return id;
  };
  const lista = async (consulta = '', u = 'caja.norte'): Promise<Pagina> => {
    const r = await e.api(u).get(`${V}/titulares${consulta && `?${consulta}`}`);
    expect([consulta, r.status, r.body.codigo]).toEqual([consulta, 200, undefined]);
    return r.body as Pagina;
  };
  /** Recorre todas las páginas. */
  const todas = async (consulta: string, u = 'caja.norte', tamano = 7): Promise<Fila[]> => {
    const filas: Fila[] = [];
    for (let pagina = 1; ; pagina++) {
      const p = await lista(`${consulta}${consulta && '&'}tamano=${tamano}&pagina=${pagina}`, u);
      filas.push(...p.items);
      if (p.items.length === 0) {
        expect([consulta, filas.length]).toEqual([consulta, p.total]);
        return filas;
      }
    }
  };
  const buscar = async (consulta: string): Promise<Encontrado[]> => (await e.api('caja.norte').get(`${V}/busqueda?${consulta}`)).body.resultados;

  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte', 'caja.sur', 'caja.ambas']);
    norte = e.ids.privadas.norte;
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
    await db.query('UPDATE privadas SET meses_gracia = 0, padres_suspendidos = true, padres_cambio_en = now(), padres_cambio_por = $2 WHERE id = $1', [norte, e.ids.usuarios['super.norte']]);
  });
  afterAll(async () => {
    await db.end();
    await e.cerrar();
  });

  /** La fila contra `/busqueda` (por su nombre, que es único) y contra lo que enseña su ficha. */
  const comparar = async (f: Fila) => {
    const [b] = (await buscar(`q=${encodeURIComponent(f.nombre)}`)).filter((x) => x.titularId === f.id);
    expect([f.nombre, b?.numeroDeTags, b?.tagsEnSuspender, b?.tagsSuspendidos, b?.accesoPadresSuspendido]).toEqual([f.nombre, f.tagsTotal, f.tagsMorosos, f.tagsSuspendidos, f.accesoPadresSuspendido]);
    const ficha = (await e.api('caja.norte').get(`${V}/titulares/${f.id}`)).body.tags as TagFicha[];
    const vivos = ficha.filter((t) => t.estadoAdmin !== 'cancelado');
    const activos = vivos.filter((t) => t.estadoAdmin === 'activo');
    const suspendidos = activos.filter((t) => t.suspendido?.vigente);
    const cobrables = activos.filter((t) => !t.suspendido?.vigente);
    const morosos = cobrables.filter((t) => t.estadoCobranza === 'SUSPENDER');
    const estado = morosos.length ? 'moroso' : suspendidos.length ? 'suspendido' : cobrables.some((t) => t.estadoCobranza === 'SIN_PAGO') ? 'sin_pagos' : activos.length ? 'al_corriente' : 'sin_tag';
    expect(f).toMatchObject({
      tagsTotal: vivos.length, tagsActivos: activos.length, tagsMorosos: morosos.length, tagsSuspendidos: suspendidos.length, estado,
      accesoPadresSuspendido: activos.some((t) => t.accesoPadresSuspendido), tags: vivos.map((t) => t.numero).sort().slice(0, 2),
    });
  };

  it('AC-1: TAGs mixtos, suspendidos, reanudados, sin pagos y sin TAG; igual que la búsqueda y que la ficha', async () => {
    await titular('Caso Mixto', [{}, { pagado: '2026-10-01' }, { suspendido: '2026-12-01' }, { admin: 'cancelado' }]);
    await titular('Caso Primercorte', [{ pagado: '2026-11-01' }, {}]);
    await titular('Caso Reanudado', [{ pagado: '2026-11-01', reanudado: '2026-12-01' }]);
    await titular('Caso Suspendido', [{ pagado: '2026-08-01', suspendido: '2026-12-01' }, { pagado: null }]);
    await titular('Caso Futuro', [{ suspendido: '2027-01-01' }]);
    await titular('Caso Sinpagos', [{ pagado: null }, {}]);
    await titular('Caso Sincobro', [{ pagado: null, sinCobro: true }], { tipo: 'personal_especial' });
    await titular('Caso Cancelado', [{ pagado: '2026-01-01', admin: 'cancelado' }]);
    await titular('Caso Pendiente', [{ admin: 'pendiente_activar' }]);
    await titular('Caso Nada');
    await titular('Caso Padre', [{}], { tipo: 'escolar', puesto: 'padre de familia' });
    await titular('Caso Baja', [{ pagado: '2026-01-01', admin: 'cancelado' }], { estado: 'baja' });

    const casos = await lista('q=caso&orden=nombre');
    const resumen = (f: Fila) => [f.nombre.slice(5), f.estado, f.tagsTotal, f.tagsActivos, f.tagsMorosos, f.tagsSuspendidos, f.accesoPadresSuspendido];
    expect(casos.items.map(resumen)).toEqual([
      ['Cancelado', 'sin_tag', 0, 0, 0, 0, false],
      ['Futuro', 'al_corriente', 1, 1, 0, 0, false],
      ['Mixto', 'moroso', 3, 3, 1, 1, false],
      ['Nada', 'sin_tag', 0, 0, 0, 0, false],
      ['Padre', 'al_corriente', 1, 1, 0, 0, true],
      ['Pendiente', 'sin_tag', 1, 0, 0, 0, false],
      ['Primercorte', 'moroso', 2, 2, 1, 0, false],
      ['Reanudado', 'al_corriente', 1, 1, 0, 0, false],
      ['Sincobro', 'al_corriente', 1, 1, 0, 0, false],
      ['Sinpagos', 'sin_pagos', 2, 2, 0, 0, false],
      ['Suspendido', 'suspendido', 2, 2, 0, 1, false],
    ]);
    // `morosos` y `suspendidos` siguen a `q` y `tipo`, no al `estado` pedido; con TAGs de los dos, sale en los dos filtros (como en la búsqueda).
    expect([casos.total, casos.morosos, casos.suspendidos]).toEqual([11, 2, 2]);
    const suspendidos = await lista('q=caso&estado=suspendido');
    expect([suspendidos.items.map((f) => f.nombre), suspendidos.total, suspendidos.morosos, suspendidos.suspendidos]).toEqual([['Caso Mixto', 'Caso Suspendido'], 2, 2, 2]);
    expect(await lista('q=caso&tipo=escolar')).toMatchObject({ total: 1, morosos: 0, suspendidos: 0 });

    const filas = await todas('');
    for (const f of filas) await comparar(f);
    // El filtro (SQL) elige justo a los que sus conteos dicen, y los mismos que el filtro de la búsqueda.
    for (const [estado, tiene] of [['moroso', (f: Fila) => f.tagsMorosos > 0], ['suspendido', (f: Fila) => f.tagsSuspendidos > 0]] as const) {
      const ids = (await todas(`estado=${estado}`)).map((f) => f.id).sort();
      expect([estado, ids]).toEqual([estado, filas.filter(tiene).map((f) => f.id).sort()]);
      expect([estado, (await buscar(`estado=${estado}`)).map((x) => x.titularId).sort()]).toEqual([estado, ids]);
    }
  });

  it('AC-1: `q` encuentra a los mismos titulares que la búsqueda, por cada dato', async () => {
    const folio = await e.api('caja.norte').post(`${V}/tickets`, { titularId: e.ids.titulares.ana, metodo: 'efectivo', totalEsperadoCentavos: 3000, renglones: [], extras: { portaTag: 1 } }).set('Idempotency-Key', 'lista-1');
    expect(folio.status).toBe(201);
    const textos = ['ejemplo', 'MARÍA', '10000003', '0003', 'abc123a', 'ABC-123-A', '8710000001', 'jardines', 'alumno ficticio', String(folio.body.folio), '018', 'torre b 204', 'UNO-B-204', 'casa', '--', 'nadie-asi', '100%'];
    let conResultado = 0;
    for (const q of textos) {
      const resultados = await buscar(`q=${encodeURIComponent(q)}`);
      expect(resultados.length).toBeLessThan(10); // sin recorte, para poder comparar
      const ids = [...new Set(resultados.map((x) => x.titularId).filter((x) => x !== null))].sort();
      conResultado += Math.min(1, ids.length);
      expect([q, (await todas(`q=${encodeURIComponent(q)}`)).map((f) => f.id).sort()]).toEqual([q, ids]);
    }
    expect(conResultado).toBeGreaterThanOrEqual(12);
    // Menos de 2 caracteres no filtra.
    expect((await lista('q=a')).total).toBe((await lista()).total);
  });

  it('AC-1: en cobro por casa el estado es el de la casa, igual que la búsqueda y la ficha', async () => {
    const x = await escenarioHttp(['admin.demo', 'caja.norte']);
    const anterior = { e, db };
    e = x;
    db = new Client({ connectionString: x.base.urlAdmin });
    await db.connect();
    try {
      expect((await x.api('admin.demo').patch(`${V}/configuracion`, { modalidadCobro: 'por_unidad' })).status).toBe(200);
      const casa = (await db.query("SELECT id FROM unidades WHERE clave = 'UNO-A-101'")).rows[0].id as string;
      const estados: string[] = [];
      for (const [pagado, suspendida] of [['2026-12-01', null], ['2026-08-01', null], ['2026-12-01', '2026-12-01']]) {
        await db.query('UPDATE unidades SET pagado_hasta = $2, suspendida_desde = $3 WHERE id = $1', [casa, pagado, suspendida]);
        await db.query("UPDATE tags SET pagado_hasta = $2, suspendido_desde = $3 WHERE unidad_id = $1 AND estado_admin = 'activo'", [casa, pagado, suspendida]);
        const filas = await todas('');
        for (const f of filas) await comparar(f);
        estados.push(filas.find((f) => f.id === x.ids.titulares.maria)?.estado as string);
      }
      expect(estados).toEqual(['al_corriente', 'moroso', 'suspendido']);
    } finally {
      await db.end();
      await x.cerrar();
      ({ e, db } = anterior);
    }
  });

  it('AC-2: recorrer las páginas da cada titular activo una vez, en orden, con nombres repetidos y sin unidad', async () => {
    const unidades = (await db.query('SELECT id FROM unidades WHERE privada_id = $1 ORDER BY clave', [norte])).rows.map((x) => x.id as string);
    for (let i = 0; i < 40; i++) await titular(`Repetido ${i % 3}`, i % 4 ? [{ pagado: i % 5 ? '2026-12-01' : '2026-09-01' }] : [], i % 2 ? { tipo: 'residente', unidad: unidades[i % unidades.length] } : {});
    const esperados = (await db.query("SELECT id FROM titulares WHERE privada_id = $1 AND estado = 'activo' ORDER BY id", [norte])).rows.map((x) => x.id as string);
    const rango = ['moroso', 'suspendido', 'sin_pagos', 'al_corriente', 'sin_tag'];
    const clave = { nombre: (f: Fila) => f.nombre, unidad: (f: Fila) => f.unidad, estado: (f: Fila) => f.estado };
    for (const orden of ['nombre', 'unidad', 'estado'] as const) {
      let subiendo: (string | null)[] = [];
      for (const direccion of ['asc', 'desc']) {
        const filas = await todas(`orden=${orden}&direccion=${direccion}`);
        expect(filas.map((f) => f.id).sort()).toEqual(esperados);
        // Dentro de un empate, por id; los de sin unidad, siempre al final. Los grupos no se repiten salteados.
        const claves = filas.map((f) => clave[orden](f));
        const grupos = claves.filter((c, i) => i === 0 || c !== claves[i - 1]);
        expect(new Set(grupos).size).toBe(grupos.length);
        filas.forEach((f, i) => i > 0 && claves[i] === claves[i - 1] && expect(filas[i - 1].id < f.id).toBe(true));
        if (orden === 'unidad') expect(grupos.at(-1)).toBeNull();
        // `desc` es `asc` al revés, salvo los de sin unidad, que no se mueven del final.
        const conValor = grupos.filter((c) => c !== null);
        if (direccion === 'asc') subiendo = conValor;
        else expect(conValor).toEqual([...subiendo].reverse());
        if (orden !== 'estado' && direccion === 'asc') expect(conValor.indexOf(orden === 'nombre' ? 'Repetido 0' : 'UNO-A-101')).toBeLessThan(conValor.indexOf(orden === 'nombre' ? 'Repetido 2' : 'UNO-B-204'));
        if (orden === 'estado') expect(grupos).toEqual((direccion === 'asc' ? rango : [...rango].reverse()).filter((x) => grupos.includes(x)));
      }
    }
    expect(await lista('pagina=999')).toMatchObject({ items: [], total: esperados.length, pagina: 999, tamano: 25 });
    expect((await lista()).items).toHaveLength(25);
  });

  it('AC-2: un titular de otra privada nunca sale, tampoco al administrador', async () => {
    const sur = e.ids.privadas.sur;
    const ajeno = await titular('Ajeno Delsur', [{ pagado: '2026-01-01' }, { suspendido: '2026-12-01' }], { privada: sur });
    const deSur = [ajeno, e.ids.titulares.sur].sort();
    for (const u of ['caja.norte', 'super.norte', 'admin.demo', 'caja.ambas']) {
      const ids = (await todas('', u, 50)).map((f) => f.id);
      expect([u, ids.filter((id) => deSur.includes(id))]).toEqual([u, []]);
      expect([u, await lista('q=delsur', u)]).toEqual([u, { items: [], total: 0, morosos: 0, suspendidos: 0, pagina: 1, tamano: 25 }]);
    }
    // El mismo número de TAG existe en las dos privadas: cada una ve al suyo.
    expect((await lista('q=10000001', 'admin.demo')).items.map((f) => f.id)).toEqual([e.ids.titulares.maria]);
    expect((await lista('q=10000001', 'caja.sur')).items.map((f) => f.id)).toEqual([e.ids.titulares.sur]);
    expect((await todas('', 'caja.sur')).map((f) => f.id).sort()).toEqual(deSur);
    // Al cambiar de privada, el administrador ve solo la otra.
    await e.api('admin.demo').put(`${V}/sesion/privada`, { privadaId: sur });
    expect((await todas('', 'admin.demo')).map((f) => f.id).sort()).toEqual(deSur);
  });

  it('AC-3: la respuesta solo trae los campos del contrato; los parámetros malos son 400 y sin sesión, 401', async () => {
    const p = await lista('tamano=50');
    expect(Object.keys(p).sort()).toEqual(['items', 'morosos', 'pagina', 'suspendidos', 'tamano', 'total']);
    for (const f of p.items) {
      expect(Object.keys(f).sort()).toEqual(['accesoPadresSuspendido', 'estado', 'id', 'nombre', 'tags', 'tagsActivos', 'tagsMorosos', 'tagsSuspendidos', 'tagsTotal', 'tipo', 'unidad']);
      expect(f.tags.length).toBe(Math.min(2, f.tagsTotal));
    }
    for (const mala of ['tamano=51', 'tamano=0', 'pagina=0', 'pagina=1.5', 'estado=al_corriente', 'tipo=otro', 'orden=celular', 'direccion=x', `q=${'a'.repeat(101)}`, 'privada=todas']) {
      expect([mala, (await e.api('caja.norte').get(`${V}/titulares?${mala}`)).status]).toEqual([mala, 400]);
    }
    expect((await cliente(e.app).get(`${V}/titulares`)).status).toBe(401);
  });
});
