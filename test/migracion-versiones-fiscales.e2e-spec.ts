import { Client } from 'pg';
import type { QueryRunner } from 'typeorm';
import { VersionesFiscales1797281500000 } from '../src/db/migraciones/1797281500000-versiones-fiscales';
import { escenarioHttp } from './arnes';

/** SCRUM-85, AC-6: la migración corre como el dueño sobre copias de antes; no cambia ni borra nada, y `down` se niega si ya hay más de una versión. */
type Datos = Record<string, string | null>;
const completos = (rfc: string, razonSocial: string, correo: string | null = 'demo@ejemplo.test'): Datos => ({ rfc, razonSocial, regimenFiscal: '612', codigoPostal: '27000', usoCfdi: 'G03', correo });

describe('migración versiones de datos fiscales (SCRUM-85)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let owner: Client;
  let db: Client;
  let folio = 990_000;
  const migracion = new VersionesFiscales1797281500000();
  const correr = async (sentido: 'up' | 'down') => {
    await owner.query('BEGIN');
    try {
      await migracion[sentido]({ query: (sql: string) => owner.query(sql) } as unknown as QueryRunner);
      await owner.query('COMMIT');
    } catch (y) {
      await owner.query('ROLLBACK');
      throw y;
    }
  };
  const esquema = async () => (await db.query(
    `SELECT conname AS n, pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conrelid IN ('datos_fiscales'::regclass, 'tickets'::regclass, 'solicitudes_factura'::regclass)
     UNION ALL SELECT tgname, tgenabled::text FROM pg_trigger WHERE tgrelid = 'datos_fiscales'::regclass AND NOT tgisinternal
     UNION ALL SELECT indexname, indexdef FROM pg_indexes WHERE tablename IN ('datos_fiscales', 'tickets', 'solicitudes_factura')
     UNION ALL SELECT table_name || '.' || column_name, is_nullable FROM information_schema.columns WHERE table_name IN ('datos_fiscales', 'tickets', 'solicitudes_factura')
     UNION ALL SELECT relname, relforcerowsecurity::text FROM pg_class WHERE relname IN ('datos_fiscales', 'tickets', 'solicitudes_factura') ORDER BY 1, 2`,
  )).rows;
  /** Cada fila de antes, entera, sin la columna nueva. */
  const filas = async (ids?: string[]) => (await db.query(
    `SELECT to_jsonb(t) - 'datos_fiscales_id' AS f FROM tickets t UNION ALL SELECT to_jsonb(s) - 'datos_fiscales_id' FROM solicitudes_factura s
     UNION ALL SELECT to_jsonb(d) FROM datos_fiscales d WHERE $1::uuid[] IS NULL OR id = ANY ($1) UNION ALL SELECT to_jsonb(i) FROM titulares i ORDER BY 1`, [ids ?? null],
  )).rows.map((r) => r.f);
  const juego = async (titular: string, d: Datos) => (await db.query(
    `INSERT INTO datos_fiscales (empresa_id, privada_id, titular_id, rfc, razon_social, regimen, cp, uso_cfdi, correo) SELECT empresa_id, privada_id, id, $2, $3, $4, $5, $6, $7 FROM titulares WHERE id = $1 RETURNING id`,
    [titular, d.rfc, d.razonSocial, d.regimenFiscal, d.codigoPostal, d.usoCfdi, d.correo],
  )).rows[0].id as string;
  const ticket = async (titular: string, copia: Datos | null, factura?: { estado: string; copia?: Datos }) => {
    const n = ++folio;
    const id = (await db.query(
      `INSERT INTO tickets (empresa_id, privada_id, folio, titular_id, cajero_id, tarifa_id, metodo, subtotal_centavos, extras_centavos, base_iva_centavos, iva_centavos, total_centavos, idempotency_key, requiere_factura, datos_fiscales, creado_en)
       SELECT empresa_id, privada_id, $2::bigint, id, $3, (SELECT id FROM tarifas t WHERE t.privada_id = titulares.privada_id LIMIT 1), 'efectivo', 9000, 0, 9000, 0, 9000, 'v-' || $2::text, $4, $5, '2026-11-01T12:00:00Z'::timestamptz + ($2::bigint - 990000) * interval '1 hour'
       FROM titulares WHERE id = $1 RETURNING id`, [titular, n, e.ids.usuarios['caja.norte'], !!factura, copia && JSON.stringify(copia)],
    )).rows[0].id as string;
    if (factura) {
      await db.query(
        `INSERT INTO solicitudes_factura (empresa_id, privada_id, ticket_id, datos_fiscales, base_centavos, iva_centavos, total_centavos, estado, folio_fiscal, motivo_rechazo, creado_en)
         SELECT empresa_id, privada_id, id, $2, 9000, 0, 9000, $3, $4, $5, creado_en FROM tickets WHERE id = $1`,
        [id, JSON.stringify(factura.copia ?? copia), factura.estado, ['hecha', 'por_cancelar'].includes(factura.estado) ? `F-${n}` : null, factura.estado === 'rechazada' ? 'prueba' : null],
      );
    }
    return id;
  };
  const ligas = async (id: string) => (await db.query(
    `SELECT v.rfc, v.razon_social AS razon, v.activo, s.estado, w.rfc AS rfc_factura FROM tickets t LEFT JOIN datos_fiscales v ON v.id = t.datos_fiscales_id
     LEFT JOIN solicitudes_factura s ON s.ticket_id = t.id LEFT JOIN datos_fiscales w ON w.id = s.datos_fiscales_id WHERE t.id = $1`, [id],
  )).rows[0];

  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo']);
    owner = new Client({ connectionString: e.base.urlOwner });
    db = new Client({ connectionString: e.base.urlAdmin });
    await owner.connect();
    await db.connect();
  });
  afterAll(async () => {
    await owner.end();
    await db.end();
    await e.cerrar();
  });

  it('ida y vuelta con una versión por titular: el esquema y las filas quedan iguales, y lo cobrado con versiones recupera su copia', async () => {
    const con = await esquema();
    await correr('down');
    const [sin, antes] = [await esquema(), await filas()];
    expect(sin).not.toEqual(con);
    await correr('up');
    expect([await esquema(), await filas()]).toEqual([con, antes]);
    // Cobrados ya con la migración: sin copia.
    const d = completos('MUEJ900101AB1', 'José Muestra');
    const v = await juego(e.ids.titulares.jose, d);
    const id = (await db.query(
      `INSERT INTO tickets (empresa_id, privada_id, folio, titular_id, cajero_id, tarifa_id, metodo, subtotal_centavos, extras_centavos, base_iva_centavos, iva_centavos, total_centavos, idempotency_key, requiere_factura, datos_fiscales_id)
       SELECT empresa_id, privada_id, 989000, id, $2, (SELECT id FROM tarifas t WHERE t.privada_id = titulares.privada_id LIMIT 1), 'efectivo', 9000, 0, 9000, 0, 9000, 'v-0', true, $3 FROM titulares WHERE id = $1 RETURNING id`, [e.ids.titulares.jose, e.ids.usuarios['caja.norte'], v],
    )).rows[0].id;
    await db.query("INSERT INTO solicitudes_factura (empresa_id, privada_id, ticket_id, base_centavos, iva_centavos, total_centavos) SELECT empresa_id, privada_id, id, 9000, 0, 9000 FROM tickets WHERE id = $1", [id]);
    await correr('down');
    expect(await esquema()).toEqual(sin);
    expect((await db.query('SELECT t.datos_fiscales AS t, s.datos_fiscales AS s FROM tickets t JOIN solicitudes_factura s ON s.ticket_id = t.id WHERE t.id = $1', [id])).rows).toEqual([{ t: d, s: d }]);
  });

  it('AC-6: conserva cada dato anterior; lo que difiere entra como versión apagada y cada ticket y factura queda con la suya', async () => {
    const { ana, maria, jardines, luis } = e.ids.titulares;
    const hoy = completos('PUAA900101AB1', 'Ana Prueba');
    const vieja = completos('PUAA900101ZZ9', 'Ana Vieja');
    const masVieja = completos('PUAA900101XX1', 'Ana Más Vieja', null);
    const activa = await juego(ana, hoy);
    const t = {
      igual: await ticket(ana, hoy, { estado: 'hecha' }), vieja: await ticket(ana, vieja, { estado: 'pendiente' }), repetida: await ticket(ana, vieja, { estado: 'rechazada' }),
      // La factura llevaba otros que su ticket: se conservan los dos.
      dos: await ticket(ana, vieja, { estado: 'por_cancelar', copia: masVieja }),
      sinJuego: await ticket(maria, completos('CUEM900101AB1', 'María Cuenta'), { estado: 'cancelada' }),
      // Proveedor sin factura: solo RFC y razón social.
      proveedor: await ticket(jardines, { rfc: 'JDE010101AB1', razonSocial: 'Jardines Demo SA de CV' }), proveedorViejo: await ticket(jardines, { rfc: 'JDE010101ZZ9', razonSocial: 'Jardines Antes' }),
      nada: await ticket(luis, null),
    };
    const previas = (await db.query('SELECT id FROM datos_fiscales')).rows.map((r) => r.id as string);
    const antes = await filas();
    await correr('up');
    expect(await filas(previas)).toEqual(antes);

    expect(await ligas(t.igual)).toEqual({ rfc: hoy.rfc, razon: hoy.razonSocial, activo: true, estado: 'hecha', rfc_factura: hoy.rfc });
    expect(await ligas(t.vieja)).toEqual({ rfc: vieja.rfc, razon: vieja.razonSocial, activo: false, estado: 'pendiente', rfc_factura: null });
    expect(await ligas(t.repetida)).toMatchObject({ rfc: vieja.rfc, rfc_factura: vieja.rfc });
    expect(await ligas(t.dos)).toMatchObject({ rfc: vieja.rfc, rfc_factura: masVieja.rfc });
    expect(await ligas(t.sinJuego)).toMatchObject({ rfc: 'CUEM900101AB1', activo: false, rfc_factura: 'CUEM900101AB1' });
    expect(await ligas(t.proveedor)).toMatchObject({ rfc: 'JDE010101AB1', activo: true });
    expect(await ligas(t.proveedorViejo)).toMatchObject({ rfc: 'JDE010101ZZ9', razon: 'Jardines Antes', activo: false });
    expect(await ligas(t.nada)).toMatchObject({ rfc: null });
    // Tres de Ana (la repetida no se duplica), con la fecha del primer cobro que la llevó; la activa sigue siendo la misma.
    const deAna = (await db.query('SELECT id, rfc, correo, activo, creado_en = (SELECT min(creado_en) FROM tickets WHERE datos_fiscales_id = d.id) AS fecha FROM datos_fiscales d WHERE titular_id = $1 ORDER BY rfc', [ana])).rows;
    expect(deAna).toEqual([
      { id: activa, rfc: hoy.rfc, correo: hoy.correo, activo: true, fecha: expect.any(Boolean) }, { id: expect.any(String), rfc: masVieja.rfc, correo: null, activo: false, fecha: null }, { id: expect.any(String), rfc: vieja.rfc, correo: vieja.correo, activo: false, fecha: true },
    ]);
    expect((await db.query('SELECT regimen, cp, uso_cfdi, correo FROM datos_fiscales WHERE rfc = $1', ['JDE010101ZZ9'])).rows).toEqual([{ regimen: null, cp: null, uso_cfdi: null, correo: null }]);
  });

  it('down se niega con 55000 si ya hay más de una versión, sin cambiar nada', async () => {
    const antes = [await esquema(), await filas()];
    await expect(correr('down')).rejects.toMatchObject({ code: '55000' });
    expect([await esquema(), await filas()]).toEqual(antes);
  });

  it('una copia sin RFC no detiene la migración ni se inventa: se queda como está, sin ligar', async () => {
    await db.query('DELETE FROM solicitudes_factura; DELETE FROM tickets; DELETE FROM datos_fiscales');
    await correr('down');
    const id = await ticket(e.ids.titulares.ana, {}, { estado: 'hecha' });
    const antes = await filas();
    await correr('up');
    expect(await filas()).toEqual(antes);
    expect(await ligas(id)).toMatchObject({ rfc: null, estado: 'hecha', rfc_factura: null });
  });
});
