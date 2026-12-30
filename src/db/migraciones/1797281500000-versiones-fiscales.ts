import { MigrationInterface, QueryRunner } from 'typeorm';

const TABLAS = ['tickets', 'solicitudes_factura', 'datos_fiscales'];
const REGIMEN_CK = 'datos_fiscales_completos_ck';
const LIGA_CK = 'solicitudes_factura_datos_ck';
const TITULAR_UQ = 'datos_fiscales_titular_uq';
/** Las llaves: la del ticket exige que la versión sea de su titular; la solicitud no lo lleva y llega a él por su ticket. */
const FKS: [string, string, string, string][] = [
  ['tickets', 'tickets_datos_fiscales_fk', 'privada_id, titular_id, datos_fiscales_id', 'privada_id, titular_id, id'],
  ['solicitudes_factura', 'solicitudes_factura_datos_fiscales_fk', 'privada_id, datos_fiscales_id', 'privada_id, id'],
];

/**
 * La versión `v` lleva lo mismo que la copia JSON `d`. Los tickets de proveedor sin factura solo copiaban el RFC y la razón social: con eso basta, porque
 * es todo lo que imprimen.
 */
const IGUALES = `v.rfc = d->>'rfc' AND v.razon_social = d->>'razonSocial' AND (NOT d ? 'regimenFiscal' OR (v.regimen IS NOT DISTINCT FROM d->>'regimenFiscal'
  AND v.cp IS NOT DISTINCT FROM d->>'codigoPostal' AND v.uso_cfdi IS NOT DISTINCT FROM d->>'usoCfdi' AND v.correo IS NOT DISTINCT FROM d->>'correo'))`;

/**
 * SCRUM-85: los datos fiscales dejan de copiarse y pasan a tener versiones.
 * - `datos_fiscales`: corregir agrega una fila y apaga la anterior; un trigger (42501) impide cambiar lo demás. Los tres datos que un proveedor sin factura
 *   nunca copió pueden ir vacíos, solo en una versión apagada.
 * - `tickets.datos_fiscales_id`: la versión del momento del cobro. `solicitudes_factura.datos_fiscales_id`: nula mientras está pendiente (se leen los
 *   vigentes del titular) y, ya atendida, la versión que se usó.
 * - Lo de antes: cada copia que no coincide con lo guardado entra como versión apagada, con la fecha del cobro más antiguo que la llevó. No se cambia ni se
 *   borra ningún dato, y una copia sin RFC se queda sin ligar.
 * - Para poder regresar a la API anterior, las columnas JSON se conservan y se siguen escribiendo, y los CHECK aceptan la versión o la copia. Sobre esta base
 *   la API anterior cobra con factura, la marca hecha, la rechaza, anula e imprime; lo único que no puede es corregir los datos de un titular (42501).
 * `down` vuelve a llenar las copias y falla con 55000 si algún titular ya tiene más de una versión: solo cabría una.
 */
export class VersionesFiscales1797281500000 implements MigrationInterface {
  name = 'VersionesFiscales1797281500000';

