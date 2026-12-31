import { Inject, Injectable } from '@nestjs/common';
import { Between, In, IsNull } from 'typeorm';
import type { Config } from '../../comun/config';
import { ErrorApi } from '../../comun/error-api';
import { hoyEnZona } from '../../comun/hoy';
import {
  type Calendario, corteBase, corteDe, corteMuyTarde, cortesQueCambian, diasAlCorte, esDomingo, MESES_EDITABLES, primerPeriodoQueAplica, sinCorteDeCajon, type TipoDia, ultimoDiaDePago,
} from '../../core/calendario';
import { diasEntre, inicioPeriodo, normalizarMes, sumarMeses, sumarMesesFecha } from '../../core/meses';
import { ContextoSolicitud } from '../../db/contexto-solicitud';
import { CONFIG } from '../../db/db.module';
import { CalendarioCobro, DiaCalendario, Privada } from '../../db/entidades';
import { BitacoraService } from '../bitacora/bitacora.service';
import { LogoService } from '../configuracion/logo.service';
import { bloquearPrivada, instanteDeLaBase } from '../unidades/casa';
import { calendarioDe, errorCorteMuyTarde } from './calendario';
import { renderizarCalendario } from './pdf/hoja-calendario';
import type { CalendarioDeOtraPrivadaDto, CalendarioDto, CambioCalendarioDto, GuardarCalendarioDto, MesCalendarioDto, VistaPreviaCalendarioDto } from './calendario.dto';

/** Las notas caben en el PDF de una página. */
export const RENGLONES_NOTAS = 8;

const CAMBIO = () => new ErrorApi(409, 'CALENDARIO_CAMBIO', 'Otra persona cambió este calendario. Cárgalo otra vez.');
const invalido = (campo: string, mensaje: string) => new ErrorApi(400, 'VALIDACION', 'Hay datos inválidos en la solicitud.', { campos: [{ campo, codigo: 'invalido', mensaje }] });

interface DiaNuevo {
  fecha: string;
  tipo: TipoDia;
  motivo: string | null;
}

/** Lo que cambia, ya revisado contra lo guardado. */
interface Plan {
  agregar: DiaNuevo[];
  /** Los que se quitan y los que se marcan otra vez con otro tipo o motivo. */
  retirar: DiaCalendario[];
  aplicaDesde: string | null;
  vista: VistaPreviaCalendarioDto;
}

/** SCRUM-92: el calendario de cobro de la privada activa. La regla del corte vive en `core/calendario.ts`. */
@Injectable()
export class CalendarioService {
  constructor(
    private readonly contexto: ContextoSolicitud,
    private readonly bitacora: BitacoraService,
    private readonly logo: LogoService,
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

  private vigentes(): Promise<DiaCalendario[]> {
    return this.m.find(DiaCalendario, { where: { privadaId: this.privadaId, retiradoEn: IsNull() }, order: { fecha: 'ASC' } });
  }

  leer(pedido?: number): Promise<CalendarioDto> {
    return this.armar(pedido, false);
  }

  /** `borrador`: si no está activo, con los cortes como quedarían al activarlo hoy. */
  private async armar(pedido: number | undefined, borrador: boolean): Promise<CalendarioDto> {
    const { p, hoy } = await this.privada();
    const anio = pedido ?? Number(hoy.slice(0, 4));
    const [fila, activo, dias] = [await this.m.findOneBy(CalendarioCobro, { privadaId: p.id }), await calendarioDe(this.m, p.id), await this.vigentes()];
    const cal: Calendario | null = activo ?? (borrador
      ? { aplicaDesde: primerPeriodoQueAplica(hoy, p.diaInicioPeriodo, p.diasParaPagar), dias: new Map(dias.map((d) => [d.fecha, d.tipo as TipoDia])) }
      : null);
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
      version: fila?.version ?? 0, aplicaDesde: activo?.aplicaDesde ?? null, hoy, anio, notas: fila?.notas ?? null,
      dias: dias.filter((d) => d.fecha.startsWith(`${anio}-`)).map((d) => ({ id: d.id, fecha: d.fecha, tipo: d.tipo as TipoDia, motivo: d.motivo, editable: d.fecha > hoy })),
      mesAnterior: mes(sumarMeses(enero, -1)),
      meses: Array.from({ length: 12 }, (_, i) => mes(sumarMeses(enero, i))),
    };
  }

