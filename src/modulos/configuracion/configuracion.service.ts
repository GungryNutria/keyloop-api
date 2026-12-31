import { Inject, Injectable } from '@nestjs/common';
import { IsNull } from 'typeorm';
import type { Config } from '../../comun/config';
import { hoyEnZona } from '../../comun/hoy';
import { CONFIG } from '../../db/db.module';
import { ErrorApi } from '../../comun/error-api';
import { corteMuyTarde, type TipoDia, ultimoDiaDePago } from '../../core/calendario';
import { diasParaPagarValidos, MENSAJE_DIAS_PARA_PAGAR } from '../../core/estado-cobranza';
import { corteDelPeriodo } from '../../core/fechas-cobranza';
import { normalizarMes, periodoDe } from '../../core/meses';
import { validarConfigMetodos } from '../../core/metodos-pago';
import type { Metodo } from '../../core/tipos';
import { ContextoSolicitud } from '../../db/contexto-solicitud';
import { CalendarioCobro, DiaCalendario, Logo, Privada } from '../../db/entidades';
import { BitacoraService } from '../bitacora/bitacora.service';
import { calendarioDe, errorCorteMuyTarde } from '../calendario/calendario';
import { TELEFONO_EMERGENCIA_TICKET } from '../cobro/pdf/ticket-imprimible';
import { metodosMesRegalo, metodosPortaTagGratis } from '../promos/promos.service';
import { bloquearPrivada, bloquearUnidades, contarDisparejas, inicializarCasas } from '../unidades/casa';
import type { ConfiguracionDto, EditarConfiguracionDto, ImpactoModalidadDto, InicializacionCasasDto, MetodoPago } from './configuracion.dto';

const TIPOS = ['residente', 'proveedor', 'escolar', 'visita_programada', 'personal_especial'];

type Base = Omit<ConfiguracionDto, 'logo' | 'zonaHoraria' | 'hoy' | 'periodoEnCurso' | 'corteDelPeriodo' | 'ultimoDiaPago' | 'calendarioActivo' | 'inicializacionCasas' | 'recordatoriosDisponibles' | 'portaTagGratis' | 'portaTagGratisMetodos' | 'mesRegaloMetodos'>;
const vista = (p: Privada): Base => ({
  privadaId: p.id,
  nombre: p.nombre,
  mesesGracia: p.mesesGracia,
  diasAviso: p.diasAviso,
  diaInicioPeriodo: p.diaInicioPeriodo,
  diasParaPagar: p.diasParaPagar,
  modalidadCobro: p.modalidadCobro as 'por_tag' | 'por_unidad',
  formatoTicket: p.formatoTicket as 'carta' | '80mm',
  textoAgradecimiento: p.textoAgradecimiento,
  textoPublicitario: p.textoPublicitario,
  fraccionamientoNombre: p.fraccionamientoNombre,
  casetaResidentes: p.casetaResidentes,
  casetaVisitas: p.casetaVisitas,
  asociacionColonos: p.asociacionColonos,
  // Obsoleto: siempre el fijo del ticket, sin importar lo guardado en la columna (que ya no se escribe).
  telefonoEmergencia: TELEFONO_EMERGENCIA_TICKET,
  categoriasCarga: p.categoriasCarga,
  topeVigenciaEscolarMeses: p.topeVigenciaEscolarMeses,
  metodosPago: { activos: p.metodosPagoActivos as MetodoPago[], porOmision: p.metodoPagoOmision as MetodoPago },
  recordatoriosActivos: p.recordatoriosActivos,
  recordatoriosHora: p.recordatoriosHora,
  avisoVenceDias: p.avisoVenceDias,
  avisoPlazoActivo: p.avisoPlazoActivo,
  avisoPlazoDias: p.avisoPlazoDias,
});