  public async up(q: QueryRunner): Promise<void> {
    for (const c of ['regimen', 'cp', 'uso_cfdi']) await q.query(`ALTER TABLE datos_fiscales ALTER COLUMN ${c} DROP NOT NULL`);
    await q.query(`ALTER TABLE datos_fiscales DROP CONSTRAINT IF EXISTS ${REGIMEN_CK}`);
    await q.query(`ALTER TABLE datos_fiscales ADD CONSTRAINT ${REGIMEN_CK} CHECK (NOT activo OR (regimen IS NOT NULL AND cp IS NOT NULL AND uso_cfdi IS NOT NULL))`);
    await q.query('ALTER TABLE solicitudes_factura ALTER COLUMN datos_fiscales DROP NOT NULL');
    await q.query(`DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = '${TITULAR_UQ}') THEN
        ALTER TABLE datos_fiscales ADD CONSTRAINT ${TITULAR_UQ} UNIQUE (privada_id, titular_id, id);
      END IF;
    END $$`);
    for (const [tabla, fk, columnas, destino] of FKS) {
      await q.query(`ALTER TABLE ${tabla} ADD COLUMN IF NOT EXISTS datos_fiscales_id uuid NULL`);
      await q.query(`ALTER TABLE ${tabla} DROP CONSTRAINT IF EXISTS ${fk}`);
      await q.query(`ALTER TABLE ${tabla} ADD CONSTRAINT ${fk} FOREIGN KEY (${columnas}) REFERENCES datos_fiscales (${destino})`);
      await q.query(`CREATE INDEX IF NOT EXISTS ${tabla}_datos_fiscales_idx ON ${tabla} (datos_fiscales_id) WHERE datos_fiscales_id IS NOT NULL`);
    }

    // Con FORCE el dueño no ve filas.
    for (const t of TABLAS) await q.query(`ALTER TABLE ${t} NO FORCE ROW LEVEL SECURITY`);
    // Primero las copias completas: así la de un proveedor sin factura encuentra la completa con su mismo RFC y razón social, si la hay.
    for (const completa of ['', 'NOT ']) {
      await q.query(`INSERT INTO datos_fiscales (empresa_id, privada_id, titular_id, rfc, razon_social, regimen, cp, uso_cfdi, correo, activo, creado_en, actualizado_en)
        SELECT empresa_id, privada_id, titular_id, d->>'rfc', d->>'razonSocial', d->>'regimenFiscal', d->>'codigoPostal', d->>'usoCfdi', d->>'correo', false, min(en), min(en)
        FROM (SELECT empresa_id, privada_id, titular_id, datos_fiscales AS d, creado_en AS en FROM tickets
          UNION ALL SELECT t.empresa_id, t.privada_id, t.titular_id, f.datos_fiscales, f.creado_en FROM solicitudes_factura f JOIN tickets t ON t.id = f.ticket_id) x
        WHERE d->>'rfc' IS NOT NULL AND d->>'razonSocial' IS NOT NULL AND ${completa}d ? 'regimenFiscal'
          AND NOT EXISTS (SELECT 1 FROM datos_fiscales v WHERE v.titular_id = x.titular_id AND ${IGUALES})
        GROUP BY 1, 2, 3, 4, 5, 6, 7, 8, 9`);
    }
    const version = (titular: string, copia: string) => `(SELECT v.id FROM datos_fiscales v CROSS JOIN (SELECT ${copia} AS d) c WHERE v.titular_id = ${titular} AND ${IGUALES} ORDER BY v.activo DESC, v.creado_en, v.id LIMIT 1)`;
    await q.query(`UPDATE tickets t SET datos_fiscales_id = ${version('t.titular_id', 't.datos_fiscales')} WHERE datos_fiscales IS NOT NULL AND datos_fiscales_id IS NULL`);
    await q.query(`UPDATE solicitudes_factura f SET datos_fiscales_id = ${version('t.titular_id', 'f.datos_fiscales')} FROM tickets t WHERE t.id = f.ticket_id AND f.estado <> 'pendiente' AND f.datos_fiscales IS NOT NULL AND f.datos_fiscales_id IS NULL`);
    for (const t of TABLAS) await q.query(`ALTER TABLE ${t} FORCE ROW LEVEL SECURITY`);

    await q.query('ALTER TABLE tickets DROP CONSTRAINT IF EXISTS tickets_factura_ck');
    await q.query("ALTER TABLE tickets ADD CONSTRAINT tickets_factura_ck CHECK (NOT requiere_factura OR ((datos_fiscales_id IS NOT NULL OR datos_fiscales IS NOT NULL) AND metodo <> 'en_linea'))");
    // Hecha, por cancelar y cancelada ante el SAT llevan folio (`solicitudes_factura_atendida_ck`).
    await q.query(`ALTER TABLE solicitudes_factura DROP CONSTRAINT IF EXISTS ${LIGA_CK}`);
    await q.query(`ALTER TABLE solicitudes_factura ADD CONSTRAINT ${LIGA_CK} CHECK (
      (estado <> 'pendiente' OR datos_fiscales_id IS NULL) AND (folio_fiscal IS NULL OR datos_fiscales_id IS NOT NULL OR datos_fiscales IS NOT NULL))`);

    await q.query(`CREATE OR REPLACE FUNCTION datos_fiscales_fija() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION 'Una versión de datos fiscales no cambia: agrega otra' USING ERRCODE = '42501';
      END $$`);
    await q.query('DROP TRIGGER IF EXISTS datos_fiscales_fija ON datos_fiscales');
    await q.query("CREATE TRIGGER datos_fiscales_fija BEFORE UPDATE ON datos_fiscales FOR EACH ROW WHEN (to_jsonb(OLD) - 'activo' IS DISTINCT FROM to_jsonb(NEW) - 'activo') EXECUTE FUNCTION datos_fiscales_fija()");
  }

