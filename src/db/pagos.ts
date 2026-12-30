import { Inject, Injectable } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import type { SesionResidente } from '../comun/sesion';
import { LIMITES_PAGO, transicion, type EstadoDevolucion, type EstadoPago, type EventoPago, type FormaDevolucion, type MedioPago, type TipoAlertaPago } from '../core/pago-en-linea';
import { motivoRetenido, type CargoEnLinea } from '../core/reembolso';
import { conContexto } from './contexto';
import { ContextoSolicitud } from './contexto-solicitud';
import { candadoDeSesion } from './tarea';

/** Llave del candado consultivo de sesión: un solo barrido de pagos en línea a la vez en todo el servidor (T-3). */
export const LLAVE_CANDADO_BARRIDO = 'keyloop:pagos-barrido';

/** Un pago en línea tal como lo necesitan el Pagar y el regreso (spec 020 F2). */
export interface PagoEnLinea {
  id: string;
  empresaId: string;
  privadaId: string;
  titularId: string;
  unidadId: string | null;
  estado: EstadoPago;
  /** Spec 025: `tarjeta` (F2) o `spei`. */
  medio: MedioPago;
  /** El total del ticket (cuotas), congelado. */
  totalCentavos: number;
  /** Spec 025: el cargo por servicio en línea (0 con tarjeta). Lo que cobra la pasarela es `importeDelPago` = total + cargo. */
  cargoServicioCentavos: number;
  cargoId: string | null;
  urlPago: string | null;
  /** Spec 025: la referencia SPEI que dio Openpay al crear el cargo; nula con tarjeta o mientras no hay cargo. */
  spei: ReferenciaSpei | null;
  ticketId: string | null;
  expiraEn: Date;
  creadoEn: Date;
  /**
   * Spec 025, T-3: lo que llegó (el importe del cargo SPEI al confirmarlo); nulo si no ha llegado o con tarjeta. Siempre viene de la base
   * (`aPago`); opcional solo para no reescribir los dobles de las pruebas de la F2.
   */
  recibidoCentavos?: number | null;
  /** Spec 025, T-3: el interno (`PAGO_YA_NO_APLICA:<codigo>`, `MONTO_DISTINTO`…); decide cuánto se devuelve a mano (`aDevolverSpei`). */
  motivo?: string | null;
  /** Spec 025, T-3: la clave de rastreo de la devolución manual de un SPEI ya devuelto (frame 14). */
  claveRastreo?: string | null;
}

/** Spec 025: la referencia de una transferencia SPEI (`payment_method` del cargo `bank_account`). */
export interface ReferenciaSpei {
  clabe: string;
  banco: string | null;
  referencia: string | null;
  convenio: string | null;
}

/** T-2b: lo que el residente ve de un pago además de `PagoEnLinea` (`PagosDb.detalle`). */
export interface DetallePago {
  /** AAAA-MM. */
  periodo: string;
  borrador: unknown;
  /** Spec 025, T-2: los renglones de la vista previa congelados con el pago (nulo en los pagos de antes). */
  desglose: unknown;
  /** Spec 025: `pagado_en`, cuándo llegó el dinero según la pasarela (en un SPEI, `recibidoEn`); nulo si no ha llegado. Opcional solo para los dobles de las pruebas. */
  pagadoEn?: Date | null;
  /** El interno (`PAGO_YA_NO_APLICA:<codigo>`, `PASARELA:…`); la vista lo traduce con `motivoLegible`. */
  motivo: string | null;
  reembolsadoEn: Date | null;
  /** El ticket que generó (si lo tiene): su folio y cuándo se creó (el momento en que se aplicó el pago). */
  folio: number | null;
  aplicadoEn: Date | null;
  /** tagId → número, de los TAGs del borrador que la RLS deja ver. */
  numeros: Map<string, string>;
  /** La clave de la casa si el pago lleva la cuota de la casa. */
  unidadClave: string | null;
}

/** Lo que se congela al crear el intento. */
export interface NuevoPago {
  empresaId: string;
  privadaId: string;
  titularId: string;
  unidadId: string | null;
  cuentaId: string;
  llave: string;
  borrador: unknown;
  /** Spec 025, T-2: va en el INSERT (el trigger `pagos_en_linea_congelado` no deja fijarlo después). */
  desglose: unknown;
  medio: MedioPago;
  totalCentavos: number;
  cargoServicioCentavos: number;
  /** AAAA-MM: el periodo que vence (`periodoQueVence`) cuando se creó. */
  periodo: string;
  ipCliente: string;
  vigenciaMin: number;
}

/** Lo que cambia junto con el estado. */
export interface CambiosPago {
  cargoId?: string;
  urlPago?: string | null;
  /** Spec 025: la referencia SPEI, junto con el `cargo_id` (después ya no cambia: trigger `pagos_en_linea_congelado`). */
  spei?: ReferenciaSpei | null;
  motivo?: string | null;
  /** T-3: al aplicar, el ticket y lo que se guarda del cargo (nada de la tarjeta, S16). */
  ticketId?: string;
  autorizacion?: string | null;
  pagadoEn?: Date | null;
  /** T-3: el reembolso hecho, o el error del intento fallido (que suma un intento). */
  reembolsoId?: string | null;
  reembolsoError?: string;
  /** Spec 025, T-3: lo que llegó del cargo SPEI (se fija una vez: trigger `pagos_en_linea_congelado`). */
  recibidoCentavos?: number | null;
  /** Spec 025, T-3: la devolución manual de un SPEI (`reembolsado`): la clave de rastreo y quién la registró. */
  devolucionManual?: { claveRastreo: string; usuarioId: string };
}

/** Dónde vive un pago (empresa y privada), para abrir su contexto sin sesión (webhook y barrido; funciones de `1797277100000`). */
export interface UbicacionPago {
  pagoId: string;
  empresaId: string;
  privadaId: string;
}

/** Lo que revisa el barrido (`pagos_por_conciliar`). */
export interface PagoPorConciliar extends UbicacionPago {
  estado: EstadoPago;
  reembolsoIntentos: number;
  actualizadoEn: Date;
}

/** T-4: un pago quieto más de lo debido (`pagos_sin_conciliar`), para su alerta `SIN_CONCILIAR`. */
export interface PagoSinConciliar extends UbicacionPago {
  estado: EstadoPago;
}

/** T-4: una alerta nueva del pago (`PagosDb.alertar`). `detalle`: solo códigos, estados, montos e ids; nunca datos de la tarjeta ni personales. */
export interface NuevaAlerta {
  empresaId: string;
  privadaId: string;
  pagoId: string;
  tipo: TipoAlertaPago;
  variante?: string;
  detalle?: Record<string, unknown>;
}

