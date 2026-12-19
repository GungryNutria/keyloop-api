import { MigrationInterface, QueryRunner } from 'typeorm';
import { comoAcceso, firmas, funciones, Identidad, permisos } from '../sql-residente';

/**
 * Escrita a mano: la cuenta de residente se identifica por **celular** en lugar de correo (spec 020, T-1).
 *
 * - Vacía las cuentas de la PoC (H7: no hay cuentas en producción; un correo no se puede convertir en celular): sesiones,
 *   cuentas, códigos y límites. `TRUNCATE` no pasa por RLS (las tablas tienen FORCE y solo política para `keyloop_acceso`).
 *   La bitácora conserva su `cuenta_residente_id` (no tiene FK).
 * - `cuentas_residente.correo` y `codigos_residente.correo` pasan a `celular` (10 dígitos, como `titulares.celular`).
 * - Índice `titulares_celular_residente` en lugar de `titulares_correo_residente`.
 * - Vuelve a crear las funciones `residente_*` que leían el correo (los nombres de parámetro y la columna devuelta cambian,
 *   así que van con DROP + CREATE y sus GRANT). `residente_estado_correo` pasa a `residente_estado_celular`. Un titular con
 *   el teléfono provisional (`0000000000`) nunca da acceso: "pídelo en la caja".
 *
 * `down` es simétrico: vuelve a vaciar (un celular no se convierte en correo) y recrea las funciones del correo.
 */

/** Cambia de identidad: vacía las cuentas, renombra columnas, cambia el índice y recrea las funciones. */
async function cambiar(q: QueryRunner, de: Identidad, a: Identidad): Promise<void> {
  const viejas = firmas(de);
  await comoAcceso(q, async () => {
    for (const f of [...viejas.publicas, ...viejas.internas]) await q.query(`DROP FUNCTION IF EXISTS ${f}`);
  });
  await q.query('TRUNCATE sesiones_residente, cuentas_residente, codigos_residente, limites_residente');

  await q.query(`ALTER TABLE cuentas_residente DROP CONSTRAINT cuentas_residente_${de}_ck`);
  await q.query(`ALTER TABLE cuentas_residente RENAME COLUMN ${de} TO ${a}`);
  await q.query(`ALTER TABLE cuentas_residente RENAME CONSTRAINT cuentas_residente_${de}_uq TO cuentas_residente_${a}_uq`);
  await q.query(`ALTER TABLE codigos_residente RENAME COLUMN ${de} TO ${a}`);
  if (a === 'celular') {
    await q.query("ALTER TABLE cuentas_residente ADD CONSTRAINT cuentas_residente_celular_ck CHECK (celular ~ '^[0-9]{10}$')");
    await q.query("ALTER TABLE codigos_residente ADD CONSTRAINT codigos_residente_celular_ck CHECK (celular ~ '^[0-9]{10}$')");
  } else {
    await q.query('ALTER TABLE codigos_residente DROP CONSTRAINT codigos_residente_celular_ck');
    await q.query('ALTER TABLE cuentas_residente ADD CONSTRAINT cuentas_residente_correo_ck CHECK (correo = lower(correo))');
  }

  await q.query(`DROP INDEX IF EXISTS titulares_${de}_residente`);
  await q.query(`CREATE INDEX titulares_${a}_residente ON titulares (${a}) WHERE tipo = 'residente' AND estado = 'activo' AND ${a} IS NOT NULL`);

  const nuevas = firmas(a);
  await comoAcceso(q, async () => {
    for (const sql of funciones(a)) await q.query(sql);
  });
  await permisos(q, nuevas.internas, nuevas.publicas);
}

export class ResidenteCelular1797276100000 implements MigrationInterface {
  name = 'ResidenteCelular1797276100000';

  public async up(q: QueryRunner): Promise<void> {
    await cambiar(q, 'correo', 'celular');
  }

  public async down(q: QueryRunner): Promise<void> {
    await cambiar(q, 'celular', 'correo');
  }
}
