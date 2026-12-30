import { Inject, Injectable } from '@nestjs/common';
import { In, QueryFailedError } from 'typeorm';
import type { Config } from '../../comun/config';
import { ErrorApi } from '../../comun/error-api';
import { hoyEnZona } from '../../comun/hoy';
import {
  ajustarSaldo, calcularCierre, construirResumen, deltaPosterior, esperadoDelDia, mismoAjuste, movimientoDelAjuste, reembolsosEnEfectivo, saldoInicialDelDia, validarFechaCierre,
  type CifrasCierre, type ResumenCierre, type SaldoInicial,
} from '../../core/cierre';
import { desgloseDe, filasDesglose, mismoDesglose, type Desglose } from '../../core/denominaciones';
import { sumarDias, type Fecha } from '../../core/meses';
import { puedeAutorizar, puedeSolicitar } from '../../core/matriz';
import { ContextoSolicitud } from '../../db/contexto-solicitud';
import { CONFIG } from '../../db/db.module';
import { CajaInicial, CierreCaja, CierreCorreccion, Privada, Solicitud, Usuario } from '../../db/entidades';
import { BitacoraService } from '../bitacora/bitacora.service';
import { candadoCierreCompartido, candadoCierreExclusivo } from '../gastos/cierre-del-dia';
import { registrarAprobacionAutomatica, resueltaAlNacer } from '../solicitudes/autoaprobacion';
import { aplicarAjuste, cifrasDe, exigirEfectivoDelAjuste, movimientoDto } from './ajuste';
import type { AjusteCierreDto, AjustePendienteDto, CerrarDiaDto, CierreDiaDto, CierreDto, CorreccionDto, GuardarCorreccionDto, VistaCorreccionDto } from './cierres.dto';
import { calcularCorreccion, cierreAnterior, correccionesDe, corregibleDe, guardarCorreccion, originalDe, saldoDe, saldoInicialCorregidoDe, siguienteCierre, vistaCorreccion } from './correccion';
import { CAJA_SIN_CONFIGURAR, cajaInicialDe, exigirCierreSinNegativo } from './efectivo';
import {
  anuladosSinAutorizacionDelDia, dineroRetenidoDelDia, gastosCanceladosDelDia, gastosRegistradosDelDia, movimientosPosteriores, netoEntre, netosPorDia, reembolsosDelDia, reembolsosDto, ticketsConSaldo, ticketsDelDia,
} from './movimientos';

const NO_ENCONTRADO = () => new ErrorApi(404, 'NO_ENCONTRADO', 'No se encontró lo que buscas.');
const esDuplicado = (e: unknown): boolean => e instanceof QueryFailedError && (e.driverError as { code?: string }).code === '23505';
const DIA_CERRADO = (fecha: string) => new ErrorApi(409, 'DIA_CERRADO', 'Ese día ya está cerrado.', { detalles: { fecha } });
const invalido = (campo: string, mensaje: string) => new ErrorApi(400, 'VALIDACION', 'Hay datos inválidos en la solicitud.', { campos: [{ campo, codigo: 'invalido', mensaje }] });
const CIFRAS_CAMBIARON = () => new ErrorApi(409, 'CIFRAS_CAMBIARON', 'Alguien movió este corte mientras lo revisabas. Revisa las cifras nuevas y vuelve a guardar.');

/**
 * Spec 053 (D9, mínimo privilegio): el cajero recibe las cifras del corte sin los nombres de titulares ni de quien autorizó y sin el dinero
 * retenido, que es informativo y no entra en ninguna suma. «Anulados y cobrados de nuevo sin autorización» sí la ve completa (D7). Del ajuste
 * no recibe nada (D6): solo el saldo real y, si hay uno pendiente, la fecha del cierre que le impide cerrar.
 * Spec 057: de una corrección solo sabe que la hubo. Si es de su corte, no recibe el saldo (con lo contado y el retiro sacaría el monto); si es del corte
 * anterior, recibe el suyo como se cerró y la fecha del que se corrigió. Es el único lugar donde se decide.
 */
