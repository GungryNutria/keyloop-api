import { DENOMINACIONES, mismoDesglose, piezasDe, restarDesgloses, saldoDesglose, sumaDesglose, type Desglose } from './denominaciones';
import type { Centavos } from './dinero';
import { ErrorNegocio } from './errores';
import { esFecha, sumarDias, type Fecha } from './meses';
import { METODOS } from './metodos-pago';
import type { Metodo, MetodoCaja } from './tipos';

/**
 * Cierre de caja del día y privada (spec 011, R-2, D-1, D-2, D-3, D-4, D-5, D-8). Núcleo puro: todo en centavos enteros.
 * Errores de negocio: `ErrorNegocio` (422 por omisión; `DIA_CERRADO` y `CIERRE_FUERA_DE_ORDEN` son 409 en la capa HTTP).
 * Lo que captura el usuario (contado, retiro, ajuste) es `ErrorNegocio`; lo que sale de la base
 * (efectivo, gastos, arrastre, tickets y gastos del snapshot) es `RangeError` (500): un dato derivado inválido es un error de programación (D-13).
 */

export interface EntradaCierre {
  saldoInicial: Centavos;
  efectivoCobrado: Centavos;
  gastosEfectivo: Centavos;
  /** Spec 019: reembolsos en efectivo del día (salen de la caja); 0 o ausente si no hubo. */
  reembolsosEfectivo?: Centavos;
  contado: Centavos;
  retiroBanco: Centavos;
  /** Ajuste de saldo (D-6); 0 al cerrar. */
  ajusteSaldo?: Centavos;
  /** Obligatorias (Q5) desde 50 centavos de diferencia (spec 053, D8). */
  observaciones?: string | null;
  /** Spec 053: lo contado por billetes y monedas. Sin él no se cierra (`DESGLOSE_REQUERIDO`). */
  contadoDesglose?: Desglose | null;
  /** Spec 053: obligatorios si hay retiro. */
  retiroDesglose?: Desglose | null;
  retiroRecibe?: string | null;
}

/**
 * Spec 053 (D8): la moneda más chica es de 50¢, así que una diferencia menor no se puede contar: se guarda y se
 * muestra, pero no pide observaciones. También en `cierres_caja_observaciones_ck`.
 */
const DIFERENCIA_CON_OBSERVACIONES: Centavos = 50;

/** Spec 053: el corte por billetes y monedas. */
export interface DesgloseCierre {
  contado: Desglose;
  /** Nulo si no hubo retiro. */
  retiro: Desglose | null;
  /** Quien recibió el retiro para corte; nulo si no hubo. */
  retiroRecibe: string | null;
  /** Nulo si no hay ajuste. */
  ajuste: Desglose | null;
}

export interface CifrasCierre {
  saldoInicial: Centavos;
  efectivoCobrado: Centavos;
  gastosEfectivo: Centavos;
  /** Spec 019: solo aparece si el día tuvo reembolsos en efectivo (así un día sin reembolsos guarda las cifras de siempre). */
  reembolsosEfectivo?: Centavos;
  esperado: Centavos;
  contado: Centavos;
  diferencia: Centavos;
  retiroBanco: Centavos;
  saldoCalculado: Centavos;
  ajusteSaldo: Centavos;
  saldoAContinuar: Centavos;
  observaciones: string | null;
  /** Spec 053: solo falta en un cierre anterior, sin desglose. Decide la base del saldo. */
  desglose?: DesgloseCierre;
  /** Spec 057: lo que se corrigió después de cerrar, acumulado; solo si lo hay. Entra en el saldo a continuar. */
  correccion?: { centavos: Centavos; desglose: Desglose };
}

/** Un reembolso del día con su método (spec 019): solo el efectivo sale de la caja; la transferencia solo se lista. */
export interface ReembolsoConMetodo {
  metodo: string;
  montoCentavos: Centavos;
}

/** Suma de los reembolsos en efectivo del día (spec 019); las transferencias no cuentan. */
export function reembolsosEnEfectivo(reembolsos: readonly ReembolsoConMetodo[]): Centavos {
  return reembolsos.filter((r) => r.metodo === 'efectivo').reduce((s, r) => s + r.montoCentavos, 0);
}

