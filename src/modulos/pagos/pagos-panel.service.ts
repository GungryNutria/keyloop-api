import { Inject, Injectable } from '@nestjs/common';
import type { Config } from '../../comun/config';
import { ErrorApi } from '../../comun/error-api';
import {
  aDevolverSpei, ALERTAS_PAGO, barridoAtrasado, varianteDevolucion, type EstadoDevolucion, type EstadoPago, type FormaDevolucion, type MedioPago, type TipoAlertaPago,
} from '../../core/pago-en-linea';
import { ContextoSolicitud } from '../../db/contexto-solicitud';
import { CONFIG } from '../../db/db.module';
import { PagosDb } from '../../db/pagos';
import { BitacoraService } from '../bitacora/bitacora.service';
import type {
  ActivacionPagosEnLineaDto, ActivacionPagosEnLineaRespuestaDto, AlertaPagoDto, ConsultaPagosEnLineaDto, DevolucionManualDto, DevolucionManualRespuestaDto, DevolucionPagoPanelDto,
  ListaPagosEnLineaDto, PagoPanelDto,
} from './pagos-panel.dto';

const TAMANO = 50;

interface FilaAlerta {
  id: string;
  pago_id: string;
  privada_id: string;
  tipo: TipoAlertaPago;
  variante: string;
  detalle: Record<string, unknown>;
  creada_en: Date;
  resuelta_en: Date | null;
  resuelta_por: string | null;
  resuelto_por_nombre: string | null;
  resolucion: string | null;
}

const ALERTA_SQL = `SELECT a.id, a.pago_id, a.privada_id, a.tipo, a.variante, a.detalle, a.creada_en, a.resuelta_en, a.resuelta_por, u.nombre AS resuelto_por_nombre,
  a.resolucion FROM pagos_en_linea_alertas a LEFT JOIN usuarios u ON u.id = a.resuelta_por`;

const aAlerta = (f: FilaAlerta): AlertaPagoDto => ({
  id: f.id, pagoId: f.pago_id, privadaId: f.privada_id, tipo: f.tipo, variante: f.variante || null, detalle: f.detalle, creadaEn: f.creada_en.toISOString(),
  resolucion: f.resuelta_en
    ? { en: f.resuelta_en.toISOString(), usuarioId: f.resuelta_por as string, usuarioNombre: f.resuelto_por_nombre ?? '', motivo: f.resolucion as string }
    : null,
});

/**
 * La lista «Pagos en línea» del panel (spec 020 F2, T-4; §10 del T-0): pagos con sus alertas, el latido del barrido, la resolución manual
 * de una alerta y el interruptor del Pagar por privada. Corre en la transacción de la petición con la RLS del panel (OPERATIVA: las privadas
 * de la sesión). Nunca expone datos de la tarjeta, la IP, el correo ni la URL del formulario.
 */
@Injectable()
export class PagosPanelService {
  constructor(
    private readonly contexto: ContextoSolicitud,
    private readonly bitacora: BitacoraService,
    @Inject(CONFIG) private readonly config: Config,
    private readonly pagos: PagosDb,
  ) {}

