import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Config } from '../../comun/config';
import { ALERTAS_PAGO, BARRIDO, ESTADOS_SIN_CONCILIAR } from '../../core/pago-en-linea';
import { CONFIG } from '../../db/db.module';
import { PagosDb } from '../../db/pagos';
import { ConfirmacionPagos, type ResultadoConfirmacion, type ResultadoDevolucion } from './confirmacion.service';

/**
 * Cuántos pagos terminaron en cada resultado, más los que fallaron con un error no clasificado y (T-4) las alertas `SIN_CONCILIAR` nuevas
 * (`sin_conciliar`).
 */
export type ResumenBarrido = Partial<Record<ResultadoConfirmacion | 'error' | 'sin_conciliar' | `devolucion_${ResultadoDevolucion | 'error'}`, number>>;

/**
 * El barrido del pago en línea (spec 020 F2, T-3; Q9: tarea programada de Coolify cada 15 min, `dist/pagos-barrido.js`). No depende del
 * webhook (S19): concilia los `creando` (busca el cargo por `order_id`), `pendiente` y `expirado` (con o sin `cargo_id`) de la ventana, y
 * reintenta los `por_reembolsar` con espera creciente (antes de reintentar, siempre un GET: si ya está reembolsado, no repite el POST). La
 * espera se decide en `confirmar`, bajo el FOR UPDATE del pago (`en_espera`), nunca con la foto de `pagos_por_conciliar` (review #92).
 * El filtro de `creando` (solo los de más de `BARRIDO.creandoTrasMin`: su POST podría seguir en curso) vive en SQL (`pagos_por_conciliar`):
 * no lo cubren las unitarias, lo cubre el e2e S19 de `test/pagos-confirmacion.e2e-spec.ts` (job de integración).
 * Un solo barrido a la vez (candado consultivo de sesión); cada pago en sus propios tramos, uno tras otro: el error de uno no corta los demás.
 * T-4 (S19): después alerta los pagos quietos más de 48 h (`SIN_CONCILIAR`, una vez por pago) y, al final de una corrida completa, deja su
 * latido (`pagos_barrido_latir`): si el barrido deja de correr (o truena antes de terminar), el panel lo marca atrasado a los 45 min. Una
 * corrida `ocupado` o `apagado` no late.
 * T-0 019: entre los dos, las devoluciones a la tarjeta por suspensión pendientes (`ConfirmacionPagos.devolver`: GET antes de todo POST),
 * contadas como `devolucion_<resultado>`.
 */
@Injectable()
export class BarridoPagos {
  private readonly log = new Logger('PagosBarrido');

  constructor(
    private readonly db: PagosDb,
    private readonly confirmacion: ConfirmacionPagos,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  async correr(): Promise<'apagado' | 'ocupado' | ResumenBarrido> {
    if (!this.config.pagosEnLinea.openpay) return 'apagado';
    const candado = await this.db.candadoBarrido();
    if (!candado) return 'ocupado';
    const resumen: ResumenBarrido = {};
    const contar = (k: keyof ResumenBarrido) => (resumen[k] = (resumen[k] ?? 0) + 1);
    try {
      for (const p of await this.db.porConciliar(BARRIDO.creandoTrasMin, BARRIDO.ventanaHoras)) {
        try {
          contar(await this.confirmacion.confirmar(p, 'barrido'));
        } catch (e) {
          contar('error');
          this.log.error(`Pago ${p.pagoId}: la conciliación falló (${e instanceof Error ? e.message : String(e)}).`);
        }
      }
      for (const d of await this.db.devolucionesPorHacer()) {
        try {
          contar(`devolucion_${await this.confirmacion.devolver(d)}`);
        } catch (e) {
          contar('devolucion_error');
          this.log.error(`Devolución ${d.devolucionId}: falló (${e instanceof Error ? e.message : String(e)}).`);
        }
      }
      for (const p of await this.db.sinConciliar(ALERTAS_PAGO.sinConciliarHoras)) {
        try {
          const ctx = { empresaId: p.empresaId, privadaId: p.privadaId };
          if (await this.db.comoPasarela(ctx, (m) => this.db.alertarSinConciliar(m, p, ALERTAS_PAGO.sinConciliarHoras, ESTADOS_SIN_CONCILIAR))) {
            contar('sin_conciliar');
            this.log.error(`ALERTA pago ${p.pagoId}: lleva más de ${ALERTAS_PAGO.sinConciliarHoras} h en ${p.estado}; revisión manual.`);
          }
        } catch (e) {
          contar('error');
          this.log.error(`Pago ${p.pagoId}: no se pudo guardar su alerta SIN_CONCILIAR (${e instanceof Error ? e.message : String(e)}).`);
        }
      }
      await this.db.latir(resumen as Record<string, number>);
    } finally {
      await candado.soltar();
    }
    return resumen;
  }
}
