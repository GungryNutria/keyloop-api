import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { conDesde, esperarBloqueo, escenarioHttp } from './arnes';

/** SCRUM-85, etapa 3: dos personas editando a la vez no se pisan. A y B son dos peticiones reales, cada una en su transacción. Datos inventados. */
describe('editar con `visto` (SCRUM-85)', () => {
  const V = '/api/v1';
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db!: Client;
  type Json = ReturnType<typeof JSON.parse>;
  type Respuesta = { status: number; body: Json };
  let n = 0;
  const celular = () => `87185${String(++n).padStart(5, '0')}`;

  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte']);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
  });
  afterAll(async () => {
    await db.end();
    await e.cerrar();
  });

  const A = () => e.api('super.norte');
  const B = () => e.api('admin.demo');
  const fila = async (tabla: string, id: string) => (await db.query(`SELECT * FROM ${tabla} WHERE id = $1`, [id])).rows[0] as Json;
  /** Las dos peticiones llegan con la fila del titular tomada: ambas ya leyeron lo viejo, y al soltarla pasan en el orden en que llegaron. */
  const aLaVez = async (titularId: string, a: () => PromiseLike<unknown>, b: () => PromiseLike<unknown>): Promise<[Respuesta, Respuesta]> => {
    await db.query('BEGIN');
    try {
      await db.query('SELECT 1 FROM titulares WHERE id = $1 FOR UPDATE', [titularId]);
      const pa = Promise.resolve(a());
      await esperarBloqueo(db);
      const pb = Promise.resolve(b());
      await esperarBloqueo(db, 2);
      await db.query('COMMIT');
      return (await Promise.all([pa, pb])) as [Respuesta, Respuesta];
    } catch (x) {
      await db.query('ROLLBACK');
      throw x;
    }
  };
  const proveedor = async () => {
    const r = await A().post(`${V}/titulares`, { tipo: 'proveedor', nombre: 'Prueba Uno', celular: celular(), correo: 'uno@demo.test', razonSocial: 'Taller Uno' });
    expect(r.status).toBe(201);
    return r.body as Json;
  };
  const casa = async () => (await db.query("SELECT id FROM unidades WHERE privada_id = $1 ORDER BY id", [e.ids.privadas.norte])).rows.map((x) => x.id as string);

  /** Lo que se edita: la ruta, sus tres valores de un mismo campo y cómo queda en la base. */
  const casos = {
    titular: async () => {
      const t = await proveedor();
      return { titularId: t.id as string, campo: 'nombre', visto: 'Prueba Uno', a: 'Prueba Dos', b: 'Prueba Tres', manda: (c: ReturnType<typeof A>, d: object) => c.patch(`${V}/titulares/${t.id}`, d), actual: async () => (await fila('titulares', t.id)).nombre };
    },
    nota: async () => {
      const t = await proveedor();
      return { titularId: t.id as string, campo: 'nota', visto: null, a: 'Paga el lunes', b: 'Paga el martes', manda: (c: ReturnType<typeof A>, d: object) => c.put(`${V}/titulares/${t.id}/nota`, d), actual: async () => (await fila('titulares', t.id)).nota };
    },
    vehiculo: async () => {
      const t = await proveedor();
      const r = await A().post(`${V}/titulares/${t.id}/vehiculos`, { marcaModelo: 'Auto', placas: 'AAA-111' });
      const id = r.body.vehiculos[0].id as string;
      return { titularId: t.id as string, campo: 'placas', visto: 'AAA-111', a: 'BBB-222', b: 'CCC-333', manda: (c: ReturnType<typeof A>, d: object) => c.patch(`${V}/vehiculos/${id}`, d), actual: async () => (await fila('vehiculos', id)).placas };
    },
    tag: async () => {
      const id = e.ids.tags['norte:10000002'];
      const { titular_id: titularId } = await fila('tags', id);
      const auto = async () => (await A().post(`${V}/titulares/${titularId}/vehiculos`, { marcaModelo: 'Auto', placas: `T-${++n}` })).body.vehiculos.map((v: { id: string }) => v.id) as string[];
      const antes = await auto();
      const visto = (await fila('tags', id)).vehiculo_id as string | null;
      const [a, b] = [...new Set([...(await auto()), ...(await auto())])].filter((x) => x !== visto && !antes.includes(x));
      return { titularId: titularId as string, campo: 'vehiculoId', visto, a, b, manda: (c: ReturnType<typeof A>, d: object) => c.patch(`${V}/tags/${id}`, d), actual: async () => (await fila('tags', id)).vehiculo_id };
    },
  };

  it('AC-3.1: A cambia el nombre y B, con la ficha vieja, el correo: quedan los dos, también en la búsqueda', async () => {
    const t = await proveedor();
    const [a, b] = await aLaVez(t.id,
      () => A().patch(`${V}/titulares/${t.id}`, { nombre: 'Zutano Nuevo', visto: { nombre: t.nombre } }),
      () => B().patch(`${V}/titulares/${t.id}`, { correo: 'dos@demo.test', razonSocial: 'Taller Dos', visto: { correo: t.correo, razonSocial: t.razonSocial } }));
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(b.body).toMatchObject({ nombre: 'Zutano Nuevo', correo: 'dos@demo.test' });
    const f = await fila('titulares', t.id);
    expect(f).toMatchObject({ nombre: 'Zutano Nuevo', correo: 'dos@demo.test', razon_social: 'Taller Dos' });
    expect(f.busqueda).toContain('zutano nuevo taller dos');
  });

  it('AC-3.1 en vehículo: A cambia la marca y B las placas: quedan las dos', async () => {
    const t = await proveedor();
    const id = (await A().post(`${V}/titulares/${t.id}/vehiculos`, { marcaModelo: 'Auto', placas: 'AAA-111' })).body.vehiculos[0].id as string;
    const [a, b] = await aLaVez(t.id,
      () => A().patch(`${V}/vehiculos/${id}`, { marcaModelo: 'Camioneta', visto: { marcaModelo: 'Auto' } }),
      () => B().patch(`${V}/vehiculos/${id}`, { placas: 'BBB-222', visto: { placas: 'AAA-111' } }));
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(await fila('vehiculos', id)).toMatchObject({ marca_modelo: 'Camioneta', placas: 'BBB-222' });
  });

  describe.each(Object.keys(casos) as (keyof typeof casos)[])('%s', (que) => {
    it('AC-3.2 y AC-3.5: el segundo recibe 409 con el campo y lo de ahora; queda lo de A y una sola línea en la bitácora', async () => {
      const c = await casos[que]();
      const lineas = async () => (await db.query("SELECT count(*)::int AS n FROM bitacora WHERE accion IN ('editar', 'nota')")).rows[0].n as number;
      const antes = await lineas();
      const [a, b] = await aLaVez(c.titularId, () => c.manda(A(), { [c.campo]: c.a, visto: { [c.campo]: c.visto } }), () => c.manda(B(), { [c.campo]: c.b, visto: { [c.campo]: c.visto } }));
      expect([a.status, b.status, b.body.codigo]).toEqual([200, 409, 'TITULAR_CAMBIO']);
      expect(b.body.detalles).toEqual({ campos: [c.campo], vigentes: { [c.campo]: c.a } });
      expect(await c.actual()).toBe(c.a);
      expect(await lineas()).toBe(antes + 1);
      // Con lo de ahora a la vista, B sí guarda.
      expect((await c.manda(B(), { [c.campo]: c.b, visto: { [c.campo]: c.a } })).status).toBe(200);
      expect(await c.actual()).toBe(c.b);
    });

    it('AC-3.3: el mismo guardado dos veces, a la vez y después, no da 409', async () => {
      const c = await casos[que]();
      const d = { [c.campo]: c.a, visto: { [c.campo]: c.visto } };
      const [a, b] = await aLaVez(c.titularId, () => c.manda(A(), d), () => c.manda(A(), d));
      expect([a.status, b.status, (await c.manda(A(), d)).status]).toEqual([200, 200, 200]);
      expect(await c.actual()).toBe(d[c.campo]);
    });

    it('AC-3.4: sin `visto` no se revisa: gana el último, como hoy', async () => {
      const c = await casos[que]();
      const [a, b] = await aLaVez(c.titularId, () => c.manda(A(), { [c.campo]: c.a }), () => c.manda(B(), { [c.campo]: c.b }));
      expect([a.status, b.status]).toEqual([200, 200]);
      expect(await c.actual()).toBe(c.b);
    });

    it('un campo desconocido en `visto` es 400', async () => {
      const c = await casos[que]();
      expect((await c.manda(A(), { [c.campo]: c.a, visto: { otro: 'x' } })).status).toBe(400);
    });
  });

  it('el celular: 409 con el número de ahora; el mismo cambio dos veces a la vez no; el provisional se ve como vacío', async () => {
    const t = await proveedor();
    const [x, y] = [celular(), celular()];
    const pide = (c: ReturnType<typeof A>, nuevo: string, visto: string | null) => c.patch(`${V}/titulares/${t.id}`, { celular: nuevo, visto: { celular: visto } });
    const [a, b] = await aLaVez(t.id, () => pide(A(), x, t.celular), () => pide(B(), y, t.celular));
    expect([a.status, b.status, b.body.codigo, b.body.detalles]).toEqual([200, 409, 'TITULAR_CAMBIO', { campos: ['celular'], vigentes: { celular: x } }]);
    await db.query("UPDATE titulares SET celular = '0000000000' WHERE id = $1", [t.id]);
    expect((await A().get(`${V}/titulares/${t.id}`)).body).toMatchObject({ celular: null, telefonoProvisional: true });
    expect((await pide(B(), y, null)).status).toBe(200);
  });

  it.each(['residente', 'proveedor'])('el celular de un %s: guardar dos veces a la vez el mismo cambio no da 409', async (tipo) => {
    const extra = tipo === 'residente' ? { unidadId: (await casa())[0] } : {};
    const r = await A().post(`${V}/titulares`, { tipo, nombre: 'Prueba Doble', celular: celular(), ...extra });
    expect(r.status).toBe(201);
    const nuevo = celular();
    const manda = () => A().patch(`${V}/titulares/${r.body.id}`, { celular: nuevo, visto: { celular: r.body.celular } });
    // En el residente el segundo espera el candado `cuenta:` del primero; en el proveedor, la fila.
    const [a, b] = await aLaVez(r.body.id, manda, manda);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect((await fila('titulares', r.body.id)).celular).toBe(nuevo);
  });

  it('la casa del TAG: con una casa vista que ya no es, 409 y no se mueve', async () => {
    const id = e.ids.tags['norte:10000002'];
    const { unidad_id: actual } = await fila('tags', id);
    const otra = (await casa()).find((x) => x !== actual) as string;
    const r = await A().patch(`${V}/tags/${id}`, { unidadId: otra, visto: { unidadId: randomUUID() } });
    expect([r.status, r.body.codigo, r.body.detalles]).toEqual([409, 'TITULAR_CAMBIO', { campos: ['unidadId'], vigentes: { unidadId: actual } }]);
    expect((await fila('tags', id)).unidad_id).toBe(actual);
    expect((await A().patch(`${V}/tags/${id}`, { unidadId: randomUUID() })).status).toBe(404);
  });

  it('cobrar mientras se edita al titular, su nota, su vehículo y su TAG: sin bloqueo mutuo ni 500', async () => {
    const maria = e.ids.titulares.maria;
    const tag = e.ids.tags['norte:10000002'];
    const { unidad_id: unidadId } = await fila('titulares', maria);
    const vehiculo = (await A().post(`${V}/titulares/${maria}/vehiculos`, { marcaModelo: 'Auto', placas: 'DDD-444' })).body.vehiculos.at(-1).id as string;
    for (let i = 0; i < 6; i++) {
      const cobro = await conDesde(e.api('caja.norte'), { titularId: maria, metodo: 'efectivo', totalEsperadoCentavos: 0, renglones: [{ tagId: tag, esquema: 'mensual', meses: 1 }] });
      const previa = await e.api('caja.norte').post(`${V}/cobro/vista-previa`, { titularId: maria, metodo: 'efectivo', renglones: cobro.renglones });
      expect(previa.status).toBe(200);
      const rs = (await Promise.all([
        e.api('caja.norte').post(`${V}/tickets`, { ...cobro, totalEsperadoCentavos: previa.body.totalCentavos }).set('Idempotency-Key', randomUUID()),
        A().patch(`${V}/titulares/${maria}`, { comentarios: `Vuelta ${i}` }),
        B().put(`${V}/titulares/${maria}/nota`, { nota: `Nota ${i}` }),
        A().patch(`${V}/vehiculos/${vehiculo}`, { marcaModelo: `Auto ${i}` }),
        B().patch(`${V}/tags/${tag}`, { unidadId, vehiculoId: vehiculo }),
      ])) as Respuesta[];
      expect(rs.map((r) => [r.status, r.body.codigo])).toEqual([[201, undefined], [200, undefined], [200, undefined], [200, undefined], [200, undefined]]);
    }
  });
});
