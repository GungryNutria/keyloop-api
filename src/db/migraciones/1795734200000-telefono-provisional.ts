import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Teléfono provisional (003, REQ-12): todo residente, proveedor y escolar sin teléfono recibe `0000000000`; la API lo
 * trata como dato faltante (REQ-13). No toca a quien ya tiene teléfono ni a visitas y personal especial. La bitácora
 * registra cuántos se rellenaron por privada.
 * - Todo se hace con RLS sin FORCE, porque el dueño no tiene política y con FORCE no vería filas (ver campos-opcionales).
 * - `busqueda` no cambia: el texto de búsqueda nunca lleva el provisional.
 */
/** Tablas que la migración lee o escribe como dueño: sin FORCE el dueño ve sus filas (la bitácora pide un usuario). */
const TABLAS_RLS = ['titulares', 'bitacora', 'usuarios'];

export class TelefonoProvisional1795734200000 implements MigrationInterface {
  name = 'TelefonoProvisional1795734200000';

  public async up(q: QueryRunner): Promise<void> {
    for (const t of TABLAS_RLS) await q.query(`ALTER TABLE ${t} NO FORCE ROW LEVEL SECURITY`);
    // En un UPDATE ... RETURNING, TypeORM devuelve `[filas, cuántas]`.
    const [filas] = (await q.query(
      "UPDATE titulares SET celular = '0000000000' WHERE tipo IN ('residente', 'proveedor', 'escolar') AND (celular IS NULL OR btrim(celular) = '') RETURNING empresa_id, privada_id",
    )) as [{ empresa_id: string; privada_id: string }[], number];
    const porPrivada = new Map<string, { empresa: string; cantidad: number }>();
    for (const f of filas) porPrivada.set(f.privada_id, { empresa: f.empresa_id, cantidad: (porPrivada.get(f.privada_id)?.cantidad ?? 0) + 1 });
    for (const [privada, { empresa, cantidad }] of porPrivada) {
      // La bitácora pide un usuario: el primer administrador de la empresa.
      const [quien] = (await q.query("SELECT id FROM usuarios WHERE empresa_id = $1 AND rol = 'administrador' ORDER BY creado_en LIMIT 1", [empresa])) as { id: string }[];
      if (!quien) {
        throw new Error(`La empresa ${empresa} tiene ${cantidad} titulares sin teléfono pero ningún administrador para firmar la bitácora. No se cambió nada.`);
      }
      await q.query(
        "INSERT INTO bitacora (empresa_id, privada_id, usuario_id, entidad, entidad_id, accion, despues) VALUES ($1, $2, $3, 'privada', $4, 'telefono_provisional', $5::jsonb)",
        [empresa, privada, quien.id, privada, JSON.stringify({ cantidad })],
      );
    }
    for (const t of TABLAS_RLS) await q.query(`ALTER TABLE ${t} FORCE ROW LEVEL SECURITY`);
  }

  /** Quita el provisional (vuelve a `NULL`); la bitácora es de solo inserción y conserva el registro. */
  public async down(q: QueryRunner): Promise<void> {
    await q.query('ALTER TABLE titulares NO FORCE ROW LEVEL SECURITY');
    await q.query("UPDATE titulares SET celular = NULL WHERE celular = '0000000000'");
    await q.query('ALTER TABLE titulares FORCE ROW LEVEL SECURITY');
  }
}
