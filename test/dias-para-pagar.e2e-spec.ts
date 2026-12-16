import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { escenarioHttp } from './arnes';

/**
 * Spec 017, S-1 (T-0 D-1, D-2, D-10): días para pagar de punta a punta. 10000001 de María está pagado hasta 2026-11; con
 * D = 15, N = 10 y gracia 0 lo pagado cubre hasta el 15-dic, del 16 al 25 debe pero sigue en la carga y el 26 sale.
 */
const V = '/api/v1';
type Escenario = Awaited<ReturnType<typeof escenarioHttp>>;
const configurar = async (e: Escenario, cambios: object) => {
  const r = await e.api('admin.demo').patch(`${V}/configuracion`, cambios);
  expect([r.status, r.body.codigo]).toEqual([200, undefined]);
  return r.body;
};
// Sin carga anterior, `entran` son todos los TAGs de la carga.
const entran = async (e: Escenario): Promise<string[]> => (await e.api('super.norte').post(`${V}/cargas/vista-previa`)).body.entran.map((x: { numero: string }) => x.numero);
const estadoDe = async (e: Escenario, numero: string): Promise<string> =>
  (await e.api('caja.norte').get(`${V}/titulares/${e.ids.titulares.maria}`)).body.tags.find((t: { numero: string }) => t.numero === numero).estadoCobranza;

describe('días para pagar (spec 017, S-1): hoy 2026-12-25', () => {
  let e: Escenario;
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte'], { hoy: '2026-12-25' });
  });
  afterAll(() => e.cerrar());

  it('AC-1: con D = 15, N = 10 y gracia 0 el 25-dic sigue en la carga (MOROSO); con N = 0 ya habría salido', async () => {
    await configurar(e, { mesesGracia: 0, diaInicioPeriodo: 15, diasParaPagar: 0 });
    expect(await entran(e)).not.toContain('10000001'); // discriminante: el camino sin N lo deja fuera
    expect(await estadoDe(e, '10000001')).toBe('SUSPENDER');
    const conf = await configurar(e, { diasParaPagar: 10 });
    expect([conf.diaInicioPeriodo, conf.diasParaPagar, conf.periodoEnCurso, conf.corteDelPeriodo]).toEqual([15, 10, '2026-12', '2026-12-26']);
    expect(await entran(e)).toContain('10000001');
    expect(await estadoDe(e, '10000001')).toBe('MOROSO');
  });
});

describe('días para pagar (spec 017, S-1): hoy 2026-12-26', () => {
  let e: Escenario;
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte'], { hoy: '2026-12-26' });
  });
  afterAll(() => e.cerrar());

  it('AC-1: el 26-dic (día del corte) queda SUSPENDER y no entra en la carga', async () => {
    const conf = await configurar(e, { mesesGracia: 0, diaInicioPeriodo: 15, diasParaPagar: 10 });
    expect(conf.corteDelPeriodo).toBe('2026-12-26');
    expect(await entran(e)).not.toContain('10000001');
    expect(await estadoDe(e, '10000001')).toBe('SUSPENDER');
  });
});

