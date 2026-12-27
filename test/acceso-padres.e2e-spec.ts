import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import type { QueryRunner } from 'typeorm';
import { AccesoPadres1797278100000 } from '../src/db/migraciones/1797278100000-acceso-padres';
import { escenarioHttp, esperarBloqueo } from './arnes';

/**
 * Spec 028 (fase 1): switch «Acceso de padres de familia» por privada. F1 al 2026-12-05 (D = 1, gracia 1): Luis (padre, 10000020) pagado
 * hasta 2027-07. Se agregan un escolar sin puesto, un docente, un padre que dejará de pagar y un proveedor que antes fue padre.
 */
const V = '/api/v1';
const RUTA = `${V}/configuracion/acceso-padres`;
interface Cambio { numero: string; motivo: string }

async function preparar() {
  const e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte', 'caja.sur']);
  const db = new Client({ connectionString: e.base.urlAdmin });
  await db.connect();
  const { norte, sur } = e.ids.privadas;
  const titulares: Record<string, string> = { luis: e.ids.titulares.luis };
  const agregar = async (clave: string, numero: string, tipo: string, puesto: string | null, privada = norte) => {
    const id = randomUUID();
    titulares[clave] = id;
    await db.query("INSERT INTO titulares (id, empresa_id, privada_id, tipo, nombre, busqueda, celular, puesto) VALUES ($1, $2, $3, $4, $5, lower($5), '8710000070', $6)",
      [id, e.ids.empresas.innovaccess, privada, tipo, `Prueba ${clave}`, puesto]);
    await db.query("INSERT INTO tags (id, empresa_id, privada_id, numero, titular_id, pagado_hasta) VALUES (gen_random_uuid(), $1, $2, $3, $4, '2027-07-01')", [e.ids.empresas.innovaccess, privada, numero, id]);
  };
  await agregar('nulo', '20000001', 'escolar', null);
  await agregar('docente', '20000002', 'escolar', 'docente');
  await agregar('vence', '20000003', 'escolar', 'padre de familia');
  await agregar('exescolar', '20000004', 'proveedor', 'padre de familia');
  await agregar('padresur', '20000005', 'escolar', 'padre de familia', sur);

  const cambiar = (u: string, suspendido: unknown) => e.api(u).put(RUTA, { suspendido });
  const leer = async (u = 'super.norte') => (await e.api(u).get(RUTA)).body;
  const previa = async (u = 'super.norte') => (await e.api(u).post(`${V}/cargas/vista-previa`)).body;
  const generar = async () => {
    const r = await e.api('super.norte').post(`${V}/cargas`);
    expect(r.status).toBe(201);
    return r.body;
  };
  const pares = (xs: Cambio[]) => xs.map((x) => [x.numero, x.motivo]);
  /** Los números que quedaron en una carga ya generada. */
  const numeros = async (cargaId: string): Promise<string[]> =>
    (await db.query('SELECT numero FROM carga_panel_tags WHERE carga_id = $1 ORDER BY numero', [cargaId])).rows.map((r) => r.numero);
  const ficha = async (clave: string) => (await e.api('caja.norte').get(`${V}/titulares/${titulares[clave]}`)).body;
  const bitacora = async (privada = norte) =>
    (await db.query("SELECT accion, usuario_id, antes, despues FROM bitacora WHERE privada_id = $1 AND entidad = 'configuracion' AND accion LIKE '%acceso_padres' ORDER BY id", [privada])).rows;
  /** Huella de todo lo que el switch no debe tocar (AC-3). */
  const cobranza = async () =>
    (await db.query(`SELECT
      (SELECT md5(string_agg(t::text, '|' ORDER BY id)) FROM tags t) AS tags, (SELECT md5(string_agg(t::text, '|' ORDER BY id)) FROM titulares t) AS titulares,
      (SELECT md5(string_agg(u::text, '|' ORDER BY id)) FROM unidades u) AS unidades, (SELECT md5(coalesce(string_agg(k::text, '|' ORDER BY id), '')) FROM tickets k) AS tickets,
      (SELECT count(*)::int FROM reembolsos) AS reembolsos, (SELECT count(*)::int FROM solicitudes) AS solicitudes`)).rows[0];
  return { e, db, norte, sur, titulares, cambiar, leer, previa, generar, pares, numeros, ficha, bitacora, cobranza };
}
type Escenario = Awaited<ReturnType<typeof preparar>>;
const cerrar = async (x: Escenario) => {
  await x.db.end();
  await x.e.cerrar();
};

