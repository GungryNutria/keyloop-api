import { Inject, Injectable } from '@nestjs/common';
import { In, LessThan, QueryFailedError } from 'typeorm';
import type { Config } from '../../comun/config';
import { ErrorApi } from '../../comun/error-api';
import { hoyEnZona } from '../../comun/hoy';
import {
  ajustarSaldo, calcularCierre, construirResumen, deltaPosterior, esperadoDelDia, mismoAjuste, reembolsosEnEfectivo, saldoInicialDelDia, validarFechaCierre,
  type CifrasCierre, type ResumenCierre, type SaldoInicial,
} from '../../core/cierre';
import { desgloseDe, filasDesglose, saldoDesglose, type Desglose } from '../../core/denominaciones';
import type { Fecha } from '../../core/meses';
import { puedeAutorizar, puedeSolicitar } from '../../core/matriz';
import { ContextoSolicitud } from '../../db/contexto-solicitud';
import { CONFIG } from '../../db/db.module';
import { CierreCaja, Privada, Solicitud, Usuario } from '../../db/entidades';
import { BitacoraService } from '../bitacora/bitacora.service';
import { candadoCierreExclusivo } from '../gastos/cierre-del-dia';
import { registrarAprobacionAutomatica, resueltaAlNacer } from '../solicitudes/autoaprobacion';
import { aplicarAjuste, cifrasDe } from './ajuste';
import type { AjusteCierreDto, AjustePendienteDto, CerrarDiaDto, CierreDiaDto, CierreDto } from './cierres.dto';
import {
  anuladosSinAutorizacionDelDia, dineroRetenidoDelDia, gastosCanceladosDelDia, gastosRegistradosDelDia, movimientosPosteriores, netosPorDia, reembolsosDelDia, reembolsosDto, ticketsConSaldo, ticketsDelDia,
} from './movimientos';

