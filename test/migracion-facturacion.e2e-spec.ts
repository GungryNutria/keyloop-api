import { Client } from 'pg';
import type { QueryRunner } from 'typeorm';
import { Facturacion1797279500000 } from '../src/db/migraciones/1797279500000-facturacion';
import { VersionesFiscales1797281500000 } from '../src/db/migraciones/1797281500000-versiones-fiscales';
import { escenarioHttp } from './arnes';

/** Spec 044: un juego activo por titular, los estados de la factura y sus candados; `down` se niega si ya se pidió alguna. Corre con el dueño. */
describe('migración facturación (spec 044)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let owner: Client;
  let db: Client;
  const qr = () => ({ query: (sql: string, params?: unknown[]) => owner.query(sql, params) }) as unknown as QueryRunner;
  const migracion = new Facturacion1797279500000();
  const esquema = async () => ({
    columnas: (await db.query("SELECT column_name AS c FROM information_schema.columns WHERE table_name = 'solicitudes_factura' AND column_name IN ('motivo_rechazo', 'gestionada_en') ORDER BY 1")).rows.map((r) => r.c),
    checks: (await db.query("SELECT pg_get_constraintdef(oid) AS c FROM pg_constraint WHERE conname IN ('solicitudes_factura_estado_ck', 'solicitudes_factura_atendida_ck', 'tickets_factura_ck') ORDER BY conname")).rows.map((r) => r.c),
    indices: (await db.query("SELECT indexname AS c FROM pg_indexes WHERE indexname IN ('datos_fiscales_activo_uq', 'solicitudes_factura_folio_uq', 'solicitudes_factura_bandeja') ORDER BY 1")).rows.map((r) => r.c),
    forzadas: (await db.query("SELECT relname AS c FROM pg_class WHERE relname IN ('tickets', 'solicitudes_factura', 'datos_fiscales') AND relrowsecurity AND relforcerowsecurity ORDER BY 1")).rows.map((r) => r.c),
  });
  const falla = (sql: string, params: unknown[] = []): Promise<[string, string] | null> => db.query(sql, params).then(() => null, (x: { code: string; constraint: string }) => [x.code, x.constraint]);
  const ticket = (folio: number, metodo: string, datos: string) => falla(
    `INSERT INTO tickets (empresa_id, privada_id, folio, titular_id, cajero_id, tarifa_id, metodo, subtotal_centavos, extras_centavos, base_iva_centavos, iva_centavos, total_centavos, idempotency_key, requiere_factura, datos_fiscales, autor_sistema)
     SELECT empresa_id, privada_id, $2, id, CASE WHEN $4 = 'en_linea' THEN NULL ELSE $3::uuid END, (SELECT id FROM tarifas t WHERE t.privada_id = titulares.privada_id LIMIT 1), $4, 9000, 0, 9000, 1440, 10440, 'mig-' || $2::bigint, true, ${datos}, CASE WHEN $4 = 'en_linea' THEN 'pasarela' END
     FROM titulares WHERE id = $1`,
    [e.ids.titulares.ana, folio, e.ids.usuarios['caja.norte'], metodo],
  );
  const solicitud = (folio: number, estado: string, extra: string, valores: string) => falla(
    `INSERT INTO solicitudes_factura (empresa_id, privada_id, ticket_id, datos_fiscales, base_centavos, iva_centavos, total_centavos, estado${extra}) SELECT empresa_id, privada_id, id, '{}', 9000, 1440, 10440, $2${valores} FROM tickets WHERE folio = $1`, [folio, estado],
  );

  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo']);
    owner = new Client({ connectionString: e.base.urlOwner });
    db = new Client({ connectionString: e.base.urlAdmin });
    await owner.connect();
    await db.connect();
    // Corre como en su momento: antes de las versiones de los datos fiscales (SCRUM-85), que sin facturas se revierten.
    await db.query('DELETE FROM datos_fiscales');
    await new VersionesFiscales1797281500000().down(qr());
  });
  afterAll(async () => {
    await owner.end();
    await db.end();
    await e.cerrar();
  });

  it('up y down repetibles; una factura `emitida` de antes pasa a hecha', async () => {
    const antes = await esquema();
    expect([antes.columnas, antes.checks.length, antes.indices.length, antes.forzadas]).toEqual([['gestionada_en', 'motivo_rechazo'], 3, 3, ['datos_fiscales', 'solicitudes_factura', 'tickets']]);
    await migracion.up(qr());
    expect(await esquema()).toEqual(antes);
    await migracion.down(qr());
    await migracion.down(qr());
    const sin = await esquema();
    expect([sin.columnas, sin.checks.length, sin.indices, sin.forzadas]).toEqual([[], 1, [], antes.forzadas]);
    expect(await ticket(980000, 'efectivo', "'{}'")).toBeNull();
    expect(await solicitud(980000, 'emitida', ', folio_fiscal', ", 'F-0'")).toBeNull();
    await migracion.up(qr());
    expect(await esquema()).toEqual(antes);
    expect((await db.query('SELECT estado FROM solicitudes_factura')).rows).toEqual([{ estado: 'hecha' }]);
  });

  it('los candados: un juego activo por titular, factura con sus datos y nunca en línea, folio fiscal único y con lo que exige cada estado', async () => {
    const juego = `INSERT INTO datos_fiscales (empresa_id, privada_id, titular_id, rfc, razon_social, regimen, cp, uso_cfdi, activo) SELECT empresa_id, privada_id, id, 'PUAA900101AB1', 'Ana', '605', '27000', 'S01', $2 FROM titulares WHERE id = $1`;
    expect(await falla(juego, [e.ids.titulares.ana, true])).toBeNull();
    expect(await falla(juego, [e.ids.titulares.ana, true])).toEqual(['23505', 'datos_fiscales_activo_uq']);
    expect(await ticket(980001, 'efectivo', 'NULL')).toEqual(['23514', 'tickets_factura_ck']);
    expect(await ticket(980002, 'en_linea', "'{}'")).toEqual(['23514', 'tickets_factura_ck']);
    expect(await ticket(980003, 'efectivo', "'{}'")).toBeNull();
    expect(await solicitud(980003, 'hecha', '', '')).toEqual(['23514', 'solicitudes_factura_atendida_ck']);
    expect(await solicitud(980003, 'rechazada', '', '')).toEqual(['23514', 'solicitudes_factura_atendida_ck']);
    expect(await solicitud(980003, 'emitida', '', '')).toEqual(['23514', 'solicitudes_factura_estado_ck']);
    expect(await solicitud(980003, 'hecha', ', folio_fiscal', ", 'F-0'")).toEqual(['23505', 'solicitudes_factura_folio_uq']);
  });

  it('down se niega con 55000 si ya hay tickets con factura, sin cambiar nada', async () => {
    const antes = await esquema();
    await expect(migracion.down(qr())).rejects.toMatchObject({ code: '55000' });
    expect(await esquema()).toEqual(antes);
  });
});