  async listar(q: ConsultaPagosEnLineaDto): Promise<ListaPagosEnLineaDto> {
    const s = this.contexto.sesion();
    if (q.privadaId && !s.privadas.includes(q.privadaId)) throw new ErrorApi(403, 'SIN_PERMISO', 'No tienes permiso para esta acción.');
    const privadas = q.privadaId ? [q.privadaId] : s.privadas;
    const pagina = q.pagina ?? 1;
    const tamano = q.tamano ?? TAMANO;
    const m = this.contexto.manager();

    // Los límites del día van con la zona de la privada de cada pago (gotcha de `AGENTS.md`).
    const filtros = ['p.privada_id = ANY($1::uuid[])'];
    const params: unknown[] = [privadas];
    const param = (v: unknown) => `$${params.push(v)}`;
    if (q.estado) filtros.push(`p.estado = ${param(q.estado)}`);
    if (q.desde) filtros.push(`p.creado_en >= (${param(q.desde)}::date::timestamp AT TIME ZONE pr.zona_horaria)`);
    if (q.hasta) filtros.push(`p.creado_en < ((${param(q.hasta)}::date + 1)::timestamp AT TIME ZONE pr.zona_horaria)`);
    const abierta = 'EXISTS (SELECT 1 FROM pagos_en_linea_alertas a WHERE a.pago_id = p.id AND a.resuelta_en IS NULL)';
    if (q.conAlerta === true) filtros.push(abierta);
    if (q.conAlerta === false) filtros.push(`NOT ${abierta}`);
    const donde = `WHERE ${filtros.join(' AND ')}`;

    const [{ total }]: { total: number }[] = await m.query(`SELECT count(*)::int AS total FROM pagos_en_linea p JOIN privadas pr ON pr.id = p.privada_id ${donde}`, [...params]);
    const filas: {
      id: string; privada_id: string; privada_nombre: string; titular_id: string; titular_nombre: string; unidad_clave: string | null; estado: EstadoPago;
      estado_desde: Date; total_centavos: string; periodo: string; cargo_id: string | null; motivo: string | null; ticket_id: string | null;
      folio: string | null; ticket_estado: 'vigente' | 'anulado' | null; reembolso_intentos: number; reembolso_error: string | null; reembolsado_en: Date | null;
      creado_en: Date; actualizado_en: Date; medio: MedioPago; spei_referencia: string | null; cargo_servicio_centavos: string; expira_en: Date; recibido_centavos: string | null;
      titular_celular: string | null; clave_rastreo: string | null;
    }[] = await m.query(
      `SELECT p.id, p.privada_id, pr.nombre AS privada_nombre, p.titular_id, t.nombre AS titular_nombre, u.clave AS unidad_clave, p.estado, p.estado_desde,
         p.total_centavos::text AS total_centavos, to_char(p.periodo, 'YYYY-MM') AS periodo, p.cargo_id, p.motivo, p.ticket_id, k.folio::text AS folio,
         k.estado AS ticket_estado, p.reembolso_intentos, p.reembolso_error, p.reembolsado_en, p.creado_en, p.actualizado_en,
         p.medio, p.spei_referencia, p.cargo_servicio_centavos::text AS cargo_servicio_centavos, p.expira_en, p.recibido_centavos::text AS recibido_centavos,
         t.celular AS titular_celular, p.clave_rastreo
       FROM pagos_en_linea p JOIN privadas pr ON pr.id = p.privada_id JOIN titulares t ON t.id = p.titular_id LEFT JOIN unidades u ON u.id = p.unidad_id
         LEFT JOIN tickets k ON k.privada_id = p.privada_id AND k.id = p.ticket_id ${donde}
       ORDER BY p.creado_en DESC, p.id DESC LIMIT ${param(tamano)} OFFSET ${param((pagina - 1) * tamano)}`,
      params,
    );
    const ids = filas.map((f) => f.id);
    const alertas: FilaAlerta[] = ids.length > 0 ? await m.query(`${ALERTA_SQL} WHERE a.pago_id = ANY($1::uuid[]) ORDER BY a.creada_en DESC, a.id`, [ids]) : [];
    const porPago = new Map<string, AlertaPagoDto[]>();
    for (const a of alertas) porPago.set(a.pago_id, [...(porPago.get(a.pago_id) ?? []), aAlerta(a)]);
    // T-0 019: las devoluciones a la tarjeta por suspensión de cada pago.
    const devoluciones: {
      id: string; pago_id: string; solicitud_id: string; ticket_id: string; folio: string | null; monto: string; estado: EstadoDevolucion; motivo: string | null; intentos: number; error: string | null;
      creado_en: Date; hecha_en: Date | null; forma: FormaDevolucion; clave_rastreo: string | null;
    }[] =
      ids.length > 0
        ? await m.query(
          `SELECT d.id, d.pago_id, d.solicitud_id, d.ticket_id, k.folio::text AS folio, d.monto_centavos::text AS monto, d.estado, d.motivo, d.intentos, d.error, d.creado_en, d.hecha_en,
                  d.forma, d.clave_rastreo
             FROM pagos_en_linea_devoluciones d JOIN tickets k ON k.id = d.ticket_id WHERE d.pago_id = ANY($1::uuid[]) ORDER BY d.creado_en, d.id`,
          [ids],
        )
        : [];
    const devolucionesDe = (pagoId: string): DevolucionPagoPanelDto[] =>
      devoluciones.filter((d) => d.pago_id === pagoId).map((d) => ({
        id: d.id, forma: d.forma, claveRastreo: d.clave_rastreo, solicitudId: d.solicitud_id, ticketId: d.ticket_id, ticketFolio: d.folio === null ? null : Number(d.folio), montoCentavos: Number(d.monto), estado: d.estado, motivo: d.motivo, intentos: d.intentos, error: d.error,
        creadaEn: d.creado_en.toISOString(), hechaEn: d.hecha_en?.toISOString() ?? null,
      }));

    const porDevolverAMano = (f: { id: string; medio: MedioPago; estado: EstadoPago }) =>
      f.medio === 'spei' && (f.estado === 'por_reembolsar' || devoluciones.some((d) => d.pago_id === f.id && d.forma === 'manual' && d.estado === 'pendiente'));
    const items = filas.map((f): PagoPanelDto => ({
      id: f.id, privadaId: f.privada_id, privadaNombre: f.privada_nombre, titularId: f.titular_id, titularNombre: f.titular_nombre, unidadClave: f.unidad_clave,
      estado: f.estado, estadoDesde: f.estado_desde.toISOString(), totalCentavos: Number(f.total_centavos), periodo: f.periodo, cargoId: f.cargo_id, motivo: f.motivo,
      // Spec 025, T-3 (frames 18 y 19): el medio, la referencia, el cargo, el vencimiento y lo de la devolución manual (sin la CLABE del residente).
      medio: f.medio, referencia: f.spei_referencia, cargoServicioCentavos: Number(f.cargo_servicio_centavos), expiraEn: f.expira_en.toISOString(),
      recibidoCentavos: f.recibido_centavos === null ? null : Number(f.recibido_centavos),
      aDevolverCentavos: aDevolverSpei({
        medio: f.medio, estado: f.estado, motivo: f.motivo, totalCentavos: Number(f.total_centavos), cargoServicioCentavos: Number(f.cargo_servicio_centavos),
        recibidoCentavos: f.recibido_centavos === null ? null : Number(f.recibido_centavos),
      }),
      // El celular solo mientras hay que llamarle para devolverle a mano (S16 del T-4: el panel no expone datos personales de más).
      titularCelular: porDevolverAMano(f) ? f.titular_celular : null, claveRastreo: f.clave_rastreo,
      ticket: f.ticket_id && f.folio !== null ? { id: f.ticket_id, folio: Number(f.folio), estado: f.ticket_estado as 'vigente' | 'anulado' } : null,
      reembolso: { intentos: f.reembolso_intentos, error: f.reembolso_error, reembolsadoEn: f.reembolsado_en?.toISOString() ?? null },
      creadoEn: f.creado_en.toISOString(), actualizadoEn: f.actualizado_en.toISOString(), alertas: porPago.get(f.id) ?? [], devoluciones: devolucionesDe(f.id),
    }));

    const [{ n }]: { n: number }[] = await m.query('SELECT count(*)::int AS n FROM pagos_en_linea_alertas WHERE privada_id = ANY($1::uuid[]) AND resuelta_en IS NULL', [privadas]);
    const lista: { id: string; nombre: string; activo: boolean }[] = await m.query(
      'SELECT id, nombre, pagos_en_linea_activo AS activo FROM privadas WHERE id = ANY($1::uuid[]) ORDER BY nombre, id',
      [privadas],
    );
    const [latido]: { corrida_en: Date; ahora: Date }[] = await m.query('SELECT corrida_en, now() AS ahora FROM pagos_barrido_latido WHERE id = 1');
    const ultima = latido?.corrida_en ?? null;
    // Con el modo apagado no hay barrido que esperar (no hay llaves): no se alerta.
    const atrasado = this.config.pagosEnLinea.openpay !== null && barridoAtrasado(ultima, latido?.ahora ?? new Date());
    return {
      barrido: { ultimaCorridaEn: ultima?.toISOString() ?? null, atrasado, umbralMin: ALERTAS_PAGO.latidoMaxMin },
      pagarDisponible: this.config.pagosEnLinea.pagar,
      privadas: lista.map((p) => ({ privadaId: p.id, nombre: p.nombre, activo: p.activo })),
      alertasAbiertas: n, items, total, pagina, tamano,
    };
  }