/** Esperado en caja = saldo inicial + efectivo cobrado − gastos en efectivo − reembolsos en efectivo (spec 011 D-1, spec 019). */
const formulaEsperado = (saldoInicial: Centavos, efectivoCobrado: Centavos, gastosEfectivo: Centavos, reembolsosEfectivo: Centavos): Centavos =>
  saldoInicial + efectivoCobrado - gastosEfectivo - reembolsosEfectivo;

/**
 * El esperado de un día a partir de sus movimientos: una sola fórmula para la vista del día (`GET /cierres/dia`) y para el cierre
 * (`POST /cierres`), que compara contra lo que vio quien cierra. Devuelve también la suma de reembolsos en efectivo que restó.
 */
export function esperadoDelDia(e: {
  saldoInicial: Centavos;
  efectivoCobrado: Centavos;
  gastosEfectivo: Centavos;
  reembolsos: readonly ReembolsoConMetodo[];
}): { reembolsosEfectivo: Centavos; esperado: Centavos } {
  const reembolsosEfectivo = reembolsosEnEfectivo(e.reembolsos);
  return { reembolsosEfectivo, esperado: formulaEsperado(e.saldoInicial, e.efectivoCobrado, e.gastosEfectivo, reembolsosEfectivo) };
}

/**
 * Fórmulas del Excel (CIERRES CAJA): esperado = saldo inicial + efectivo − gastos (− reembolsos en efectivo, spec 019); diferencia = contado − esperado;
 * saldo a continuar = saldo calculado + ajuste. Saldo calculado = contado − retiro (spec 053, D5): el día siguiente arranca con lo que de verdad
 * quedó y la diferencia se registra una vez. Los cierres anteriores, sin desglose, quedaron con esperado − retiro (spec 011 D-1): se leen y se
 * ajustan con sus cifras guardadas, sin volver a calcularlas.
 */
export function calcularCierre(e: EntradaCierre): CifrasCierre & { desglose: DesgloseCierre } {
  derivadoEntero('saldoInicial', e.saldoInicial);
  derivadoNoNegativo('efectivoCobrado', e.efectivoCobrado);
  derivadoNoNegativo('gastosEfectivo', e.gastosEfectivo);
  const reembolsosEfectivo = e.reembolsosEfectivo ?? 0;
  derivadoNoNegativo('reembolsosEfectivo', reembolsosEfectivo);
  noNegativo('contado', e.contado);
  noNegativo('retiroBanco', e.retiroBanco);
  const ajusteSaldo = e.ajusteSaldo ?? 0;
  entero('ajusteSaldo', ajusteSaldo);
  const desglose = desgloseDelCierre(e);

  const esperado = formulaEsperado(e.saldoInicial, e.efectivoCobrado, e.gastosEfectivo, reembolsosEfectivo);
  const diferencia = e.contado - esperado;
  const saldoCalculado = e.contado - e.retiroBanco;
  const observaciones = textoONulo(e.observaciones);
  if (Math.abs(diferencia) >= DIFERENCIA_CON_OBSERVACIONES && observaciones === null) {
    throw new ErrorNegocio('OBSERVACIONES_REQUERIDAS', 'Escribe observaciones: el efectivo contado no coincide con el esperado.', { diferencia });
  }
  return {
    saldoInicial: e.saldoInicial,
    efectivoCobrado: e.efectivoCobrado,
    gastosEfectivo: e.gastosEfectivo,
    ...(reembolsosEfectivo > 0 ? { reembolsosEfectivo } : {}),
    esperado,
    contado: e.contado,
    diferencia,
    retiroBanco: e.retiroBanco,
    saldoCalculado,
    ajusteSaldo,
    saldoAContinuar: saldoCalculado + ajusteSaldo,
    observaciones,
    desglose,
  };
}

