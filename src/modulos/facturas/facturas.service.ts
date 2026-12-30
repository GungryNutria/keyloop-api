import { Injectable } from '@nestjs/common';
import { IsNull, Not, QueryFailedError } from 'typeorm';
import { ErrorApi } from '../../comun/error-api';
import { type AccionFactura, type EstadoFactura, normalizarFolioFiscal, POR_ATENDER, siguienteEstadoFactura } from '../../core/datos-fiscales';
import { ContextoSolicitud } from '../../db/contexto-solicitud';
import { DatosFiscales, Privada, SolicitudFactura } from '../../db/entidades';
import { BitacoraService } from '../bitacora/bitacora.service';
import { fiscalesGuardados, ligar, mismosFiscales, versionVigente, vistaVersion } from '../titulares/fiscales';
import type { VersionFiscalDto } from '../titulares/titulares.dto';
import { escribirFacturas } from './escritor-facturas';
import type { ConsultaFacturasDto, FacturaDto, FacturaHechaDto, FiltroFacturasDto, ListaFacturasDto } from './facturas.dto';

const TAMANO = 25;
/** Tope de un archivo: se arma en memoria. */
const MAX_EXPORTAR = 5_000;
const NO_ENCONTRADO = () => new ErrorApi(404, 'NO_ENCONTRADO', 'No se encontró lo que buscas.');

interface Fila {
  id: string; estado: EstadoFactura; creado_en: Date; ticket_id: string; folio: string; ticket_estado: string; metodo: string; titular_id: string; titular: string; tipo: string;
  datos: VersionFiscalDto | null; base: string; iva: string; total: string; folio_fiscal: string | null; motivo_rechazo: string | null; gestionada_en: Date | null; gestionada_por: string | null; quien: string | null;
}
const COLUMNAS = `f.id, f.estado, f.creado_en, f.ticket_id, t.folio::text AS folio, t.estado AS ticket_estado, t.metodo, ti.id AS titular_id, ti.nombre AS titular, ti.tipo,
  CASE WHEN v.id IS NOT NULL THEN jsonb_build_object('id', v.id, 'rfc', v.rfc, 'razonSocial', v.razon_social, 'regimenFiscal', v.regimen, 'codigoPostal', v.cp, 'usoCfdi', v.uso_cfdi, 'correo', v.correo, 'actualizadoEn', v.actualizado_en)
    WHEN f.estado <> 'pendiente' THEN f.datos_fiscales || '{"id": null, "actualizadoEn": null}' END AS datos,
  f.base_centavos::text AS base, f.iva_centavos::text AS iva, f.total_centavos::text AS total, f.folio_fiscal, f.motivo_rechazo, f.gestionada_en, f.gestionada_por, u.nombre AS quien`;
/** SCRUM-85: `v`, sus datos fiscales: pendiente, los vigentes del titular; ya atendida, los que se usaron. Sin versión (la atendió la API anterior), los de su copia. */
const TABLAS = `solicitudes_factura f JOIN tickets t ON t.id = f.ticket_id AND t.privada_id = f.privada_id JOIN titulares ti ON ti.id = t.titular_id LEFT JOIN usuarios u ON u.id = f.gestionada_por
  LEFT JOIN datos_fiscales v ON v.id = CASE WHEN f.estado = 'pendiente' THEN (SELECT a.id FROM datos_fiscales a WHERE a.titular_id = t.titular_id AND a.activo) ELSE f.datos_fiscales_id END`;

const dto = (f: Fila): FacturaDto => ({
  id: f.id, estado: f.estado, solicitadaEn: f.creado_en.toISOString(), ticket: { id: f.ticket_id, folio: Number(f.folio), estado: f.ticket_estado, metodo: f.metodo }, titular: { id: f.titular_id, nombre: f.titular, tipo: f.tipo },
  datosFiscales: f.datos && { ...f.datos, actualizadoEn: f.datos.actualizadoEn && new Date(f.datos.actualizadoEn).toISOString() }, subtotalCentavos: Number(f.base), ivaCentavos: Number(f.iva), totalCentavos: Number(f.total), folioFiscal: f.folio_fiscal, motivo: f.motivo_rechazo,
  atendidaEn: f.gestionada_en?.toISOString() ?? null, atendidaPor: f.gestionada_por ? { id: f.gestionada_por, nombre: f.quien ?? '' } : null,
});

