import { ErrorApi } from '../../comun/error-api';
import { descripcionLimpia, MAX_ADICIONALES } from '../../core/documentos';
import type { DocumentoTitular } from '../../db/entidades';
import type { SubirDocumentoDto } from './documentos.dto';
import { YaEstaba } from './guardado';

/** La descripción que se guarda: la de un `adicional`, limpia y obligatoria (400 `VALIDACION`); nula en las demás clases. */
export function descripcionDe(d: SubirDocumentoDto): string | null {
  if (d.clase !== 'adicional') return null;
  const t = descripcionLimpia(d.descripcion);
  if (t === null) throw new ErrorApi(400, 'VALIDACION', 'Hay datos inválidos en la solicitud.', { campos: [{ campo: 'descripcion', codigo: 'requerido', mensaje: 'Escribe qué es el archivo, por ejemplo «Carta poder».' }] });
  return t;
}

/**
 * Cuál se reemplaza, dados los vigentes de esa clase (de un titular o de un alta en espera). El mismo archivo otra vez es `YaEstaba`. De las clases
 * únicas hay a lo más uno: sin `reemplaza` correcto, 409 `DOCUMENTO_YA_EXISTE` o `DOCUMENTO_CAMBIO`. De `adicional` hay varios: `reemplaza` elige
 * uno y sin él se agrega otro, hasta `MAX_ADICIONALES` (409 `ADICIONALES_COMPLETOS`).
 */
export function aReemplazar(vigentes: DocumentoTitular[], d: SubirDocumentoDto, huella: string): DocumentoTitular | null {
  if (vigentes.some((v) => v.huella === huella)) throw new YaEstaba();
  const cambio = () => new ErrorApi(409, 'DOCUMENTO_CAMBIO', 'El documento que ibas a reemplazar ya no está. Actualiza y vuelve a intentar.');
  if (d.clase === 'adicional') {
    if (d.reemplaza) {
      const r = vigentes.find((v) => v.id === d.reemplaza);
      if (!r) throw cambio();
      return r;
    }
    if (vigentes.length >= MAX_ADICIONALES) {
      throw new ErrorApi(409, 'ADICIONALES_COMPLETOS', `Ya hay ${MAX_ADICIONALES} archivos adicionales: reemplaza o quita uno.`, { detalles: { maximo: MAX_ADICIONALES } });
    }
    return null;
  }
  const actual = vigentes[0] ?? null;
  if ((actual?.id ?? undefined) !== d.reemplaza) {
    if (actual) throw new ErrorApi(409, 'DOCUMENTO_YA_EXISTE', 'Ya hay un documento de ese tipo. Actualiza y vuelve a intentar.', { detalles: { documentoId: actual.id } });
    throw cambio();
  }
  return actual;
}
