import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Spec 028 (S9 a S11, un solo ciclo escolar por privada). Escrita a mano:
 * - `ciclos_escolares.retirado_en`: guardar el ciclo de la privada retira las versiones anteriores en lugar de cambiarlas o borrarlas,
 *   porque los tickets las usan al reimprimirse. Nadie queda retirado aquí: los ciclos de hoy siguen igual hasta el primer guardado.
 * - `ciclos_traslape_ex` solo cuenta los no retirados: un ciclo que ya no se muestra no puede impedir guardar.
 * - `copiar_configuracion` copia solo los no retirados (copiarlos los volvería activos y podrían traslaparse). Se parcha sobre la
 *   definición vigente para no repetir la función entera; si el texto esperado no está, la migración falla.
 */
const COPIA = 'FROM ciclos_escolares WHERE privada_id = origen';
const COPIA_VIGENTES = `${COPIA} AND retirado_en IS NULL`;
const TRASLAPE = "ALTER TABLE ciclos_escolares ADD CONSTRAINT ciclos_traslape_ex EXCLUDE USING gist (privada_id WITH =, daterange(inicio, fin, '[]') WITH &&)";

async function parcharCopia(q: QueryRunner, de: string, a: string): Promise<void> {
  const [{ def }]: { def: string }[] = await q.query("SELECT pg_get_functiondef('copiar_configuracion(uuid, uuid)'::regprocedure) AS def");
  if (def.split(`${de};`).length !== 2) throw new Error('copiar_configuracion no tiene la copia de ciclos esperada');
  await q.query(def.replace(`${de};`, `${a};`));
}

export class CicloUnico1797278200000 implements MigrationInterface {
  name = 'CicloUnico1797278200000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query('ALTER TABLE ciclos_escolares ADD COLUMN retirado_en timestamptz');
    await q.query('ALTER TABLE ciclos_escolares DROP CONSTRAINT ciclos_traslape_ex');
    await q.query(`${TRASLAPE} WHERE (retirado_en IS NULL)`);
    await parcharCopia(q, COPIA, COPIA_VIGENTES);
  }

  /**
   * Los retirados que ningún ticket referencia por id se borran. Si alguno referenciado se traslapa, el `ADD CONSTRAINT` falla a la vista.
   * Ojo: tras un rollback cambian reimpresiones. La web no manda `cicloId`, así que un ticket cobrado con un ciclo ya retirado lo buscaba
   * por su «Vigente hasta»: al borrarse, su PDF sale sin el nombre del ciclo (o con el de otro que contenga la fecha).
   */
  public async down(q: QueryRunner): Promise<void> {
    await parcharCopia(q, COPIA_VIGENTES, COPIA);
    // El dueño no tiene política: con FORCE no vería ninguna fila.
    for (const t of ['ciclos_escolares', 'ticket_renglones']) await q.query(`ALTER TABLE ${t} NO FORCE ROW LEVEL SECURITY`);
    await q.query('DELETE FROM ciclos_escolares c WHERE c.retirado_en IS NOT NULL AND NOT EXISTS (SELECT 1 FROM ticket_renglones r WHERE r.ciclo_id = c.id)');
    for (const t of ['ciclos_escolares', 'ticket_renglones']) await q.query(`ALTER TABLE ${t} FORCE ROW LEVEL SECURITY`);
    await q.query('ALTER TABLE ciclos_escolares DROP CONSTRAINT ciclos_traslape_ex');
    await q.query(TRASLAPE);
    await q.query('ALTER TABLE ciclos_escolares DROP COLUMN retirado_en');
  }
}
