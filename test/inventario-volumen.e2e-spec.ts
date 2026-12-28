import { Client } from 'pg';
import { conContexto } from '../src/db/contexto';
import { situacionDe } from '../src/db/inventario';
import { baseAislada, crearDs, idsF1 } from './arnes';

/**
 * Spec 041: saber de quién es cada número de un archivo grande cuesta en proporción al archivo, también justo después de llenar la base, cuando Postgres
 * todavía no tiene estadísticas y cree que las tablas están casi vacías. Es lo que pasa al importar dos veces en el arranque: antes comparaba cada
 * número con todos (40 millones de comparaciones, 7 s) y lo hacía dos veces. Va con las de volumen, que corren solas.
 */
describe('situación de miles de números sin estadísticas (spec 041)', () => {
  const N = 6_400;
  let base: Awaited<ReturnType<typeof baseAislada>>;
  let db: Client;
  const ids = idsF1();
  const numero = (i: number) => String(90000000 + i);
  beforeAll(async () => {
    base = await baseAislada();
    db = new Client({ connectionString: base.urlAdmin });
    await db.connect();
    for (const t of ['tags', 'inventario_tags', 'titulares']) await db.query(`ALTER TABLE ${t} SET (autovacuum_enabled = false)`);
    await db.query(
      `INSERT INTO tags (empresa_id, privada_id, numero, titular_id) SELECT p.empresa_id, p.id, (90000000 + n)::text, $2 FROM privadas p, generate_series(0, $3::int - 1) AS n WHERE p.id = $1`, [ids.privadas.norte, ids.titulares.ana, N],
    );
    await db.query(
      `INSERT INTO inventario_tags (empresa_id, privada_id, numero, estado, origen) SELECT p.empresa_id, p.id, (90000000 + n)::text, 'entregado', 'importacion' FROM privadas p, generate_series(0, $2::int - 1) AS n WHERE p.id = $1`, [ids.privadas.norte, N],
    );
  });
  afterAll(async () => {
    await db.end();
    await base.destruir();
  });

  it('no compara cada número con todos los demás, y contesta en el orden pedido', async () => {
    await db.query("INSERT INTO inventario_tags (empresa_id, privada_id, numero, estado, motivo_bloqueo, origen) SELECT empresa_id, id, '89999999', 'bloqueado', 'robado', 'existente' FROM privadas WHERE id = $1", [ids.privadas.norte]);
    const ds = crearDs(base.urlApp, 1);
    await ds.initialize();
    try {
      const [{ empresa_id: empresaId }] = (await db.query('SELECT empresa_id FROM privadas WHERE id = $1', [ids.privadas.norte])).rows;
      const pedidos = [...Array.from({ length: N }, (_, i) => numero(N - 1 - i)), '89999999', '70000001', numero(5)];
      const t0 = performance.now();
      const r = await conContexto(ds, { empresaId, privadas: [ids.privadas.norte], privadaId: ids.privadas.norte, rol: 'administrador' }, (m) => situacionDe(m, ids.privadas.norte, pedidos));
      const ms = performance.now() - t0;
      console.log(`Situación de ${pedidos.length} números: ${ms.toFixed(0)} ms`);
      expect(r.map((x) => x.numero)).toEqual(pedidos);
      const deAna = { inventario: 'entregado', motivoBloqueo: null, tagId: expect.any(String), asignacion: 'activo', titularId: ids.titulares.ana, titular: 'Ana Prueba' };
      const nada = { tagId: null, asignacion: null, titularId: null, titular: null };
      expect(r[0]).toEqual({ numero: numero(N - 1), ...deAna });
      expect(r.slice(-3)).toEqual([{ numero: '89999999', inventario: 'bloqueado', motivoBloqueo: 'robado', ...nada }, { numero: '70000001', inventario: null, motivoBloqueo: null, ...nada }, { numero: numero(5), ...deAna }]);
      expect(ms).toBeLessThan(1_500);
    } finally {
      await ds.destroy();
    }
  });
});
