import type { EntityManager } from 'typeorm';
import type { CatalogoTextos } from '../../comun/textos-firma';
import { CLASES_FIRMA, type ClaseFirma, documentoDe, estaFirmado, faltanDatos, firmaDocumentos, sigueValiendo, type TipoQueFirma, TITULOS } from '../../core/textos-firma';
import { Privada, type Titular } from '../../db/entidades';
import type { EnlaceFirmaDto, FirmaPendienteDto, FirmaTitularDto } from '../documentos/documentos.dto';

/** Lo que el titular firmó y lo que le falta, según el tipo que tiene hoy. Un documento sin versión vigente en este ambiente no se pide. */
export async function firmasDe(m: EntityManager, textos: CatalogoTextos, t: Titular): Promise<{ firmas: FirmaTitularDto[]; firmasPendientes: FirmaPendienteDto[] }> {
  const hechas: { id: string; documento_id: string; clase: ClaseFirma; tipo_persona: TipoQueFirma; version: string; firmado_en: Date; medio: FirmaTitularDto['medio']; atendio_por: string; nombre: string | null; paginas: number | null }[] = await m.query(
    `SELECT f.id, f.documento_id, f.clase, f.tipo_persona, f.version, f.firmado_en, f.medio, f.atendio_por, u.nombre, d.paginas
     FROM firmas_titular f JOIN documentos_titular d ON d.id = f.documento_id LEFT JOIN usuarios u ON u.id = f.atendio_por
     WHERE f.privada_id = $1 AND f.titular_id = $2 AND NOT EXISTS (SELECT 1 FROM firmas_titular r WHERE r.reemplaza_a = f.id) ORDER BY f.firmado_en DESC, f.id`,
    [t.privadaId, t.id],
  );
  const firmas = hechas.map((f): FirmaTitularDto => ({
    id: f.id, documentoId: f.documento_id, clase: f.clase, titulo: TITULOS[documentoDe(f.clase, f.tipo_persona)], tipoPersona: f.tipo_persona, version: f.version, firmadoEn: f.firmado_en.toISOString(), medio: f.medio, paginas: f.paginas,
    atendio: { id: f.atendio_por, nombre: f.nombre ?? '' }, alCorriente: sigueValiendo(f.version, textos.versiones(documentoDe(f.clase, f.tipo_persona))),
  }));
  const { tipo } = t;
  if (t.estado === 'baja' || !firmaDocumentos(tipo)) return { firmas, firmasPendientes: [] };

  const privada = await m.findOneByOrFail(Privada, { id: t.privadaId });
  const impresiones: { id: string; clase: ClaseFirma; tipo_persona: string; version: string; en: Date; creado_por: string; nombre: string | null }[] = await m.query(
    `SELECT i.id, i.clase, i.tipo_persona, i.version, i.creado_en AS en, i.creado_por, u.nombre FROM firmas_impresiones i LEFT JOIN usuarios u ON u.id = i.creado_por
     WHERE i.privada_id = $1 AND i.titular_id = $2 ORDER BY i.creado_en DESC`,
    [t.privadaId, t.id],
  );
  const firmasPendientes = CLASES_FIRMA.flatMap((clase): FirmaPendienteDto[] => {
    const documento = documentoDe(clase, tipo);
    const versiones = textos.versiones(documento);
    const vigente = textos.vigente(documento);
    // El aviso es el mismo para todos; del reglamento solo cuenta el de su tipo.
    const delMismo = (x: { clase: string; tipo: string }) => x.clase === clase && (clase === 'aviso_privacidad' || x.tipo === tipo);
    const firmadas = firmas.filter((f) => delMismo({ clase: f.clase, tipo: f.tipoPersona })).map((f) => f.version);
    if (!vigente || estaFirmado(firmadas, versiones)) return [];
    const i = impresiones.find((x) => delMismo({ clase: x.clase, tipo: x.tipo_persona }));
    return [{
      clase, titulo: TITULOS[documento], version: vigente.version, borrador: vigente.borrador, volverAFirmar: firmadas.length > 0, faltanDatos: faltanDatos(vigente.variables, privada),
      impreso: i ? { id: i.id, version: i.version, en: i.en.toISOString(), por: { id: i.creado_por, nombre: i.nombre ?? '' }, vale: sigueValiendo(i.version, versiones) } : null,
    }];
  });
  return { firmas, firmasPendientes };
}

/** El código para firmar en el celular que sigue vivo. */
export async function enlaceDe(m: EntityManager, t: Titular): Promise<EnlaceFirmaDto | null> {
  const [f]: { id: string; expira_en: Date; abierto_en: Date | null; creado_por: string; nombre: string | null }[] = await m.query(
    `SELECT e.id, e.expira_en, e.abierto_en, e.creado_por, u.nombre FROM enlaces_firma e LEFT JOIN usuarios u ON u.id = e.creado_por
     WHERE e.privada_id = $1 AND e.titular_id = $2 AND e.cancelado_en IS NULL AND e.expira_en > now()`,
    [t.privadaId, t.id],
  );
  return f ? { id: f.id, venceEn: f.expira_en.toISOString(), abiertoEn: f.abierto_en?.toISOString() ?? null, por: { id: f.creado_por, nombre: f.nombre ?? '' } } : null;
}
