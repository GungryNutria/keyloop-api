import { Inject, Injectable } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { cambiarContexto, conContexto, type ContextoSistema } from './contexto';
import { ContextoSolicitud } from './contexto-solicitud';

/** Un titular del celular para el bot (`bot_titulares`): residente activo en una privada activa, con la configuración de su privada que usa el bot. */
export interface TitularDelCelular {
  titularId: string;
  empresaId: string;
  privadaId: string;
  privadaNombre: string;
  unidad: string | null;
  nombre: string;
  botActivo: boolean;
  modalidad: 'por_tag' | 'por_unidad';
  /** Sus TAGs no cancelados. */
  tags: number;
  /** Su privada manda avisos de pago (`recordatorios_activos`, spec 021). */
  avisosActivos: boolean;
}

interface FilaTitular {
  titular_id: string;
  empresa_id: string;
  privada_id: string;
  privada_nombre: string;
  unidad_clave: string | null;
  nombre: string;
  bot_activo: boolean;
  modalidad_cobro: 'por_tag' | 'por_unidad';
  n_tags: number;
  avisos_activos: boolean;
}

/**
 * Acceso a la base del bot de WhatsApp (spec 022, T-1). No hay sesión: cada entrante es una transacción con el rol `bot`, que sin privada
 * solo ve `bot_entrantes` y `bot_conversaciones`.
 * - `enPrivada`: la misma transacción pasa a una privada (rol `bot`) para escribir ahí (consentimiento y bitácora).
 * - `comoSistema`: tramo final de solo lectura de una privada (`ContextoSolicitud.ejecutarSistema`) para reusar el cobro. Deja la
 *   transacción READ ONLY: va al final, después de toda escritura.
 */
@Injectable()
export class BotDb {
  constructor(
    @Inject(DataSource) private readonly ds: DataSource,
    private readonly contexto: ContextoSolicitud,
  ) {}

  transaccion<T>(fn: (m: EntityManager) => Promise<T>): Promise<T> {
    return conContexto(this.ds, { empresaId: null, privadas: [], rol: 'bot' }, fn);
  }

  async titulares(m: EntityManager, celular: string): Promise<TitularDelCelular[]> {
    const filas: FilaTitular[] = await m.query('SELECT * FROM bot_titulares($1)', [celular]);
    return filas.map((f) => ({
      titularId: f.titular_id, empresaId: f.empresa_id, privadaId: f.privada_id, privadaNombre: f.privada_nombre, unidad: f.unidad_clave, nombre: f.nombre,
      botActivo: f.bot_activo, modalidad: f.modalidad_cobro, tags: f.n_tags, avisosActivos: f.avisos_activos,
    }));
  }

  enPrivada(m: EntityManager, ctx: ContextoSistema): Promise<void> {
    return cambiarContexto(m, { empresaId: ctx.empresaId, privadas: [ctx.privadaId], privadaId: ctx.privadaId, rol: 'bot' });
  }

  comoSistema<T>(m: EntityManager, ctx: ContextoSistema, fn: () => Promise<T>): Promise<T> {
    return this.contexto.ejecutarSistema(m, ctx, fn);
  }
}
