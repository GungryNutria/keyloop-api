import { Inject, Injectable, Logger } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { firmaValida } from '../../comun/bot-firma';
import type { Config } from '../../comun/config';
import { ErrorApi } from '../../comun/error-api';
import { enmascarar } from '../../comun/whatsapp';
import { hoyEnZona } from '../../comun/hoy';
import { contarEntrante } from '../../core/bot';
import { conversar, CONVERSACION_NUEVA, INACTIVIDAD_MS, respuestasAdeudo, TEXTO, type AdeudoBot, type Conversacion, type Efecto, type EstadoBot, type Respuesta, type TitularBot } from '../../core/bot-conversacion';
import { suspendeEl, venceEl } from '../../core/fechas-cobranza';
import { sumarDias, sumarMeses } from '../../core/meses';
import { BotDb, type TitularDelCelular } from '../../db/bot';
import { CONFIG } from '../../db/db.module';
import { Privada } from '../../db/entidades';
import type { MetodoDto } from '../cobro/cobro.dto';
import { CobroService } from '../cobro/cobro.service';
import { borradorAPagar, enAvisoDeVence, periodoQueVence } from '../recordatorios/monto';
import { guardarAviso, leerAviso, vistaAviso } from '../titulares/avisos-whatsapp';
import type { RespuestaEntrantesDto } from './bot.dto';
import { esTransitorio } from './errores';
import { mensajeGraph } from './graph';
import { entrantesDe, type Entrante } from './meta';

interface FilaConversacion {
  estado: EstadoBot;
  contexto: Partial<Conversacion>;
  ultimo_entrante_en: Date | null;
  ventana_inicio: Date | null;
  entrantes_ventana: number;
  silenciado_hasta: Date | null;
}

/**
 * Entrantes del bot de WhatsApp (spec 022, T-1). Por cada mensaje, UNA transacción con el rol `bot`:
 * 1. la conversación del celular `FOR UPDATE` (dos mensajes del mismo celular se procesan en orden);
 * 2. el `wamid` en `bot_entrantes` (UNIQUE): un reenvío no se procesa dos veces (AC-2);
 * 3. el límite de P-6 (20 mensajes en 10 min; el 21 recibe UN aviso y el celular queda en pausa 10 min);
 * 4. `conversar` (pura) con los titulares del celular (`bot_titulares`), y se guarda el estado;
 * 5. el efecto: BAJA/ALTA en la privada de cada titular (rol `bot`) o "ver lo que debo" (solo lectura, al final).
 * Si algo falla (N1): un error transitorio (`esTransitorio`) revierte y n8n reintenta (el `wamid` aún no quedó guardado); cualquier otro
 * se repetiría en cada reintento, así que el `wamid` se guarda marcado con `error` y se le contesta "no pude…" (los demás mensajes del
 * mismo webhook siguen).
 */
@Injectable()
export class BotService {
  private readonly log = new Logger('Bot');

