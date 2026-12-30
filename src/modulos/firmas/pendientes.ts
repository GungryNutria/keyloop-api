import type { EntityManager } from 'typeorm';
import type { CatalogoTextos } from '../../comun/textos-firma';
import { CLASES_FIRMA, type ClaseFirma, documentoDe, estaFirmado, firmaDocumentos, type MotivoFirma, sigueValiendo, type TipoQueFirma, TITULOS } from '../../core/textos-firma';
import type { EnlaceFirmaDto, FirmaPendienteDto, FirmaTitularDto } from '../documentos/documentos.dto';
import { idDe, type Impreso, impresoDe, type QuienFirma, suyo } from './persona';

/**
 * Lo que la persona firmó y lo que le falta, según el tipo que tiene hoy. Un documento sin versión vigente en este ambiente no se pide.
 * En un alta en espera (spec 050, R-8) solo cuenta lo firmado y lo impreso con el nombre y el domicilio que el alta tiene ahora. A un titular no se le
 * compara: su firma vale por los datos que llevaba, aunque después se corrijan.
 * `impreso`: ese nombre y domicilio, si quien llama ya los leyó.
 */
export async function firmasDe(m: EntityManager, textos: CatalogoTextos, q: QuienFirma, impreso?: Impreso): Promise<{ firmas: FirmaTitularDto[]; firmasPendientes: FirmaPendienteDto[] }> {
  const { tipo } = q;
  const ahora = q.persona?.titularId ? null : impreso ?? (await impresoDe(m, q));
  const conSusDatos = (x: { impreso_nombre: string | null; impreso_domicilio: string | null }) => !ahora || (x.impreso_nombre === ahora.nombre && x.impreso_domicilio === ahora.domicilio);
  // El aviso es el mismo para todos; del reglamento solo cuenta el de su tipo.
  const delMismo = (x: { clase: string; tipo_persona: string }, clase: ClaseFirma) => x.clase === clase && (clase === 'aviso_privacidad' || x.tipo_persona === tipo);
  const hechas: { id: string; documento_id: string; clase: ClaseFirma; tipo_persona: TipoQueFirma; version: string; firmado_en: Date; medio: FirmaTitularDto['medio']; atendio_por: string; nombre: string | null; paginas: number | null; impreso_nombre: string | null; impreso_domicilio: string | null }[] = await m.query(
    `SELECT f.id, f.documento_id, f.clase, f.tipo_persona, f.version, f.firmado_en, f.medio, f.atendio_por, u.nombre, d.paginas, f.impreso->>'nombre' AS impreso_nombre, f.impreso->>'domicilio' AS impreso_domicilio
     FROM firmas_titular f JOIN documentos_titular d ON d.id = f.documento_id LEFT JOIN usuarios u ON u.id = f.atendio_por
     WHERE f.privada_id = $1 AND ${suyo(q.persona, 2, 'f.')} AND NOT EXISTS (SELECT 1 FROM firmas_titular r WHERE r.reemplaza_a = f.id) ORDER BY f.firmado_en DESC, f.id`,
    [q.privadaId, idDe(q.persona)],
  );
  // En un alta, solo lo que se le ligaría al titular.
  const cuentan = ahora ? hechas.filter((f) => conSusDatos(f) && delMismo(f, f.clase)) : hechas;
  const firmas = cuentan.map((f): FirmaTitularDto => ({
    id: f.id, documentoId: f.documento_id, clase: f.clase, titulo: TITULOS[documentoDe(f.clase, f.tipo_persona)], tipoPersona: f.tipo_persona, version: f.version, firmadoEn: f.firmado_en.toISOString(), medio: f.medio, paginas: f.paginas,
    atendio: { id: f.atendio_por, nombre: f.nombre ?? '' }, alCorriente: sigueValiendo(f.version, textos.versiones(documentoDe(f.clase, f.tipo_persona))),
  }));
  if (q.baja || !firmaDocumentos(tipo)) return { firmas, firmasPendientes: [] };

  const impresiones: { id: string; clase: ClaseFirma; tipo_persona: string; version: string; en: Date; creado_por: string; nombre: string | null; impreso_nombre: string | null; impreso_domicilio: string | null }[] = await m.query(
    `SELECT i.id, i.clase, i.tipo_persona, i.version, i.creado_en AS en, i.creado_por, u.nombre, i.impreso->>'nombre' AS impreso_nombre, i.impreso->>'domicilio' AS impreso_domicilio
     FROM firmas_impresiones i LEFT JOIN usuarios u ON u.id = i.creado_por
     WHERE i.privada_id = $1 AND ${suyo(q.persona, 2, 'i.')} ORDER BY i.creado_en DESC`,
    [q.privadaId, idDe(q.persona)],
  );
  const firmasPendientes = CLASES_FIRMA.flatMap((clase): FirmaPendienteDto[] => {
    const documento = documentoDe(clase, tipo);
    const versiones = textos.versiones(documento);
    const vigente = textos.vigente(documento);
    if (!vigente || estaFirmado(cuentan.filter((f) => delMismo(f, clase)).map((f) => f.version), versiones)) return [];
    const anteriores = hechas.filter((f) => delMismo(f, clase)).map((f) => f.version);
    // Una versión que todavía vale y aun así no cuenta: lo que cambió fueron sus datos.
    const motivo: MotivoFirma = anteriores.length === 0 ? 'SIN_FIRMAR' : estaFirmado(anteriores, versiones) ? 'DATOS_CAMBIARON' : 'VERSION_NUEVA';
    const i = impresiones.find((x) => delMismo(x, clase));
    return [{
      clase, titulo: TITULOS[documento], version: vigente.version, borrador: vigente.borrador, volverAFirmar: motivo !== 'SIN_FIRMAR', motivo, faltanDatos: [],
      impreso: i ? { id: i.id, version: i.version, en: i.en.toISOString(), por: { id: i.creado_por, nombre: i.nombre ?? '' }, vale: sigueValiendo(i.version, versiones) && conSusDatos(i) } : null,
    }];
  });
  return { firmas, firmasPendientes };
}