  /**
   * Cierra una alerta abierta con lo que se hizo (`motivo`), a nombre del usuario: supervisor o administrador de una privada de su sesión
   * (la RLS; otra: 404). No mueve el pago ni el ticket. Ya resuelta: 409 `ALERTA_RESUELTA`. Queda en la bitácora del pago.
   */
  async resolver(id: string, motivo: string): Promise<AlertaPagoDto> {
    const s = this.contexto.sesion();
    const m = this.contexto.manager();
    const [a]: { id: string; pago_id: string; privada_id: string; tipo: TipoAlertaPago; variante: string; resuelta_en: Date | null }[] = await m.query(
      // R3: solo de las privadas de la sesión (además de la RLS): la de otra privada es 404, como si no existiera.
      'SELECT id, pago_id, privada_id, tipo, variante, resuelta_en FROM pagos_en_linea_alertas WHERE id = $1 AND privada_id = ANY($2::uuid[]) FOR UPDATE',
      [id, s.privadas],
    );
    if (!a) throw new ErrorApi(404, 'NO_ENCONTRADO', 'No se encontró la alerta.');
    if (a.resuelta_en) throw new ErrorApi(409, 'ALERTA_RESUELTA', 'La alerta ya se resolvió.');
    // Spec 025, T-3 (B2 del review): la devolución manual se cierra registrándola (con su clave de rastreo), no a mano.
    if (a.tipo === 'DEVOLUCION_MANUAL') {
      throw new ErrorApi(409, 'USAR_DEVOLUCION_MANUAL', 'Esta alerta se cierra registrando la devolución manual con su clave de rastreo.', {
        detalles: { pagoId: a.pago_id, devolucionId: a.variante.startsWith('devolucion:') ? a.variante.slice('devolucion:'.length) : null },
      });
    }
    await m.query('UPDATE pagos_en_linea_alertas SET resuelta_en = now(), resuelta_por = $2, resolucion = $3 WHERE id = $1', [id, s.usuarioId, motivo]);
    await this.bitacora.registrar({
      entidad: 'pago', entidadId: a.pago_id, privadaId: a.privada_id, accion: 'resolver_alerta', despues: { alertaId: id, tipo: a.tipo, variante: a.variante || null }, motivo,
    });
    const [f]: FilaAlerta[] = await m.query(`${ALERTA_SQL} WHERE a.id = $1`, [id]);
    return aAlerta(f);
  }

