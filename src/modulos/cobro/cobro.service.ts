import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { In, IsNull, QueryFailedError } from 'typeorm';
import type { Config } from '../../comun/config';
import { CampoInvalido, ErrorApi } from '../../comun/error-api';
import type { DatosFiscalesCompletos } from '../../core/datos-fiscales';
import { datosParaFacturar } from './factura-ticket';
import { hoyEnZona } from '../../comun/hoy';
import { CuentaVencible, tagVencible, verificarAltaSinVencidos } from '../../core/adeudo-vencido';
import { AltaDelTicket, ServicioDeAlta, verificarAltasConServicio, verificarDescuentoSobreServicio } from '../../core/tag-nuevo-un-mes';
import { cubiertoPorCasa, ModalidadCobro, verificarCuotaInicial } from '../../core/casa';
import { ErrorNegocio } from '../../core/errores';
import { estadoCobranza, suspension } from '../../core/estado-cobranza';
import { Mes, normalizarMes, periodoDe, siguienteMes } from '../../core/meses';
import { entregaDe, type EntregaTipo, leyendaEntrega } from '../../core/entrega';
import { sinCobroDeTipo } from '../../core/precios';
import { aplicaConMetodo, mesesDeRegalo, piezasDeRegalo } from '../../core/promos';
import { estadoConReanudacion, reanudadoVigente, reanudaAlCobrar, type ReanudaAlCobrar, suspendidoVigente, suspensionConReanudacion } from '../../core/suspendido';
import { proponerAnualidad, proponerCobro, proponerCuotaCasa } from '../../core/propuesta';
import { puede, puedeSolicitar } from '../../core/matriz';
import { aplicarSaldo, exigirMetodo, type MetodoDevolucion } from '../../core/saldo-anulacion';
import { BorradorTicket, calcularTicket, ContextoCobro, CuotaCasa, DescuentoLibre, Extra, inicioAnualidad, RenglonCobro, TagCobro, TicketCalculado, verificarCobrable } from '../../core/ticket';
import type { Metodo, TipoTitular } from '../../core/tipos';
import { type Autor, ContextoSolicitud } from '../../db/contexto-solicitud';
import { CONFIG } from '../../db/db.module';
import { CicloEscolar, DescuentoDetalle, DevolucionTicket, Privada, Solicitud, SolicitudFactura, Tag, Ticket, TicketRenglon, Titular, Unidad } from '../../db/entidades';
import { bloquearNumeros, cambiarNumero, entregarNumero, soltarAsignacion } from '../../db/inventario';
import { BitacoraService } from '../bitacora/bitacora.service';
import { calendarioDe } from '../calendario/calendario';
import { exigirEfectivoEnCaja } from '../cierres/efectivo';
import { candadoCierreCompartido, candadoSalidaEfectivo, exigirCajaAbierta } from '../gastos/cierre-del-dia';
import { TarifasService } from '../catalogos/catalogos.service';
import { metodosMesRegalo, metodosPortaTagGratis } from '../promos/promos.service';
import { autoaprueba, registrarAprobacionAutomatica, resueltaAlNacer } from '../solicitudes/autoaprobacion';
import { TitularesService } from '../titulares/titulares.service';
import { bloquearCasa, espejarCasa, modalidadBloqueada, TagCubierto, tagsCubiertos, vistaTagsCubiertos } from '../unidades/casa';
import type { CrearTitularDto } from '../titulares/titulares.dto';
import { mesLargo } from './pdf/ticket-imprimible';
import type {
  AvisoPropuestaDto, BorradorACobrar, CasaResultadoDto, CrearTicketDto, PropuestaDto, ReanudaDto, TagResultadoDto, TicketCreadoDto, VistaPreviaDto,
} from './cobro.dto';
import { AnulacionTickets } from './anulacion';
import { anulacionesPendientes } from './anulacion-pendiente';
import { devolucionesDe, plazoParaSustituir, saldoDe } from './anulado';
import { tagsReutilizables } from './tags-reutilizables';
import { TicketsService } from './tickets.service';
import { bloquearCuentas } from '../../db/acceso-residente';
import { normalizarCelular } from '../../core/contacto';

const NO_ENCONTRADO = () => new ErrorApi(404, 'NO_ENCONTRADO', 'No se encontró lo que buscas.');
const invalido = (campo: string, mensaje: string) =>
  new ErrorApi(400, 'VALIDACION', 'Hay datos inválidos en la solicitud.', { campos: [{ campo, codigo: 'invalido', mensaje }] });
const primerDia = (m: Mes): string => `${m}-01`;

/**
 * Lo que se cobra: el DTO de la caja (3 métodos) o, desde la pasarela (spec 020 F2), el borrador congelado de un pago en línea con
 * método `en_linea` y (spec 025) su cargo por servicio, que va aparte del total.
 */
export type TicketACrear = Omit<CrearTicketDto, 'metodo'> & { metodo: Metodo; cargoServicioCentavos?: number };

/**
 * Spec 020 F2: `en_linea` es del sistema y solo del sistema (también lo exige `tickets_en_linea_ck`). El sistema cobra solo el borrador
 * congelado: sin alta, extras, descuento, ajuste ni ticket sustituido (spec 040), que son decisiones de una persona en la caja (el descuento además pide quien lo
 * solicite).
 */
function verificarAutorDelMetodo(d: TicketACrear, autor: Autor): void {
  if (autor.usuarioId !== null) {
    if (d.metodo === 'en_linea') throw invalido('metodo', 'La caja no puede cobrar en línea.');
    // Spec 025: el cargo por servicio solo lo lleva un pago en línea (también lo exige `tickets_cargo_servicio_ck`).
    if (d.cargoServicioCentavos) throw new Error('La caja no cobra el cargo por servicio en línea.');
    return;
  }
  if (d.metodo !== 'en_linea' || d.alta || d.extras || d.descuento || d.ajuste || d.sustituyeTicketId || d.anulaTicketId || d.renglones.some((r) => r.reanudar) || d.cuotaCasa?.reanudar) {
    throw new Error('El sistema solo cobra en línea el borrador congelado, sin alta, extras, descuento, ajuste, sustitución ni reanudar (el pago en línea nunca reactiva).');
  }
}

/** Un ticket con la misma llave de idempotencia ya existe (lo creó una petición hermana que terminó mientras esta esperaba los candados). */
class TicketYaCreado extends Error {
  constructor(readonly ticketId: string) {
    super('Ya existe un ticket con esa llave de idempotencia.');
  }
}

/**
 * Spec 036 (T1): al CREAR un ticket en la caja, el cliente dice a partir de qué mes cobra (`desde`) en cada mensualidad, anualidad y
 * cuota de la casa, para que el servidor lo compare con el mes que toca ya con los candados tomados (`verificarMesQueToca`). Sin él, una
 * caja con la pantalla vieja cobraría los meses siguientes con el mismo total. 422 `DESDE_REQUERIDO` después de buscar la llave de idempotencia (un reintento cuyo ticket sí se creó recibe ese ticket) y antes de tomar candados; no escribe.
 * Excepción: el TAG nuevo del alta (renglón con `tagIndiceAlta`) nace dentro de esta transacción y no tiene pagado hasta que otra caja
 * haya podido cobrar; su `desde` es opcional (por omisión, el periodo en curso) y, si viene, también se compara. La vista previa y el
 * ciclo escolar (lo protege `VIGENCIA_INVALIDA`) no lo exigen. El pago en línea no pasa por aquí (el sistema congela su borrador).
 */
function exigirDesde(d: TicketACrear): void {
  const campos: CampoInvalido[] = [];
  for (const [i, r] of d.renglones.entries()) {
    if ((r.esquema === 'mensual' || r.esquema === 'anual') && r.tagId !== undefined && !r.desde) {
      campos.push({ campo: `renglones.${i}.desde`, codigo: 'requerido', mensaje: 'Falta el mes desde el que se cobra.' });
    }
  }
  if (d.cuotaCasa && !d.cuotaCasa.desde) campos.push({ campo: 'cuotaCasa.desde', codigo: 'requerido', mensaje: 'Falta el mes desde el que se cobra.' });
  if (campos.length > 0) throw new ErrorApi(422, 'DESDE_REQUERIDO', 'Recarga la página para cobrar.', { campos });
}

/**
 * Spec 036 (T1): el `desde` que mandó la caja contra el mes que toca (con los candados tomados y la fila releída). Cualquier diferencia,
 * atrasado (otra caja ya cobró ese mes) o adelantado, es 409 `MESES_CAMBIARON` y no queda ticket: en la caja ya no sale `MES_YA_PAGADO`
 * por `desde` (sigue saliendo del núcleo en el pago en línea).
 */
function verificarMesQueToca(esperado: Mes, recibido: string, quien: Record<string, unknown>): void {
  if (normalizarMes(recibido) === esperado) return;
  throw new ErrorApi(409, 'MESES_CAMBIARON', 'Los meses por cobrar cambiaron. Este cobro no se hizo.', {
    detalles: { ...quien, esperado, recibido },
  });
}

const NUMERO_TAG = /^\d{8}$/;
const conNumero = (n: string | undefined): boolean => NUMERO_TAG.test(n ?? '');

/** Spec 036: un TAG o una casa que el ticket reactiva (`id` es el tagId o el unidadId; `etiqueta`, el número o la clave). */
interface Reanudacion {
  id: string;
  etiqueta: string;
  motivo: string;
  reanuda: ReanudaAlCobrar;
}

const reanudaDto = (x: Reanudacion | null | undefined): ReanudaDto | null => (x ? { desde: x.reanuda.desde, pagadoHasta: x.reanuda.pagadoHasta, adeudoPrevio: x.reanuda.adeudoPrevio } : null);
const ES_SERVICIO = (t: string): boolean => t === 'mensual' || t === 'anual' || t === 'ciclo';

interface Reposicion {
  anterior: Tag;
  numeroNuevo: string;
}

interface Resuelto {
  titularId: string | null;
  borrador: BorradorTicket;
  ctx: ContextoCobro;
  tarifaId: string;
  tags: Map<string, { numero: string | null; tag: TagCobro }>;
  reposiciones: Reposicion[];
  /** Solo en el modo real: ids de los TAGs creados en el alta, en orden. */
  altaIds: string[];
  /** Solo en la vista previa: algún TAG nuevo o reposición todavía no tiene número válido. */
  sinNumero: boolean;
  /** Spec 008: la casa del titular en una privada por casa (bloqueada con sus TAGs cubiertos); nula en por TAG. */
  casa: { unidad: Unidad; tags: TagCubierto[] } | null;
  /** Spec 019: periodo de reanudación de cada TAG existente (`tags.reanudado_periodo`), para el estado actual con la capa de reanudación. */
  reanudados: Map<string, string | null>;
  /** Spec 026: TAGs nuevos que da de alta el ticket a un titular existente (0 en el alta de un titular nuevo). */
  altasDeExistente: number;
  /** Spec 026: lo que cobra el titular (sus TAGs cobrables y su casa) con su estado de hoy; solo si hay altas de un titular existente. */
  vencibles: CuentaVencible[];
  /** Spec 032: el TAG de cada posición de `alta.tags` (sin número válido en la vista previa: `null`), con su referencia en `tags`. */
  altas: { ref: string; indice: number; numero: string | null }[];
  /** Spec 036: los TAGs suspendidos que el ticket reactiva; sus renglones se calculan con el pagado hasta recalculado. */
  reanudaciones: Reanudacion[];
  /** Spec 036: la casa suspendida que la cuota reactiva. */
  reanudaCasa: Reanudacion | null;
  /** Spec 036: H, el periodo en curso. */
  periodo: Mes;
  /** Spec 040: el ticket anulado al que sustituye este; nulo en un cobro normal. */
  sustituido: Ticket | null;
  /** Spec 043: lo que quedó sin devolver de `sustituido` y hasta cuándo se puede usar; nulo sin él. */
  saldo: { centavos: number; venceEn: Date | null } | null;
  /** Spec 042: el titular no paga mensualidad: su tipo, que se congela en el ticket. */
  entrega: EntregaTipo | null;
  /** Spec 044: los datos con que se pide la factura; nulos si no la pide. */
  factura: DatosFiscalesCompletos | null;
  /** Spec 044: la copia que se guarda en el ticket para la API anterior: `factura` o, en un proveedor sin factura, el RFC y la razón social que imprime. */
  fiscales: DatosFiscalesCompletos | Pick<DatosFiscalesCompletos, 'rfc' | 'razonSocial'> | null;
  /** SCRUM-85: la versión que liga el ticket: con factura o de un proveedor, que imprime su RFC. Nula en la vista previa de un alta: aún no existe. */
  datosFiscalesId: string | null;
}

/** Spec 052: lo que pide «Anular y cobrar de nuevo»: el ticket que se anula, su titular, los TAGs del borrador y el borrador como cobro que lo sustituye. */
interface AnulaYCobra<D> {
  ticketId: string;
  titularId: string | undefined;
  tagIds: string[];
  motivo: string | null;
  borrador: D;
}

/** Cobro: propuesta, vista previa y ticket (REQ-16 a REQ-22, REQ-54 a REQ-63, REQ-96 a REQ-98, D-1, D-2, D-8). */
@Injectable()
export class CobroService {
  constructor(
    private readonly contexto: ContextoSolicitud,
    private readonly bitacora: BitacoraService,
    private readonly titulares: TitularesService,
    private readonly tarifas: TarifasService,
    private readonly tickets: TicketsService,
    @Inject(CONFIG) private readonly config: Config,
    private readonly anulacion: AnulacionTickets,
  ) {}

