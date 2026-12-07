import { randomBytes } from 'node:crypto';
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import { crearDs } from './arnes';
import { Acceso1795716600000 } from '../src/db/migraciones/1795716600000-acceso';
import { Anualidad1795733300000 } from '../src/db/migraciones/1795733300000-anualidad';
import { CamposOpcionales1795733600000 } from '../src/db/migraciones/1795733600000-campos-opcionales';
import { Contrasena1795733500000 } from '../src/db/migraciones/1795733500000-contrasena';
import { EmpresaUnica1795734000000 } from '../src/db/migraciones/1795734000000-empresa-unica';
import { Operador1795733400000 } from '../src/db/migraciones/1795733400000-operador';
import { Residentes1795733700000 } from '../src/db/migraciones/1795733700000-residentes';
import { ResidentesEndurecer1795733800000 } from '../src/db/migraciones/1795733800000-residentes-endurecer';
import { Restricciones1795716400000 } from '../src/db/migraciones/1795716400000-restricciones';
import { Seguridad1795716500000 } from '../src/db/migraciones/1795716500000-seguridad';
import { Tablas1795716301415 } from '../src/db/migraciones/1795716301415-tablas';
import { TitularOrigen1795734500000 } from '../src/db/migraciones/1795734500000-titular-origen';
import { Vigencia1795733061174 } from '../src/db/migraciones/1795733061174-vigencia';

const ANTES = [
  Tablas1795716301415, Restricciones1795716400000, Seguridad1795716500000, Acceso1795716600000, Vigencia1795733061174, Anualidad1795733300000,
  Operador1795733400000, Contrasena1795733500000, CamposOpcionales1795733600000, Residentes1795733700000, ResidentesEndurecer1795733800000, EmpresaUnica1795734000000,
];
const T = {
  empresa: '00000000-0000-4000-8000-0000000a0001', norte: '00000000-0000-4000-8000-0000000b0001', sur: '00000000-0000-4000-8000-0000000b0002', admin: '00000000-0000-4000-8000-0000000c0002',
  impNorte1: '00000000-0000-4000-8000-0000000d0001', impNorte2: '00000000-0000-4000-8000-0000000d0002', impPrevia: '00000000-0000-4000-8000-0000000d0003', impSur: '00000000-0000-4000-8000-0000000d0004',
};