/** Valida el desglose capturado al cerrar (spec 053, R-1, R-2). */
function desgloseDelCierre(e: EntradaCierre): DesgloseCierre {
  // El mensaje es para una pestaña abierta desde antes de contar por denominación: es la única que no manda el desglose, y lo muestra tal cual.
  if (!e.contadoDesglose) throw desgloseRequerido('contadoDesglose', 'La caja ahora se cuenta por billetes y monedas. Recarga la página para cerrar el día.');
  const recibe = textoONulo(e.retiroRecibe);
  cuadra('contadoDesglose', e.contadoDesglose, e.contado);
  if (e.retiroBanco === 0) {
    if (e.retiroDesglose) cuadra('retiroDesglose', e.retiroDesglose, 0);
    if (recibe !== null) throw new ErrorNegocio('RETIRO_SIN_MONTO', 'Escribiste quién recibe el retiro, pero el retiro es de $0.');
    return { contado: e.contadoDesglose, retiro: null, retiroRecibe: null, ajuste: null };
  }
  if (!e.retiroDesglose) throw desgloseRequerido('retiroDesglose', 'Captura el retiro para corte por billetes y monedas.');
  cuadra('retiroDesglose', e.retiroDesglose, e.retiroBanco);
  const contado = e.contadoDesglose;
  const retiro = e.retiroDesglose;
  const denominaciones = DENOMINACIONES.filter((d) => piezasDe(retiro, d) > piezasDe(contado, d))
    .map((d) => ({ denominacionCentavos: d, contadas: piezasDe(contado, d), retiradas: piezasDe(retiro, d) }));
  if (denominaciones.length > 0) {
    throw new ErrorNegocio('RETIRO_MAYOR_QUE_CONTADO', 'El retiro para corte lleva más billetes o monedas de los que contaste.', {
      retiroBanco: e.retiroBanco, contado: e.contado, denominaciones,
    });
  }
  if (recibe === null) throw new ErrorNegocio('RETIRO_SIN_RECIBE', 'Escribe el nombre de quien recibe el retiro para corte.');
  return { contado, retiro, retiroRecibe: recibe, ajuste: null };
}

const desgloseRequerido = (campo: string, mensaje: string): ErrorNegocio => new ErrorNegocio('DESGLOSE_REQUERIDO', mensaje, { campo });

/** R-1: el total lo calcula la API; uno distinto se rechaza. */
function cuadra(campo: string, d: Desglose, declarado: Centavos): void {
  const suma = sumaDesglose(d);
  if (suma !== declarado) {
    throw new ErrorNegocio('DESGLOSE_NO_COINCIDE', 'La suma de billetes y monedas no coincide con el total.', { campo, desgloseCentavos: suma, declaradoCentavos: declarado });
  }
}

/**
 * Ajuste de saldo (D-6): fija el ajuste acumulado del cierre y recalcula el saldo a continuar; exige motivo y lo devuelve recortado
 * (D-13), para que quien lo guarde no repita la limpieza. Spec 053 (R-3): en un cierre con desglose el ajuste va por denominación (suma o
 * resta) y ninguna queda en negativo; en uno sin desglose va solo en pesos, como antes. La corrección (spec 057) se conserva y va aparte.
 */
export function ajustarSaldo(
  cifras: CifrasCierre, ajusteSaldo: Centavos, motivo: string | null | undefined, ajusteDesglose: Desglose | null = null,
): { cifras: CifrasCierre; motivo: string } {
  entero('ajusteSaldo', ajusteSaldo);
  const limpio = textoONulo(motivo);
  if (limpio === null) throw new ErrorNegocio('MOTIVO_REQUERIDO', 'Escribe el motivo del ajuste de saldo.');
  const desglose = desgloseAjustado(cifras.desglose, ajusteSaldo, ajusteDesglose, cifras.correccion?.desglose);
  return { cifras: { ...cifras, ajusteSaldo, saldoAContinuar: cifras.saldoCalculado + ajusteSaldo + (cifras.correccion?.centavos ?? 0), ...(desglose ? { desglose } : {}) }, motivo: limpio };
}

function desgloseAjustado(actual: DesgloseCierre | undefined, ajusteSaldo: Centavos, ajuste: Desglose | null, correccion: Desglose | undefined): DesgloseCierre | null {
  if (!actual) {
    if (ajuste) throw new ErrorNegocio('DESGLOSE_NO_APLICA', 'Este corte se cerró sin contar billetes y monedas: el ajuste va solo en pesos.', { campo: 'ajusteDesglose' });
    return null;
  }
  if (!ajuste) throw desgloseRequerido('ajusteDesglose', 'Captura el ajuste por billetes y monedas.');
  cuadra('ajusteDesglose', ajuste, ajusteSaldo);
  const saldo = saldoDesglose(actual.contado, actual.retiro, null, correccion);
  const denominaciones = DENOMINACIONES.filter((d) => piezasDe(saldo, d) + piezasDe(ajuste, d) < 0)
    .map((d) => ({ denominacionCentavos: d, enCaja: piezasDe(saldo, d), ajuste: piezasDe(ajuste, d) }));
  if (denominaciones.length > 0) throw new ErrorNegocio('AJUSTE_MAYOR_QUE_SALDO', 'El ajuste quita más billetes o monedas de los que quedaron en la caja.', { denominaciones });
  return { ...actual, ajuste: Object.keys(ajuste).length > 0 ? ajuste : null };
}