  private get m() {
    return this.contexto.manager();
  }
  private get privadaId(): string {
    return this.contexto.privadaActiva();
  }
  /**
   * Spec 020: el contexto de sistema (el adeudo del residente) es READ ONLY y Postgres rechaza ahí `FOR SHARE` y `FOR UPDATE`; solo arma
   * la vista previa, que no escribe, así que lee sin bloquear. El panel bloquea igual que siempre.
   */
  private get bloquea(): boolean {
    return !this.contexto.esSistema();
  }

  private async privada(): Promise<Privada> {
    return this.m.findOneByOrFail(Privada, { id: this.privadaId });
  }

  private async contextoCobro(): Promise<{ ctx: ContextoCobro; tarifaId: string; modalidad: ModalidadCobro }> {
    const [p, tarifa] = await Promise.all([this.privada(), this.tarifas.vigente()]);
    const hoy = hoyEnZona(p.zonaHoraria, this.config.keyloopHoy);
    return {
      tarifaId: tarifa.id,
      modalidad: p.modalidadCobro as ModalidadCobro,
      ctx: {
        tarifa: { ...tarifa },
        hoy,
        mesesGracia: p.mesesGracia,
        diasAviso: p.diasAviso,
        // Spec 020 F2: `en_linea` nunca está en la configuración de la privada (`METODOS_CAJA`); fuera del panel (la pasarela y la
        // vista previa de su borrador) se admite además de los activos. En el panel, el DTO y `crear` ya lo rechazan.
        metodosActivos: this.contexto.sesionOpcional() ? (p.metodosPagoActivos as Metodo[]) : [...(p.metodosPagoActivos as Metodo[]), 'en_linea'],
        topeVigenciaEscolarMeses: p.topeVigenciaEscolarMeses,
        diaInicio: p.diaInicioPeriodo,
        diasParaPagar: p.diasParaPagar,
        calendario: await calendarioDe(this.m, p.id),
        // Spec 024: manda la fecha del cobro (hoy en la zona de la privada) y el método del ticket (el núcleo cruza los dos). Si cambia
        // entre la vista previa y el ticket (o el ticket llega con otro método), 409 TOTAL_CAMBIO.
        mesRegalo: await metodosMesRegalo(this.m, p.id, hoy),
        // Spec 033: lo mismo con el porta TAG gratis. Si se apaga entre la vista previa y el ticket, el total sube: 409 TOTAL_CAMBIO.
        portaTagGratis: await metodosPortaTagGratis(this.m, p.id, hoy),
      },
    };
  }

  /** Si el núcleo cobraría este TAG (no cubierto por casa, activo y con cobro); si no, él lo reporta con su código. */
  private cobrable(tag: TagCobro): boolean {
    try {
      verificarCobrable(tag);
      return true;
    } catch {
      return false;
    }
  }

  private cobro(t: Tag, tipo: TipoTitular, cubierto = false): TagCobro {
    return { tagId: t.id, titularId: t.titularId, tipoTitular: tipo, pagadoHasta: t.pagadoHasta, sinCobro: t.sinCobro, estadoAdmin: t.estadoAdmin as TagCobro['estadoAdmin'], ...(cubierto ? { cubiertoPorCasa: true } : {}) };
  }

  /** P-1: si la cuota de la casa cubre el TAG (la casa es la del titular). */
  private cubierto(modalidad: ModalidadCobro, t: Pick<Tag, 'sinCobro' | 'estadoAdmin'>, titular: Pick<Titular, 'tipo' | 'estado' | 'unidadId'>): boolean {
    return cubiertoPorCasa(modalidad, { tipoTitular: titular.tipo as TipoTitular, titularActivo: titular.estado === 'activo', unidadId: titular.unidadId, sinCobro: t.sinCobro, estadoAdmin: t.estadoAdmin as TagCobro['estadoAdmin'] });
  }

  // --- propuesta (D-2, D-8, REQ-60, REQ-96) ---

  async propuesta(titularId: string, reanudar: { reanudarTagId?: string; reanudarCasa?: boolean } = {}, anulaTicketId?: string): Promise<PropuestaDto> {
    // Spec 052: la propuesta de «Anular y cobrar de nuevo», como si ese ticket ya estuviera anulado; nada queda escrito.
    if (anulaTicketId) {
      return this.comoAnulado(anulaTicketId, titularId, async (t) => ({
        ...(await this.propuesta(titularId, reanudar)), tagsReutilizables: await tagsReutilizables(this.m, this.privadaId, t.id, t.titularId),
      }));
    }
    if (reanudar.reanudarTagId && reanudar.reanudarCasa) throw invalido('reanudarCasa', 'Indica solo uno: reanudarTagId o reanudarCasa.');
    const titular = await this.m.findOneBy(Titular, { id: titularId, privadaId: this.privadaId });
    if (!titular) throw NO_ENCONTRADO();
    const { ctx, modalidad } = await this.contextoCobro();
    const tags = await this.m.find(Tag, { where: { titularId, asignacionActual: true }, order: { numero: 'ASC' } });
    const ciclos = await this.m.find(CicloEscolar, { where: { privadaId: this.privadaId, retiradoEn: IsNull() } });
    const tipo = titular.tipo as TipoTitular;
    const mesHoy = periodoDe(ctx.hoy, ctx.diaInicio);
    // Spec 008 (R-5): en cobro por casa, los TAGs que cubre la casa no se proponen por TAG; se propone la cuota de la casa.
    const cubiertos = new Set(tags.filter((t) => this.cubierto(modalidad, t, titular)).map((t) => t.id));
    // Spec 036: el TAG que se reactiva al cobrar (aún suspendido y cobrable). Si ya no lo está, el parámetro se ignora.
    if (reanudar.reanudarTagId && !tags.some((t) => t.id === reanudar.reanudarTagId)) throw NO_ENCONTRADO();
    // Spec 036 (M1): si el mes en curso ya está pagado (`pagadoAlReanudar`), se reactiva sin cobrar desde la ficha: aquí se ignora, como si no estuviera suspendido.
    const aReanudar = tags.find((t) => t.id === reanudar.reanudarTagId && t.suspendidoDesde !== null && !cubiertos.has(t.id) && this.cobrable(this.cobro(t, tipo))
      && !reanudaAlCobrar(t.pagadoHasta, t.suspendidoDesde, mesHoy, tipo).sinCobro);
    const reanudaTag = aReanudar ? reanudaAlCobrar(aReanudar.pagadoHasta, aReanudar.suspendidoDesde as string, mesHoy, tipo) : null;
    const unidad = modalidad === 'por_unidad' && titular.unidadId && tipo === 'residente' && titular.estado === 'activo'
      ? await this.m.findOneBy(Unidad, { id: titular.unidadId, privadaId: this.privadaId })
      : null;
    const reanudaCasaCalculo = reanudar.reanudarCasa && unidad?.suspendidaDesde ? reanudaAlCobrar(unidad.pagadoHasta, unidad.suspendidaDesde, mesHoy, 'residente') : null;
    const reanudaCasa = reanudaCasaCalculo && !reanudaCasaCalculo.sinCobro ? reanudaCasaCalculo : null;
    // Spec 019: un TAG suspendido (o cubierto por una casa suspendida, que se le espeja) no se propone; el que se reactiva sí, y no repite su aviso.
    const suspendidos = new Set(
      tags.filter((t) => t.estadoAdmin === 'activo' && suspendidoVigente(t.suspendidoDesde, ctx.hoy, ctx.diaInicio) && t.id !== aReanudar?.id && !(reanudaCasa && cubiertos.has(t.id))).map((t) => t.id),
    );
    const paraPropuesta = (t: Tag) => ({ ...this.cobro(t, tipo), numero: t.numero, ...(t.id === aReanudar?.id && reanudaTag ? { pagadoHasta: reanudaTag.pagadoHastaRecalculado } : {}) });
    // Spec 043: lo que toca un ticket con una anulación por autorizar no se propone, y se dice por qué.
    const porAutorizar = await anulacionesPendientes(this.m, this.privadaId, tags.map((t) => t.id), unidad?.id ?? null);
    const anulacionDe = (tagId: string) => porAutorizar.find((x) => x.tagId === tagId);
    const casaPorAutorizar = unidad ? porAutorizar.find((x) => x.unidadId === unidad.id) : undefined;
    const contextoProp = { hoy: ctx.hoy, mesesGracia: ctx.mesesGracia, diasAviso: ctx.diasAviso, ciclos, topeVigenciaEscolarMeses: ctx.topeVigenciaEscolarMeses, diaInicio: ctx.diaInicio, diasParaPagar: ctx.diasParaPagar, calendario: ctx.calendario };
    let items = proponerCobro(tags.filter((t) => !cubiertos.has(t.id) && !suspendidos.has(t.id) && !anulacionDe(t.id)).map(paraPropuesta), contextoProp);
    if (reanudaTag || reanudaCasa) {
      // Spec 036: lo que se reactiva más solo lo que el titular debe (sin el "todos si nadie debe" de la propuesta normal).
      const debe = (e: string) => e === 'MOROSO' || e === 'SUSPENDER' || e === 'SIN_PAGO';
      items = items.filter((i) => i.tagId === aReanudar?.id || debe(i.estado));
      if (aReanudar && !anulacionDe(aReanudar.id) && !items.some((i) => i.tagId === aReanudar.id)) {
        items = [...items, ...proponerCobro([paraPropuesta(aReanudar)], contextoProp)].sort((a, b) => a.numero.localeCompare(b.numero));
      }
    }
    const avisos: AvisoPropuestaDto[] = tags.flatMap((t) => {
      const motivo = t.estadoAdmin === 'cancelado' ? 'CANCELADO' : t.estadoAdmin === 'pendiente_activar' ? 'PENDIENTE_ACTIVAR' : suspendidos.has(t.id) ? 'SUSPENDIDO'
        : t.sinCobro || tipo === 'visita_programada' ? 'SIN_COBRO' : cubiertos.has(t.id) ? 'CUBIERTO_POR_CASA' : anulacionDe(t.id) ? 'ANULACION_PENDIENTE' : null;
      const x = motivo === 'ANULACION_PENDIENTE' ? anulacionDe(t.id) : undefined;
      return motivo ? [{ tagId: t.id, numero: t.numero, motivo, ...(x ? { anulacion: { solicitudId: x.solicitudId, ticketId: x.ticketId, folio: x.folio } } : {}) }] : [];
    });
    const casaSuspendida = !!unidad && suspendidoVigente(unidad.suspendidaDesde, ctx.hoy, ctx.diaInicio);
    const pagadoCasa = reanudaCasa ? reanudaCasa.pagadoHastaRecalculado : unidad?.pagadoHasta ?? null;
    const cuota = unidad && !casaPorAutorizar && (reanudaCasa || !casaSuspendida) ? proponerCuotaCasa(pagadoCasa, ctx) : null;
    return {
      titularId,
      nombre: titular.nombre,
      avisos,
      ...(unidad && casaPorAutorizar
        ? { casaPorAutorizar: { unidadId: unidad.id, clave: unidad.clave, solicitudId: casaPorAutorizar.solicitudId, ticketId: casaPorAutorizar.ticketId, folio: casaPorAutorizar.folio } }
        : {}),
      ...(unidad && cuota
        ? {
            cuotaCasa: {
              unidadId: unidad.id, clave: unidad.clave, pagadoHasta: pagadoCasa ? normalizarMes(pagadoCasa) : null,
              estadoActual: reanudaCasa ? cuota.estado : estadoConReanudacion(cuota.estado, reanudadoVigente(unidad.reanudadaPeriodo, unidad.pagadoHasta, ctx.hoy, ctx.diaInicio)),
              suspensionActual: reanudaCasa
                ? suspension({ pagadoHasta: pagadoCasa, sinCobro: false, hoy: ctx.hoy, mesesGracia: ctx.mesesGracia, diasAviso: ctx.diasAviso, diaInicio: ctx.diaInicio, diasParaPagar: ctx.diasParaPagar, calendario: ctx.calendario })
                : suspensionConReanudacion(
                  suspension({ pagadoHasta: unidad.pagadoHasta, sinCobro: false, hoy: ctx.hoy, mesesGracia: ctx.mesesGracia, diasAviso: ctx.diasAviso, diaInicio: ctx.diaInicio, diasParaPagar: ctx.diasParaPagar, calendario: ctx.calendario }),
                  reanudadoVigente(unidad.reanudadaPeriodo, unidad.pagadoHasta, ctx.hoy, ctx.diaInicio),
                ),
              desdeMes: cuota.desde, meses: cuota.meses, precioUnitarioCentavos: ctx.tarifa.mensualUnidad ?? 0,
              tagsCubiertos: await vistaTagsCubiertos(this.m, this.privadaId, unidad.id),
              reanuda: reanudaCasa ? { desde: reanudaCasa.desde, pagadoHasta: reanudaCasa.pagadoHasta, adeudoPrevio: reanudaCasa.adeudoPrevio } : null,
            },
          }
        : {}),
      renglones: items.map((i) => {
        const tag = tags.find((t) => t.id === i.tagId) as Tag;
        const esReanudado = tag.id === aReanudar?.id && reanudaTag !== null;
        const base = esReanudado ? { ...this.cobro(tag, tipo), pagadoHasta: (reanudaTag as NonNullable<typeof reanudaTag>).pagadoHastaRecalculado } : this.cobro(tag, tipo);
        const a = tipo === 'residente' ? proponerAnualidad(base, ctx.hoy, ctx.diaInicio) : null;
        // Spec 019: un TAG recién reanudado (pasado el corte) no sale como SUSPENDER. Spec 036: el que se reactiva al cobrar se calcula como si no estuviera suspendido.
        const reanudado = !esReanudado && reanudadoVigente(tag.reanudadoPeriodo, tag.pagadoHasta, ctx.hoy, ctx.diaInicio);
        return {
          tagId: i.tagId, numero: i.numero, estadoActual: estadoConReanudacion(i.estado, reanudado),
          suspensionActual: suspensionConReanudacion(
            suspension({ pagadoHasta: base.pagadoHasta, sinCobro: false, hoy: ctx.hoy, mesesGracia: ctx.mesesGracia, diasAviso: ctx.diasAviso, diaInicio: ctx.diaInicio, diasParaPagar: ctx.diasParaPagar, calendario: ctx.calendario }),
            reanudado,
          ),
          esquema: i.esquema, desdeMes: i.desde, meses: i.meses,
          vigenteHastaSugerida: i.vigenteHastaSugerida, rango: i.rango, anualidad: a ? { vencidas: a.vencidas, desde: a.anual.desde, hasta: a.anual.hasta } : null,
          reanuda: esReanudado ? { desde: (reanudaTag as NonNullable<typeof reanudaTag>).desde, pagadoHasta: (reanudaTag as NonNullable<typeof reanudaTag>).pagadoHasta, adeudoPrevio: (reanudaTag as NonNullable<typeof reanudaTag>).adeudoPrevio } : null,
        };
      }),
    };
  }