describe('migración titular-origen (T-29, REQ-46): backfill de titulares.importacion_id', () => {
  let admin: Client;
  let nombre: string;
  let sql: Client;
  const url = (rol: string) => (process.env.TEST_DB_APP_URL as string).replace('keyloop_app:app', rol).replace(/\/keyloop_test$/, `/${nombre}`);
  const ownerDs = (migraciones: unknown[]): DataSource => {
    const ds = crearDs(url('keyloop_owner:owner'), 1);
    Object.assign(ds.options, { migrations: migraciones });
    return ds;
  };
  const migrar = async (migraciones: unknown[]) => {
    const ds = ownerDs(migraciones);
    await ds.initialize();
    try {
      return await ds.runMigrations({ transaction: 'each' });
    } finally {
      await ds.destroy();
    }
  };

  beforeAll(async () => {
    admin = new Client({ connectionString: process.env.TEST_PG_ADMIN_URL_USADA });
    await admin.connect();
    nombre = `keyloop_m_${randomBytes(5).toString('hex')}`;
    await admin.query(`CREATE DATABASE ${nombre} OWNER keyloop_owner`);
    await migrar(ANTES);
    sql = new Client({ connectionString: url('postgres:postgres') });
    await sql.connect();
    sql.on('error', () => undefined);
  });
  afterAll(async () => {
    await sql.end().catch(() => undefined);
    await admin.query(`DROP DATABASE IF EXISTS ${nombre} WITH (FORCE)`);
    await admin.end();
  });

  const titular = (clave: string | null, creado: string, privada = T.norte) =>
    sql.query("INSERT INTO titulares (empresa_id, privada_id, tipo, nombre, busqueda, clave_externa, creado_en) VALUES ($1, $2, 'proveedor', $3, $3, $4, $5) RETURNING id", [T.empresa, privada, `T ${clave ?? 'manual'} ${creado}`, clave, creado]).then((r) => r.rows[0].id as string);
  const importacion = (id: string, privada: string, creada: string, confirmada: string | null) =>
    sql.query("INSERT INTO importaciones (id, empresa_id, privada_id, archivo_nombre, archivo_sha256, estado, creada_por, creado_en, confirmada_en) VALUES ($1, $2, $3, 'a.xlsx', 'x', $6, $4, $5, $7)",
      [id, T.empresa, privada, T.admin, creada, confirmada ? 'confirmada' : 'vista_previa', confirmada]);

  it('asigna la importación confirmada que creó al titular (creado entre su vista previa y su confirmación) y deja sin origen a los demás', async () => {
    await sql.query('INSERT INTO empresas (id, nombre) VALUES ($1, $2)', [T.empresa, 'InnovAccess']);
    for (const [id, n] of [[T.norte, 'Norte'], [T.sur, 'Sur']]) await sql.query("INSERT INTO privadas (id, empresa_id, nombre, organizacion_carga) VALUES ($1, $2, $3, 'DEMO')", [id, T.empresa, n]);
    await sql.query("INSERT INTO usuarios (id, empresa_id, usuario, nombre, rol, hash) VALUES ($1, $2, 'admin.demo', 'Admin', 'administrador', 'x')", [T.admin, T.empresa]);
    // Una importación previa, dos de Norte, una de Sur y una vista previa que nunca se confirmó.
    await importacion(T.impPrevia, T.norte, '2026-10-01 09:00+00', '2026-10-01 09:05+00');
    await importacion(T.impNorte1, T.norte, '2026-11-10 10:00+00', '2026-11-10 10:30+00');
    await importacion(T.impNorte2, T.norte, '2026-12-01 10:00+00', '2026-12-01 10:30+00');
    await importacion(T.impSur, T.sur, '2026-11-10 10:00+00', '2026-11-10 10:30+00');
    await importacion('00000000-0000-4000-8000-0000000d0005', T.norte, '2026-12-03 10:00+00', null);

    const id = {
      deNorte1: await titular('A', '2026-11-10 10:15+00'), // creado dentro de la transacción de la importación 1 de Norte
      deNorte2: await titular('B', '2026-12-01 10:20+00'),
      deSur: await titular('C', '2026-11-10 10:15+00', T.sur),
      deKeyloopConClave: await titular('D', '2026-11-05 12:00+00'), // existía antes de la vista previa y solo tomó su clave
      sinClave: await titular(null, '2026-11-10 10:15+00'),
      fueraDeVentana: await titular('E', '2026-11-20 12:00+00'), // ninguna importación confirmada lo abarca
      sinVistaPrevia: await titular('F', '2026-12-03 10:15+00'), // solo hay una vista previa sin confirmar
    };

    expect((await migrar([...ANTES, TitularOrigen1795734500000])).map((m) => m.name)).toEqual(['TitularOrigen1795734500000']);
    const origen = Object.fromEntries((await sql.query('SELECT id, importacion_id FROM titulares')).rows.map((r) => [r.id, r.importacion_id]));
    expect(origen).toEqual({
      [id.deNorte1]: T.impNorte1, [id.deNorte2]: T.impNorte2, [id.deSur]: T.impSur,
      [id.deKeyloopConClave]: null, [id.sinClave]: null, [id.fueraDeVentana]: null, [id.sinVistaPrevia]: null,
    });
    // FORCE RLS quedó como estaba.
    expect((await sql.query("SELECT relname, relforcerowsecurity FROM pg_class WHERE relname IN ('titulares', 'importaciones') ORDER BY relname")).rows).toEqual([
      { relname: 'importaciones', relforcerowsecurity: true }, { relname: 'titulares', relforcerowsecurity: true },
    ]);
  });
});
