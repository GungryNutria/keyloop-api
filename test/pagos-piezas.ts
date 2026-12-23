import request from 'supertest';
import { CONTRASENA_F1R, CUERPO_PAGAR, WEBHOOK_PRUEBA, clienteResidenteWeb, cookieResidente, escenarioResidente } from './arnes';
import type { openpayFalso, OperacionFalsa } from './openpay-falso';
import { CELULARES_F1R } from '../src/db/semillas-f1r';
import type { MedioPago } from '../src/core/pago-en-linea';

/** Arnés común de los e2e del pago en línea (spec 020 F2): T-3 (`pagos-confirmacion`) y T-4 (`pagos-alertas`). */
export const R = '/api/v1/residente';
export const WEBHOOK = '/api/v1/pasarela/openpay/notificaciones';
export const BASIC = `Basic ${Buffer.from(`${WEBHOOK_PRUEBA.usuario}:${WEBHOOK_PRUEBA.clave}`).toString('base64')}`;
export const IP = '198.51.100.60';

export type Escenario = Awaited<ReturnType<typeof escenarioResidente>>;
export type Falso = ReturnType<typeof openpayFalso>;

/**
 * Lo común de las pruebas de la confirmación (spec 020 F2, T-3): María (F1-R, por TAG) debe 10000001 y 10000002 ($360.00); hoy =
 * 2026-12-05. Cada pago se crea por el Pagar real con la pasarela falsa (que lleva el estado de los cargos «en Openpay»). `medio` (spec 025):
 * el del Pagar; por omisión `tarjeta`, el de las pruebas de la F2. `escenario`: opciones extra del escenario (p. ej. `codigoModo`, spec 031).
 */