  // --- borrador -> núcleo ---

  /**
   * Bloquea las filas de los TAGs del borrador (REQ-61: dos cajas no cobran el mismo mes) y, si se le da (spec 026: alta de TAG a un
   * titular existente), todos los TAGs del titular, para que su adeudo no cambie (anulación, suspensión) entre la revisión y el
   * ticket. Una sola sentencia ordenada por id.
   */
  private async bloquear(ids: string[], titularId: string | null = null): Promise<void> {
    if ((ids.length === 0 && titularId === null) || !this.bloquea) return;
    const q = this.m.createQueryBuilder(Tag, 't').setLock('pessimistic_write');
    const filtro = [...(ids.length ? ['t.id IN (:...ids)'] : []), ...(titularId ? ['t.titularId = :titular'] : [])].join(' OR ');
    await q.where(`(${filtro}) AND t.privadaId = :p`, { ids, titular: titularId, p: this.privadaId }).orderBy('t.id').getMany();
  }

  /** Spec 020: la casa y sus TAGs cubiertos como los deja `bloquearCasa(..., 'escribir')`, pero sin bloquear (contexto de sistema). */
  private async casaSinBloquear(unidadId: string): Promise<{ unidad: Unidad; tags: TagCubierto[] } | null> {
    const unidad = await this.m.findOneBy(Unidad, { id: unidadId, privadaId: this.privadaId });
    return unidad ? { unidad, tags: await tagsCubiertos(this.m, this.privadaId, [unidadId]) } : null;
  }

  /**
   * Spec 040 (parte B): el ticket al que sustituye este cobro es de la privada, del mismo titular, está anulado y no tiene sustituto. No lo
   * bloquea: `anulado` es un estado final, y tomar el ticket después de los TAGs invertiría el orden de `AnulacionTickets.bloquear` (ticket y
   * luego TAGs; 40P01). Dos cajas a la vez las separa `tickets_sustituye_uq` al insertar.
   */
  private async verificarSustitucion(id: string, d: BorradorACobrar, llave: string | undefined): Promise<{ ticket: Ticket; saldo: NonNullable<Resuelto['saldo']> }> {
    if (d.alta?.titular) throw invalido('sustituyeTicketId', 'Un titular nuevo no tiene un ticket anulado que sustituir.');
    const t = await this.m.findOneBy(Ticket, { id, privadaId: this.privadaId });
    if (!t) throw NO_ENCONTRADO();
    if (t.titularId !== d.titularId) {
      throw new ErrorApi(422, 'TITULARES_DISTINTOS', `El ticket ${t.folio} es de otro titular.`, { detalles: { folio: t.folio, titularId: t.titularId } });
    }
    if (t.estado !== 'anulado') {
      throw new ErrorApi(422, 'TICKET_NO_SUSTITUIBLE', `El ticket ${t.folio} no está anulado: solo se sustituye un ticket anulado.`, { detalles: { folio: t.folio, estado: t.estado } });
    }
    const sustituto = await this.m.findOneBy(Ticket, { sustituyeTicketId: id, privadaId: this.privadaId });
    // El reintento de la misma petición que terminó entre la búsqueda de la llave y esta: es su ticket, no un conflicto.
    if (sustituto && llave && sustituto.idempotencyKey === llave) throw new TicketYaCreado(sustituto.id);
    if (sustituto) {
      throw new ErrorApi(409, 'TICKET_YA_SUSTITUIDO', `El ticket ${t.folio} ya lo sustituyó el ticket ${sustituto.folio}.`, { detalles: { sustituidoPor: await this.tickets.ligado(sustituto) } });
    }
    const plazo = await plazoParaSustituir(this.m, t);
    if (plazo.vencido) {
      throw new ErrorApi(422, 'SUSTITUCION_FUERA_DE_PLAZO', `El ticket ${t.folio} ya no se puede cobrar de nuevo: el plazo terminó.`, { detalles: { folio: t.folio, hasta: (plazo.hasta as Date).toISOString() } });
    }
    // Spec 043: lo no devuelto solo se usa aquí. No cambia después: una devolución no se edita y el sobrante solo lo escribe este cobro.
    return { ticket: t, saldo: { centavos: saldoDe(t, await devolucionesDe(this.m, t.id)), venceEn: plazo.hasta } };
  }

  /**
   * Spec 043: en la caja no se cobra ni se repone un TAG (ni se cobra la casa) cuyo ticket tiene una anulación por autorizar. Con los candados
   * puestos: pedir la anulación toma los mismos. El sistema no pasa por aquí: la propuesta ya deja fuera esos TAGs, y un pago en línea que ya
   * estaba abierto se confirma como siempre (su ticket se anula antes que el otro y Openpay lo devuelve).
   */
  private async sinAnulacionPendiente(d: BorradorACobrar, casaId: string | null): Promise<void> {
    if (!this.contexto.sesionOpcional()) return;
    const ids = [...d.renglones.map((r) => r.tagId), ...(d.extras?.reposicion ?? []).map((r) => r.tagAnteriorId)].filter((x): x is string => !!x);
    const [x] = await anulacionesPendientes(this.m, this.privadaId, [...new Set(ids)], d.cuotaCasa ? casaId : null);
    if (!x) return;
    const deTag = x.tagId ? await this.m.findOneByOrFail(Tag, { id: x.tagId }) : null;
    const clave = x.unidadId ? (await this.m.findOneByOrFail(Unidad, { id: x.unidadId })).clave : null;
    throw new ErrorApi(409, 'ANULACION_PENDIENTE', `El ticket ${x.folio} tiene una anulación por autorizar. ${deTag ? `El TAG ${deTag.numero}` : `La casa ${clave}`} no se puede cobrar hasta que se resuelva.`, {
      detalles: { solicitudId: x.solicitudId, ticketId: x.ticketId, folio: x.folio, ...(deTag ? { tagId: deTag.id, numero: deTag.numero } : { unidadId: x.unidadId, clave }) },
    });
  }

