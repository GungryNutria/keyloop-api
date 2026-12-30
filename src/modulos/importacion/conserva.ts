import type { EntityManager } from 'typeorm';
import type { DatoConservado } from '../../core/cambios-titular';

/** Quién tiene cada cosa que no cambia al importar: una consulta por tabla para toda la privada, nunca una por persona. */
const QUIEN_TIENE: { dato: DatoConservado; sql: string }[] = [
  { dato: 'datosFacturacion', sql: 'SELECT DISTINCT titular_id AS id FROM datos_fiscales WHERE privada_id = $1 AND activo' },
  // Lo firmado también está en `documentos_titular`: cuenta solo como firma.
  { dato: 'documentos', sql: "SELECT DISTINCT titular_id AS id FROM documentos_titular WHERE privada_id = $1 AND estado = 'activo' AND origen <> 'firma'" },
  { dato: 'firmas', sql: 'SELECT DISTINCT titular_id AS id FROM firmas_titular WHERE privada_id = $1 AND titular_id IS NOT NULL' },
];

export async function datosQueConservan(m: EntityManager, privadaId: string): Promise<Map<string, DatoConservado[]>> {
  const de = new Map<string, DatoConservado[]>();
  for (const { dato, sql } of QUIEN_TIENE) {
    for (const { id } of (await m.query(sql, [privadaId])) as { id: string }[]) de.set(id, [...(de.get(id) ?? []), dato]);
  }
  return de;
}
