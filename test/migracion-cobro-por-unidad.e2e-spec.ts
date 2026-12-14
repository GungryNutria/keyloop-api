import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import type { QueryRunner } from 'typeorm';
import { CobroPorUnidad1797275100000 } from '../src/db/migraciones/1797275100000-cobro-por-unidad';
import { escenarioHttp } from './arnes';

/** Spec 008, AC-2 (R-1 a R-4): la migración deja todo en por TAG sin tocar lo pagado; los CHECK rechazan lo inválido; down/up funcionan. */
describe('migración cobro-por-unidad (spec 008)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  const qr = () => ({ query: (sql: string) => db.query(sql) }) as unknown as QueryRunner;
  beforeAll(async () => {
    e = await escenarioHttp(['caja.norte']);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
    // F1 no trae tickets: uno real para que haya renglones que probar con los CHECK.
    const cuerpo = { metodo: 'efectivo', titularId: e.ids.titulares.maria, renglones: [{ tagId: e.ids.tags['norte:10000001'], esquema: 'mensual', desde: '2026-12', meses: 1 }] };
    const previa = await e.api('caja.norte').post('/api/v1/cobro/vista-previa', cuerpo);
    const r = await e.api('caja.norte').post('/api/v1/tickets', { ...cuerpo, totalEsperadoCentavos: previa.body.totalCentavos }).set('Idempotency-Key', 'mig-008');
    expect(r.status).toBe(201);
  });
  afterAll(async () => {
    await db.end();
    await e.cerrar();
  });

  const hashPagado = async (): Promise<string> =>
    (await db.query("SELECT md5(string_agg(id::text || ':' || coalesce(pagado_hasta::text, '-'), ',' ORDER BY id)) AS h FROM tags")).rows[0].h;

  it('AC-2: down y up: privadas en por_tag, casas sin pagado, cuota en 0 y el hash de `tags.pagado_hasta` igual', async () => {
    const migracion = new CobroPorUnidad1797275100000();
    await db.query('BEGIN');
    try {
      await migracion.down(qr());
      const antes = await hashPagado();
      expect((await db.query("SELECT count(*)::int AS n FROM information_schema.columns WHERE table_name = 'unidades' AND column_name = 'pagado_hasta'")).rows[0].n).toBe(0);
      await migracion.up(qr());
      expect(await hashPagado()).toBe(antes);
      expect((await db.query('SELECT DISTINCT modalidad_cobro AS m FROM privadas')).rows).toEqual([{ m: 'por_tag' }]);
      expect((await db.query('SELECT count(*)::int AS n, count(pagado_hasta)::int AS con FROM unidades')).rows[0]).toEqual({ n: expect.any(Number), con: 0 });
      expect((await db.query('SELECT DISTINCT mensual_unidad::int AS c FROM tarifas')).rows).toEqual([{ c: 0 }]);
    } finally {
      await db.query('ROLLBACK');
    }
  });

  it('AC-2: los CHECK rechazan modalidad, mes y cuota inválidos y un `cuota_unidad` sin casa o con TAG (23514)', async () => {
    const casos: [string, unknown[], string][] = [
      ["UPDATE privadas SET modalidad_cobro = 'por_mes' WHERE id = $1", [e.ids.privadas.norte], 'privadas_modalidad_ck'],
      ["UPDATE unidades SET pagado_hasta = '2026-08-15' WHERE privada_id = $1", [e.ids.privadas.norte], 'unidades_mes_pagado_ck'],
      ['UPDATE tarifas SET mensual_unidad = -1 WHERE privada_id = $1', [e.ids.privadas.norte], 'tarifas_mensual_unidad_ck'],
      ["UPDATE ticket_renglones SET tipo = 'cuota_casa' WHERE privada_id = $1", [e.ids.privadas.norte], 'ticket_renglones_tipo_ck'],
      ["UPDATE ticket_renglones SET tipo = 'cuota_unidad' WHERE privada_id = $1", [e.ids.privadas.norte], 'ticket_renglones_cuota_unidad_ck'],
    ];
    for (const [sql, params, constraint] of casos) {
      await expect(db.query(sql, params)).rejects.toMatchObject({ code: '23514', constraint });
    }
    await db.query('BEGIN');
    try {
      await db.query("UPDATE privadas SET modalidad_cobro = 'por_unidad' WHERE id = $1", [e.ids.privadas.norte]);
      await db.query("UPDATE unidades SET pagado_hasta = '2026-08-01' WHERE privada_id = $1", [e.ids.privadas.norte]);
    } finally {
      await db.query('ROLLBACK');
    }
  });

  it('AC-2: copiar_configuracion copia la cuota por casa', async () => {
    const nueva = randomUUID();
    await db.query('BEGIN');
    try {
      await db.query('UPDATE tarifas SET mensual_unidad = 25000 WHERE privada_id = $1', [e.ids.privadas.norte]);
      await db.query("INSERT INTO privadas (id, empresa_id, nombre, organizacion_carga) VALUES ($1, (SELECT empresa_id FROM privadas WHERE id = $2), 'Demo Oriente', 'ORIENTE')", [nueva, e.ids.privadas.norte]);
      await db.query('SELECT copiar_configuracion($1, $2)', [e.ids.privadas.norte, nueva]);
      expect((await db.query('SELECT mensual_unidad::int AS c FROM tarifas WHERE privada_id = $1', [nueva])).rows).toEqual([{ c: 25000 }]);
    } finally {
      await db.query('ROLLBACK');
    }
  });
});