  private async resolver(d: BorradorACobrar, real: boolean, llave?: string, llaveTitular: string | null = null): Promise<Resuelto> {
    // Spec 036 (T1): solo el ticket de la caja compara `desde` (el borrador congelado del pago en línea y la vista previa no).
    const caja = real && d.metodo !== 'en_linea';
    if (d.requiereFactura && d.metodo === 'en_linea') throw new ErrorApi(422, 'FACTURA_NO_DISPONIBLE', 'Un pago en línea no pide factura.');
    if (d.descuento && !puedeSolicitar('descuento.libre', this.contexto.sesion().rol)) {
      throw new ErrorApi(403, 'SIN_PERMISO', 'No tienes permiso para esta acción.');
    }
    if ((d.titularId ? 1 : 0) + (d.alta?.titular ? 1 : 0) !== 1) throw invalido('titularId', 'Indica el titular existente o `alta.titular`, no los dos ni ninguno.');
    this.validarReanudar(d);
    const { ctx, tarifaId, modalidad } = await this.contextoCobro();
    const mesHoy = periodoDe(ctx.hoy, ctx.diaInicio);
    const alta = d.alta ?? { tags: [], vehiculos: [] };
    const reposDto = d.extras?.reposicion ?? [];

    // Spec 033 (D-1): un porta TAG de TAG nuevo por cada TAG que da de alta el ticket, no más; una reposición no es un alta. Decide el
    // servidor, con la promo o sin ella: el campo no abre un porta TAG sin cobro a quien no vende TAGs nuevos.
    if ((d.extras?.portaTagNuevo ?? 0) > alta.tags.length) {
      throw new ErrorApi(400, 'VALIDACION', 'Hay datos inválidos en la solicitud.', {
        campos: [{ campo: 'extras.portaTagNuevo', codigo: 'invalido', mensaje: 'Hay más porta tag de TAG nuevo que TAGs nuevos en el ticket.' }],
      });
    }
    // Un número no se repite entre los TAGs nuevos y las reposiciones del mismo ticket, ni un TAG se repone dos veces.
    // En la vista previa, un número vacío o inválido es "todavía sin número": no se compara.
    const numerosDelTicket = new Set(alta.tags.map((x) => x.numero).filter((n) => real || conNumero(n)));
    const repuestos = new Set<string>();
    reposDto.forEach((r, i) => {
      if ((real || conNumero(r.numeroNuevo)) && numerosDelTicket.has(r.numeroNuevo)) {
        throw new ErrorApi(400, 'VALIDACION', 'Hay datos inválidos en la solicitud.', { campos: [{ campo: `extras.reposicion.${i}.numeroNuevo`, codigo: 'duplicado', mensaje: 'Este número ya está en este ticket' }] });
      }
      if (real || conNumero(r.numeroNuevo)) numerosDelTicket.add(r.numeroNuevo);
      if (repuestos.has(r.tagAnteriorId)) {
        throw new ErrorApi(400, 'VALIDACION', 'Hay datos inválidos en la solicitud.', { campos: [{ campo: `extras.reposicion.${i}.tagAnteriorId`, codigo: 'duplicado', mensaje: 'Este TAG ya se repone en este ticket' }] });
      }
      repuestos.add(r.tagAnteriorId);
    });

    // 1. Filas que se bloquean, antes de leerlas. Spec 008 (F-3): la privada FOR SHARE va primero; con ella se relee la modalidad y
    // nadie la cambia hasta el fin de la transacción (el cambio de modalidad toma la privada FOR NO KEY UPDATE antes que las casas).
    if ((this.bloquea ? await modalidadBloqueada(this.m, this.privadaId) : modalidad) !== modalidad) {
      throw new ErrorApi(409, 'MODALIDAD_CAMBIO', 'La modalidad de cobro de la privada cambió mientras se armaba el ticket; vuelve a armarlo.');
    }
    // Después el titular (FOR SHARE; su tipo decide `sin_cobro` y un cambio de tipo
    // lo bloquea FOR UPDATE antes que a sus TAGs), luego los TAGs del borrador. Mismo orden que la conversión: sin deadlock.
    const consultaTitular = this.m.createQueryBuilder(Titular, 't').where('t.id = :id AND t.privadaId = :p', { id: d.titularId, p: this.privadaId });
    const existente = d.titularId ? await (this.bloquea ? consultaTitular.setLock('pessimistic_read') : consultaTitular).getOne() : null;
    if (d.titularId && !existente) throw NO_ENCONTRADO();
    // Spec 042: a quien no paga mensualidad el TAG se le entrega en $0, salvo lo que la caja decida cobrarle. Decide su tipo, ya bloqueado.
    const entrega = d.metodo === 'en_linea' ? null : entregaDe((existente?.tipo ?? d.alta?.titular?.tipo) as TipoTitular, ctx.tarifa);
    // REQ-24: cada TAG nuevo que se cobra lleva su número. A un titular existente se le cobran tantos como TAGs agregue;
    // en un alta de titular nuevo (y en una entrega), a lo más los que trae el alta.
    const cobradosNuevos = d.extras?.nuevoTag ?? 0;
    if (d.titularId && !entrega ? cobradosNuevos !== alta.tags.length : cobradosNuevos > alta.tags.length) {
      throw new ErrorApi(400, 'TAG_NUEVO_SIN_NUMERO', 'Cada TAG nuevo necesita su número.', { campos: [{ campo: 'extras.nuevoTag', codigo: 'requerido', mensaje: 'Cada TAG nuevo necesita su número.' }] });
    }
    // Spec 008 (R-7): en cobro por casa, la casa del titular (FOR NO KEY UPDATE) y sus TAGs cubiertos (ORDER BY id) van entre el titular y
    // los TAGs del borrador. Dos titulares de la misma casa se serializan en la casa: ninguno espeja sobre un pago que no vio.
    const titularCasa = existente ?? { tipo: d.alta?.titular?.tipo ?? '', estado: 'activo', unidadId: d.alta?.titular?.unidadId ?? null };
    const casaId = modalidad === 'por_unidad' && titularCasa.tipo === 'residente' && titularCasa.estado === 'activo' ? titularCasa.unidadId : null;
    const casa = casaId ? await (this.bloquea ? bloquearCasa(this.m, this.privadaId, casaId, 'escribir') : this.casaSinBloquear(casaId)) : null;
    // Spec 026: con altas a un titular existente se bloquean también todos sus TAGs (su adeudo decide si procede el alta).
    const altasDeExistente = d.titularId ? alta.tags.length : 0;
    // Spec 041: con la liga, también los TAGs cancelados del titular que tienen hoy los números del ticket (los que quizá se reutilicen).
    const porReutilizar = d.sustituyeTicketId && d.titularId && numerosDelTicket.size > 0
      ? await this.m.find(Tag, { where: { privadaId: this.privadaId, titularId: d.titularId, numero: In([...numerosDelTicket]), estadoAdmin: 'cancelado', asignacionActual: true }, select: { id: true } })
      : [];
    await this.bloquear(
      [...new Set([...d.renglones.map((r) => r.tagId), ...reposDto.map((r) => r.tagAnteriorId), ...porReutilizar.map((t) => t.id)].filter((x): x is string => !!x))],
      altasDeExistente > 0 ? (d.titularId as string) : null,
    );
    // Spec 041: el inventario, al final y todos los números del ticket juntos (TAGs nuevos y reposiciones): dos cajas con los mismos en otro orden
    // no se cruzan.
    if (real) await bloquearNumeros(this.m, this.privadaId, [...numerosDelTicket]);
    // Spec 036 (T1): el reintento de una petición cuya respuesta se perdió puede llegar mientras la original aún tenía los candados. Con
    // ellos ya tomados se busca otra vez la llave: si la original terminó, se devuelve su ticket (no un 409 porque los meses ya cambiaron).
    if (llave) {
      const previo = await this.m.findOneBy(Ticket, { privadaId: this.privadaId, idempotencyKey: llave });
      if (previo) throw new TicketYaCreado(previo.id);
    }
    const sustitucion = d.sustituyeTicketId ? await this.verificarSustitucion(d.sustituyeTicketId, d, llave) : null;
    const sustituido = sustitucion?.ticket ?? null;
    await this.sinAnulacionPendiente(d, casaId);
    // Spec 041 (I1): los números del ticket que canceló la anulación del sustituido (o de su cadena) se usan otra vez. Al cobrar, la fila vieja
    // deja de ser la asignación actual antes de insertar la nueva; la vista previa no escribe y solo no los cuenta como duplicados.
    const otraVez = sustituido ? (await tagsReutilizables(this.m, this.privadaId, sustituido.id, sustituido.titularId)).filter((t) => numerosDelTicket.has(t.numero)) : [];
    const reutiliza = new Set(otraVez.map((t) => t.tagId));
    if (real) {
      for (const t of otraVez) {
        const usuarioId = this.contexto.sesion().usuarioId;
        await soltarAsignacion(this.m, t.tagId, usuarioId);
        await cambiarNumero(this.m, this.privadaId, t.numero, 'libre', null, usuarioId);
        await this.bitacora.registrar({ entidad: 'tag', entidadId: t.tagId, privadaId: this.privadaId, accion: 'soltar_numero', despues: { numero: t.numero, causa: 'cobro' } });
      }
    }

    // A un especial solo le entregan un TAG sin cobro supervisor y administrador (`titular.altaSinCobro`), nuevo o de reposición; un cajero puede hacer
    // la reposición si la cobra. La vista previa lo dice antes de llegar al ticket (el alta real lo revisa al crear el TAG).
    if (entrega && ((!real && alta.tags.length > 0) || reposDto.some((x) => !x.cobrar))) await this.titulares.verificarPuedeDarDeAlta(entrega);

    // 2. Titular y TAGs nuevos (REQ-54): se crean en esta transacción; si el ticket falla, no queda nada.
    let titularId: string | null = d.titularId ?? null;
    let tipoTitular: TipoTitular;
    let altaIds: string[] = [];
    if (d.alta?.titular) {
      const nuevo = { ...d.alta.titular, vehiculos: alta.vehiculos ?? [], tags: alta.tags } as CrearTitularDto;
      tipoTitular = nuevo.tipo;
      if (real) {
        const creado = await this.titulares.crearInterno(nuevo, true, llaveTitular);
        titularId = creado.id;
        altaIds = creado.tagIds;
      } else {
        await this.titulares.validarAltaSinEscribir(nuevo, alta.vehiculos ?? [], alta.tags, undefined, false);
      }
    } else {
      const t = existente as Titular;
      if (t.estado !== 'activo') throw new ErrorApi(422, 'TITULAR_EN_BAJA', 'El titular está dado de baja.');
      tipoTitular = t.tipo as TipoTitular;
      if (alta.tags.length > 0 || (alta.vehiculos ?? []).length > 0) {
        if (real) altaIds = await this.titulares.agregarTagsInterno(titularId as string, alta.vehiculos ?? [], alta.tags);
        else await this.titulares.validarAltaSinEscribir(null, alta.vehiculos ?? [], alta.tags, titularId as string, false, reutiliza);
      }
    }

    // Spec 044: los datos fiscales de este momento (el titular ya está bloqueado). Con factura, completos o 422 antes de tomar folio; un proveedor los
    // lleva en su ticket aunque no la pida (su RFC se imprime), así que también se ligan. Al cobrar se leen los guardados, ya limpios, también los
    // del titular que acaba de dar de alta este ticket; en la vista previa del alta no hay titular y solo sirven para calcular.
    const guardados = d.requiereFactura || tipoTitular === 'proveedor' ? titularId ? await this.titulares.fiscalesDe(titularId) : d.alta?.titular?.datosFiscales : null;
    const factura = d.requiereFactura ? datosParaFacturar(tipoTitular, guardados, ctx.tarifa.ivaBp) : null;
    const fiscales = factura ?? (guardados ? { rfc: guardados.rfc, razonSocial: guardados.razonSocial } : null);
    const datosFiscalesId = guardados && 'id' in guardados ? guardados.id : null;

    // 3. TAGs que intervienen: los existentes (de cualquier titular, para que D-8 los rechace) y los del alta.
    const tags = new Map<string, { numero: string | null; tag: TagCobro }>();
    const idsExistentes = [...new Set([...d.renglones.map((r) => r.tagId), ...reposDto.map((r) => r.tagAnteriorId)].filter((x): x is string => !!x))];
    const existentes = idsExistentes.length ? await this.m.find(Tag, { where: { id: In(idsExistentes), privadaId: this.privadaId } }) : [];
    if (existentes.length !== idsExistentes.length) throw NO_ENCONTRADO();
    const titularesDe = existentes.length ? await this.m.find(Titular, { where: { id: In([...new Set(existentes.map((t) => t.titularId))]) } }) : [];
    for (const t of existentes) {
      const dueno = titularesDe.find((x) => x.id === t.titularId) as Titular;
      tags.set(t.id, { numero: t.numero, tag: this.cobro(t, dueno.tipo as TipoTitular, this.cubierto(modalidad, t, dueno)) });
    }
    const tarifa = ctx.tarifa;
    const altaTags = real
      ? await this.m.find(Tag, { where: { id: In(altaIds.length ? altaIds : ['00000000-0000-0000-0000-000000000000']) } })
      : [];
    const refAlta = (i: number): string => (real ? altaIds[i] : `alta:${i}`);
    alta.tags.forEach((x, i) => {
      if (real) {
        const t = altaTags.find((y) => y.id === altaIds[i]) as Tag;
        tags.set(t.id, { numero: t.numero, tag: this.cobro(t, tipoTitular, this.cubierto(modalidad, t, titularCasa)) });
      } else {
        const sinCobro = sinCobroDeTipo(tipoTitular, tarifa);
        const cubierto = this.cubierto(modalidad, { sinCobro, estadoAdmin: 'activo' }, titularCasa);
        tags.set(refAlta(i), { numero: conNumero(x.numero) ? x.numero : null, tag: { tagId: refAlta(i), titularId: titularId ?? 'alta', tipoTitular, pagadoHasta: null, sinCobro, estadoAdmin: 'activo', ...(cubierto ? { cubiertoPorCasa: true } : {}) } });
      }
    });

    // 3a. Spec 036: los TAGs suspendidos que este ticket reactiva se calculan con el pagado hasta recalculado (`pagadoHastaAlReanudar`), leído con
    // los candados puestos. Si otra caja ya lo reactivó, 409 `YA_REANUDADO` (antes que cualquier otro error). Un TAG que el núcleo no cobra
    // (cancelado, cubierto por su casa, sin cobro) conserva su código de siempre.
    const reanudaciones = new Map<string, Reanudacion>();
    for (const r of d.renglones) {
      if (!r.reanudar || !r.tagId || reanudaciones.has(r.tagId)) continue;
      const t = existentes.find((x) => x.id === r.tagId) as Tag;
      const entrada = tags.get(t.id) as { numero: string | null; tag: TagCobro };
      if (!this.cobrable(entrada.tag)) continue;
      if (!t.suspendidoDesde) throw new ErrorApi(409, 'YA_REANUDADO', `El TAG ${t.numero} ya se había reactivado. Este cobro no se hizo.`, { detalles: { tagId: t.id, numero: t.numero } });
      const reanuda = reanudaAlCobrar(t.pagadoHasta, t.suspendidoDesde, mesHoy, tipoTitular);
      // Spec 036 (M1): el mes en curso ya está pagado: se reactiva sin cobrar desde su ficha, no con un ticket.
      if (reanuda.sinCobro) {
        throw new ErrorApi(422, 'REANUDAR_SIN_COBRAR', `El TAG ${t.numero} ya tiene pagado ${mesLargo(reanuda.pagadoHastaRecalculado)}: reanúdalo desde su ficha, sin cobrar.`, { detalles: { tagId: t.id, numero: t.numero, pagadoHasta: reanuda.pagadoHastaRecalculado } });
      }
      tags.set(t.id, { ...entrada, tag: { ...entrada.tag, pagadoHasta: reanuda.pagadoHastaRecalculado } });
      reanudaciones.set(t.id, { id: t.id, etiqueta: t.numero, motivo: (r.reanudar.motivo ?? '').trim(), reanuda });
    }

    // 3b. Spec 019: un TAG suspendido no se cobra ni se repone hasta reanudarlo (422 `TAG_SUSPENDIDO`; si lo cubre su casa,
    // `CASA_SUSPENDIDA`). No se reanuda solo.
    const suspendido = (tagId: string | null | undefined): void => {
      const t = tagId ? existentes.find((x) => x.id === tagId) : undefined;
      if (!t || !suspendidoVigente(t.suspendidoDesde, ctx.hoy, ctx.diaInicio)) return;
      if (tags.get(t.id)?.tag.cubiertoPorCasa) throw new ErrorApi(422, 'CASA_SUSPENDIDA', 'La casa está suspendida: reanúdala antes de cobrar.', { detalles: { tagId: t.id } });
      throw new ErrorApi(422, 'TAG_SUSPENDIDO', `El TAG ${t.numero} está suspendido: reanúdalo antes de cobrarlo.`, { detalles: { tagId: t.id } });
    };
    for (const r of d.renglones) if (!(r.tagId && reanudaciones.has(r.tagId))) suspendido(r.tagId);
    for (const r of reposDto) suspendido(r.tagAnteriorId);
    if (d.cuotaCasa && !d.cuotaCasa.reanudar && casa && suspendidoVigente(casa.unidad.suspendidaDesde, ctx.hoy, ctx.diaInicio)) {
      throw new ErrorApi(422, 'CASA_SUSPENDIDA', 'La casa está suspendida: reanúdala antes de cobrar.', { detalles: { unidadId: casa.unidad.id } });
    }

    // 4. Renglones.
    const renglones: RenglonCobro[] = d.renglones.map((r, i) => {
      const ref = r.tagId ?? (r.tagIndiceAlta !== undefined ? refAlta(r.tagIndiceAlta) : null);
      const entrada = ref ? tags.get(ref) : undefined;
      if (!entrada) throw invalido(`renglones.${i}.tagId`, 'Indica un TAG existente (`tagId`) o uno del alta (`tagIndiceAlta`).');
      const tag = entrada.tag;
      // Spec 036 (T1): en la caja, `desde` se compara con el mes que toca (no se congela: la anualidad conserva la revisión de meses
      // vencidos). Un TAG que no se puede cobrar lo reporta el núcleo con su código, no este.
      if (caja && r.esquema !== 'ciclo' && r.desde !== undefined && this.cobrable(tag)) {
        const sigue = tag.pagadoHasta ? siguienteMes(normalizarMes(tag.pagadoHasta)) : mesHoy;
        verificarMesQueToca(r.esquema === 'anual' ? inicioAnualidad(tag.pagadoHasta, ctx.hoy, ctx.diaInicio) : sigue, r.desde, r.tagId ? { tagId: r.tagId } : { tagIndiceAlta: r.tagIndiceAlta });
      }
      // Spec 025, T-2 (B1): el inicio congelado de la anualidad solo lo trae el borrador de un pago en línea; la caja no lo fija.
      if (r.esquema === 'anual') return d.metodo === 'en_linea' && r.desde ? { esquema: 'anual', tag, desde: r.desde } : { esquema: 'anual', tag };
      if (r.esquema === 'ciclo') return { esquema: 'ciclo', tag, vigenteHasta: r.vigenteHasta ?? '', cicloId: r.cicloId };
      if (!r.meses) throw invalido(`renglones.${i}.meses`, 'Indica cuántos meses se pagan.');
      const desde = r.desde ?? (tag.pagadoHasta ? siguienteMes(normalizarMes(tag.pagadoHasta)) : mesHoy);
      return { esquema: 'mensual', tag, desde, meses: r.meses };
    });

    // 4b. Spec 008 (R-4): la cuota de la casa, consecutiva a lo pagado por la casa; P-6: una casa sin pagos no compra TAGs sin cuota.
    let cuota: CuotaCasa | undefined;
    let reanudaCasa: Reanudacion | null = null;
    if (d.cuotaCasa) {
      if (!casa) throw new ErrorApi(422, 'CUOTA_CASA_NO_APLICA', 'La cuota de la casa solo se cobra a un residente con casa en una privada que cobra por casa.');
      // Spec 036: la casa suspendida que la cuota reactiva se calcula con su pagado hasta recalculado (YA_REANUDADO si otra caja ya la reactivó).
      if (d.cuotaCasa.reanudar) {
        if (!casa.unidad.suspendidaDesde) throw new ErrorApi(409, 'YA_REANUDADO', `La casa ${casa.unidad.clave} ya se había reactivado. Este cobro no se hizo.`, { detalles: { unidadId: casa.unidad.id, clave: casa.unidad.clave } });
        const reanuda = reanudaAlCobrar(casa.unidad.pagadoHasta, casa.unidad.suspendidaDesde, mesHoy, 'residente');
        if (reanuda.sinCobro) {
          throw new ErrorApi(422, 'REANUDAR_SIN_COBRAR', `La casa ${casa.unidad.clave} ya tiene pagado ${mesLargo(reanuda.pagadoHastaRecalculado)}: reanúdala desde su ficha, sin cobrar.`, { detalles: { unidadId: casa.unidad.id, clave: casa.unidad.clave, pagadoHasta: reanuda.pagadoHastaRecalculado } });
        }
        reanudaCasa = { id: casa.unidad.id, etiqueta: casa.unidad.clave, motivo: d.cuotaCasa.reanudar.motivo.trim(), reanuda };
      }
      const p = reanudaCasa ? reanudaCasa.reanuda.pagadoHastaRecalculado : casa.unidad.pagadoHasta;
      if (caja && d.cuotaCasa.desde !== undefined) verificarMesQueToca(p ? siguienteMes(normalizarMes(p)) : mesHoy, d.cuotaCasa.desde, { unidadId: casa.unidad.id });
      cuota = { casa: { unidadId: casa.unidad.id, pagadoHasta: p }, desde: d.cuotaCasa.desde ?? (p ? siguienteMes(normalizarMes(p)) : mesHoy), meses: d.cuotaCasa.meses };
    }
    if (casa) verificarCuotaInicial(cuota?.casa.pagadoHasta ?? casa.unidad.pagadoHasta, alta.tags.length, cuota?.meses ?? 0, casa.unidad.id);

    // 5. Extras, reposiciones, descuento libre y ajuste.
    const extras: Extra[] = [];
    if (cobradosNuevos > 0) extras.push({ tipo: 'nuevo_tag', cantidad: cobradosNuevos });
    if (entrega && alta.tags.length > cobradosNuevos) extras.push({ tipo: 'nuevo_tag', cantidad: alta.tags.length - cobradosNuevos, sinCobro: true });
    const reposiciones: Reposicion[] = [];
    for (const [i, r] of reposDto.entries()) {
      const anterior = existentes.find((t) => t.id === r.tagAnteriorId) as Tag;
      if (real && !conNumero(r.numeroNuevo)) throw invalido(`extras.reposicion.${i}.numeroNuevo`, 'El TAG debe tener exactamente 8 dígitos.');
      if (anterior.estadoAdmin === 'cancelado' || anterior.estadoAdmin === 'pendiente_activar') {
        throw new ErrorApi(422, 'TAG_NO_COBRABLE', 'Un TAG cancelado o pendiente de activar no se repone.', { detalles: { tagId: anterior.id } });
      }
      if (anterior.titularId !== (titularId ?? anterior.titularId)) throw new ErrorApi(422, 'TITULARES_DISTINTOS', 'Un ticket es de un solo titular.');
      reposiciones.push({ anterior, numeroNuevo: r.numeroNuevo });
      extras.push({ tipo: 'reposicion', cantidad: 1, tagId: anterior.id, ...(entrega && !r.cobrar ? { sinCobro: true } : {}) }); // spec 042: sustituye al AC-81 de la 003
    }
    if (reposiciones.length > 0) await this.titulares.verificarNumeros(reposiciones.map((x) => x.numeroNuevo).filter((n) => real || conNumero(n)), reutiliza);
    // Spec 033: los dos van como extras `porta_tag`; el núcleo decide con la promo vigente cuál sale en $0 y cuál se cobra.
    if (d.extras?.portaTagNuevo) extras.push({ tipo: 'porta_tag', cantidad: d.extras.portaTagNuevo, deTagNuevo: true });
    if (d.extras?.portaTag) extras.push({ tipo: 'porta_tag', cantidad: d.extras.portaTag });

    const descuento = this.descuentoLibre(d, refAlta, alta.tags.length);

    const borrador: BorradorTicket = {
      renglones,
      ...(cuota ? { cuota } : {}),
      extras,
      metodo: d.metodo,
      descuento,
      ...(entrega ? { entrega: true } : {}),
      ...(factura ? { requiereFactura: true } : {}),
      ajuste: d.ajuste && d.ajuste.montoCentavos > 0 ? { centavos: d.ajuste.montoCentavos, motivo: d.ajuste.motivo } : undefined,
    };
    const sinNumero = !real && (alta.tags.some((x) => !conNumero(x.numero)) || reposiciones.some((x) => !conNumero(x.numeroNuevo)));
    // Spec 036: el TAG que el ticket reactiva se mide como si no estuviera suspendido (sin `reanudado_periodo` heredado).
    const reanudados = new Map(existentes.map((t) => [t.id, reanudaciones.has(t.id) ? null : t.reanudadoPeriodo]));
    // Spec 042: a quien no paga mensualidad no se le detiene por meses vencidos de cuando sí pagaba.
    const vencibles = altasDeExistente > 0 && !entrega ? await this.vencibles(existente as Titular, modalidad, casa, ctx, new Set(altaIds)) : [];
    const altas = alta.tags.map((x, i) => ({ ref: refAlta(i), indice: i, numero: conNumero(x.numero) ? x.numero : null }));
    return { titularId, borrador, ctx, tarifaId, tags, reposiciones, altaIds, sinNumero, casa, reanudados, altasDeExistente, vencibles, altas, reanudaciones: [...reanudaciones.values()], reanudaCasa, periodo: mesHoy, sustituido, saldo: sustitucion?.saldo ?? null, entrega, factura, fiscales, datosFiscalesId };
  }

