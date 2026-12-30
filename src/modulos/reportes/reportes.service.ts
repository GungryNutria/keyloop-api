import { Inject, Injectable } from '@nestjs/common';
import type { Config } from '../../comun/config';
import { ErrorApi } from '../../comun/error-api';
import { hoyEnZona } from '../../comun/hoy';
import { deltaPosterior, reembolsosDelResumen, reembolsosEnEfectivo, type ResumenCierre } from '../../core/cierre';
import { filasDesglose, saldoDesglose } from '../../core/denominaciones';
import { sumarDias, ultimoDiaDelMes, type Fecha } from '../../core/meses';
import type { Metodo } from '../../core/tipos';
import { ContextoSolicitud } from '../../db/contexto-solicitud';
import { CONFIG } from '../../db/db.module';
import { CierreCaja, CierreCorreccion, Empresa, Privada, Usuario } from '../../db/entidades';
import { originalDe, saldoInicialCorregidoDe } from '../cierres/correccion';
import { cajaInicialDe } from '../cierres/efectivo';
import { anuladosSinAutorizacionDelDia, cortesPorDia, dineroRetenidoDelDia, movimientosPosteriores, primerCorte, reembolsosDelDia, reembolsosDto } from '../cierres/movimientos';
import { armarReporte } from './armar';
import { armarPeriodo } from './armar-periodo';
import { ajustesDelMes, cargoServicioPorDia, datosDesde, gastosDelDia, gastosPorDia, ingresosPorDia, ivaPorDia, reembolsosPorDia, ticketsDelDia } from './consultas';
import { periodoImprimible } from './pdf/periodo-imprimible';
import { renderizarReporte } from './pdf/renderizador';
import { renderizarPeriodo } from './pdf/renderizador-periodo';
import { reporteImprimible } from './pdf/reporte-imprimible';
import type { ReportePeriodoDto } from './periodo.dto';
import type { EfectivoEnCajaDto, ReporteCierreDto } from './reportes.dto';

/** `HH:mm` de un instante en la zona de la privada. */
const horaLocal = (d: Date, tz: string): string => new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d);
/** `AAAA-MM-DD` de un instante en la zona de la privada. */
const fechaLocal = (d: Date, tz: string): Fecha => d.toLocaleDateString('en-CA', { timeZone: tz });

/**
 * Reporte de cierre de caja (spec 012): siempre se recalcula en vivo (D-8). Del cierre (011) solo sale "Efectivo en caja" y, en vivo,
 * sus movimientos posteriores. El PDF se arma con estos mismos datos (R-9: una sola fuente).
 */