/** ¿El ajuste nuevo deja el cierre igual? Con desglose también cuentan las piezas: el mismo total en otros billetes sí es un cambio. */
export function mismoAjuste(antes: CifrasCierre, despues: CifrasCierre): boolean {
  return antes.ajusteSaldo === despues.ajusteSaldo && mismoDesglose(antes.desglose?.ajuste ?? {}, despues.desglose?.ajuste ?? {});
}

/** SCRUM-91: lo que metió (+) o quitó (−) un ajuste: el acumulado nuevo menos el que había. Las piezas, solo en un cierre con desglose. */
export function movimientoDelAjuste(antes: CifrasCierre, despues: CifrasCierre): { movimientoCentavos: Centavos; movimientoDesglose: Desglose | null } {
  return {
    movimientoCentavos: despues.ajusteSaldo - antes.ajusteSaldo,
    movimientoDesglose: despues.desglose ? restarDesgloses(despues.desglose.ajuste ?? {}, antes.desglose?.ajuste ?? {}) : null,
  };
}

/** D-3: el día a cerrar no es futuro, no está cerrado y va después del último cierre; sin cierres, no es anterior al día en que se configuró la caja (SCRUM-82). */
export function validarFechaCierre(fecha: Fecha, hoy: Fecha, ultimoCierre: Fecha | null, cajaDesde: Fecha | null = null): void {
  fechaValida('fecha', fecha);
  fechaValida('hoy', hoy);
  if (ultimoCierre !== null) fechaValida('ultimoCierre', ultimoCierre);
  if (fecha > hoy) throw new ErrorNegocio('FECHA_FUTURA', 'No se puede cerrar un día futuro.', { fecha, hoy });
  if (ultimoCierre === null && cajaDesde !== null && fecha < cajaDesde) {
    throw new ErrorNegocio('CIERRE_FUERA_DE_ORDEN', 'Ese día es anterior al día en que se configuró la caja: no se cierra.', { fecha, cajaDesde });
  }
  if (ultimoCierre === null || fecha > ultimoCierre) return;
  if (fecha === ultimoCierre) throw new ErrorNegocio('DIA_CERRADO', 'Ese día ya está cerrado.', { fecha });
  throw new ErrorNegocio('CIERRE_FUERA_DE_ORDEN', 'Los cierres van en orden: ya hay un cierre posterior a ese día.', { fecha, ultimoCierre });
}

export interface DiaSinCerrar {
  fecha: Fecha;
  efectivoCobrado: Centavos;
  gastosEfectivo: Centavos;
  /** Spec 019: reembolsos en efectivo de ese día; 0 o ausente si no hubo. */
  reembolsosEfectivo?: Centavos;
}

export interface DiaSinCerrarResumen {
  fecha: Fecha;
  efectivoCentavos: Centavos;
  gastosCentavos: Centavos;
  /** Spec 019: solo si ese día hubo reembolsos en efectivo. */
  reembolsosCentavos?: Centavos;
  /** efectivo − gastos − reembolsos en efectivo. */
  netoCentavos: Centavos;
}

export type OrigenSaldoInicial =
  /** Hay un cierre anterior: se arrastra su saldo a continuar más los netos de los días sin cerrar (D-2). */
  | { tipo: 'arrastre'; ultimoCierre: { fecha: Fecha; saldoAContinuar: Centavos }; diasSinCerrar: readonly DiaSinCerrar[] }
  /** SCRUM-82: sin cierre anterior, la caja inicial de Configuración (puede ser negativa) más los netos de los días sin cerrar desde `caja.fecha`, inclusive. */
  | { tipo: 'configuracion'; caja: { fecha: Fecha; saldoInicial: Centavos }; diasSinCerrar: readonly DiaSinCerrar[] };

export interface SaldoInicial {
  centavos: Centavos;
  /** `captura`: solo en cierres anteriores a SCRUM-82, cuando el primer cierre capturaba el saldo. */
  origen: 'captura' | 'arrastre' | 'configuracion';
  desdeCierre: Fecha | null;
  diasSinCerrar: DiaSinCerrarResumen[];
}

