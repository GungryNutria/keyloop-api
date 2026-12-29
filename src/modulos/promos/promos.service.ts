import { Inject, Injectable } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import type { Config } from '../../comun/config';
import { ErrorApi } from '../../comun/error-api';
import { hoyEnZona } from '../../comun/hoy';
import { type Fecha, siguienteMes } from '../../core/meses';
import { errorFechasPromo, METODOS_PROMO_OMISION, metodosVigentes, normalizarMetodosPromo, type Promo as PromoCore, promoVigente, TIPOS_PROMO, type TipoPromo } from '../../core/promos';
import type { MetodoCaja } from '../../core/tipos';
import { ContextoSolicitud } from '../../db/contexto-solicitud';
import { CONFIG } from '../../db/db.module';
import { Privada, Promo, Ticket, TicketRenglon } from '../../db/entidades';
import { BitacoraService } from '../bitacora/bitacora.service';
import type { GuardarPromoDto, PromoDto, PromosDto } from './promos.dto';

/** Sin fila: apagada, sin fechas y con los métodos por omisión del tipo. */
const nucleo = (tipo: TipoPromo, p: Promo | null): PromoCore =>
  p ? { activa: p.activa, inicio: p.inicio, fin: p.fin, metodos: p.metodos } : { activa: false, inicio: null, fin: null, metodos: METODOS_PROMO_OMISION[tipo] };

/** La promo `tipo` de la privada (sin fila: apagada y sin fechas). Con el manager de quien llama: corre en el panel, el sistema y la pasarela. */
export async function leerPromo(m: EntityManager, privadaId: string, tipo: TipoPromo): Promise<PromoCore> {
  return nucleo(tipo, await m.findOneBy(Promo, { privadaId, tipo }));
}

/**
 * Spec 024: métodos con los que el mes de regalo de la privada aplica en `fecha` (la del cobro o la de la corrida, en la zona de la
 * privada); vacío si no aplica ese día.
 */
export async function metodosMesRegalo(m: EntityManager, privadaId: string, fecha: Fecha): Promise<readonly MetodoCaja[]> {
  return metodosVigentes(await leerPromo(m, privadaId, 'mes_regalo'), fecha);
}

/** Spec 033: lo mismo con el porta TAG gratis (la fecha del cobro, en la zona de la privada). Lo decide la API, nunca el cliente. */
export async function metodosPortaTagGratis(m: EntityManager, privadaId: string, fecha: Fecha): Promise<readonly MetodoCaja[]> {
  return metodosVigentes(await leerPromo(m, privadaId, 'porta_tag_gratis'), fecha);
}

/**
 * Spec 033: piezas de porta TAG regaladas en el mes calendario de `hoy` (zona de la privada), solo en tickets vigentes: renglones
 * `porta_tag` con precio de tarifa > 0 e importe 0 (`piezasDeRegalo`, D-2). Los límites del mes se convierten a instantes con la zona
 * (gotcha de `creado_en::date`): el borde de mes es el de la privada, no el del servidor. Un ticket anulado deja de contar.
 */
export async function portaTagRegaladosEnElMes(m: EntityManager, privadaId: string, hoy: Fecha, zona: string): Promise<number> {
  const mes = hoy.slice(0, 7);
  const fila: { piezas: string | null } | undefined = await m
    .createQueryBuilder(TicketRenglon, 'r')
    .innerJoin(Ticket, 't', 't.id = r.ticketId')
    .select('sum(r.cantidad)', 'piezas')
    .where('t.privadaId = :privadaId', { privadaId })
    .andWhere("t.estado = 'vigente'")
    .andWhere("r.tipo = 'porta_tag' AND r.precioUnitarioCentavos > 0 AND r.importeCentavos = 0")
    .andWhere('t.creadoEn >= (:desde::timestamp AT TIME ZONE :zona) AND t.creadoEn < (:hasta::timestamp AT TIME ZONE :zona)', { desde: `${mes}-01`, hasta: `${siguienteMes(mes)}-01`, zona })
    .getRawOne();
  return Number(fila?.piezas ?? 0);
}