  /**
   * Spec 036: lo que se puede revisar sin tocar la base: `reanudar` solo en un TAG existente (no en uno del alta), nunca en el pago en línea,
   * con motivo (422 `MOTIVO_REQUERIDO`) y con el permiso `tag.reanudar` (403).
   */
  private validarReanudar(d: BorradorACobrar): void {
    const pedidos = [...d.renglones.map((r, i) => ({ campo: `renglones.${i}.reanudar`, r: r.reanudar, nuevo: r.tagId === undefined })), ...(d.cuotaCasa?.reanudar ? [{ campo: 'cuotaCasa.reanudar', r: d.cuotaCasa.reanudar, nuevo: false }] : [])].filter((x) => x.r);
    if (pedidos.length === 0) return;
    for (const x of pedidos) {
      if (d.metodo === 'en_linea') throw invalido(x.campo, 'El pago en línea no reactiva.');
      if (x.nuevo) throw invalido(x.campo, 'Solo se reactiva un TAG que ya existe.');
    }
    if (pedidos.some((x) => !(x.r as { motivo?: string }).motivo?.trim())) throw new ErrorApi(422, 'MOTIVO_REQUERIDO', 'Reanudar necesita un motivo.');
    if (!puede('tag.reanudar', this.contexto.sesion().rol)) throw new ErrorApi(403, 'SIN_PERMISO', 'No tienes permiso para esta acción.');
  }

  /**
   * Spec 036 (REANUDAR_EN_CERO): un descuento que deja en $0 el mes (o el ciclo, o la cuota) que reactiva sería reactivar gratis. Se
   * mide antes de que el núcleo aplique el descuento (si no, `DESCUENTO_EXCEDE` lo taparía): por TAG, descuento ≥ su servicio; del total,
   * descuento ≥ todo el servicio. `maximoCentavos` es ese servicio − 1.
   */
  private verificarReanudarEnCero(r: Resuelto): void {
    const x = r.borrador.descuento;
    if (!x || (r.reanudaciones.length === 0 && !r.reanudaCasa)) return;
    const sin = this.calcular(r, { ...r.borrador, descuento: undefined });
    const servicioDe = (f: (l: TicketCalculado['renglones'][number]) => boolean): number => sin.renglones.filter(f).reduce((a, l) => a + l.importeCentavos, 0);
    const servicioTotal = servicioDe((l) => ES_SERVICIO(l.tipo) || l.tipo === 'cuota_unidad');
    const enCero = (nombre: string, quien: { tagId: string } | { unidadId: string }, servicio: number): never => {
      throw new ErrorApi(422, 'REANUDAR_EN_CERO', `El descuento deja en $0.00 ${nombre} y así no se puede reactivar. Baja el descuento.`, { detalles: { ...quien, maximoCentavos: Math.max(0, servicio - 1) } });
    };
    // Descuento del total: se come todo el servicio del ticket; se nombra el primero que se reactiva. Por TAG: el de ese TAG.
    if (x.alcance === 'total' && servicioTotal > 0 && x.centavos >= servicioTotal) {
      const q = r.reanudaciones[0];
      if (q) enCero(`${sin.renglones.some((l) => l.tagId === q.id && l.tipo === 'ciclo') ? 'el ciclo' : 'el mes'} del TAG ${q.etiqueta}`, { tagId: q.id }, servicioTotal);
      const c = r.reanudaCasa as Reanudacion;
      enCero(`la cuota de la casa ${c.etiqueta}`, { unidadId: c.id }, servicioTotal);
    }
    if (x.alcance === 'tags') {
      for (const q of r.reanudaciones) {
        const servicio = servicioDe((l) => l.tagId === q.id && ES_SERVICIO(l.tipo));
        const descuento = x.porTag.filter((t) => t.tagId === q.id).reduce((a, t) => a + t.centavos, 0);
        if (servicio > 0 && descuento >= servicio) enCero(`${sin.renglones.some((l) => l.tagId === q.id && l.tipo === 'ciclo') ? 'el ciclo' : 'el mes'} del TAG ${q.etiqueta}`, { tagId: q.id }, servicio);
      }
    }
  }

  /**
   * Spec 036: las columnas del renglón que guardan lo que el cobro reactivó (`suspendido_desde_anterior`, `pagado_hasta_suspendido`; las lee la
   * anulación). Van en el primer renglón de servicio del TAG, o en la cuota de la casa.
   */
  private columnasReanudo(l: TicketCalculado['renglones'][number], r: Resuelto, calc: TicketCalculado): { suspendidoDesdeAnterior?: string; pagadoHastaSuspendido?: string | null } {
    const q = l.tipo === 'cuota_unidad' ? r.reanudaCasa : l.tagId && ES_SERVICIO(l.tipo) ? r.reanudaciones.find((x) => x.id === l.tagId) : undefined;
    if (!q) return {};
    if (l.tipo !== 'cuota_unidad' && calc.renglones.find((x) => x.tagId === l.tagId && ES_SERVICIO(x.tipo)) !== l) return {};
    return { suspendidoDesdeAnterior: primerDia(q.reanuda.desde), pagadoHastaSuspendido: q.reanuda.pagadoHasta ? primerDia(q.reanuda.pagadoHasta) : null };
  }

  /** Spec 036 (REANUDAR_SIN_MES): reactivar exige que el ticket pague hasta el periodo en curso (no sirve un pago parcial del adeudo). */
  private verificarReanudarConMes(calc: TicketCalculado, r: Resuelto): void {
    for (const q of r.reanudaciones) {
      const t = calc.tags.find((x) => x.tagId === q.id);
      if (!t || t.pagadoHastaNuevo < r.periodo) {
        throw new ErrorApi(422, 'REANUDAR_SIN_MES', `Para reactivar el TAG ${q.etiqueta}, el ticket tiene que pagar hasta ${mesLargo(r.periodo)}.`, { detalles: { tagId: q.id, periodo: r.periodo } });
      }
    }
    if (r.reanudaCasa && !(calc.casa && calc.casa.pagadoHastaNuevo >= r.periodo)) {
      throw new ErrorApi(422, 'REANUDAR_SIN_MES', `Para reactivar la casa ${r.reanudaCasa.etiqueta}, el ticket tiene que pagar hasta ${mesLargo(r.periodo)}.`, { detalles: { unidadId: r.reanudaCasa.id, periodo: r.periodo } });
    }
  }

  /**
   * Spec 026: lo que cobra el titular, con su estado de hoy (con la reanudación, spec 019): sus TAGs activos que pagan por TAG (sin
   * los suspendidos, sin cobro o cubiertos por su casa) y, en cobro por casa, la cuota de su casa si no está suspendida. Los TAGs ya
   * están bloqueados (`bloquear`) y la casa también (`bloquearCasa`). Los TAGs que el ticket acaba de dar de alta no cuentan.
   */
  private async vencibles(titular: Titular, modalidad: ModalidadCobro, casa: Resuelto['casa'], ctx: ContextoCobro, deEsteTicket: Set<string>): Promise<CuentaVencible[]> {
    const tipo = titular.tipo as TipoTitular;
    const entrada = (pagadoHasta: string | null) => ({ pagadoHasta, sinCobro: false, hoy: ctx.hoy, mesesGracia: ctx.mesesGracia, diasAviso: ctx.diasAviso, diaInicio: ctx.diaInicio, diasParaPagar: ctx.diasParaPagar, calendario: ctx.calendario });
    const estado = (pagadoHasta: string | null, reanudado: string | null) =>
      estadoConReanudacion(estadoCobranza(entrada(pagadoHasta)), reanudadoVigente(reanudado, pagadoHasta, ctx.hoy, ctx.diaInicio));
    const cuentas: CuentaVencible[] = [];
    if (tipo !== 'visita_programada') {
      const tags = await this.m.find(Tag, { where: { titularId: titular.id, privadaId: this.privadaId }, order: { id: 'ASC' } });
      for (const t of tags) {
        if (deEsteTicket.has(t.id)) continue;
        const suspendido = suspendidoVigente(t.suspendidoDesde, ctx.hoy, ctx.diaInicio);
        if (!tagVencible({ estadoAdmin: t.estadoAdmin as TagCobro['estadoAdmin'], sinCobro: t.sinCobro, suspendido, cubiertoPorCasa: this.cubierto(modalidad, t, titular) })) continue;
        cuentas.push({ tipo: 'tag', id: t.id, etiqueta: t.numero, pagadoHasta: t.pagadoHasta, estado: estado(t.pagadoHasta, t.reanudadoPeriodo) });
      }
    }
    if (casa && !suspendidoVigente(casa.unidad.suspendidaDesde, ctx.hoy, ctx.diaInicio)) {
      const u = casa.unidad;
      cuentas.push({ tipo: 'casa', id: u.id, etiqueta: u.clave, pagadoHasta: u.pagadoHasta, estado: estado(u.pagadoHasta, u.reanudadaPeriodo) });
    }
    return cuentas;
  }

