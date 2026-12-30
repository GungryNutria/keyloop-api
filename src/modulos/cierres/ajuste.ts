import type { EntityManager } from 'typeorm';
import { ErrorApi } from '../../comun/error-api';
import { ajustarSaldo, type CifrasCierre } from '../../core/cierre';
import { exigirEfectivo } from '../../core/correccion-cierre';
import { filasDesglose, type Desglose, type FilaDesglose } from '../../core/denominaciones';
import type { Fecha } from '../../core/meses';
import { CierreCaja, type Solicitud } from '../../db/entidades';
import type { BitacoraService } from '../bitacora/bitacora.service';
import { netoEntre } from './movimientos';

/** Las cifras de un cierre guardado, en la forma del núcleo (las columnas cumplen las fórmulas por CHECK). */
export function cifrasDe(c: CierreCaja): CifrasCierre {
  return {
    saldoInicial: c.saldoInicialCentavos, efectivoCobrado: c.efectivoCobradoCentavos, gastosEfectivo: c.gastosEfectivoCentavos,
    ...(c.reembolsosEfectivoCentavos > 0 ? { reembolsosEfectivo: c.reembolsosEfectivoCentavos } : {}), esperado: c.esperadoCentavos,
    contado: c.contadoCentavos, diferencia: c.diferenciaCentavos, retiroBanco: c.retiroBancoCentavos, saldoCalculado: c.saldoCalculadoCentavos,
    ajusteSaldo: c.ajusteSaldoCentavos, saldoAContinuar: c.saldoAContinuarCentavos, observaciones: c.observaciones,
    ...(c.contadoDesglose ? { desglose: { contado: c.contadoDesglose, retiro: c.retiroDesglose, retiroRecibe: c.retiroRecibe, ajuste: c.ajusteDesglose } } : {}),
    ...(c.correccionDesglose ? { correccion: { centavos: c.correccionCentavos, desglose: c.correccionDesglose } } : {}),
  };
}

/** El movimiento de una solicitud de ajuste como sale en las respuestas (SCRUM-91); nulo en las de antes. */
export const movimientoDto = (s: Solicitud | null): { movimientoCentavos: number | null; movimientoDesglose: FilaDesglose[] | null } => ({
  movimientoCentavos: s?.movimientoCentavos ?? null, movimientoDesglose: s?.movimientoDesglose ? filasDesglose(s.movimientoDesglose) : null,
});

/**
 * Spec 057: un ajuste que baja el saldo del último corte no saca dinero que ya salió de la caja en los días que siguen (422 `EFECTIVO_INSUFICIENTE`).
 * También en un corte sin desglose, que no se revisa por piezas. Uno que lo sube siempre pasa.
 */
export async function exigirEfectivoDelAjuste(m: EntityManager, dia: { tz: string; hoy: Fecha }, cierre: CierreCaja, saldoNuevo: number): Promise<void> {
  const quita = cierre.saldoAContinuarCentavos - saldoNuevo;
  if (quita > 0) exigirEfectivo(quita, cierre.saldoAContinuarCentavos + (await netoEntre(m, cierre.privadaId, dia.tz, cierre.fecha, dia.hoy)));
}

/**
 * Fija el ajuste acumulado del cierre (D-6, R-6): cambia el saldo a continuar (y con él el arrastre del día siguiente) y deja bitácora;
 * no toca el snapshot `resumen`. Quien llama ya tomó el candado exclusivo `cierre:` y comprobó que es el último cierre.
 */
export async function aplicarAjuste(
  m: EntityManager,
  bitacora: BitacoraService,
  cierre: CierreCaja,
  a: { ajusteCentavos: number; ajusteDesglose: Desglose | null; motivo: string; solicitadoPor: string; autorizoId: string },
): Promise<void> {
  const { cifras, motivo } = ajustarSaldo(cifrasDe(cierre), a.ajusteCentavos, a.motivo, a.ajusteDesglose);
  const ajusteDesglose = cifras.desglose?.ajuste ?? null;
  const ahora = new Date();
  await m.update(CierreCaja, { id: cierre.id }, {
    ajusteSaldoCentavos: cifras.ajusteSaldo, saldoAContinuarCentavos: cifras.saldoAContinuar, ajusteDesglose, motivoAjuste: motivo,
    ajusteSolicitadoPor: a.solicitadoPor, ajusteAutorizoPor: a.autorizoId, ajustadoEn: ahora, actualizadoEn: ahora, actualizadoPor: a.autorizoId,
  });
  await bitacora.registrar({
    entidad: 'cierre', entidadId: cierre.id, privadaId: cierre.privadaId, accion: 'ajustar_saldo',
    antes: { ajusteSaldo: cierre.ajusteSaldoCentavos, saldoAContinuar: cierre.saldoAContinuarCentavos, ...(cierre.ajusteDesglose ? { ajusteDesglose: cierre.ajusteDesglose } : {}) },
    despues: { ajusteSaldo: cifras.ajusteSaldo, saldoAContinuar: cifras.saldoAContinuar, ...(ajusteDesglose ? { ajusteDesglose } : {}) },
    motivo, usuarioId: a.solicitadoPor, autorizoId: a.autorizoId,
  });
}

/**
 * Rama `cierre_ajuste` de `SolicitudesService.aprobar()` (spec 011, D-T4, D-T5). `aprobar()` toma el candado exclusivo `cierre:` antes de
 * bloquear la solicitud (el candado va antes de cualquier bloqueo de fila). Solo el último cierre se ajusta: con un ajuste pendiente no
 * se puede cerrar el día siguiente, pero se vuelve a comprobar aquí. El efectivo también: pudo salir después de pedirlo, y entonces la solicitud sigue pendiente.
 */
export async function aplicarAjusteAprobado(m: EntityManager, bitacora: BitacoraService, sol: Solicitud, autorizoId: string, dia: { tz: string; hoy: Fecha }): Promise<void> {
  const cierre = await m.findOneBy(CierreCaja, { id: sol.cierreId as string, privadaId: sol.privadaId });
  if (!cierre) throw new ErrorApi(404, 'NO_ENCONTRADO', 'No se encontró lo que buscas.');
  const ultimo = await m.findOne(CierreCaja, { where: { privadaId: sol.privadaId }, order: { fecha: 'DESC' } });
  if (ultimo?.id !== cierre.id) throw new ErrorApi(409, 'NO_ES_ULTIMO_CIERRE', 'Solo se ajusta el último cierre.', { detalles: { ultimoCierreFecha: ultimo?.fecha ?? null } });
  const { cifras } = ajustarSaldo(cifrasDe(cierre), sol.montoCentavos as number, sol.motivo, sol.ajusteDesglose);
  await exigirEfectivoDelAjuste(m, dia, cierre, cifras.saldoAContinuar);
  await aplicarAjuste(m, bitacora, cierre, { ajusteCentavos: sol.montoCentavos as number, ajusteDesglose: sol.ajusteDesglose, motivo: sol.motivo, solicitadoPor: sol.solicitadaPor, autorizoId });
}