/** La bandeja de facturas por hacer (spec 044). keyloop no timbra ni manda correos: aquí se anota lo que ya se hizo ante el SAT. */
@Injectable()
export class FacturasService {
  constructor(
    private readonly contexto: ContextoSolicitud,
    private readonly bitacora: BitacoraService,
  ) {}

  private get m() {
    return this.contexto.manager();
  }
  private get privadaId(): string {
    return this.contexto.sesion().privadaActivaId as string;
  }

  /** Condición, parámetros y orden de los filtros. */
  private async filtro(q: FiltroFacturasDto) {
    const params: unknown[] = [this.privadaId];
    const donde = ['f.privada_id = $1'];
    const estado = q.estado ?? 'por_atender';
    if (estado !== 'todas') donde.push(`f.estado = ANY($${params.push(estado === 'por_atender' ? POR_ATENDER : [estado])}::text[])`);
    const zona = (await this.m.findOneByOrFail(Privada, { id: this.privadaId })).zonaHoraria;
    if (q.mes) {
      const [mes, tz] = [`$${params.push(`${q.mes}-01`)}::date`, `$${params.push(zona)}`];
      donde.push(`f.creado_en >= (${mes}::timestamp AT TIME ZONE ${tz}) AND f.creado_en < ((${mes} + interval '1 month') AT TIME ZONE ${tz})`);
    }
    const sentido = estado === 'por_atender' ? 'ASC' : 'DESC';
    return { params, donde: donde.join(' AND '), orden: `f.creado_en ${sentido}, t.folio ${sentido}`, zona, estado };
  }

  porAtender(): Promise<number> {
    return this.m.createQueryBuilder(SolicitudFactura, 'f').where('f.privadaId = :p AND f.estado IN (:...e)', { p: this.privadaId, e: [...POR_ATENDER] }).getCount();
  }

  async listar(q: ConsultaFacturasDto): Promise<ListaFacturasDto> {
    const pagina = q.pagina ?? 1;
    const f = await this.filtro(q);
    const [{ total }]: { total: number }[] = await this.m.query(`SELECT count(*)::int AS total FROM solicitudes_factura f WHERE ${f.donde}`, f.params);
    const filas: Fila[] = await this.m.query(`SELECT ${COLUMNAS} FROM ${TABLAS} WHERE ${f.donde} ORDER BY ${f.orden} LIMIT ${TAMANO} OFFSET $${f.params.length + 1}`, [...f.params, (pagina - 1) * TAMANO]);
    return { items: filas.map(dto), total, pagina, tamano: TAMANO, porAtender: await this.porAtender() };
  }

  /** El Excel de lo filtrado. La bitácora guarda quién lo sacó, con qué filtro y cuántas llevaba. */
  async exportar(q: FiltroFacturasDto): Promise<{ datos: Buffer; nombre: string }> {
    const f = await this.filtro(q);
    const filas: Fila[] = await this.m.query(`SELECT ${COLUMNAS} FROM ${TABLAS} WHERE ${f.donde} ORDER BY ${f.orden} LIMIT ${MAX_EXPORTAR + 1}`, f.params);
    if (filas.length > MAX_EXPORTAR) throw new ErrorApi(422, 'EXPORTACION_GRANDE', `Son más de ${MAX_EXPORTAR.toLocaleString('en-US')} facturas. Elige un mes.`);
    await this.bitacora.registrar({ entidad: 'factura', entidadId: this.privadaId, privadaId: this.privadaId, accion: 'exportar', despues: { estado: f.estado, mes: q.mes ?? null, facturas: filas.length } });
    return { datos: await escribirFacturas(filas.map(dto), f.zona), nombre: `facturas-${f.estado.replace(/_/g, '-')}${q.mes ? `-${q.mes}` : ''}.xlsx` };
  }

