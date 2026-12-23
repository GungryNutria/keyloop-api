import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Spec 028 (switch «Acceso de padres de familia»). Escrita a mano:
 * - `privadas`: el switch (`padres_suspendidos`, apagado en todas) y su último cambio (cuándo y quién). Va en `privadas`, como el resto
 *   de la configuración: usa sus políticas RLS y su GRANT. `copiar_configuracion` lista sus columnas y no se toca: una privada nueva
 *   nace con el acceso abierto aunque copie de una suspendida.
 * - `cargas_panel.padres_suspendidos`: con qué estado del switch se generó cada carga. De ahí sale el motivo de entrada al
 *   reabrir. Las cargas anteriores quedan en falso, que es lo que fueron.
 */
export class AccesoPadres1797278100000 implements MigrationInterface {
  name = 'AccesoPadres1797278100000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE privadas
      ADD COLUMN padres_suspendidos boolean NOT NULL DEFAULT false,
      ADD COLUMN padres_cambio_en timestamptz,
      ADD COLUMN padres_cambio_por uuid,
      ADD CONSTRAINT privadas_padres_cambio_ck CHECK ((padres_cambio_en IS NULL) = (padres_cambio_por IS NULL) AND (NOT padres_suspendidos OR padres_cambio_en IS NOT NULL)),
      ADD CONSTRAINT privadas_padres_cambio_por_fk FOREIGN KEY (empresa_id, padres_cambio_por) REFERENCES usuarios (empresa_id, id)`);
    await q.query('ALTER TABLE cargas_panel ADD COLUMN padres_suspendidos boolean NOT NULL DEFAULT false');
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query('ALTER TABLE cargas_panel DROP COLUMN padres_suspendidos');
    await q.query(`ALTER TABLE privadas DROP CONSTRAINT privadas_padres_cambio_por_fk, DROP CONSTRAINT privadas_padres_cambio_ck,
      DROP COLUMN padres_cambio_por, DROP COLUMN padres_cambio_en, DROP COLUMN padres_suspendidos`);
  }
}
