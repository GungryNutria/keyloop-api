import { Client } from 'pg';
import type { QueryRunner } from 'typeorm';
import { FinSacado1797275800000 } from '../src/db/migraciones/1797275800000-fin-sacado';
import { escenarioHttp } from './arnes';

/**
 * Spec 017 (S-3; T-0 D-5, D-8, D-11, D-12; AC-4): migración fin-sacado. Se baja (vuelve a admitir `sacado`), se dejan dos TAGs
 * de María sacados (10000001 con su entrada `sacar` en la bitácora, 10000002 importado sin ella) y se sube otra vez.
 */
const V = '/api/v1';
const SACADO_EN = '2026-10-01T12:00:00.000Z';
const ACTUALIZADO_EN = '2026-09-15T12:00:00.000Z';

describe('migración fin-sacado (spec 017)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  const qr = () => ({ query: (sql: string, params?: unknown[]) => db.query(sql, params) }) as unknown as QueryRunner;
  const migracion = new FinSacado1797275800000();
  const tag = (n: string) => e.ids.tags[`norte:${n}`];
  const filas = async () =>
    (await db.query("SELECT numero, estado_admin, motivo_estado, baja_en FROM tags WHERE numero IN ('10000001', '10000002') AND privada_id = $1 ORDER BY numero", [e.ids.privadas.norte])).rows as
      { numero: string; estado_admin: string; motivo_estado: string | null; baja_en: Date | null }[];
  const deMigracion = async () =>
    (await db.query("SELECT entidad_id, usuario_id, autor_sistema, accion, antes, despues FROM bitacora WHERE autor_sistema = 'migracion' ORDER BY id")).rows as
      { entidad_id: string; usuario_id: string | null; autor_sistema: string; accion: string; antes: object; despues: object }[];

  beforeAll(async () => {
    e = await escenarioHttp(['super.norte', 'caja.norte']);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
    await migracion.down(qr());
    await db.query("UPDATE tags SET estado_admin = 'sacado', motivo_estado = 'Robo' WHERE id = $1", [tag('10000001')]);
    await db.query(
      `INSERT INTO bitacora (empresa_id, privada_id, usuario_id, entidad, entidad_id, accion, antes, despues, motivo, en)
       SELECT g.empresa_id, g.privada_id, $2, 'tag', g.id::text, 'sacar', '{"estadoAdmin":"activo"}', '{"estadoAdmin":"sacado"}', 'Robo', $3 FROM tags g WHERE g.id = $1`,
      [tag('10000001'), e.ids.usuarios['super.norte'], SACADO_EN],
    );
    await db.query("UPDATE tags SET estado_admin = 'sacado', motivo_estado = NULL, actualizado_en = $2 WHERE id = $1", [tag('10000002'), ACTUALIZADO_EN]);
    await migracion.up(qr());
  });
  afterAll(async () => {
    await db.end();
    await e.cerrar();
  });

  it('AC-4: no queda ningún sacado; pasan a cancelado con motivo sacado y baja_en = cuándo se sacaron', async () => {
    expect(Number((await db.query("SELECT count(*) AS n FROM tags WHERE estado_admin = 'sacado'")).rows[0].n)).toBe(0);
    const [uno, dos] = await filas();
    expect([uno.estado_admin, uno.motivo_estado, uno.baja_en?.toISOString()]).toEqual(['cancelado', 'sacado', SACADO_EN]);
    expect([dos.estado_admin, dos.motivo_estado, dos.baja_en?.toISOString()]).toEqual(['cancelado', 'sacado', ACTUALIZADO_EN]);
  });

  it('D-5: una entrada tag/cancelar por TAG con autor_sistema migracion y sin usuario; es idempotente', async () => {
    const esperado = [
      { entidad_id: tag('10000001'), usuario_id: null, autor_sistema: 'migracion', accion: 'cancelar', antes: { estadoAdmin: 'sacado', motivoEstado: 'Robo' }, despues: { estadoAdmin: 'cancelado', motivoEstado: 'sacado' } },
      { entidad_id: tag('10000002'), usuario_id: null, autor_sistema: 'migracion', accion: 'cancelar', antes: { estadoAdmin: 'sacado', motivoEstado: null }, despues: { estadoAdmin: 'cancelado', motivoEstado: 'sacado' } },
    ].sort((a, b) => a.entidad_id.localeCompare(b.entidad_id));
    expect([...(await deMigracion())].sort((a, b) => a.entidad_id.localeCompare(b.entidad_id))).toEqual(esperado);
    await migracion.up(qr());
    expect(await deMigracion()).toHaveLength(2);
  });

  it('D-8 y D-5: el CHECK de tags ya no admite sacado y la bitácora pide exactamente un autor', async () => {
    await expect(db.query("UPDATE tags SET estado_admin = 'sacado' WHERE id = $1", [tag('10000003')])).rejects.toMatchObject({ code: '23514', constraint: 'tags_estado_admin_ck' });
    const insertar = (usuario: string | null, sistema: string | null) =>
      db.query(
        "INSERT INTO bitacora (empresa_id, privada_id, usuario_id, autor_sistema, entidad, entidad_id, accion) SELECT empresa_id, privada_id, $2, $3, 'tag', id::text, 'prueba' FROM tags WHERE id = $1",
        [tag('10000003'), usuario, sistema],
      );
    await expect(insertar(null, null)).rejects.toMatchObject({ code: '23514', constraint: 'bitacora_autor_ck' });
    await expect(insertar(e.ids.usuarios['super.norte'], 'migracion')).rejects.toMatchObject({ code: '23514', constraint: 'bitacora_autor_ck' });
    await expect(insertar(null, 'otro')).rejects.toMatchObject({ code: '23514', constraint: 'bitacora_autor_sistema_ck' });
  });

  it('API: la ficha los muestra cancelados (motivo sacado, reactivables), el historial con autor sistema, fuera de la carga y de la búsqueda sin bajas (D-11)', async () => {
    const ficha = (await e.api('super.norte').get(`${V}/titulares/${e.ids.titulares.maria}`)).body;
    expect(ficha.tags.map((t: { numero: string; estadoAdmin: string; motivoEstado: string; noReactivable: string | null }) => [t.numero, t.estadoAdmin, t.motivoEstado, t.noReactivable])).toEqual([
      ['10000001', 'cancelado', 'sacado', null],
      ['10000002', 'cancelado', 'sacado', null],
    ]);
    const h = (await e.api('super.norte').get(`${V}/titulares/${e.ids.titulares.maria}/historial`)).body.items as { autor: string; usuario: unknown; frase: string }[];
    const sistema = h.filter((x) => x.autor === 'sistema');
    expect(sistema.map((x) => [x.frase, x.usuario]).sort()).toEqual([['TAG 10000001: cancelado (era SACADO)', null], ['TAG 10000002: cancelado (era SACADO)', null]]);
    expect((await e.api('super.norte').get(`${V}/tags/${tag('10000001')}/historial`)).body[0]).toMatchObject({ autor: 'sistema', usuarioId: null, accion: 'cancelar' });

    const carga = (await e.api('super.norte').post(`${V}/cargas/vista-previa`)).body.entran.map((x: { numero: string }) => x.numero);
    expect(carga).not.toContain('10000001');
    expect(carga).not.toContain('10000002');
    const buscar = async (q: string) => (await e.api('caja.norte').get(`${V}/busqueda?${q}`)).body.resultados.filter((x: { tipo: string }) => x.tipo === 'tag');
    expect(await buscar('q=10000001')).toEqual([]);
    expect(await buscar('q=10000001&incluirBajas=true')).toHaveLength(1);
  });

  it('down: vuelven a sacado con su motivo anterior y sin baja_en; la bitácora lo registra; up los deja otra vez cancelados', async () => {
    await migracion.down(qr());
    expect((await filas()).map((f) => [f.numero, f.estado_admin, f.motivo_estado, f.baja_en])).toEqual([['10000001', 'sacado', 'Robo', null], ['10000002', 'sacado', null, null]]);
    expect((await deMigracion()).map((x) => x.accion)).toEqual(['cancelar', 'cancelar', 'sacar', 'sacar']);
    await migracion.up(qr());
    // N2: el `sacar` que dejó el down (autor migracion) no cuenta: baja_en vuelve a ser cuando se sacaron.
    expect((await filas()).map((f) => [f.estado_admin, f.motivo_estado, f.baja_en?.toISOString()])).toEqual([['cancelado', 'sacado', SACADO_EN], ['cancelado', 'sacado', ACTUALIZADO_EN]]);
  });
});
