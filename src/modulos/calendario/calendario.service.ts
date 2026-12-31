import { Inject, Injectable } from '@nestjs/common';
import { Between, IsNull } from 'typeorm';
import type { Config } from '../../comun/config';
import { ErrorApi } from '../../comun/error-api';
import { hoyEnZona } from '../../comun/hoy';
import {
  type Calendario, corteBase, corteDe, corteMuyTarde, cortesQueCambian, diasAlCorte, esDomingo, MAXIMO_RECORRIDO, MESES_EDITABLES, primerPeriodoQueAplica, ultimoDiaDePago,
} from '../../core/calendario';
import { diasEntre, inicioPeriodo, normalizarMes, sumarMeses, sumarMesesFecha } from '../../core/meses';
import { ContextoSolicitud } from '../../db/contexto-solicitud';
import { CONFIG } from '../../db/db.module';
import { CalendarioCobro, DiaInhabil, Privada } from '../../db/entidades';
import { BitacoraService } from '../bitacora/bitacora.service';
import { bloquearPrivada, instanteDeLaBase } from '../unidades/casa';
import { calendarioDe } from './calendario';
import type { CalendarioDeOtraPrivadaDto, CalendarioDto, CambioCalendarioDto, GuardarCalendarioDto, MesCalendarioDto, VistaPreviaCalendarioDto } from './calendario.dto';

/** Las notas caben en el PDF de una página. */
export const RENGLONES_NOTAS = 8;

const CAMBIO = () => new ErrorApi(409, 'CALENDARIO_CAMBIO', 'Otra persona cambió este calendario. Cárgalo otra vez.');
const invalido = (campo: string, mensaje: string) => new ErrorApi(400, 'VALIDACION', 'Hay datos inválidos en la solicitud.', { campos: [{ campo, codigo: 'invalido', mensaje }] });

export function errorCorteMuyTarde(x: { periodo: string; corteBase: string; corte: string }): ErrorApi {
  return new ErrorApi(422, 'CORTE_MUY_TARDE', `Con esos días, un corte se recorrería más de ${MAXIMO_RECORRIDO} días. Quita alguno.`, { detalles: x });
}

const sinRepetir = (dias: readonly { fecha: string; motivo: string | null }[]) => dias.map((d) => `${d.fecha} ${d.motivo ?? ''}`).sort().join('\n');

/** Lo que cambia, ya revisado contra lo guardado. */
interface Plan {
  agregar: { fecha: string; motivo: string | null }[];
  quitar: DiaInhabil[];
  aplicaDesde: string | null;
  vista: VistaPreviaCalendarioDto;
}