@Injectable()
export class ReportesService {
  constructor(
    private readonly contexto: ContextoSolicitud,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  private get m() {
    return this.contexto.manager();
  }

  async cierre(fecha: Fecha | undefined): Promise<ReporteCierreDto> {
    const privadaId = this.contexto.sesion().privadaActivaId as string;
    const privada = await this.m.findOneByOrFail(Privada, { id: privadaId });
    const tz = privada.zonaHoraria;
    const hoy = hoyEnZona(tz, this.config.keyloopHoy);
    const dia = fecha ?? hoy;
    if (dia > hoy) throw new ErrorApi(422, 'FECHA_FUTURA', 'No se puede consultar un día futuro.', { detalles: { fecha: dia, hoy } });
    const ytdDesde = `${dia.slice(0, 4)}-01-01`;

    const empresa = await this.m.findOneBy(Empresa, { id: privada.empresaId });
    const desde = await datosDesde(this.m, privadaId, tz);
    const ingresos = await ingresosPorDia(this.m, privadaId, tz, ytdDesde, dia);
    const gastos = await gastosPorDia(this.m, privadaId, tz, ytdDesde, dia);
    const tickets = await ticketsDelDia(this.m, privadaId, tz, dia);
    const ajustes = await ajustesDelMes(this.m, privadaId, tz, `${dia.slice(0, 7)}-01`, dia);
    const delDia = await gastosDelDia(this.m, privadaId, tz, dia);
    const reembolsos = await reembolsosPorDia(this.m, privadaId, tz, ytdDesde, dia);
    const reembolsosHoy = await reembolsosDelDia(this.m, privadaId, tz, dia);
    const retenido = await dineroRetenidoDelDia(this.m, privadaId, tz, dia);
    const cargos = await cargoServicioPorDia(this.m, privadaId, tz, ytdDesde, dia);
    const iva = await ivaPorDia(this.m, privadaId, tz, ytdDesde, dia);
    const cierre = await this.m.findOneBy(CierreCaja, { privadaId, fecha: dia });

    return armarReporte({
      fecha: dia,
      hoy,
      privada: { id: privada.id, nombre: privada.nombre },
      empresa: empresa?.nombre ?? '',
      zonaHoraria: tz,
      metodosActivos: privada.metodosPagoActivos as Metodo[],
      datosDesde: desde,
      ingresosPorDia: ingresos,
      gastosPorDia: gastos,
      ticketsDelDia: tickets,
      ajustes,
      gastosDelDia: delDia,
      efectivoEnCaja: cierre ? await this.efectivoEnCaja(cierre, privadaId, tz) : null,
      reembolsosPorDia: reembolsos,
      reembolsosDelDia: reembolsosDto(reembolsosHoy),
      dineroRetenido: retenido,
      anuladosSinAutorizacion: await anuladosSinAutorizacionDelDia(this.m, privadaId, tz, dia),
      cargoServicioPorDia: cargos,
      ivaPorDia: iva,
    });
  }

  /** Reportes de Mes y Año (spec 054): `pedido` es AAAA-MM o AAAA; por omisión, el periodo en curso, que llega hasta hoy. El dinero, en vivo. */
  async periodo(tipo: ReportePeriodoDto['tipo'], pedido: string | undefined): Promise<ReportePeriodoDto> {
    const privadaId = this.contexto.sesion().privadaActivaId as string;
    const privada = await this.m.findOneByOrFail(Privada, { id: privadaId });
    const tz = privada.zonaHoraria;
    const hoy = hoyEnZona(tz, this.config.keyloopHoy);
    const actual = tipo === 'mes' ? hoy.slice(0, 7) : hoy.slice(0, 4);
    const periodo = pedido ?? actual;
    if (periodo > actual) throw new ErrorApi(422, 'FECHA_FUTURA', 'No se puede consultar un periodo futuro.', { detalles: { periodo, hoy } });
    const desde = tipo === 'mes' ? `${periodo}-01` : `${periodo}-01-01`;
    const fin = tipo === 'mes' ? ultimoDiaDelMes(periodo) : `${periodo}-12-31`;
    const hasta = periodo === actual ? hoy : fin;

    const empresa = await this.m.findOneBy(Empresa, { id: privada.empresaId });
    // Los cortes van antes que el dinero: si alguien cierra a media lectura, el día sale abierto. Al revés, un cobro que entra entre las dos
    // lecturas estaría en el corte y no en los tickets, y saldría una diferencia que no existe.
    const cortes = await cortesPorDia(this.m, privadaId, desde, hasta);
    // SCRUM-82: con caja inicial cuentan todos los días desde que se configuró, como si el anterior tuviera corte.
    const inicial = await cajaInicialDe(this.m, privadaId);
    const primero = inicial ? sumarDias(inicial.fecha, -1) : await primerCorte(this.m, privadaId);
    return armarPeriodo({
      tipo, periodo, desde, hasta, hoy, cortes, primerCorte: primero,
      privada: { id: privada.id, nombre: privada.nombre },
      empresa: empresa?.nombre ?? '',
      zonaHoraria: tz,
      metodosActivos: privada.metodosPagoActivos as Metodo[],
      datosDesde: await datosDesde(this.m, privadaId, tz),
      ingresosPorDia: await ingresosPorDia(this.m, privadaId, tz, desde, hasta),
      gastosPorDia: await gastosPorDia(this.m, privadaId, tz, desde, hasta),
      reembolsosPorDia: await reembolsosPorDia(this.m, privadaId, tz, desde, hasta),
      cargoServicioPorDia: await cargoServicioPorDia(this.m, privadaId, tz, desde, hasta),
      ivaPorDia: await ivaPorDia(this.m, privadaId, tz, desde, hasta),
    });
  }

  /** PDF A4 apaisado con los mismos datos que la pantalla. */
  async pdf(fecha: Fecha | undefined): Promise<{ datos: Buffer; nombre: string }> {
    const reporte = await this.cierre(fecha);
    const usuario = await this.m.findOneBy(Usuario, { id: this.contexto.sesion().usuarioId });
    const ahora = new Date();
    const imprimible = reporteImprimible(reporte, {
      generadoEl: { fecha: fechaLocal(ahora, reporte.zonaHoraria), hora: horaLocal(ahora, reporte.zonaHoraria) },
      generadoPor: usuario?.nombre ?? '',
    });
    return { datos: await renderizarReporte(imprimible), nombre: `reporte-cierre-${slug(reporte.privada.nombre)}-${reporte.fecha}.pdf` };
  }

  /** PDF carta apaisado de Mes o Año (spec 054): formatea lo que da `periodo`, no calcula nada. */
  async pdfPeriodo(tipo: ReportePeriodoDto['tipo'], pedido: string | undefined): Promise<{ datos: Buffer; nombre: string }> {
    const r = await this.periodo(tipo, pedido);
    const usuario = await this.m.findOneBy(Usuario, { id: this.contexto.sesion().usuarioId });
    const ahora = new Date();
    const imprimible = periodoImprimible(r, { generadoEl: { fecha: fechaLocal(ahora, r.zonaHoraria), hora: horaLocal(ahora, r.zonaHoraria) }, generadoPor: usuario?.nombre ?? '' });
    return { datos: await renderizarPeriodo(imprimible), nombre: `reporte-${tipo}-${slug(r.privada.nombre)}-${r.periodo}.pdf` };
  }

  private async efectivoEnCaja(c: CierreCaja, privadaId: string, tz: string): Promise<EfectivoEnCajaDto> {
    const resumen = c.resumen as unknown as ResumenCierre;
    // Spec 019 (review PR #72, N1): los reembolsos en efectivo del snapshot (v2; la v1 no tiene), para que el bloque cuadre:
    // saldo inicial + efectivo − gastos − reembolsos (+ diferencia, si se contó por denominación: spec 053) − retiro = saldo calculado.
    const reembolsosEfectivo = reembolsosEnEfectivo(reembolsosDelResumen(resumen));
    const snapshot = { ticketIds: resumen.tickets.map((t) => t.id), gastoIds: resumen.gastos.map((g) => g.id), cerradoEn: c.cerradoEn };
    const delta = deltaPosterior(c.saldoCalculadoCentavos, await movimientosPosteriores(this.m, privadaId, tz, c.fecha, snapshot));
    const quien = await this.m.findOneBy(Usuario, { id: c.cerradoPor });
    const correcciones = await this.m.countBy(CierreCorreccion, { privadaId, cierreId: c.id });
    return {
      cerradoPor: { id: c.cerradoPor, nombre: quien?.nombre ?? '' },
      cerradoEn: c.cerradoEn.toISOString(),
      horaCierre: horaLocal(c.cerradoEn, tz),
      saldoInicialCentavos: c.saldoInicialCentavos,
      efectivoCobradoCentavos: c.efectivoCobradoCentavos,
      gastosEfectivoCentavos: c.gastosEfectivoCentavos,
      ...(reembolsosEfectivo > 0 ? { reembolsosEfectivoCentavos: reembolsosEfectivo } : {}),
      retiroBancoCentavos: c.retiroBancoCentavos,
      saldoCalculadoCentavos: c.saldoCalculadoCentavos,
      ajusteSaldoCentavos: c.ajusteSaldoCentavos,
      correccionesCentavos: c.correccionCentavos,
      correcciones,
      saldoAContinuarCentavos: c.saldoAContinuarCentavos,
      original: originalDe(c, correcciones > 0),
      saldoInicialCorregido: await saldoInicialCorregidoDe(this.m, c),
      contadoCentavos: c.contadoCentavos,
      diferenciaCentavos: c.diferenciaCentavos,
      movimientosPosteriores: delta.movimientos.length,
      efectoPosteriorCentavos: delta.efectoCentavos,
      ...(c.contadoDesglose
        ? {
            desglose: {
              contado: filasDesglose(c.contadoDesglose), retiro: filasDesglose(c.retiroDesglose ?? {}), retiroRecibe: c.retiroRecibe,
              ajuste: filasDesglose(c.ajusteDesglose ?? {}), correccion: filasDesglose(c.correccionDesglose ?? {}),
              saldo: filasDesglose(saldoDesglose(c.contadoDesglose, c.retiroDesglose, c.ajusteDesglose, c.correccionDesglose)),
            },
          }
        : {}),
    };
  }
}

/** `Demo Norte` → `demo-norte` (sin acentos ni símbolos), para el nombre del archivo. */
export function slug(texto: string): string {
  return texto.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'privada';
}