/** El pago bajo FOR UPDATE, con lo que necesita la confirmación (T-3). */
export interface PagoAConfirmar extends PagoEnLinea {
  borrador: unknown;
  consultadoEn: Date | null;
  reembolsoIntentos: number;
  actualizadoEn: Date;
  /** `now()` de la base (inicio de la transacción): el freno y la espera del reembolso se miden con él, nunca con la hora de Node. */
  ahora: Date;
  /**
   * B1 (review #95): tiene una alerta `CONTRACARGO` o `REEMBOLSADO_FUERA`/`parcial` (abierta o resuelta). Un `por_reembolsar` así no manda
   * `/refund` y el barrido lo consulta a lo más una vez al día (`tocaRetenido`).
   */
  retenido: boolean;
  /**
   * T-0 019 (R5/R6): lo que keyloop ya devolvió o está devolviendo a la tarjeta por suspensión (devoluciones `pendiente` + `hecha`). Un
   * `charge.refunded` por eso no es un reembolso de fuera.
   */
  devueltoCentavos: number;
}

/** T-0 019: una devolución a la tarjeta por suspensión, para registrarla al aprobar (rol `pasarela`). */
export interface NuevaDevolucion {
  empresaId: string;
  privadaId: string;
  solicitudId: string;
  pagoId: string;
  ticketId: string;
  montoCentavos: number;
  sugeridoCentavos: number;
  solicitadoPor: string;
  autorizoPor: string;
}

/** Spec 025, T-3: la devolución registrada; su `forma` la decide la base por el medio del pago (SPEI: `manual`). */
export interface DevolucionRegistrada {
  id: string;
  forma: FormaDevolucion;
}

/** Spec 025, T-3: lo que necesita la devolución manual de un pago (bajo su FOR UPDATE). */
export interface PagoADevolverAMano {
  id: string;
  privadaId: string;
  estado: EstadoPago;
  medio: MedioPago;
  motivo: string | null;
  totalCentavos: number;
  cargoServicioCentavos: number;
  recibidoCentavos: number | null;
  /** Ya devuelto a mano: la clave, quién y cuándo (para repetir el mismo POST de forma idempotente). */
  claveRastreo: string | null;
  devueltoPor: string | null;
  reembolsadoEn: Date | null;
}

/** Spec 025, T-3: una devolución por suspensión bajo su FOR UPDATE, para registrarla a mano. */
export interface DevolucionAMano {
  id: string;
  pagoId: string;
  forma: FormaDevolucion;
  estado: EstadoDevolucion;
  montoCentavos: number;
  claveRastreo: string | null;
  registradaPor: string | null;
  hechaEn: Date | null;
}

/** T-0 019: una devolución pendiente que ve el barrido (`pagos_devoluciones_por_hacer`). */
export interface DevolucionPorHacer {
  devolucionId: string;
  pagoId: string;
  empresaId: string;
  privadaId: string;
}

/** T-0 019: la devolución bajo FOR UPDATE (después del de su pago), con lo que decide el barrido. */
export interface DevolucionADevolver {
  id: string;
  pagoId: string;
  ticketId: string;
  solicitudId: string;
  cargoId: string | null;
  totalCentavos: number;
  montoCentavos: number;
  estado: EstadoDevolucion;
  intentos: number;
  estadoDesde: Date;
  actualizadoEn: Date;
  ahora: Date;
  /** Σ de las otras devoluciones `hecha` del mismo pago (lo que Openpay ya debería reflejar). */
  hechasCentavos: number;
  /** Hay otra devolución `pendiente` del mismo pago: un reembolso en Openpay que no cuadra con lo hecho ya no es atribuible. */
  otrasPendientes: boolean;
  /** Spec 025, T-3: el medio del pago; un SPEI nunca va al `/refund`, diga lo que diga `forma`. */
  medio: MedioPago;
  /** Spec 025, T-3: una `manual` (cargo SPEI) nunca va al `/refund`. */
  forma: FormaDevolucion;
}

/** Lo que cambia el barrido en una devolución (el estado, o un intento fallido que suma uno). */
export interface CambiosDevolucion {
  estado?: 'hecha' | 'retenida';
  motivo?: string;
  reembolsoId?: string | null;
  error?: string;
}

const COLUMNAS = `id, empresa_id, privada_id, titular_id, unidad_id, estado, medio, total_centavos::text AS total_centavos,
  cargo_servicio_centavos::text AS cargo_servicio_centavos, cargo_id, url_pago, spei_clabe, spei_banco, spei_referencia, spei_convenio, ticket_id, expira_en, creado_en,
  recibido_centavos::text AS recibido_centavos, motivo, clave_rastreo`;

interface Fila {
  id: string;
  empresa_id: string;
  privada_id: string;
  titular_id: string;
  unidad_id: string | null;
  estado: EstadoPago;
  medio: MedioPago;
  total_centavos: string;
  cargo_servicio_centavos: string;
  cargo_id: string | null;
  url_pago: string | null;
  spei_clabe: string | null;
  spei_banco: string | null;
  spei_referencia: string | null;
  spei_convenio: string | null;
  ticket_id: string | null;
  expira_en: Date;
  creado_en: Date;
  recibido_centavos: string | null;
  motivo: string | null;
  clave_rastreo: string | null;
}

const aPago = (f: Fila): PagoEnLinea => ({
  id: f.id, empresaId: f.empresa_id, privadaId: f.privada_id, titularId: f.titular_id, unidadId: f.unidad_id, estado: f.estado, medio: f.medio,
  totalCentavos: Number(f.total_centavos), cargoServicioCentavos: Number(f.cargo_servicio_centavos), cargoId: f.cargo_id, urlPago: f.url_pago,
  spei: f.spei_clabe ? { clabe: f.spei_clabe, banco: f.spei_banco, referencia: f.spei_referencia, convenio: f.spei_convenio } : null,
  ticketId: f.ticket_id, expiraEn: f.expira_en, creadoEn: f.creado_en, recibidoCentavos: f.recibido_centavos === null ? null : Number(f.recibido_centavos), motivo: f.motivo,
  claveRastreo: f.clave_rastreo,
});

/**
 * Acceso a la base del pago en línea (spec 020 F2, T-2; patrón `TareaDb`). Las rutas del pago son `@SinTransaccion()`: cada tramo abre y
 * cierra su propia transacción, en secuencia, y la llamada a la pasarela va entre dos tramos, sin ninguna abierta (H6: nunca se retiene una
 * conexión del pool durante el HTTP; AC-27).
 * - `comoResidente`: la RLS del residente (su titular), con el `ContextoSolicitud` puesto para reusar los servicios del cobro (que pasan
 *   al contexto de sistema de solo lectura con `ejecutarSistema`).
 * - `comoPasarela`: el rol `pasarela`, el único que escribe en `pagos_en_linea`. `privadas` amplía lo que puede leer (los límites cuentan
 *   los intentos de la cuenta en todas sus privadas); escribir sigue atado a la privada de cada fila.
 */