  /**
   * Spec 025, T-3 (ADR 0008 §6, Q-4): registra la devolución manual de un SPEI, ya transferida por la oficina a la CLABE que dio el residente
   * por teléfono (no se guarda). Supervisor o administrador de la privada del pago (otra: 404). En la transacción de la petición (no hay
   * HTTP), con el rol `pasarela` para escribir el pago y sus devoluciones; el pago FOR UPDATE es el primer candado (como en la confirmación
   * y el barrido) y la devolución va después.
   * - Sin `devolucionId`: el pago entero, que debe ser SPEI (409 `PAGO_NO_SPEI`) y estar `por_reembolsar` (409 `PAGO_NO_POR_REEMBOLSAR`):
   *   pasa a `reembolsado` con la clave de rastreo y quién la registró. Se devuelve `aDevolverSpei`. No va al 012: ese dinero nunca fue
   *   ingreso (sin ticket, o con el ticket ya anulado).
   * - Con `devolucionId`: una devolución por suspensión `manual` del pago (404 si no es de él; 409 `DEVOLUCION_NO_MANUAL` o
   *   `DEVOLUCION_NO_PENDIENTE`): queda `hecha` ahora, con la clave; el 012 la cuenta ese día como reembolso en línea.
   * Cierra su alerta `DEVOLUCION_MANUAL` (con el pago entero, también `MONTO_DISTINTO`, `TICKET_ANULADO`, `SIN_CONCILIAR` y la
   * `REEMBOLSO_FALLIDO`/`spei_manual` de la T-2) y queda en la bitácora del pago con quién y cuándo.
   * Idempotente (M4): repetir el POST con la misma clave cuando ya quedó registrada responde 200 con lo registrado, sin escribir nada; con
   * otra clave, el 409 de siempre.
   */
  async devolucionManual(id: string, d: DevolucionManualDto): Promise<DevolucionManualRespuestaDto> {
    const s = this.contexto.sesion();
    const m = this.contexto.manager();
    // R3: solo de las privadas de la sesión (además de la RLS); la privada del pago abre el contexto de la pasarela.
    const [x]: { privada_id: string }[] = await m.query('SELECT privada_id FROM pagos_en_linea WHERE id = $1 AND privada_id = ANY($2::uuid[])', [id, s.privadas]);
    if (!x) throw new ErrorApi(404, 'NO_ENCONTRADO', 'No se encontró el pago.');
    const privadaId = x.privada_id;
    const clave = d.claveRastreo;
    const resolucion = `Devolución manual registrada (clave de rastreo ${clave}).`;
    const r = await this.contexto.ejecutarAutorSistema(m, { empresaId: s.empresaId as string, privadaId, autor: 'pasarela' }, async () => {
      const p = await this.pagos.paraDevolucionManual(m, id, [privadaId]);
      if (!p) throw new ErrorApi(404, 'NO_ENCONTRADO', 'No se encontró el pago.');
      if (p.medio !== 'spei') throw new ErrorApi(409, 'PAGO_NO_SPEI', 'Solo un pago por SPEI se devuelve a mano; la tarjeta la devuelve Openpay.', { detalles: { medio: p.medio } });
      if (d.devolucionId) {
        const dev = await this.pagos.devolucionAMano(m, id, d.devolucionId);
        if (!dev) throw new ErrorApi(404, 'NO_ENCONTRADO', 'No se encontró la devolución de este pago.');
        if (dev.estado === 'hecha' && dev.claveRastreo === clave && dev.registradaPor && dev.hechaEn) {
          const alertas = await this.pagos.alertasDeDevolucionManual(m, id, dev.registradaPor, resolucion);
          return { repetido: true, estadoAntes: p.estado, estado: p.estado, devolucionId: dev.id, montoCentavos: dev.montoCentavos as number | null, en: dev.hechaEn, usuarioId: dev.registradaPor, alertas };
        }
        if (dev.forma !== 'manual') throw new ErrorApi(409, 'DEVOLUCION_NO_MANUAL', 'Esta devolución la hace Openpay, no la oficina.', { detalles: { forma: dev.forma } });
        if (dev.estado !== 'pendiente') throw new ErrorApi(409, 'DEVOLUCION_NO_PENDIENTE', 'La devolución ya no está pendiente.', { detalles: { estado: dev.estado } });
        const en = await this.pagos.devolucionManualHecha(m, dev.id, clave, s.usuarioId);
        const alertas = await this.pagos.resolverDevolucionManual(m, id, varianteDevolucion(dev.id), s.usuarioId, resolucion);
        return { repetido: false, estadoAntes: p.estado, estado: p.estado, devolucionId: dev.id, montoCentavos: dev.montoCentavos as number | null, en, usuarioId: s.usuarioId, alertas };
      }
      if (p.estado === 'reembolsado' && p.claveRastreo === clave && p.devueltoPor && p.reembolsadoEn) {
        const alertas = await this.pagos.alertasDeDevolucionManual(m, id, p.devueltoPor, resolucion);
        return { repetido: true, estadoAntes: p.estado, estado: p.estado, devolucionId: null, montoCentavos: aDevolverSpei(p), en: p.reembolsadoEn, usuarioId: p.devueltoPor, alertas };
      }
      if (p.estado !== 'por_reembolsar') {
        throw new ErrorApi(409, 'PAGO_NO_POR_REEMBOLSAR', 'El pago no está por devolver.', { detalles: { estado: p.estado } });
      }
      const monto = aDevolverSpei(p);
      await this.pagos.pasar(m, id, 'reembolsado', { reembolsoId: null, devolucionManual: { claveRastreo: clave, usuarioId: s.usuarioId } });
      const [{ en }]: { en: Date }[] = await m.query('SELECT reembolsado_en AS en FROM pagos_en_linea WHERE id = $1', [id]);
      const alertas = await this.pagos.resolverDevolucionManual(m, id, '', s.usuarioId, resolucion);
      return { repetido: false, estadoAntes: p.estado, estado: 'reembolsado' as EstadoPago, devolucionId: null, montoCentavos: monto, en, usuarioId: s.usuarioId, alertas };
    });
    if (!r.repetido) await this.bitacora.registrar({
      entidad: 'pago', entidadId: id, privadaId, accion: 'devolucion_manual', antes: { estado: r.estadoAntes },
      despues: { estado: r.estado, devolucionId: r.devolucionId, montoCentavos: r.montoCentavos, claveRastreo: clave, registradaEn: r.en.toISOString(), alertas: r.alertas },
    });
    return {
      pagoId: id, devolucionId: r.devolucionId, montoCentavos: r.montoCentavos, claveRastreo: clave, registradaEn: r.en.toISOString(), usuarioId: r.usuarioId, alertasResueltas: r.alertas,
    };
  }

