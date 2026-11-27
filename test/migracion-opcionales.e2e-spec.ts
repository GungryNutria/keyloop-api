import { DataSource } from 'typeorm';
import { conContexto } from '../src/db/contexto';
import { CamposOpcionales1795733600000 } from '../src/db/migraciones/1795733600000-campos-opcionales';
import { baseAislada, crearDs, idsF1 } from './arnes';

describe('migración campos-opcionales: up y down sobre F1 (T-50)', () => {
  const ids = idsF1();
  const { accesosDemo } = ids.empresas;
  const { norte } = ids.privadas;
  let base: Awaited<ReturnType<typeof baseAislada>>;
  let app: DataSource;
  let owner: DataSource;

  const vehiculo = (placas: string | null, norm: string | null, marca: string | null) => (m: import('typeorm').EntityManager) =>
    m.query('INSERT INTO vehiculos (empresa_id, privada_id, titular_id, marca_modelo, placas, placas_norm) VALUES ($1, $2, $3, $4, $5, $6)', [accesosDemo, norte, ids.titulares.maria, marca, placas, norm]);
  const ctx = { empresaId: accesosDemo, privadas: [norte], rol: 'supervisor' } as const;
  const escribir = <T>(fn: (m: import('typeorm').EntityManager) => Promise<T>) => conContexto(app, ctx, fn);
  const migrar = async (sentido: 'up' | 'down') => {
    const qr = owner.createQueryRunner();
    await qr.connect();
    try {
      await qr.startTransaction();
      await new CamposOpcionales1795733600000()[sentido](qr);
      await qr.commitTransaction();
    } catch (e) {
      await qr.rollbackTransaction();
      throw e;
    } finally {
      await qr.release();
    }
  };

  beforeAll(async () => {
    base = await baseAislada();
    app = crearDs(base.urlApp, 2);
    owner = crearDs(base.urlOwner, 2);
    await Promise.all([app.initialize(), owner.initialize()]);
  });
  afterAll(async () => {
    await Promise.all([app.destroy(), owner.destroy()]);
    await base.destruir();
  });

  const rlsForzado = async () => (await owner.query("SELECT relname, relforcerowsecurity AS forzado FROM pg_class WHERE relname IN ('vehiculos', 'tags') ORDER BY relname")) as { relname: string; forzado: boolean }[];

  it('up: placas nulas, "identificable" y residente sin tenencia', async () => {
    expect(await rlsForzado()).toEqual([{ relname: 'tags', forzado: true }, { relname: 'vehiculos', forzado: true }]);
    await expect(escribir(vehiculo(null, null, 'Auto Demo'))).resolves.toBeDefined();
    await expect(escribir(vehiculo('QWE-1', 'qwe1', null))).resolves.toBeDefined();
    await expect(escribir(vehiculo(null, null, null))).rejects.toThrow(/vehiculos_identificable_ck/);
    await expect(escribir(vehiculo('QWE-2', null, 'x'))).rejects.toThrow(/vehiculos_placas_norm_ck/);
    await expect(escribir((m) => m.query("INSERT INTO titulares (empresa_id, privada_id, tipo, nombre, unidad_id) SELECT $1, $2, 'residente', 'Sin tenencia', unidad_id FROM titulares WHERE id = $3", [accesosDemo, norte, ids.titulares.maria]))).resolves.toBeDefined();
  });

  it('down: borra los vehículos sin placas, deja a sus TAGs sin vehículo y vuelve a exigir placas; up lo vuelve a abrir y limpia "SIN PLACAS"', async () => {
    await escribir((m) => m.query("UPDATE tags SET vehiculo_id = (SELECT id FROM vehiculos WHERE placas IS NULL LIMIT 1) WHERE numero = '10000002' AND privada_id = $1", [norte]));
    await migrar('down');
    expect(await rlsForzado()).toEqual([{ relname: 'tags', forzado: true }, { relname: 'vehiculos', forzado: true }]);
    const [{ sin }] = await escribir((m) => m.query('SELECT count(*)::int AS sin FROM vehiculos WHERE placas IS NULL'));
    expect(sin).toBe(0);
    const [{ vehiculos }] = await escribir((m) => m.query("SELECT count(*)::int AS vehiculos FROM vehiculos WHERE placas = 'QWE-1'"));
    expect(vehiculos).toBe(1);
    const [tag] = await escribir((m) => m.query("SELECT vehiculo_id FROM tags WHERE numero = '10000002' AND privada_id = $1", [norte]));
    expect(tag.vehiculo_id).toBeNull();
    await expect(escribir(vehiculo(null, null, 'Auto Demo'))).rejects.toThrow(/null value in column "placas"/);
    await expect(escribir((m) => m.query("INSERT INTO titulares (empresa_id, privada_id, tipo, nombre, unidad_id) SELECT $1, $2, 'residente', 'Otro sin tenencia', unidad_id FROM titulares WHERE id = $3", [accesosDemo, norte, ids.titulares.maria]))).rejects.toThrow(/titulares_residente_ck/);

    await escribir(vehiculo('SIN PLACAS', 'sinplacas', 'SIN IDENTIFICAR'));
    await migrar('up');
    // "SIN PLACAS" + "SIN IDENTIFICAR" queda vacío y se quita; "SIN PLACAS" con marca real queda con placas nulas.
    expect((await escribir((m) => m.query("SELECT 1 FROM vehiculos WHERE marca_modelo = 'SIN IDENTIFICAR' OR placas = 'SIN PLACAS'"))).length).toBe(0);
    await escribir(vehiculo('SIN PLACAS', 'sinplacas', 'Auto Demo'));
    await migrar('down');
    await escribir(vehiculo('SIN PLACAS', 'sinplacas', 'Auto Demo'));
    await migrar('up');
    const [v] = await escribir((m) => m.query("SELECT placas, placas_norm, marca_modelo FROM vehiculos WHERE placas IS NULL"));
    expect(v).toEqual({ placas: null, placas_norm: null, marca_modelo: 'Auto Demo' });
  });
});