/**
 * D-2: saldo inicial(D) = saldo a continuar(último cierre) + Σ (efectivo − gastos − reembolsos en efectivo) de los días sin cerrar entre ambos.
 * Caso Excel: 1,354.63 + (6,000 − 2,200) = 5,154.63.
 */
export function saldoInicialDelDia(fecha: Fecha, origen: OrigenSaldoInicial): SaldoInicial {
  fechaValida('fecha', fecha);
  if (origen.tipo === 'configuracion') {
    // Como un corte virtual del día anterior a `caja.fecha`.
    const { centavos, diasSinCerrar } = arrastrar(fecha, { fecha: sumarDias(origen.caja.fecha, -1), saldoAContinuar: origen.caja.saldoInicial }, origen.diasSinCerrar);
    return { centavos, origen: 'configuracion', desdeCierre: null, diasSinCerrar };
  }
  return { ...arrastrar(fecha, origen.ultimoCierre, origen.diasSinCerrar), origen: 'arrastre', desdeCierre: origen.ultimoCierre.fecha };
}

function arrastrar(fecha: Fecha, ultimoCierre: { fecha: Fecha; saldoAContinuar: Centavos }, sinCerrar: readonly DiaSinCerrar[]): Pick<SaldoInicial, 'centavos' | 'diasSinCerrar'> {
  fechaValida('ultimoCierre', ultimoCierre.fecha);
  derivadoEntero('saldoAContinuar', ultimoCierre.saldoAContinuar);
  if (fecha <= ultimoCierre.fecha) throw new RangeError('fecha debe ser posterior al último cierre');
  const dias = [...sinCerrar].sort((a, b) => (a.fecha < b.fecha ? -1 : 1));
  const diasSinCerrar = dias.map((d, i): DiaSinCerrarResumen => {
    fechaValida('diasSinCerrar.fecha', d.fecha);
    if (d.fecha <= ultimoCierre.fecha || d.fecha >= fecha) throw new RangeError(`día sin cerrar fuera de rango: ${d.fecha}`);
    if (i > 0 && dias[i - 1].fecha === d.fecha) throw new RangeError(`día sin cerrar repetido: ${d.fecha}`);
    derivadoNoNegativo('diasSinCerrar.efectivoCobrado', d.efectivoCobrado);
    derivadoNoNegativo('diasSinCerrar.gastosEfectivo', d.gastosEfectivo);
    const reembolsos = d.reembolsosEfectivo ?? 0;
    derivadoNoNegativo('diasSinCerrar.reembolsosEfectivo', reembolsos);
    return {
      fecha: d.fecha, efectivoCentavos: d.efectivoCobrado, gastosCentavos: d.gastosEfectivo, ...(reembolsos > 0 ? { reembolsosCentavos: reembolsos } : {}),
      // Review PR #72 (N5): la misma fórmula que el esperado, con saldo inicial 0: el neto del día es lo que el día movió en la caja.
      netoCentavos: formulaEsperado(0, d.efectivoCobrado, d.gastosEfectivo, reembolsos),
    };
  });
  const centavos = diasSinCerrar.reduce((s, d) => s + d.netoCentavos, ultimoCierre.saldoAContinuar);
  return { centavos, diasSinCerrar };
}

export interface TicketDelCierre {
  id: string;
  folio: number | null;
  metodo: Metodo;
  /** Lo que entró ese día (spec 043): el total menos el saldo que venía de un ticket anulado; puede ser 0. */
  totalCentavos: Centavos;
}

export interface GastoDelCierre {
  id: string;
  folio: number;
  concepto: string;
  montoCentavos: Centavos;
}

/** Un reembolso del día: al aprobar una suspensión (spec 019) o la devolución de un ticket anulado (spec 043). Solo el efectivo sale de la caja. */
export interface ReembolsoDelCierre {
  id: string;
  metodo: 'efectivo' | 'transferencia';
  montoCentavos: Centavos;
  /** "Suspensión del TAG 10000001", "Suspensión de la casa NOR-A-101", "Anulación del ticket 120" o "Sobrante del ticket 120, al cobrar el 121". */
  concepto: string;
  ticketIds: string[];
}