  /** Spec 026 (R1): con altas de TAG, el ticket paga todo lo vencido del titular; si no, 422 `ADEUDO_VENCIDO`. También en la vista previa. */
  private candadoVencidos(calc: TicketCalculado, r: Resuelto): void {
    const cuentas = r.vencibles.map((c): CuentaVencible => {
      const pagado = c.tipo === 'tag' ? calc.tags.find((t) => t.tagId === c.id) : calc.casa?.unidadId === c.id ? calc.casa : undefined;
      return pagado ? { ...c, trasCobro: { pagadoHasta: pagado.pagadoHastaNuevo, estado: pagado.estadoNuevo } } : c;
    });
    verificarAltaSinVencidos(r.altasDeExistente, cuentas, { hoy: r.ctx.hoy, mesesGracia: r.ctx.mesesGracia, diasAviso: r.ctx.diasAviso, diaInicio: r.ctx.diaInicio, diasParaPagar: r.ctx.diasParaPagar, calendario: r.ctx.calendario });
  }

  /**
   * Spec 032 (R1): cada TAG que da de alta el ticket (a un titular existente o dentro del alta de un titular nuevo) lleva al menos un
   * mes de servicio suyo (mensualidad, anualidad o ciclo); si no, 422 `TAG_NUEVO_SIN_MES`. Lee los renglones ya calculados. La
   * reposición no es un alta y no pasa por aquí. También en la vista previa; va después del candado de la 026. R5: el descuento libre
   * tampoco deja en $0 ese servicio (`DESCUENTO_TAG_NUEVO_EN_CERO`).
   */
  private candadoUnMes(calc: TicketCalculado, r: Resuelto): void {
    const altas = r.altas.map((a): AltaDelTicket => {
      const tag = (r.tags.get(a.ref) as { tag: TagCobro }).tag;
      return {
        indice: a.indice,
        numero: a.numero,
        tipoTitular: tag.tipoTitular,
        sinCobro: tag.sinCobro,
        cubiertoPorCasa: tag.cubiertoPorCasa === true,
        conServicio: calc.renglones.some((l) => l.tagId === a.ref && (l.tipo === 'mensual' || l.tipo === 'anual' || l.tipo === 'ciclo')),
      };
    });
    verificarAltasConServicio(altas, r.ctx.tarifa);
    // Spec 032 (R5): el descuento libre no deja en $0 el servicio de un TAG nuevo (mide con los mismos montos del ticket).
    const esServicio = (t: string): boolean => t === 'mensual' || t === 'anual' || t === 'ciclo';
    const d = r.borrador.descuento;
    const servicios = r.altas.map((a): ServicioDeAlta => ({
      indice: a.indice,
      numero: a.numero,
      servicioCentavos: calc.renglones.filter((l) => l.tagId === a.ref && esServicio(l.tipo)).reduce((s, l) => s + l.importeCentavos, 0),
      descuentoCentavos: d?.alcance === 'tags' ? d.porTag.filter((x) => x.tagId === a.ref).reduce((s, x) => s + x.centavos, 0) : 0,
    }));
    const servicioTotal = calc.renglones.filter((l) => esServicio(l.tipo) || l.tipo === 'cuota_unidad').reduce((s, l) => s + l.importeCentavos, 0) + calc.ajusteCentavos;
    verificarDescuentoSobreServicio(servicios, d?.alcance === 'total' ? { descuentoCentavos: calc.descuentoCentavos, servicioTotalCentavos: servicioTotal } : null);
  }

  /** El descuento del borrador para el núcleo (spec 006); los TAGs del alta se refieren por su posición. Los topes los aplica el núcleo. */
  private descuentoLibre(d: BorradorACobrar, refAlta: (i: number) => string, cuantosAlta: number): DescuentoLibre | undefined {
    const x = d.descuento;
    if (!x) return undefined;
    if (x.alcance === 'total') {
      if (x.tags !== undefined) throw invalido('descuento.tags', 'Con alcance "total" no se indican TAGs.');
      return { alcance: 'total', centavos: x.montoCentavos as number, motivo: x.motivo };
    }
    if (x.montoCentavos !== undefined) throw invalido('descuento.montoCentavos', 'Con alcance "tags" el monto va en cada TAG.');
    const porTag = (x.tags ?? []).map((t, i) => {
      const uno = (t.tagId ? 1 : 0) + (t.tagIndiceAlta !== undefined ? 1 : 0) === 1;
      if (!uno || (t.tagIndiceAlta !== undefined && t.tagIndiceAlta >= cuantosAlta)) {
        throw invalido(`descuento.tags.${i}.tagId`, 'Indica un TAG existente (`tagId`) o uno del alta (`tagIndiceAlta`).');
      }
      return { tagId: t.tagId ?? refAlta(t.tagIndiceAlta as number), centavos: t.montoCentavos };
    });
    return { alcance: 'tags', porTag, motivo: x.motivo };
  }

  /** Lo que se guarda en `tickets.descuento_detalle`: el alcance y, por TAG, cuánto se descontó a cada uno. */
  private detalleDescuento(b: BorradorTicket): DescuentoDetalle | null {
    const x = b.descuento;
    if (!x) return null;
    return x.alcance === 'total' ? { alcance: 'total' } : { alcance: 'tags', tags: x.porTag.map((t) => ({ tagId: t.tagId, centavos: t.centavos })) };
  }

  /** Spec 043: el total contra el saldo del anulado al que sustituye: lo que se usa, lo que se cobra y lo que se devuelve. */
  private conSaldo(calc: TicketCalculado, r: Resuelto) {
    const saldo = r.saldo?.centavos ?? 0;
    const { aplicadoCentavos, porCobrarCentavos, porDevolverCentavos } = aplicarSaldo(calc.totalCentavos, saldo);
    return { saldoAFavorCentavos: saldo, saldoAplicadoCentavos: aplicadoCentavos, porCobrarCentavos, porDevolverCentavos };
  }

  private async vista(calc: TicketCalculado, r: Resuelto): Promise<VistaPreviaDto> {
    const numero = (tagId: string | undefined) => (tagId ? r.tags.get(tagId)?.numero ?? null : null);
    const repoNumero = (i: number): string | null => {
      const n = r.reposiciones[calc.renglones.slice(0, i).filter((x) => x.tipo === 'reposicion').length]?.numeroNuevo;
      return n && conNumero(n) ? n : null;
    };
    return {
      renglones: calc.renglones.map((l, i) => ({
        tipo: l.tipo,
        tagId: l.tipo === 'reposicion' ? null : (l.tagId?.startsWith('alta:') ? null : l.tagId ?? null),
        numero: l.tipo === 'reposicion' ? repoNumero(i) : numero(l.tagId),
        sinNumero: l.tipo === 'reposicion' ? repoNumero(i) === null : l.tipo === 'nuevo_tag' ? r.sinNumero : l.tagId?.startsWith('alta:') === true && numero(l.tagId) === null,
        desdeMes: l.desdeMes ?? null,
        hastaMes: l.hastaMes ?? null,
        mesesCubiertos: l.mesesCubiertos ?? null,
        mesesCobrados: l.mesesCobrados ?? null,
        mesesRegalo: mesesDeRegalo(l),
        cantidadRegalo: piezasDeRegalo(l),
        vigenteHasta: l.vigenteHasta ?? null,
        cantidad: l.cantidad,
        precioUnitarioCentavos: l.precioUnitarioCentavos,
        importeCentavos: l.importeCentavos,
        ...(l.tipo === 'cuota_unidad' && r.casa ? { unidadId: r.casa.unidad.id, unidadClave: r.casa.unidad.clave, pagadoHastaAnterior: l.pagadoHastaAnterior } : {}),
      })),
      ...(r.casa ? { casa: await this.casaResultado(calc, r) } : {}),
      tags: calc.tags.map((t): TagResultadoDto => ({
        tagId: t.tagId.startsWith('alta:') ? null : t.tagId,
        numero: numero(t.tagId),
        sinNumero: numero(t.tagId) === null,
        estadoActual: estadoConReanudacion(estadoCobranza(this.entradaEstado(t.pagadoHastaAnterior, r)), this.reanudado(r.reanudados.get(t.tagId) ?? null, t.pagadoHastaAnterior, r)),
        estadoNuevo: t.estadoNuevo,
        suspensionActual: suspensionConReanudacion(suspension(this.entradaEstado(t.pagadoHastaAnterior, r)), this.reanudado(r.reanudados.get(t.tagId) ?? null, t.pagadoHastaAnterior, r)),
        suspensionNueva: suspension(this.entradaEstado(t.pagadoHastaNuevo, r)),
        pagadoHastaAnterior: t.pagadoHastaAnterior,
        pagadoHastaNuevo: t.pagadoHastaNuevo,
        reanuda: reanudaDto(r.reanudaciones.find((x) => x.id === t.tagId)),
      })),
      subtotalCentavos: calc.subtotalCentavos,
      ajusteCentavos: calc.ajusteCentavos,
      descuentoCentavos: calc.descuentoCentavos,
      extrasCentavos: calc.extrasCentavos,
      totalSinIvaCentavos: calc.baseIvaCentavos,
      ivaBp: calc.ivaBp,
      ivaCentavos: calc.ivaCentavos,
      totalCentavos: calc.totalCentavos,
      portaTagGratis: aplicaConMetodo(r.ctx.portaTagGratis, r.borrador.metodo),
      ...(r.entrega ? { entrega: { tipo: r.entrega, leyenda: leyendaEntrega(r.entrega, calc.totalCentavos), deTag: calc.renglones.some((l) => l.tipo === 'nuevo_tag' || l.tipo === 'reposicion') } } : {}),
      ...(r.saldo ? { ...this.conSaldo(calc, r), saldoVenceEn: r.saldo.venceEn?.toISOString() ?? null } : {}),
    };
  }

  /** Entrada de la regla de cobranza con un pagado hasta y el contexto de la privada (los estados del ticket van sin `sinCobro`). */
  private entradaEstado(pagadoHasta: string | null, r: Resuelto) {
    return { pagadoHasta, sinCobro: false, hoy: r.ctx.hoy, mesesGracia: r.ctx.mesesGracia, diasAviso: r.ctx.diasAviso, diaInicio: r.ctx.diaInicio, diasParaPagar: r.ctx.diasParaPagar, calendario: r.ctx.calendario };
  }

  /** Spec 019: la reanudación vigente con el pagado hasta anterior al ticket (capa encima de `estado_cobranza`). */
  private reanudado(reanudadoPeriodo: string | null, pagadoHasta: string | null, r: Resuelto): boolean {
    return reanudadoVigente(reanudadoPeriodo, pagadoHasta, r.ctx.hoy, r.ctx.diaInicio);
  }

  private async casaResultado(calc: TicketCalculado, r: Resuelto): Promise<CasaResultadoDto> {
    const casa = r.casa as NonNullable<Resuelto['casa']>;
    // Spec 036: la casa que la cuota reactiva se muestra con su pagado hasta recalculado, como si no estuviera suspendida.
    const actual = r.reanudaCasa ? r.reanudaCasa.reanuda.pagadoHastaRecalculado : casa.unidad.pagadoHasta ? normalizarMes(casa.unidad.pagadoHasta) : null;
    const reanudada = !r.reanudaCasa && this.reanudado(casa.unidad.reanudadaPeriodo, actual, r);
    const estadoActual = estadoConReanudacion(estadoCobranza(this.entradaEstado(actual, r)), reanudada);
    const nuevo = calc.casa?.pagadoHastaNuevo ?? actual;
    return {
      unidadId: casa.unidad.id, clave: casa.unidad.clave, estadoActual, pagadoHastaAnterior: actual,
      estadoNuevo: calc.casa?.estadoNuevo ?? estadoActual, pagadoHastaNuevo: nuevo,
      suspensionActual: suspensionConReanudacion(suspension(this.entradaEstado(actual, r)), reanudada),
      suspensionNueva: suspension(this.entradaEstado(nuevo, r)),
      reanuda: reanudaDto(r.reanudaCasa),
      tagsCubiertos: await vistaTagsCubiertos(this.m, this.privadaId, casa.unidad.id, casa.tags),
    };
  }

  /**
   * La cuenta del núcleo. Si un error señala un TAG del alta, su referencia interna (`alta:<i>` en la vista previa, o el id
   * recién creado que se revierte con el error) no le sirve al cliente: sale como `detalles.tagIndiceAlta`, igual que en `vista()`.
   */
  private calcular(r: Resuelto, borrador: BorradorTicket = r.borrador): TicketCalculado {
    if (borrador === r.borrador) this.verificarReanudarEnCero(r);
    try {
      return calcularTicket(borrador, r.ctx);
    } catch (e) {
      const tagId = e instanceof ErrorNegocio ? e.detalles?.tagId : undefined;
      if (!(e instanceof ErrorNegocio) || typeof tagId !== 'string') throw e;
      const i = tagId.startsWith('alta:') ? Number(tagId.slice('alta:'.length)) : r.altaIds.indexOf(tagId);
      if (i < 0) throw e;
      const detalles: Record<string, unknown> = { ...e.detalles, tagIndiceAlta: i };
      delete detalles.tagId;
      throw new ErrorNegocio(e.codigo, e.message, detalles);
    }
  }