/** Promos de la privada activa (spec 024): solo el administrador (`config.administrar`, como los precios; Q3). */
@Injectable()
export class PromosService {
  constructor(
    private readonly contexto: ContextoSolicitud,
    private readonly bitacora: BitacoraService,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  private async privada(): Promise<Privada> {
    return this.contexto.manager().findOneByOrFail(Privada, { id: this.contexto.privadaActiva() });
  }

  private hoy(p: Privada): Fecha {
    return hoyEnZona(p.zonaHoraria, this.config.keyloopHoy);
  }

  private dto(tipo: TipoPromo, p: PromoCore, hoy: Fecha, regaladosMes?: number): PromoDto {
    return { tipo, activa: p.activa, inicio: p.inicio, fin: p.fin, metodos: [...p.metodos], aplicaHoy: promoVigente(p, hoy), ...(regaladosMes === undefined ? {} : { regaladosMes }) };
  }

  /** `regaladosMes` solo lo trae `porta_tag_gratis` (spec 033); `mes_regalo` sale como antes, y primero (la web anterior lo busca por tipo). */
  async listar(): Promise<PromosDto> {
    const privada = await this.privada();
    const hoy = this.hoy(privada);
    const m = this.contexto.manager();
    const promos: PromoDto[] = [];
    for (const tipo of TIPOS_PROMO) {
      const p = await leerPromo(m, privada.id, tipo);
      promos.push(this.dto(tipo, p, hoy, tipo === 'porta_tag_gratis' ? await portaTagRegaladosEnElMes(m, privada.id, hoy, privada.zonaHoraria) : undefined));
    }
    return { hoy, promos };
  }

  /**
   * Guarda la promo `tipo` (spec 033: `PUT /promos/:tipo`; `mes_regalo` conserva su URL). La fila se crea apagada si no existía (sin
   * fila = apagada, así que el "antes" es exacto) y se bloquea FOR UPDATE antes de cambiarla: dos administradores a la vez no se pisan la bitácora. Si lo pedido es igual a lo que había no hay
   * bitácora ni UPDATE; en particular, apagar una promo sin fila deja la fila apagada creada, sin entrada en la bitácora (no cambió nada).
   */
  async guardar(tipo: TipoPromo, d: GuardarPromoDto): Promise<PromoDto> {
    const inicio = d.inicio ?? null;
    const fin = d.fin ?? null;
    const error = errorFechasPromo(inicio, fin);
    if (error) {
      throw new ErrorApi(400, 'VALIDACION', 'Hay datos inválidos en la solicitud.', { campos: [{ campo: error.campo, codigo: 'invalido', mensaje: error.mensaje }] });
    }
    // `metodos` es opcional: la web anterior no lo manda y entonces se conservan los guardados (o los de omisión si no había fila).
    const pedidos = d.metodos === undefined ? null : normalizarMetodosPromo(d.metodos);
    if (pedidos && 'mensaje' in pedidos) {
      throw new ErrorApi(400, 'VALIDACION', 'Hay datos inválidos en la solicitud.', { campos: [{ campo: 'metodos', codigo: 'invalido', mensaje: pedidos.mensaje }] });
    }
    const m = this.contexto.manager();
    const s = this.contexto.sesion();
    const privadaId = this.contexto.privadaActiva();
    await m
      .createQueryBuilder()
      .insert()
      .into(Promo)
      .values({ empresaId: s.empresaId as string, privadaId, tipo, activa: false, metodos: [...METODOS_PROMO_OMISION[tipo]], creadoPor: s.usuarioId })
      .orIgnore()
      .updateEntity(false)
      .execute();
    const fila = await m.createQueryBuilder(Promo, 'p').where('p.privadaId = :privadaId AND p.tipo = :tipo', { privadaId, tipo }).setLock('pessimistic_write').getOneOrFail();
    const antes = nucleo(tipo, fila);
    const despues: PromoCore = { activa: d.activa, inicio, fin, metodos: pedidos ? pedidos.metodos : antes.metodos };
    const privada = await this.privada();
    const hoy = this.hoy(privada);
    const salida = async (p: PromoCore): Promise<PromoDto> => this.dto(tipo, p, hoy, tipo === 'porta_tag_gratis' ? await portaTagRegaladosEnElMes(m, privadaId, hoy, privada.zonaHoraria) : undefined);
    const mismosMetodos = antes.metodos.join() === despues.metodos.join();
    if (antes.activa === despues.activa && antes.inicio === despues.inicio && antes.fin === despues.fin && mismosMetodos) return salida(despues);

    // Sin trigger de `actualizado_en` (gotcha): se fija a mano.
    await m.update(Promo, { id: fila.id }, { ...despues, metodos: [...despues.metodos], actualizadoEn: new Date(), actualizadoPor: s.usuarioId });
    const accion = antes.activa === despues.activa ? 'editar' : despues.activa ? 'activar' : 'desactivar';
    await this.bitacora.registrar({
      entidad: 'promo', entidadId: fila.id, privadaId, accion, antes: { tipo, ...antes }, despues: { tipo, ...despues },
    });
    return salida(despues);
  }
}
