import { Inject, Injectable, Logger } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import type { Config } from '../../comun/config';
import type { ModalidadCobro } from '../../core/casa';
import { hoyEnZona, horaEnZona } from '../../comun/hoy';
import type { ContextoSistema } from '../../db/contexto';
import { CONFIG } from '../../db/db.module';
import { Privada, Tag, Titular, Unidad } from '../../db/entidades';
import { TareaDb, type PrivadaTarea } from '../../db/tarea';
import type { BorradorDto, MetodoDto, PropuestaDto } from '../cobro/cobro.dto';
import { CobroService } from '../cobro/cobro.service';
import { borradorDeAdeudo } from '../residente/adeudo';
import { ENVIADOR_AVISO, type EnviadorAviso } from './enviador-aviso';
import { cerrarCorrida, guardarDesenlace, reservarCorrida, reservarEnvio } from './envios';
import { desenlace, MAX_INTENTOS, type Desenlace } from './estados';
import { fechaAviso, pesosAviso } from './formato';
import { seleccionar, type Candidato } from './seleccion';

/** Después de esta hora local ya no se manda nada aunque la corrida no haya salido (nadie quiere un aviso de cobro de noche). */
export const HORA_MAXIMA = 20;
/** Ritmo moderado hacia Meta (decisión del Chief, Q5): sin tope, pero sin ráfagas que compartan el tier con los códigos de acceso. */
export const PAUSA_MS = 1000;

export type ResultadoPrivada = { privadaId: string } & (
  | { resultado: 'fuera_de_hora' | 'ya_corrio' }
  | { resultado: 'pausada' | 'pendiente' | 'terminada'; enviados: number; fallidos: number; inciertos: number; sinCelular: number; noAceptan: number }
);

interface Aviso {
  candidato: Candidato;
  parametros: string[];
}

const esperar = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Recordatorios de pago por WhatsApp (spec 021, T-3). Lo corre la CLI `recordatorios.js` cada hora (tarea programada de Coolify):
 * 1. un solo proceso a la vez (candado consultivo de sesión);
 * 2. por privada con recordatorios encendidos, solo desde su hora local configurada y hasta las 20:00;
 * 3. una corrida por privada y día: si ya terminó, "ya corrió hoy"; si no, se retoma;
 * 4. la selección y los totales en solo lectura (misma regla y misma cuenta que la caja y el portal);
 * 5. por aviso: reservar (releyendo si ya pagó) → Meta fuera de la transacción → guardar el desenlace y la bitácora;
 * 6. ante un 429/130429 de Meta se detiene y la siguiente hora retoma. Un `fallido` se reintenta en la siguiente corrida.
 */
@Injectable()
export class RecordatoriosJob {
  private readonly log = new Logger('Recordatorios');