/** El código para firmar en el celular que sigue vivo. */
export async function enlaceDe(m: EntityManager, q: QuienFirma): Promise<EnlaceFirmaDto | null> {
  const [f]: { id: string; expira_en: Date; abierto_en: Date | null; creado_por: string; nombre: string | null }[] = await m.query(
    `SELECT e.id, e.expira_en, e.abierto_en, e.creado_por, u.nombre FROM enlaces_firma e LEFT JOIN usuarios u ON u.id = e.creado_por
     WHERE e.privada_id = $1 AND ${suyo(q.persona, 2, 'e.')} AND e.cancelado_en IS NULL AND e.expira_en > now()`,
    [q.privadaId, idDe(q.persona)],
  );
  return f ? { id: f.id, venceEn: f.expira_en.toISOString(), abiertoEn: f.abierto_en?.toISOString() ?? null, por: { id: f.creado_por, nombre: f.nombre ?? '' } } : null;
}

/**
 * Pasa al titular nuevo lo firmado en su alta (spec 050, D6), con la ancla ya bloqueada: las firmas con los datos y el tipo con que se registró (también
 * las de papel que otra corrigió), la hoja impresa de cada una y sus archivos. Lo demás se queda sin ligar y lo borra la purga. De la evidencia solo
 * cambia `titular_id`; la base no deja cambiar otra cosa. Los códigos del celular dejan de servir (R-10).
 * `impreso`: el mismo con el que se comprobó que no faltaba nada; leerlo otra vez dejaría firmas sin ligar si la calle o la privada cambian en medio.
 */
export async function ligarFirmas(m: EntityManager, altaId: string, titularId: string, q: QuienFirma, { nombre, domicilio }: Impreso, usuarioId: string): Promise<void> {
  const firmas: { id: string; documento_id: string; impresion_id: string | null }[] = firmaDocumentos(q.tipo) ? await m.query(
    `SELECT id, documento_id, impresion_id FROM firmas_titular WHERE privada_id = $1 AND alta_id = $2 AND titular_id IS NULL
       AND impreso->>'nombre' = $3 AND impreso->>'domicilio' = $4 AND (clase = 'aviso_privacidad' OR tipo_persona = $5) ORDER BY id`,
    [q.privadaId, altaId, nombre, domicilio, q.tipo],
  ) : [];
  if (firmas.length > 0) {
    const impresiones = firmas.flatMap((f) => f.impresion_id ?? []);
    await m.query(
      "UPDATE documentos_titular SET titular_id = $1, estado = CASE estado WHEN 'en_espera' THEN 'activo' ELSE estado END, actualizado_en = now(), actualizado_por = $2 WHERE privada_id = $3 AND id = ANY($4) AND titular_id IS NULL",
      [titularId, usuarioId, q.privadaId, firmas.map((f) => f.documento_id)],
    );
    await m.query('UPDATE firmas_impresiones SET titular_id = $1 WHERE privada_id = $2 AND id = ANY($3) AND titular_id IS NULL', [titularId, q.privadaId, impresiones]);
    await m.query('UPDATE firmas_titular SET titular_id = $1 WHERE privada_id = $2 AND id = ANY($3) AND titular_id IS NULL', [titularId, q.privadaId, firmas.map((f) => f.id)]);
  }
  await m.query('UPDATE enlaces_firma SET cancelado_en = now(), actualizado_en = now(), actualizado_por = $3 WHERE privada_id = $1 AND alta_id = $2 AND cancelado_en IS NULL', [q.privadaId, altaId, usuarioId]);
}
