import { Inject, Injectable } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import type { Config } from '../../comun/config';
import { ErrorApi } from '../../comun/error-api';
import { hoyEnZona } from '../../comun/hoy';
import type { Fecha } from '../../core/meses';
import { errorFechasPromo, type Promo as PromoCore, promoVigente, type TipoPromo } from '../../core/promos';
import { ContextoSolicitud } from '../../db/contexto-solicitud';
import { CONFIG } from '../../db/db.module';
import { Privada, Promo } from '../../db/entidades';
import { BitacoraService } from '../bitacora/bitacora.service';
import type { GuardarPromoDto, PromoDto, PromosDto } from './promos.dto';

const APAGADA: PromoCore = { activa: false, inicio: null, fin: null };

const nucleo = (p: Promo | null): PromoCore => (p ? { activa: p.activa, inicio: p.inicio, fin: p.fin } : APAGADA);

/** La promo `tipo` de la privada (sin fila: apagada y sin fechas). Con el manager de quien llama: corre en el panel, el sistema y la pasarela. */
export async function leerPromo(m: EntityManager, privadaId: string, tipo: TipoPromo): Promise<PromoCore> {
  return nucleo(await m.findOneBy(Promo, { privadaId, tipo }));
}

/** Spec 024: si el mes de regalo de la privada aplica en `fecha` (la del cobro o la de la corrida, en la zona de la privada). */
export async function mesRegaloVigente(m: EntityManager, privadaId: string, fecha: Fecha): Promise<boolean> {
  return promoVigente(await leerPromo(m, privadaId, 'mes_regalo'), fecha);
}

/** Promos de la privada activa (spec 024): solo el administrador (`config.administrar`, como los precios; Q3). */
@Injectable()
export class PromosService {
  constructor(
    private readonly contexto: ContextoSolicitud,
    private readonly bitacora: BitacoraService,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  private async hoy(): Promise<Fecha> {
    const p = await this.contexto.manager().findOneByOrFail(Privada, { id: this.contexto.privadaActiva() });
    return hoyEnZona(p.zonaHoraria, this.config.keyloopHoy);
  }

  private dto(p: PromoCore, hoy: Fecha): PromoDto {
    return { tipo: 'mes_regalo', activa: p.activa, inicio: p.inicio, fin: p.fin, aplicaHoy: promoVigente(p, hoy) };
  }

  async listar(): Promise<PromosDto> {
    const hoy = await this.hoy();
    const p = await leerPromo(this.contexto.manager(), this.contexto.privadaActiva(), 'mes_regalo');
    return { hoy, promos: [this.dto(p, hoy)] };
  }

  /**
   * Guarda el mes de regalo. La fila se crea apagada si no existía (sin fila = apagada, así que el "antes" es exacto) y se bloquea
   * FOR UPDATE antes de cambiarla: dos administradores a la vez no se pisan la bitácora. Si lo pedido es igual a lo que había no hay
   * bitácora ni UPDATE; en particular, apagar una promo sin fila deja la fila apagada creada, sin entrada en la bitácora (no cambió nada).
   */
  async guardarMesRegalo(d: GuardarPromoDto): Promise<PromoDto> {
    const inicio = d.inicio ?? null;
    const fin = d.fin ?? null;
    const error = errorFechasPromo(inicio, fin);
    if (error) {
      throw new ErrorApi(400, 'VALIDACION', 'Hay datos inválidos en la solicitud.', { campos: [{ campo: error.campo, codigo: 'invalido', mensaje: error.mensaje }] });
    }
    const m = this.contexto.manager();
    const s = this.contexto.sesion();
    const privadaId = this.contexto.privadaActiva();
    await m
      .createQueryBuilder()
      .insert()
      .into(Promo)
      .values({ empresaId: s.empresaId as string, privadaId, tipo: 'mes_regalo', activa: false, creadoPor: s.usuarioId })
      .orIgnore()
      .updateEntity(false)
      .execute();
    const fila = await m.createQueryBuilder(Promo, 'p').where('p.privadaId = :privadaId AND p.tipo = :tipo', { privadaId, tipo: 'mes_regalo' }).setLock('pessimistic_write').getOneOrFail();
    const antes = nucleo(fila);
    const despues: PromoCore = { activa: d.activa, inicio, fin };
    const hoy = await this.hoy();
    if (antes.activa === despues.activa && antes.inicio === despues.inicio && antes.fin === despues.fin) return this.dto(despues, hoy);

    // Sin trigger de `actualizado_en` (gotcha): se fija a mano.
    await m.update(Promo, { id: fila.id }, { ...despues, actualizadoEn: new Date(), actualizadoPor: s.usuarioId });
    const accion = antes.activa === despues.activa ? 'editar' : despues.activa ? 'activar' : 'desactivar';
    await this.bitacora.registrar({
      entidad: 'promo', entidadId: fila.id, privadaId, accion, antes: { tipo: 'mes_regalo', ...antes }, despues: { tipo: 'mes_regalo', ...despues },
    });
    return this.dto(despues, hoy);
  }
}
