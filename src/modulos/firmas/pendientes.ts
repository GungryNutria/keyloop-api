import type { EntityManager } from 'typeorm';
import { type ClaseFirma, estaFirmado, firmaDocumentos, minimaExigida, type VersionPublicada } from '../../core/firma-pdf';
import type { Titular } from '../../db/entidades';
import type { FirmaPendienteDto, FirmaTitularDto } from '../documentos/documentos.dto';

export interface Publicada extends VersionPublicada {
  id: string;
  clase: ClaseFirma;
  tipoPersona: string | null;
  vigente: boolean;
  paginas: number;
  bytes: number;
}

/** Todas las versiones publicadas de un documento (vigente y retiradas), o de todos. */
export async function publicadas(m: EntityManager, de?: { clase: string; tipoPersona: string | null }): Promise<Publicada[]> {
  const filas: { id: string; clase: ClaseFirma; tipo_persona: string | null; version: number; exige: boolean; estado: string; paginas: number; bytes: string }[] = await m.query(
    `SELECT id, clase, tipo_persona, version, exige_firmar_otra_vez AS exige, estado, paginas, bytes::text AS bytes FROM documentos_firma
     WHERE version IS NOT NULL ${de ? 'AND clase = $1 AND tipo_persona IS NOT DISTINCT FROM $2' : ''} ORDER BY version`,
    de ? [de.clase, de.tipoPersona] : [],
  );
  return filas.map((f) => ({ id: f.id, clase: f.clase, tipoPersona: f.tipo_persona, version: f.version, exigeFirmarOtraVez: f.exige, vigente: f.estado === 'vigente', paginas: f.paginas, bytes: Number(f.bytes) }));
}

/** Lo que el titular firmó y lo que le falta, según el tipo que tiene hoy. Lo que no se ha publicado no se pide. */
export async function firmasDe(m: EntityManager, t: Titular): Promise<{ firmas: FirmaTitularDto[]; firmasPendientes: FirmaPendienteDto[] }> {
  const todas = await publicadas(m);
  const grupo = (clase: string, tipo: string | null) => todas.filter((p) => p.clase === clase && p.tipoPersona === (clase === 'aviso_privacidad' ? null : tipo));
  const hechas: { id: string; documento_id: string; clase: ClaseFirma; tipo_persona: string; version: number; firmado_en: Date; medio: FirmaTitularDto['medio']; atendio_por: string; nombre: string | null; paginas: number | null }[] = await m.query(
    `SELECT f.id, f.documento_id, f.clase, f.tipo_persona, f.version, f.firmado_en, f.medio, f.atendio_por, u.nombre, d.paginas
     FROM firmas_titular f JOIN documentos_titular d ON d.id = f.documento_id LEFT JOIN usuarios u ON u.id = f.atendio_por
     WHERE f.privada_id = $1 AND f.titular_id = $2 AND NOT EXISTS (SELECT 1 FROM firmas_titular r WHERE r.reemplaza_a = f.id) ORDER BY f.firmado_en DESC, f.id`,
    [t.privadaId, t.id],
  );
  const firmas = hechas.map((f): FirmaTitularDto => ({
    id: f.id, documentoId: f.documento_id, clase: f.clase, tipoPersona: f.tipo_persona as FirmaTitularDto['tipoPersona'], version: f.version, firmadoEn: f.firmado_en.toISOString(), medio: f.medio, paginas: f.paginas,
    atendio: { id: f.atendio_por, nombre: f.nombre ?? '' }, alCorriente: f.version >= minimaExigida(grupo(f.clase, f.tipo_persona)),
  }));
  if (t.estado === 'baja' || !firmaDocumentos(t.tipo)) return { firmas, firmasPendientes: [] };

  const impresiones: { documento_firma_id: string; en: Date; creado_por: string; nombre: string | null }[] = await m.query(
    'SELECT i.documento_firma_id, i.creado_en AS en, i.creado_por, u.nombre FROM firmas_impresiones i LEFT JOIN usuarios u ON u.id = i.creado_por WHERE i.privada_id = $1 AND i.titular_id = $2 ORDER BY i.creado_en DESC',
    [t.privadaId, t.id],
  );
  const firmasPendientes = (['aviso_privacidad', 'reglamento'] as const).flatMap((clase): FirmaPendienteDto[] => {
    const versiones = grupo(clase, t.tipo);
    const vigente = versiones.find((v) => v.vigente);
    // El aviso es el mismo para todos; del reglamento solo cuenta el de su tipo.
    const firmadas = firmas.filter((f) => f.clase === clase && (clase === 'aviso_privacidad' || f.tipoPersona === t.tipo)).map((f) => f.version);
    if (!vigente || estaFirmado(firmadas, versiones)) return [];
    const ultima = impresiones.find((i) => versiones.some((v) => v.id === i.documento_firma_id));
    const impresa = ultima && versiones.find((v) => v.id === ultima.documento_firma_id);
    return [{
      documentoFirmaId: vigente.id, clase, version: vigente.version, paginas: vigente.paginas, bytes: vigente.bytes, volverAFirmar: firmadas.length > 0,
      impreso: ultima && impresa ? { documentoFirmaId: impresa.id, version: impresa.version, en: ultima.en.toISOString(), por: { id: ultima.creado_por, nombre: ultima.nombre ?? '' }, vale: impresa.version >= minimaExigida(versiones) } : null,
    }];
  });
  return { firmas, firmasPendientes };
}
