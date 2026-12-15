import type { Centavos } from './dinero';
import { ErrorNegocio } from './errores';
import { esFecha, type Fecha } from './meses';
import { METODOS } from './metodos-pago';
import type { Metodo } from './tipos';

/**
 * Cierre de caja del día y privada (spec 011, R-2, D-1, D-2, D-3, D-4, D-5, D-8). Núcleo puro: todo en centavos enteros.
 * Errores de negocio: `ErrorNegocio` (422 por omisión; `DIA_CERRADO` y `CIERRE_FUERA_DE_ORDEN` son 409 en la capa HTTP).
 */

export interface EntradaCierre {
  saldoInicial: Centavos;
  efectivoCobrado: Centavos;
  gastosEfectivo: Centavos;
  contado: Centavos;
  retiroBanco: Centavos;
  /** Ajuste de saldo (D-6); 0 al cerrar. */
  ajusteSaldo?: Centavos;
  /** Obligatorias si la diferencia ≠ 0 (Q5). */
  observaciones?: string | null;
}

export interface CifrasCierre {
  saldoInicial: Centavos;
  efectivoCobrado: Centavos;
  gastosEfectivo: Centavos;
  esperado: Centavos;
  contado: Centavos;
  diferencia: Centavos;
  retiroBanco: Centavos;
  saldoCalculado: Centavos;
  ajusteSaldo: Centavos;
  saldoAContinuar: Centavos;
  observaciones: string | null;
}

/**
 * Fórmulas del Excel (CIERRES CAJA): esperado = saldo inicial + efectivo − gastos; diferencia = contado − esperado;
 * saldo calculado = esperado − retiro (D-1, F11 = B9−B11, reemplaza contado − retiro de R-2); saldo a continuar = saldo calculado + ajuste.
 */
export function calcularCierre(e: EntradaCierre): CifrasCierre {
  entero('saldoInicial', e.saldoInicial);
  noNegativo('efectivoCobrado', e.efectivoCobrado);
  noNegativo('gastosEfectivo', e.gastosEfectivo);
  noNegativo('contado', e.contado);
  noNegativo('retiroBanco', e.retiroBanco);
  const ajusteSaldo = e.ajusteSaldo ?? 0;
  entero('ajusteSaldo', ajusteSaldo);
  if (e.retiroBanco > e.contado) {
    throw new ErrorNegocio('RETIRO_MAYOR_QUE_CONTADO', 'El retiro al banco no puede ser mayor que el efectivo contado.', {
      retiroBanco: e.retiroBanco,
      contado: e.contado,
    });
  }

  const esperado = e.saldoInicial + e.efectivoCobrado - e.gastosEfectivo;
  const diferencia = e.contado - esperado;
  const saldoCalculado = esperado - e.retiroBanco;
  const observaciones = textoONulo(e.observaciones);
  if (diferencia !== 0 && observaciones === null) {
    throw new ErrorNegocio('OBSERVACIONES_REQUERIDAS', 'Escribe observaciones: el efectivo contado no coincide con el esperado.', { diferencia });
  }
  return {
    saldoInicial: e.saldoInicial,
    efectivoCobrado: e.efectivoCobrado,
    gastosEfectivo: e.gastosEfectivo,
    esperado,
    contado: e.contado,
    diferencia,
    retiroBanco: e.retiroBanco,
    saldoCalculado,
    ajusteSaldo,
    saldoAContinuar: saldoCalculado + ajusteSaldo,
    observaciones,
  };
}

/** Ajuste de saldo (D-6): fija el ajuste acumulado del cierre y recalcula el saldo a continuar; exige motivo. */
export function ajustarSaldo(cifras: CifrasCierre, ajusteSaldo: Centavos, motivo: string | null | undefined): CifrasCierre {
  entero('ajusteSaldo', ajusteSaldo);
  if (textoONulo(motivo) === null) throw new ErrorNegocio('MOTIVO_REQUERIDO', 'Escribe el motivo del ajuste de saldo.');
  return { ...cifras, ajusteSaldo, saldoAContinuar: cifras.saldoCalculado + ajusteSaldo };
}