  /** La hoja del año, con lo mismo que responde `leer`; sin activar es un borrador, con los cortes como quedarían. */
  async pdf(pedido?: number): Promise<{ datos: Buffer; nombre: string }> {
    const c = await this.armar(pedido, true);
    const { p } = await this.privada();
    return { datos: await renderizarCalendario(c, p.nombre, (await this.logo.resolver('color'))?.datos ?? null), nombre: `calendario-${c.anio}.pdf` };
  }

  /** Las otras privadas activas que el administrador ve y que tienen días en el año. */
  async otras(pedido?: number): Promise<CalendarioDeOtraPrivadaDto[]> {
    const { hoy } = await this.privada();
    const anio = pedido ?? Number(hoy.slice(0, 4));
    const dias = await this.m.find(DiaCalendario, { where: { retiradoEn: IsNull(), fecha: Between(`${anio}-01-01`, `${anio}-12-31`) }, order: { fecha: 'ASC' } });
    const privadas = await this.m.find(Privada, { where: { estado: 'activa' }, order: { nombre: 'ASC' } });
    return privadas
      .filter((p) => p.id !== this.privadaId)
      .map((p) => ({ privadaId: p.id, nombre: p.nombre, dias: dias.filter((d) => d.privadaId === p.id).map((d) => ({ fecha: d.fecha, tipo: d.tipo as TipoDia, motivo: d.motivo })) }))
      .filter((x) => x.dias.length > 0);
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
    if (plan.agregar.length === 0 && plan.retirar.length === 0 && antes.aplicaDesde === despues.aplicaDesde && antes.notas === despues.notas) return this.leer(anio);

    // El mismo instante en todas las filas del guardado: así se reconoce si se repite la petición (`yaGuardado`).
    const ahora = await instanteDeLaBase(this.m);
    const datos = { aplicaDesde: plan.aplicaDesde && `${plan.aplicaDesde}-01`, notas: despues.notas, version: (fila?.version ?? 0) + 1, actualizadoEn: ahora };
    const de = { empresaId: s.empresaId as string, privadaId: this.privadaId, creadoPor: s.usuarioId, creadoEn: ahora, actualizadoEn: ahora };
    if (fila) await this.m.update(CalendarioCobro, { id: fila.id }, { ...datos, actualizadoPor: s.usuarioId });
    else await this.m.insert(CalendarioCobro, { ...de, ...datos });
    if (plan.retirar.length > 0) await this.m.update(DiaCalendario, { id: In(plan.retirar.map((x) => x.id)) }, { retiradoEn: ahora, retiradoPor: s.usuarioId, actualizadoEn: ahora, actualizadoPor: s.usuarioId });
    if (plan.agregar.length > 0) await this.m.insert(DiaCalendario, plan.agregar.map((x) => ({ ...de, ...x })));
    await this.bitacora.registrar({
      entidad: 'configuracion', entidadId: this.privadaId, privadaId: this.privadaId, accion: 'cambiar_calendario',
      antes: { ...antes, cortes: plan.vista.cambios.map((c) => ({ periodo: c.periodo, corte: c.corteAntes })) },
      despues: {
        ...despues, cortes: plan.vista.cambios.map((c) => ({ periodo: c.periodo, corte: c.corte })),
        agregados: plan.agregar, quitados: plan.retirar.map((x) => ({ fecha: x.fecha, tipo: x.tipo, motivo: x.motivo })),
      },
    });
    return this.leer(anio);
  }