const paraCajero = (c: CierreDiaDto): CierreDiaDto => ({
  ...c,
  saldoInicial: c.saldoInicial && { ...c.saldoInicial, centavos: c.original?.saldoInicialCentavos ?? c.saldoInicial.centavos },
  esperadoCentavos: c.esperadoCentavos === null ? null : c.esperadoCentavos - (c.saldoInicialCorregido?.montoCentavos ?? 0),
  original: undefined,
  corregible: undefined,
  saldoInicialCorregido: c.saldoInicialCorregido && { cierreFecha: c.saldoInicialCorregido.cierreFecha },
  saldoConMovimientosCentavos: c.cierre?.corregido ? null : c.saldoConMovimientosCentavos,
  dineroRetenido: [],
  reembolsos: c.reembolsos.map((x) => ({ ...x, titularNombre: null, autorizoPor: null })),
  cierre: c.cierre && {
    ...c.cierre, ajusteSaldoCentavos: null, ajuste: null, ajusteDesglose: null,
    diferenciaCentavos: c.original?.diferenciaCentavos ?? c.cierre.diferenciaCentavos,
    ...(c.cierre.corregido ? { saldoAContinuarCentavos: null, saldoDesglose: null } : {}),
    version: undefined, correccionCentavos: undefined, correccionDesglose: undefined, correcciones: undefined,
  },
  ajustePendiente: c.ajustePendiente && { cierreFecha: c.ajustePendiente.cierreFecha },
  efectivoPosteriorCentavos: null,
});

/**
 * Cierre de caja del día y privada (spec 011). Concurrencia (D-7): cerrar, ajustar y corregir (spec 057) toman el candado EXCLUSIVO `cierre:` antes de
 * leer nada; todo lo que mueve efectivo toma el COMPARTIDO, así que no hay dinero a medias durante un cierre. Un cobro que llega durante el cierre lo
 * espera y sale como movimiento posterior (Q3).
 */