const TODOS = ['10000001', '10000003', '10000010', '10000020', '10000040', '10000050', '20000001', '20000002', '20000003', '20000004'];
const PADRES = ['10000020', '20000001', '20000003'];

describe('switch de acceso de padres: carga al panel (spec 028)', () => {
  let x: Escenario;
  beforeAll(async () => {
    x = await preparar();
  });
  afterAll(() => cerrar(x));

  it('AC-2: nace abierto; la carga trae a todos y no hay nada pendiente', async () => {
    expect(await x.leer()).toEqual({ suspendido: false, cambiadoEn: null, cambiadoPor: null, cargaPendiente: false, afecta: { titulares: 3, tags: 3, sinPuesto: 1 } });
    const carga = await x.generar();
    expect(await x.numeros(carga.id)).toEqual(TODOS);
    expect(await x.leer()).toMatchObject({ suspendido: false, cargaPendiente: false });
  });

  it('AC-1 y AC-3: encendido salen el padre y el que no tiene puesto; siguen el docente y los demás tipos; la cobranza no cambia', async () => {
    const antes = await x.cobranza();
    const r = await x.cambiar('admin.demo', true);
    expect([r.status, r.body.suspendido, r.body.cambiadoPor, r.body.afecta, r.body.cargaPendiente])
      .toEqual([200, true, { id: x.e.ids.usuarios['admin.demo'], nombre: 'admin.demo' }, { titulares: 3, tags: 3, sinPuesto: 1 }, true]);
    const p = await x.previa();
    expect(x.pares(p.salen)).toEqual(PADRES.map((n) => [n, 'ACCESO_PADRES']));
    expect([p.entran, p.tags]).toEqual([[], TODOS.length - PADRES.length]);
    expect(p.porOrganizacion.find((o: { tipo: string }) => o.tipo === 'escolar').tags).toBe(1);

    const carga = await x.generar();
    expect(await x.numeros(carga.id)).toEqual(TODOS.filter((n) => !PADRES.includes(n)));
    expect((await x.leer()).cargaPendiente).toBe(false);
    expect(await x.cobranza()).toEqual(antes);
  });

  it('AC-2 y AC-3: al reabrir vuelven con su motivo (no «pagó») y la carga queda como antes; la cobranza no cambia', async () => {
    const antes = await x.cobranza();
    expect((await x.cambiar('admin.demo', false)).body).toMatchObject({ suspendido: false, cargaPendiente: true, cambiadoPor: { nombre: 'admin.demo' } });
    const carga = await x.generar();
    expect(x.pares(carga.entran)).toEqual(PADRES.map((n) => [n, 'acceso de padres reabierto']));
    expect(carga.salen).toEqual([]);
    expect(await x.numeros(carga.id)).toEqual(TODOS);
    expect((await x.leer()).cargaPendiente).toBe(false);
    expect(await x.cobranza()).toEqual(antes);
  });

  it('S7: suspender y reabrir sin generar una carga en medio no deja nada pendiente: el panel ya está así', async () => {
    expect((await x.cambiar('admin.demo', true)).body.cargaPendiente).toBe(true);
    await x.previa(); // la vista previa no cuenta como carga
    expect((await x.leer()).cargaPendiente).toBe(true);
    expect((await x.cambiar('admin.demo', false)).body.cargaPendiente).toBe(false);
    const p = await x.previa();
    expect([p.entran, p.salen]).toEqual([[], []]);
  });

  it('S7: una carga que se cruza con el cambio lo espera, y queda aplicada y sin pendiente', async () => {
    const otra = new Client({ connectionString: x.e.base.urlAdmin });
    await otra.connect();
    try {
      await otra.query('BEGIN');
      await otra.query('SELECT 1 FROM privadas WHERE id = $1 FOR NO KEY UPDATE', [x.norte]);
      const carga = x.generar();
      await esperarBloqueo(x.db);
      await otra.query('UPDATE privadas SET padres_suspendidos = true, padres_cambio_en = clock_timestamp(), padres_cambio_por = $2 WHERE id = $1', [x.norte, x.e.ids.usuarios['super.norte']]);
      await otra.query('COMMIT');
      expect((await carga).salen).toHaveLength(PADRES.length);
      expect(await x.leer()).toMatchObject({ suspendido: true, cargaPendiente: false });
    } finally {
      await otra.end();
    }
    await x.cambiar('admin.demo', false);
    await x.generar();
  });

  it('AC-4: el padre vencido sale por falta de pago; cancelado y suspendido (019) también ganan al switch', async () => {
    const poner = (numero: string, sql: string) => x.db.query(`UPDATE tags SET ${sql} WHERE privada_id = $1 AND numero = $2`, [x.norte, numero]);
    await x.cambiar('admin.demo', true);
    await poner('20000003', "pagado_hasta = '2026-07-01'");
    expect(x.pares((await x.previa()).salen)).toEqual([['10000020', 'ACCESO_PADRES'], ['20000001', 'ACCESO_PADRES'], ['20000003', 'SUSPENDER']]);
    await poner('10000020', "suspendido_desde = '2026-12-01'");
    await poner('20000001', "estado_admin = 'cancelado'");
    expect(x.pares((await x.previa()).salen)).toEqual([['10000020', 'SUSPENDIDO'], ['20000001', 'CANCELADO'], ['20000003', 'SUSPENDER']]);
    await poner('10000020', 'suspendido_desde = NULL');
    await poner('20000001', "estado_admin = 'activo'");

    // Las vistas tampoco lo marcan: conserva su propio motivo (falta de pago).
    const f = await x.ficha('vence');
    const [b] = (await x.e.api('caja.norte').get(`${V}/busqueda?q=vence`)).body.resultados;
    expect([f.tags[0].estadoCobranza, f.tags[0].accesoPadresSuspendido, f.accesoPadresSuspendido, b.accesoPadresSuspendido, b.tagsEnSuspender]).toEqual(['SUSPENDER', false, false, false, 1]);

    // Al reabrir no regresa: sigue vencido. El conteo tampoco lo incluye.
    await x.generar();
    expect((await x.leer()).afecta).toEqual({ titulares: 2, tags: 2, sinPuesto: 1 });
    await x.cambiar('admin.demo', false);
    const carga = await x.generar();
    expect(x.pares(carga.entran)).toEqual([['10000020', 'acceso de padres reabierto'], ['20000001', 'acceso de padres reabierto']]);
    expect(await x.numeros(carga.id)).not.toContain('20000003');
    // Cuando paga, con el switch abierto en la carga anterior, sí dice «pagó».
    await poner('20000003', "pagado_hasta = '2027-07-01'");
    expect(x.pares((await x.generar()).entran)).toEqual([['20000003', 'pagó']]);
  });

  it('M2: con el acceso suspendido, el marcado como docente vuelve con su motivo y el historial dice el valor; el docente que solo pagó, «pagó»', async () => {
    const poner = (numero: string, pagado: string) => x.db.query('UPDATE tags SET pagado_hasta = $3 WHERE privada_id = $1 AND numero = $2', [x.norte, numero, pagado]);
    const editar = (clave: string, puesto: string) => x.e.api('super.norte').patch(`${V}/titulares/${x.titulares[clave]}`, { puesto });
    await x.cambiar('admin.demo', true);
    await poner('20000002', '2026-07-01');
    await x.generar(); // fuera: los padres por el switch y el docente por falta de pago
    const c = await x.e.api('caja.norte').post(`${V}/titulares/${x.titulares.nulo}/completar`, { puesto: 'docente' });
    expect([c.status, (await editar('vence', 'docente')).status]).toEqual([200, 200]);
    await poner('20000002', '2027-07-01');
    // Ni editar otro dato ni reenviar el mismo puesto es marcarlo.
    expect((await x.e.api('super.norte').patch(`${V}/titulares/${x.titulares.docente}`, { comentarios: 'Otro dato' })).status).toBe(200);
    expect((await editar('docente', 'docente')).status).toBe(200);
    const carga = await x.generar();
    expect(x.pares(carga.entran)).toEqual([['20000001', 'marcado como personal escolar'], ['20000002', 'pagó'], ['20000003', 'marcado como personal escolar']]);
    const frases = async (clave: string) => (await x.e.api('super.norte').get(`${V}/titulares/${x.titulares[clave]}/historial`)).body.items.map((i: { frase: string }) => i.frase);
    expect(await frases('nulo')).toContain('Dato completado: puesto (Personal escolar)');
    expect(await frases('vence')).toContain('Cambio de datos: puesto (Personal escolar)');
  });
});

