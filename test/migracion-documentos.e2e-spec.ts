import { Client } from 'pg';
import type { QueryRunner } from 'typeorm';
import { DocumentosTitular1797279600000 } from '../src/db/migraciones/1797279600000-documentos-titular';
import { AltasEnEspera1797280100000 } from '../src/db/migraciones/1797280100000-altas-en-espera';
import { FirmasEnAlta1797280700000 } from '../src/db/migraciones/1797280700000-firmas-en-alta';
import { PreRegistro1797280800000 } from '../src/db/migraciones/1797280800000-pre-registro';
import { EnlacesFirma1797279800000 } from '../src/db/migraciones/1797279800000-enlaces-firma';
import { Firmas1797279700000 } from '../src/db/migraciones/1797279700000-firmas';
import { escenarioHttp } from './arnes';

/** Spec 045: la tabla, sus candados y su RLS; `down` se niega si ya hay documentos. Corre con el dueño. */
describe('migración documentos del titular (spec 045)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let owner: Client;
  let db: Client;
  const qr = () => ({ query: (sql: string, params?: unknown[]) => owner.query(sql, params) }) as unknown as QueryRunner;
  const migracion = new DocumentosTitular1797279600000();
  const esquema = async () => (await db.query(
    `SELECT c.relrowsecurity AS rls, c.relforcerowsecurity AS forzada, (SELECT count(*)::int FROM pg_policies p WHERE p.tablename = 'documentos_titular') AS politicas,
       (SELECT count(*)::int FROM pg_constraint WHERE conrelid = c.oid) AS restricciones, has_table_privilege('keyloop_app', c.oid, 'UPDATE') AS edita, has_table_privilege('keyloop_app', c.oid, 'DELETE') AS borra
     FROM pg_class c WHERE c.relname = 'documentos_titular'`)).rows;
  let n = 0;
  const fila = (valores: Record<string, string>): Promise<[string, string] | null> => {
    const v: Record<string, string> = { clase: "'ine'", estado: "'activo'", origen: "'pdf'", bytes: '10', activo_en: 'now()', ...valores };
    return db.query(
      `INSERT INTO documentos_titular (empresa_id, privada_id, creado_por, titular_id, clave, huella, ${Object.keys(v).join(', ')}) SELECT empresa_id, privada_id, $2, id, 'k-' || $3::int, 'h', ${Object.values(v).join(', ')} FROM titulares WHERE id = $1`,
      [e.ids.titulares.ana, e.ids.usuarios['caja.norte'], ++n],
    ).then(() => null, (x: { code: string; constraint: string }) => [x.code, x.constraint]);
  };

  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo']);
    owner = new Client({ connectionString: e.base.urlOwner });
    db = new Client({ connectionString: e.base.urlAdmin });
    await owner.connect();
    await db.connect();
    // Las siguientes se apoyan en esta tabla: primero se quitan, como al revertir de verdad.
    await owner.query('BEGIN');
    await new PreRegistro1797280800000().down(qr());
    await new FirmasEnAlta1797280700000().down(qr());
    await new AltasEnEspera1797280100000().down(qr());
    await new EnlacesFirma1797279800000().down(qr());
    await owner.query('COMMIT');
    await new Firmas1797279700000().down(qr());
  });
  afterAll(async () => {
    await owner.end();
    await db.end();
    await e.cerrar();
  });

  it('up y down repetibles, con RLS forzada y sin DELETE', async () => {
    const antes = await esquema();
    expect(antes).toEqual([{ rls: true, forzada: true, politicas: 5, restricciones: expect.any(Number), edita: true, borra: false }]);
    await migracion.up(qr());
    expect(await esquema()).toEqual(antes);
    await migracion.down(qr());
    await migracion.down(qr());
    expect(await esquema()).toEqual([]);
    await migracion.up(qr());
    expect(await esquema()).toEqual(antes);
  });

  it('uno activo por clase, y cada estado con sus datos', async () => {
    expect(await fila({})).toBeNull();
    expect(await fila({})).toEqual(['23505', 'documentos_titular_activo_uq']);
    expect(await fila({ clase: "'pasaporte'" })).toEqual(['23514', 'documentos_titular_clase_ck']);
    expect(await fila({ clase: "'comprobante_domicilio'", bytes: '0' })).toEqual(['23514', 'documentos_titular_estado_ck']);
    expect(await fila({ clase: "'comprobante_domicilio'", origen: "'fotos'", paginas: '21' })).toEqual(['23514', 'documentos_titular_origen_ck']);
    expect(await fila({ estado: "'eliminado'", baja_en: 'now()' })).toEqual(['23514', 'documentos_titular_estado_ck']);
    expect(await fila({ estado: "'pendiente'", activo_en: 'NULL' })).toBeNull();
  });

  it('down se niega con 55000 si hay documentos, sin cambiar nada', async () => {
    const antes = await esquema();
    await expect(migracion.down(qr())).rejects.toMatchObject({ code: '55000' });
    expect(await esquema()).toEqual(antes);
  });
});