export function piezas(f: Falso, medio: MedioPago = 'tarjeta', escenario: { codigoModo?: 'ninguno' } = {}) {
  let e!: Escenario;
  let maria = '';
  let pagadoOriginal: { id: string; pagado_hasta: string | null }[] = [];
  /** Cuántas veces una llamada a la pasarela vio una transacción de la app abierta (H6: siempre 0), por operación. */
  const sondas: { op: OperacionFalsa; enTransaccion: number }[] = [];
  let sondear = true;

  const p = {
    get e() {
      return e;
    },
    sondas,
    /** Apaga la sonda en las pruebas de carrera (ahí otra petición puede estar legítimamente en un tramo mientras una espera a Openpay). */
    sondear: (x: boolean) => (sondear = x),
    async iniciar() {
      e = await escenarioResidente({ pasarela: f.pasarela, medio, ...escenario });
      await e.admin.query('UPDATE privadas SET pagos_en_linea_activo = true WHERE id = $1', [e.ids.privadas.norte]);
      const r = await clienteResidenteWeb(e.app, undefined, IP).post(`${R}/sesion`, { celular: CELULARES_F1R.maria, contrasena: CONTRASENA_F1R });
      maria = cookieResidente(r) as string;
      pagadoOriginal = (await e.admin.query('SELECT id, pagado_hasta::text AS pagado_hasta FROM tags WHERE titular_id = $1', [e.ids.titulares.maria])).rows;
      // H6 / AC-27 en la T-3: durante cualquier llamada a Openpay (crear, consultar, buscar, reembolsar) ningún backend de la app está «idle in
      // transaction»: ninguna confirmación retiene una transacción durante el HTTP.
      f.durante = async (op) => {
        if (!sondear) return;
        const { rows } = await e.admin.query(
          "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND usename = 'keyloop_app' AND state LIKE 'idle in transaction%'",
        );
        sondas.push({ op, enTransaccion: rows[0].n });
      };
    },
    web: () => e.web(maria, IP),
    /** Spec 025, T-2: vuelve a iniciar la sesión web de María (p. ej. después de que la API la cerró por quedarse sin titulares). */
    async reentrar(contrasena = CONTRASENA_F1R) {
      const r = await clienteResidenteWeb(e.app, undefined, IP).post(`${R}/sesion`, { celular: CELULARES_F1R.maria, contrasena });
      maria = cookieResidente(r) as string;
    },
    /** Pagar de María (cierra antes sus abiertos, le devuelve su adeudo original y libera el límite por hora); devuelve el id del pago. */
    async pagar(llave: string): Promise<string> {
      await e.admin.query("UPDATE pagos_en_linea SET estado = 'rechazado', actualizado_en = now() WHERE titular_id = $1 AND estado IN ('creando', 'pendiente')", [e.ids.titulares.maria]);
      await p.restaurarAdeudo();
      await p.liberarLimite();
      const r = await p.web().post(`${R}/pagos`, CUERPO_PAGAR).set('Idempotency-Key', llave);
      if (r.status !== 201) throw new Error(`Pagar ${llave}: ${r.status} ${JSON.stringify(r.body)}`);
      return r.body.id as string;
    },
    /** Cuántos TAGs de María tienen hoy un pagado hasta distinto del original. */
    movidos: async () => {
      const ahora = new Map((await e.admin.query('SELECT id, pagado_hasta::text AS pagado_hasta FROM tags WHERE titular_id = $1', [e.ids.titulares.maria])).rows.map((t: { id: string; pagado_hasta: string }) => [t.id, t.pagado_hasta]));
      return pagadoOriginal.filter((t) => ahora.get(t.id) !== t.pagado_hasta).length;
    },
    restaurarAdeudo: async () => {
      for (const t of pagadoOriginal) await e.admin.query('UPDATE tags SET pagado_hasta = $2, actualizado_en = now() WHERE id = $1', [t.id, t.pagado_hasta]);
    },
    /**
     * Saca del último día (Q11, 10 por día) los pagos de María sin sacarlos de la ventana del barrido (48 h). `creado_en` es congelado
     * (trigger `pagos_en_linea_congelado`): solo como superusuario con `session_replication_role = replica`.
     */
    liberarLimite: () => p.sinTrigger("UPDATE pagos_en_linea SET creado_en = creado_en - interval '25 hours' WHERE titular_id = $1 AND creado_en > now() - interval '1 day'", [e.ids.titulares.maria]),
    async sinTrigger(sql: string, params: unknown[]) {
      await e.admin.query('BEGIN');
      try {
        await e.admin.query('SET LOCAL session_replication_role = replica');
        await e.admin.query(sql, params);
        await e.admin.query('COMMIT');
      } catch (x) {
        await e.admin.query('ROLLBACK');
        throw x;
      }
    },
    /** S9: quita el freno de 5 s de un pago (para la siguiente confirmación de la misma prueba). */
    soltarFreno: (id: string) => e.admin.query('UPDATE pagos_en_linea SET consultado_en = NULL WHERE id = $1', [id]),
    webhook: (cuerpo: object, auth: string | null = BASIC) => {
      let r = request(e.app.getHttpServer()).post(WEBHOOK);
      if (auth) r = r.set('Authorization', auth);
      return r.send(cuerpo);
    },
    /** Una notificación de Openpay: el cuerpo dice lo que quiera (pagado, por un monto enorme); solo cuentan el tipo y los ids. */
    evento: (cargoId: string, ordenId?: string, tipo = 'charge.succeeded') => ({
      type: tipo, event_date: '2026-12-05T12:00:00-06:00',
      transaction: { id: cargoId, order_id: ordenId, status: 'completed', amount: 999999, currency: 'MXN', method: 'card', card: { card_number: '411111XXXXXX1111', holder_name: 'María Ejemplo' } },
    }),
    pago: async (id: string) =>
      (await e.admin.query(
        'SELECT estado, cargo_id, ticket_id, motivo, autorizacion, pagado_en IS NOT NULL AS pagado, reembolso_id, reembolso_intentos, reembolso_error, total_centavos::int AS total FROM pagos_en_linea WHERE id = $1',
        [id],
      )).rows[0],
    ticketsDe: async (id: string) => (await e.admin.query("SELECT id, folio, metodo, cajero_id, autor_sistema, total_centavos::int AS total, referencia FROM tickets WHERE idempotency_key = 'en_linea:' || $1", [id])).rows,
    bitacoraDe: async (id: string) =>
      (await e.admin.query("SELECT accion, usuario_id, autor_sistema, despues FROM bitacora WHERE entidad = 'pago' AND entidad_id = $1 ORDER BY id", [id])).rows,
    consultasDe: (cargoId: string) => f.consultas.filter((c) => c === cargoId).length,
  };
  return p;
}