/** Snapshot `resumen` congelado al cerrar (D-5). `version` permite leer snapshots viejos si la forma cambia. */
export interface ResumenCierreV1 {
  version: 1;
  fecha: Fecha;
  saldoInicial: SaldoInicial;
  cifras: CifrasCierre;
  /**
   * Spec 020 F2: `en_linea` solo aparece si el día tuvo pagos en línea (así un día sin ellos se guarda igual que antes, como los
   * reembolsos de la 019); léelo con `?? { tickets: 0, centavos: 0 }`.
   */
  porMetodo: Record<MetodoCaja, { tickets: number; centavos: Centavos }> & Partial<Record<'en_linea', { tickets: number; centavos: Centavos }>>;
  tickets: TicketDelCierre[];
  gastos: GastoDelCierre[];
}

/** Spec 019: la v1 más los reembolsos del día. Solo se escribe si el día tuvo reembolsos; un día sin ellos sigue siendo v1. */
export interface ResumenCierreV2 extends Omit<ResumenCierreV1, 'version'> {
  version: 2;
  reembolsos: ReembolsoDelCierre[];
}

export type ResumenCierre = ResumenCierreV1 | ResumenCierreV2;

export const VERSION_RESUMEN = 1;
export const VERSION_RESUMEN_REEMBOLSOS = 2;

/** Los reembolsos de un snapshot de cualquier versión (la v1 no tiene). */
export function reembolsosDelResumen(r: ResumenCierre): ReembolsoDelCierre[] {
  return r.version === VERSION_RESUMEN_REEMBOLSOS ? r.reembolsos : [];
}

/**
 * Arma el snapshot y comprueba que cuadra con las cifras: efectivo = Σ tickets en efectivo, gastos = Σ gastos y reembolsos en
 * efectivo = Σ reembolsos en efectivo. Con reembolsos es v2; sin ellos, v1.
 */
export function construirResumen(entrada: {
  fecha: Fecha;
  saldoInicial: SaldoInicial;
  cifras: CifrasCierre;
  tickets: readonly TicketDelCierre[];
  gastos: readonly GastoDelCierre[];
  reembolsos?: readonly ReembolsoDelCierre[];
}): ResumenCierre {
  const { fecha, saldoInicial, cifras } = entrada;
  fechaValida('fecha', fecha);
  if (saldoInicial.centavos !== cifras.saldoInicial) throw new RangeError('el saldo inicial no coincide con las cifras');
  const porMetodo = Object.fromEntries(METODOS.map((m) => [m, { tickets: 0, centavos: 0 }])) as Record<Metodo, { tickets: number; centavos: Centavos }>;
  for (const t of entrada.tickets) {
    if (!METODOS.includes(t.metodo)) throw new RangeError(`método desconocido: ${t.metodo}`);
    derivadoNoNegativo('tickets.totalCentavos', t.totalCentavos);
    if (t.totalCentavos > 0) porMetodo[t.metodo].tickets += 1; // spec 043: uno cubierto por completo con saldo no cobró nada con ese método
    porMetodo[t.metodo].centavos += t.totalCentavos;
  }
  const { en_linea: enLinea, ...deCaja } = porMetodo;
  const desglose: ResumenCierreV1['porMetodo'] = enLinea.tickets > 0 ? porMetodo : deCaja;
  if (porMetodo.efectivo.centavos !== cifras.efectivoCobrado) throw new RangeError('el efectivo cobrado no coincide con los tickets en efectivo');
  let gastos = 0;
  for (const g of entrada.gastos) {
    derivadoNoNegativo('gastos.montoCentavos', g.montoCentavos);
    gastos += g.montoCentavos;
  }
  if (gastos !== cifras.gastosEfectivo) throw new RangeError('los gastos en efectivo no coinciden con los gastos');
  const reembolsos = entrada.reembolsos ?? [];
  let reembolsosEfectivo = 0;
  for (const x of reembolsos) {
    if (x.metodo !== 'efectivo' && x.metodo !== 'transferencia') throw new RangeError(`método de reembolso desconocido: ${String(x.metodo)}`);
    derivadoNoNegativo('reembolsos.montoCentavos', x.montoCentavos);
    if (x.metodo === 'efectivo') reembolsosEfectivo += x.montoCentavos;
  }
  if (reembolsosEfectivo !== (cifras.reembolsosEfectivo ?? 0)) throw new RangeError('los reembolsos en efectivo no coinciden con los reembolsos');
  const base = {
    fecha,
    saldoInicial,
    cifras,
    porMetodo: desglose,
    tickets: entrada.tickets.map((t) => ({ id: t.id, folio: t.folio, metodo: t.metodo, totalCentavos: t.totalCentavos })),
    gastos: entrada.gastos.map((g) => ({ ...g })),
  };
  if (reembolsos.length === 0) return { version: VERSION_RESUMEN, ...base };
  return { version: VERSION_RESUMEN_REEMBOLSOS, ...base, reembolsos: reembolsos.map((x) => ({ ...x, ticketIds: [...x.ticketIds] })) };
}