/** SCRUM-92: el calendario de cobro de la privada activa. La regla del corte vive en `core/calendario.ts`. */
@Injectable()
export class CalendarioService {
  constructor(
    private readonly contexto: ContextoSolicitud,
    private readonly bitacora: BitacoraService,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  private get m() {
    return this.contexto.manager();
  }
  private get privadaId(): string {
    return this.contexto.privadaActiva();
  }

  private async privada(): Promise<{ p: Privada; hoy: string }> {
    const p = await this.m.findOneByOrFail(Privada, { id: this.privadaId });
    return { p, hoy: hoyEnZona(p.zonaHoraria, this.config.keyloopHoy) };
  }

  private vigentes(): Promise<DiaInhabil[]> {
    return this.m.find(DiaInhabil, { where: { privadaId: this.privadaId, retiradoEn: IsNull() }, order: { fecha: 'ASC' } });
  }

  async leer(pedido?: number): Promise<CalendarioDto> {
    const { p, hoy } = await this.privada();
    const anio = pedido ?? Number(hoy.slice(0, 4));
    const [fila, cal, dias] = [await this.m.findOneBy(CalendarioCobro, { privadaId: p.id }), await calendarioDe(this.m, p.id), await this.vigentes()];
    const mes = (periodo: string): MesCalendarioDto => {
      const base = corteBase(periodo, p.diaInicioPeriodo, p.diasParaPagar);
      const corte = corteDe(periodo, p.diaInicioPeriodo, p.diasParaPagar, cal);
      return {
        periodo, inicio: inicioPeriodo(periodo, p.diaInicioPeriodo), corteBase: base, corte, recorrido: diasEntre(base, corte), editable: corte > hoy,
        ultimoDiaPago: ultimoDiaDePago(corte, cal),
      };
    };
    const enero = `${anio}-01`;
    return {
      version: fila?.version ?? 0, aplicaDesde: cal?.aplicaDesde ?? null, hoy, anio, notas: fila?.notas ?? null,
      inhabiles: dias.filter((d) => d.fecha.startsWith(`${anio}-`)).map((d) => ({ id: d.id, fecha: d.fecha, motivo: d.motivo, editable: d.fecha > hoy })),
      mesAnterior: mes(sumarMeses(enero, -1)),
      meses: Array.from({ length: 12 }, (_, i) => mes(sumarMeses(enero, i))),
    };
  }

  /** Las otras privadas activas que el administrador ve y que tienen días en el año. */
  async otras(pedido?: number): Promise<CalendarioDeOtraPrivadaDto[]> {
    const { hoy } = await this.privada();
    const anio = pedido ?? Number(hoy.slice(0, 4));
    const dias = await this.m.find(DiaInhabil, { where: { retiradoEn: IsNull(), fecha: Between(`${anio}-01-01`, `${anio}-12-31`) }, order: { fecha: 'ASC' } });
    const privadas = await this.m.find(Privada, { where: { estado: 'activa' }, order: { nombre: 'ASC' } });
    return privadas
      .filter((p) => p.id !== this.privadaId)
      .map((p) => ({ privadaId: p.id, nombre: p.nombre, inhabiles: dias.filter((d) => d.privadaId === p.id).map((d) => ({ fecha: d.fecha, motivo: d.motivo })) }))
      .filter((x) => x.inhabiles.length > 0);
  }

  async vistaPrevia(d: CambioCalendarioDto): Promise<VistaPreviaCalendarioDto> {
    return (await this.planear(d, await this.m.findOneBy(CalendarioCobro, { privadaId: this.privadaId }))).vista;
  }

  async guardar(d: GuardarCalendarioDto, anio?: number): Promise<CalendarioDto> {
    const s = this.contexto.sesion();
    // La privada, como los demás cambios de cobranza: ordena a dos administradores también en el primer guardado, cuando aún no hay fila que
    // bloquear, y no se cruza con una carga al panel que se está generando.
    await bloquearPrivada(this.m, this.privadaId);
    const fila = await this.m.createQueryBuilder(CalendarioCobro, 'c').setLock('for_no_key_update').where('c.privadaId = :p', { p: this.privadaId }).getOne();
    const notas = this.notas(d.notas);
    if (fila && (await this.yaGuardado(d, notas, fila, s.usuarioId))) return this.leer(anio);
    const plan = await this.planear(d, fila);
    const visto = d.cambiosVistos.map((c) => `${c.periodo} ${c.corte}`).sort().join();
    if (visto !== plan.vista.cambios.map((c) => `${c.periodo} ${c.corte}`).sort().join()) throw CAMBIO();

    const antes = { aplicaDesde: fila?.aplicaDesde ? normalizarMes(fila.aplicaDesde) : null, notas: fila?.notas ?? null };
    const despues = { aplicaDesde: plan.aplicaDesde, notas: notas === undefined ? antes.notas : notas };
    if (plan.agregar.length === 0 && plan.quitar.length === 0 && antes.aplicaDesde === despues.aplicaDesde && antes.notas === despues.notas) return this.leer(anio);

    // El mismo instante en todas las filas del guardado: así se reconoce si se repite la petición (`yaGuardado`).
    const ahora = await instanteDeLaBase(this.m);
    const datos = { aplicaDesde: plan.aplicaDesde && `${plan.aplicaDesde}-01`, notas: despues.notas, version: (fila?.version ?? 0) + 1, actualizadoEn: ahora };
    const de = { empresaId: s.empresaId as string, privadaId: this.privadaId, creadoPor: s.usuarioId, creadoEn: ahora, actualizadoEn: ahora };
    if (fila) await this.m.update(CalendarioCobro, { id: fila.id }, { ...datos, actualizadoPor: s.usuarioId });
    else await this.m.insert(CalendarioCobro, { ...de, ...datos });
    for (const x of plan.quitar) await this.m.update(DiaInhabil, { id: x.id }, { retiradoEn: ahora, retiradoPor: s.usuarioId, actualizadoEn: ahora, actualizadoPor: s.usuarioId });
    if (plan.agregar.length > 0) await this.m.insert(DiaInhabil, plan.agregar.map((x) => ({ ...de, ...x })));
    await this.bitacora.registrar({
      entidad: 'configuracion', entidadId: this.privadaId, privadaId: this.privadaId, accion: 'cambiar_calendario',
      antes: { ...antes, cortes: plan.vista.cambios.map((c) => ({ periodo: c.periodo, corte: c.corteAntes })) },
      despues: {
        ...despues, cortes: plan.vista.cambios.map((c) => ({ periodo: c.periodo, corte: c.corte })),
        agregados: plan.agregar, quitados: plan.quitar.map((x) => ({ fecha: x.fecha, motivo: x.motivo })),
      },
    });
    return this.leer(anio);
  }

  /** El reintento de una petición que sí se guardó pero cuya respuesta se perdió: la misma persona, la versión siguiente y el mismo cambio. */
  private async yaGuardado(d: GuardarCalendarioDto, notas: string | null | undefined, fila: CalendarioCobro, usuarioId: string): Promise<boolean> {
    if (d.versionVista !== fila.version - 1 || (fila.actualizadoPor ?? fila.creadoPor) !== usuarioId) return false;
    if ((notas !== undefined && notas !== fila.notas) || (d.activar && !fila.aplicaDesde)) return false;
    const altas = await this.m.findBy(DiaInhabil, { privadaId: this.privadaId, creadoEn: fila.actualizadoEn });
    const bajas = await this.m.findBy(DiaInhabil, { privadaId: this.privadaId, retiradoEn: fila.actualizadoEn });
    return sinRepetir(altas) === sinRepetir(this.dias(d)) && bajas.map((x) => x.id).sort().join() === [...d.quitar].sort().join();
  }

  private dias(d: CambioCalendarioDto): Plan['agregar'] {
    return d.agregar.map((x) => ({ fecha: x.fecha, motivo: x.motivo?.replace(/\s+/g, ' ').trim() || null }));
  }

  private notas(texto: string | null | undefined): string | null | undefined {
    if (texto === undefined) return undefined;
    const renglones = (texto ?? '').split(/\r?\n/).map((r) => r.trim()).filter((r) => r !== '');
    if (renglones.length > RENGLONES_NOTAS) throw invalido('notas', `Las notas llevan a lo más ${RENGLONES_NOTAS} renglones.`);
    return renglones.join('\n') || null;
  }

  /**
   * Revisa el cambio y calcula qué cortes mueve. Solo se tocan días posteriores a hoy: así ningún guardado cambia el estado de hoy de nadie, y un corte
   * que va recorriéndose solo puede quedar en un día posterior a hoy.
   */
  private async planear(d: CambioCalendarioDto, fila: CalendarioCobro | null): Promise<Plan> {
    if (d.versionVista !== (fila?.version ?? 0)) throw CAMBIO();
    const { p, hoy } = await this.privada();
    const [D, N] = [p.diaInicioPeriodo, p.diasParaPagar];
    const vigentes = await this.vigentes();
    const quitar = d.quitar.map((id) => {
      const dia = vigentes.find((x) => x.id === id);
      if (!dia) throw invalido('quitar', 'Ese día no está marcado en este calendario.');
      return dia;
    });
    const agregar = this.dias(d);
    const limite = sumarMesesFecha(hoy, MESES_EDITABLES);
    const fuera = [...quitar, ...agregar].map((x) => x.fecha).filter((f) => f <= hoy || f > limite);
    if (fuera.length > 0) {
      throw new ErrorApi(422, 'FECHA_NO_EDITABLE', 'Solo se pueden cambiar días a partir de mañana y hasta dentro de 2 años.', { detalles: { fechas: [...new Set(fuera)].sort(), hoy } });
    }
    if (agregar.some((x) => esDomingo(x.fecha))) throw invalido('agregar', 'Los domingos la oficina ya está cerrada.');
    const inhabiles = new Set(vigentes.filter((x) => !quitar.includes(x)).map((x) => x.fecha));
    for (const { fecha } of agregar) {
      if (inhabiles.has(fecha)) throw invalido('agregar', `El ${fecha} ya está marcado o viene dos veces.`);
      inhabiles.add(fecha);
    }

    const antes: Calendario | null = await calendarioDe(this.m, p.id);
    const aplicaDesde = antes?.aplicaDesde ?? (d.activar ? primerPeriodoQueAplica(hoy, D, N) : null);
    const tarde = corteMuyTarde(hoy, D, N, inhabiles, aplicaDesde);
    if (tarde) throw errorCorteMuyTarde(tarde);
    const despues: Calendario | null = aplicaDesde ? { aplicaDesde, inhabiles } : null;
    const cortes = cortesQueCambian(hoy, D, N, antes, despues);
    const deben = cortes.length > 0 ? await this.debenPorCorte(p, hoy, antes) : new Map<string, number>();
    const cambios = cortes.map((c) => ({
      periodo: c.periodo, corteAntes: c.antes, corte: c.despues, ultimoDiaPagoAntes: ultimoDiaDePago(c.antes, antes), ultimoDiaPago: ultimoDiaDePago(c.despues, despues),
      cuentas: deben.get(c.periodo) ?? 0,
    }));
    return { agregar, quitar, aplicaDesde, vista: { version: fila?.version ?? 0, hoy, aplicaDesde, cambios, cuentas: cambios.reduce((n, c) => n + c.cuentas, 0) } };
  }

  /**
   * Cuántas cuentas en MOROSO (deben y siguen con servicio) saldrían en el corte de cada periodo (pagado hasta + gracia + 1). Una cuenta es un TAG que
   * paga por su lado o, en cobro por casa, la casa con residentes; el TAG que cubre la casa no se cuenta aparte (`core/casa.ts#cubiertoPorCasa`).
   */
  private async debenPorCorte(p: Privada, hoy: string, cal: Calendario | null): Promise<Map<string, number>> {
    const moroso = (sinCobro: string) => `estado_cobranza(x.pagado_hasta, ${sinCobro}, $2::date, $3, $4, $5, $6) = 'MOROSO'`;
    const filas: { pagado: string; n: number }[] = await this.m.query(
      `SELECT pagado_hasta::text AS pagado, count(*)::int AS n FROM (
         SELECT x.pagado_hasta FROM tags x JOIN titulares t ON t.id = x.titular_id
         WHERE x.privada_id = $1 AND x.estado_admin = 'activo' AND t.estado = 'activo' AND t.tipo <> 'visita_programada'
           AND NOT ($7 = 'por_unidad' AND t.tipo = 'residente' AND t.unidad_id IS NOT NULL)
           AND NOT suspendido_vigente(x.suspendido_desde, $2::date, $5) AND ${moroso('x.sin_cobro')}
         UNION ALL
         SELECT x.pagado_hasta FROM unidades x
         WHERE x.privada_id = $1 AND $7 = 'por_unidad' AND x.estado = 'activa' AND NOT suspendido_vigente(x.suspendida_desde, $2::date, $5) AND ${moroso('false')}
           AND EXISTS (SELECT 1 FROM titulares t WHERE t.privada_id = $1 AND t.unidad_id = x.id AND t.tipo = 'residente' AND t.estado = 'activo')
       ) c GROUP BY pagado_hasta`,
      [p.id, hoy, p.mesesGracia, p.diasAviso, p.diaInicioPeriodo, diasAlCorte(hoy, p.diaInicioPeriodo, p.diasParaPagar, cal), p.modalidadCobro],
    );
    return new Map(filas.map((f) => [sumarMeses(normalizarMes(f.pagado), p.mesesGracia + 1), f.n]));
  }
}
