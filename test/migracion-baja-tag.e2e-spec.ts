import { DataSource } from 'typeorm';
import { BajaTag1795734100000 } from '../src/db/migraciones/1795734100000-baja-tag';
import { conContexto } from '../src/db/contexto';
import { baseAislada, crearDs, idsF1 } from './arnes';

describe('migración baja-tag: up y down sobre F1 (003, T-15)', () => {
  let base: Awaited<ReturnType<typeof baseAislada>>;
  let owner: DataSource;
  let app: DataSource;
  const ids = idsF1();
  const ctx = { empresaId: ids.empresas.innovaccess, privadas: [ids.privadas.norte], rol: 'supervisor' } as const;
  // Los datos de F1 se ven y se escriben con el rol de la app (RLS); el dueño solo migra.
  const sql = <T = Record<string, unknown>[]>(texto: string) => conContexto(app, ctx, (m) => m.query(texto) as Promise<T>);

  const migrar = async (sentido: 'up' | 'down') => {
    const qr = owner.createQueryRunner();
    await qr.connect();
    try {
      await qr.startTransaction();
      await new BajaTag1795734100000()[sentido](qr);
      await qr.commitTransaction();
    } catch (err) {
      await qr.rollbackTransaction();
      throw err;
    } finally {
      await qr.release();
    }
  };
  const columna = async () => (await owner.query("SELECT 1 FROM information_schema.columns WHERE table_name = 'tags' AND column_name = 'baja_en'")).length;

  beforeAll(async () => {
    base = await baseAislada();
    owner = crearDs(base.urlOwner, 2);
    app = crearDs(base.urlApp, 2);
    await Promise.all([owner.initialize(), app.initialize()]);
  });
  afterAll(async () => {
    await Promise.all([owner.destroy(), app.destroy()]);
    await base.destruir();
  });

  it('down y up: el backfill pone baja_en = actualizado_en solo a los cancelados', async () => {
    expect(await columna()).toBe(1);
    await migrar('down');
    expect(await columna()).toBe(0);
    await sql("UPDATE tags SET estado_admin = 'cancelado', motivo_estado = 'prueba', actualizado_en = '2026-05-01T12:00:00Z' WHERE numero = '10000002'");
    await migrar('up');
    const filas = (await sql("SELECT numero, estado_admin, baja_en FROM tags WHERE numero IN ('10000001', '10000002') ORDER BY numero")) as { numero: string; estado_admin: string; baja_en: Date | null }[];
    expect(filas[0]).toMatchObject({ numero: '10000001', baja_en: null });
    expect(filas[1].estado_admin).toBe('cancelado');
    expect(filas[1].baja_en?.toISOString()).toBe('2026-05-01T12:00:00.000Z');
  });

  it('el disparador llena baja_en al cancelar y lo limpia al salir de cancelado (REQ-29)', async () => {
    await sql("UPDATE tags SET estado_admin = 'cancelado' WHERE numero = '10000001'");
    const [a] = await sql("SELECT baja_en FROM tags WHERE numero = '10000001'");
    expect(a.baja_en).toBeInstanceOf(Date);
    await sql("UPDATE tags SET estado_admin = 'activo', motivo_estado = NULL WHERE numero = '10000001'");
    const [b] = await sql("SELECT baja_en FROM tags WHERE numero = '10000001'");
    expect(b.baja_en).toBeNull();
  });
});
