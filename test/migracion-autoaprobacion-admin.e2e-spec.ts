import { Client } from 'pg';
import type { QueryRunner } from 'typeorm';
import { AutoaprobacionAdmin1797278500000 } from '../src/db/migraciones/1797278500000-autoaprobacion-admin';
import { CorregirCortes1797281100000 } from '../src/db/migraciones/1797281100000-corregir-cortes';
import { CalendarioCobro1797282200000 } from '../src/db/migraciones/1797282200000-calendario-cobro';
import { CajaInicial1797281300000 } from '../src/db/migraciones/1797281300000-caja-inicial';
import { escenarioHttp } from './arnes';

/**
 * Spec 035 (T-1, AC-9): la migración que pasa la regla de dos personas de CHECK a políticas RLS. Es idempotente, `down` es simétrico
 * (up → down → up) y se niega (55000) mientras haya algo autoaprobado en `solicitudes`, `reembolsos` o `pagos_en_linea_devoluciones`,
 * sin dejar el RLS sin forzar. Los datos se siembran con el superusuario; `up` y `down` corren con el dueño (`keyloop_owner`), como las
 * migraciones reales (con FORCE el dueño no ve filas, y es ahí donde falla un `NO FORCE` olvidado).
 */
describe('migración de la aprobación automática del administrador (spec 035, AC-9)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  let owner: Client;
  const qr = () => ({ query: (sql: string, params?: unknown[]) => owner.query(sql, params) }) as unknown as QueryRunner;
  const migracion = new AutoaprobacionAdmin1797278500000();
  let empresa = '';
  let norte = '';
  let caja = '';
  let admin = '';

  const estructura = async () => {
    const checks = (await db.query(
      "SELECT conname FROM pg_constraint WHERE conname IN ('solicitudes_dos_personas_ck', 'reembolsos_dos_personas_ck', 'pagos_en_linea_devoluciones_dos_personas_ck') ORDER BY 1",
    )).rows.map((f: { conname: string }) => f.conname);
    const politicas = (await db.query(
      "SELECT policyname, permissive, cmd FROM pg_policies WHERE tablename = 'solicitudes' AND policyname LIKE 'dos_personas_%' ORDER BY policyname",
    )).rows;
    const funcion = Number((await db.query("SELECT count(*) AS n FROM pg_proc WHERE proname = 'app_es_administrador'")).rows[0].n);
    const forzadas = (await db.query("SELECT relname, relforcerowsecurity AS f FROM pg_class WHERE relname IN ('solicitudes', 'reembolsos', 'pagos_en_linea_devoluciones') ORDER BY relname")).rows;
    return { checks, politicas, funcion, forzadas };
  };
  const FORZADAS = [{ relname: 'pagos_en_linea_devoluciones', f: true }, { relname: 'reembolsos', f: true }, { relname: 'solicitudes', f: true }];
  const NUEVA = {
    checks: [],
    politicas: [{ policyname: 'dos_personas_insert', permissive: 'RESTRICTIVE', cmd: 'INSERT' }, { policyname: 'dos_personas_update', permissive: 'RESTRICTIVE', cmd: 'UPDATE' }],
    funcion: 1,
    forzadas: FORZADAS,
  };
  const VIEJA = {
    checks: ['pagos_en_linea_devoluciones_dos_personas_ck', 'reembolsos_dos_personas_ck', 'solicitudes_dos_personas_ck'],
    politicas: [],
    funcion: 0,
    forzadas: FORZADAS,
  };
  /** Una solicitud de suspensión; `resuelta` la deja aprobada por esa persona. */
  const solicitud = async (resuelta: string | null, tag: string): Promise<string> =>
    (await db.query(
      `INSERT INTO solicitudes (empresa_id, privada_id, tipo, estado, tag_id, motivo, solicitada_por, resuelta_por, resuelta_en)
       VALUES ($1, $2, 'suspension', $3, $4, 'x', $5, $6, CASE WHEN $6::uuid IS NULL THEN NULL ELSE now() END) RETURNING id`,
      [empresa, norte, resuelta ? 'aprobada' : 'pendiente', tag, caja, resuelta],
    )).rows[0].id;

  beforeAll(async () => {
    e = await escenarioHttp([]);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
    owner = new Client({ connectionString: e.base.urlOwner });
    await owner.connect();
    empresa = e.ids.empresas.innovaccess;
    norte = e.ids.privadas.norte;
    caja = e.ids.usuarios['caja.norte'];
    admin = e.ids.usuarios['admin.demo'];
  });
  afterAll(async () => {
    await owner.end();
    await db.end();
    await e.cerrar();
  });

  it('up deja las dos políticas RESTRICTIVE y la función, sin los tres CHECK; up otra vez no falla', async () => {
    expect(await estructura()).toEqual(NUEVA);
    await migracion.up(qr());
    expect(await estructura()).toEqual(NUEVA);
  });

  it('down se niega (55000) con una solicitud autoaprobada, un reembolso o una devolución autoaprobados, y no deja el RLS sin forzar', async () => {
    const tag = e.ids.tags['norte:10000001'];
    const propia = await solicitud(caja, tag); // la resolvió quien la pidió
    await expect(migracion.down(qr())).rejects.toMatchObject({ code: '55000' });
    expect(await estructura()).toEqual(NUEVA);
    await db.query('DELETE FROM solicitudes WHERE id = $1', [propia]);

    // lo que cobró quien la resuelve también cuenta (el administrador que aprueba lo que él cobró)
    const cobrada = (await db.query(
      `INSERT INTO solicitudes (empresa_id, privada_id, tipo, estado, tag_id, motivo, solicitada_por, registro_dinero_por, resuelta_por, resuelta_en)
       VALUES ($1, $2, 'suspension', 'aprobada', $3, 'x', $4, $5, $5, now()) RETURNING id`,
      [empresa, norte, tag, caja, admin],
    )).rows[0].id as string;
    await expect(migracion.down(qr())).rejects.toMatchObject({ code: '55000' });
    await db.query('DELETE FROM solicitudes WHERE id = $1', [cobrada]);

    const resuelta = await solicitud(admin, tag); // otra persona: no cuenta
    const reembolso = (autorizo: string) =>
      db.query(
        `INSERT INTO reembolsos (empresa_id, privada_id, solicitud_id, tag_id, monto_centavos, sugerido_centavos, metodo, ticket_ids, desde_mes, hasta_mes, meses, solicitado_por, autorizo_por)
         VALUES ($1, $2, $3, $4, 100, 100, 'efectivo', '{00000000-0000-4000-8000-000000000001}'::uuid[], '2027-01-01', '2027-01-01', 1, $5, $6)`,
        [empresa, norte, resuelta, tag, caja, autorizo],
      );
    await reembolso(caja); // el administrador aprobó lo que pidió: solo se puede desde la 035
    await expect(migracion.down(qr())).rejects.toMatchObject({ code: '55000' });
    expect(await estructura()).toEqual(NUEVA);
    await db.query('DELETE FROM reembolsos WHERE solicitud_id = $1', [resuelta]);

    // devolución autoaprobada: sin las FK ni el trigger (replica), porque no hace falta un pago real para probar la comprobación
    await db.query('SET session_replication_role = replica');
    await db.query(
      `INSERT INTO pagos_en_linea_devoluciones (empresa_id, privada_id, solicitud_id, pago_id, ticket_id, monto_centavos, sugerido_centavos, solicitado_por, autorizo_por)
       VALUES ($1, $2, $3, gen_random_uuid(), gen_random_uuid(), 100, 100, $4, $4)`,
      [empresa, norte, resuelta, caja],
    );
    await db.query('SET session_replication_role = DEFAULT');
    await expect(migracion.down(qr())).rejects.toMatchObject({ code: '55000' });
    expect(await estructura()).toEqual(NUEVA);
    await db.query('SET session_replication_role = replica');
    await db.query('DELETE FROM pagos_en_linea_devoluciones');
    await db.query('SET session_replication_role = DEFAULT');
    await db.query('DELETE FROM solicitudes WHERE id = $1', [resuelta]);
  });

  it('sin nada autoaprobado: down → down → up; con los CHECK de vuelta la base vuelve a rechazar a quien resuelve lo suyo, también al administrador', async () => {
    // SCRUM-92: sus políticas usan `app_es_administrador()`. Lee la función que parcha, así que necesita las filas, como en TypeORM.
    await new CalendarioCobro1797282200000().down({ query: async (sql: string) => (await owner.query(sql)).rows } as unknown as QueryRunner);
    await db.query('DELETE FROM cajas_iniciales');
    await new CajaInicial1797281300000().down(qr()); // SCRUM-82: igual
    await new CorregirCortes1797281100000().down(qr()); // spec 057: su política usa `app_es_administrador()`
    await migracion.down(qr());
    expect(await estructura()).toEqual(VIEJA);
    await migracion.down(qr()); // idempotente
    expect(await estructura()).toEqual(VIEJA);
    const tag = e.ids.tags['norte:10000001'];
    await expect(solicitud(caja, tag)).rejects.toMatchObject({ code: '23514', constraint: 'solicitudes_dos_personas_ck' });
    await migracion.up(qr());
    expect(await estructura()).toEqual(NUEVA);
    const propia = await solicitud(caja, tag); // ya no hay CHECK: la defienden las políticas
    expect(propia).toEqual(expect.any(String));
  });
});
