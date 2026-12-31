import { Inject, Injectable } from '@nestjs/common';
import type { Config } from '../../comun/config';
import { hoyEnZona } from '../../comun/hoy';
import { esPadreDeFamilia } from '../../core/acceso-padres';
import { puede } from '../../core/matriz';
import { ContextoSolicitud } from '../../db/contexto-solicitud';
import { CONFIG } from '../../db/db.module';
import { CargaPanel, Privada, Usuario } from '../../db/entidades';
import { BitacoraService } from '../bitacora/bitacora.service';
import { calendarioDe } from '../calendario/calendario';
import { type FilaTag, tagsVigentes } from '../carga-panel/tags-vigentes';
import { bloquearPrivada, instanteDeLaBase } from '../unidades/casa';
import type { AccesoPadresDto, AfectaAccesoPadresDto } from './configuracion.dto';

/** Spec 028: el switch «Acceso de padres de familia» de la privada activa. No toca cobranza ni la suspensión 019. */
@Injectable()
export class AccesoPadresService {
  constructor(
    private readonly contexto: ContextoSolicitud,
    private readonly bitacora: BitacoraService,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  private privada(): Promise<Privada> {
    return this.contexto.manager().findOneByOrFail(Privada, { id: this.contexto.sesion().privadaActivaId as string });
  }

  /** El estado lo ven los tres roles (la caja explica por qué no abre la pluma); a cuántos afecta, solo quien ve la carga. */
  async leer(): Promise<AccesoPadresDto> {
    const m = this.contexto.manager();
    const p = await this.privada();
    const ultima = await m.findOne(CargaPanel, { where: { privadaId: p.id }, order: { generadaEn: 'DESC', id: 'DESC' }, select: { id: true, padresSuspendidos: true } });
    const autor = p.padresCambioPor ? await m.findOne(Usuario, { where: { id: p.padresCambioPor }, select: { id: true, nombre: true } }) : null;
    return {
      suspendido: p.padresSuspendidos,
      cambiadoEn: p.padresCambioEn?.toISOString() ?? null,
      cambiadoPor: p.padresCambioPor ? { id: p.padresCambioPor, nombre: autor?.nombre ?? '' } : null,
      cargaPendiente: p.padresSuspendidos !== (ultima?.padresSuspendidos ?? false),
      afecta: puede('panel.exportar', this.contexto.sesion().rol) ? await this.afecta(p) : null,
    };
  }

  private async afecta(p: Privada): Promise<AfectaAccesoPadresDto> {
    const m = this.contexto.manager();
    const padres = (await tagsVigentes(m, p, hoyEnZona(p.zonaHoraria, this.config.keyloopHoy), await calendarioDe(m, p.id))).filter(esPadreDeFamilia);
    const titulares = (xs: FilaTag[]): number => new Set(xs.map((x) => x.titular_id)).size;
    return { titulares: titulares(padres), tags: padres.length, sinPuesto: titulares(padres.filter((x) => x.puesto === null)) };
  }

  /** Idempotente: repetir el valor no escribe nada. La privada va bloqueada para que dos cambios a la vez no dupliquen la bitácora. */
  async cambiar(suspendido: boolean): Promise<AccesoPadresDto> {
    const m = this.contexto.manager();
    const s = this.contexto.sesion();
    await bloquearPrivada(m, s.privadaActivaId as string);
    const p = await this.privada();
    if (p.padresSuspendidos !== suspendido) {
      const ahora = await instanteDeLaBase(m);
      await m.update(Privada, { id: p.id }, { padresSuspendidos: suspendido, padresCambioEn: ahora, padresCambioPor: s.usuarioId, actualizadoEn: ahora, actualizadoPor: s.usuarioId });
      await this.bitacora.registrar({
        entidad: 'configuracion', entidadId: p.id, privadaId: p.id, accion: suspendido ? 'suspender_acceso_padres' : 'reabrir_acceso_padres',
        antes: { padresSuspendidos: p.padresSuspendidos }, despues: { padresSuspendidos: suspendido },
      });
    }
    return this.leer();
  }
}
