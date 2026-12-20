import { Inject, Injectable } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import type { SesionResidente } from '../comun/sesion';
import { transicion, type EstadoPago, type EventoPago } from '../core/pago-en-linea';
import { conContexto } from './contexto';
import { ContextoSolicitud } from './contexto-solicitud';

/** Un pago en línea tal como lo necesitan el Pagar y el regreso (spec 020 F2). */
export interface PagoEnLinea {
  id: string;
  empresaId: string;
  privadaId: string;
  titularId: string;
  unidadId: string | null;
  estado: EstadoPago;
  totalCentavos: number;
  cargoId: string | null;
  urlPago: string | null;
  ticketId: string | null;
  expiraEn: Date;
  creadoEn: Date;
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
  totalCentavos: number;
  /** AAAA-MM: el periodo que vence (`periodoQueVence`) cuando se creó. */
  periodo: string;
  ipCliente: string;
  vigenciaMin: number;
}

/** Lo que cambia junto con el estado. */
export interface CambiosPago {
  cargoId?: string;
  urlPago?: string | null;
  motivo?: string | null;
}

const COLUMNAS = `id, empresa_id, privada_id, titular_id, unidad_id, estado, total_centavos::text AS total_centavos, cargo_id, url_pago, ticket_id, expira_en, creado_en`;

interface Fila {
  id: string;
  empresa_id: string;
  privada_id: string;
  titular_id: string;
  unidad_id: string | null;
  estado: EstadoPago;
  total_centavos: string;
  cargo_id: string | null;
  url_pago: string | null;
  ticket_id: string | null;
  expira_en: Date;
  creado_en: Date;
}

const aPago = (f: Fila): PagoEnLinea => ({
  id: f.id, empresaId: f.empresa_id, privadaId: f.privada_id, titularId: f.titular_id, unidadId: f.unidad_id, estado: f.estado,
  totalCentavos: Number(f.total_centavos), cargoId: f.cargo_id, urlPago: f.url_pago, ticketId: f.ticket_id, expiraEn: f.expira_en, creadoEn: f.creado_en,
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

  async porId(m: EntityManager, id: string, titularId: string): Promise<PagoEnLinea | null> {
    const [f]: Fila[] = await m.query(`SELECT ${COLUMNAS} FROM pagos_en_linea WHERE id = $1 AND titular_id = $2`, [id, titularId]);
    return f ? aPago(f) : null;
  }

  async porLlave(m: EntityManager, titularId: string, llave: string): Promise<PagoEnLinea | null> {
    const [f]: Fila[] = await m.query(`SELECT ${COLUMNAS} FROM pagos_en_linea WHERE titular_id = $1 AND llave = $2`, [titularId, llave]);
    return f ? aPago(f) : null;
  }

  /** Los pagos abiertos del titular o de su casa (a lo más uno de cada uno). `bloquear`: FOR UPDATE (solo la pasarela). */
  async abiertos(m: EntityManager, titularId: string, unidadId: string | null, bloquear = false): Promise<PagoEnLinea[]> {
    const filas: Fila[] = await m.query(
      `SELECT ${COLUMNAS} FROM pagos_en_linea WHERE estado IN ('creando', 'pendiente') AND (titular_id = $1 OR unidad_id = $2) ORDER BY creado_en${bloquear ? ' FOR UPDATE' : ''}`,
      [titularId, unidadId],
    );
    return filas.map(aPago);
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

  /** S18: lo que suman hoy (día local de la privada) sus pagos en línea que no terminaron rechazados ni expirados. */
  async montoDelDia(m: EntityManager, privadaId: string, zonaHoraria: string): Promise<number> {
    const [f]: { n: string }[] = await m.query(
      `SELECT coalesce(sum(total_centavos), 0)::text AS n FROM pagos_en_linea
       WHERE privada_id = $1 AND estado NOT IN ('rechazado', 'expirado')
         AND (creado_en AT TIME ZONE $2)::date = (now() AT TIME ZONE $2)::date`,
      [privadaId, zonaHoraria],
    );
    return Number(f.n);
  }

  /** Q11: los intentos de la cuenta en la última hora y en el último día (todos, sin importar cómo terminaron). */
  async intentos(m: EntityManager, cuentaId: string): Promise<{ hora: number; dia: number }> {
    const [f]: { hora: number; dia: number }[] = await m.query(
      `SELECT count(*) FILTER (WHERE creado_en > now() - interval '1 hour')::int AS hora, count(*)::int AS dia
       FROM pagos_en_linea WHERE creado_por_cuenta = $1 AND creado_en > now() - interval '1 day'`,
      [cuentaId],
    );
    return f;
  }

  async insertar(m: EntityManager, n: NuevoPago): Promise<PagoEnLinea> {
    const [f]: Fila[] = await m.query(
      `INSERT INTO pagos_en_linea (empresa_id, privada_id, titular_id, unidad_id, creado_por_cuenta, llave, borrador, total_centavos, periodo, ip_cliente, expira_en)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, now() + make_interval(mins => $11)) RETURNING ${COLUMNAS}`,
      [n.empresaId, n.privadaId, n.titularId, n.unidadId, n.cuentaId, n.llave, JSON.stringify(n.borrador), n.totalCentavos, `${n.periodo}-01`, n.ipCliente, n.vigenciaMin],
    );
    return aPago(f);
  }

  /**
   * Mueve el pago con `evento` (`core/pago-en-linea.ts#transicion`, que truena si el paso no existe) bajo FOR UPDATE, y fija
   * `actualizado_en` a mano (no hay trigger).
   */
  async pasar(m: EntityManager, id: string, evento: EventoPago, cambios: CambiosPago = {}): Promise<PagoEnLinea> {
    const [actual]: { estado: EstadoPago }[] = await m.query('SELECT estado FROM pagos_en_linea WHERE id = $1 FOR UPDATE', [id]);
    if (!actual) throw new Error(`No existe el pago en línea ${id}.`);
    const estado = transicion(actual.estado, evento);
    const [[f]]: [Fila[], number] = await m.query(
      `UPDATE pagos_en_linea SET estado = $2, cargo_id = COALESCE($3, cargo_id), url_pago = CASE WHEN $4 THEN $5 ELSE url_pago END,
         motivo = CASE WHEN $6 THEN $7 ELSE motivo END, actualizado_en = now()
       WHERE id = $1 RETURNING ${COLUMNAS}`,
      [id, estado, cambios.cargoId ?? null, 'urlPago' in cambios, cambios.urlPago ?? null, 'motivo' in cambios, cambios.motivo ?? null],
    );
    return aPago(f);
  }

  /** La bitácora del intento, firmada por la cuenta del residente (`bitacora_autor_ck`). */
  async bitacora(m: EntityManager, p: { empresaId: string; privadaId: string; cuentaId: string; pagoId: string; accion: string; despues: unknown }): Promise<void> {
    await m.query(
      'INSERT INTO bitacora (empresa_id, privada_id, usuario_id, cuenta_residente_id, entidad, entidad_id, accion, despues) VALUES ($1, $2, NULL, $3, $4, $5, $6, $7)',
      [p.empresaId, p.privadaId, p.cuentaId, 'pago', p.pagoId, p.accion, JSON.stringify(p.despues)],
    );
  }
}