  async hecha(id: string, d: FacturaHechaDto): Promise<FacturaDto> {
    const { datosFiscalesId } = d;
    const folioFiscal = normalizarFolioFiscal(d.folioFiscal);
    if (!folioFiscal) {
      throw new ErrorApi(400, 'VALIDACION', 'Hay datos inválidos en la solicitud.', { campos: [{ campo: 'folioFiscal', codigo: 'invalido', mensaje: 'El folio fiscal lleva 32 letras y números.' }] });
    }
    if (d.usarAnteriores && !datosFiscalesId) {
      throw new ErrorApi(400, 'VALIDACION', 'Hay datos inválidos en la solicitud.', { campos: [{ campo: 'datosFiscalesId', codigo: 'requerido', mensaje: 'Falta decir con cuáles datos se hizo.' }] });
    }
    return this.atender(id, 'hacer', async (f) => f.estado === 'hecha' && f.folioFiscal === folioFiscal && (!datosFiscalesId || (await this.usoEsos(f, datosFiscalesId))), { folioFiscal, emitidaEn: new Date() }, async (titularId, vigente) => {
      if (!vigente) throw new ErrorApi(422, 'DATOS_FISCALES_REQUERIDOS', 'Faltan los datos de facturación.');
      let usada = vigente;
      if (datosFiscalesId && vigente.id !== datosFiscalesId) {
        // Una versión incompleta es de un ticket sin factura: ninguna factura salió con ella.
        const anterior = await this.m.findOneBy(DatosFiscales, { id: datosFiscalesId, titularId, regimen: Not(IsNull()) });
        if (!anterior) {
          throw new ErrorApi(400, 'VALIDACION', 'Hay datos inválidos en la solicitud.', { campos: [{ campo: 'datosFiscalesId', codigo: 'invalido', mensaje: 'Esos datos de facturación no son de esa persona.' }] });
        }
        // A → B → A: dicen lo mismo, así que se usa la vigente.
        const iguales = mismosFiscales(vistaVersion(anterior), vistaVersion(vigente));
        if (!iguales && !d.usarAnteriores) {
          throw new ErrorApi(409, 'DATOS_FISCALES_CAMBIARON', 'Los datos de facturación cambiaron: revisa con cuáles se hizo la factura.', { detalles: { anteriores: vistaVersion(anterior), vigentes: vistaVersion(vigente) } });
        }
        if (!iguales) usada = anterior;
      }
      const [otro]: { id: string; folio: string }[] = await this.m.query(
        'SELECT t.id, t.folio::text AS folio FROM solicitudes_factura f JOIN tickets t ON t.id = f.ticket_id WHERE f.privada_id = $1 AND f.folio_fiscal = $2',
        [this.privadaId, folioFiscal],
      );
      if (otro) throw new ErrorApi(409, 'FOLIO_FISCAL_REPETIDO', `Ese folio fiscal ya está en el ticket ${otro.folio}.`, { detalles: { ticketId: otro.id, folio: Number(otro.folio) } });
      return usada;
    });
  }

  /** Si la factura ya hecha se guardó con esos datos, en esa versión o en otra que dice lo mismo. */
  private async usoEsos(f: SolicitudFactura, datosFiscalesId: string): Promise<boolean> {
    const v = await this.m.findOneBy(DatosFiscales, { id: datosFiscalesId });
    return !!v && mismosFiscales(vistaVersion(v), await fiscalesGuardados(this.m, f));
  }

  async rechazar(id: string, motivo: string | undefined): Promise<FacturaDto> {
    const m = motivo?.trim();
    if (!m) throw new ErrorApi(422, 'MOTIVO_REQUERIDO', 'Escribe por qué se rechaza.');
    return this.atender(id, 'rechazar', (f) => f.estado === 'rechazada' && f.motivoRechazo === m, { motivoRechazo: m });
  }

