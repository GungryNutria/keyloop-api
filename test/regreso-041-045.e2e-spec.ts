import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from 'pg';
import { conDesde, escenarioHttp } from './arnes';

const V = '/api/v1';
const SCRIPT = join(__dirname, '..', 'scripts', 'regreso-041-045.sql');
/** Como `limpieza-privada`: con el psql real (`PSQL_BIN` o el del PATH). En CI es obligatorio; en local, sin psql se omite. */
const PSQL = process.env.PSQL_BIN ?? 'psql';
const hayPsql = spawnSync(PSQL, ['--version']).status === 0;
if (!hayPsql && !process.env.CI) console.warn('Sin psql (PSQL_BIN): se omiten las pruebas de scripts/regreso-041-045.sql');
const FISCALES = { rfc: 'PUAA900101AB1', razonSocial: 'Ana Prueba', regimenFiscal: '605', codigoPostal: '27000', usoCfdi: 'S01', correo: 'ana.factura@ejemplo.test' };
const FOLIO = '11111111-2222-4333-8444-555555555555';

/** Lo que deja la versión anterior a la 041 si vuelve a trabajar sobre la base ya migrada: no conoce el inventario ni las facturas. Datos ficticios. */
(hayPsql || process.env.CI ? describe : describe.skip)('scripts/regreso-041-045.sql', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  let carpeta = '';
  let privada = '';
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte']);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
    carpeta = mkdtempSync(join(tmpdir(), 'regreso-'));
    privada = (await db.query('SELECT nombre FROM privadas WHERE id = $1', [e.ids.privadas.norte])).rows[0].nombre;
  });
  afterAll(async () => {
    rmSync(carpeta, { recursive: true, force: true });
    await db.end();
    await e.cerrar();
  });

  const correr = (url: string, lista = join(carpeta, 'lista.csv')) => {
    const r = spawnSync(PSQL, ['-X', '-d', url, '-v', `lista=${lista}`, '-f', SCRIPT], { encoding: 'utf8', cwd: carpeta, env: { ...process.env, PGCLIENTENCODING: 'UTF8' } });
    return { codigo: r.status, salida: `${r.stdout}${r.stderr}` };
  };
  const inventario = async () => Object.fromEntries((await db.query("SELECT numero, estado, motivo_bloqueo AS motivo FROM inventario_tags WHERE privada_id = $1 AND numero IN ('10000001', '10000003', '10000004', '10000950') ORDER BY 1", [e.ids.privadas.norte])).rows.map((f) => [f.numero, [f.estado, f.motivo]]));
  const facturas = async () => (await db.query('SELECT ticket_id, estado, folio_fiscal, motivo_cancelacion, datos_fiscales_id FROM solicitudes_factura ORDER BY creado_en')).rows;

  it('se niega con un rol que no ve todas las filas, y no cambia nada', async () => {
    await db.query("DELETE FROM inventario_tags WHERE privada_id = $1 AND numero = '10000004'", [e.ids.privadas.norte]);
    await db.query("UPDATE inventario_tags SET estado = 'libre' WHERE privada_id = $1 AND numero = '10000001'", [e.ids.privadas.norte]);
    await db.query("UPDATE inventario_tags SET estado = 'bloqueado', motivo_bloqueo = 'robado' WHERE privada_id = $1 AND numero = '10000003'", [e.ids.privadas.norte]);
    const antes = await inventario();
    for (const url of [e.base.urlOwner, e.base.urlApp]) {
      const r = correr(url);
      expect([r.codigo === 0, /no ve todas las filas/.test(r.salida)]).toEqual([false, true]);
    }
    expect(await inventario()).toEqual(antes);
  });

  it('pone al día el inventario y las facturas igual que la API, y repetirlo no cambia nada', async () => {
    const [caja, supervisor, admin] = [e.api('caja.norte'), e.api('super.norte'), e.api('admin.demo')];
    expect((await caja.put(`${V}/titulares/${e.ids.titulares.ana}/datos-fiscales`, FISCALES)).status).toBe(200);
    const vender = async (llave: string) => {
      const cobro = await conDesde(caja, { titularId: e.ids.titulares.ana, metodo: 'efectivo', requiereFactura: true, renglones: [{ tagId: e.ids.tags['norte:10000003'], esquema: 'mensual', meses: 1 }], totalEsperadoCentavos: 10_440 });
      const r = await caja.post(`${V}/tickets`, cobro).set('Idempotency-Key', llave);
      expect([r.status, r.body.codigo]).toEqual([201, undefined]);
      return r.body as { id: string; factura: { id: string } };
    };
    const [hecha, pendiente] = [await vender('regreso-1'), await vender('regreso-2')];
    expect((await supervisor.post(`${V}/facturas/${hecha.factura.id}/hecha`, { folioFiscal: FOLIO })).status).toBe(200);
    const antes = await facturas();
    for (const t of [pendiente, hecha]) expect((await admin.post(`${V}/tickets/${t.id}/solicitar-anulacion`, { motivo: 'prueba', devolucion: { montoCentavos: 0 } })).status).toBe(201);
    const comoLaApi = await facturas();
    expect(comoLaApi.map((f) => f.estado)).toEqual(['por_cancelar', 'cancelada']);
    // La versión vieja anula el ticket y no toca la factura.
    for (const f of antes) await db.query('UPDATE solicitudes_factura SET estado = $2, motivo_cancelacion = $3, datos_fiscales_id = $4 WHERE ticket_id = $1', [f.ticket_id, f.estado, f.motivo_cancelacion, f.datos_fiscales_id]);

    const r = correr(e.base.urlAdmin);
    expect([r.codigo, r.salida]).toEqual([0, expect.stringContaining('LISTO')]);
    expect(await facturas()).toEqual(comoLaApi);
    expect(comoLaApi[0].folio_fiscal?.toUpperCase()).toBe(FOLIO.toUpperCase());
    expect(await inventario()).toEqual({ 10000001: ['entregado', null], 10000003: ['entregado', null], 10000004: ['entregado', null], 10000950: ['libre', null] });

    // Los vendidos estando bloqueados: con su privada, en un archivo, y en la bitácora, que nadie puede borrar.
    const lista = readFileSync(join(carpeta, 'lista.csv'), 'utf8');
    expect(lista.trim().split(/\r?\n/).slice(1).map((x) => x.split(',').slice(0, 3))).toEqual([[privada, '10000003', 'robado']]);
    const bitacora = async () => (await db.query("SELECT privada_id, antes, despues, autor_sistema FROM bitacora WHERE entidad = 'inventario_tag' AND accion = 'regreso'")).rows;
    const [b] = await bitacora();
    expect(b).toEqual({ privada_id: e.ids.privadas.norte, antes: { numero: '10000003', estado: 'bloqueado', motivoBloqueo: 'robado' }, despues: { numero: '10000003', estado: 'en_uso' }, autor_sistema: 'migracion' });

    const estado = [await inventario(), await facturas()];
    expect(correr(e.base.urlAdmin, join(carpeta, 'otra vez.csv')).codigo).toBe(0);
    expect([await inventario(), await facturas()]).toEqual(estado);
    expect(await bitacora()).toHaveLength(1);
    expect(readFileSync(join(carpeta, 'otra vez.csv'), 'utf8')).toBe(lista); // repetirlo no pierde la lista
  });
});