/** D-3: el día a cerrar no es futuro, no está cerrado y va después del último cierre. */
export function validarFechaCierre(fecha: Fecha, hoy: Fecha, ultimoCierre: Fecha | null): void {
  fechaValida('fecha', fecha);
  fechaValida('hoy', hoy);
  if (ultimoCierre !== null) fechaValida('ultimoCierre', ultimoCierre);
  if (fecha > hoy) throw new ErrorNegocio('FECHA_FUTURA', 'No se puede cerrar un día futuro.', { fecha, hoy });
  if (ultimoCierre === null || fecha > ultimoCierre) return;
  if (fecha === ultimoCierre) throw new ErrorNegocio('DIA_CERRADO', 'Ese día ya está cerrado.', { fecha });
  throw new ErrorNegocio('CIERRE_FUERA_DE_ORDEN', 'Los cierres van en orden: ya hay un cierre posterior a ese día.', { fecha, ultimoCierre });
}

export interface DiaSinCerrar {
  fecha: Fecha;
  efectivoCobrado: Centavos;
  gastosEfectivo: Centavos;
}

export interface DiaSinCerrarResumen {
  fecha: Fecha;
  efectivoCentavos: Centavos;
  gastosCentavos: Centavos;
  netoCentavos: Centavos;
}

export type OrigenSaldoInicial =
  /** Primer cierre de la privada: lo captura el administrador una sola vez (R-3). */
  | { tipo: 'captura'; saldoInicial: Centavos }
  /** Hay un cierre anterior: se arrastra su saldo a continuar más los netos de los días sin cerrar (D-2). */
  | { tipo: 'arrastre'; ultimoCierre: { fecha: Fecha; saldoAContinuar: Centavos }; diasSinCerrar: readonly DiaSinCerrar[] };

export interface SaldoInicial {
  centavos: Centavos;
  origen: 'captura' | 'arrastre';
  desdeCierre: Fecha | null;
  diasSinCerrar: DiaSinCerrarResumen[];
}

/**
 * D-2: saldo inicial(D) = saldo a continuar(último cierre) + Σ (efectivo − gastos) de los días sin cerrar entre ambos.
 * Caso Excel: 1,354.63 + (6,000 − 2,200) = 5,154.63.
 */
export function saldoInicialDelDia(fecha: Fecha, origen: OrigenSaldoInicial): SaldoInicial {
  fechaValida('fecha', fecha);
  if (origen.tipo === 'captura') {
    noNegativo('saldoInicial', origen.saldoInicial);
    return { centavos: origen.saldoInicial, origen: 'captura', desdeCierre: null, diasSinCerrar: [] };
  }
  const { ultimoCierre } = origen;
  fechaValida('ultimoCierre', ultimoCierre.fecha);
  entero('saldoAContinuar', ultimoCierre.saldoAContinuar);
  if (fecha <= ultimoCierre.fecha) throw new RangeError('fecha debe ser posterior al último cierre');
  const dias = [...origen.diasSinCerrar].sort((a, b) => (a.fecha < b.fecha ? -1 : 1));
  const diasSinCerrar = dias.map((d, i): DiaSinCerrarResumen => {
    fechaValida('diasSinCerrar.fecha', d.fecha);
    if (d.fecha <= ultimoCierre.fecha || d.fecha >= fecha) throw new RangeError(`día sin cerrar fuera de rango: ${d.fecha}`);
    if (i > 0 && dias[i - 1].fecha === d.fecha) throw new RangeError(`día sin cerrar repetido: ${d.fecha}`);
    noNegativo('diasSinCerrar.efectivoCobrado', d.efectivoCobrado);
    noNegativo('diasSinCerrar.gastosEfectivo', d.gastosEfectivo);
    return { fecha: d.fecha, efectivoCentavos: d.efectivoCobrado, gastosCentavos: d.gastosEfectivo, netoCentavos: d.efectivoCobrado - d.gastosEfectivo };
  });
  const centavos = diasSinCerrar.reduce((s, d) => s + d.netoCentavos, ultimoCierre.saldoAContinuar);
  return { centavos, origen: 'arrastre', desdeCierre: ultimoCierre.fecha, diasSinCerrar };
}

