import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Config } from '../../comun/config';
import { ErrorApi } from '../../comun/error-api';
import { describirFalloOpenpay, HOST_OPENPAY, PASARELA_PAGOS, type CargoConsultado, type PasarelaPagos } from '../../comun/openpay';
import { ErrorNegocio } from '../../core/errores';
import {
  aDevolverSpei, ALERTAS_PAGO, alertaDeAplicado, decidirConfirmacion, decidirDevolucion, enContracargo, eventoRevisaAplicado, formaDevolucion, frenoLibre, importeDelPago, reembolsoParcial, REEMBOLSO_ALERTA_INTENTOS, tocaReembolso,
  tocaRetenido, urlDePagoValida, varianteContracargo, varianteDevolucion,
} from '../../core/pago-en-linea';
import { ContextoSolicitud } from '../../db/contexto-solicitud';
import { CONFIG } from '../../db/db.module';
import { PagosDb, type DevolucionADevolver, type DevolucionPorHacer, type NuevaAlerta, type PagoAConfirmar, type UbicacionPago } from '../../db/pagos';
import type { BorradorCon } from '../cobro/cobro.dto';
import { CobroService, type TicketACrear } from '../cobro/cobro.service';

/** Quién pide confirmar: el webhook y el regreso respetan el freno (S9); el barrido (uno a la vez, cada 15 min) no. */
export type OrigenConfirmacion = 'webhook' | 'regreso' | 'barrido';

/**
 * En qué quedó una confirmación (para el log, el resumen del barrido y la respuesta del webhook):
 * - `sin_cambio`: no había nada que hacer (estado final, freno, o el cargo sigue sin pagarse);
 * - `en_espera`: un `por_reembolsar` cuya espera (`tocaReembolso`) no ha pasado: su reembolso puede seguir en vuelo;
 * - `pasarela_fallo`: Openpay no respondió el GET (el webhook responde 503 para que Openpay reintente; el barrido lo vuelve a intentar);
 * - `alerta` (T-4): un pago `aplicado` cuyo cargo se reembolsó fuera de keyloop o tiene contracargo; el pago y el ticket no cambian;
 * - los demás, el estado al que pasó el pago.
 */
export type ResultadoConfirmacion = 'sin_cambio' | 'en_espera' | 'pasarela_fallo' | 'apagado' | 'alerta' | 'pendiente' | 'aplicado' | 'por_reembolsar' | 'reembolsado' | 'rechazado' | 'expirado';

/**
 * En qué quedó una devolución a la tarjeta en el barrido (T-0 019): `hecha`, `retenida`, `pendiente` (el `/refund` falló; se reintenta),
 * `en_espera` (la espera tras un fallo no ha pasado), `pasarela_fallo` (el GET no respondió), `sin_cambio` o `apagado`.
 */
export type ResultadoDevolucion = 'sin_cambio' | 'en_espera' | 'pasarela_fallo' | 'apagado' | 'hecha' | 'retenida' | 'pendiente';

/** Sin datos personales: Openpay la muestra en su dashboard. */
const DESCRIPCION_REEMBOLSO = 'Reembolso de pago Keyloop';
/** La de una devolución parcial por suspensión (T-0 019); tampoco lleva datos personales. */
const DESCRIPCION_DEVOLUCION = 'Devolucion por suspension Keyloop';

/**
 * Los errores de `CobroService.crear` que dicen que el pago congelado ya no aplica (la caja cobró esos meses, cambió la tarifa, el TAG o
 * la casa se suspendió, el titular se dio de baja…): con dinero ya cobrado, se reembolsa (T-0 §4.4). Un error no clasificado (la base, un
 * bug, `SOLICITUD_EN_CURSO`) no: se propaga y lo reintentan el barrido y Openpay. Nunca se recalcula.
 */
export function conflictoDeCobro(e: unknown): string | null {
  if (e instanceof ErrorNegocio) return e.codigo;
  if (e instanceof ErrorApi && [404, 409, 422].includes(e.getStatus())) {
    const codigo = (e.getResponse() as { codigo?: string }).codigo;
    if (codigo && codigo !== 'SOLICITUD_EN_CURSO') return codigo;
  }
  return null;
}

type Desenlace = { estado: ResultadoConfirmacion; reembolsar?: string };