  /**
   * La cuenta la hace siempre el servidor con el núcleo; no escribe nada. Acepta `en_linea` (spec 020 F2: el Pagar del portal muestra y
   * congela el total con su método); la caja llega aquí con su DTO, que solo admite `METODOS_CAJA`.
   */
  async vistaPrevia(d: BorradorACobrar): Promise<VistaPreviaDto> {
    // Spec 052: «Anular y cobrar de nuevo» se calcula como el cobro que sustituye al ticket ya anulado (sin escribir nada). El saldo se usa en la
    // misma operación: no vence.
    const anula = this.anulaYCobra(d, false);
    if (anula) {
      return this.anulacion.simular(async () => {
        await this.anularParaCobrar(anula);
        return { ...(await this.vistaPrevia(anula.borrador)), saldoVenceEn: null };
      });
    }
    const r = await this.resolver(d, false);
    const calc = this.calcular(r);
    this.verificarReanudarConMes(calc, r);
    this.candadoVencidos(calc, r);
    this.candadoUnMes(calc, r);
    return this.vista(calc, r);
  }

  // --- ticket ---

  /**
   * Crea el ticket. Lo firma `ContextoSolicitud.autor()`: el cajero de la sesión del panel o, en el contexto de escritura del sistema
   * (spec 020 F2), la pasarela, sin cajero y con método `en_linea`. `llaveTitular` (spec 042): la llave de `POST /titulares`, para su alta.
   */
  async crear(d: TicketACrear, llave: string | undefined, llaveTitular: string | null = null): Promise<TicketCreadoDto> {
    if (!llave || llave.length > 100) throw invalido('Idempotency-Key', 'Falta la cabecera Idempotency-Key (hasta 100 caracteres).');
    const autor = this.contexto.autor();
    verificarAutorDelMetodo(d, autor);
    const previo = await this.m.findOneBy(Ticket, { privadaId: this.privadaId, idempotencyKey: llave });
    if (previo) return this.tickets.respuesta(previo.id); // la misma llave devuelve el mismo ticket (AC-UX-6, AC-UX-7), también a una web vieja que reintenta sin `desde`
    if (d.metodo !== 'en_linea') exigirDesde(d);
    // SCRUM-84: con un titular nuevo, el candado `cuenta:` de su celular va antes que cualquier otro. El reintento de la misma llave que esperó
    // aquí encuentra su ticket en `resolver`, antes de revisar si el número está en uso.
    if (d.alta?.titular) await bloquearCuentas(this.m, [normalizarCelular(d.alta.titular.celular)]);
    // El candado COMPARTIDO del cierre va antes de todo bloqueo: en un cobro en efectivo (spec 057: no entra dinero a medio cerrar o corregir) y en el que
    // sustituye a un anulado, que puede devolver lo que sobra (spec 043). Los cobros no se esperan entre sí.
    if ((d.metodo === 'efectivo' && d.totalEsperadoCentavos > 0) || d.sustituyeTicketId || d.anulaTicketId) await candadoCierreCompartido(this.m, this.privadaId);
    // SCRUM-79: si puede salir efectivo (lo que sobra del saldo), se forma con las demás salidas y vuelve a buscar la llave: la petición original pudo
    // terminar mientras esperaba. Los demás cobros no esperan aquí.
    if ((d.sustituyeTicketId || d.anulaTicketId) && d.devolucionMetodo === 'efectivo') {
      await candadoSalidaEfectivo(this.m, this.privadaId);
      const original = await this.m.findOneBy(Ticket, { privadaId: this.privadaId, idempotencyKey: llave });
      if (original) return this.tickets.respuesta(original.id);
    }
    const anula = this.anulaYCobra(d, true);
    if (anula) return this.anularYCobrar(anula, llave, llaveTitular);

    let r: Resuelto;
    try {
      r = await this.resolver(d, true, llave, llaveTitular);
    } catch (e) {
      if (e instanceof TicketYaCreado) return this.tickets.respuesta(e.ticketId);
      throw e;
    }
    const calc = this.calcular(r);
    this.verificarReanudarConMes(calc, r);
    this.candadoVencidos(calc, r);
    this.candadoUnMes(calc, r);
    if (calc.totalCentavos !== d.totalEsperadoCentavos) {
      throw new ErrorApi(409, 'TOTAL_CAMBIO', 'El total cambió mientras se armaba el ticket.', { detalles: { vistaPrevia: (await this.vista(calc, r)) as unknown as Record<string, unknown> } });
    }

    // Spec 043: lo que sobra del saldo se devuelve aquí, sin otra autorización.
    const { saldoAplicadoCentavos, porCobrarCentavos, porDevolverCentavos } = this.conSaldo(calc, r);
    let sobrante: { montoCentavos: number; metodo: MetodoDevolucion } | null = null;
    if (porDevolverCentavos > 0) {
      sobrante = { montoCentavos: porDevolverCentavos, metodo: exigirMetodo(d.devolucionMetodo) };
      await exigirCajaAbierta(this.m, this.privadaId, 'no se puede registrar la devolución');
      if (sobrante.metodo === 'efectivo') await exigirEfectivoEnCaja(this.m, this.privadaId, { montoCentavos: porDevolverCentavos, rol: this.contexto.sesion().rol, tipo: 'devolucion' });
    }

    // Folio consecutivo por privada: el UPDATE bloquea la fila, así que las cajas se serializan y un rollback no deja huecos (AC-13).
    const [[fila]] = await this.m.query(
      "UPDATE series_folio SET siguiente = siguiente + 1 WHERE privada_id = $1 AND serie = 'ticket' RETURNING siguiente - 1 AS folio",
      [this.privadaId],
    );
    const folio = Number(fila.folio);
    const id = randomUUID();
    const base = { empresaId: this.contexto.empresaActiva(), privadaId: this.privadaId, creadoPor: autor.usuarioId };

    const nuevos = r.reposiciones.map((x) => ({ ...x, nuevoId: randomUUID() }));

    try {
      await this.m.insert(Ticket, {
        ...base, id, folio, estado: 'vigente', titularId: r.titularId as string, cajeroId: autor.usuarioId, autorSistema: autor.autorSistema, entregaTipo: r.entrega,
        // En $0 no se pagó con nada: la columna es obligatoria y va en efectivo, sin contar en ningún lado (`CUENTA`).
        metodo: calc.totalCentavos === 0 ? 'efectivo' : d.metodo,
        referencia: d.metodo === 'efectivo' || porCobrarCentavos === 0 ? null : d.referencia ?? null, observaciones: d.observaciones ?? null, requiereFactura: r.factura !== null, datosFiscalesId: r.datosFiscalesId, datosFiscales: r.fiscales && { ...r.fiscales }, tarifaId: r.tarifaId, diaInicioPeriodo: r.ctx.diaInicio,
        ajusteCentavos: calc.ajusteCentavos, ajusteMotivo: d.ajuste?.motivo ?? null,
        // Spec 006: los cobros nuevos ya no usan el catálogo; el descuento libre guarda su justificación y su detalle.
        descuentoId: null, descuentoCentavos: calc.descuentoCentavos, descuentoMotivo: r.borrador.descuento?.motivo?.trim() ?? null, descuentoDetalle: this.detalleDescuento(r.borrador),
        subtotalCentavos: calc.subtotalCentavos, extrasCentavos: calc.extrasCentavos, baseIvaCentavos: calc.baseIvaCentavos, ivaBp: calc.ivaBp,
        ivaCentavos: calc.ivaCentavos, totalCentavos: calc.totalCentavos, cargoServicioCentavos: d.cargoServicioCentavos ?? 0, sustituyeTicketId: r.sustituido?.id ?? null, saldoAplicadoCentavos, idempotencyKey: llave,
      });
    } catch (e) {
      if (e instanceof QueryFailedError && (e.driverError as { code?: string }).code === '23505') {
        // Spec 040: otra caja cobró el sustituto entre la revisión y este INSERT.
        if (r.sustituido && (e.driverError as { constraint?: string }).constraint === 'tickets_sustituye_uq') {
          throw new ErrorApi(409, 'TICKET_YA_SUSTITUIDO', `El ticket ${r.sustituido.folio} ya lo sustituyó otro ticket.`);
        }
        throw new ErrorApi(409, 'SOLICITUD_EN_CURSO', 'Ese ticket ya se está registrando; vuelve a intentar con la misma llave.');
      }
      throw e;
    }

    // Spec 044: la solicitud de factura nace con el ticket, con los mismos importes. SCRUM-85: pendiente, usa los datos vigentes del titular; la copia es para la API anterior.
    if (r.factura) {
      await this.m.insert(SolicitudFactura, { ...base, ticketId: id, datosFiscales: { ...r.factura }, baseCentavos: calc.baseIvaCentavos, ivaCentavos: calc.ivaCentavos, totalCentavos: calc.totalCentavos, estado: 'pendiente' });
    }
    if (sobrante && r.sustituido) {
      await this.m.insert(DevolucionTicket, { ...base, ticketId: r.sustituido.id, tipo: 'sobrante', ticketNuevoId: id, ...sobrante, solicitadoPor: autor.usuarioId as string, autorizoPor: autor.usuarioId as string });
    }

    // 003/REQ-24 y REQ-26: los TAGs que dio de alta el ticket (TAG nuevo y reposición) quedan ligados a él.
    if (r.altaIds.length > 0) await this.m.update(Tag, { id: In(r.altaIds) }, { creadoPorTicketId: id });
    // Reposición (REQ-26): el TAG nuevo queda ACTIVO, con el pagado hasta que tendrá el anterior después de este ticket (sus meses
    // se cobran sobre el anterior), y sin solicitud. El anterior se cancela más abajo.
    for (const n of nuevos) {
      const final = calc.tags.find((t) => t.tagId === n.anterior.id)?.pagadoHastaNuevo;
      await this.m.insert(Tag, {
        ...base, id: n.nuevoId, numero: n.numeroNuevo, titularId: n.anterior.titularId, unidadId: n.anterior.unidadId, vehiculoId: n.anterior.vehiculoId,
        pagadoHasta: final ? primerDia(final) : n.anterior.pagadoHasta, sinCobro: n.anterior.sinCobro, sinCobroDesde: n.anterior.sinCobroDesde, estadoAdmin: 'activo', reponeATagId: n.anterior.id, creadoPorTicketId: id,
      });
      await entregarNumero(this.m, this.privadaId, n.numeroNuevo, autor.usuarioId);
    }

    let rep = 0;
    await this.m.insert(
      TicketRenglon,
      calc.renglones.map((l) => {
        const n = l.tipo === 'reposicion' ? nuevos[rep++] : null;
        return {
          ...base, ticketId: id,
          tagId: n ? n.nuevoId : l.tagId ?? null,
          unidadId: l.unidadId ?? null,
          estadoAdminAnterior: n ? (n.anterior.estadoAdmin as 'activo') : null,
          tipo: l.tipo, desdeMes: l.desdeMes ? primerDia(l.desdeMes) : null, hastaMes: l.hastaMes ? primerDia(l.hastaMes) : null,
          mesesCubiertos: l.mesesCubiertos ?? null, mesesCobrados: l.mesesCobrados ?? null, cicloId: l.cicloId ?? null, vigenteHasta: l.vigenteHasta ?? null,
          cantidad: l.cantidad, precioUnitarioCentavos: l.precioUnitarioCentavos, importeCentavos: l.importeCentavos,
          pagadoHastaAnterior: l.pagadoHastaAnterior ? primerDia(l.pagadoHastaAnterior) : null,
          ...this.columnasReanudo(l, r, calc),
        };
      }),
    );
    // REQ-63 y REQ-98: el pagado hasta (y con él el estado) cambia en el mismo momento.
    for (const t of calc.tags) {
      // Spec 036: el TAG que el ticket reactiva deja de estar suspendido en el mismo UPDATE que paga; su bitácora `reanudar` lleva el motivo, el ticket y lo anterior.
      const q = r.reanudaciones.find((x) => x.id === t.tagId);
      await this.m.update(Tag, { id: t.tagId }, { pagadoHasta: primerDia(t.pagadoHastaNuevo), ...(q ? { suspendidoDesde: null } : {}), actualizadoEn: new Date(), actualizadoPor: autor.usuarioId });
      if (q) {
        await this.bitacora.registrar({
          entidad: 'tag', entidadId: q.id, privadaId: this.privadaId, accion: 'reanudar', motivo: q.motivo,
          antes: { suspendidoDesde: q.reanuda.desde, pagadoHasta: q.reanuda.pagadoHasta },
          despues: { suspendidoDesde: null, pagadoHasta: t.pagadoHastaNuevo, ticketId: id, folio },
        });
      }
    }
    // El anterior queda CANCELADO por reposición (la fecha de baja la pone la base).
    for (const n of nuevos) {
      await this.m.update(Tag, { id: n.anterior.id }, { estadoAdmin: 'cancelado', motivoEstado: 'reposición', actualizadoEn: new Date(), actualizadoPor: autor.usuarioId });
      await this.bitacora.registrar({ entidad: 'tag', entidadId: n.nuevoId, privadaId: this.privadaId, accion: 'crear', despues: { numero: n.numeroNuevo, estadoAdmin: 'activo', reponeA: n.anterior.numero } });
      await this.bitacora.registrar({
        entidad: 'tag', entidadId: n.anterior.id, privadaId: this.privadaId, accion: 'reponer',
        antes: { estadoAdmin: n.anterior.estadoAdmin }, despues: { estadoAdmin: 'cancelado', reemplazadoPor: n.numeroNuevo }, motivo: 'reposición',
      });
    }
    // Spec 008 (R-2): la casa paga y su pagado hasta se espeja en todos sus TAGs cubiertos (también los que este ticket dio de alta o
    // repuso: nacen con lo pagado por la casa, P-7), en esta misma transacción.
    if (r.casa) {
      if (calc.casa) {
        await this.m.update(Unidad, { id: r.casa.unidad.id }, { pagadoHasta: primerDia(calc.casa.pagadoHastaNuevo), ...(r.reanudaCasa ? { suspendidaDesde: null } : {}), actualizadoEn: new Date(), actualizadoPor: autor.usuarioId });
      }
      const espejados = await espejarCasa(this.m, this.privadaId, [r.casa.unidad.id], autor.usuarioId);
      // Spec 036: la casa reactivada y cada TAG cubierto que dejó de estar suspendido llevan su entrada `reanudar`.
      if (r.reanudaCasa && calc.casa) {
        const q = r.reanudaCasa;
        await this.bitacora.registrar({
          entidad: 'unidad', entidadId: q.id, privadaId: this.privadaId, accion: 'reanudar', motivo: q.motivo,
          antes: { suspendidaDesde: q.reanuda.desde, pagadoHasta: q.reanuda.pagadoHasta }, despues: { suspendidaDesde: null, pagadoHasta: calc.casa.pagadoHastaNuevo, ticketId: id, folio },
        });
        for (const c of espejados.filter((x) => x.suspendidoAntes && !x.suspendidoDespues)) {
          await this.bitacora.registrar({
            entidad: 'tag', entidadId: c.tagId, privadaId: this.privadaId, accion: 'reanudar', motivo: q.motivo,
            antes: { suspendidoDesde: c.suspendidoAntes ? normalizarMes(c.suspendidoAntes) : null, pagadoHasta: c.antes ? normalizarMes(c.antes) : null },
            despues: { suspendidoDesde: null, pagadoHasta: c.despues ? normalizarMes(c.despues) : null, unidadId: q.id, clave: q.etiqueta, ticketId: id, folio },
          });
        }
      }
    }
    // Spec 006 (R-4): todo cobro con descuento deja, en la misma transacción, una solicitud `descuento_libre` pendiente que
    // autoriza otra persona; aprobarla o rechazarla no cambia el ticket.
    // Spec 035 (R1): la de un administrador nace aprobada (el ticket no cambia: el descuento ya está cobrado) y solo queda en el Historial.
    if (r.borrador.descuento && autor.usuarioId) {
      const motivo = r.borrador.descuento.motivo?.trim() as string;
      const automatica = autoaprueba(this.contexto.sesion().rol);
      const solicitudId = (await this.m.insert(Solicitud, {
        ...base, tipo: 'descuento_libre', ...(automatica ? resueltaAlNacer(autor.usuarioId) : { estado: 'pendiente' }), ticketId: id, montoCentavos: calc.descuentoCentavos, motivo,
        solicitadaPor: autor.usuarioId, registroDineroPor: autor.usuarioId,
      })).identifiers[0].id as string;
      await this.bitacora.registrar({
        entidad: 'solicitud', entidadId: solicitudId, privadaId: this.privadaId, accion: 'solicitar_descuento',
        despues: { ticketId: id, folio, montoCentavos: calc.descuentoCentavos, ...this.detalleDescuento(r.borrador) }, motivo,
      });
      if (automatica) {
        await registrarAprobacionAutomatica(this.bitacora, {
          solicitudId, privadaId: this.privadaId, usuarioId: autor.usuarioId, motivo, despues: { ticketId: id, montoCentavos: calc.descuentoCentavos },
        });
      }
    }
    await this.bitacora.registrar({
      entidad: 'ticket', entidadId: id, privadaId: this.privadaId, accion: 'crear',
      despues: {
        folio, totalCentavos: calc.totalCentavos, metodo: calc.totalCentavos === 0 ? null : d.metodo, ...(r.entrega ? { entrega: r.entrega } : {}), ...(r.factura ? { requiereFactura: true, ivaCentavos: calc.ivaCentavos } : {}), tags: calc.tags.map((t) => ({ numero: r.tags.get(t.tagId)?.numero, pagadoHasta: t.pagadoHastaNuevo })),
        ...(calc.casa && r.casa ? { casa: { unidadId: calc.casa.unidadId, clave: r.casa.unidad.clave, pagadoHastaAnterior: calc.casa.pagadoHastaAnterior, pagadoHasta: calc.casa.pagadoHastaNuevo } } : {}),
        ...(r.sustituido ? { sustituyeA: { ticketId: r.sustituido.id, folio: r.sustituido.folio, saldoAplicadoCentavos, porCobrarCentavos, ...(sobrante ? { sobrante } : {}) } } : {}),
      },
    });
    return this.tickets.respuesta(id);
  }

