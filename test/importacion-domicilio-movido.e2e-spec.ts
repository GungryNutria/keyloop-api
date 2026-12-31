import ExcelJS from 'exceljs';
import { Client } from 'pg';
import { esperarBloqueo, escenarioHttp } from './arnes';

const V = '/api/v1';
type Celda = string | null;
type Hojas = Record<string, Celda[][]>;
type Ref = { nivel: string; id: string };
const DOM = ['colonia', 'calle', 'edificio', 'interior', 'dentro_fraccionamiento'];
const TIT = ['clave_externa', 'tipo', 'nombre', 'colonia', 'calle', 'edificio', 'interior', 'tenencia'];
const CAMBIO = [409, 'DOMICILIO_CAMBIO'];

/** Spec 058 (E2 con E4): el administrador cambia un nivel entre la vista previa y la confirmación. Todo es inventado. */
describe('importar después de mover, renombrar, juntar o dar de baja (spec 058)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  let olmo: string;
  let fresno: string;
  const admin = () => e.api('admin.demo');
  const filas = async (sql: string, p: unknown[] = []) => (await db.query(sql, p)).rows;
  const ok = async (r: PromiseLike<{ status: number; body: { codigo?: string; id: string } }>): Promise<string> => {
    const x = await r;
    expect([x.status < 300, x.body.codigo]).toEqual([true, undefined]);
    return x.body.id;
  };
  const colonia = (nombre: string) => ok(admin().post(`${V}/colonias`, { nombre }));
  const calle = (nombre: string, claveCorta: string, coloniaId?: string) => ok(admin().post(`${V}/calles`, { nombre, claveCorta, coloniaId }));
  const edificio = (calleId: string, nombre: string) => ok(admin().post(`${V}/calles/${calleId}/edificios`, { nombre }));
  const casa = (calleId: string, edificioId: string, interior: string) => ok(admin().post(`${V}/unidades`, { calleId, edificioId, interior }));
  const pedidoDe = async (origen: Ref, destino: Ref, juntar: { origenId: string; destinoId: string }[] = []) => {
    const d = { movimientos: [{ origen, destino }], juntar };
    const v = await admin().post(`${V}/domicilios/mover/vista-previa`, d);
    expect([v.status, v.body.listo]).toEqual([200, true]);
    return { ...d, huella: v.body.huella };
  };
  const mover = async (...x: Parameters<typeof pedidoDe>) => ok(admin().post(`${V}/domicilios/mover`, await pedidoDe(...x)));
  const subir = async (hojas: Hojas): Promise<string> => {
    const libro = new ExcelJS.Workbook();
    for (const [nombre, datos] of Object.entries(hojas)) libro.addWorksheet(nombre).addRows(datos);
    const r = await admin().enviarArchivo(`${V}/importaciones`, Buffer.from(await libro.xlsx.writeBuffer()), 'domicilios.xlsx');
    expect([r.status, r.body.errores]).toEqual([201, []]);
    return r.body.id;
  };
  const confirmar = async (id: string) => {
    const r = await admin().post(`${V}/importaciones/${id}/confirmar`);
    return [r.status, r.body.codigo];
  };
  /** Todas las tablas que escribe una importación, y su propio estado. */
  const foto = async () => {
    const res: Record<string, string> = {};
    for (const t of ['colonias', 'calles', 'edificios', 'unidades', 'titulares', 'vehiculos', 'tags', 'bitacora', 'importaciones']) res[t] = (await filas(`SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) AS h FROM ${t} x`))[0].h;
    return res;
  };
  const persona = (clave: string, calleNombre: string, ed: string, interior: string): Celda[] => [clave, 'residente', `Persona ${clave}`, null, calleNombre, ed, interior, 'propietario'];
  /** Las dos formas de traer una casa nueva: con su gente (privada sin colonias) y en la hoja Domicilios. Y solo «dentro», sin casas nuevas. */
  const lasTres = async (ed: string) => [
    await subir({ Titulares: [TIT, persona('N-1', 'Olmo', ed, '9')] }),
    await subir({ Domicilios: [DOM, [null, 'Olmo', ed, '9', null]] }),
    await subir({ Domicilios: [DOM, [null, 'Olmo', ed, '1', 'Sí']] }),
  ];

  beforeEach(async () => {
    e = await escenarioHttp(['admin.demo', 'caja.norte']);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
  });
  afterEach(async () => {
    await db.end();
    await e.cerrar();
  });

  describe.each(['por_tag', 'por_unidad'])('privada %s', (modalidad) => {
    beforeEach(async () => {
      if (modalidad === 'por_unidad') await db.query("UPDATE privadas SET modalidad_cobro = 'por_unidad' WHERE id = $1", [e.ids.privadas.norte]);
      expect((await filas('SELECT modalidad_cobro AS m FROM privadas WHERE id = $1', [e.ids.privadas.norte]))[0].m).toBe(modalidad);
      olmo = await calle('Olmo', 'OLM');
      fresno = await calle('Fresno', 'FRE');
    });

    const cambios: [string, (torre: string) => Promise<unknown>][] = [
      ['mover el edificio', (t) => mover({ nivel: 'edificio', id: t }, { nivel: 'calle', id: fresno })],
      ['moverlo y crear otro con su nombre', async (t) => { await mover({ nivel: 'edificio', id: t }, { nivel: 'calle', id: fresno }); await casa(olmo, await edificio(olmo, 'Torre C'), '5'); }],
      ['renombrar el edificio', (t) => ok(admin().patch(`${V}/edificios/${t}`, { nombre: 'Torre K' }))],
      ['juntarlo con otro', async (t) => mover({ nivel: 'edificio', id: t }, { nivel: 'edificio', id: await edificio(olmo, 'Torre D') })],
      ['dar de baja el edificio', (t) => ok(admin().post(`${V}/edificios/${t}/baja`, { incluirVacios: true }))],
      ['renombrar la calle', () => ok(admin().patch(`${V}/calles/${olmo}`, { nombre: 'Olmo Viejo' }))],
      ['que otra calle tome su nombre', async () => { await ok(admin().patch(`${V}/calles/${olmo}`, { nombre: 'Olmo Viejo' })); await edificio(await calle('Olmo', 'OL2'), 'Torre C'); }],
    ];
    it.each(cambios)('%s: 409 y no se guarda nada', async (_, cambiar) => {
      const torre = await edificio(olmo, 'Torre C');
      await casa(olmo, torre, '1');
      const previas = await lasTres('torre c');
      await cambiar(torre);
      const antes = await foto();
      for (const id of previas) expect(await confirmar(id)).toEqual(CAMBIO);
      expect(await foto()).toEqual(antes);
    });

    it.each(['mover', 'confirmar'])('mover y confirmar a la vez, primero %s: queda una sola Torre C', async (primero) => {
      const torre = await edificio(olmo, 'Torre C');
      await casa(olmo, torre, '1');
      const id = await subir({ Titulares: [TIT, persona('N-1', 'Olmo', 'Torre C', '9')] });
      const pedido = await pedidoDe({ nivel: 'edificio', id: torre }, { nivel: 'calle', id: fresno });
      const pedir: Record<string, () => Promise<unknown[]>> = {
        confirmar: () => confirmar(id),
        mover: async () => { const r = await admin().post(`${V}/domicilios/mover`, pedido); return [r.status, r.body.codigo]; },
      };
      // Las dos esperan el mismo candado, que Postgres da en orden de llegada.
      const tx = new Client({ connectionString: e.base.urlAdmin });
      await tx.connect();
      const r: Record<string, Promise<unknown[]>> = {};
      try {
        await tx.query('BEGIN');
        await tx.query("SELECT pg_advisory_xact_lock(hashtext('domicilios:' || $1::text))", [e.ids.privadas.norte]);
        for (const [n, k] of [primero, primero === 'mover' ? 'confirmar' : 'mover'].entries()) {
          r[k] = pedir[k]();
          await esperarBloqueo(db, n + 1);
        }
        await tx.query('COMMIT');
      } finally {
        await tx.end();
      }
      const casas = () => filas("SELECT u.interior, u.edificio_id = $1 AS suya, u.calle_id FROM unidades u JOIN edificios x ON x.id = u.edificio_id WHERE x.nombre_norm = 'c' ORDER BY 1", [torre]);
      if (primero === 'mover') {
        expect([await r.mover, await r.confirmar]).toEqual([[200, undefined], CAMBIO]);
        expect(await casas()).toEqual([{ interior: '1', suya: true, calle_id: fresno }]);
      } else {
        // Entró una casa después de su vista previa: el movimiento la vuelve a pedir.
        expect([await r.confirmar, (await r.mover)[0]]).toEqual([[200, undefined], 409]);
        expect(await casas()).toEqual([{ interior: '1', suya: true, calle_id: olmo }, { interior: '9', suya: true, calle_id: olmo }]);
      }
      expect(await filas("SELECT count(*)::int AS n FROM edificios WHERE nombre_norm = 'c'")).toEqual([{ n: 1 }]);
    });
  });

  it('un edificio que no existía y la caja agrega mientras tanto se usa; una vista previa sin los ids sigue sirviendo', async () => {
    olmo = await calle('Olmo', 'OLM');
    const nuevo = await subir({ Titulares: [TIT, persona('N-1', 'Olmo', 'Torre C', '9')] });
    await casa(olmo, await edificio(olmo, 'Torre C'), '1');
    expect(await confirmar(nuevo)).toEqual([200, undefined]);
    const anterior = await subir({ Domicilios: [DOM, [null, 'Olmo', 'Torre C', '10', 'Sí']] });
    await db.query(
      `UPDATE importaciones SET resultado = resultado || jsonb_build_object('plan', (resultado -> 'plan') || jsonb_build_object(
         'edificios', (SELECT jsonb_agg(x - 'calleId' - 'edificioId') FROM jsonb_array_elements(resultado #> '{plan,edificios}') x),
         'unidades', (SELECT jsonb_agg(x - 'calleId' - 'edificioId') FROM jsonb_array_elements(resultado #> '{plan,unidades}') x))) WHERE id = $1`, [anterior]);
    expect(await confirmar(anterior)).toEqual([200, undefined]);
    expect(await filas("SELECT e.nombre, e.dentro_fraccionamiento AS dentro, array_agg(u.interior ORDER BY u.creado_en) AS casas FROM edificios e JOIN unidades u ON u.edificio_id = e.id WHERE e.calle_id = $1 GROUP BY e.id", [olmo])).toEqual([{ nombre: 'Torre C', dentro: true, casas: ['1', '9', '10'] }]);
  });

  describe('colonias', () => {
    let lomas: string;
    let pinos: string;
    beforeEach(async () => {
      [lomas, pinos] = [await colonia('Las Lomas'), await colonia('Los Pinos')];
    });
    const cambios: [string, () => Promise<unknown>][] = [
      ['mover la calle a otra', () => mover({ nivel: 'calle', id: olmo }, { nivel: 'colonia', id: pinos })],
      ['renombrar la colonia', () => ok(admin().patch(`${V}/colonias/${lomas}`, { nombre: 'Lomas Altas' }))],
      ['que otra colonia tome su nombre', async () => { await ok(admin().patch(`${V}/colonias/${lomas}`, { nombre: 'Lomas Altas' })); await ok(admin().patch(`${V}/colonias/${pinos}`, { nombre: 'Las Lomas' })); }],
      ['pasar sus calles a otra y darla de baja', async () => { await mover({ nivel: 'calle', id: olmo }, { nivel: 'colonia', id: pinos }); await ok(admin().post(`${V}/colonias/${lomas}/baja`)); }],
      ['dar de baja la colonia', () => ok(admin().post(`${V}/colonias/${lomas}/baja`, { incluirVacios: true }))],
    ];
    it.each(cambios)('%s: 409 y no se guarda nada', async (nombre, cambiar) => {
      olmo = await calle('Olmo', 'OLM', lomas);
      await casa(olmo, await edificio(olmo, 'Torre C'), '1');
      const previas = [await subir({ Domicilios: [DOM, ['Las Lomas', 'Olmo', 'Torre C', '9', null]] })];
      // Una calle nueva solo depende de su colonia.
      if (nombre !== 'mover la calle a otra') previas.push(await subir({ Domicilios: [DOM, ['Las Lomas', 'Sauce', 'Torre A', '1', null]] }), await subir({ Calles: [['nombre', 'clave_corta', 'colonia'], ['Encino', 'ENC', 'Las Lomas']] }));
      await cambiar();
      const antes = await foto();
      for (const id of previas) expect([id, await confirmar(id)]).toEqual([id, CAMBIO]);
      expect(await foto()).toEqual(antes);
    });
  });
});