/** Configuración de la privada activa: lee todos; cambia el administrador (REQ-89, REQ-100, REQ-124). */
@Injectable()
export class ConfiguracionService {
  constructor(
    private readonly contexto: ContextoSolicitud,
    private readonly bitacora: BitacoraService,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  private privada(): Promise<Privada> {
    return this.contexto.manager().findOneByOrFail(Privada, { id: this.contexto.sesion().privadaActivaId as string });
  }

  /** La configuración más lo que la web necesita para pintarse: el origen del logo, el "hoy" de la privada y su periodo en curso. */
  private async completa(p: Privada): Promise<ConfiguracionDto> {
    const m = this.contexto.manager();
    const s = this.contexto.sesion();
    const propio = await m.existsBy(Logo, { empresaId: s.empresaId as string, privadaId: p.id });
    const empresa = !propio && (await m.existsBy(Logo, { empresaId: s.empresaId as string, privadaId: IsNull() }));
    const hoy = hoyEnZona(p.zonaHoraria, this.config.keyloopHoy);
    const portaTag = await metodosPortaTagGratis(m, p.id, hoy);
    const mesRegalo = await metodosMesRegalo(m, p.id, hoy);
    // Spec 017 (D-10): el corte del periodo en curso sale del núcleo (día 1 del periodo + D + N, recorrido por el calendario; no depende de la gracia).
    const calendario = await calendarioDe(m, p.id);
    const corte = corteDelPeriodo(hoy, p.diaInicioPeriodo, p.diasParaPagar, calendario);
    return {
      ...vista(p),
      logo: { origen: propio ? 'privada' : empresa ? 'empresa' : null },
      zonaHoraria: p.zonaHoraria,
      hoy,
      periodoEnCurso: periodoDe(hoy, p.diaInicioPeriodo),
      corteDelPeriodo: corte,
      ultimoDiaPago: ultimoDiaDePago(corte, calendario),
      calendarioActivo: calendario !== null,
      recordatoriosDisponibles: this.config.recordatorios.modo !== 'apagado',
      // Spec 033: la cajera no lee `GET /promos` (es del administrador); se entera por aquí.
      portaTagGratis: portaTag.length > 0,
      portaTagGratisMetodos: [...portaTag],
      // Spec 024: lo mismo con el mes de regalo de la anualidad (la cajera tampoco lee `GET /promos`).
      mesRegaloMetodos: [...mesRegalo],
    };
  }

  async leer(): Promise<ConfiguracionDto> {
    return this.completa(await this.privada());
  }

  async cambiar(dto: EditarConfiguracionDto): Promise<ConfiguracionDto> {
    const actual = await this.privada();
    const cambios: Partial<Privada> = {};
    if (dto.mesesGracia !== undefined) cambios.mesesGracia = dto.mesesGracia;
    if (dto.diasAviso !== undefined) cambios.diasAviso = dto.diasAviso;
    if (dto.diaInicioPeriodo !== undefined) cambios.diaInicioPeriodo = dto.diaInicioPeriodo;
    if (dto.diasParaPagar !== undefined) cambios.diasParaPagar = dto.diasParaPagar;
    // Spec 017 (D-2): D + N ≤ 28 con lo que llega o, si no llega, lo guardado; el CHECK `privadas_dias_para_pagar_ck` es el
    // respaldo (si otra petición cambió D o N entre la lectura y el UPDATE, `FiltroErrores` lo traduce al mismo 400).
    if (!diasParaPagarValidos(cambios.diaInicioPeriodo ?? actual.diaInicioPeriodo, cambios.diasParaPagar ?? actual.diasParaPagar)) {
      throw new ErrorApi(400, 'VALIDACION', 'Hay datos inválidos en la solicitud.', {
        campos: [{ campo: 'diasParaPagar', codigo: 'invalido', mensaje: MENSAJE_DIAS_PARA_PAGAR }],
      });
    }
    if (cambios.diaInicioPeriodo !== undefined || cambios.diasParaPagar !== undefined) await this.exigirCorteATiempo(actual.id, cambios);
    if (dto.formatoTicket !== undefined) cambios.formatoTicket = dto.formatoTicket;
    if (dto.textoAgradecimiento !== undefined) cambios.textoAgradecimiento = dto.textoAgradecimiento;
    if (dto.textoPublicitario !== undefined) cambios.textoPublicitario = dto.textoPublicitario;
    // Obsoletos que se aceptan y se ignoran, porque la web anterior aún los manda: `telefonoEmergencia`, `fraccionamientoNombre`, `casetaResidentes`,
    // `casetaVisitas` y `asociacionColonos`.
    if (dto.topeVigenciaEscolarMeses !== undefined) cambios.topeVigenciaEscolarMeses = dto.topeVigenciaEscolarMeses;
    for (const k of ['recordatoriosActivos', 'recordatoriosHora', 'avisoVenceDias', 'avisoPlazoActivo', 'avisoPlazoDias'] as const) {
      if (dto[k] !== undefined && dto[k] !== null) (cambios as Record<string, unknown>)[k] = dto[k];
    }
    if (dto.categoriasCarga) cambios.categoriasCarga = this.categorias(actual.categoriasCarga, dto.categoriasCarga);
    if (dto.metodosPago) {
      const error = validarConfigMetodos({ activos: dto.metodosPago.activos as Metodo[], omision: dto.metodosPago.porOmision as Metodo });
      if (error) throw new ErrorApi(422, 'METODOS_PAGO_INVALIDOS', error.message);
      cambios.metodosPagoActivos = dto.metodosPago.activos;
      cambios.metodoPagoOmision = dto.metodosPago.porOmision;
    }
    const s = this.contexto.sesion();
    // Spec 008 (P-13): la privada (FOR NO KEY UPDATE) y luego las casas (por id) se bloquean antes de cambiar la modalidad. Los cobros
    // y anulaciones leen la modalidad con la privada FOR SHARE como primer bloqueo: uno en curso termina primero y uno que llega
    // después espera y ve la modalidad nueva. La modalidad se escribe antes de inicializar: `espejarCasa` solo escribe en por_unidad.
    let inicializacion: InicializacionCasasDto | null = null;
    const m = this.contexto.manager();
    if (dto.modalidadCobro !== undefined && dto.modalidadCobro !== (await bloquearPrivada(m, actual.id))) {
      // Spec 019: `inicializarCasas`/`espejarCasa` copian la suspensión de la casa (nula) a los TAGs cubiertos y borrarían la de cada
      // TAG sin aplicar `pagadoHastaAlReanudar`: con TAGs suspendidos no se cambia a por casa (se reanudan antes).
      if (dto.modalidadCobro === 'por_unidad') {
        const [{ n }]: { n: number }[] = await m.query('SELECT count(*)::int AS n FROM tags WHERE privada_id = $1 AND suspendido_desde IS NOT NULL', [actual.id]);
        if (n > 0) {
          throw new ErrorApi(422, 'HAY_TAGS_SUSPENDIDOS', `Hay ${n} TAG(s) suspendidos: cóbralos para reactivarlos o cancélalos antes de cambiar al cobro por casa.`, { detalles: { tagsSuspendidos: n } });
        }
      }
      const unidades = await bloquearUnidades(m, actual.id);
      cambios.modalidadCobro = dto.modalidadCobro;
      await m.update(Privada, { id: actual.id }, { modalidadCobro: dto.modalidadCobro });
      if (dto.modalidadCobro === 'por_unidad') inicializacion = await inicializarCasas(m, actual.id, unidades, s.usuarioId, false);
      // De regreso a por TAG cada TAG conserva lo que tenía su casa (ya espejado: pagado, suspensión y reanudación); la casa deja de
      // ser fuente de verdad y se limpia. Así una casa nunca queda suspendida en por TAG y el guard de arriba solo cuenta TAGs: un TAG
      // que heredó la suspensión de su casa sigue suspendido por su cuenta y bloquea volver a por casa hasta reanudarlo.
      else {
        await m.query(
          `UPDATE unidades SET pagado_hasta = NULL, suspendida_desde = NULL, reanudada_periodo = NULL, actualizado_en = now(), actualizado_por = $2
           WHERE privada_id = $1 AND (pagado_hasta IS NOT NULL OR suspendida_desde IS NOT NULL OR reanudada_periodo IS NOT NULL)`,
          [actual.id, s.usuarioId],
        );
      }
    }
    await this.contexto.manager().update(Privada, { id: actual.id }, { ...cambios, actualizadoEn: new Date(), actualizadoPor: s.usuarioId } as object);
    const nueva = await this.privada();
    const despues = vista(nueva);
    const antes = vista(actual);
    const campos = (Object.keys(despues) as (keyof Base)[]).filter((k) => JSON.stringify(antes[k]) !== JSON.stringify(despues[k]));
    if (campos.length > 0) {
      await this.bitacora.registrar({
        entidad: 'configuracion',
        entidadId: actual.id,
        privadaId: actual.id,
        accion: 'cambiar',
        antes: Object.fromEntries(campos.map((k) => [k, antes[k]])),
        despues: Object.fromEntries(campos.map((k) => [k, despues[k]])),
      });
    }
    if (inicializacion) {
      await this.bitacora.registrar({ entidad: 'configuracion', entidadId: actual.id, privadaId: actual.id, accion: 'inicializar_casas', despues: { ...inicializacion } });
      return { ...(await this.completa(nueva)), inicializacionCasas: inicializacion };
    }
    return this.completa(nueva);
  }

  /** SCRUM-92: mover el corte fijo puede dejarlo antes de una racha de días marcados que lo recorrería demasiado. Con la privada bloqueada, como al guardar días. */
  private async exigirCorteATiempo(privadaId: string, cambios: Partial<Privada>): Promise<void> {
    const m = this.contexto.manager();
    await bloquearPrivada(m, privadaId);
    const p = { ...(await this.privada()), ...cambios };
    const fila = await m.findOneBy(CalendarioCobro, { privadaId });
    if (!fila) return;
    const dias = await m.find(DiaCalendario, { where: { privadaId, retiradoEn: IsNull() }, select: { id: true, fecha: true, tipo: true } });
    const aplicaDesde = fila.aplicaDesde && normalizarMes(fila.aplicaDesde);
    const tarde = corteMuyTarde(hoyEnZona(p.zonaHoraria, this.config.keyloopHoy), p.diaInicioPeriodo, p.diasParaPagar, new Map(dias.map((d) => [d.fecha, d.tipo as TipoDia])), aplicaDesde);
    if (tarde) throw errorCorteMuyTarde(tarde);
  }

  /** P-13: cuántas casas tienen TAGs disparejos si se activa el cobro por casa; no escribe nada. */
  async impactoModalidad(): Promise<ImpactoModalidadDto> {
    return contarDisparejas(this.contexto.manager(), (await this.privada()).id);
  }

  /** Mezcla las categorías nuevas con las que ya había; solo se aceptan los 5 tipos, con texto corto. */
  private categorias(actuales: Record<string, unknown>, nuevas: { organizacion?: Record<string, string>; nombre?: Record<string, string> }): Record<string, unknown> {
    const resultado: Record<string, unknown> = { ...actuales };
    for (const grupo of ['organizacion', 'nombre'] as const) {
      const cambios = nuevas[grupo];
      if (!cambios) continue;
      for (const [tipo, texto] of Object.entries(cambios)) {
        if (!TIPOS.includes(tipo) || typeof texto !== 'string' || texto.trim() === '' || texto.length > 40) {
          throw new ErrorApi(400, 'VALIDACION', 'Hay datos inválidos en la solicitud.', {
            campos: [{ campo: `categoriasCarga.${grupo}.${tipo}`, codigo: 'invalido', mensaje: 'Usa un tipo de titular válido y un texto de 1 a 40 caracteres.' }],
          });
        }
      }
      resultado[grupo] = { ...((actuales[grupo] as object | undefined) ?? {}), ...cambios };
    }
    return resultado;
  }
}
