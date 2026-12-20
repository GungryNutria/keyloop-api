import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Config } from '../../comun/config';
import { BARRIDO, tocaReembolso } from '../../core/pago-en-linea';
import { CONFIG } from '../../db/db.module';
import { PagosDb } from '../../db/pagos';
import { ConfirmacionPagos, type ResultadoConfirmacion } from './confirmacion.service';

/** Cuántos pagos terminaron en cada resultado, más los que fallaron con un error no clasificado. */
export type ResumenBarrido = Partial<Record<ResultadoConfirmacion | 'error' | 'en_espera', number>>;

/**
 * El barrido del pago en línea (spec 020 F2, T-3; Q9: tarea programada de Coolify cada 15 min, `dist/pagos-barrido.js`). No depende del
 * webhook (S19): concilia los `creando` (busca el cargo por `order_id`), `pendiente` y `expirado` (con o sin `cargo_id`) de la ventana, y
 * reintenta los `por_reembolsar` con espera creciente (antes de reintentar, siempre un GET: si ya está reembolsado, no repite el POST).
 * Un solo barrido a la vez (candado consultivo de sesión); cada pago en sus propios tramos, uno tras otro: el error de uno no corta los demás.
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
      const ahora = new Date();
      for (const p of await this.db.porConciliar(BARRIDO.creandoTrasMin, BARRIDO.ventanaHoras)) {
        if (p.estado === 'por_reembolsar' && !tocaReembolso(p.reembolsoIntentos, p.actualizadoEn, ahora)) {
          contar('en_espera');
          continue;
        }
        try {
          contar(await this.confirmacion.confirmar(p, 'barrido'));
        } catch (e) {
          contar('error');
          this.log.error(`Pago ${p.pagoId}: la conciliación falló (${e instanceof Error ? e.message : String(e)}).`);
        }
      }
    } finally {
      await candado.soltar();
    }
    return resumen;
  }
}