@Injectable()
export class PagosDb {
  constructor(
    @Inject(DataSource) private readonly ds: DataSource,
    private readonly contexto: ContextoSolicitud,
  ) {}

  comoResidente<T>(s: SesionResidente, fn: (m: EntityManager) => Promise<T>): Promise<T> {
    const t = s.titular;
    if (!t) throw new Error('El pago en línea necesita el titular elegido.');
    return conContexto(this.ds, { empresaId: t.empresaId, privadas: [t.privadaId], privadaId: t.privadaId, rol: 'residente', titularId: t.id, cuentaId: s.cuentaId }, (m) =>
      this.contexto.ejecutarResidente(m, s, () => fn(m)),
    );
  }

  comoPasarela<T>(ctx: { empresaId: string; privadaId: string; privadas?: readonly string[] }, fn: (m: EntityManager) => Promise<T>): Promise<T> {
    const privadas = [...new Set([ctx.privadaId, ...(ctx.privadas ?? [])])];
    return conContexto(this.ds, { empresaId: ctx.empresaId, privadas, privadaId: ctx.privadaId, rol: 'pasarela' }, fn);
  }

  /** ¿La privada tiene encendido el Pagar? (Q7, piloto por privada). Solo apaga el Pagar, nunca las confirmaciones (S1). */
  async pagarActivo(m: EntityManager, privadaId: string): Promise<boolean> {
    const [f]: { activo: boolean }[] = await m.query('SELECT pagos_en_linea_activo AS activo FROM privadas WHERE id = $1', [privadaId]);
    return f?.activo === true;
  }

  /** El pago de un cargo (o de una orden sin cargo todavía) que notificó la pasarela; nulo si no es nuestro. Sin transacción ni contexto. */
  async ubicarPorCargo(cargoId: string, ordenId: string | null): Promise<UbicacionPago | null> {
    const [f]: { pago_id: string; empresa_id: string; privada_id: string }[] = await this.ds.query('SELECT * FROM pago_por_cargo($1, $2, $3)', ['openpay', cargoId, ordenId]);
    return f ? { pagoId: f.pago_id, empresaId: f.empresa_id, privadaId: f.privada_id } : null;
  }

  /** Lo que concilia el barrido (todas las privadas), con la ventana de cada medio (spec 025). */
  async porConciliar(creandoMin: number, ventanaHoras: Record<MedioPago, number>): Promise<PagoPorConciliar[]> {
    const filas: { pago_id: string; empresa_id: string; privada_id: string; estado: EstadoPago; reembolso_intentos: number; actualizado_en: Date }[] = await this.ds.query(
      'SELECT * FROM pagos_por_conciliar($1, $2, $3)',
      [creandoMin, ventanaHoras.tarjeta, ventanaHoras.spei],
    );
    return filas.map((f) => ({ pagoId: f.pago_id, empresaId: f.empresa_id, privadaId: f.privada_id, estado: f.estado, reembolsoIntentos: f.reembolso_intentos, actualizadoEn: f.actualizado_en }));
  }

  /**
   * El pago FOR UPDATE, para confirmarlo (T-3). Es el primer candado de la confirmación: después, en el mismo tramo, `CobroService.crear`
   * toma la privada FOR SHARE, el titular, la casa y los TAGs (orden global de candados en `AGENTS.md`).
   */
  async paraConfirmar(m: EntityManager, id: string): Promise<PagoAConfirmar | null> {
    const [f]: (Fila & { borrador: unknown; consultado_en: Date | null; reembolso_intentos: number; actualizado_en: Date; ahora: Date; retenido: boolean; devuelto: string })[] = await m.query(
      `SELECT ${COLUMNAS}, borrador, consultado_en, reembolso_intentos, actualizado_en, now() AS ahora,
              EXISTS (SELECT 1 FROM pagos_en_linea_alertas a WHERE a.pago_id = p.id
                        AND (a.tipo = 'CONTRACARGO' OR (a.tipo = 'REEMBOLSADO_FUERA' AND a.variante = 'parcial'))) AS retenido,
              (SELECT coalesce(sum(d.monto_centavos), 0) FROM pagos_en_linea_devoluciones d WHERE d.pago_id = p.id AND d.estado IN ('pendiente', 'hecha'))::text AS devuelto
         FROM pagos_en_linea p WHERE p.id = $1 FOR UPDATE OF p`,
      [id],
    );
    return f
      ? {
        ...aPago(f), borrador: f.borrador, consultadoEn: f.consultado_en, reembolsoIntentos: f.reembolso_intentos, actualizadoEn: f.actualizado_en, ahora: f.ahora,
        retenido: f.retenido === true, devueltoCentavos: Number(f.devuelto),
      }
      : null;
  }

  /** S9: marca la consulta a la pasarela (el freno) sin cambiar el estado. */
  async marcarConsultado(m: EntityManager, id: string): Promise<void> {
    await m.query('UPDATE pagos_en_linea SET consultado_en = now(), actualizado_en = now() WHERE id = $1', [id]);
  }

  async porId(m: EntityManager, id: string, titularId: string): Promise<PagoEnLinea | null> {
    const [f]: Fila[] = await m.query(`SELECT ${COLUMNAS} FROM pagos_en_linea WHERE id = $1 AND titular_id = $2`, [id, titularId]);
    return f ? aPago(f) : null;
  }

  async porLlave(m: EntityManager, titularId: string, llave: string): Promise<PagoEnLinea | null> {
    const [f]: Fila[] = await m.query(`SELECT ${COLUMNAS} FROM pagos_en_linea WHERE titular_id = $1 AND llave = $2`, [titularId, llave]);
    return f ? aPago(f) : null;
  }

  /** Spec 025, T-2 (Q-3 B): el desglose del último pago aplicado del titular en el periodo (AAAA-MM), o nulo. */
  async desgloseUltimoAplicado(m: EntityManager, titularId: string, periodo: string): Promise<unknown> {
    const [f]: { desglose: unknown }[] = await m.query(
      // Review #102 (M3): el último en aplicarse (su ticket), no el último en crearse.
      `SELECT p.desglose FROM pagos_en_linea p JOIN tickets k ON k.id = p.ticket_id
        WHERE p.titular_id = $1 AND p.periodo = $2 AND p.estado = 'aplicado' ORDER BY k.creado_en DESC, p.creado_en DESC LIMIT 1`,
      [titularId, `${periodo}-01`],
    );
    return f?.desglose ?? null;
  }