/**
 * La confirmación de un pago en línea (spec 020 F2, T-3; T-0 §4.4). Nunca se cree en el cuerpo del webhook ni en el `?id=` del regreso: la
 * verdad es el GET a Openpay. Tramos cortos y secuenciales con `PagosDb`, sin transacción abierta durante ningún HTTP (H6):
 * - (A) el pago FOR UPDATE: ¿hay algo que hacer?, el freno de 5 s (S9) y `consultado_en`;
 * - (B) sin transacción: `GET /charges/:id` (o `?order_id=` si el POST del Pagar nunca respondió);
 * - (C) el pago FOR UPDATE otra vez (primer candado; después `CobroService.crear` toma la privada, el titular, la casa y los TAGs): vuelve a
 *   revisar el estado y aplica (ticket `en_linea` con el borrador y el total congelados), rechaza, vence o marca `por_reembolsar`. Si el
 *   cobro ya no aplica, ROLLBACK y en otro tramo `por_reembolsar` con `PAGO_YA_NO_APLICA:<codigo>`;
 * - (D) sin transacción: el reembolso; luego un tramo con su resultado.
 * Idempotente: dos confirmaciones a la vez se serializan en el FOR UPDATE del pago y la segunda ya lo ve aplicado; además el ticket lleva
 * la llave `en_linea:<pagoId>`.
 */
@Injectable()
export class ConfirmacionPagos {
  private readonly log = new Logger('PagosEnLinea');