describe('días para pagar (spec 017, S-1): hoy 2026-12-20', () => {
  let e: Escenario;
  let db: Client;
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte'], { hoy: '2026-12-20' });
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
  });
  afterAll(async () => {
    await db.end();
    await e.cerrar();
  });

  it('D-10: corteDelPeriodo = día 1 del periodo en curso + D + N (2026-12-26 con D = 15, N = 10); con N = 0, el 16', async () => {
    const leida = (await e.api('caja.norte').get(`${V}/configuracion`)).body;
    expect([leida.diasParaPagar, leida.periodoEnCurso, leida.corteDelPeriodo]).toEqual([0, '2026-12', '2026-12-02']); // F1: día 1, N = 0
    expect((await configurar(e, { diaInicioPeriodo: 15 })).corteDelPeriodo).toBe('2026-12-16');
    const conf = await configurar(e, { diasParaPagar: 10 });
    expect([conf.periodoEnCurso, conf.corteDelPeriodo]).toEqual(['2026-12', '2026-12-26']);
    expect((await e.api('caja.norte').get(`${V}/configuracion`)).body.corteDelPeriodo).toBe('2026-12-26');
    const log = await e.api('super.norte').get(`${V}/bitacora?entidad=configuracion`);
    expect(log.body.items[0]).toMatchObject({ accion: 'cambiar', antes: { diasParaPagar: 0 }, despues: { diasParaPagar: 10 } });
  });

  it('D-2: D + N > 28 → 400 VALIDACION con campos[diasParaPagar], con lo que llega o con lo guardado; nada cambia', async () => {
    const api = e.api('admin.demo');
    await configurar(e, { diaInicioPeriodo: 15, diasParaPagar: 10 });
    const casos: object[] = [{ diaInicioPeriodo: 15, diasParaPagar: 14 }, { diasParaPagar: 14 }, { diaInicioPeriodo: 20 }, { diasParaPagar: 28 }, { diasParaPagar: -1 }, { diasParaPagar: 1.5 }];
    for (const cuerpo of casos) {
      const r = await api.patch(`${V}/configuracion`, cuerpo);
      expect([cuerpo, r.status, r.body.codigo, r.body.campos?.[0]?.campo, r.body.campos?.[0]?.mensaje])
        .toEqual([cuerpo, 400, 'VALIDACION', 'diasParaPagar', 'Los días para pagar más el día de inicio del periodo no pueden pasar del día 28.']);
    }
    expect((await api.get(`${V}/configuracion`)).body).toMatchObject({ diaInicioPeriodo: 15, diasParaPagar: 10 });
    // el borde sí se acepta: 15 + 13 = 28 y 1 + 27 = 28
    expect((await configurar(e, { diasParaPagar: 13 })).diasParaPagar).toBe(13);
    expect(await configurar(e, { diaInicioPeriodo: 1, diasParaPagar: 27 })).toMatchObject({ diaInicioPeriodo: 1, diasParaPagar: 27 });
    for (const u of ['caja.norte', 'super.norte']) expect((await e.api(u).patch(`${V}/configuracion`, { diasParaPagar: 5 })).status).toBe(403);
  });

  it('migración: CHECK de N, sobrecarga de 7 con GRANT a keyloop_app y copiar_configuracion copia N', async () => {
    await db.query('BEGIN');
    try {
      for (const [d, n] of [[1, -1], [15, 14], [28, 1]]) {
        await expect(db.query('UPDATE privadas SET dia_inicio_periodo = $1, dias_para_pagar = $2 WHERE id = $3', [d, n, e.ids.privadas.norte]))
          .rejects.toMatchObject({ code: '23514', constraint: 'privadas_dias_para_pagar_ck' });
        await db.query('ROLLBACK');
        await db.query('BEGIN');
      }
      expect((await db.query("SELECT has_function_privilege('keyloop_app', 'estado_cobranza(date, boolean, date, integer, integer, integer, integer)', 'EXECUTE') AS p")).rows[0].p).toBe(true);
      expect((await db.query('SELECT DISTINCT dias_para_pagar AS n FROM privadas WHERE id <> $1', [e.ids.privadas.norte])).rows).toEqual([{ n: 0 }]);

      const nueva = randomUUID();
      await db.query('UPDATE privadas SET dia_inicio_periodo = 15, dias_para_pagar = 10 WHERE id = $1', [e.ids.privadas.norte]);
      await db.query("INSERT INTO privadas (id, empresa_id, nombre, organizacion_carga) VALUES ($1, (SELECT empresa_id FROM privadas WHERE id = $2), 'Demo Oriente', 'ORIENTE')", [nueva, e.ids.privadas.norte]);
      expect((await db.query('SELECT dias_para_pagar AS n FROM privadas WHERE id = $1', [nueva])).rows[0].n).toBe(0);
      await db.query('SELECT copiar_configuracion($1, $2)', [e.ids.privadas.norte, nueva]);
      expect((await db.query('SELECT dia_inicio_periodo AS d, dias_para_pagar AS n FROM privadas WHERE id = $1', [nueva])).rows[0]).toEqual({ d: 15, n: 10 });
    } finally {
      await db.query('ROLLBACK');
    }
  });
});