  /**
   * Enciende o apaga el Pagar del portal en la privada activa (piloto, Q7). Solo el Pagar: el webhook, el regreso, el barrido y los
   * reembolsos siguen (S1). Con la privada FOR NO KEY UPDATE (primer candado, como el cambio de modalidad); si cambió, bitácora.
   */
  async activar(d: ActivacionPagosEnLineaDto): Promise<ActivacionPagosEnLineaRespuestaDto> {
    const privadaId = this.contexto.privadaActiva();
    const m = this.contexto.manager();
    const [p]: { activo: boolean }[] = await m.query('SELECT pagos_en_linea_activo AS activo FROM privadas WHERE id = $1 FOR NO KEY UPDATE', [privadaId]);
    if (!p) throw new ErrorApi(404, 'NO_ENCONTRADO', 'No se encontró la privada.');
    if (p.activo !== d.activo) {
      const s = this.contexto.sesion();
      await m.query('UPDATE privadas SET pagos_en_linea_activo = $2, actualizado_en = now(), actualizado_por = $3 WHERE id = $1', [privadaId, d.activo, s.usuarioId]);
      await this.bitacora.registrar({
        entidad: 'privada', entidadId: privadaId, privadaId, accion: 'pagos_en_linea', antes: { activo: p.activo }, despues: { activo: d.activo }, motivo: d.motivo?.trim() || undefined,
      });
    }
    return { privadaId, activo: d.activo, pagarDisponible: this.config.pagosEnLinea.pagar };
  }
}