  constructor(
    private readonly db: PagosDb,
    private readonly contexto: ContextoSolicitud,
    private readonly cobro: CobroService,
    @Inject(PASARELA_PAGOS) private readonly pasarela: PasarelaPagos,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  /**
   * El webhook de Openpay (`POST /pasarela/openpay/notificaciones`). Del cuerpo solo se toman el tipo, `transaction.id` y
   * `transaction.order_id` para ubicar el pago; si no es nuestro, nada (ni siquiera un GET: no amplifica). Tipos desconocidos: nada.
   */
  async notificacion(cuerpo: unknown): Promise<void> {
    const b = (typeof cuerpo === 'object' && cuerpo !== null ? cuerpo : {}) as { type?: unknown; verification_code?: unknown; transaction?: { id?: unknown; order_id?: unknown } };
    const tipo = typeof b.type === 'string' && /^[a-z_.]{1,40}$/.test(b.type) ? b.type : 'otro';
    if (tipo === 'verification') {
      // Sirve una sola vez, para dar de alta el webhook en el dashboard (T-0 §4.3).
      const codigo = typeof b.verification_code === 'string' && /^[A-Za-z0-9]{1,64}$/.test(b.verification_code) ? b.verification_code : '(inválido)';
      this.log.log(`Webhook de Openpay: código de verificación ${codigo}.`);
      return;
    }
    if (!/^(charge|chargeback)\./.test(tipo)) return;
    const t = typeof b.transaction === 'object' && b.transaction !== null ? b.transaction : {};
    const cargoId = typeof t.id === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(t.id) ? t.id : null;
    const ordenId = typeof t.order_id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(t.order_id) ? t.order_id.toLowerCase() : null;
    if (!cargoId) return;
    const u = await this.db.ubicarPorCargo(cargoId, ordenId);
    if (!u) return;
    const r = await this.confirmar(u, 'webhook', tipo);
    this.log.log(`Webhook ${tipo} del pago ${u.pagoId}: ${r}.`);
    if (r === 'pasarela_fallo') throw new ErrorApi(503, 'PASARELA_NO_RESPONDE', 'No se pudo confirmar con la pasarela; reintenta más tarde.');
  }

  /**
   * Confirma el pago contra Openpay. Ver la clase. `evento`: el tipo del webhook (solo para la alerta de contracargo de un `aplicado`; T-4).
   */
  async confirmar(u: UbicacionPago, origen: OrigenConfirmacion, evento: string | null = null): Promise<ResultadoConfirmacion> {
    // Con el modo apagado no hay llaves: nada se confirma (por eso el modo no se apaga con pagos abiertos ni por reembolsar).
    if (!this.config.pagosEnLinea.openpay) return 'apagado';
    const ctx = { empresaId: u.empresaId, privadaId: u.privadaId };

    // (A)
    const a = await this.db.comoPasarela(ctx, async (m): Promise<PagoAConfirmar | 'sin_cambio' | 'en_espera'> => {
      const p = await this.db.paraConfirmar(m, u.pagoId);
      if (!p || !porConfirmar(p, origen, evento)) return 'sin_cambio';
      // Spec 025 (ADR 0008 §6): Openpay no devuelve un SPEI; un SPEI `por_reembolsar` espera la devolución manual de la oficina, sin /refund
      // ni GET. T-3: si le falta su alerta `DEVOLUCION_MANUAL` (lo dejó así una api anterior o la T-2), el barrido la crea.
      if (p.estado === 'por_reembolsar' && p.medio === 'spei') {
        if (await this.db.alertar(m, alertaDevolucionManual(ctx, p, p.cargoId))) this.log.error(`ALERTA pago ${p.id}: SPEI por devolver a mano.`);
        return 'en_espera';
      }
      // B2 (review #92): el reintento de un reembolso se decide aquí, bajo el FOR UPDATE y con la hora de la base, nunca con la foto del
      // listado del barrido: quien pasó el pago a `por_reembolsar` puede tener su /refund en vuelo, y la espera lo cubre.
      if (p.estado === 'por_reembolsar' && !tocaReembolso(p.reembolsoIntentos, p.actualizadoEn, p.ahora)) return 'en_espera';
      // B1 (review #95): retenido por un contracargo o un reembolso parcial, se consulta a lo más una vez al día (nunca manda /refund solo).
      if (p.estado === 'por_reembolsar' && p.retenido && !tocaRetenido(p.consultadoEn, p.ahora)) return 'en_espera';
      // N1: con el freno, un webhook responde 200 sin consultar; el pago lo confirma la consulta en curso, el regreso o el barrido.
      if (origen !== 'barrido' && !frenoLibre(p.consultadoEn, p.ahora)) return 'sin_cambio';
      await this.db.marcarConsultado(m, p.id);
      return p;
    });
    if (typeof a === 'string') return a;

    // (B)
    const r = a.cargoId ? await this.pasarela.consultarCargo(a.cargoId) : await this.pasarela.buscarCargoPorOrden(a.id);
    if (!r.ok) {
      this.log.warn(`Pago ${a.id}: no se pudo consultar el cargo en Openpay (${describirFalloOpenpay(r)}).`);
      return 'pasarela_fallo';
    }
    const cargo = r.valor;
    // N2 (review #92): el cargo consultado debe ser el que guardamos; si no, no se aplica ni se reembolsa nada (lo revisa una persona).
    if (cargo && a.cargoId && cargo.id !== a.cargoId) {
      this.log.error(`ALERTA pago ${a.id}: Openpay devolvió el cargo ${cargo.id} al consultar ${a.cargoId}; no se toca.`);
      await this.alertarEnTramo(ctx, { ...ctx, pagoId: a.id, tipo: 'CARGO_DISTINTO', variante: 'id', detalle: { cargoId: a.cargoId, cargoDevuelto: cargo.id } });
      return 'pasarela_fallo';
    }
    if (!cargo) {
      // El POST del Pagar nunca llegó a Openpay: el intento se cierra. Un `expirado` sin cargo se deja (el titular ya pudo pagar otro).
      return this.db.comoPasarela(ctx, async (m) => {
        const p = await this.db.paraConfirmar(m, a.id);
        if (p?.estado !== 'creando') return 'sin_cambio';
        await this.db.pasar(m, p.id, 'cargo_rechazado', { motivo: 'SIN_CARGO' });
        return 'rechazado';
      });
    }

    if (a.estado === 'por_reembolsar') return this.reintentarReembolso(ctx, a, cargo);
    if (a.estado === 'aplicado') return this.revisarAplicado(ctx, a.id, cargo, evento);

    // (C)
    let d: Desenlace;
    try {
      d = await this.tramoC(ctx, a.id, cargo, null);
    } catch (e) {
      const codigo = conflictoDeCobro(e);
      if (!codigo) {
        // N3: el barrido es el último reintento; si tampoco puede, el dinero puede quedar cobrado sin ticket ni reembolso: alerta.
        if (origen === 'barrido') await this.alertarEnTramo(ctx, { ...ctx, pagoId: a.id, tipo: 'ATORADO', detalle: { error: codigoDeError(e), estadoCargo: cargo.estado } });
        throw e;
      }
      d = await this.tramoC(ctx, a.id, cargo, `PAGO_YA_NO_APLICA:${codigo}`);
    }
    // (D)
    if (d.reembolsar) return this.reembolsar(ctx, a.id, d.reembolsar);
    return d.estado;
  }

  /**
   * (C) bajo el FOR UPDATE del pago. `conflicto`: el motivo con el que `crear` ya falló (segundo intento, sin cobrar). Primero le adjunta el
   * cargo si no lo tenía (`creando` → `pendiente`; `expirado` sigue `expirado`), en el mismo tramo que el desenlace.
   */
  private tramoC(ctx: { empresaId: string; privadaId: string }, id: string, cargo: CargoConsultado, conflicto: string | null): Promise<Desenlace> {
    return this.db.comoPasarela(ctx, async (m) => {
      const p = await this.db.paraConfirmar(m, id);
      if (!p) return { estado: 'sin_cambio' };
      let estado = p.estado;
      if (!p.cargoId && (estado === 'creando' || estado === 'expirado')) {
        const host = HOST_OPENPAY[this.config.pagosEnLinea.modo as 'sandbox' | 'produccion'];
        // Spec 025: un SPEI adoptado guarda su referencia (sin ella el residente no tiene a dónde transferir); con tarjeta, la URL (S4).
        const adopta = estado === 'creando'
          ? p.medio === 'spei'
            ? { urlPago: null, spei: cargo.spei, ...(cargo.spei ? {} : { motivo: 'REFERENCIA_INVALIDA' }) }
            : { urlPago: urlDePagoValida(cargo.url, host) ? cargo.url : null }
          : {};
        estado = (await this.db.pasar(m, id, 'cargo_creado', { cargoId: cargo.id, ...adopta })).estado;
      }
      if (estado !== 'pendiente' && estado !== 'expirado') return { estado: 'sin_cambio' };

      const d = conflicto
        ? ({ tipo: 'no_aplica', motivo: conflicto } as const)
        : decidirConfirmacion({ id, estado, medio: p.medio, totalCentavos: p.totalCentavos, cargoServicioCentavos: p.cargoServicioCentavos, vencido: p.expiraEn.getTime() <= Date.now() }, cargo);
      const bitacora = (accion: string, despues: object) => this.db.bitacoraSistema(m, { ...ctx, pagoId: id, accion, despues });
      switch (d.tipo) {
        case 'aplicar': {
          const borrador = p.borrador as BorradorCon<'en_linea'>;
          // Spec 025: el cargo por servicio va aparte en el ticket (no es un renglón ni parte del total).
          const ticket = await this.contexto.ejecutarAutorSistema(m, { ...ctx, autor: 'pasarela' }, () =>
            this.cobro.crear({ ...borrador, totalEsperadoCentavos: p.totalCentavos, referencia: cargo.id, cargoServicioCentavos: p.cargoServicioCentavos } as TicketACrear, `en_linea:${id}`),
          );
          await this.db.pasar(m, id, 'cobrado', { ticketId: ticket.id, autorizacion: cargo.autorizacion, pagadoEn: cargo.pagadoEn, ...recibido(p.medio, cargo) });
          await bitacora('aplicar', { ticketId: ticket.id, folio: ticket.folio, totalCentavos: p.totalCentavos, ...(p.cargoServicioCentavos > 0 ? { cargoServicioCentavos: p.cargoServicioCentavos } : {}), cargoId: cargo.id });
          return { estado: 'aplicado' };
        }
        case 'no_aplica': {
          const pago = await this.db.pasar(m, id, 'no_aplica', { motivo: d.motivo, ...recibido(p.medio, cargo) });
          await bitacora('no_aplica', {
            motivo: d.motivo, totalCentavos: p.totalCentavos, ...(p.cargoServicioCentavos > 0 ? { cargoServicioCentavos: p.cargoServicioCentavos } : {}), cargoId: cargo.id,
            ...(cargo.importeCentavos !== importeDelPago(p) ? { cobradoCentavos: cargo.importeCentavos } : {}),
          });
          // S19 (§5.3): un monto, moneda, orden o método distintos llevan alerta (lista «Pagos en línea» del panel, T-4).
          if (!conflicto) {
            this.log.error(`ALERTA pago ${id}: el cargo ${cargo.id} no corresponde (${d.motivo}); se reembolsa.`);
            await this.db.alertar(m, {
              ...ctx, pagoId: id, tipo: d.motivo as 'MONTO_DISTINTO' | 'CARGO_DISTINTO',
              detalle: { cargoId: cargo.id, medio: p.medio, totalCentavos: p.totalCentavos, importeCentavos: importeDelPago(p), cobradoCentavos: cargo.importeCentavos, moneda: cargo.moneda, metodo: cargo.metodo },
            });
          }
          if (p.medio === 'spei') {
            // Spec 025 (ADR 0008 §6): Openpay no devuelve un SPEI (un monto distinto, un pago que ya no aplica, una transferencia a una
            // referencia cancelada o vencida que ya no procede): sin /refund, queda `por_reembolsar` con la alerta `DEVOLUCION_MANUAL` (T-3).
            this.log.error(`ALERTA pago ${id}: el SPEI ${cargo.id} no se aplica (${d.motivo}); se devuelve a mano.`);
            await this.db.alertar(m, alertaDevolucionManual(ctx, pago, cargo.id));
            return { estado: 'por_reembolsar' };
          }
          // N2: se reembolsa el cargo guardado en el pago (ya adjunto en este mismo tramo si no lo tenía).
          return { estado: 'por_reembolsar', reembolsar: p.cargoId ?? cargo.id };
        }
        case 'reembolsado_fuera':
          // Alguien lo devolvió en el dashboard antes de aplicarlo: no hay ticket que dar ni dinero que devolver.
          await this.db.pasar(m, id, 'no_aplica', { motivo: 'REEMBOLSADO_FUERA' });
          await this.db.pasar(m, id, 'reembolsado', { reembolsoId: null });
          await bitacora('reembolsar', { motivo: 'REEMBOLSADO_FUERA', cargoId: cargo.id });
          this.log.warn(`Pago ${id}: el cargo ${cargo.id} ya estaba reembolsado en Openpay.`);
          return { estado: 'reembolsado' };
        case 'rechazar':
          await this.db.pasar(m, id, 'fallido', { motivo: `PASARELA:${cargo.estado}` });
          return { estado: 'rechazado' };
        case 'vencer':
          await this.db.pasar(m, id, 'vencio');
          return { estado: 'expirado' };
        case 'esperar':
          return { estado: estado === p.estado ? 'sin_cambio' : estado };
      }
    });
  }

  /** (D): el reembolso por el total del cargo, sin transacción; luego su resultado bajo el FOR UPDATE del pago. */
  private async reembolsar(ctx: { empresaId: string; privadaId: string }, id: string, cargoId: string): Promise<ResultadoConfirmacion> {
    const r = await this.pasarela.reembolsar(cargoId, DESCRIPCION_REEMBOLSO);
    return this.db.comoPasarela(ctx, async (m) => {
      const p = await this.db.paraConfirmar(m, id);
      if (p?.estado !== 'por_reembolsar') return 'sin_cambio';
      if (r.ok) {
        await this.db.pasar(m, id, 'reembolsado', { reembolsoId: r.valor.id });
        await this.db.bitacoraSistema(m, { ...ctx, pagoId: id, accion: 'reembolsar', despues: { cargoId, reembolsoId: r.valor.id, totalCentavos: p.totalCentavos } });
        return 'reembolsado';
      }
      const error = describirFalloOpenpay(r);
      await this.db.pasar(m, id, 'reembolso_fallido', { reembolsoError: error });
      const intentos = p.reembolsoIntentos + 1;
      // R1 / S19: sin saldo en Openpay (4001) o sin respuesta; el barrido reintenta con espera creciente y alerta a los 3 (una vez).
      if (intentos >= REEMBOLSO_ALERTA_INTENTOS) {
        this.log.error(`ALERTA pago ${id}: el reembolso del cargo ${cargoId} falló ${intentos} veces (${error}).`);
        await this.db.alertar(m, { ...ctx, pagoId: id, tipo: 'REEMBOLSO_FALLIDO', detalle: { cargoId, intentos, error, totalCentavos: p.totalCentavos } });
      } else this.log.warn(`Pago ${id}: el reembolso del cargo ${cargoId} falló (${error}); lo reintenta el barrido.`);
      return 'por_reembolsar';
    });
  }

  /**
   * T-4 (S25, Q5): un pago `aplicado` cuyo cargo se reembolsó en el dashboard de Openpay o tiene contracargo lleva alerta; el pago sigue
   * `aplicado` y el ticket vigente (nunca se anula ni se reembolsa solo: la oficina decide, y si anula, la anulación reembolsa).
   */
  private async revisarAplicado(ctx: { empresaId: string; privadaId: string }, id: string, cargo: CargoConsultado, evento: string | null): Promise<ResultadoConfirmacion> {
    // Sin reembolso ni contracargo no hay nada que revisar; con lo devuelto por keyloop (T-0 019, R5/R6) se decide bajo el FOR UPDATE.
    if (!alertaDeAplicado(cargo, evento)) return 'sin_cambio';
    return this.db.comoPasarela(ctx, async (m) => {
      const p = await this.db.paraConfirmar(m, id);
      if (p?.estado !== 'aplicado') return 'sin_cambio';
      const alerta = alertaDeAplicado(cargo, evento, { centavos: p.devueltoCentavos, totalCentavos: importeDelPago(p) });
      if (!alerta) return 'sin_cambio';
      const nueva = await this.db.alertar(m, {
        ...ctx, pagoId: id, ...alerta,
        detalle: {
          cargoId: cargo.id, estadoCargo: cargo.estado, ticketId: p.ticketId, totalCentavos: p.totalCentavos, ...(evento ? { evento: evento.slice(0, 60) } : {}),
          ...(p.devueltoCentavos > 0 ? { devueltoCentavos: p.devueltoCentavos } : {}), ...(cargo.reembolsadoCentavos != null ? { reembolsadoCentavos: cargo.reembolsadoCentavos } : {}),
        },
      });
      if (nueva) this.log.error(`ALERTA pago ${id}: ${alerta.tipo} ${alerta.variante} sobre un pago aplicado; el ticket no se toca.`);
      return 'alerta';
    });
  }

  /**
   * T-0 019: una devolución a la tarjeta por suspensión (la registra la aprobación como `pendiente`; esto lo corre el barrido). Tramos
   * cortos, sin transacción abierta durante ningún HTTP (H6), y siempre el GET antes de cualquier POST:
   * - (A) el pago y la devolución FOR UPDATE: ¿sigue pendiente?, la alerta `SIN_CONCILIAR` (variante `devolucion`) si lleva más de 48 h, y
   *   la espera tras un fallo;
   * - (B) `GET /charges/:id`;
   * - (C) bajo el FOR UPDATE otra vez, `decidirDevolucion`: con contracargo se retiene (alerta `CONTRACARGO`, nunca `/refund`); si el GET ya
   *   refleja esta devolución, `hecha`; si algo no cuadra, se retiene (alerta `REEMBOLSADO_FUERA`/`devolucion`);
   * - (D) si toca, `POST /refund` con `amount`; luego su resultado: `hecha`, o un intento fallido (alerta `REEMBOLSO_FALLIDO` con la
   *   variante = id de la devolución a partir del 3.er intento, una vez).
   */
  async devolver(u: DevolucionPorHacer): Promise<ResultadoDevolucion> {
    if (!this.config.pagosEnLinea.openpay) return 'apagado';
    const ctx = { empresaId: u.empresaId, privadaId: u.privadaId };
    const alertar = (m: Parameters<PagosDb['alertar']>[0], d: DevolucionADevolver, a: Omit<NuevaAlerta, 'empresaId' | 'privadaId' | 'pagoId' | 'detalle'>, detalle: Record<string, unknown> = {}) =>
      this.db.alertar(m, { ...ctx, pagoId: d.pagoId, ...a, detalle: { devolucionId: d.id, solicitudId: d.solicitudId, ticketId: d.ticketId, montoCentavos: d.montoCentavos, ...detalle } });

    // (A)
    const a = await this.db.comoPasarela(ctx, async (m): Promise<DevolucionADevolver | 'sin_cambio' | 'en_espera'> => {
      const d = await this.db.paraDevolver(m, u.devolucionId);
      // Spec 025, T-3 (M7): una devolución `manual` o de un cargo que no es con tarjeta (SPEI) nunca va al /refund: la registra la oficina.
      if (d?.estado !== 'pendiente' || !d.cargoId || d.forma === 'manual' || formaDevolucion(d.medio) === 'manual') return 'sin_cambio';
      if (d.ahora.getTime() - d.estadoDesde.getTime() > ALERTAS_PAGO.sinConciliarHoras * 3_600_000) {
        if (await alertar(m, d, { tipo: 'SIN_CONCILIAR', variante: varianteDevolucion(d.id) }, { desde: d.estadoDesde.toISOString() })) {
          this.log.error(`ALERTA devolución ${d.id}: lleva más de ${ALERTAS_PAGO.sinConciliarHoras} h pendiente; revisión manual.`);
        }
      }
      // La primera vez no hay espera: nadie más manda el /refund de una devolución (el barrido es uno a la vez).
      if (d.intentos > 0 && !tocaReembolso(d.intentos, d.actualizadoEn, d.ahora)) return 'en_espera';
      return d;
    });
    if (typeof a === 'string') return a;
    const cargoId = a.cargoId as string;

    // (B)
    const r = await this.pasarela.consultarCargo(cargoId);
    if (!r.ok) {
      this.log.warn(`Devolución ${a.id}: no se pudo consultar el cargo en Openpay (${describirFalloOpenpay(r)}).`);
      return 'pasarela_fallo';
    }
    const cargo = r.valor;
    if (cargo.id !== cargoId) {
      this.log.error(`ALERTA devolución ${a.id}: Openpay devolvió el cargo ${cargo.id} al consultar ${cargoId}; no se toca.`);
      await this.alertarEnTramo(ctx, { ...ctx, pagoId: a.pagoId, tipo: 'CARGO_DISTINTO', variante: 'id', detalle: { cargoId, cargoDevuelto: cargo.id, devolucionId: a.id } });
      return 'pasarela_fallo';
    }

    // (C)
    const c = await this.db.comoPasarela(ctx, async (m): Promise<DevolucionADevolver | ResultadoDevolucion> => {
      const d = await this.db.paraDevolver(m, a.id);
      if (d?.estado !== 'pendiente') return 'sin_cambio';
      const x = decidirDevolucion({ id: d.id, montoCentavos: d.montoCentavos, hechasCentavos: d.hechasCentavos, otrasPendientes: d.otrasPendientes, intentos: d.intentos }, cargo);
      const visto = { cargoId, estadoCargo: cargo.estado, ...(cargo.reembolsadoCentavos != null ? { reembolsadoCentavos: cargo.reembolsadoCentavos } : {}) };
      if (x.tipo === 'hecha') {
        await this.db.marcarDevolucion(m, d.id, { estado: 'hecha', reembolsoId: null });
        await this.db.bitacoraSistema(m, { ...ctx, pagoId: d.pagoId, accion: 'devolucion_hecha', despues: { devolucionId: d.id, montoCentavos: d.montoCentavos, cargoId, confirmadoPorConsulta: true } });
        return 'hecha';
      }
      if (x.tipo === 'retener') {
        await this.db.marcarDevolucion(m, d.id, { estado: 'retenida', motivo: x.alerta });
        await this.db.bitacoraSistema(m, { ...ctx, pagoId: d.pagoId, accion: 'devolucion_retenida', despues: { devolucionId: d.id, montoCentavos: d.montoCentavos, motivo: x.alerta, ...visto } });
        if (await alertar(m, d, { tipo: x.alerta, variante: x.variante }, visto)) this.log.error(`ALERTA devolución ${d.id}: ${x.alerta} ${x.variante}; no se manda /refund, se resuelve fuera.`);
        return 'retenida';
      }
      return d;
    });
    if (typeof c === 'string') return c;

    // (D)
    const p = await this.pasarela.reembolsar(cargoId, DESCRIPCION_DEVOLUCION, c.montoCentavos);
    return this.db.comoPasarela(ctx, async (m): Promise<ResultadoDevolucion> => {
      const d = await this.db.paraDevolver(m, c.id);
      if (d?.estado !== 'pendiente') return 'sin_cambio';
      if (p.ok) {
        await this.db.marcarDevolucion(m, d.id, { estado: 'hecha', reembolsoId: p.valor.id });
        await this.db.bitacoraSistema(m, { ...ctx, pagoId: d.pagoId, accion: 'devolucion_hecha', despues: { devolucionId: d.id, montoCentavos: d.montoCentavos, cargoId, reembolsoId: p.valor.id } });
        return 'hecha';
      }
      const error = describirFalloOpenpay(p);
      await this.db.marcarDevolucion(m, d.id, { error });
      const intentos = d.intentos + 1;
      if (intentos >= REEMBOLSO_ALERTA_INTENTOS) {
        this.log.error(`ALERTA devolución ${d.id}: el /refund del cargo ${cargoId} falló ${intentos} veces (${error}).`);
        await alertar(m, d, { tipo: 'REEMBOLSO_FALLIDO', variante: d.id }, { cargoId, intentos, error });
      } else this.log.warn(`Devolución ${d.id}: el /refund del cargo ${cargoId} falló (${error}); lo reintenta el barrido.`);
      return 'pendiente';
    });
  }

  /** B1 / R5: la alerta de un `por_reembolsar` retenido, bajo su FOR UPDATE; el pago no cambia de estado ni se manda `/refund`. */
  private async retener(ctx: { empresaId: string; privadaId: string }, id: string, tipo: 'CONTRACARGO' | 'REEMBOLSADO_FUERA', variante: string, cargo: CargoConsultado): Promise<ResultadoConfirmacion> {
    return this.db.comoPasarela(ctx, async (m) => {
      const p = await this.db.paraConfirmar(m, id);
      if (p?.estado !== 'por_reembolsar') return 'sin_cambio';
      const detalle = { cargoId: cargo.id, estadoCargo: cargo.estado, ticketId: p.ticketId, totalCentavos: p.totalCentavos, ...(cargo.reembolsadoCentavos != null ? { reembolsadoCentavos: cargo.reembolsadoCentavos } : {}) };
      if (await this.db.alertar(m, { ...ctx, pagoId: id, tipo, variante, detalle })) this.log.error(`ALERTA pago ${id}: ${tipo} ${variante} con el pago por reembolsar; no se manda /refund.`);
      return 'alerta';
    });
  }

  /** Una alerta en su propio tramo, sin cortar el flujo si la base falla (se queda en el log). */
  private async alertarEnTramo(ctx: { empresaId: string; privadaId: string }, a: NuevaAlerta): Promise<void> {
    try {
      await this.db.comoPasarela(ctx, (m) => this.db.alertar(m, a));
    } catch (e) {
      this.log.error(`ALERTA pago ${a.pagoId}: no se pudo guardar la alerta ${a.tipo} (${codigoDeError(e)}).`);
    }
  }

  /**
   * El barrido con un `por_reembolsar`, antes de cualquier POST:
   * - B1 (review #95): el cargo en contracargo (`chargeback_*`) nunca lleva `/refund` (se devolvería dos veces): alerta `CONTRACARGO` y el
   *   pago se queda en `por_reembolsar`, retenido (una consulta al día);
   * - si el GET ya dice reembolsado por el total, se cierra sin otro POST (AC-14); R5: si fue parcial (menor que el total congelado), alerta
   *   `REEMBOLSADO_FUERA`/`parcial`, ni se cierra ni se manda otro `/refund` (la oficina decide);
   * - si no, se reintenta.
   */
  private async reintentarReembolso(ctx: { empresaId: string; privadaId: string }, a: PagoAConfirmar, cargo: CargoConsultado): Promise<ResultadoConfirmacion> {
    if (enContracargo(cargo)) return this.retener(ctx, a.id, 'CONTRACARGO', varianteContracargo(cargo.estado), cargo);
    if (!cargo.reembolsado) return this.reembolsar(ctx, a.id, a.cargoId ?? cargo.id);
    if (reembolsoParcial(cargo, importeDelPago(a))) return this.retener(ctx, a.id, 'REEMBOLSADO_FUERA', 'parcial', cargo);
    return this.db.comoPasarela(ctx, async (m) => {
      const p = await this.db.paraConfirmar(m, a.id);
      if (p?.estado !== 'por_reembolsar') return 'sin_cambio';
      await this.db.pasar(m, a.id, 'reembolsado', { reembolsoId: null });
      await this.db.bitacoraSistema(m, { ...ctx, pagoId: a.id, accion: 'reembolsar', despues: { cargoId: cargo.id, totalCentavos: p.totalCentavos, confirmadoPorConsulta: true } });
      return 'reembolsado';
    });
  }
}

/**
 * Spec 025, T-3: lo que llegó de un cargo SPEI (para la devolución manual) y cuándo (`pagado_en`, que el residente ve como `recibidoEn`
 * aunque el pago no se aplique); con tarjeta, nada: ese camino queda como estaba.
 */
function recibido(medio: PagoAConfirmar['medio'], cargo: CargoConsultado): { recibidoCentavos?: number; pagadoEn?: Date } {
  if (medio !== 'spei') return {};
  return { ...(cargo.importeCentavos !== null ? { recibidoCentavos: cargo.importeCentavos } : {}), ...(cargo.pagadoEn ? { pagadoEn: cargo.pagadoEn } : {}) };
}

/**
 * Spec 025, T-3 (ADR 0008 §6): la alerta `DEVOLUCION_MANUAL` de un SPEI `por_reembolsar` (variante vacía: el pago entero), con lo que la
 * oficina necesita para devolverlo: el motivo, lo que llegó y lo que hay que devolver (`aDevolverSpei`). Sin datos personales.
 */
export function alertaDevolucionManual(
  ctx: { empresaId: string; privadaId: string },
  p: Pick<PagoAConfirmar, 'id' | 'medio' | 'estado' | 'motivo' | 'totalCentavos' | 'cargoServicioCentavos' | 'recibidoCentavos'>,
  cargoId: string | null,
): NuevaAlerta {
  return {
    ...ctx, pagoId: p.id, tipo: 'DEVOLUCION_MANUAL',
    detalle: {
      cargoId, motivo: p.motivo ?? null, totalCentavos: p.totalCentavos, importeCentavos: importeDelPago(p), recibidoCentavos: p.recibidoCentavos ?? null,
      aDevolverCentavos: aDevolverSpei({ ...p, motivo: p.motivo ?? null, recibidoCentavos: p.recibidoCentavos ?? null }),
    },
  };
}

/**
 * ¿La confirmación tiene algo que hacer con este pago? `pendiente` y `expirado` siempre (el regreso y el webhook también). `creando`
 * (buscar el cargo por `order_id`) y `por_reembolsar` (reintentar) solo el barrido: un `creando` puede tener su POST todavía en curso, y el
 * reembolso recién marcado ya lo hizo quien lo marcó. `aplicado` solo un webhook `charge.refunded` o `chargeback.*` (T-4, S25 y Q5: un
 * reembolso desde el dashboard o un contracargo); el regreso, el barrido y los reenvíos de `charge.succeeded` no consultan los aplicados.
 */
function porConfirmar(p: PagoAConfirmar, origen: OrigenConfirmacion, evento: string | null): boolean {
  if (p.estado === 'pendiente' || p.estado === 'expirado') return true;
  if (p.estado === 'aplicado') return origen === 'webhook' && eventoRevisaAplicado(evento);
  return origen === 'barrido' && (p.estado === 'creando' || p.estado === 'por_reembolsar');
}

/** N3: el código de un error no clasificado para la alerta (el SQLSTATE de la base o el nombre del error), sin su mensaje (puede traer datos). */
export function codigoDeError(e: unknown): string {
  const codigo = (e as { code?: unknown } | null)?.code;
  if (typeof codigo === 'string' && /^[A-Za-z0-9_]{1,40}$/.test(codigo)) return codigo;
  return e instanceof Error && /^[A-Za-z0-9_]{1,60}$/.test(e.name) ? e.name : 'desconocido';
}