  // --- anular y cobrar de nuevo (spec 052) ---

  /**
   * Spec 052: corre `fn` como si el ticket VIGENTE ya estuviera anulado por «Anular y cobrar de nuevo», sin dejar nada escrito
   * (`AnulacionTickets.simular`), con los mismos errores que al cobrar. Para la propuesta y la disponibilidad de un número.
   */
  async comoAnulado<T>(ticketId: string, titularId: string | undefined, fn: (anulado: Ticket) => Promise<T>): Promise<T> {
    return this.anulacion.simular(async () => fn(await this.anularParaCobrar({ ticketId, titularId, tagIds: [], motivo: null })));
  }

  /**
   * Spec 052: lo que pide «Anular y cobrar de nuevo» o nulo en un cobro normal; revisa lo que no necesita la base. El cobro se arma como el que
   * sustituye al ticket (`sustituyeTicketId`), que en ese momento ya está anulado. El motivo solo se exige al crear el ticket.
   */
  private anulaYCobra<D extends BorradorACobrar>(d: D, real: boolean): AnulaYCobra<D> | null {
    if (!d.anulaTicketId) {
      if (d.motivoAnulacion !== undefined) throw invalido('motivoAnulacion', 'El motivo de anulación solo va con anulaTicketId.');
      return null;
    }
    if (d.sustituyeTicketId) throw invalido('anulaTicketId', 'Indica solo uno: anulaTicketId o sustituyeTicketId.');
    if (d.alta?.titular) throw invalido('anulaTicketId', 'Un titular nuevo no tiene un ticket que anular.');
    if (!puede('ticket.anularYCobrar', this.contexto.sesion().rol)) throw new ErrorApi(403, 'SIN_PERMISO', 'No tienes permiso para esta acción.');
    const motivo = d.motivoAnulacion?.trim() || null;
    if (real && !motivo) throw new ErrorApi(422, 'MOTIVO_REQUERIDO', 'Anular y cobrar de nuevo necesita un motivo.');
    const tagIds = [...new Set([...d.renglones.map((r) => r.tagId), ...(d.extras?.reposicion ?? []).map((r) => r.tagAnteriorId)].filter((x): x is string => !!x))];
    const borrador = { ...d, anulaTicketId: undefined, motivoAnulacion: undefined, sustituyeTicketId: d.anulaTicketId };
    return { ticketId: d.anulaTicketId, titularId: d.titularId, tagIds, motivo, borrador };
  }

  /**
   * Spec 052: anula el ticket sin solicitud ni autorización, como primer paso del cobro que lo sustituye y en su misma transacción (si el cobro
   * falla, no se anula nada). Con los candados en el orden de `AnulacionTickets.bloquear` (el `cierre:` ya lo tomó quien llama, si cobra) y las
   * reglas de anular: vigente, 48 horas desde que se emitió (también en línea), sin anulación por autorizar ni reembolso, y lo que pide
   * `calcularRegresos`. No se devuelve nada al anular: todo el total queda de saldo para el cobro, y el pago en línea no vuelve por Openpay.
   * La vista previa, la propuesta y la disponibilidad lo corren dentro de `AnulacionTickets.simular`. Devuelve el ticket ya anulado.
   */
  private async anularParaCobrar(x: { ticketId: string; titularId: string | undefined; tagIds: string[]; motivo: string | null }, llave?: string): Promise<Ticket> {
    if (!puede('ticket.anularYCobrar', this.contexto.sesion().rol)) throw new ErrorApi(403, 'SIN_PERMISO', 'No tienes permiso para esta acción.');
    const previo = await this.m.findOneBy(Ticket, { id: x.ticketId, privadaId: this.privadaId });
    if (!previo) throw NO_ENCONTRADO();
    if (x.titularId && previo.titularId !== x.titularId) {
      throw new ErrorApi(422, 'TITULARES_DISTINTOS', `El ticket ${previo.folio} es de otro titular.`, { detalles: { folio: previo.folio, titularId: previo.titularId } });
    }
    const b = await this.anulacion.bloquear(x.ticketId, async (t) => {
      // Ya no está vigente: otra caja lo anuló y lo cobró de nuevo (o es el reintento de esta misma petición, que ya terminó).
      const sustituto = await this.m.findOneBy(Ticket, { sustituyeTicketId: t.id, privadaId: this.privadaId });
      if (sustituto && llave && sustituto.idempotencyKey === llave) return new TicketYaCreado(sustituto.id);
      if (sustituto) {
        return new ErrorApi(409, 'TICKET_YA_SUSTITUIDO', `El ticket ${t.folio} ya lo sustituyó el ticket ${sustituto.folio}.`, { detalles: { sustituidoPor: await this.tickets.ligado(sustituto) } });
      }
      return new ErrorApi(422, 'TICKET_NO_ANULABLE', 'Solo se anulan tickets vigentes.', { detalles: { estado: t.estado } });
    }, { tagIds: x.tagIds });
    const t = b.ticket;
    await this.anulacion.exigirPlazo(t, true);
    if (await this.m.existsBy(Solicitud, { ticketId: t.id, tipo: 'anulacion', estado: 'pendiente' })) {
      throw new ErrorApi(409, 'SOLICITUD_PENDIENTE', `El ticket ${t.folio} tiene una anulación por autorizar: resuélvela en Solicitudes.`);
    }
    // En línea: el cobro se conserva y la diferencia sale de la caja. Si el pago ya no está aplicado o tuvo un contracargo, ese dinero no está.
    if (t.metodo === 'en_linea') {
      const [retenido]: { tipo: string }[] = b.pago?.estado === 'aplicado'
        ? await this.m.query("SELECT tipo FROM pagos_en_linea_alertas WHERE pago_id = $1 AND tipo IN ('CONTRACARGO', 'REEMBOLSADO_FUERA') LIMIT 1", [b.pago.id])
        : [{ tipo: b.pago?.estado ?? 'sin_pago' }];
      if (retenido) {
        throw new ErrorApi(409, 'PAGO_EN_LINEA_RETENIDO', `El pago en línea del ticket ${t.folio} no está completo (contracargo o devolución): anúlalo con «Anular».`, { detalles: { folio: t.folio, causa: retenido.tipo } });
      }
    }
    const regresos = await this.anulacion.calcularRegresos(t);
    const s = this.contexto.sesion();
    await this.anulacion.aplicar(b, regresos, {
      motivo: x.motivo ?? '', solicitadaPor: s.usuarioId, autorizoPor: null, solicitudId: null, devolucion: null, conservaCobro: t.totalCentavos > 0, sinAutorizacion: true,
    });
    return t;
  }

  /**
   * Spec 052: el `POST /tickets` de «Anular y cobrar de nuevo»: anula (`anularParaCobrar`) y cobra el sustituto con el camino de siempre (`crear`
   * con `sustituyeTicketId`: saldo, sobrante en `devoluciones_ticket` y 409 `DIA_CERRADO` si sobra dinero con la caja cerrada), y deja en la
   * bitácora del anulado `anular_y_cobrar` con el ticket nuevo y la diferencia. Un 409 `TICKET_YA_SUSTITUIDO` si otra caja ya lo hizo; el reintento
   * con la misma llave recibe su ticket.
   */
  private async anularYCobrar(a: AnulaYCobra<TicketACrear>, llave: string, llaveTitular: string | null): Promise<TicketCreadoDto> {
    let anulado: Ticket;
    try {
      anulado = await this.anularParaCobrar(a, llave);
    } catch (e) {
      if (e instanceof TicketYaCreado) return this.tickets.respuesta(e.ticketId);
      throw e;
    }
    const nuevo = await this.crear(a.borrador, llave, llaveTitular);
    // `crear` devuelve otro ticket con un `TicketYaCreado`; aquí no debe pasar (el anulado sigue bloqueado), y si pasara la anulación no se confirma.
    if (!(await this.m.existsBy(Ticket, { id: nuevo.id, sustituyeTicketId: anulado.id }))) throw new ErrorApi(409, 'SOLICITUD_EN_CURSO', 'Ese ticket ya se está registrando; vuelve a intentar con la misma llave.');
    const diferenciaCentavos = nuevo.totalCentavos - anulado.totalCentavos;
    await this.bitacora.registrar({
      entidad: 'ticket', entidadId: anulado.id, privadaId: this.privadaId, accion: 'anular_y_cobrar', motivo: a.motivo,
      despues: {
        folio: anulado.folio, totalCentavos: anulado.totalCentavos, metodo: anulado.metodo, ticketNuevo: { ticketId: nuevo.id, folio: nuevo.folio, totalCentavos: nuevo.totalCentavos },
        diferenciaCentavos, diferenciaMetodo: diferenciaCentavos > 0 ? a.borrador.metodo : diferenciaCentavos < 0 ? a.borrador.devolucionMetodo ?? null : null,
      },
    });
    return nuevo;
  }
}