  /** Los pagos abiertos del titular o de su casa (a lo más uno de cada uno). `bloquear`: FOR UPDATE (solo la pasarela). */
  async abiertos(m: EntityManager, titularId: string, unidadId: string | null, bloquear = false): Promise<PagoEnLinea[]> {
    const filas: Fila[] = await m.query(
      `SELECT ${COLUMNAS} FROM pagos_en_linea WHERE estado IN ('creando', 'pendiente') AND (titular_id = $1 OR unidad_id = $2) ORDER BY creado_en${bloquear ? ' FOR UPDATE' : ''}`,
      [titularId, unidadId],
    );
    return filas.map(aPago);
  }

  /**
   * Spec 025: los pagos en línea abiertos (`creando` o `pendiente`, también una referencia SPEI que ya venció pero el barrido todavía no
   * cierra: el dinero puede llegar, pero solo hasta 1 hora después de su `expira_en`; pasada esa hora no bloquea, para que una referencia que
   * el barrido no logre cerrar no deje a la oficina sin salida) que tocan a un TAG (está en el borrador que se congeló) o a una casa (`unidad_id`). La suspensión los
   * mira: si el pago entra después, ya no aplicaría y quedaría por reembolsar (en SPEI, a mano). Con la RLS de quien lee (el panel de la
   * privada); sin bloqueos: quien decide toma antes `candadoPrivada`.
   */
  async abiertosDeObjetivo(m: EntityManager, privadaId: string, objetivo: { tagId: string } | { unidadId: string }): Promise<{ id: string; medio: MedioPago }[]> {
    const [filtro, valor] = 'tagId' in objetivo
      ? ["borrador -> 'renglones' @> jsonb_build_array(jsonb_build_object('tagId', $2::text))", objetivo.tagId]
      : ['unidad_id = $2::uuid', objetivo.unidadId];
    return m.query(`SELECT id, medio FROM pagos_en_linea WHERE privada_id = $1 AND estado IN ('creando', 'pendiente') AND (expira_en IS NULL OR expira_en > now() - interval '1 hour') AND ${filtro} ORDER BY creado_en, id`, [privadaId, valor]);
  }

  /**
   * Los TAGs y las casas del borrador de un pago por crear que ya están suspendidos (`suspendido_desde`). Se mira bajo `candadoPrivada`,
   * justo antes del INSERT: una suspensión que se aprobó entre el cálculo y el INSERT no deja crear un pago que ya no aplicaría.
   */
  async suspendidosEnBorrador(m: EntityManager, tagIds: readonly string[], unidadId: string | null): Promise<boolean> {
    const [f]: { n: string }[] = await m.query(
      `SELECT ((SELECT count(*) FROM tags WHERE id = ANY($1::uuid[]) AND suspendido_desde IS NOT NULL)
             + (SELECT count(*) FROM unidades WHERE id = $2::uuid AND suspendida_desde IS NOT NULL))::text AS n`,
      [tagIds, unidadId],
    );
    return Number(f.n) > 0;
  }