const NO_ENCONTRADO = () => new ErrorApi(404, 'NO_ENCONTRADO', 'No se encontró lo que buscas.');
const esDuplicado = (e: unknown): boolean => e instanceof QueryFailedError && (e.driverError as { code?: string }).code === '23505';
const DIA_CERRADO = (fecha: string) => new ErrorApi(409, 'DIA_CERRADO', 'Ese día ya está cerrado.', { detalles: { fecha } });
/** El día anterior o siguiente de una fecha AAAA-MM-DD (aritmética en UTC: sin horario de verano). */
const sumarDias = (f: Fecha, n: number): Fecha => new Date(Date.parse(`${f}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/**
 * Spec 053 (D9, mínimo privilegio): el cajero recibe las cifras del corte sin los nombres de titulares ni de quien autorizó y sin el dinero
 * retenido, que es informativo y no entra en ninguna suma. «Anulados y cobrados de nuevo sin autorización» sí la ve completa (D7). Del ajuste
 * no recibe nada (D6): solo el saldo real y, si hay uno pendiente, la fecha del cierre que le impide cerrar.
 */
const paraCajero = (c: CierreDiaDto): CierreDiaDto => ({
  ...c,
  dineroRetenido: [],
  reembolsos: c.reembolsos.map((x) => ({ ...x, titularNombre: null, autorizoPor: null })),
  cierre: c.cierre && { ...c.cierre, ajusteSaldoCentavos: null, ajuste: null, ajusteDesglose: null },
  ajustePendiente: c.ajustePendiente && { cierreFecha: c.ajustePendiente.cierreFecha },
  efectivoPosteriorCentavos: null,
});

/**
 * Cierre de caja del día y privada (spec 011). Concurrencia (D-7): cerrar y ajustar toman el candado EXCLUSIVO `cierre:` antes de leer
 * nada; el alta de un gasto toma el COMPARTIDO, así que no hay gastos a medias durante un cierre. Los cobros no se bloquean (Q3): uno
 * que entra después de leer el snapshot sale como movimiento posterior.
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
    return this.m.findOne(CierreCaja, { where: { privadaId: this.privadaId, ...(antesDe ? { fecha: LessThan(antesDe) } : {}) }, order: { fecha: 'DESC' } });
  }

  private pendiente(): Promise<Solicitud | null> {
    return this.m.findOneBy(Solicitud, { privadaId: this.privadaId, tipo: 'cierre_ajuste', estado: 'pendiente' });
  }

  /** D-2: saldo a continuar del cierre (columna, D-13) más los netos de los días sin cerrar entre ese cierre y `fecha`. */
  private async arrastre(tz: string, fecha: Fecha, desde: CierreCaja): Promise<SaldoInicial> {
    const dias = await netosPorDia(this.m, this.privadaId, tz, sumarDias(desde.fecha, 1), sumarDias(fecha, -1));
    return saldoInicialDelDia(fecha, { tipo: 'arrastre', ultimoCierre: { fecha: desde.fecha, saldoAContinuar: desde.saldoAContinuarCentavos }, diasSinCerrar: dias });
  }

  /** Lo que movieron en la caja los días que siguen a `dia`, hasta hoy: quien cierra un día atrasado también tiene ese dinero enfrente al contar. */
  private async efectivoPosterior(tz: string, dia: Fecha, hoy: Fecha): Promise<number> {
    const dias = await netosPorDia(this.m, this.privadaId, tz, sumarDias(dia, 1), hoy);
    return dias.reduce((s, d) => s + d.efectivoCobrado - d.gastosEfectivo - (d.reembolsosEfectivo ?? 0), 0);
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
    const base = { fecha: dia, hoy, ultimoCierreFecha: ultimo?.fecha ?? null, primerCierreFecha: primero?.fecha ?? null, dineroRetenido: await dineroRetenidoDelDia(this.m, this.privadaId, tz, dia),
      anuladosSinAutorizacion: await anuladosSinAutorizacionDelDia(this.m, this.privadaId, tz, dia),
    };

    if (cierre) {
      const resumen = cierre.resumen as unknown as ResumenCierre;
      const snapshot = { ticketIds: resumen.tickets.map((t) => t.id), gastoIds: resumen.gastos.map((g) => g.id), cerradoEn: cierre.cerradoEn };
      const delta = deltaPosterior(cierre.saldoCalculadoCentavos, await movimientosPosteriores(this.m, this.privadaId, tz, dia, snapshot));
      return {
        ...base,
        estado: 'cerrado',
        requiereSaldoInicial: false,
        saldoInicial: resumen.saldoInicial,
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
        cierre: await this.cierreDto(cierre),
        movimientosPosteriores: delta.movimientos.map((x) => ({ tipo: x.tipo, folio: x.folio, metodo: x.metodo, montoCentavos: x.montoCentavos, en: x.en, hora: x.hora, efectoCentavos: x.efectoCentavos })),
        efectoPosteriorCentavos: delta.efectoCentavos,
        // Spec 053: con desglose el saldo sale de lo contado; un movimiento posterior no sugiere otro.
        saldoConMovimientosCentavos: cierre.contadoDesglose ? cierre.saldoAContinuarCentavos : delta.saldoConMovimientosCentavos,
        efectivoPosteriorCentavos: null,
        ajustePendiente: pendiente?.cierreId === cierre.id ? this.pendienteDto(pendiente, cierre) : null,
        esUltimoCierre: ultimo?.id === cierre.id,
      };
    }

    const tickets = await ticketsDelDia(this.m, this.privadaId, tz, dia);
    const gastos = await gastosRegistradosDelDia(this.m, this.privadaId, tz, dia);
    const reembolsos = await reembolsosDelDia(this.m, this.privadaId, tz, dia);
    const efectivo = tickets.filter((t) => t.metodo === 'efectivo' && t.totalCentavos > 0);
    const efectivoCobradoCentavos = efectivo.reduce((s, t) => s + t.totalCentavos, 0);
    const gastosEfectivoCentavos = gastos.reduce((s, g) => s + g.montoCentavos, 0);
    const reembolsosEfectivoCentavos = reembolsosEnEfectivo(reembolsos);
    const fueraDeOrden = ultimo !== null && ultimo.fecha > dia;
    // Fuera de orden se muestra con el arrastre del cierre anterior a ese día, si lo hay; antes del primer cierre no hay saldo inicial.
    const desde = fueraDeOrden ? await this.ultimoCierre(dia) : ultimo;
    const saldoInicial = desde ? await this.arrastre(tz, dia, desde) : null;
    return {
      ...base,
      estado: fueraDeOrden ? 'fueraDeOrden' : 'abierto',
      requiereSaldoInicial: ultimo === null,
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
    validarFechaCierre(d.fecha, hoy, ultimo?.fecha ?? null);
    const pendiente = await this.pendiente();
    if (pendiente) {
      throw new ErrorApi(409, 'AJUSTE_PENDIENTE', 'El ajuste de saldo del último cierre espera la autorización de un administrador; no se puede cerrar este día todavía.', {
        detalles: { solicitudId: pendiente.id },
      });
    }

    let saldoInicial: SaldoInicial;
    if (ultimo === null) {
      // R-3: el primer cierre lo hace un administrador, capturando el saldo inicial una sola vez.
      if (s.rol !== 'administrador') {
        throw new ErrorApi(403, 'SIN_PERMISO', 'El primer cierre lo hace un administrador, porque hay que capturar el saldo inicial.', { detalles: { rolRequerido: ['administrador'] } });
      }
      if (d.saldoInicialCentavos === undefined) throw new ErrorApi(422, 'SALDO_INICIAL_REQUERIDO', 'Es el primer cierre: captura el saldo inicial de la caja.');
      saldoInicial = saldoInicialDelDia(d.fecha, { tipo: 'captura', saldoInicial: d.saldoInicialCentavos });
    } else {
      if (d.saldoInicialCentavos !== undefined) throw new ErrorApi(422, 'SALDO_INICIAL_NO_APLICA', 'El saldo inicial se arrastra del cierre anterior; solo se captura en el primer cierre.');
      saldoInicial = await this.arrastre(tz, d.fecha, ultimo);
    }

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
        contadoDesglose: cifras.desglose?.contado ?? null, retiroDesglose: cifras.desglose?.retiro ?? null, retiroRecibe: cifras.desglose?.retiroRecibe ?? null,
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
    // Valida motivo y monto antes de las reglas de estado: un ajuste sin motivo es 422 aunque haya otro pendiente.
    const antes = cifrasDe(cierre);
    const { cifras, motivo } = ajustarSaldo(antes, d.ajusteCentavos, d.motivo, d.ajusteDesglose ? desgloseDe('ajusteDesglose', d.ajusteDesglose, true) : null);
    // Un ajuste en 0 de un cierre con desglose se guarda en la solicitud como `{}`: al autorizarlo se vuelve a exigir el desglose.
    const ajusteDesglose: Desglose | null = cifras.desglose ? cifras.desglose.ajuste ?? {} : null;
    const ultimo = await this.ultimoCierre();
    if (ultimo?.id !== cierre.id) {
      throw new ErrorApi(409, 'NO_ES_ULTIMO_CIERRE', 'Solo se ajusta el último cierre.', { detalles: { ultimoCierreFecha: ultimo?.fecha ?? null } });
    }
    if (mismoAjuste(antes, cifras)) {
      throw new ErrorApi(422, 'AJUSTE_SIN_CAMBIO', 'Es igual al saldo a continuar actual: no hay nada que cambiar.');
    }
    const pendiente = await this.pendiente();
    if (pendiente) throw new ErrorApi(409, 'SOLICITUD_PENDIENTE', 'Este cierre ya tiene un ajuste de saldo pendiente de autorizar.', { detalles: { solicitudId: pendiente.id } });

    if (puedeAutorizar('cierre.modificar', s.rol)) {
      // Spec 035 (R3): el ajuste directo del administrador deja además su solicitud ya aprobada, para que salga en el Historial. Corre bajo
      // el candado exclusivo `cierre:` y sin pendiente (arriba): no hay nada que esperar ni que choque con el único parcial de pendientes.
      const solicitudId = (await this.m.insert(Solicitud, {
        empresaId: s.empresaId as string, privadaId: this.privadaId, tipo: 'cierre_ajuste', ...resueltaAlNacer(s.usuarioId), cierreId: cierre.id,
        montoCentavos: d.ajusteCentavos, ajusteDesglose, motivo, solicitadaPor: s.usuarioId, registroDineroPor: null, creadoPor: s.usuarioId,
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
          montoCentavos: d.ajusteCentavos, ajusteDesglose, motivo, solicitadaPor: s.usuarioId, registroDineroPor: null, creadoPor: s.usuarioId,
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

  // --- armado ---

  private pendienteDto(sol: Solicitud, cierre: CierreCaja): AjustePendienteDto {
    return { solicitudId: sol.id, cierreId: cierre.id, cierreFecha: cierre.fecha, ajusteCentavos: sol.montoCentavos as number, ...(sol.ajusteDesglose ? { ajusteDesglose: filasDesglose(sol.ajusteDesglose) } : {}) };
  }

  private async cierreDto(c: CierreCaja): Promise<CierreDto> {
    const ids = [c.cerradoPor, c.ajusteSolicitadoPor, c.ajusteAutorizoPor].filter((x): x is string => !!x);
    const usuarios = await this.m.find(Usuario, { where: { id: In(ids) } });
    const persona = (id: string) => ({ id, nombre: usuarios.find((u) => u.id === id)?.nombre ?? '' });
    const cifras: CifrasCierre = cifrasDe(c);
    return {
      id: c.id, fecha: c.fecha, contadoCentavos: cifras.contado, diferenciaCentavos: cifras.diferencia, retiroBancoCentavos: cifras.retiroBanco,
      saldoCalculadoCentavos: cifras.saldoCalculado, ajusteSaldoCentavos: cifras.ajusteSaldo, saldoAContinuarCentavos: cifras.saldoAContinuar,
      observaciones: c.observaciones, cerradoPor: persona(c.cerradoPor), cerradoEn: c.cerradoEn.toISOString(),
      ajuste: c.motivoAjuste
        ? { motivo: c.motivoAjuste, solicitadoPor: persona(c.ajusteSolicitadoPor as string), autorizoPor: persona(c.ajusteAutorizoPor as string), en: (c.ajustadoEn as Date).toISOString() }
        : null,
      contadoDesglose: cifras.desglose ? filasDesglose(cifras.desglose.contado) : null,
      retiroDesglose: cifras.desglose?.retiro ? filasDesglose(cifras.desglose.retiro) : null,
      retiroRecibe: cifras.desglose?.retiroRecibe ?? null,
      ajusteDesglose: cifras.desglose?.ajuste ? filasDesglose(cifras.desglose.ajuste) : null,
      saldoDesglose: cifras.desglose ? filasDesglose(saldoDesglose(cifras.desglose.contado, cifras.desglose.retiro, cifras.desglose.ajuste)) : null,
    };
  }
}