  constructor(
    private readonly db: TareaDb,
    private readonly cobro: CobroService,
    @Inject(ENVIADOR_AVISO) private readonly enviar: EnviadorAviso,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  async correr(o: { ahora?: Date; pausaMs?: number } = {}): Promise<ResultadoPrivada[] | 'apagado' | 'ocupado'> {
    if (this.config.recordatorios.modo === 'apagado') return 'apagado';
    const candado = await this.db.candado();
    if (!candado) return 'ocupado';
    try {
      const resultados: ResultadoPrivada[] = [];
      // Con `ahora` (pruebas) el reloj queda fijo; si no, es la hora real en cada consulta (la corrida puede durar varios minutos).
      const reloj = o.ahora ? () => o.ahora as Date : () => new Date();
      for (const p of await this.db.privadas()) {
        try {
          const r = await this.privada(p, reloj, o.pausaMs ?? PAUSA_MS);
          resultados.push(r);
          // El límite de Meta es del número, no de la privada: un 429 detiene toda la corrida; las privadas que falten van en la siguiente hora.
          if (r.resultado === 'pausada') break;
        } catch (e) {
          // Una privada con problemas no detiene a las demás; su corrida queda sin terminar y se retoma en la siguiente hora.
          this.log.error(`recordatorios-error privada=${p.privadaId} ${(e as Error).message}`);
        }
      }
      return resultados;
    } finally {
      await candado.soltar();
    }
  }

  private async privada(p: PrivadaTarea, reloj: () => Date, pausaMs: number): Promise<ResultadoPrivada> {
    const hora = horaEnZona(p.zonaHoraria, reloj());
    if (hora < p.recordatoriosHora || hora > HORA_MAXIMA) return { privadaId: p.privadaId, resultado: 'fuera_de_hora' };
    const ctx: ContextoSistema = { empresaId: p.empresaId, privadaId: p.privadaId };
    const fecha = hoyEnZona(p.zonaHoraria, this.config.keyloopHoy);
    const corrida = await this.db.escribir(ctx, (m) => reservarCorrida(m, ctx, fecha));
    if (corrida.terminadaEn) return { privadaId: p.privadaId, resultado: 'ya_corrio' };

    const { avisos, sinCelular, noAceptan } = await this.db.leer(ctx, (m) => this.avisos(m, p.privadaId, fecha));
    let pausada = false;
    let pendiente = false;
    const conteo = { enviados: 0, fallidos: 0, inciertos: 0 };
    let llamadas = 0;
    for (const a of avisos) {
      // Pasadas las 20:00 locales ya no se manda nada: la corrida queda abierta (sin `terminada_en`) y lo que falte no sale hoy.
      if (horaEnZona(p.zonaHoraria, reloj()) > HORA_MAXIMA) {
        pendiente = true;
        break;
      }
      const reserva = await this.db.escribir(ctx, (m) => reservarEnvio(m, ctx, corrida.id, a.candidato));
      if (!reserva) continue;
      // El ritmo moderado es entre llamadas reales a Meta: un aviso que no se reserva (ya pagó, ya salió) no espera.
      if (llamadas++ > 0 && pausaMs > 0) await esperar(pausaMs);
      let d: Desenlace;
      try {
        d = desenlace(await this.enviar({ celular: a.candidato.celular, tipo: a.candidato.tipo, parametros: a.parametros }));
      } catch {
        // El enviador no debería lanzar; si lo hace no sabemos si salió: incierto, como un timeout.
        d = { estado: 'incierto', wamid: null, error: 'excepcion', pausar: false, agotado: true };
      }
      await this.db.escribir(ctx, (m) => guardarDesenlace(m, ctx, reserva, a.candidato, d));
      conteo[d.estado === 'enviado' ? 'enviados' : d.estado === 'fallido' ? 'fallidos' : 'inciertos']++;
      if (d.estado === 'fallido' && !d.agotado && reserva.intentos < MAX_INTENTOS) pendiente = true;
      if (d.pausar) {
        pausada = true;
        this.log.warn(`recordatorios-pausa privada=${p.privadaId} ${d.error}`);
        break;
      }
    }
    const terminar = !pausada && !pendiente;
    await this.db.escribir(ctx, (m) => cerrarCorrida(m, corrida.id, { sinCelular, noAceptan }, terminar));
    const resultado = pausada ? 'pausada' : pendiente ? 'pendiente' : 'terminada';
    this.log.log(`recordatorios privada=${p.privadaId} ${resultado} enviados=${conteo.enviados} fallidos=${conteo.fallidos} inciertos=${conteo.inciertos}`);
    return { privadaId: p.privadaId, resultado, ...conteo, sinCelular, noAceptan };
  }

  /** Solo lectura: a quién avisar hoy y con qué datos (privada, vence, último día, total). Corre en el contexto de sistema de la privada. */
  private async avisos(m: EntityManager, privadaId: string, hoy: string): Promise<{ avisos: Aviso[]; sinCelular: number; noAceptan: number }> {
    const p = await m.findOneByOrFail(Privada, { id: privadaId });
    const modalidad = p.modalidadCobro as ModalidadCobro;
    const [titulares, tags, consentimientos, casas] = await Promise.all([
      m.find(Titular, { where: { estado: 'activo' }, select: { id: true, estado: true, celular: true, tipo: true, unidadId: true, creadoEn: true } }),
      m.find(Tag, { where: { estadoAdmin: 'activo' } }),
      m.query('SELECT titular_id, acepta, celular FROM avisos_whatsapp') as Promise<{ titular_id: string; acepta: boolean; celular: string }[]>,
      // T-3b: en cobro por casa, las casas (con o sin TAGs) reciben su propio aviso.
      modalidad === 'por_unidad' ? m.find(Unidad, { where: { estado: 'activa' } }) : Promise.resolve([] as Unidad[]),
    ]);
    const sel = seleccionar(titulares, tags, new Map(consentimientos.map((c) => [c.titular_id, { acepta: c.acepta, celular: c.celular }])), {
      hoy, mesesGracia: p.mesesGracia, diasAviso: p.diasAviso, diaInicio: p.diaInicioPeriodo, diasParaPagar: p.diasParaPagar,
      avisoVenceDias: p.avisoVenceDias, avisoPlazoActivo: p.avisoPlazoActivo, avisoPlazoDias: p.avisoPlazoDias, modalidad,
    }, casas);
    const avisos: Aviso[] = [];
    for (const c of sel.candidatos) {
      try {
        const total = await this.total(await this.cobro.propuesta(c.titularId), c, p.metodoPagoOmision as MetodoDto);
        // Sin nada que cobrar (escolares por ciclo, sin tarifa mensual) no hay aviso de pago.
        if (total > 0) avisos.push({ candidato: c, parametros: [p.nombre, fechaAviso(c.venceEl), fechaAviso(c.ultimoDia), pesosAviso(total)] });
      } catch (e) {
        this.log.warn(`recordatorios-total titular=${c.titularId} ${(e as Error).message}`);
      }
    }
    return { avisos, sinCelular: sel.sinCelular, noAceptan: sel.noAceptan };
  }

  /**
   * Con la misma cuenta que la caja (propuesta + vista previa).
   * - Aviso de casa (T-3b): solo la cuota de la casa, una vez (sin los TAGs propios del destinatario). Aviso 1: la mensualidad del periodo
   *   que vence; aviso 2: los meses que la casa debe.
   * - Aviso por TAG: aviso 1, una mensualidad de cada TAG que vence ese periodo; aviso 2, todo lo que deben sus TAGs (como
   *   `GET /residente/adeudo`, sin la cuota de una casa, que tiene su propio aviso).
   */
  private async total(propuesta: PropuestaDto, c: Candidato, metodo: MetodoDto): Promise<number> {
    const alCorriente = (estado: string, desde: string | null) => (estado === 'OK' || estado === 'AVISAR') && desde === c.periodo;
    let borrador: BorradorDto | null;
    if (c.unidadId) {
      const cuota = propuesta.cuotaCasa?.unidadId === c.unidadId ? propuesta.cuotaCasa : undefined;
      const casa = !cuota ? undefined
        : c.tipo === 'vence' ? (alCorriente(cuota.estadoActual, cuota.desdeMes) ? { desde: c.periodo, meses: 1 } : undefined)
        : cuota.estadoActual === 'MOROSO' ? { desde: cuota.desdeMes, meses: cuota.meses } : undefined;
      borrador = casa ? { titularId: propuesta.titularId, renglones: [], cuotaCasa: casa, metodo } : null;
    } else if (c.tipo === 'plazo') {
      const adeudo = borradorDeAdeudo(propuesta, metodo);
      borrador = adeudo && adeudo.renglones.length > 0 ? { titularId: adeudo.titularId, renglones: adeudo.renglones, metodo } : null;
    } else {
      const renglones = propuesta.renglones
        .filter((r) => r.esquema === 'mensual' && alCorriente(r.estadoActual, r.desdeMes))
        .map((r) => ({ tagId: r.tagId, esquema: 'mensual' as const, desde: c.periodo, meses: 1 }));
      borrador = renglones.length > 0 ? { titularId: propuesta.titularId, renglones, metodo } : null;
    }
    return borrador ? (await this.cobro.vistaPrevia(borrador)).totalCentavos : 0;
  }
}
