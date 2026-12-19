import { Client } from 'pg';
import type { QueryRunner } from 'typeorm';
import { RecordatoriosCasa1797276500000 } from '../src/db/migraciones/1797276500000-recordatorios-casa';
import { escenarioHttp } from './arnes';

/** Spec 021 (T-3b): la llave por casa de `recordatorios_envios`; idempotente, y `down` se niega si ya hay avisos de casa. */
describe('migración recordatorios por casa (spec 021, T-3b)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  const qr = () => ({ query: (sql: string, params?: unknown[]) => db.query(sql, params) }) as unknown as QueryRunner;
  const migracion = new RecordatoriosCasa1797276500000();
  let empresa = '';
  let norte = '';
  let casa = '';
  let otraCasa = '';
  const { maria, ana } = { maria: () => e.ids.titulares.maria, ana: () => e.ids.titulares.ana };

  const llaves = async () =>
    (await db.query(
      "SELECT indexname AS i, indexdef AS d FROM pg_indexes WHERE tablename = 'recordatorios_envios' AND indexname IN ('recordatorios_envios_uq', 'recordatorios_envios_casa_uq') ORDER BY 1",
    )).rows.map((f: { i: string; d: string }) => [f.i, f.d.replace(/^.* USING btree /, '')]);
  const envio = (titular: string, unidad: string | null, tipo = 'vence') =>
    db.query(
      `INSERT INTO recordatorios_envios (empresa_id, privada_id, titular_id, unidad_id, tipo, periodo, celular, estado, intentos) VALUES ($1, $2, $3, $4, $5, '2027-01-01', '8710000001', 'incierto', 1)`,
      [empresa, norte, titular, unidad, tipo],
    );

  beforeAll(async () => {
    e = await escenarioHttp([]);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
    empresa = e.ids.empresas.innovaccess;
    norte = e.ids.privadas.norte;
    const casas = (await db.query("SELECT id, clave FROM unidades WHERE privada_id = $1 ORDER BY clave", [norte])).rows;
    casa = casas[0].id;
    otraCasa = casas[1].id;
    await db.query('ALTER TABLE recordatorios_envios NO FORCE ROW LEVEL SECURITY');
  });
  afterAll(async () => {
    await db.query('ALTER TABLE recordatorios_envios FORCE ROW LEVEL SECURITY');
    await db.end();
    await e.cerrar();
  });
  afterEach(() => db.query('DELETE FROM recordatorios_envios'));

  const UP = [
    ['recordatorios_envios_casa_uq', '(unidad_id, periodo, tipo) WHERE (unidad_id IS NOT NULL)'],
    ['recordatorios_envios_uq', '(titular_id, periodo, tipo) WHERE (unidad_id IS NULL)'],
  ];

  it('up: llave por titular solo sin casa y llave por casa; up otra vez no falla', async () => {
    expect(await llaves()).toEqual(UP);
    await migracion.up(qr());
    expect(await llaves()).toEqual(UP);
  });

  it('un aviso por casa, periodo y tipo aunque cambie el titular; por TAG sigue uno por titular; la casa es de la misma privada', async () => {
    await envio(maria(), casa);
    await expect(envio(ana(), casa)).rejects.toMatchObject({ code: '23505', constraint: 'recordatorios_envios_casa_uq' });
    await envio(ana(), casa, 'plazo');
    await envio(ana(), otraCasa);
    await envio(maria(), null);
    await expect(envio(maria(), null)).rejects.toMatchObject({ code: '23505', constraint: 'recordatorios_envios_uq' });
    const sur = (await db.query('SELECT id FROM privadas WHERE id <> $1 LIMIT 1', [norte])).rows[0].id;
    await expect(
      db.query(`INSERT INTO recordatorios_envios (empresa_id, privada_id, titular_id, unidad_id, tipo, periodo, celular, estado, intentos)
        SELECT $1, $2, id, $3, 'vence', '2027-01-01', '8710000001', 'incierto', 1 FROM titulares WHERE privada_id = $2 LIMIT 1`, [empresa, sur, casa]),
    ).rejects.toMatchObject({ code: '23503' });
  });

  it('down se niega con avisos de casa; sin ellos, down → down → up', async () => {
    await envio(maria(), casa);
    await expect(migracion.down(qr())).rejects.toMatchObject({ code: '55000' });
    expect(await llaves()).toEqual(UP);
    await db.query('DELETE FROM recordatorios_envios');
    await envio(maria(), null);
    await migracion.down(qr());
    await migracion.down(qr());
    const columna = await db.query("SELECT 1 FROM information_schema.columns WHERE table_name = 'recordatorios_envios' AND column_name = 'unidad_id'");
    expect(columna.rowCount).toBe(0);
    await migracion.up(qr());
    expect(await llaves()).toEqual(UP);
  });
});
