import { DataSource } from 'typeorm';
import { TelefonoProvisional1795734200000 } from '../src/db/migraciones/1795734200000-telefono-provisional';
import { TitularesVersiones1797281800000 } from '../src/db/migraciones/1797281800000-titulares-versiones';
import { baseAislada, crearDs, idsF1 } from './arnes';

/** AC-11 (REQ-12, RNF-5): el provisional se pone solo a quien no tiene teléfono, y la bitácora cuenta por privada. */
describe('migración telefono-provisional sobre F1-I (AC-11)', () => {
  const ids = idsF1();
  let base: Awaited<ReturnType<typeof baseAislada>>;
  let owner: DataSource;
  let proveedorSur: string;

  /** Ejecuta `fn` como dueño con RLS sin FORCE en titulares y bitácora (el dueño no tiene política: con FORCE no vería filas). */
  const comoDueno = async <T>(fn: (q: import('typeorm').QueryRunner) => Promise<T>): Promise<T> => {
    const qr = owner.createQueryRunner();
    await qr.connect();
    try {
      await qr.startTransaction();
      await qr.query('ALTER TABLE titulares NO FORCE ROW LEVEL SECURITY');
      await qr.query('ALTER TABLE bitacora NO FORCE ROW LEVEL SECURITY');
      const r = await fn(qr);
      await qr.query('ALTER TABLE titulares FORCE ROW LEVEL SECURITY');
      await qr.query('ALTER TABLE bitacora FORCE ROW LEVEL SECURITY');
      await qr.commitTransaction();
      return r;
    } catch (err) {
      await qr.rollbackTransaction();
      throw err;
    } finally {
      await qr.release();
    }
  };
  const celulares = () =>
    comoDueno(async (q) => {
      const filas = (await q.query('SELECT id, celular FROM titulares')) as { id: string; celular: string | null }[];
      return Object.fromEntries(filas.map((f) => [f.id, f.celular]));
    });
  const bitacora = () =>
    comoDueno((q) => q.query("SELECT privada_id, entidad, entidad_id, accion, despues FROM bitacora WHERE accion = 'telefono_provisional'") as Promise<{ privada_id: string; entidad: string; entidad_id: string; accion: string; despues: { cantidad: number } }[]>);

  beforeAll(async () => {
    base = await baseAislada();
    owner = crearDs(base.urlOwner, 2);
    await owner.initialize();
    // "Antes": Ana, José y Visita Demo sin teléfono; María, Jardines y Luis con el suyo; un proveedor de Demo Sur con el celular vacío ('').
    await comoDueno(async (q) => {
      await new TitularesVersiones1797281800000().down(q); // vino después: su trigger no existía
      await q.query('UPDATE titulares SET celular = NULL WHERE id = ANY($1)', [[ids.titulares.ana, ids.titulares.jose]]);
      proveedorSur = ((await q.query("INSERT INTO titulares (empresa_id, privada_id, tipo, nombre, busqueda, razon_social, celular) VALUES ($1, $2, 'proveedor', 'Proveedor Sur', 'proveedor sur', 'PS SA', '') RETURNING id", [ids.empresas.innovaccess, ids.privadas.sur])) as { id: string }[])[0].id;
    });
  });
  afterAll(async () => {
    await owner.destroy();
    await base.destruir();
  });

  it('up: Ana y José (Demo Norte) y el proveedor de Demo Sur quedan con 0000000000; María, Jardines, Luis y Visita no cambian; la bitácora cuenta por privada', async () => {
    const antes = await celulares();
    expect([antes[ids.titulares.ana], antes[ids.titulares.jose], antes[ids.titulares.visita]]).toEqual([null, null, null]);
    const qr = owner.createQueryRunner();
    await qr.connect();
    try {
      await qr.startTransaction();
      await new TelefonoProvisional1795734200000().up(qr);
      await qr.commitTransaction();
    } finally {
      await qr.release();
    }
    const despues = await celulares();
    expect([despues[ids.titulares.ana], despues[ids.titulares.jose]]).toEqual(['0000000000', '0000000000']);
    expect(despues[ids.titulares.maria]).toBe('8710000001');
    expect(despues[ids.titulares.jardines]).toBe(antes[ids.titulares.jardines]);
    expect(despues[ids.titulares.luis]).toBe(antes[ids.titulares.luis]);
    expect(despues[ids.titulares.visita]).toBeNull();
    expect(despues[ids.titulares.pedro]).toBeNull();
    expect(Object.entries(despues).filter(([, c]) => c === '0000000000').map(([id]) => id).sort()).toEqual([ids.titulares.ana, ids.titulares.jose, proveedorSur].sort());
    const filas = await bitacora();
    expect(filas.map((f) => [f.privada_id, f.entidad, f.entidad_id, f.despues.cantidad]).sort()).toEqual(
      [[ids.privadas.norte, 'privada', ids.privadas.norte, 2], [ids.privadas.sur, 'privada', ids.privadas.sur, 1]].sort(),
    );
  });

  it('es idempotente: aplicarla otra vez no cambia nada ni agrega bitácora; down quita el provisional', async () => {
    const qr = owner.createQueryRunner();
    await qr.connect();
    try {
      await qr.startTransaction();
      await new TelefonoProvisional1795734200000().up(qr);
      await qr.commitTransaction();
      expect(await bitacora()).toHaveLength(2);
      await qr.startTransaction();
      await new TelefonoProvisional1795734200000().down(qr);
      await qr.commitTransaction();
    } finally {
      await qr.release();
    }
    const c = await celulares();
    expect(Object.values(c).filter((x) => x === '0000000000')).toHaveLength(0);
    expect(c[ids.titulares.maria]).toBe('8710000001');
  });

  it('se detiene sin cambiar nada si una empresa con titulares sin teléfono no tiene administrador', async () => {
    const qr = owner.createQueryRunner();
    await qr.connect();
    try {
      await qr.startTransaction();
      await qr.query('ALTER TABLE usuarios NO FORCE ROW LEVEL SECURITY');
      await qr.query("UPDATE usuarios SET rol = 'supervisor' WHERE rol = 'administrador'");
      await expect(new TelefonoProvisional1795734200000().up(qr)).rejects.toThrow(/ningún administrador.*No se cambió nada/);
    } finally {
      await qr.rollbackTransaction();
      await qr.release();
    }
    expect(Object.values(await celulares()).filter((x) => x === '0000000000')).toHaveLength(0);
  });
});