  /** El reintento de una petición que sí se guardó pero cuya respuesta se perdió: la misma persona, la versión siguiente y el mismo cambio. */
  private async yaGuardado(d: GuardarCalendarioDto, notas: string | null | undefined, fila: CalendarioCobro, usuarioId: string): Promise<boolean> {
    if (d.versionVista !== fila.version - 1 || (fila.actualizadoPor ?? fila.creadoPor) !== usuarioId) return false;
    if ((notas !== undefined && notas !== fila.notas) || (d.activar && !fila.aplicaDesde)) return false;
    const altas = await this.m.findBy(DiaCalendario, { privadaId: this.privadaId, creadoEn: fila.actualizadoEn });
    const bajas = await this.m.findBy(DiaCalendario, { privadaId: this.privadaId, retiradoEn: fila.actualizadoEn });
    const vigentes = new Map((await this.vigentes()).map((x) => [x.fecha, x]));
    const pedidas = new Set(d.agregar.map((x) => x.fecha));
    return this.dias(d, vigentes).every((x) => vigentes.get(x.fecha)?.tipo === x.tipo && vigentes.get(x.fecha)?.motivo === x.motivo)
      && altas.every((x) => pedidas.has(x.fecha)) && bajas.every((x) => d.quitar.includes(x.id) || pedidas.has(x.fecha)) && d.quitar.every((id) => bajas.some((x) => x.id === id));
  }

  /** Los días pedidos, completos: sin tipo es `inhabil` y sin motivo conserva el que tenía. */
  private dias(d: CambioCalendarioDto, vigentes: ReadonlyMap<string, DiaCalendario>): DiaNuevo[] {
    return d.agregar.map((x) => ({
      fecha: x.fecha, tipo: x.tipo ?? 'inhabil', motivo: x.motivo === undefined ? (vigentes.get(x.fecha)?.motivo ?? null) : x.motivo?.replace(/\s+/g, ' ').trim() || null,
    }));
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
    const porFecha = new Map(vigentes.map((x) => [x.fecha, x]));
    const pedidos = this.dias(d, porFecha);
    const limite = sumarMesesFecha(hoy, MESES_EDITABLES);
    const fuera = [...quitar, ...pedidos].map((x) => x.fecha).filter((f) => f <= hoy || f > limite);
    if (fuera.length > 0) {
      throw new ErrorApi(422, 'FECHA_NO_EDITABLE', 'Solo se pueden cambiar días a partir de mañana y hasta dentro de 2 años.', { detalles: { fechas: [...new Set(fuera)].sort(), hoy } });
    }
    if (pedidos.some((x) => esDomingo(x.fecha))) throw invalido('agregar', 'Los domingos la oficina ya está cerrada.');
    if (pedidos.some((x) => x.tipo === 'posponer' && sinCorteDeCajon(x.fecha))) throw invalido('agregar', 'De viernes a domingo nunca hay corte: no hace falta posponerlo.');
    if (new Set(pedidos.map((x) => x.fecha)).size < pedidos.length) throw invalido('agregar', 'Un día viene dos veces.');
    // El que ya está igual no se toca; el que cambia de tipo o motivo se retira y se marca otra vez, y así queda su historia.
    const agregar = pedidos.filter((x) => {
      const y = porFecha.get(x.fecha);
      return !y || quitar.includes(y) || y.tipo !== x.tipo || y.motivo !== x.motivo;
    });
    const retirar = vigentes.filter((x) => quitar.includes(x) || agregar.some((y) => y.fecha === x.fecha));
    const dias = new Map([...vigentes.filter((x) => !retirar.includes(x)), ...agregar].map((x) => [x.fecha, x.tipo as TipoDia]));

    const antes: Calendario | null = await calendarioDe(this.m, p.id);
    const aplicaDesde = antes?.aplicaDesde ?? (d.activar ? primerPeriodoQueAplica(hoy, D, N) : null);
    const tarde = corteMuyTarde(hoy, D, N, dias, aplicaDesde);
    if (tarde) throw errorCorteMuyTarde(tarde);
    const despues: Calendario | null = aplicaDesde ? { aplicaDesde, dias } : null;
    const cortes = cortesQueCambian(hoy, D, N, antes, despues);
    const deben = cortes.length > 0 ? await this.debenPorCorte(p, hoy, antes) : new Map<string, number>();
    const cambios = cortes.map((c) => ({ ...c, cuentas: deben.get(c.periodo) ?? 0 }));
    return { agregar, retirar, aplicaDesde, vista: { version: fila?.version ?? 0, hoy, aplicaDesde, cambios, cuentas: cambios.reduce((n, c) => n + c.cuentas, 0) } };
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