export interface TicketDelCierre {
  id: string;
  folio: number | null;
  metodo: Metodo;
  totalCentavos: Centavos;
}

export interface GastoDelCierre {
  id: string;
  folio: number;
  concepto: string;
  montoCentavos: Centavos;
}

/** Snapshot `resumen` congelado al cerrar (D-5). `version` permite leer snapshots viejos si la forma cambia. */
export interface ResumenCierreV1 {
  version: 1;
  fecha: Fecha;
  saldoInicial: SaldoInicial;
  cifras: CifrasCierre;
  porMetodo: Record<Metodo, { tickets: number; centavos: Centavos }>;
  tickets: TicketDelCierre[];
  gastos: GastoDelCierre[];
}

export const VERSION_RESUMEN = 1;

/** Arma el snapshot y comprueba que cuadra con las cifras: efectivo = Σ tickets en efectivo y gastos = Σ gastos. */
export function construirResumen(entrada: {
  fecha: Fecha;
  saldoInicial: SaldoInicial;
  cifras: CifrasCierre;
  tickets: readonly TicketDelCierre[];
  gastos: readonly GastoDelCierre[];
}): ResumenCierreV1 {
  const { fecha, saldoInicial, cifras } = entrada;
  fechaValida('fecha', fecha);
  if (saldoInicial.centavos !== cifras.saldoInicial) throw new RangeError('el saldo inicial no coincide con las cifras');
  const porMetodo = Object.fromEntries(METODOS.map((m) => [m, { tickets: 0, centavos: 0 }])) as ResumenCierreV1['porMetodo'];
  for (const t of entrada.tickets) {
    if (!METODOS.includes(t.metodo)) throw new RangeError(`método desconocido: ${t.metodo}`);
    noNegativo('tickets.totalCentavos', t.totalCentavos);
    porMetodo[t.metodo].tickets += 1;
    porMetodo[t.metodo].centavos += t.totalCentavos;
  }
  if (porMetodo.efectivo.centavos !== cifras.efectivoCobrado) throw new RangeError('el efectivo cobrado no coincide con los tickets en efectivo');
  let gastos = 0;
  for (const g of entrada.gastos) {
    noNegativo('gastos.montoCentavos', g.montoCentavos);
    gastos += g.montoCentavos;
  }
  if (gastos !== cifras.gastosEfectivo) throw new RangeError('los gastos en efectivo no coinciden con los gastos');
  return {
    version: VERSION_RESUMEN,
    fecha,
    saldoInicial,
    cifras,
    porMetodo,
    tickets: entrada.tickets.map((t) => ({ ...t })),
    gastos: entrada.gastos.map((g) => ({ ...g })),
  };
}

function textoONulo(x: string | null | undefined): string | null {
  const t = (x ?? '').trim();
  return t === '' ? null : t;
}

function entero(campo: string, x: number): void {
  if (!Number.isSafeInteger(x)) throw new ErrorNegocio('MONTO_INVALIDO', 'Los montos van en centavos enteros.', { campo });
}

function noNegativo(campo: string, x: number): void {
  entero(campo, x);
  if (x < 0) throw new ErrorNegocio('MONTO_INVALIDO', 'Los montos no pueden ser negativos.', { campo });
}

function fechaValida(campo: string, x: string): void {
  if (!esFecha(x)) throw new RangeError(`${campo} inválida: ${x}`);
}