  constructor(
    private readonly db: BotDb,
    private readonly cobro: CobroService,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  async entrantes(cuerpo: Buffer, firma: string | undefined, ahora = new Date()): Promise<RespuestaEntrantesDto> {
    // AC-1: sin firma válida no se guarda nada.
    if (!firmaValida(cuerpo, firma, this.config.bot.appSecret)) {
      this.log.warn('bot-firma-invalida');
      throw new ErrorApi(401, 'FIRMA_INVALIDA', 'La firma del webhook no es válida.');
    }
    let payload: unknown;
    try {
      payload = JSON.parse(cuerpo.toString('utf8'));
    } catch {
      throw new ErrorApi(400, 'VALIDACION', 'El cuerpo no es JSON.');
    }
    const mensajes: Record<string, unknown>[] = [];
    for (const e of entrantesDe(payload)) {
      if (!e.celular) {
        this.log.warn(`bot-celular-no-mx wa=${enmascarar(e.waId)}`);
        continue;
      }
      let respuestas: Respuesta[];
      try {
        respuestas = await this.procesar(e, e.celular, ahora);
      } catch (err) {
        if (esTransitorio(err)) throw err;
        respuestas = await this.marcarError(e, e.celular, err);
      }
      for (const r of respuestas) mensajes.push(mensajeGraph(e.waId, r));
    }
    return { mensajes };
  }

  /** N1: el entrante que falló sin remedio queda guardado (Meta no lo reintenta sin fin) y se le contesta una vez. */
  private async marcarError(e: Entrante, celular: string, err: unknown): Promise<Respuesta[]> {
    const codigo = err !== null && typeof err === 'object' && typeof (err as { code?: unknown }).code === 'string' ? (err as { code: string }).code : (err as Error)?.name ?? 'desconocido';
    this.log.error(`bot-error celular=${enmascarar(celular)} codigo=${codigo}`);
    const [nuevo]: { id: string }[] = await this.db.transaccion((m) =>
      m.query('INSERT INTO bot_entrantes (wamid, celular, tipo, opcion, error) VALUES ($1, $2, $3, $4, true) ON CONFLICT (wamid) DO NOTHING RETURNING id', [e.wamid, celular, e.entrada.tipo, e.opcion]),
    );
    return nuevo ? [{ tipo: 'texto', texto: TEXTO.error }] : [];
  }

  private procesar(e: Entrante, celular: string, ahora: Date): Promise<Respuesta[]> {
    return this.db.transaccion(async (m) => {
      await m.query('INSERT INTO bot_conversaciones (celular) VALUES ($1) ON CONFLICT (celular) DO NOTHING', [celular]);
      const [f]: FilaConversacion[] = await m.query(
        'SELECT estado, contexto, ultimo_entrante_en, ventana_inicio, entrantes_ventana, silenciado_hasta FROM bot_conversaciones WHERE celular = $1 FOR UPDATE',
        [celular],
      );
      const [nuevo]: { id: string }[] = await m.query(
        'INSERT INTO bot_entrantes (wamid, celular, tipo, opcion) VALUES ($1, $2, $3, $4) ON CONFLICT (wamid) DO NOTHING RETURNING id',
        [e.wamid, celular, e.entrada.tipo, e.opcion],
      );
      const quien = `celular=${enmascarar(celular)}`;
      if (!nuevo) {
        this.log.log(`bot-duplicado ${quien}`);
        return [];
      }
      const limite = contarEntrante({ ventanaInicio: f.ventana_inicio, entrantesVentana: f.entrantes_ventana, silenciadoHasta: f.silenciado_hasta }, ahora);
      const contador = [limite.contador.ventanaInicio, limite.contador.entrantesVentana, limite.contador.silenciadoHasta];
      if (!limite.permitido) {
        await m.query('UPDATE bot_conversaciones SET ventana_inicio = $2, entrantes_ventana = $3, silenciado_hasta = $4, actualizado_en = now() WHERE celular = $1', [celular, ...contador]);
        this.log.warn(`bot-silenciado ${quien}${limite.avisar ? ' aviso=1' : ''}`);
        return limite.avisar ? [{ tipo: 'texto', texto: TEXTO.limite }] : [];
      }

      const titulares = await this.db.titulares(m, celular);
      const previa: Conversacion = { ...CONVERSACION_NUEVA, ...f.contexto, estado: f.estado, ultimoEntranteEn: f.ultimo_entrante_en?.toISOString() ?? null };
      const paso = conversar(previa, e.entrada, titulares.map(aBot), ahora);
      if (paso.apagado) {
        // AC-13: privada con el bot apagado; ni el estado ni la actividad cambian: solo el límite y cuándo se le avisó (una vez cada 24 h).
        await m.query(
          `UPDATE bot_conversaciones SET contexto = contexto || jsonb_build_object('apagadoAvisadoEn', $5::text), ventana_inicio = $2, entrantes_ventana = $3,
             silenciado_hasta = $4, actualizado_en = now() WHERE celular = $1`,
          [celular, ...contador, paso.conversacion.apagadoAvisadoEn],
        );
        this.log.log(`bot-apagado ${quien}${paso.respuestas.length > 0 ? ' aviso=1' : ''}${paso.efecto ? ` efecto=${paso.efecto.tipo}` : ''}`);
        // N-a: BAJA (o STOP) vale aunque ninguna de sus privadas tenga el bot.
        await this.aplicarAvisos(m, titulares, paso.efecto);
        return paso.respuestas;
      }
      const c = paso.conversacion;
      const expira = c.estado === 'con_oficina' && c.calladoHasta ? c.calladoHasta : c.ultimoEntranteEn ? new Date(new Date(c.ultimoEntranteEn).getTime() + INACTIVIDAD_MS).toISOString() : null;
      const { estado, ultimoEntranteEn, ...contexto } = c;
      await m.query(
        `UPDATE bot_conversaciones SET estado = $2, contexto = $3, ultimo_entrante_en = $4, expira_en = $5, version = version + 1,
           ventana_inicio = $6, entrantes_ventana = $7, silenciado_hasta = $8, actualizado_en = now() WHERE celular = $1`,
        [celular, estado, JSON.stringify(contexto), ultimoEntranteEn, expira, ...contador],
      );
      this.log.log(`bot-entrante ${quien} tipo=${e.entrada.tipo} estado=${f.estado}->${estado}${paso.efecto ? ` efecto=${paso.efecto.tipo}` : ''}`);

      await this.aplicarAvisos(m, titulares, paso.efecto);
      if (paso.efecto?.tipo === 'ver_adeudo') {
        const id = paso.efecto.titularId;
        const t = titulares.find((x) => x.titularId === id) as TitularDelCelular;
        return [...paso.respuestas, ...respuestasAdeudo(aBot(t), paso.efecto.varios, await this.adeudo(m, t))];
      }
      return paso.respuestas;
    });
  }

  private async aplicarAvisos(m: EntityManager, titulares: TitularDelCelular[], efecto: Efecto | null): Promise<void> {
    if (efecto?.tipo !== 'avisos') return;
    const ids = new Set(efecto.titularIds);
    for (const t of titulares.filter((x) => ids.has(x.titularId))) await this.cambiarAvisos(m, t, efecto.acepta);
  }

  /** BAJA/ALTA (spec 022): la misma regla que la caja y el portal (solo si cambia lo que vale hoy), con origen `whatsapp` y autor sistema. */
  private async cambiarAvisos(m: EntityManager, t: TitularDelCelular, acepta: boolean): Promise<void> {
    await this.db.enPrivada(m, { empresaId: t.empresaId, privadaId: t.privadaId });
    const [titular]: { celular: string | null }[] = await m.query('SELECT celular FROM titulares WHERE id = $1 FOR SHARE', [t.titularId]);
    if (!titular?.celular) return;
    const antes = vistaAviso(await leerAviso(m, t.titularId), titular.celular);
    if (antes.acepta === acepta) return;
    await guardarAviso(m, { empresaId: t.empresaId, privadaId: t.privadaId, titularId: t.titularId, celular: titular.celular, acepta, origen: 'whatsapp', usuarioId: null, cuentaResidenteId: null });
    await m.query(
      `INSERT INTO bitacora (empresa_id, privada_id, usuario_id, autor_sistema, entidad, entidad_id, accion, antes, despues)
       VALUES ($1, $2, NULL, 'whatsapp', 'titular', $3, 'avisos_whatsapp', $4, $5)`,
      [t.empresaId, t.privadaId, t.titularId, JSON.stringify({ acepta: antes.acepta }), JSON.stringify({ acepta, origen: 'whatsapp' })],
    );
  }

  /**
   * "Ver lo que debo" (spec 022, Q3 y H1): el borrador compartido con el aviso (`borradorAPagar`) y la vista previa de la caja. Va en solo
   * lectura al final de la transacción. Un error de negocio del cobro (p. ej. sin tarifa) se contesta "no pude consultar"; uno de la base
   * revierte todo y n8n reintenta.
   */
  private async adeudo(m: EntityManager, t: TitularDelCelular): Promise<AdeudoBot | 'nada' | null> {
    try {
      return await this.db.comoSistema(m, { empresaId: t.empresaId, privadaId: t.privadaId }, async () => {
        const p = await m.findOneByOrFail(Privada, { id: t.privadaId });
        // El periodo del aviso 1 de hoy: lo por vencer es exactamente ese aviso (mismo total).
        const hoy = hoyEnZona(p.zonaHoraria, this.config.keyloopHoy);
        const periodo = periodoQueVence(hoy, p.diaInicioPeriodo);
        // «Por vencer» solo en los días del aviso 1 (N-b); antes, «Estás al corriente» con [Adelantar].
        const enAviso = enAvisoDeVence(hoy, p.diaInicioPeriodo, p.avisoVenceDias);
        const a = borradorAPagar(await this.cobro.propuesta(t.titularId), periodo, p.metodoPagoOmision as MetodoDto, enAviso);
        if (!a) return 'nada' as const;
        const v = a.borrador ? await this.cobro.vistaPrevia(a.borrador) : null;
        const conceptos = (v?.renglones ?? []).flatMap((r) =>
          (r.tipo === 'mensual' || r.tipo === 'cuota_unidad') && r.desdeMes && r.hastaMes
            ? [{ tag: r.tipo === 'mensual' ? `TAG ${r.numero ?? ''}`.trim() : null, desdeMes: r.desdeMes, hastaMes: r.hastaMes, importeCentavos: r.importeCentavos }]
            : [],
        );
        // Las fechas del aviso 1 (`seleccion.ts#avisosDe`) para el periodo que vence.
        const pagado = sumarMeses(periodo, -1);
        return {
          variante: a.variante, totalCentavos: v?.totalCentavos ?? 0, conceptos, siguiente: a.siguiente,
          venceEl: venceEl(pagado, p.diaInicioPeriodo), ultimoDia: sumarDias(suspendeEl(pagado, p.mesesGracia, p.diaInicioPeriodo, p.diasParaPagar), -1),
        };
      });
    } catch (e) {
      if (!(e instanceof ErrorApi)) throw e;
      this.log.warn(`bot-adeudo-error titular=${t.titularId} ${(e.getResponse() as { codigo?: string }).codigo ?? e.getStatus()}`);
      return null;
    }
  }
}

function aBot(t: TitularDelCelular): TitularBot {
  return { id: t.titularId, nombre: t.nombre, privadaNombre: t.privadaNombre, unidad: t.unidad, botActivo: t.botActivo, modalidad: t.modalidad, tags: t.tags, avisosActivos: t.avisosActivos };
}
