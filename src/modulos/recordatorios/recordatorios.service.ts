import { Inject, Injectable } from '@nestjs/common';
import type { Config } from '../../comun/config';
import { hoyEnZona } from '../../comun/hoy';
import { enmascarar } from '../../comun/whatsapp';
import { ContextoSolicitud } from '../../db/contexto-solicitud';
import { CONFIG } from '../../db/db.module';
import { Privada } from '../../db/entidades';
import { MAX_INTENTOS } from './estados';
import type { PendienteRecordatorioDto, ResumenRecordatoriosDto } from './recordatorios.dto';

/** Resumen diario de los recordatorios de la privada activa (spec 021): lo que dejó la corrida de ese día. */
@Injectable()
export class RecordatoriosService {
  constructor(
    private readonly contexto: ContextoSolicitud,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  async resumen(fecha?: string): Promise<ResumenRecordatoriosDto> {
    const m = this.contexto.manager();
    const privadaId = this.contexto.privadaActiva();
    const dia = fecha ?? hoyEnZona((await m.findOneByOrFail(Privada, { id: privadaId })).zonaHoraria, this.config.keyloopHoy);
    const [c]: { id: string; iniciada_en: Date; terminada_en: Date | null; enviados: number; fallidos: number; inciertos: number; sin_celular: number; sin_consentimiento: number }[] =
      await m.query('SELECT id, iniciada_en, terminada_en, enviados, fallidos, inciertos, sin_celular, sin_consentimiento FROM recordatorios_corridas WHERE privada_id = $1 AND fecha = $2', [privadaId, dia]);
    if (!c) return { fecha: dia, corrida: null, enviados: 0, fallidos: 0, inciertos: 0, sinCelular: 0, noAceptan: 0, pendientes: [] };
    const filas: { titular_id: string; nombre: string; celular: string; tipo: 'vence' | 'plazo'; casa: string | null; estado: string; error: string | null; intentos: number; actualizado_en: Date }[] = await m.query(
      `SELECT e.titular_id, t.nombre, e.celular, e.tipo, u.clave AS casa, e.estado, e.error, e.intentos, e.actualizado_en FROM recordatorios_envios e JOIN titulares t ON t.id = e.titular_id LEFT JOIN unidades u ON u.id = e.unidad_id
       WHERE e.corrida_id = $1 AND e.estado IN ('fallido', 'incierto', 'enviando') ORDER BY t.nombre, e.tipo`,
      [c.id],
    );
    const actualizada = filas.reduce((max, f) => (f.actualizado_en > max ? f.actualizado_en : max), c.terminada_en ?? c.iniciada_en);
    const pendientes = filas.map((f): PendienteRecordatorioDto => ({
      titularId: f.titular_id, nombre: f.nombre, celular: enmascarar(f.celular), tipo: f.tipo, casa: f.casa ?? null,
      // Un `enviando` que quedó así (la corrida se cayó a media llamada) tampoco se sabe si salió: se muestra como sin confirmar.
      estado: f.estado === 'fallido' ? 'fallido' : 'incierto', error: f.error, intentos: f.intentos,
      seReintenta: f.estado === 'fallido' && f.intentos < MAX_INTENTOS,
    }));
    return {
      fecha: dia,
      corrida: { iniciadaEn: c.iniciada_en.toISOString(), terminadaEn: c.terminada_en?.toISOString() ?? null, actualizadaEn: actualizada.toISOString() },
      enviados: c.enviados, fallidos: c.fallidos, inciertos: c.inciertos, sinCelular: c.sin_celular, noAceptan: c.sin_consentimiento, pendientes,
    };
  }
}