describe('switch de acceso de padres: permisos, bitácora, caja y vistas (spec 028)', () => {
  let x: Escenario;
  beforeAll(async () => {
    x = await preparar();
  });
  afterAll(() => cerrar(x));

  it('AC-6: solo el administrador lo cambia (403 a cajero y supervisor, sin escribir nada); los tres leen el estado, el cajero sin los conteos; un cuerpo inválido es 400', async () => {
    for (const u of ['caja.norte', 'caja.sur', 'super.norte']) {
      const r = await x.cambiar(u, true);
      expect([r.status, r.body.codigo]).toEqual([403, 'SIN_PERMISO']);
      const l = await x.e.api(u).get(RUTA);
      expect([l.status, l.body]).toEqual([200, { suspendido: false, cambiadoEn: null, cambiadoPor: null, cargaPendiente: false, afecta: u === 'super.norte' ? { titulares: 3, tags: 3, sinPuesto: 1 } : null }]);
    }
    for (const mal of [undefined, null, 'true', 1]) {
      const r = await x.cambiar('admin.demo', mal);
      expect([mal, r.status, r.body.codigo]).toEqual([mal, 400, 'VALIDACION']);
    }
    expect((await x.leer()).suspendido).toBe(false);
    expect(await x.bitacora()).toEqual([]);
  });

  it('AC-6 y AC-7: cada cambio real deja una entrada con quién; repetir el valor, también a la vez, no la duplica', async () => {
    expect((await x.cambiar('admin.demo', false)).status).toBe(200); // ya estaba abierto
    expect(await x.bitacora()).toEqual([]);
    const varios = await Promise.all([x.cambiar('admin.demo', true), x.cambiar('admin.demo', true), x.cambiar('admin.demo', true)]);
    expect(varios.map((r) => [r.status, r.body.suspendido])).toEqual([[200, true], [200, true], [200, true]]);
    const { cambiadoEn, cambiadoPor } = await x.leer();
    expect(await x.leer('caja.norte')).toMatchObject({ suspendido: true, cambiadoEn, cambiadoPor, cargaPendiente: true, afecta: null });
    expect((await x.cambiar('admin.demo', true)).body.cambiadoEn).toBe(cambiadoEn);
    expect(await x.bitacora()).toHaveLength(1);
    await x.cambiar('admin.demo', false);
    await x.cambiar('admin.demo', true);
    const log = await x.bitacora();
    expect(log.map((b) => [b.accion, b.antes, b.despues])).toEqual([
      ['suspender_acceso_padres', { padresSuspendidos: false }, { padresSuspendidos: true }],
      ['reabrir_acceso_padres', { padresSuspendidos: true }, { padresSuspendidos: false }],
      ['suspender_acceso_padres', { padresSuspendidos: false }, { padresSuspendidos: true }],
    ]);
    expect(log.slice(1).map((b) => b.usuario_id)).toEqual([x.e.ids.usuarios['admin.demo'], x.e.ids.usuarios['admin.demo']]);
  });

  it('AC-6: Demo Sur no se entera: su switch sigue abierto y su padre sigue en la carga', async () => {
    const admin = x.e.api('admin.demo');
    await admin.put(`${V}/sesion/privada`, { privadaId: x.sur });
    expect(await x.leer('admin.demo')).toMatchObject({ suspendido: false, cambiadoEn: null, afecta: { titulares: 1, tags: 1, sinPuesto: 0 } });
    expect((await x.previa('admin.demo')).entran.map((c: Cambio) => c.numero)).toContain('20000005');
    await admin.put(`${V}/sesion/privada`, { privadaId: x.norte });
    expect(await x.bitacora(x.sur)).toEqual([]);
    expect((await x.leer()).suspendido).toBe(true);
  });

  it('S8: ficha, TAGs y búsqueda lo dicen aparte de la cobranza, también al cajero', async () => {
    const vista = async (clave: string) => {
      const f = await x.ficha(clave);
      const [b] = (await x.e.api('caja.norte').get(`${V}/busqueda?q=${clave === 'luis' ? 'ficticio' : clave}`)).body.resultados;
      return [f.accesoPadresSuspendido, f.tags[0].accesoPadresSuspendido, b.accesoPadresSuspendido, f.tags[0].estadoCobranza, f.tags[0].suspendido, b.tagsSuspendidos, b.tagsEnSuspender];
    };
    expect(await vista('luis')).toEqual([true, true, true, 'OK', null, 0, 0]);
    expect(await vista('nulo')).toEqual([true, true, true, 'OK', null, 0, 0]);
    expect(await vista('docente')).toEqual([false, false, false, 'OK', null, 0, 0]);
    expect(await vista('exescolar')).toEqual([false, false, false, 'OK', null, 0, 0]);
  });

  it('un TAG cancelado o suspendido (019) del padre no se marca como suspendido por el switch', async () => {
    const id = x.e.ids.tags['norte:10000020'];
    const estado = (accion: string) => x.e.api('super.norte').post(`${V}/tags/${id}/estado`, { accion, motivo: 'Prueba' });
    expect((await estado('cancelar')).body.accesoPadresSuspendido).toBe(false);
    expect((await estado('reactivar')).body.accesoPadresSuspendido).toBe(true);
    await x.db.query("UPDATE tags SET suspendido_desde = '2026-12-01' WHERE id = $1", [id]);
    expect((await x.ficha('luis')).tags[0].accesoPadresSuspendido).toBe(false);
    await x.db.query('UPDATE tags SET suspendido_desde = NULL WHERE id = $1', [id]);
  });

  it('AC-5: la caja cobra el ciclo a un padre con el switch encendido y sigue fuera de la carga', async () => {
    const cuerpo = { titularId: x.titulares.luis, metodo: 'efectivo', renglones: [{ tagId: x.e.ids.tags['norte:10000020'], esquema: 'ciclo', vigenteHasta: '2027-08-31' }] };
    const previa = await x.e.api('caja.norte').post(`${V}/cobro/vista-previa`, cuerpo);
    expect(previa.status).toBe(200);
    const r = await x.e.api('caja.norte').post(`${V}/tickets`, { ...cuerpo, totalEsperadoCentavos: previa.body.totalCentavos }).set('Idempotency-Key', 'padres-1');
    expect(r.status).toBe(201);
    expect((await x.ficha('luis')).tags[0]).toMatchObject({ pagadoHasta: '2027-08', estadoCobranza: 'OK', accesoPadresSuspendido: true });
    expect((await x.previa()).entran.map((c: Cambio) => c.numero)).not.toContain('10000020');
  });

  it('S8: el puesto que falta lo completa la caja una vez; cambiarlo es del supervisor, y con «docente» vuelve a la carga', async () => {
    const completar = (clave: string, puesto: string) => x.e.api('caja.norte').post(`${V}/titulares/${x.titulares[clave]}/completar`, { puesto });
    expect((await completar('nulo', 'director')).body.campos[0].campo).toBe('puesto');
    expect((await completar('exescolar', 'docente')).body.campos[0]).toMatchObject({ campo: 'puesto', mensaje: 'Este dato no aplica a este tipo de titular.' });
    const ok = await completar('nulo', 'padre de familia');
    expect([ok.status, ok.body.puesto, ok.body.accesoPadresSuspendido]).toEqual([200, 'padre de familia', true]);
    const ya = await completar('nulo', 'docente');
    expect([ya.status, ya.body.codigo]).toEqual([409, 'DATO_YA_CAPTURADO']);
    const edit = await x.e.api('super.norte').patch(`${V}/titulares/${x.titulares.nulo}`, { puesto: 'docente' });
    expect([edit.status, edit.body.puesto, edit.body.accesoPadresSuspendido]).toEqual([200, 'docente', false]);
    expect((await x.previa()).entran.map((c: Cambio) => c.numero)).toContain('20000001');
  });

  it('alta de un escolar: la caja manda el puesto, que es obligatorio (spec 040)', async () => {
    const alta = (extra: object) => x.e.api('caja.norte').post(`${V}/titulares`, { tipo: 'escolar', nombre: 'Alta Escolar', celular: '8710000071', escuela: 'Escuela Demo', ...extra });
    const [con, sin, mal] = [await alta({ puesto: 'docente' }), await alta({}), await alta({ puesto: 'director' })];
    expect([con.status, con.body.puesto, sin.status, sin.body.campos[0]]).toEqual([201, 'docente', 400, expect.objectContaining({ campo: 'puesto', codigo: 'requerido' })]);
    expect([mal.status, mal.body.campos[0].campo]).toEqual([400, 'puesto']);
    // Cambiarlo cuando ya existe no es del cajero.
    expect((await x.e.api('caja.norte').patch(`${V}/titulares/${con.body.id}`, { puesto: 'padre de familia' })).status).toBe(403);
  });

  it('una privada nueva que copia la configuración de una suspendida nace con el acceso abierto', async () => {
    const r = await x.e.api('admin.demo').post(`${V}/privadas`, { nombre: 'Demo Oriente', organizacionCarga: 'ORIENTE', folioInicial: 1, zonaHoraria: 'America/Monterrey', modalidadCobro: 'por_tag', copiarConfiguracionDe: x.norte });
    expect(r.status).toBe(201);
    expect((await x.db.query('SELECT padres_suspendidos AS s, padres_cambio_en AS en FROM privadas WHERE id = $1', [r.body.id])).rows).toEqual([{ s: false, en: null }]);
  });

  it('migración: down y up dejan todas las privadas con el acceso abierto y no tocan TAGs ni tickets', async () => {
    const qr = { query: (sql: string) => x.db.query(sql) } as unknown as QueryRunner;
    const migracion = new AccesoPadres1797278100000();
    await x.db.query('BEGIN');
    try {
      const antes = await x.cobranza();
      await migracion.down(qr);
      await migracion.up(qr);
      expect((await x.db.query('SELECT DISTINCT padres_suspendidos AS s, padres_cambio_en AS en, padres_cambio_por AS por FROM privadas')).rows).toEqual([{ s: false, en: null, por: null }]);
      expect((await x.db.query('SELECT DISTINCT padres_suspendidos AS s FROM cargas_panel')).rows.every((r) => r.s === false)).toBe(true);
      expect(await x.cobranza()).toEqual(antes);
    } finally {
      await x.db.query('ROLLBACK');
    }
  });
});