  public async down(q: QueryRunner): Promise<void> {
    for (const t of TABLAS) await q.query(`ALTER TABLE ${t} NO FORCE ROW LEVEL SECURITY`);
    await q.query(`DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM datos_fiscales GROUP BY titular_id HAVING count(*) > 1) OR EXISTS (SELECT 1 FROM datos_fiscales WHERE NOT activo) THEN
        RAISE EXCEPTION 'Hay datos fiscales con más de una versión: no se revierte la migración' USING ERRCODE = '55000';
      END IF;
    END $$`);
    const copia = "jsonb_build_object('rfc', v.rfc, 'razonSocial', v.razon_social, 'regimenFiscal', v.regimen, 'codigoPostal', v.cp, 'usoCfdi', v.uso_cfdi, 'correo', v.correo)";
    await q.query(`UPDATE tickets t SET datos_fiscales = CASE WHEN t.requiere_factura THEN ${copia} ELSE jsonb_build_object('rfc', v.rfc, 'razonSocial', v.razon_social) END FROM datos_fiscales v WHERE v.id = t.datos_fiscales_id AND t.datos_fiscales IS NULL`);
    // Con una sola versión por titular, la de la solicitud es la del ticket.
    await q.query(`UPDATE solicitudes_factura f SET datos_fiscales = ${copia} FROM tickets t JOIN datos_fiscales v ON v.id = t.datos_fiscales_id WHERE t.id = f.ticket_id AND f.datos_fiscales IS NULL`);
    for (const t of TABLAS) await q.query(`ALTER TABLE ${t} FORCE ROW LEVEL SECURITY`);

    await q.query('DROP TRIGGER IF EXISTS datos_fiscales_fija ON datos_fiscales');
    await q.query('DROP FUNCTION IF EXISTS datos_fiscales_fija()');
    await q.query(`ALTER TABLE solicitudes_factura DROP CONSTRAINT IF EXISTS ${LIGA_CK}`);
    await q.query('ALTER TABLE tickets DROP CONSTRAINT IF EXISTS tickets_factura_ck');
    await q.query("ALTER TABLE tickets ADD CONSTRAINT tickets_factura_ck CHECK (NOT requiere_factura OR (datos_fiscales IS NOT NULL AND metodo <> 'en_linea'))");
    for (const [tabla] of FKS) await q.query(`ALTER TABLE ${tabla} DROP COLUMN IF EXISTS datos_fiscales_id`);
    await q.query(`ALTER TABLE datos_fiscales DROP CONSTRAINT IF EXISTS ${TITULAR_UQ}`);
    await q.query('ALTER TABLE solicitudes_factura ALTER COLUMN datos_fiscales SET NOT NULL');
    await q.query(`ALTER TABLE datos_fiscales DROP CONSTRAINT IF EXISTS ${REGIMEN_CK}`);
    for (const c of ['regimen', 'cp', 'uso_cfdi']) await q.query(`ALTER TABLE datos_fiscales ALTER COLUMN ${c} SET NOT NULL`);
  }
}
