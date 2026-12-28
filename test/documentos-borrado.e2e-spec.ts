import { Logger } from '@nestjs/common';
import { Client } from 'pg';
import { ALMACEN_ARCHIVOS, AlmacenMemoria, ErrorAlmacen } from '../src/comun/almacen-archivos';
import { hayAlerta } from '../src/core/documentos';
import { LLAVE_CANDADO_BORRADO } from '../src/db/documentos-borrado';
import { BorradoDocumentos } from '../src/modulos/documentos/borrado.job';
import { escenarioHttp } from './arnes';

/** Spec 045 (G6): lo que ya no se usa sale del almacén a los 30 días; lo vigente y lo firmado, nunca. */
const V = '/api/v1';
describe('borrado programado de documentos (spec 045, G6)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  let almacen: AlmacenMemoria;
  let job: BorradoDocumentos;
  let desde = 0;
  const logs: string[] = [];
  beforeAll(async () => {
    process.env.DOCUMENTOS_ALMACEN = 'memoria';
    e = await escenarioHttp(['admin.demo', 'super.norte']);
    delete process.env.DOCUMENTOS_ALMACEN;
    almacen = e.app.get(ALMACEN_ARCHIVOS);
    job = e.app.get(BorradoDocumentos);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
    for (const nivel of ['log', 'warn', 'error'] as const) jest.spyOn(Logger.prototype, nivel).mockImplementation((...x: unknown[]) => void logs.push(x.map(String).join(' ')));
  });
  beforeEach(async () => {
    await db.query('DELETE FROM documentos_titular');
    // La bitácora es de solo inserción: cada prueba mira lo que se anotó después de empezar.
    desde = Number((await db.query('SELECT coalesce(max(id), 0) AS id FROM bitacora')).rows[0].id);
    logs.length = 0;
  });
  afterAll(async () => {
    jest.restoreAllMocks();
    await db.end();
    await e.cerrar();
  });

  let n = 0;
  /** Una fila con su objeto en el almacén; `dias`: hace cuánto se dio de baja o, si nunca quedó activa, cuándo empezó. */
  const documento = async (estado: string, dias: number, x: { origen?: string; privada?: 'norte' | 'sur' } = {}): Promise<string> => {
    const [privada, titular] = x.privada === 'sur' ? [e.ids.privadas.sur, null] : [e.ids.privadas.norte, e.ids.titulares.ana];
    const clave = `k/${++n}.pdf`;
    await almacen.guardar(clave, Buffer.from('%PDF-ficticio'));
    const baja = ['reemplazado', 'eliminado'].includes(estado);
    const activo = baja || estado === 'activo';
    await db.query(
      `INSERT INTO documentos_titular (empresa_id, privada_id, creado_por, titular_id, clase, estado, clave, huella, origen, bytes, creado_en, activo_en, baja_en, baja_por, motivo_baja)
       SELECT p.empresa_id, p.id, $2, coalesce($3::uuid, (SELECT id FROM titulares WHERE privada_id = p.id LIMIT 1)), $4, $5, $6, 'h', $7, 13, now() - make_interval(days => $8),
              CASE WHEN $9 THEN now() - make_interval(days => $8 + 100) END, CASE WHEN $10 THEN now() - make_interval(days => $8) END, CASE WHEN $10 THEN $2::uuid END, CASE WHEN $5 = 'eliminado' THEN 'x' END
       FROM privadas p WHERE p.id = $1`,
      [privada, e.ids.usuarios['admin.demo'], titular, x.origen === 'firma' ? 'reglamento' : estado === 'activo' ? ['ine', 'comprobante_domicilio', 'contrato_arrendamiento'][n % 3] : 'ine', estado, clave, x.origen ?? 'pdf', dias, activo, baja],
    );
    return clave;
  };
  const quedan = async (claves: string[]) => Promise.all(claves.map((c) => almacen.existe(c)));
  const filas = async () => Object.fromEntries((await db.query('SELECT clave, estado, objeto_borrado_en IS NOT NULL AS borrado FROM documentos_titular')).rows.map((f) => [f.clave, [f.estado, f.borrado]]));
  const estado = async (u = 'admin.demo') => (await e.api(u).get(`${V}/documentos/borrado`));

  it('borra lo eliminado, lo reemplazado, lo fallido y lo interrumpido de más de 30 días; lo reciente y lo vigente se quedan', async () => {
    const viejos = [await documento('eliminado', 31), await documento('reemplazado', 31), await documento('fallido', 31), await documento('pendiente', 31), await documento('eliminado', 40, { privada: 'sur' })];
    const seQuedan = [await documento('eliminado', 29), await documento('reemplazado', 29), await documento('fallido', 29), await documento('pendiente', 0), await documento('activo', 400)];
    const r = await job.correr();
    expect(r).toEqual({ borrados: 5, fallidos: 0, vencidos: 0 });
    expect([await quedan(viejos), await quedan(seQuedan)]).toEqual([viejos.map(() => false), seQuedan.map(() => true)]);
    const f = await filas();
    expect(viejos.map((c) => f[c])).toEqual([['eliminado', true], ['reemplazado', true], ['fallido', true], ['fallido', true], ['eliminado', true]]);
    expect(seQuedan.map((c) => f[c][1])).toEqual(seQuedan.map(() => false));
    // El conteo queda en la bitácora de cada privada, sin decir de quién era.
    const b = (await db.query("SELECT privada_id, usuario_id, autor_sistema, entidad, despues FROM bitacora WHERE accion = 'borrar_archivos' AND id > $1 ORDER BY (despues->>'borrados')::int DESC", [desde])).rows;
    expect(b).toEqual([
      { privada_id: e.ids.privadas.norte, usuario_id: null, autor_sistema: 'documentos', entidad: 'documento', despues: { borrados: 4, fallidos: 0, dias: 30 } },
      { privada_id: e.ids.privadas.sur, usuario_id: null, autor_sistema: 'documentos', entidad: 'documento', despues: { borrados: 1, fallidos: 0, dias: 30 } },
    ]);
    // Repetirlo no hace nada ni agrega otra entrada.
    const borrar = jest.spyOn(almacen, 'borrar');
    expect(await job.correr()).toEqual({ borrados: 0, fallidos: 0, vencidos: 0 });
    expect([borrar.mock.calls.length, (await db.query("SELECT 1 FROM bitacora WHERE accion = 'borrar_archivos' AND id > $1", [desde])).rowCount]).toEqual([0, 2]);
    borrar.mockRestore();
  });

  it('un documento firmado nunca se borra, ni reemplazado ni aunque aparezca eliminado; de una firma interrumpida sí se borra lo suelto', async () => {
    const firmados = [await documento('reemplazado', 400, { origen: 'firma' }), await documento('eliminado', 400, { origen: 'firma' }), await documento('activo', 400, { origen: 'firma' })];
    const suelto = await documento('pendiente', 31, { origen: 'firma' });
    expect(await job.correr()).toEqual({ borrados: 1, fallidos: 0, vencidos: 0 });
    expect(await quedan([...firmados, suelto])).toEqual([true, true, true, false]);
  });

  it('va por lotes y termina todos', async () => {
    const claves: string[] = [];
    for (let i = 0; i < 7; i++) claves.push(await documento('eliminado', 31));
    expect(await job.correr({ lote: 3 })).toEqual({ borrados: 7, fallidos: 0, vencidos: 0 });
    expect(await quedan(claves)).toEqual(claves.map(() => false));
  });

  it('si uno falla sigue con los demás, avisa y lo reintenta la siguiente corrida', async () => {
    const claves = [await documento('eliminado', 31), await documento('eliminado', 31), await documento('eliminado', 31)];
    const original = almacen.borrar.bind(almacen);
    const espia = jest.spyOn(almacen, 'borrar').mockImplementation((c) => (c === claves[1] ? Promise.reject(new ErrorAlmacen('borrar', 'HTTP 500')) : original(c)));
    const r = await job.correr();
    expect([r, hayAlerta(r)]).toEqual([{ borrados: 2, fallidos: 1, vencidos: 1 }, true]);
    expect((await estado()).body).toMatchObject({ fallidos: 1, vencidos: 1, alerta: true });
    expect(logs.join('\n')).toMatch(/ALERTA/);
    expect(logs.join('\n')).not.toMatch(/\.pdf|Ana|k\//);
    espia.mockRestore();
    const otra = await job.correr();
    expect([otra, hayAlerta(otra)]).toEqual([{ borrados: 1, fallidos: 0, vencidos: 0 }, false]);
  });

  it('con el almacén caído se detiene pronto en lugar de insistir con todos', async () => {
    for (let i = 0; i < 12; i++) await documento('eliminado', 31);
    const espia = jest.spyOn(almacen, 'borrar').mockImplementation(() => Promise.reject(new ErrorAlmacen('borrar', 'tiempo')));
    expect(await job.correr()).toEqual({ borrados: 0, fallidos: 5, vencidos: 12 });
    expect(espia.mock.calls.length).toBe(5);
    espia.mockRestore();
  });

  it('cinco archivos que siempre fallan no impiden llegar a los demás en las siguientes corridas, ni a los de otra privada', async () => {
    const malos: string[] = [];
    for (let i = 0; i < 5; i++) malos.push(await documento('eliminado', 40));
    // Los malos van primero, por id y por fecha.
    await db.query("UPDATE documentos_titular SET actualizado_en = now() - interval '40 days', id = ('00000000-0000-4000-8000-' || lpad(split_part(split_part(clave, '/', 2), '.', 1), 12, '0'))::uuid");
    const buenos = [await documento('eliminado', 31), await documento('eliminado', 31)];
    const sur = await documento('eliminado', 31, { privada: 'sur' });
    const original = almacen.borrar.bind(almacen);
    const espia = jest.spyOn(almacen, 'borrar').mockImplementation((c) => (malos.includes(c) ? Promise.reject(new ErrorAlmacen('borrar', 'HTTP 403')) : original(c)));
    await job.correr();
    expect(await quedan([sur])).toEqual([false]);
    const r = await job.correr();
    expect([await quedan(buenos), await quedan(malos), hayAlerta(r)]).toEqual([[false, false], malos.map(() => true), true]);
    espia.mockRestore();
    expect(await job.correr()).toEqual({ borrados: 5, fallidos: 0, vencidos: 0 });
  });

  it('un firmado no se puede marcar como borrado, ni con el rol dueño; el suelto de una firma interrumpida sí', async () => {
    const marcar = (clave: string) => db.query('UPDATE documentos_titular SET objeto_borrado_en = now() WHERE clave = $1', [clave]).then(() => null, (x: { constraint: string }) => x.constraint);
    const de = (estadoDoc: string) => documento(estadoDoc, 40, { origen: 'firma' });
    expect([await marcar(await de('reemplazado')), await marcar(await de('eliminado')), await marcar(await de('fallido'))]).toEqual(['documentos_titular_firma_conserva_ck', 'documentos_titular_firma_conserva_ck', null]);
  });

  it('si el borrado se hizo pero no se alcanzó a anotar, la siguiente corrida solo lo anota', async () => {
    const clave = await documento('eliminado', 31);
    await almacen.borrar(clave);
    expect(await job.correr()).toEqual({ borrados: 1, fallidos: 0, vencidos: 0 });
    expect((await filas())[clave]).toEqual(['eliminado', true]);
  });

  it('una subida interrumpida que se borró ya no puede quedar vigente', async () => {
    const clave = await documento('pendiente', 31);
    await job.correr();
    const revivir = db.query("UPDATE documentos_titular SET estado = 'activo', activo_en = now() WHERE clave = $1", [clave]).then(() => null, (x: { constraint: string }) => x.constraint);
    expect(await revivir).toBe('documentos_titular_estado_ck');
  });

  it('si el almacén no tiene los documentos vigentes, es otro almacén: no borra ni anota nada', async () => {
    const vigentes = [await documento('activo', 10), await documento('activo', 10)];
    const viejo = await documento('eliminado', 31);
    for (const c of vigentes) await almacen.borrar(c);
    const r = await job.correr();
    expect([r, hayAlerta(r)]).toEqual(['almacen_equivocado', true]);
    expect([await quedan([viejo]), (await filas())[viejo]]).toEqual([[true], ['eliminado', false]]);
    expect((await estado()).body.alerta).toBe(true);
  });

  it('una corrida a la vez', async () => {
    await documento('eliminado', 31);
    await db.query('SELECT pg_advisory_lock(hashtext($1))', [LLAVE_CANDADO_BORRADO]);
    try {
      const r = await job.correr();
      expect([r, hayAlerta(r)]).toEqual(['ocupado', false]);
    } finally {
      await db.query('SELECT pg_advisory_unlock(hashtext($1))', [LLAVE_CANDADO_BORRADO]);
    }
  });

  it('el administrador ve la última corrida y la alerta si dejó de correr o si algo se pasó de tiempo', async () => {
    await job.correr();
    expect((await estado('super.norte')).body.codigo).toBe('SIN_PERMISO');
    expect((await estado()).body).toEqual({ habilitado: true, ultimaCorridaEn: expect.any(String), borrados: 0, fallidos: 0, vencidos: 0, alerta: false });
    await documento('eliminado', 31); // se borra en la siguiente corrida: todavía no es un retraso
    expect((await estado()).body).toMatchObject({ vencidos: 1, alerta: false });
    await documento('eliminado', 33);
    expect((await estado()).body).toMatchObject({ vencidos: 2, alerta: true });
    await job.correr();
    await db.query("UPDATE documentos_borrado_latido SET corrida_en = now() - interval '49 hours'");
    expect((await estado()).body).toMatchObject({ vencidos: 0, alerta: true });
    await db.query('DELETE FROM documentos_borrado_latido');
    expect((await estado()).body).toMatchObject({ ultimaCorridaEn: null, alerta: true });
  });
});

describe('sin el almacén (spec 045, G6)', () => {
  it('la tarea no hace nada y no hay alerta', async () => {
    const e = await escenarioHttp(['admin.demo']);
    try {
      const r = await e.app.get(BorradoDocumentos).correr();
      expect([r, hayAlerta(r)]).toEqual(['apagado', false]);
      expect((await e.api('admin.demo').get(`${V}/documentos/borrado`)).body).toEqual({ habilitado: false, ultimaCorridaEn: null, borrados: 0, fallidos: 0, vencidos: 0, alerta: false });
    } finally {
      await e.cerrar();
    }
  });
});
