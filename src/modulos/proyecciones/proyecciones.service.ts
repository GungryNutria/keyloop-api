import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Between, In } from 'typeorm';
import type { Config } from '../../comun/config';
import { ErrorApi } from '../../comun/error-api';
import { hoyEnZona } from '../../comun/hoy';
import type { ModalidadCobro } from '../../core/casa';
import { nivel } from '../../core/matriz';
import { compararMeses, diferenciaMeses, type Fecha, inicioPeriodo, type Mes, normalizarMes, periodoDe, sumarMeses } from '../../core/meses';
import { tarifaVigente } from '../../core/precios';
import {
  celdasMatriz, clasificarCohorte, columnasMatriz, etiquetaConfianza, proyectar, type ResultadoProyeccion, servicioNeto, totalDePrivadas,
} from '../../core/proyeccion';
import { ContextoSolicitud } from '../../db/contexto-solicitud';
import { CONFIG } from '../../db/db.module';
import { Privada, ProyeccionHistorial, Tarifa } from '../../db/entidades';
import { pagosPorPeriodo } from '../importacion/historial-pagos';
import { filasPorCasa, filasPorTag, mezclaMetodos, seriePorCasa, ticketsIngreso } from './consultas';
import type {
  ConsultaHistorialProyeccionesDto, CorrerProyeccionDto, FilaHistorialProyeccionDto, HistorialProyeccionesDto, MatrizProyeccionDto, ProyeccionDto,
  ProyeccionPrivadaDto,
} from './proyecciones.dto';

/** Versión del jsonb `parametros` de `proyecciones_historial` (el CHECK exige 1). */
const VERSION_PARAMETROS = 1;
/** Rango máximo del histórico: acota la lectura de tickets para lo cobrado real. */
const MAX_MESES_HISTORIAL = 36;

interface Corrida {
  privada: Privada;
  fecha: Fecha;
  mes: Mes;
  tarifaMensual: number;
  anualidadMesesCobrados: number;
  mezcla: { ytd: object; anioAnterior: object };
  resultado: ResultadoProyeccion;
  matriz: MatrizProyeccionDto | null;
}

/**
 * Proyección de ingresos de residentes (spec 014, T-1b): arma la entrada del modelo puro (`core/proyeccion.ts`) desde la base, la
 * corre, guarda lo útil para calibrar (R-9) y lista el histórico contra lo cobrado. Solo lectura de cobranza (B-1, B-2): no toca
 * `tags`, `unidades` ni tickets, ni evalúa `estado_cobranza` de hoy (la cohorte se fija al inicio de M, D-1/D-17).
 */