  /** Serializa los intentos de una cuenta (los límites y el pago abierto se revisan bajo este candado). */
  async candadoCuenta(m: EntityManager, cuentaId: string): Promise<void> {
    await m.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`pago:${cuentaId}`]);
  }

  /**
   * S18: el candado del tope diario de la privada. Siempre después de `candadoCuenta` (mismo orden en todas las rutas, sin interbloqueos):
   * dos cuentas que pagan a la vez en la misma privada suman el tope una detrás de otra.
   */
  async candadoPrivada(m: EntityManager, privadaId: string): Promise<void> {
    await m.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`pago-privada:${privadaId}`]);
  }

  /**
   * S18: lo que suman hoy (día local de la privada) sus pagos en línea del `medio` que no terminaron rechazados ni expirados, medido sobre el
   * importe (total + cargo por servicio; H6 del T-0 025). La zona va en los
   * límites (gotcha de `AGENTS.md`), así que usa el índice `(privada_id, creado_en)`. «Hoy» sale de `now()` y no de `hoyEnZona`: el tope
   * es del dinero real que entra hoy, y `KEYLOOP_HOY` (solo pruebas) no mueve el `creado_en` de los pagos.
   */
  async montoDelDia(m: EntityManager, privadaId: string, zonaHoraria: string, medio: MedioPago): Promise<number> {
    const [f]: { n: string }[] = await m.query(
      `SELECT coalesce(sum(total_centavos + cargo_servicio_centavos), 0)::text AS n FROM pagos_en_linea
       WHERE privada_id = $1 AND medio = $3 AND estado NOT IN ('rechazado', 'expirado')
         AND creado_en >= ((now() AT TIME ZONE $2)::date::timestamp AT TIME ZONE $2)
         AND creado_en < (((now() AT TIME ZONE $2)::date + 1)::timestamp AT TIME ZONE $2)`,
      [privadaId, zonaHoraria, medio],
    );
    return Number(f.n);
  }

  /** Q11: los intentos de la cuenta en la última hora y en el último día (todos, sin importar cómo terminaron). */
  async intentos(m: EntityManager, cuentaId: string): Promise<{ hora: number; dia: number; reintentarEn: number }> {
    // `reintentarEn` (segundos): cuándo vence el intento que hace pasar cada tope; el más largo de los dos.
    const libera = (ventana: string, n: string) =>
      `(SELECT creado_en FROM pagos_en_linea WHERE creado_por_cuenta = $1 AND creado_en > now() - interval '${ventana}' ORDER BY creado_en DESC OFFSET ${n} LIMIT 1) + interval '${ventana}'`;
    const [f]: { hora: number; dia: number; reintentarEn: number }[] = await m.query(
      `SELECT count(*) FILTER (WHERE creado_en > now() - interval '1 hour')::int AS hora, count(*)::int AS dia,
              GREATEST(1, ceil(extract(epoch FROM GREATEST(${libera('1 hour', '$2')}, ${libera('1 day', '$3')}) - now())))::int AS "reintentarEn"
       FROM pagos_en_linea WHERE creado_por_cuenta = $1 AND creado_en > now() - interval '1 day'`,
      [cuentaId, LIMITES_PAGO.porHora - 1, LIMITES_PAGO.porDia - 1],
    );
    return f;
  }

  async insertar(m: EntityManager, n: NuevoPago): Promise<PagoEnLinea> {
    const [f]: Fila[] = await m.query(
      `INSERT INTO pagos_en_linea (empresa_id, privada_id, titular_id, unidad_id, creado_por_cuenta, llave, borrador, total_centavos, periodo, ip_cliente, expira_en, medio, cargo_servicio_centavos, desglose)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, now() + make_interval(mins => $11), $12, $13, $14) RETURNING ${COLUMNAS}`,
      [
        n.empresaId, n.privadaId, n.titularId, n.unidadId, n.cuentaId, n.llave, JSON.stringify(n.borrador), n.totalCentavos, `${n.periodo}-01`, n.ipCliente, n.vigenciaMin, n.medio,
        n.cargoServicioCentavos, n.desglose === null || n.desglose === undefined ? null : JSON.stringify(n.desglose),
      ],
    );
    return aPago(f);
  }

  /**
   * Mueve el pago con `evento` (`core/pago-en-linea.ts#transicion`, que truena si el paso no existe) bajo FOR UPDATE, y fija
   * `actualizado_en` a mano (no hay trigger). `estado_desde` (T-4) cambia solo si cambia el estado (`expirado --cargo_creado--> expirado`
   * y los reintentos de reembolso no lo mueven).
   */
  async pasar(m: EntityManager, id: string, evento: EventoPago, cambios: CambiosPago = {}): Promise<PagoEnLinea> {
    const [actual]: { estado: EstadoPago }[] = await m.query('SELECT estado FROM pagos_en_linea WHERE id = $1 FOR UPDATE', [id]);
    if (!actual) throw new Error(`No existe el pago en línea ${id}.`);
    const estado = transicion(actual.estado, evento);
    const fijar = (k: keyof CambiosPago) => k in cambios;
    const [[f]]: [Fila[], number] = await m.query(
      `UPDATE pagos_en_linea SET estado = $2, cargo_id = COALESCE($3, cargo_id), url_pago = CASE WHEN $4 THEN $5 ELSE url_pago END,
         motivo = CASE WHEN $6 THEN $7 ELSE motivo END, ticket_id = COALESCE($8, ticket_id),
         autorizacion = CASE WHEN $9 THEN $10 ELSE autorizacion END, pagado_en = CASE WHEN $11 THEN $12::timestamptz ELSE pagado_en END,
         reembolso_id = CASE WHEN $13 THEN $14 ELSE reembolso_id END,
         reembolso_error = CASE WHEN $15 THEN $16 WHEN $13 THEN NULL ELSE reembolso_error END,
         reembolso_intentos = reembolso_intentos + CASE WHEN $15 THEN 1 ELSE 0 END,
         spei_clabe = CASE WHEN $17 THEN $18 ELSE spei_clabe END, spei_banco = CASE WHEN $17 THEN $19 ELSE spei_banco END,
         spei_referencia = CASE WHEN $17 THEN $20 ELSE spei_referencia END, spei_convenio = CASE WHEN $17 THEN $21 ELSE spei_convenio END,
         reembolsado_en = CASE WHEN $2::text = 'reembolsado' THEN COALESCE(reembolsado_en, now()) ELSE reembolsado_en END,
         recibido_centavos = CASE WHEN $22 THEN $23::bigint ELSE recibido_centavos END,
         clave_rastreo = CASE WHEN $24::text IS NOT NULL THEN $24 ELSE clave_rastreo END, devuelto_por = CASE WHEN $24::text IS NOT NULL THEN $25::uuid ELSE devuelto_por END,
         estado_desde = CASE WHEN estado IS DISTINCT FROM $2::text THEN now() ELSE estado_desde END, actualizado_en = now()
       WHERE id = $1 RETURNING ${COLUMNAS}`,
      [
        id, estado, cambios.cargoId ?? null, fijar('urlPago'), cambios.urlPago ?? null, fijar('motivo'), cambios.motivo ?? null, cambios.ticketId ?? null,
        fijar('autorizacion'), cambios.autorizacion ?? null, fijar('pagadoEn'), cambios.pagadoEn ?? null, fijar('reembolsoId'), cambios.reembolsoId ?? null,
        fijar('reembolsoError'), cambios.reembolsoError ?? null, fijar('spei'), cambios.spei?.clabe ?? null, cambios.spei?.banco ?? null, cambios.spei?.referencia ?? null,
        cambios.spei?.convenio ?? null, cambios.recibidoCentavos != null, cambios.recibidoCentavos ?? null,
        cambios.devolucionManual?.claveRastreo ?? null, cambios.devolucionManual?.usuarioId ?? null,
      ],
    );
    return aPago(f);
  }

  /**
   * T-2b: la evidencia de la aceptación de los términos y condiciones (`TERMINOS_VIGENTES`, append-only). Va en el mismo tramo `pasarela` que
   * inserta el pago: si falla, no queda el pago.
   */
  async aceptarTerminos(m: EntityManager, a: { empresaId: string; privadaId: string; pagoId: string; cuentaId: string; version: string; sha256: string; ip: string }): Promise<void> {
    await m.query(
      `INSERT INTO pagos_terminos_aceptaciones (empresa_id, privada_id, pago_id, cuenta_id, version, texto_sha256, ip) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [a.empresaId, a.privadaId, a.pagoId, a.cuentaId, a.version, a.sha256, a.ip],
    );
  }

  /**
   * T-2b: lo que el residente ve de un pago además de su estado: lo congelado (periodo y borrador), el motivo interno, las fechas y el
   * folio del ticket; y los números de los TAGs del borrador y la clave de la casa (con la RLS de quien lee: un TAG que ya no es suyo sale
   * sin número). Sin bloqueos.
   */
  async detalle(m: EntityManager, p: PagoEnLinea): Promise<DetallePago> {
    const [f]: { periodo: string; borrador: unknown; desglose: unknown; motivo: string | null; reembolsado_en: Date | null; pagado_en: Date | null; folio: string | null; aplicado_en: Date | null }[] = await m.query(
      `SELECT to_char(p.periodo, 'YYYY-MM') AS periodo, p.borrador, p.desglose, p.motivo, p.reembolsado_en, p.pagado_en, k.folio::text AS folio, k.creado_en AS aplicado_en
       FROM pagos_en_linea p LEFT JOIN tickets k ON k.privada_id = p.privada_id AND k.id = p.ticket_id WHERE p.id = $1`,
      [p.id],
    );
    const borrador = (f?.borrador ?? {}) as { renglones?: { tagId?: unknown }[] };
    const tagIds = (borrador.renglones ?? []).map((r) => r.tagId).filter((x): x is string => typeof x === 'string');
    const tags: { id: string; numero: string }[] = tagIds.length > 0 ? await m.query('SELECT id, numero FROM tags WHERE id = ANY($1::uuid[])', [tagIds]) : [];
    const [u]: { clave: string }[] = p.unidadId ? await m.query('SELECT clave FROM unidades WHERE id = $1', [p.unidadId]) : [];
    return {
      periodo: f.periodo, borrador: f.borrador, desglose: f.desglose ?? null, motivo: f.motivo, reembolsadoEn: f.reembolsado_en, pagadoEn: f.pagado_en ?? null, folio: f.folio === null ? null : Number(f.folio), aplicadoEn: f.aplicado_en,
      numeros: new Map(tags.map((t) => [t.id, t.numero])), unidadClave: u?.clave ?? null,
    };
  }

  /**
   * Spec 025: el medio con que se pagó cada ticket (el del pago en línea que lo generó); un ticket de caja o de otro origen no sale. Con
   * la RLS de quien lee (el residente ve solo sus pagos).
   */
  async mediosDeTickets(m: EntityManager, ticketIds: readonly string[]): Promise<Map<string, MedioPago>> {
    if (ticketIds.length === 0) return new Map();
    const filas: { ticket_id: string; medio: MedioPago }[] = await m.query('SELECT ticket_id, medio FROM pagos_en_linea WHERE ticket_id = ANY($1::uuid[])', [ticketIds]);
    return new Map(filas.map((f) => [f.ticket_id, f.medio]));
  }

  /** El candado del barrido (T-3), o nulo si otra corrida lo tiene. */
  candadoBarrido(): Promise<{ soltar: () => Promise<void> } | null> {
    return candadoDeSesion(this.ds, LLAVE_CANDADO_BARRIDO);
  }

  /** La bitácora de la confirmación (T-3), firmada por el sistema (`autor_sistema = 'pasarela'`; solo el rol `pasarela`, R2). */
  async bitacoraSistema(m: EntityManager, p: { empresaId: string; privadaId: string; pagoId: string; accion: string; despues: unknown }): Promise<void> {
    await m.query(
      "INSERT INTO bitacora (empresa_id, privada_id, usuario_id, autor_sistema, entidad, entidad_id, accion, despues) VALUES ($1, $2, NULL, 'pasarela', 'pago', $3, $4, $5)",
      [p.empresaId, p.privadaId, p.pagoId, p.accion, JSON.stringify(p.despues)],
    );
  }

  /**
   * T-4 (S19): crea la alerta si el pago no tenía ya una de ese tipo y variante (`pagos_en_linea_alertas_uq`; resuelta o no) y la deja en
   * la bitácora (`pago`/`alerta`, firmada por la pasarela). Solo con el rol `pasarela` (la política `pasarela_insert`). Devuelve si la creó.
   */
  async alertar(m: EntityManager, a: NuevaAlerta): Promise<boolean> {
    const variante = a.variante ?? '';
    const filas: { id: string }[] = await m.query(
      `INSERT INTO pagos_en_linea_alertas (empresa_id, privada_id, pago_id, tipo, variante, detalle) VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (pago_id, tipo, variante) DO NOTHING RETURNING id`,
      [a.empresaId, a.privadaId, a.pagoId, a.tipo, variante, JSON.stringify(a.detalle ?? {})],
    );
    if (filas.length === 0) return false;
    await this.bitacoraSistema(m, { empresaId: a.empresaId, privadaId: a.privadaId, pagoId: a.pagoId, accion: 'alerta', despues: { alertaId: filas[0].id, tipo: a.tipo, variante: variante || null, ...a.detalle } });
    return true;
  }

  /** T-4: los pagos quietos más de `horas` en `creando`, `pendiente` o `por_reembolsar` sin su alerta `SIN_CONCILIAR` (todas las privadas). */
  async sinConciliar(horas: number): Promise<PagoSinConciliar[]> {
    const filas: { pago_id: string; empresa_id: string; privada_id: string; estado: EstadoPago }[] = await this.ds.query('SELECT * FROM pagos_sin_conciliar($1)', [horas]);
    return filas.map((f) => ({ pagoId: f.pago_id, empresaId: f.empresa_id, privadaId: f.privada_id, estado: f.estado }));
  }

  /**
   * T-4: la alerta `SIN_CONCILIAR` de un pago, si bajo su FOR UPDATE sigue quieto más de `horas` en un estado de `ESTADOS_SIN_CONCILIAR`
   * (lo pudo mover una confirmación entre el listado y este tramo). Devuelve si la creó.
   */
  async alertarSinConciliar(m: EntityManager, u: UbicacionPago, horas: number, estados: readonly EstadoPago[]): Promise<boolean> {
    const [f]: { estado: EstadoPago; estado_desde: Date; viejo: boolean }[] = await m.query(
      'SELECT estado, estado_desde, estado_desde < now() - make_interval(hours => $2) AS viejo FROM pagos_en_linea WHERE id = $1 FOR UPDATE',
      [u.pagoId, horas],
    );
    if (!f?.viejo || !estados.includes(f.estado)) return false;
    return this.alertar(m, { ...u, tipo: 'SIN_CONCILIAR', detalle: { estado: f.estado, desde: f.estado_desde.toISOString() } });
  }

  /** T-4 (S19): el latido del barrido, al terminar cada corrida completa (sin transacción ni privada: `pagos_barrido_latir`). */
  async latir(resumen: Record<string, number>): Promise<void> {
    await this.ds.query('SELECT pagos_barrido_latir($1)', [JSON.stringify(resumen)]);
  }

  /**
   * T-4 (Q4): el pago en línea de un ticket, FOR UPDATE (con el rol `pasarela`). La anulación lo toma antes que la privada: ningún candado
   * de `pagos_en_linea` va después de la privada, el titular, la casa o los TAGs (orden de candados del pago en línea en `AGENTS.md`).
   */
  async paraAnular(m: EntityManager, ticketId: string): Promise<{ id: string; estado: EstadoPago; medio: MedioPago; totalCentavos: number; cargoServicioCentavos: number; cargoId: string | null } | null> {
    const [f]: { id: string; estado: EstadoPago; medio: MedioPago; total_centavos: string; cargo_servicio_centavos: string; cargo_id: string | null }[] = await m.query(
      'SELECT id, estado, medio, total_centavos::text AS total_centavos, cargo_servicio_centavos::text AS cargo_servicio_centavos, cargo_id FROM pagos_en_linea WHERE ticket_id = $1 FOR UPDATE',
      [ticketId],
    );
    return f ? { id: f.id, estado: f.estado, medio: f.medio, totalCentavos: Number(f.total_centavos), cargoServicioCentavos: Number(f.cargo_servicio_centavos), cargoId: f.cargo_id } : null;
  }

  /**
   * T-0 019: los pagos en línea de esos tickets, FOR UPDATE por `creado_en` (con el rol `pasarela`). La aprobación de una suspensión los
   * toma antes que la privada (orden de candados del pago en línea en `AGENTS.md`): dos devoluciones al mismo cargo, una anulación o el
   * barrido sobre ese pago se serializan aquí. Devuelve sus ids.
   */
  async bloquearPagosDeTickets(m: EntityManager, privadaId: string, ticketIds: readonly string[]): Promise<string[]> {
    if (ticketIds.length === 0) return [];
    const filas: { id: string }[] = await m.query(
      'SELECT id FROM pagos_en_linea WHERE privada_id = $1 AND ticket_id = ANY($2::uuid[]) ORDER BY creado_en, id FOR UPDATE',
      [privadaId, ticketIds],
    );
    return filas.map((f) => f.id);
  }

  /**
   * T-0 019: el pago en línea de cada ticket, con su total, lo ya devuelto (devoluciones `pendiente` + `hecha`) y si está retenido: con
   * alerta `CONTRACARGO` o `REEMBOLSADO_FUERA`, con una devolución previa `retenida`, o el pago ya no está `aplicado`. Sin bloqueos (al
   * aprobar, los pagos ya están bloqueados).
   */
  async cargosEnLinea(m: EntityManager, privadaId: string, ticketIds: readonly string[]): Promise<CargoEnLinea[]> {
    if (ticketIds.length === 0) return [];
    const filas: { id: string; ticket_id: string; estado: EstadoPago; total: string; devuelto: string; contracargo: boolean; fuera: boolean; retenida: boolean }[] = await m.query(
      `SELECT p.id, p.ticket_id, p.estado, p.total_centavos::text AS total,
              (SELECT coalesce(sum(d.monto_centavos), 0) FROM pagos_en_linea_devoluciones d WHERE d.pago_id = p.id AND d.estado IN ('pendiente', 'hecha'))::text AS devuelto,
              EXISTS (SELECT 1 FROM pagos_en_linea_alertas a WHERE a.pago_id = p.id AND a.tipo = 'CONTRACARGO') AS contracargo,
              EXISTS (SELECT 1 FROM pagos_en_linea_alertas a WHERE a.pago_id = p.id AND a.tipo = 'REEMBOLSADO_FUERA') AS fuera,
              EXISTS (SELECT 1 FROM pagos_en_linea_devoluciones d WHERE d.pago_id = p.id AND d.estado = 'retenida') AS retenida
         FROM pagos_en_linea p WHERE p.privada_id = $1 AND p.ticket_id = ANY($2::uuid[]) ORDER BY p.creado_en, p.id`,
      [privadaId, ticketIds],
    );
    return filas.map((f) => {
      const motivo = motivoRetenido(f);
      return { ticketId: f.ticket_id, pagoId: f.id, totalCentavos: Number(f.total), devueltoCentavos: Number(f.devuelto), retenido: motivo !== null, motivoRetenido: motivo };
    });
  }

  /**
   * T-0 019: registra la devolución `pendiente` (solo el rol `pasarela`; el `/refund` lo hace el barrido). Spec 025, T-3: la `forma` la fija
   * la base por el medio del pago (trigger `pagos_en_linea_devoluciones_forma`): la de un cargo SPEI es `manual` y el barrido no la ve.
   */
  async insertarDevolucion(m: EntityManager, d: NuevaDevolucion): Promise<DevolucionRegistrada> {
    const [f]: { id: string; forma: FormaDevolucion }[] = await m.query(
      `INSERT INTO pagos_en_linea_devoluciones (empresa_id, privada_id, solicitud_id, pago_id, ticket_id, monto_centavos, sugerido_centavos, solicitado_por, autorizo_por)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id, forma`,
      [d.empresaId, d.privadaId, d.solicitudId, d.pagoId, d.ticketId, d.montoCentavos, d.sugeridoCentavos, d.solicitadoPor, d.autorizoPor],
    );
    return { id: f.id, forma: f.forma };
  }

  /** T-0 019: las devoluciones pendientes de todas las privadas (el barrido no tiene privada). */
  async devolucionesPorHacer(): Promise<DevolucionPorHacer[]> {
    const filas: { devolucion_id: string; pago_id: string; empresa_id: string; privada_id: string }[] = await this.ds.query('SELECT * FROM pagos_devoluciones_por_hacer()');
    return filas.map((f) => ({ devolucionId: f.devolucion_id, pagoId: f.pago_id, empresaId: f.empresa_id, privadaId: f.privada_id }));
  }

  /** T-0 019: el pago FOR UPDATE y luego la devolución FOR UPDATE (el mismo orden que la aprobación), con lo que decide el barrido. */
  async paraDevolver(m: EntityManager, id: string): Promise<DevolucionADevolver | null> {
    const [pago]: { id: string; cargo_id: string | null; total: string; medio: MedioPago }[] = await m.query(
      'SELECT p.id, p.cargo_id, p.total_centavos::text AS total, p.medio FROM pagos_en_linea p WHERE p.id = (SELECT pago_id FROM pagos_en_linea_devoluciones WHERE id = $1) FOR UPDATE OF p',
      [id],
    );
    if (!pago) return null;
    const [f]: {
      id: string; ticket_id: string; solicitud_id: string; monto: string; estado: EstadoDevolucion; intentos: number; estado_desde: Date; actualizado_en: Date; ahora: Date;
      hechas: string; otras: boolean; forma: FormaDevolucion;
    }[] = await m.query(
      `SELECT d.id, d.ticket_id, d.solicitud_id, d.monto_centavos::text AS monto, d.estado, d.intentos, d.estado_desde, d.actualizado_en, now() AS ahora, d.forma,
              (SELECT coalesce(sum(o.monto_centavos), 0) FROM pagos_en_linea_devoluciones o WHERE o.pago_id = d.pago_id AND o.id <> d.id AND o.estado = 'hecha')::text AS hechas,
              EXISTS (SELECT 1 FROM pagos_en_linea_devoluciones o WHERE o.pago_id = d.pago_id AND o.id <> d.id AND o.estado = 'pendiente') AS otras
         FROM pagos_en_linea_devoluciones d WHERE d.id = $1 FOR UPDATE OF d`,
      [id],
    );
    return {
      id: f.id, pagoId: pago.id, ticketId: f.ticket_id, solicitudId: f.solicitud_id, cargoId: pago.cargo_id, totalCentavos: Number(pago.total), montoCentavos: Number(f.monto),
      estado: f.estado, intentos: f.intentos, estadoDesde: f.estado_desde, actualizadoEn: f.actualizado_en, ahora: f.ahora, hechasCentavos: Number(f.hechas), otrasPendientes: f.otras === true,
      forma: f.forma, medio: pago.medio,
    };
  }

  /** T-0 019: mueve la devolución (bajo su FOR UPDATE): `hecha` o `retenida`, o un intento fallido (`error`, suma un intento). */
  async marcarDevolucion(m: EntityManager, id: string, c: CambiosDevolucion): Promise<void> {
    await m.query(
      `UPDATE pagos_en_linea_devoluciones SET estado = COALESCE($2, estado), motivo = COALESCE($3, motivo),
         reembolso_id = CASE WHEN $4 THEN $5 ELSE reembolso_id END, error = CASE WHEN $6::text IS NOT NULL THEN $6 WHEN $2::text = 'hecha' THEN NULL ELSE error END,
         intentos = intentos + CASE WHEN $6::text IS NOT NULL THEN 1 ELSE 0 END,
         hecha_en = CASE WHEN $2::text = 'hecha' THEN now() ELSE hecha_en END,
         estado_desde = CASE WHEN $2::text IS NOT NULL AND $2::text IS DISTINCT FROM estado THEN now() ELSE estado_desde END, actualizado_en = now()
       WHERE id = $1`,
      [id, c.estado ?? null, c.motivo ?? null, 'reembolsoId' in c, c.reembolsoId ?? null, c.error ?? null],
    );
  }

  /**
   * Spec 025, T-3: el pago FOR UPDATE para registrar su devolución manual (rol `pasarela`), solo de las privadas de `privadas` (además de la
   * RLS: el de otra privada es como si no existiera). Primer candado de la ruta, como en la confirmación.
   */
  async paraDevolucionManual(m: EntityManager, id: string, privadas: readonly string[]): Promise<PagoADevolverAMano | null> {
    const [f]: {
      id: string; privada_id: string; estado: EstadoPago; medio: MedioPago; motivo: string | null; total: string; cargo: string; recibido: string | null;
      clave_rastreo: string | null; devuelto_por: string | null; reembolsado_en: Date | null;
    }[] = await m.query(
      `SELECT id, privada_id, estado, medio, motivo, total_centavos::text AS total, cargo_servicio_centavos::text AS cargo, recibido_centavos::text AS recibido,
              clave_rastreo, devuelto_por, reembolsado_en
         FROM pagos_en_linea WHERE id = $1 AND privada_id = ANY($2::uuid[]) FOR UPDATE`,
      [id, privadas],
    );
    return f
      ? {
        id: f.id, privadaId: f.privada_id, estado: f.estado, medio: f.medio, motivo: f.motivo, totalCentavos: Number(f.total), cargoServicioCentavos: Number(f.cargo),
        recibidoCentavos: f.recibido === null ? null : Number(f.recibido), claveRastreo: f.clave_rastreo, devueltoPor: f.devuelto_por, reembolsadoEn: f.reembolsado_en,
      }
      : null;
  }

  /** Spec 025, T-3: una devolución por suspensión del pago, FOR UPDATE (después del pago, como el barrido). */
  async devolucionAMano(m: EntityManager, pagoId: string, id: string): Promise<DevolucionAMano | null> {
    const [f]: {
      id: string; pago_id: string; forma: FormaDevolucion; estado: EstadoDevolucion; monto: string; clave_rastreo: string | null; registrada_por: string | null; hecha_en: Date | null;
    }[] = await m.query(
      `SELECT id, pago_id, forma, estado, monto_centavos::text AS monto, clave_rastreo, registrada_por, hecha_en
         FROM pagos_en_linea_devoluciones WHERE id = $1 AND pago_id = $2 FOR UPDATE`,
      [id, pagoId],
    );
    return f
      ? { id: f.id, pagoId: f.pago_id, forma: f.forma, estado: f.estado, montoCentavos: Number(f.monto), claveRastreo: f.clave_rastreo, registradaPor: f.registrada_por, hechaEn: f.hecha_en }
      : null;
  }

  /** Spec 025, T-3: la devolución manual hecha (rol `pasarela`): `hecha` ahora (el 012 la cuenta ese día), con su clave y quién la registró. */
  async devolucionManualHecha(m: EntityManager, id: string, claveRastreo: string, usuarioId: string): Promise<Date> {
    const [[f]]: [{ hecha_en: Date }[], number] = await m.query(
      `UPDATE pagos_en_linea_devoluciones SET estado = 'hecha', hecha_en = now(), clave_rastreo = $2, registrada_por = $3, estado_desde = now(), actualizado_en = now()
        WHERE id = $1 RETURNING hecha_en`,
      [id, claveRastreo, usuarioId],
    );
    return f.hecha_en;
  }

  /**
   * Spec 025, T-3: cierra las alertas abiertas de devolución manual de un pago con esa variante (`''`: el pago entero; `devolucion:<id>`:
   * una devolución por suspensión), a nombre del usuario. Con `''` (M1 del review) también las del pago entero que esa devolución
   * atiende: `MONTO_DISTINTO`, `TICKET_ANULADO`, `SIN_CONCILIAR` y la `REEMBOLSO_FALLIDO`/`spei_manual` que dejaba la T-2. `CARGO_DISTINTO`
   * se queda abierta: es una diferencia del cargo de servicio que la oficina revisa aparte.
   */
  async resolverDevolucionManual(m: EntityManager, pagoId: string, variante: string, usuarioId: string, resolucion: string): Promise<string[]> {
    // UPDATE … RETURNING con TypeORM en Postgres da `[filas, afectadas]`.
    const [filas]: [{ id: string }[], number] = await m.query(
      `UPDATE pagos_en_linea_alertas SET resuelta_en = now(), resuelta_por = $3, resolucion = $4
        WHERE pago_id = $1 AND resuelta_en IS NULL AND ((tipo = 'DEVOLUCION_MANUAL' AND variante = $2)
          OR ($2 = '' AND ((tipo IN ('MONTO_DISTINTO', 'TICKET_ANULADO', 'SIN_CONCILIAR') AND variante = '') OR (tipo = 'REEMBOLSO_FALLIDO' AND variante = 'spei_manual'))))
        RETURNING id`,
      [pagoId, variante, usuarioId, resolucion],
    );
    // Ordenadas, igual que `alertasDeDevolucionManual`: repetir el POST responde lo mismo.
    return filas.map((f) => f.id).sort();
  }

  /** Spec 025, T-3 (M4): las alertas que cerró una devolución manual ya registrada (para responder igual al repetir el POST). */
  async alertasDeDevolucionManual(m: EntityManager, pagoId: string, usuarioId: string, resolucion: string): Promise<string[]> {
    const filas: { id: string }[] = await m.query(
      'SELECT id FROM pagos_en_linea_alertas WHERE pago_id = $1 AND resuelta_por = $2 AND resolucion = $3',
      [pagoId, usuarioId, resolucion],
    );
    return filas.map((f) => f.id).sort();
  }

  /** La bitácora del intento, firmada por la cuenta del residente (`bitacora_autor_ck`). */
  async bitacora(m: EntityManager, p: { empresaId: string; privadaId: string; cuentaId: string; pagoId: string; accion: string; despues: unknown }): Promise<void> {
    await m.query(
      'INSERT INTO bitacora (empresa_id, privada_id, usuario_id, cuenta_residente_id, entidad, entidad_id, accion, despues) VALUES ($1, $2, NULL, $3, $4, $5, $6, $7)',
      [p.empresaId, p.privadaId, p.cuentaId, 'pago', p.pagoId, p.accion, JSON.stringify(p.despues)],
    );
  }
}
