import { Client } from 'pg';
import type { QueryRunner } from 'typeorm';
import { CicloUnico1797278200000 } from '../src/db/migraciones/1797278200000-ciclo-unico';
import { escenarioHttp, esperarBloqueo, textoPdf } from './arnes';

/** Spec 028 (S9 a S11): un solo ciclo escolar por privada, con inicio y fin configurables. F1 trae 2026-2027 y 2027-2028; hoy es 2026-12-05. */
const V = '/api/v1';
const RUTA = `${V}/ciclos/actual`;

describe('ciclo escolar único (spec 028)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  let folioViejo: string;
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte']);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
  });
  afterAll(async () => {
    await db.end();
    await e.cerrar();
  });
  const guardar = (inicio: unknown, fin: unknown, u = 'admin.demo') => e.api(u).put(RUTA, { inicio, fin });
  const actual = async (u = 'caja.norte') => (await e.api(u).get(RUTA)).body.ciclo;
  const filas = async () => (await db.query("SELECT nombre, inicio::text, fin::text, retirado_en IS NOT NULL AS retirado FROM ciclos_escolares WHERE privada_id = $1 ORDER BY creado_en, inicio", [e.ids.privadas.norte])).rows;
  const bitacora = async () => (await db.query("SELECT accion, antes, despues FROM bitacora WHERE entidad = 'ciclo' ORDER BY id")).rows;
  const sugerida = async () => (await e.api('caja.norte').get(`${V}/cobro/propuesta?titularId=${e.ids.titulares.luis}`)).body.renglones[0].vigenteHastaSugerida;
  const huella = async () => (await db.query("SELECT (SELECT md5(string_agg(t::text, '|' ORDER BY id)) FROM tags t) AS tags, (SELECT md5(string_agg(k::text, '|' ORDER BY id)) FROM tickets k) AS tickets, (SELECT md5(string_agg(r::text, '|' ORDER BY id)) FROM ticket_renglones r) AS renglones")).rows[0];
  const pdf = async (id: string) => textoPdf((await e.api('caja.norte').get(`${V}/tickets/${id}/pdf?formato=carta`).buffer(true).parse((res, cb) => {
    const trozos: Buffer[] = [];
    res.on('data', (c: Buffer) => trozos.push(c));
    res.on('end', () => cb(null, Buffer.concat(trozos)));
  })).body as Buffer);
  const cobrar = async (vigenteHasta: string, llave: string) => {
    const cuerpo = { titularId: e.ids.titulares.luis, metodo: 'efectivo', renglones: [{ tagId: e.ids.tags['norte:10000020'], esquema: 'ciclo', vigenteHasta }] };
    const previa = await e.api('caja.norte').post(`${V}/cobro/vista-previa`, cuerpo);
    const r = await e.api('caja.norte').post(`${V}/tickets`, { ...cuerpo, totalEsperadoCentavos: previa.body.totalCentavos }).set('Idempotency-Key', llave);
    expect(r.status).toBe(201);
    return r.body.id as string;
  };

  it('S11: con varios guardados muestra el que contiene hoy, a los tres roles', async () => {
    for (const u of ['caja.norte', 'super.norte', 'admin.demo']) expect(await actual(u)).toMatchObject({ nombre: '2026-2027', inicio: '2026-08-01', fin: '2027-07-31' });
  });

  it('solo el administrador lo guarda; el fin va después del inicio y las fechas deben existir', async () => {
    for (const u of ['caja.norte', 'super.norte']) expect((await guardar('2026-08-31', '2027-07-09', u)).status).toBe(403);
    for (const [i, f, campo] of [['2027-07-09', '2026-08-31', 'fin'], ['2027-07-09', '2027-07-09', 'fin'], ['2027-02-30', '2027-07-09', 'inicio'], ['2026-08-31', undefined, 'fin']]) {
      const r = await guardar(i, f);
      expect([r.status, r.body.codigo, r.body.campos[0].campo]).toEqual([400, 'VALIDACION', campo]);
    }
    expect(await bitacora()).toEqual([]);
  });

  it('S9 a S11: guardar fechas que se traslapan con un ciclo que no se muestra no da 409, deja uno solo y no toca tickets ni lo pagado', async () => {
    folioViejo = await cobrar('2028-07-31', 'ciclo-1'); // renovación que cae en el 2027-2028 de F1
    const [antesPdf, antes] = [await pdf(folioViejo), await huella()];
    expect(antesPdf).toContain('2027-2028');

    const r = await guardar('2026-08-31', '2028-01-31'); // se traslapa con los dos de F1
    expect([r.status, r.body.ciclo]).toEqual([200, expect.objectContaining({ nombre: '2026-2028', inicio: '2026-08-31', fin: '2028-01-31' })]);
    expect(await actual()).toEqual(r.body.ciclo);
    expect(await filas()).toEqual([
      { nombre: '2026-2027', inicio: '2026-08-01', fin: '2027-07-31', retirado: true },
      { nombre: '2027-2028', inicio: '2027-08-01', fin: '2028-07-31', retirado: true },
      { nombre: '2026-2028', inicio: '2026-08-31', fin: '2028-01-31', retirado: false },
    ]);
    // La web de producción lista solo el que se usa y sigue pudiendo agregar.
    expect((await e.api('caja.norte').get(`${V}/ciclos`)).body).toEqual([r.body.ciclo]);
    expect(await huella()).toEqual(antes);
    expect(await pdf(folioViejo)).toBe(antesPdf);
    const [b] = await bitacora();
    expect([b.accion, b.antes.fin, b.despues.fin, b.despues.retirados.length]).toEqual(['editar', '2027-07-31', '2028-01-31', 2]);
  });

  it('el que se guarda es el que se muestra aunque empiece en el futuro; repetirlo no escribe nada', async () => {
    const r = await guardar('2028-08-28', '2030-07-05');
    expect(await actual()).toEqual(r.body.ciclo);
    const n = (await bitacora()).length;
    expect((await guardar('2028-08-28', '2030-07-05')).body).toEqual(r.body);
    const dos = await Promise.all([guardar('2028-08-29', '2029-07-06'), guardar('2028-08-29', '2029-07-06')]);
    expect(dos.map((x) => x.status)).toEqual([200, 200]);
    expect(await bitacora()).toHaveLength(n + 1);
    expect((await filas()).filter((x) => !x.retirado)).toHaveLength(1);
  });

  it('S10: la sugerencia de «Vigente hasta» sale del ciclo guardado; un ticket nuevo imprime ese ciclo y el viejo no cambia', async () => {
    // Luis quedó pagado hasta 2028-07: su renovación empieza el 2028-08-02.
    expect(await sugerida()).toBeNull(); // 2028-08-29 a 2029-07-06 todavía no la contiene
    const antesPdf = await pdf(folioViejo);
    await guardar('2028-08-01', '2029-07-06');
    expect(await sugerida()).toBe('2029-07-06');
    const nuevo = await cobrar('2029-07-06', 'ciclo-2');
    // El 2028-2030, ya retirado al cobrar, también contiene la fecha y es más antiguo: no cuenta.
    expect(await pdf(nuevo)).toContain('2028-2029');
    // Al año siguiente el administrador cambia las fechas: los dos tickets se reimprimen igual.
    const nuevoPdf = await pdf(nuevo);
    await guardar('2029-07-01', '2030-07-05');
    expect([await pdf(nuevo), await pdf(folioViejo)]).toEqual([nuevoPdf, antesPdf]);
  });

  it('una privada nueva copia solo el ciclo que se usa; una sin ciclo da nulo y el primer guardado lo crea', async () => {
    const alta = async (nombre: string, extra: object) => (await e.api('admin.demo').post(`${V}/privadas`, { nombre, organizacionCarga: 'X', folioInicial: 1, zonaHoraria: 'America/Monterrey', modalidadCobro: 'por_tag', ...extra })).body.id as string;
    const copia = await alta('Demo Copia', { copiarConfiguracionDe: e.ids.privadas.norte });
    expect((await db.query('SELECT inicio::text, retirado_en FROM ciclos_escolares WHERE privada_id = $1', [copia])).rows).toEqual([{ inicio: '2029-07-01', retirado_en: null }]);
    await e.api('admin.demo').put(`${V}/sesion/privada`, { privadaId: await alta('Demo Vacía', {}) });
    const n = (await bitacora()).length;
    const vacia = await e.api('admin.demo').get(RUTA);
    expect([vacia.status, vacia.body]).toEqual([200, { ciclo: null }]);
    expect((await guardar('2026-08-31', '2027-07-09')).body.ciclo).toMatchObject({ nombre: '2026-2027' });
    const log = await bitacora();
    expect([log.length, log[n].accion, log[n].antes]).toEqual([n + 1, 'crear', null]);
    await e.api('admin.demo').put(`${V}/sesion/privada`, { privadaId: e.ids.privadas.norte });
    expect(await actual()).toMatchObject({ inicio: '2029-07-01' }); // la otra privada no cambió
  });

  it('B1: un ticket cuya fecha no cubría ningún ciclo se reimprime idéntico aunque después se guarde uno que sí la cubre', async () => {
    const id = await cobrar('2030-07-31', 'ciclo-3'); // el ciclo termina el 2030-07-05
    const antesPdf = await pdf(id);
    expect(antesPdf).toContain('Vigente hasta');
    await guardar('2029-08-01', '2030-08-09');
    expect(await pdf(id)).toBe(antesPdf);
  });

  it('L1: un PATCH que se cruza con el guardado lo espera y responde 404: el ciclo retirado no cambia', async () => {
    const id = (await actual()).id as string;
    const otra = new Client({ connectionString: e.base.urlAdmin });
    await otra.connect();
    try {
      await otra.query('BEGIN');
      await otra.query('SELECT 1 FROM privadas WHERE id = $1 FOR NO KEY UPDATE', [e.ids.privadas.norte]);
      const patch = e.api('admin.demo').patch(`${V}/ciclos/${id}`, { nombre: 'Otro' }).then((r) => r);
      await esperarBloqueo(db);
      await otra.query('UPDATE ciclos_escolares SET retirado_en = clock_timestamp() WHERE id = $1', [id]);
      await otra.query('COMMIT');
      expect((await patch).status).toBe(404);
    } finally {
      await otra.end();
    }
    expect((await db.query('SELECT nombre FROM ciclos_escolares WHERE id = $1', [id])).rows).toEqual([{ nombre: '2029-2030' }]);
    await guardar('2029-08-01', '2030-08-09');
  });

  it('migración: down y up; el down quita los retirados y regresa la regla de traslape completa', async () => {
    const qr = { query: async (sql: string) => (await db.query(sql)).rows } as unknown as QueryRunner;
    const migracion = new CicloUnico1797278200000();
    const antes = await huella();
    await db.query('BEGIN');
    try {
      await migracion.down(qr);
      expect((await db.query('SELECT count(*)::int AS n FROM ciclos_escolares WHERE privada_id = $1', [e.ids.privadas.norte])).rows).toEqual([{ n: 1 }]);
      const def = async () => (await db.query("SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conname = 'ciclos_traslape_ex'")).rows[0].d as string;
      expect(await def()).not.toContain('WHERE');
      await migracion.up(qr);
      expect(await def()).toContain('retirado_en IS NULL');
      expect((await db.query("SELECT relname FROM pg_class WHERE relname IN ('ciclos_escolares', 'ticket_renglones') AND NOT relforcerowsecurity")).rows).toEqual([]);
      expect(await huella()).toEqual(antes);
    } finally {
      await db.query('ROLLBACK');
    }
  });
});