@Injectable()
export class ProyeccionesService {
  constructor(
    private readonly contexto: ContextoSolicitud,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  private get m() {
    return this.contexto.manager();
  }

  /** R-1, D-9, D-11, D-12: corre la privada activa o, solo el administrador, todas las de la sesión; guarda cada una (R-9). */
  async correr(d: CorrerProyeccionDto): Promise<ProyeccionDto> {
    const s = this.contexto.sesion();
    const alcance = d.alcance ?? 'privada';
    if (alcance === 'todas' && nivel('privada.elegir', s.rol) !== 'empresa') {
      throw new ErrorApi(403, 'SIN_PERMISO', 'Solo el administrador puede proyectar todas las privadas.', {
        detalles: { accion: 'reporte.proyeccion', alcance: 'todas', rolRequerido: ['administrador'] },
      });
    }
    const ids = alcance === 'todas' ? s.privadas : [s.privadaActivaId as string];
    const privadas = await this.m.find(Privada, { where: { id: In(ids) }, order: { nombre: 'ASC' } });
    const corridas: Corrida[] = [];
    for (const p of privadas) corridas.push(await this.calcular(p, alcance === 'privada'));

    const corridaId = randomUUID();
    await this.m.insert(
      ProyeccionHistorial,
      corridas.flatMap((c) =>
        c.resultado.meses.map((x) => ({
          empresaId: s.empresaId, privadaId: c.privada.id, corridaId, fechaCorrida: c.fecha, mesObjetivo: `${x.mes}-01`, horizonte: x.horizonte,
          xCentavos: x.xCentavos, yCentavos: x.yCentavos, zCentavos: x.zCentavos, probableCentavos: x.probableCentavos,
          rangoMinCentavos: x.rangoMinCentavos, rangoMaxCentavos: x.rangoMaxCentavos, confianzaDecimas: x.confianzaDecimas,
          conteos: c.resultado.conteos,
          mezcla: { ...c.resultado.mezcla, ...c.mezcla },
          parametros: {
            version: VERSION_PARAMETROS, modelo: c.resultado.version, mes: c.mes, diaInicioPeriodo: c.privada.diaInicioPeriodo, zonaHoraria: c.privada.zonaHoraria,
            modalidad: c.privada.modalidadCobro, tarifaMensualCentavos: c.tarifaMensual, anualidadMesesCobrados: c.anualidadMesesCobrados,
            errorDecimas: x.errorDecimas, ...c.resultado.parametros,
          },
          creadoPor: s.usuarioId,
        })),
      ),
    );

    return {
      corridaId,
      alcance,
      privadas: corridas.map((c) => this.aDto(c)),
      total: alcance === 'todas' ? totalDePrivadas(corridas.map((c) => c.resultado)) : null,
      matriz: corridas[0]?.matriz ?? null,
    };
  }

  private async calcular(p: Privada, conMatriz: boolean): Promise<Corrida> {
    const tz = p.zonaHoraria;
    const fecha = hoyEnZona(tz, this.config.keyloopHoy);
    const dia = p.diaInicioPeriodo;
    const modalidad = p.modalidadCobro as ModalidadCobro;
    const mes = periodoDe(fecha, dia);
    const inicio = inicioPeriodo(mes, dia);
    const fin = inicioPeriodo(sumarMeses(mes, 1), dia);
    const tarifa = tarifaVigente(await this.m.find(Tarifa, { where: { privadaId: p.id } }), fecha);
    if (!tarifa) throw new ErrorApi(422, 'SIN_TARIFA', `La privada ${p.nombre} no tiene una tarifa vigente.`, { detalles: { privadaId: p.id } });
    const tarifaMensual = modalidad === 'por_unidad' ? (tarifa.mensualUnidad ?? 0) : tarifa.mensualResidente;

    const filas = modalidad === 'por_unidad' ? await filasPorCasa(this.m, p.id, inicio, fin, tz) : await filasPorTag(this.m, p.id, inicio, fin, tz);
    const historial = modalidad === 'por_unidad' ? await seriePorCasa(this.m, p.id) : await pagosPorPeriodo(this.m, p.id);
    const tickets = await ticketsIngreso(this.m, p.id, tz, inicio, fin);
    const mezcla = await mezclaMetodos(this.m, p.id, tz, fecha);
    const resultado = proyectar({
      fechaCorrida: fecha,
      diaInicio: dia,
      modalidad,
      tarifaMensual,
      anualidadMesesCobrados: tarifa.anualidadMesesCobrados,
      filas,
      historial,
      yCentavos: tickets.reduce((s, t) => s + servicioNeto(t.ticket), 0),
      mezcla,
    });

    let matriz: MatrizProyeccionDto | null = null;
    if (conMatriz) {
      const cohorte = filas.flatMap((f) => {
        const grupo = clasificarCohorte(f, mes);
        return grupo === 'al_corriente' || grupo === 'atraso' ? [{ f, grupo }] : [];
      });
      const columnas = columnasMatriz(mes);
      const celdas = celdasMatriz(historial, cohorte.map((c) => c.f.id), columnas);
      matriz = {
        columnas,
        filas: cohorte.map(({ f, grupo }, i) => ({ clave: f.clave, unidad: f.unidad, grupo, pagadoInicio: f.pagadoInicio as Mes, meses: celdas[i] })),
      };
    }
    return { privada: p, fecha, mes, tarifaMensual, anualidadMesesCobrados: tarifa.anualidadMesesCobrados, mezcla, resultado, matriz };
  }

  private aDto(c: Corrida): ProyeccionPrivadaDto {
    const r = c.resultado;
    return {
      privadaId: c.privada.id,
      nombre: c.privada.nombre,
      modalidad: c.privada.modalidadCobro as ModalidadCobro,
      fechaCorrida: c.fecha,
      diaInicioPeriodo: c.privada.diaInicioPeriodo,
      mes: c.mes,
      tarifaMensualCentavos: c.tarifaMensual,
      version: r.version,
      meses: r.meses,
      mezcla: r.mezcla,
      conteos: r.conteos,
      parametros: r.parametros,
    };
  }

  /** R-9, D-12: corridas de la privada activa por mes objetivo, con lo cobrado en caja en ese periodo (Y de hoy, D actual). */
  async historial(q: ConsultaHistorialProyeccionesDto): Promise<HistorialProyeccionesDto> {
    const privadaId = this.contexto.sesion().privadaActivaId as string;
    const p = await this.m.findOneByOrFail(Privada, { id: privadaId });
    const dia = p.diaInicioPeriodo;
    const mesActual = periodoDe(hoyEnZona(p.zonaHoraria, this.config.keyloopHoy), dia);
    const hasta = q.hasta ? normalizarMes(q.hasta) : sumarMeses(mesActual, 2);
    const desde = q.desde ? normalizarMes(q.desde) : sumarMeses(mesActual, -11);
    if (compararMeses(desde, hasta) > 0 || diferenciaMeses(desde, hasta) >= MAX_MESES_HISTORIAL) {
      throw new ErrorApi(422, 'RANGO_INVALIDO', `El rango va de un mes a otro posterior, con ${MAX_MESES_HISTORIAL} meses como máximo.`, { detalles: { desde, hasta } });
    }
    const filas = await this.m.find(ProyeccionHistorial, {
      where: { privadaId, mesObjetivo: Between(`${desde}-01`, `${hasta}-01`) },
      order: { creadoEn: 'DESC', corridaId: 'ASC', mesObjetivo: 'ASC' },
    });

    // Lo cobrado real: Y de cada periodo ya empezado, de una sola lectura de tickets.
    const real = new Map<Mes, number>();
    const ultimoConReal = compararMeses(hasta, mesActual) < 0 ? hasta : mesActual;
    if (filas.length > 0 && compararMeses(desde, ultimoConReal) <= 0) {
      const tickets = await ticketsIngreso(this.m, privadaId, p.zonaHoraria, inicioPeriodo(desde, dia), inicioPeriodo(sumarMeses(ultimoConReal, 1), dia));
      for (const t of tickets) {
        const periodo = periodoDe(t.fecha, dia);
        real.set(periodo, (real.get(periodo) ?? 0) + servicioNeto(t.ticket));
      }
    }

    return {
      desde,
      hasta,
      filas: filas.map((f): FilaHistorialProyeccionDto => {
        const mes = normalizarMes(f.mesObjetivo);
        const empezado = compararMeses(mes, mesActual) <= 0;
        return {
          corridaId: f.corridaId,
          fechaCorrida: f.fechaCorrida,
          corridaEn: f.creadoEn.toISOString(),
          mesObjetivo: mes,
          horizonte: f.horizonte,
          xCentavos: f.xCentavos,
          yCentavos: f.yCentavos,
          zCentavos: f.zCentavos,
          probableCentavos: f.probableCentavos,
          estimadoCentavos: (f.yCentavos ?? 0) + f.probableCentavos,
          rangoMinCentavos: f.rangoMinCentavos,
          rangoMaxCentavos: f.rangoMaxCentavos,
          confianzaDecimas: f.confianzaDecimas,
          etiqueta: etiquetaConfianza(f.confianzaDecimas),
          realCentavos: empezado ? (real.get(mes) ?? 0) : null,
          periodoCerrado: compararMeses(mes, mesActual) < 0,
        };
      }),
    };
  }
}