@Injectable()
export class CierresService {
  constructor(
    private readonly contexto: ContextoSolicitud,
    private readonly bitacora: BitacoraService,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  private get m() {
    return this.contexto.manager();
  }
  private get privadaId(): string {
    return this.contexto.sesion().privadaActivaId as string;
  }

  private async privada(): Promise<{ tz: string; hoy: Fecha }> {
    const p = await this.m.findOneByOrFail(Privada, { id: this.privadaId });
    return { tz: p.zonaHoraria, hoy: hoyEnZona(p.zonaHoraria, this.config.keyloopHoy) };
  }

  private ultimoCierre(antesDe?: Fecha): Promise<CierreCaja | null> {
    if (antesDe) return cierreAnterior(this.m, this.privadaId, antesDe);
    return this.m.findOne(CierreCaja, { where: { privadaId: this.privadaId }, order: { fecha: 'DESC' } });
  }

  private pendiente(): Promise<Solicitud | null> {
    return this.m.findOneBy(Solicitud, { privadaId: this.privadaId, tipo: 'cierre_ajuste', estado: 'pendiente' });
  }

  /** D-2: saldo a continuar del cierre (columna, D-13) más los netos de los días sin cerrar entre ese cierre y `fecha`. */
  private async arrastre(tz: string, fecha: Fecha, desde: CierreCaja): Promise<SaldoInicial> {
    const dias = await netosPorDia(this.m, this.privadaId, tz, sumarDias(desde.fecha, 1), sumarDias(fecha, -1));
    return saldoInicialDelDia(fecha, { tipo: 'arrastre', ultimoCierre: { fecha: desde.fecha, saldoAContinuar: desde.saldoAContinuarCentavos }, diasSinCerrar: dias });
  }

  /** SCRUM-82: sin cierre anterior, la caja inicial de Configuración más los netos de los días sin cerrar desde que se configuró. */
  private async desdeConfiguracion(tz: string, fecha: Fecha, caja: CajaInicial): Promise<SaldoInicial> {
    const dias = await netosPorDia(this.m, this.privadaId, tz, caja.fecha, sumarDias(fecha, -1));
    return saldoInicialDelDia(fecha, { tipo: 'configuracion', caja: { fecha: caja.fecha, saldoInicial: caja.saldoInicialCentavos }, diasSinCerrar: dias });
  }

  /** Lo que movieron en la caja los días que siguen a `dia`, hasta hoy: quien cierra un día atrasado también tiene ese dinero enfrente al contar. */
  private efectivoPosterior(tz: string, dia: Fecha, hoy: Fecha): Promise<number> {
    return netoEntre(this.m, this.privadaId, tz, dia, hoy);
  }

  /** Spec 053 (D9): el cajero solo consulta y cierra hoy (en la zona de la privada); un día atrasado, supervisor o administrador. */
  private exigirDiaPermitido(dia: Fecha, hoy: Fecha): void {
    if (this.contexto.sesion().rol !== 'cajero' || dia === hoy) return;
    throw new ErrorApi(403, 'SOLO_DIA_DE_HOY', 'Solo puedes ver y cerrar el corte de hoy. Un día atrasado lo cierra un supervisor o un administrador.', { detalles: { fecha: dia, hoy } });
  }

  // --- consulta (API-1) ---

  async dia(fecha: Fecha | undefined): Promise<CierreDiaDto> {
    const p = await this.privada();
    const dia = fecha ?? p.hoy;
    this.exigirDiaPermitido(dia, p.hoy);
    return this.corte(dia, p);
  }

  /** El corte como lo ve quien pregunta. Recibe el `hoy` ya leído: si la medianoche pasa a medio cierre, la respuesta sigue siendo la de ese día. */
  private async corte(dia: Fecha, p: { tz: string; hoy: Fecha }): Promise<CierreDiaDto> {
    const corte = await this.corteCompleto(dia, p);
    return this.contexto.sesion().rol === 'cajero' ? paraCajero(corte) : corte;
  }

  private async corteCompleto(dia: Fecha, { tz, hoy }: { tz: string; hoy: Fecha }): Promise<CierreDiaDto> {
    if (dia > hoy) throw new ErrorApi(422, 'FECHA_FUTURA', 'No se puede consultar ni cerrar un día futuro.', { detalles: { fecha: dia, hoy } });
    const ultimo = await this.ultimoCierre();
    const primero = await this.m.findOne(CierreCaja, { where: { privadaId: this.privadaId }, order: { fecha: 'ASC' } });
    const pendiente = await this.pendiente();
    const cierre = await this.m.findOneBy(CierreCaja, { privadaId: this.privadaId, fecha: dia });
    const inicial = await cajaInicialDe(this.m, this.privadaId);
    const base = { fecha: dia, hoy, cajaConfigurada: ultimo !== null || inicial !== null, ultimoCierreFecha: ultimo?.fecha ?? null, primerCierreFecha: primero?.fecha ?? null, dineroRetenido: await dineroRetenidoDelDia(this.m, this.privadaId, tz, dia),
      anuladosSinAutorizacion: await anuladosSinAutorizacionDelDia(this.m, this.privadaId, tz, dia),
    };

    if (cierre) {
      const resumen = cierre.resumen as unknown as ResumenCierre;
      const snapshot = { ticketIds: resumen.tickets.map((t) => t.id), gastoIds: resumen.gastos.map((g) => g.id), cerradoEn: cierre.cerradoEn };
      const delta = deltaPosterior(cierre.saldoCalculadoCentavos, await movimientosPosteriores(this.m, this.privadaId, tz, dia, snapshot));
      const dto = await this.cierreDto(cierre);
      const ajustePendiente = pendiente?.cierreId === cierre.id ? this.pendienteDto(pendiente, cierre) : null;
      return {
        ...base,
        estado: 'cerrado',
        // El snapshot no cambia al corregir el corte anterior (spec 057): la cifra vigente es la columna.
        saldoInicial: { ...resumen.saldoInicial, centavos: cierre.saldoInicialCentavos },
        efectivoCobradoCentavos: cierre.efectivoCobradoCentavos,
        gastosEfectivoCentavos: cierre.gastosEfectivoCentavos,
        reembolsosEfectivoCentavos: cierre.reembolsosEfectivoCentavos,
        // Inmutables y sin altas después del cierre (409 `DIA_CERRADO`): se leen de la tabla, con lo que el snapshot no guarda.
        reembolsos: reembolsosDto(await reembolsosDelDia(this.m, this.privadaId, tz, dia)),
        esperadoCentavos: cierre.esperadoCentavos,
        ticketsEfectivo: resumen.porMetodo.efectivo.tickets,
        ticketsConSaldo: ticketsConSaldo(await ticketsDelDia(this.m, this.privadaId, tz, dia)),
        gastosRegistrados: resumen.gastos.length,
        gastosCancelados: await gastosCanceladosDelDia(this.m, this.privadaId, tz, dia, snapshot.gastoIds),
        cierre: dto,
        movimientosPosteriores: delta.movimientos.map((x) => ({ tipo: x.tipo, folio: x.folio, metodo: x.metodo, montoCentavos: x.montoCentavos, en: x.en, hora: x.hora, efectoCentavos: x.efectoCentavos })),
        efectoPosteriorCentavos: delta.efectoCentavos,
        // Spec 053: con desglose el saldo sale de lo contado; un movimiento posterior no sugiere otro.
        saldoConMovimientosCentavos: cierre.contadoDesglose ? cierre.saldoAContinuarCentavos : delta.saldoConMovimientosCentavos,
        efectivoPosteriorCentavos: null,
        ajustePendiente,
        esUltimoCierre: ultimo?.id === cierre.id,
        original: originalDe(cierre, dto.corregido),
        saldoInicialCorregido: await saldoInicialCorregidoDe(this.m, cierre),
        ...(this.contexto.sesion().rol === 'administrador' ? { corregible: corregibleDe(cierre, await siguienteCierre(this.m, this.privadaId, dia), ajustePendiente !== null) } : {}),
      };
    }

    const tickets = await ticketsDelDia(this.m, this.privadaId, tz, dia);
    const gastos = await gastosRegistradosDelDia(this.m, this.privadaId, tz, dia);
    const reembolsos = await reembolsosDelDia(this.m, this.privadaId, tz, dia);
    const efectivo = tickets.filter((t) => t.metodo === 'efectivo' && t.totalCentavos > 0);
    const efectivoCobradoCentavos = efectivo.reduce((s, t) => s + t.totalCentavos, 0);
    const gastosEfectivoCentavos = gastos.reduce((s, g) => s + g.montoCentavos, 0);
    const reembolsosEfectivoCentavos = reembolsosEnEfectivo(reembolsos);
    const fueraDeOrden = ultimo !== null ? ultimo.fecha > dia : inicial !== null && dia < inicial.fecha;
    // Fuera de orden se muestra con el arrastre del cierre anterior a ese día, si lo hay; antes del primer cierre, solo desde que se configuró la caja.
    const desde = fueraDeOrden ? await this.ultimoCierre(dia) : ultimo;
    const saldoInicial = desde ? await this.arrastre(tz, dia, desde) : inicial && dia >= inicial.fecha ? await this.desdeConfiguracion(tz, dia, inicial) : null;
    return {
      ...base,
      estado: fueraDeOrden ? 'fueraDeOrden' : 'abierto',
      saldoInicial,
      efectivoCobradoCentavos,
      gastosEfectivoCentavos,
      reembolsosEfectivoCentavos,
      reembolsos: reembolsosDto(reembolsos),
      esperadoCentavos: saldoInicial
        ? esperadoDelDia({ saldoInicial: saldoInicial.centavos, efectivoCobrado: efectivoCobradoCentavos, gastosEfectivo: gastosEfectivoCentavos, reembolsos }).esperado
        : null,
      ticketsEfectivo: efectivo.length,
      ticketsConSaldo: ticketsConSaldo(tickets),
      gastosRegistrados: gastos.length,
      gastosCancelados: await gastosCanceladosDelDia(this.m, this.privadaId, tz, dia),
      cierre: null,
      movimientosPosteriores: [],
      efectoPosteriorCentavos: 0,
      saldoConMovimientosCentavos: null,
      efectivoPosteriorCentavos: fueraDeOrden ? null : await this.efectivoPosterior(tz, dia, hoy),
      // Un ajuste pendiente (siempre del último cierre) impide cerrar el día siguiente (D-6).
      ajustePendiente: !fueraDeOrden && pendiente && ultimo ? this.pendienteDto(pendiente, ultimo) : null,
      esUltimoCierre: false,
      original: null,
      saldoInicialCorregido: null,
    };
  }

  // --- cerrar ---

  async cerrar(d: CerrarDiaDto): Promise<CierreDiaDto> {
    const s = this.contexto.sesion();
    // D-7, D-11: el candado exclusivo va antes de leer nada; el esperado se compara ya dentro de él.
    await candadoCierreExclusivo(this.m, this.privadaId);
    const { tz, hoy } = await this.privada();
    this.exigirDiaPermitido(d.fecha, hoy);
    if (await this.m.existsBy(CierreCaja, { privadaId: this.privadaId, fecha: d.fecha })) throw DIA_CERRADO(d.fecha);
    const ultimo = await this.ultimoCierre();
    const inicial = ultimo === null ? await cajaInicialDe(this.m, this.privadaId) : null;
    validarFechaCierre(d.fecha, hoy, ultimo?.fecha ?? null, inicial?.fecha ?? null);
    const pendiente = await this.pendiente();
    if (pendiente) {
      throw new ErrorApi(409, 'AJUSTE_PENDIENTE', 'El ajuste de saldo del último cierre espera la autorización de un administrador; no se puede cerrar este día todavía.', {
        detalles: { solicitudId: pendiente.id },
      });
    }

    // SCRUM-82: el dinero con el que empieza la caja se cuenta en Configuración, no aquí; el primer cierre lo hace cualquiera que pueda cerrar ese día.
    if (!ultimo && !inicial) throw CAJA_SIN_CONFIGURAR('corte');
    const saldoInicial = ultimo ? await this.arrastre(tz, d.fecha, ultimo) : await this.desdeConfiguracion(tz, d.fecha, inicial as CajaInicial);

    // Una sola lectura de tickets y gastos: las sumas salen de las mismas filas que el snapshot (cuadran por construcción).
    const tickets = await ticketsDelDia(this.m, this.privadaId, tz, d.fecha);
    const gastos = await gastosRegistradosDelDia(this.m, this.privadaId, tz, d.fecha);
    const reembolsos = await reembolsosDelDia(this.m, this.privadaId, tz, d.fecha);
    const efectivoCobrado = tickets.filter((t) => t.metodo === 'efectivo').reduce((x, t) => x + t.totalCentavos, 0);
    const gastosEfectivo = gastos.reduce((x, g) => x + g.montoCentavos, 0);
    const { reembolsosEfectivo, esperado } = esperadoDelDia({ saldoInicial: saldoInicial.centavos, efectivoCobrado, gastosEfectivo, reembolsos });
    if (esperado !== d.esperadoCentavos) {
      throw new ErrorApi(409, 'CIFRAS_CAMBIARON', 'Entraron movimientos mientras revisabas. Revisa las cifras nuevas antes de cerrar.', {
        detalles: { esperadoCentavos: esperado, declaradoCentavos: d.esperadoCentavos },
      });
    }
    const cifras = calcularCierre({
      saldoInicial: saldoInicial.centavos, efectivoCobrado, gastosEfectivo, reembolsosEfectivo, contado: d.contadoCentavos, retiroBanco: d.retiroBancoCentavos, observaciones: d.observaciones,
      contadoDesglose: d.contadoDesglose ? desgloseDe('contadoDesglose', d.contadoDesglose) : null,
      retiroDesglose: d.retiroDesglose ? desgloseDe('retiroDesglose', d.retiroDesglose) : null, retiroRecibe: d.retiroRecibe,
    });
    await exigirCierreSinNegativo(this.m, this.privadaId, { fecha: d.fecha, saldoAContinuarCentavos: cifras.saldoAContinuar }, { tz, hoy }); // SCRUM-79
    const resumen = construirResumen({
      fecha: d.fecha, saldoInicial, cifras, tickets, gastos,
      reembolsos: reembolsos.map((x) => ({ id: x.id, metodo: x.metodo, montoCentavos: x.montoCentavos, concepto: x.concepto, ticketIds: x.ticketIds })),
    });
    let id: string;
    try {
      id = (await this.m.insert(CierreCaja, {
        empresaId: s.empresaId as string, privadaId: this.privadaId, fecha: d.fecha, creadoPor: s.usuarioId, cerradoPor: s.usuarioId,
        saldoInicialCentavos: cifras.saldoInicial, efectivoCobradoCentavos: cifras.efectivoCobrado, gastosEfectivoCentavos: cifras.gastosEfectivo,
        reembolsosEfectivoCentavos: cifras.reembolsosEfectivo ?? 0,
        esperadoCentavos: cifras.esperado, contadoCentavos: cifras.contado, diferenciaCentavos: cifras.diferencia, retiroBancoCentavos: cifras.retiroBanco,
        saldoCalculadoCentavos: cifras.saldoCalculado, ajusteSaldoCentavos: 0, saldoAContinuarCentavos: cifras.saldoAContinuar,
        observaciones: cifras.observaciones, resumen: resumen as object,
        contadoDesglose: cifras.desglose.contado, retiroDesglose: cifras.desglose.retiro, retiroRecibe: cifras.desglose.retiroRecibe,
      })).identifiers[0].id as string;
    } catch (e) {
      // Con el candado no debería pasar; `cierres_caja_fecha_uq` es la última defensa (D-3).
      if (esDuplicado(e)) throw DIA_CERRADO(d.fecha);
      throw e;
    }
    await this.bitacora.registrar({
      entidad: 'cierre', entidadId: id, privadaId: this.privadaId, accion: 'cerrar',
      despues: { fecha: d.fecha, origenSaldoInicial: saldoInicial.origen, ...cifras },
    });
    return this.corte(d.fecha, { tz, hoy });
  }

  // --- ajustar (D-6) ---

  async ajustar(id: string, d: AjusteCierreDto): Promise<CierreDiaDto> {
    const s = this.contexto.sesion();
    await candadoCierreExclusivo(this.m, this.privadaId);
    const cierre = await this.m.findOneBy(CierreCaja, { id, privadaId: this.privadaId });
    if (!cierre) throw NO_ENCONTRADO();
    // SCRUM-91: el ajuste es acumulado; calculado sobre un corte que ya cambió, borraría lo que guardó otra persona. Sin versión, vio el corte recién cerrado.
    if ((d.versionVista ?? 1) !== cierre.version) throw CIFRAS_CAMBIARON();
    // Valida motivo y monto antes de las reglas de estado: un ajuste sin motivo es 422 aunque haya otro pendiente.
    const antes = cifrasDe(cierre);
    const { cifras, motivo } = ajustarSaldo(antes, d.ajusteCentavos, d.motivo, d.ajusteDesglose ? desgloseDe('ajusteDesglose', d.ajusteDesglose, true) : null);
    // Un ajuste en 0 de un cierre con desglose se guarda en la solicitud como `{}`: al autorizarlo se vuelve a exigir el desglose.
    const ajusteDesglose: Desglose | null = cifras.desglose ? cifras.desglose.ajuste ?? {} : null;
    const movimiento = movimientoDelAjuste(antes, cifras);
    const ultimo = await this.ultimoCierre();
    if (ultimo?.id !== cierre.id) {
      throw new ErrorApi(409, 'NO_ES_ULTIMO_CIERRE', 'Solo se ajusta el último cierre.', { detalles: { ultimoCierreFecha: ultimo?.fecha ?? null } });
    }
    if (mismoAjuste(antes, cifras)) {
      throw new ErrorApi(422, 'AJUSTE_SIN_CAMBIO', 'Es igual al saldo a continuar actual: no hay nada que cambiar.');
    }
    const pendiente = await this.pendiente();
    if (pendiente) throw new ErrorApi(409, 'SOLICITUD_PENDIENTE', 'Este cierre ya tiene un ajuste de saldo pendiente de autorizar.', { detalles: { solicitudId: pendiente.id } });
    await exigirEfectivoDelAjuste(this.m, await this.privada(), cierre, cifras.saldoAContinuar);

    if (puedeAutorizar('cierre.modificar', s.rol)) {
      // Spec 035 (R3): el ajuste directo del administrador deja además su solicitud ya aprobada, para que salga en el Historial. Corre bajo
      // el candado exclusivo `cierre:` y sin pendiente (arriba): no hay nada que esperar ni que choque con el único parcial de pendientes.
      const solicitudId = (await this.m.insert(Solicitud, {
        empresaId: s.empresaId as string, privadaId: this.privadaId, tipo: 'cierre_ajuste', ...resueltaAlNacer(s.usuarioId), cierreId: cierre.id,
        montoCentavos: d.ajusteCentavos, ajusteDesglose, ...movimiento, motivo, solicitadaPor: s.usuarioId, registroDineroPor: null, creadoPor: s.usuarioId,
      })).identifiers[0].id as string;
      await this.bitacora.registrar({
        entidad: 'solicitud', entidadId: solicitudId, privadaId: this.privadaId, accion: 'solicitar_ajuste_cierre',
        despues: { cierreId: cierre.id, fecha: cierre.fecha, ajusteCentavos: d.ajusteCentavos }, motivo,
      });
      await aplicarAjuste(this.m, this.bitacora, cierre, { ajusteCentavos: d.ajusteCentavos, ajusteDesglose, motivo, solicitadoPor: s.usuarioId, autorizoId: s.usuarioId });
      await registrarAprobacionAutomatica(this.bitacora, { solicitudId, privadaId: this.privadaId, usuarioId: s.usuarioId, motivo, despues: { cierreId: cierre.id, fecha: cierre.fecha, ajusteCentavos: d.ajusteCentavos } });
    } else if (puedeSolicitar('cierre.modificar', s.rol)) {
      let solicitudId: string;
      try {
        // Sin `registro_dinero_por`: nadie "cobró" el ajuste; lo autoriza siempre un administrador (D-T5) distinto de quien lo pidió.
        solicitudId = (await this.m.insert(Solicitud, {
          empresaId: s.empresaId as string, privadaId: this.privadaId, tipo: 'cierre_ajuste', estado: 'pendiente', cierreId: cierre.id,
          montoCentavos: d.ajusteCentavos, ajusteDesglose, ...movimiento, motivo, solicitadaPor: s.usuarioId, registroDineroPor: null, creadoPor: s.usuarioId,
        })).identifiers[0].id as string;
      } catch (e) {
        if (esDuplicado(e)) throw new ErrorApi(409, 'SOLICITUD_PENDIENTE', 'Este cierre ya tiene un ajuste de saldo pendiente de autorizar.');
        throw e;
      }
      await this.bitacora.registrar({
        entidad: 'solicitud', entidadId: solicitudId, privadaId: this.privadaId, accion: 'solicitar_ajuste_cierre',
        despues: { cierreId: cierre.id, fecha: cierre.fecha, ajusteCentavos: d.ajusteCentavos }, motivo,
      });
    } else {
      throw new ErrorApi(403, 'SIN_PERMISO', 'No tienes permiso para esta acción.');
    }
    return this.dia(cierre.fecha);
  }

  // --- corregir (spec 057) ---

  /** El corte que se corrige y el que recibe el cambio. */
  private async paraCorregir(id: string): Promise<{ cierre: CierreCaja; siguiente: CierreCaja | null }> {
    const cierre = await this.m.findOneBy(CierreCaja, { id, privadaId: this.privadaId });
    if (!cierre) throw NO_ENCONTRADO();
    return { cierre, siguiente: await siguienteCierre(this.m, this.privadaId, cierre.fecha) };
  }

  /** Un ajuste por autorizar de ESE corte lo bloquea; el de otro no. */
  private async sinAjustePendiente(c: CierreCaja): Promise<void> {
    const pendiente = await this.pendiente();
    if (pendiente?.cierreId === c.id) throw new ErrorApi(409, 'SOLICITUD_PENDIENTE', 'Este corte tiene un ajuste de saldo pendiente de autorizar. Resuélvelo antes de corregir.', { detalles: { solicitudId: pendiente.id } });
  }

  async vistaCorreccion(id: string, d: CorreccionDto): Promise<VistaCorreccionDto> {
    // Compartido: las cifras salen de varias lecturas y no se mueven entre una y otra; los cobros y los gastos siguen.
    await candadoCierreCompartido(this.m, this.privadaId);
    const { cierre, siguiente } = await this.paraCorregir(id);
    await this.sinAjustePendiente(cierre);
    const p = await this.privada();
    const c = await calcularCorreccion(this.m, p, cierre, siguiente, d);
    const hoy = siguiente || cierre.fecha >= p.hoy ? null : await this.corteCompleto(p.hoy, p);
    return vistaCorreccion(c, hoy && { fecha: p.hoy, saldoInicialCentavos: hoy.saldoInicial?.centavos as number, esperadoCentavos: hoy.esperadoCentavos as number });
  }

  /** Con `Idempotency-Key`, como un gasto: la misma llave no corrige dos veces. */
  async corregir(id: string, d: GuardarCorreccionDto, llave: string | undefined): Promise<CierreDiaDto> {
    if (!llave || llave.length > 100) throw invalido('Idempotency-Key', 'Falta la cabecera Idempotency-Key (hasta 100 caracteres).');
    await candadoCierreExclusivo(this.m, this.privadaId);
    const { cierre, siguiente } = await this.paraCorregir(id);
    const motivo = (d.motivo ?? '').trim();
    const previa = await this.m.findOneBy(CierreCorreccion, { privadaId: this.privadaId, idempotencyKey: llave });
    if (previa) {
      const misma = previa.cierreId === id && previa.montoCentavos === d.correccionCentavos && previa.motivo === motivo && mismoDesglose(previa.desglose, desgloseDe('desglose', d.desglose ?? [], true));
      if (!misma) throw invalido('Idempotency-Key', 'Esa llave ya se usó en otra corrección.');
      return this.dia(cierre.fecha);
    }
    if (d.versionVista !== cierre.version || d.siguienteVista?.cierreId !== siguiente?.id || d.siguienteVista?.version !== siguiente?.version) throw CIFRAS_CAMBIARON();
    await this.sinAjustePendiente(cierre);
    if (motivo === '') throw new ErrorApi(422, 'MOTIVO_REQUERIDO', 'Escribe el motivo de la corrección.');
    const c = await calcularCorreccion(this.m, await this.privada(), cierre, siguiente, d);
    await guardarCorreccion(this.m, this.bitacora, c, { motivo, llave, usuarioId: this.contexto.sesion().usuarioId });
    return this.dia(cierre.fecha);
  }

  // --- armado ---

  private pendienteDto(sol: Solicitud, cierre: CierreCaja): AjustePendienteDto {
    return { solicitudId: sol.id, cierreId: cierre.id, cierreFecha: cierre.fecha, ajusteCentavos: sol.montoCentavos as number, ...(sol.ajusteDesglose ? { ajusteDesglose: filasDesglose(sol.ajusteDesglose) } : {}), ...movimientoDto(sol) };
  }

  private async cierreDto(c: CierreCaja): Promise<CierreDto> {
    const ids = [c.cerradoPor, c.ajusteSolicitadoPor, c.ajusteAutorizoPor].filter((x): x is string => !!x);
    const usuarios = await this.m.find(Usuario, { where: { id: In(ids) } });
    const persona = (id: string) => ({ id, nombre: usuarios.find((u) => u.id === id)?.nombre ?? '' });
    const cifras: CifrasCierre = cifrasDe(c);
    const correcciones = await correccionesDe(this.m, c);
    const saldo = saldoDe(cifras);
    // Todo ajuste deja su solicitud (spec 035): la última aprobada es la del ajuste vigente. Uno de antes no la tiene, o no trae su movimiento.
    const aplicada = c.motivoAjuste ? await this.m.findOne(Solicitud, { where: { privadaId: this.privadaId, cierreId: c.id, tipo: 'cierre_ajuste', estado: 'aprobada' }, order: { resueltaEn: 'DESC' } }) : null;
    return {
      id: c.id, fecha: c.fecha, contadoCentavos: cifras.contado, diferenciaCentavos: cifras.diferencia, retiroBancoCentavos: cifras.retiroBanco,
      saldoCalculadoCentavos: cifras.saldoCalculado, ajusteSaldoCentavos: cifras.ajusteSaldo, saldoAContinuarCentavos: cifras.saldoAContinuar,
      observaciones: c.observaciones, cerradoPor: persona(c.cerradoPor), cerradoEn: c.cerradoEn.toISOString(),
      ajuste: c.motivoAjuste
        ? { motivo: c.motivoAjuste, solicitadoPor: persona(c.ajusteSolicitadoPor as string), autorizoPor: persona(c.ajusteAutorizoPor as string), en: (c.ajustadoEn as Date).toISOString(), ...movimientoDto(aplicada) }
        : null,
      contadoDesglose: cifras.desglose ? filasDesglose(cifras.desglose.contado) : null,
      retiroDesglose: cifras.desglose?.retiro ? filasDesglose(cifras.desglose.retiro) : null,
      retiroRecibe: cifras.desglose?.retiroRecibe ?? null,
      ajusteDesglose: cifras.desglose?.ajuste ? filasDesglose(cifras.desglose.ajuste) : null,
      saldoDesglose: saldo && filasDesglose(saldo),
      version: c.version, corregido: correcciones.length > 0, correccionCentavos: c.correccionCentavos, correccionDesglose: filasDesglose(c.correccionDesglose ?? {}), correcciones,
    };
  }
}
