import type { EntityManager } from 'typeorm';
import { consentimientoVigente } from '../../core/contacto';
import type { AvisosWhatsappVistaDto } from './titulares.dto';

/** Dónde se dio la decisión: en la caja, en el portal del residente o con BAJA/ALTA en el chat del bot (spec 022). */
export type OrigenAviso = 'caja' | 'portal' | 'whatsapp';

/** Una fila de `avisos_whatsapp` (spec 021): la última decisión del titular y el celular con el que la tomó. */
export interface FilaAviso {
  acepta: boolean;
  celular: string;
  origen: OrigenAviso;
  actualizadoEn: Date;
}

/** La decisión guardada del titular, o nula. Con el rol residente, la RLS solo deja ver la suya. */
export async function leerAviso(m: EntityManager, titularId: string): Promise<FilaAviso | null> {
  const [f]: { acepta: boolean; celular: string; origen: OrigenAviso; actualizado_en: Date }[] = await m.query(
    'SELECT acepta, celular, origen, actualizado_en FROM avisos_whatsapp WHERE titular_id = $1',
    [titularId],
  );
  return f ? { acepta: f.acepta, celular: f.celular, origen: f.origen, actualizadoEn: f.actualizado_en } : null;
}

/** Lo que vale hoy (AC-14): una decisión tomada con otro celular no cuenta, ni para `acepta` ni para cuándo y dónde. */
export function vistaAviso(fila: FilaAviso | null, celularTitular: string | null): AvisosWhatsappVistaDto {
  const mismoCelular = !!fila && fila.celular === celularTitular;
  return {
    acepta: consentimientoVigente(fila, celularTitular),
    actualizadoEn: mismoCelular ? fila.actualizadoEn.toISOString() : null,
    origen: mismoCelular ? fila.origen : null,
  };
}

/** Guarda la decisión (una fila por titular). Desde el portal lleva la cuenta del residente; desde la caja, el usuario. */
export async function guardarAviso(
  m: EntityManager,
  a: { empresaId: string; privadaId: string; titularId: string; celular: string; acepta: boolean; origen: OrigenAviso; usuarioId: string | null; cuentaResidenteId: string | null },
): Promise<void> {
  await m.query(
    `INSERT INTO avisos_whatsapp (empresa_id, privada_id, titular_id, celular, acepta, origen, cuenta_residente_id, creado_por, actualizado_por)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8)
     ON CONFLICT (titular_id) DO UPDATE SET celular = EXCLUDED.celular, acepta = EXCLUDED.acepta, origen = EXCLUDED.origen,
       cuenta_residente_id = EXCLUDED.cuenta_residente_id, actualizado_por = EXCLUDED.actualizado_por, actualizado_en = now()`,
    [a.empresaId, a.privadaId, a.titularId, a.celular, a.acepta, a.origen, a.cuentaResidenteId, a.usuarioId],
  );
}