  /** Ya se canceló ante el SAT la factura de un ticket anulado. */
  canceladaAnteSat(id: string): Promise<FacturaDto> {
    return this.atender(id, 'cancelar_sat', (f) => f.estado === 'cancelada' && f.folioFiscal !== null, {});
  }

  /**
   * Con la fila bloqueada: anular el ticket (`cobro/factura-ticket.ts`) toma la misma, así que nunca queda «hecha» la de un ticket anulado. SCRUM-85: antes,
   * el titular FOR SHARE, en el orden de siempre: nadie corrige sus datos fiscales hasta el final. `yaEsta`: el reintento de la misma acción devuelve la
   * factura como quedó. Una pendiente queda ligada a la versión que regrese `revisar`, o a la vigente.
   */
  private async atender(
    id: string, accion: AccionFactura, yaEsta: (f: SolicitudFactura) => boolean | Promise<boolean>, cambios: Partial<Pick<SolicitudFactura, 'folioFiscal' | 'emitidaEn' | 'motivoRechazo'>>, 
    revisar?: (titularId: string, vigente: DatosFiscales | null) => Promise<DatosFiscales>,
  ): Promise<FacturaDto> {
    const [titular]: { id: string }[] = await this.m.query(
      'SELECT id FROM titulares WHERE privada_id = $2 AND id = (SELECT t.titular_id FROM solicitudes_factura f JOIN tickets t ON t.id = f.ticket_id WHERE f.id = $1 AND f.privada_id = $2) FOR SHARE', [id, this.privadaId],
    );
    if (!titular) throw NO_ENCONTRADO();
    const f = await this.m.createQueryBuilder(SolicitudFactura, 'f').setLock('pessimistic_write').where('f.id = :id AND f.privadaId = :p', { id, p: this.privadaId }).getOne();
    if (!f) throw NO_ENCONTRADO();
    if (await yaEsta(f)) return this.una(id);
    const estado = siguienteEstadoFactura(f.estado as EstadoFactura, accion);
    if (!estado) throw new ErrorApi(409, 'FACTURA_YA_ATENDIDA', 'Esa factura ya cambió: actualiza la lista.', { detalles: { estado: f.estado } });
    const vigente = f.estado === 'pendiente' ? await versionVigente(this.m, titular.id) : null;
    const usada = revisar ? await revisar(titular.id, vigente) : vigente;
    const s = this.contexto.sesion();
    const ahora = new Date();
    try {
      await this.m.update(SolicitudFactura, { id }, { ...cambios, ...(usada ? ligar(usada) : {}), estado, gestionadaPor: s.usuarioId, gestionadaEn: ahora, actualizadoEn: ahora, actualizadoPor: s.usuarioId });
    } catch (e) {
      // Otra persona usó ese folio al mismo tiempo, o está en otra privada de la empresa (no se dice cuál).
      if (e instanceof QueryFailedError && (e.driverError as { constraint?: string }).constraint === 'solicitudes_factura_folio_uq') {
        throw new ErrorApi(409, 'FOLIO_FISCAL_REPETIDO', 'Ese folio fiscal ya está en otro ticket.');
      }
      throw e;
    }
    await this.bitacora.registrar({
      entidad: 'factura', entidadId: id, privadaId: this.privadaId, accion, antes: { estado: f.estado },
      despues: { estado, ticketId: f.ticketId, ...(usada ? { datosFiscalesId: usada.id } : {}), ...(cambios.folioFiscal ? { folioFiscal: cambios.folioFiscal } : {}) }, ...(cambios.motivoRechazo ? { motivo: cambios.motivoRechazo } : {}),
    });
    return this.una(id);
  }

  private async una(id: string): Promise<FacturaDto> {
    const [f]: Fila[] = await this.m.query(`SELECT ${COLUMNAS} FROM ${TABLAS} WHERE f.privada_id = $1 AND f.id = $2`, [this.privadaId, id]);
    return dto(f);
  }
}
