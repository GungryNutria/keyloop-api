import type { EntityManager } from 'typeorm';
import { ErrorApi } from '../../comun/error-api';
import type { DatosFiscalesCompletos } from '../../core/datos-fiscales';
import { puede } from '../../core/matriz';
import type { ContextoSolicitud } from '../../db/contexto-solicitud';
import { DatosFiscales } from '../../db/entidades';
import type { BitacoraService } from '../bitacora/bitacora.service';
import type { FiscalesVistosDto, VersionFiscalDto } from './titulares.dto';

/** SCRUM-85: los datos fiscales tienen versiones; corregir agrega una y apaga la anterior. La activa es la vigente, también la de un titular en baja. */
export const versionVigente = (m: EntityManager, titularId: string): Promise<DatosFiscales | null> => m.findOneBy(DatosFiscales, { titularId, activo: true });

const CAMPOS = ['rfc', 'razonSocial', 'regimenFiscal', 'codigoPostal', 'usoCfdi', 'correo'] as const;
const valores = (f: DatosFiscales) => ({ rfc: f.rfc, razonSocial: f.razonSocial, regimenFiscal: f.regimen, codigoPostal: f.cp, usoCfdi: f.usoCfdi, correo: f.correo });

/** Lo que se guarda en una solicitud al atenderla: la versión que se usó y su copia, para la API anterior. */
export const ligar = (f: DatosFiscales) => ({ datosFiscalesId: f.id, datosFiscales: valores(f) as Record<string, string> });

export const vistaVersion = (f: DatosFiscales): VersionFiscalDto => ({ id: f.id, ...valores(f), actualizadoEn: f.actualizadoEn.toISOString() });

/** Los de un ticket, o los de una factura ya atendida: los de su versión; sin ella (lo escribió la API anterior), los de su copia. */
export async function fiscalesGuardados(m: EntityManager, x: { datosFiscalesId: string | null; datosFiscales: Record<string, unknown> | null }): Promise<VersionFiscalDto | null> {
  if (x.datosFiscalesId) return vistaVersion(await m.findOneByOrFail(DatosFiscales, { id: x.datosFiscalesId }));
  return x.datosFiscales && { ...(x.datosFiscales as unknown as DatosFiscalesCompletos), id: null, actualizadoEn: null };
}

/** Si dicen lo mismo, aunque sean versiones distintas: corregir y luego regresar al dato de antes no es un cambio para la factura. */
export const mismosFiscales = (a: VersionFiscalDto | null, b: VersionFiscalDto | null): boolean => !!a && !!b && CAMPOS.every((c) => (a[c] ?? null) === (b[c] ?? null));

/**
 * SCRUM-85, POR CONFIRMAR con el Chief: a quien está en baja, o cambió a un tipo que no factura, solo se le cambian los datos si tiene una factura por
 * hacer. Es el único lugar que lo decide: para volver a lo de antes, `return false`.
 */
export async function admiteFiscalesSinFacturar(m: EntityManager, titularId: string): Promise<boolean> {
  const [{ hay }]: { hay: boolean }[] = await m.query(
    "SELECT EXISTS (SELECT 1 FROM solicitudes_factura f JOIN tickets t ON t.id = f.ticket_id WHERE t.titular_id = $1 AND f.estado = 'pendiente') AS hay", [titularId],
  );
  return hay;
}

/**
 * 409 `TITULAR_CAMBIO` si algún dato de `visto` ya no es el que la persona tenía en pantalla ni el que quiere guardar (otra persona lo cambió). Vacío y
 * nulo son lo mismo; los campos que no vengan en `visto` no se revisan. Con el titular ya bloqueado.
 */
export function exigirVisto(vigente: DatosFiscales | null, nuevos: DatosFiscalesCompletos, visto: FiscalesVistosDto | null | undefined): void {
  if (!visto) return;
  const actual = vigente && valores(vigente);
  const campos = CAMPOS.filter((c) => visto[c] !== undefined && (actual?.[c] ?? '') !== (visto[c] ?? '') && actual?.[c] !== nuevos[c]);
  if (campos.length > 0) {
    throw new ErrorApi(409, 'TITULAR_CAMBIO', 'Otra persona cambió los datos de facturación. Revísalos y vuelve a guardar.', { detalles: { campos, vigentes: vigente && vistaVersion(vigente) } });
  }
}

/** Agrega la versión corregida y apaga la vigente, que siguen usando sus tickets y sus facturas ya atendidas. Con el titular bloqueado. */
export async function corregirFiscales(
  m: EntityManager, bitacora: BitacoraService, s: ReturnType<ContextoSolicitud['sesion']>, vigente: DatosFiscales, datos: DatosFiscalesCompletos, visto?: FiscalesVistosDto | null,
): Promise<void> {
  const antes = valores(vigente);
  if (CAMPOS.every((c) => datos[c] === antes[c])) return; // el reintento de la misma captura
  if (!puede('fiscales.editar', s.rol)) {
    throw new ErrorApi(403, 'SIN_PERMISO', 'No tienes permiso para esta acción.', { detalles: { accion: 'fiscales.editar', rolRequerido: ['supervisor', 'administrador'] } });
  }
  exigirVisto(vigente, datos, visto);
  const { empresaId, privadaId, titularId } = vigente;
  await m.update(DatosFiscales, { id: vigente.id }, { activo: false });
  await m.insert(DatosFiscales, {
    empresaId, privadaId, titularId, rfc: datos.rfc, razonSocial: datos.razonSocial, regimen: datos.regimenFiscal, cp: datos.codigoPostal, usoCfdi: datos.usoCfdi, correo: datos.correo, creadoPor: s.usuarioId,
  });
  await bitacora.registrar({ entidad: 'titular', entidadId: titularId, privadaId, accion: 'corregir_fiscales', antes, despues: datos });
}