/**
 * Movimientos posteriores al cierre (D-5, D-12, R-7): lo que cambió en la caja del día después de congelar el snapshot. No cambian el
 * cierre: se muestran como delta y se corrigen con un ajuste (Q3).
 * - `ticket_anulado`: un ticket del snapshot que se anuló después; resta si fue en efectivo. Desde la spec 043 solo los que no conservan su
 *   cobro (anulados de antes y pagos en línea): en los demás el día cerrado no cambia y la devolución sale el día en que se entrega.
 * - `ticket_cobrado`: un ticket vigente del día que no está en el snapshot (cobrado después del cierre); suma si fue en efectivo.
 * - `gasto_cancelado`: un gasto del snapshot que se canceló después; suma (todo gasto es en efectivo).
 */
export type TipoMovimientoPosterior = 'ticket_anulado' | 'ticket_cobrado' | 'gasto_cancelado';

export interface MovimientoPosteriorEntrada {
  tipo: TipoMovimientoPosterior;
  folio: number | null;
  /** Método del ticket; nulo en `gasto_cancelado`. */
  metodo: Metodo | null;
  montoCentavos: Centavos;
  /** Instante del movimiento (ISO 8601 en UTC), para ordenarlos. */
  en: string;
}

export interface DeltaPosterior<T extends MovimientoPosteriorEntrada> {
  /** En orden cronológico, cada uno con su efecto en la caja (con signo). */
  movimientos: (T & { efectoCentavos: Centavos })[];
  efectoCentavos: Centavos;
  /** Lo que sería el saldo a continuar con estos movimientos: saldo calculado + efecto (un ajuste anterior no se suma dos veces). */
  saldoConMovimientosCentavos: Centavos;
}

export function deltaPosterior<T extends MovimientoPosteriorEntrada>(saldoCalculado: Centavos, entradas: readonly T[]): DeltaPosterior<T> {
  derivadoEntero('saldoCalculado', saldoCalculado);
  const movimientos = [...entradas]
    .sort((a, b) => (a.en < b.en ? -1 : a.en > b.en ? 1 : (a.folio ?? 0) - (b.folio ?? 0)))
    .map((x) => ({ ...x, efectoCentavos: efectoEnCaja(x) }));
  const efectoCentavos = movimientos.reduce((s, x) => s + x.efectoCentavos, 0);
  return { movimientos, efectoCentavos, saldoConMovimientosCentavos: saldoCalculado + efectoCentavos };
}

function efectoEnCaja(x: MovimientoPosteriorEntrada): Centavos {
  derivadoNoNegativo('movimientos.montoCentavos', x.montoCentavos);
  if (x.tipo === 'gasto_cancelado') return x.montoCentavos;
  if (x.metodo === null || !METODOS.includes(x.metodo)) throw new RangeError(`método desconocido: ${String(x.metodo)}`);
  if (x.metodo !== 'efectivo') return 0;
  if (x.tipo === 'ticket_anulado') return -x.montoCentavos;
  if (x.tipo === 'ticket_cobrado') return x.montoCentavos;
  throw new RangeError(`movimiento desconocido: ${String(x.tipo)}`);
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

/** Datos que salen de la base (D-13): si no son centavos enteros es un error de programación (500), no del usuario. */
function derivadoEntero(campo: string, x: number): void {
  if (!Number.isSafeInteger(x)) throw new RangeError(`${campo} no es un entero de centavos: ${x}`);
}

function derivadoNoNegativo(campo: string, x: number): void {
  derivadoEntero(campo, x);
  if (x < 0) throw new RangeError(`${campo} negativo: ${x}`);
}

function fechaValida(campo: string, x: string): void {
  if (!esFecha(x)) throw new RangeError(`${campo} inválida: ${x}`);
}
