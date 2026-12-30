import type { ModalidadCobro } from './casa';
import type { Centavos } from './dinero';
import type { HistorialPagos } from './historial-pagos';
import { diasEntre, diferenciaMeses, esFecha, type Fecha, inicioPeriodo, type Mes, normalizarMes, periodoDe, rangoMeses, sumarMeses } from './meses';
import { METODOS } from './metodos-pago';
import { aplicaConMetodo, MESES_ANUALIDAD } from './promos';
import { dividirRedondeando, enteroNoNegativo, formaDePago, porcentajeDecimas } from './reporte-cierre';
import type { EstadoAdmin, Metodo, MetodoCaja } from './tipos';

/**
 * Proyección de ingresos de residentes (spec 014). Núcleo puro: port del modelo VBA `Module4` (`R9_ProjectionRun`) del
 * Excel R9 (D-0) con las desviaciones de la SPEC encima: cohorte y estado exactos al inicio de M (D-1), winsorización de
 * atípicos (D-4), p inicial por grupo (Q2), exposición medida solo al origen (D-6), e_1 = 0.5 con menos de 3 orígenes
 * (Q3), reparto de Z (R-5, Q4) y estimado/rango (D-16). Los meses se manejan como índices enteros; el dinero sale en
 * centavos y los porcentajes en décimas (994 = 99.4 %). Las probabilidades de grupo y el error de backtest se calculan
 * aquí desde el historial: así el cálculo y su calibración no pueden divergir.
 */

/**
 * 2 desde la spec 024: la anualidad vale amc tarifas (11 con el mes de regalo, 12 sin él), sin la proporción de tarjeta de la D-3.
 * 3 desde la spec 025 (T-4): la anualidad en línea siempre cobra 12, así que vale amc + (12 − amc)·pAnualEnLinea; con p = 0 es la 2.
 * 4 desde SCRUM-62: p es la parte de las anualidades pagadas con un método que el mes de regalo vigente no acepta (en línea incluido):
 * amc + (12 − amc)·pAnualSinPromo. Si la promo acepta los tres métodos de caja, o sin promo, es la 3.
 */
export const VERSION_MODELO = 4;

/** Probabilidad de pago inicial por grupo, sin historial (Q2). */
export const P_INICIAL = { al_corriente: 0.94, atraso: 0.7 } as const;
/** Error del primer horizonte mientras haya menos de `MIN_ORIGENES` orígenes de backtest (Q3). */
export const E1_SIN_BACKTEST = 0.5;
export const MIN_ORIGENES = 3;

/** Pagos mayores a esto son atípicos (umbral del Excel) y entran al patrón winsorizados a `MESES_WINSOR` (D-4). */
const UMBRAL_ATIPICO = 24;
const MESES_WINSOR = 12;
/** Patrón: últimos 6 pagos (Excel). */
const PAGOS_PATRON = 6;
/** Ventana de intentos y éxitos para p_i y número máximo de orígenes del backtest (D-5, Excel). */
const VENTANA = 12;
const HORIZONTES = [1, 2, 3] as const;

export type GrupoCohorte = 'al_corriente' | 'atraso';
export type MotivoExclusion = 'sacado' | 'cancelado' | 'pendiente_activar' | 'sin_cobro' | 'sin_pago' | 'atraso_2_o_mas' | 'suspendido';
/** El reparto no lleva `en_linea`: en la mezcla cuenta como tarjeta (spec 020 F2). */
export type MetodoReparto = MetodoCaja | 'sin_metodo';
export type FuenteMezcla = 'ytd' | 'anio_anterior' | 'sin_historial';
export type EtiquetaConfianza = 'alta' | 'media' | 'baja';

// Serie TAG × periodo: tipos de la spec 015 (dueña); se reexportan para quien ya los importa de aquí.
export type { HistorialPagos, OrigenPago, PagoPeriodo } from './historial-pagos';

/** Una fila de la proyección: el TAG en `por_tag` o la casa en `por_unidad` (D-8). */
export interface FilaProyeccion {
  id: string;
  /** `pagado_hasta` al inicio del periodo M (D-1); null si nunca pagó. */
  pagadoInicio: Mes | null;
  estadoAdmin: EstadoAdmin;
  sinCobro: boolean;
  /** Spec 019: suspendido al inicio de M (TAG, o la casa en `por_unidad`); se excluye. Ausente = no suspendido. */
  suspendido?: boolean;
}

export type MontosPorMetodo = Partial<Record<Metodo, Centavos>>;

export interface EntradaProyeccion {
  /** Fecha local de la privada en que se corre (R-10: la zona horaria la resuelve quien llama). */
  fechaCorrida: Fecha;
  diaInicio: number;
  modalidad: ModalidadCobro;
  /** `mensual_residente` en `por_tag`, `mensual_unidad` en `por_unidad` (D-3, D-8). */
  tarifaMensual: Centavos;
  /**
   * Métodos de caja con los que el mes de regalo aplica a la fecha de la corrida (`metodosVigentes`, specs 024 y 033); vacío si está
   * apagado o fuera de fechas. Con alguno, la anualidad cobra 11 meses si se paga con uno de ellos y 12 si no; vacío, siempre 12.
   */
  metodosMesRegalo: readonly MetodoCaja[];
  /**
   * Anualidades (renglones `anual`) cobradas a residentes por método, en la ventana que elige quien llama. De ellas sale la parte que no
   * lleva el mes de regalo (SCRUM-62). Sin anualidades es 0: con la promo vigente se suponen todas a 11, lo que nunca infla lo proyectado.
   */
  anualidades: Partial<Record<Metodo, number>>;
  /** Una fila por TAG (o casa); un id repetido es RangeError (la regla de la primera fila es de la importación, 015). */
  filas: readonly FilaProyeccion[];
  /**
   * Serie de pagos de servicio, incluidos los del periodo M en curso (patrón, p_i y backtest: D-4, D-5, D-6). En `por_tag`
   * es `pagosPorPeriodo` (015: `mensual`/`anual` por TAG). En `por_unidad` NO: esa serie excluye `cuota_unidad` (D-6 de
   * la 015), así que quien llama lee aparte la serie por casa (`cuota_unidad` por `unidad_id`, D-8 y D-27) y pone el id de
   * la casa en `tagId`, igual que en `filas`.
   */
  historial: HistorialPagos;
  /** Y del periodo M: cobrado en caja en su ventana, sin IVA y neto de descuento (D-2, Q7). */
  yCentavos: Centavos;
  /** Cobrado por método en el año calendario de la corrida (hasta la fecha) y en el anterior (R-5, Q4). */
  mezcla: { ytd: MontosPorMetodo; anioAnterior: MontosPorMetodo };
}

export interface SegmentoReparto {
  metodo: MetodoReparto;
  porcentajeDecimas: number;
  centavos: Centavos;
}

export interface MesProyectado {
  mes: Mes;
  horizonte: 1 | 2 | 3;
  xCentavos: Centavos;
  /** Solo en M; en M+1 y M+2 es null ("—", D-2). */
  yCentavos: Centavos | null;
  zCentavos: Centavos;
  probableCentavos: Centavos;
  /**
   * Y + probable (D-16). NO se topa en X (D-21): Y es caja real y puede traer pagos de más (p. ej. 3 meses de golpe);
   * el invariante es probable ≤ Z ≤ X.
   */
  estimadoCentavos: Centavos;
  rangoMinCentavos: Centavos;
  /** Y + min(Z, probable·(1+ε_h)): rango_max − Y ≤ Z, pero el total puede superar X (D-21). */
  rangoMaxCentavos: Centavos;
  /** Error efectivo del horizonte, max(e_h, e_1·√h), en décimas. */
  errorDecimas: number;
  confianzaDecimas: number;
  etiqueta: EtiquetaConfianza;
  reparto: SegmentoReparto[];
}

export interface ResultadoProyeccion {
  version: number;
  mes: Mes;
  meses: MesProyectado[];
  mezcla: { fuente: FuenteMezcla; porcentajes: { metodo: MetodoReparto; porcentajeDecimas: number }[] };
  conteos: {
    alCorriente: number;
    atraso: number;
    outliers: number;
    porcentajeAlCorrienteDecimas: number;
    porcentajeAtrasoDecimas: number;
    porcentajeOutliersDecimas: number;
    excluidos: Record<MotivoExclusion, number>;
  };
  parametros: {
    pGrupoDecimas: Record<GrupoCohorte, number>;
    /** WAPE del backtest por horizonte (null si no hubo pruebas). */
    wapeDecimas: (number | null)[];
    origenes: number;
    avanceDecimas: number;
    exposicionDecimas: number;
    arranque: Mes | null;
    /** Meses que cobra la anualidad con un método que acepta el mes de regalo: 11 con la promo vigente, 12 sin ella (spec 024). */
    anualidadMesesCobrados: number;
    /** Métodos con los que el mes de regalo aplica a la fecha de la corrida; vacío si no está vigente (modelo 4). */
    metodosMesRegalo: readonly MetodoCaja[];
    /** Spec 025: proporción de anualidades pagadas en línea, en décimas (informativa desde el modelo 4). */
    pAnualEnLineaDecimas: number;
    /** SCRUM-62 (modelo 4): proporción de anualidades pagadas con un método sin mes de regalo, en línea incluido, en décimas. */
    pAnualSinPromoDecimas: number;
    /** La muestra de la que salen las dos proporciones. */
    anualidades: { enLinea: number; sinPromo: number; total: number };
  };
}

// --- redondeo (el de la 012, core/reporte-cierre.ts, D-15) ---

/** Fracción [0, 1] (o monto ≥ 0) a entero con la mitad hacia arriba. */
function redondear(x: number): number {
  return Math.round(x);
}

function decimas(fraccion: number): number {
  return redondear(fraccion * 1000);
}

// --- cohorte (D-1, D-10, Q1) ---

/**
 * Grupo de la fila al inicio de M, o el motivo por el que se excluye. Equivale a `estado_cobranza` de 6 argumentos
 * evaluado en `inicioPeriodo(M, D)` sobre `pagadoInicio`: al corriente si cubre M−1 o más; 1 periodo de atraso si
 * cubre M−2 (Q1). No depende de hoy: quien debe M a mitad del periodo sigue en la cohorte (D-17).
 */
export function clasificarCohorte(fila: Pick<FilaProyeccion, 'pagadoInicio' | 'estadoAdmin' | 'sinCobro' | 'suspendido'>, mes: Mes): GrupoCohorte | MotivoExclusion {
  if (fila.estadoAdmin !== 'activo') return fila.estadoAdmin;
  if (fila.suspendido) return 'suspendido';
  if (fila.sinCobro) return 'sin_cobro';
  if (fila.pagadoInicio === null) return 'sin_pago';
  const atraso = diferenciaMeses(normalizarMes(fila.pagadoInicio), mes) - 1;
  if (atraso <= 0) return 'al_corriente';
  return atraso === 1 ? 'atraso' : 'atraso_2_o_mas';
}

// --- mezcla y reparto (R-5, Q4) ---

interface Mezcla {
  fuente: FuenteMezcla;
  efectivo: number;
  tarjeta: number;
  /** Total de la mezcla usada; 0 en `sin_historial`. */
  total: number;
}

function elegirMezcla(mezcla: EntradaProyeccion['mezcla']): Mezcla {
  const ytd = formaDePago(mezcla.ytd).granTotalCentavos;
  const anterior = formaDePago(mezcla.anioAnterior).granTotalCentavos;
  const [fuente, m, total]: [FuenteMezcla, MontosPorMetodo, number] =
    ytd > 0 ? ['ytd', mezcla.ytd, ytd] : anterior > 0 ? ['anio_anterior', mezcla.anioAnterior, anterior] : ['sin_historial', {}, 0];
  // Spec 020 F2: el pago en línea es con tarjeta; sin sumarlo aquí caería en el residuo de la transferencia.
  return { fuente, efectivo: m.efectivo ?? 0, tarjeta: (m.tarjeta ?? 0) + (m.en_linea ?? 0), total };
}

/**
 * Reparto de `monto`: transferencia 50 % fijo y el otro 50 % según la mezcla (R-5); sin mezcla, 50 % "sin método"
 * (Q4). Efectivo y tarjeta se redondean y la transferencia (o "sin método") absorbe el residuo: la suma es exacta.
 */
function repartir(monto: Centavos, mz: Mezcla): SegmentoReparto[] {
  if (mz.total === 0) {
    const transferencia = dividirRedondeando(BigInt(monto), 2n);
    return [
      { metodo: 'efectivo', porcentajeDecimas: 0, centavos: 0 },
      { metodo: 'tarjeta', porcentajeDecimas: 0, centavos: 0 },
      { metodo: 'transferencia', porcentajeDecimas: 500, centavos: transferencia },
      { metodo: 'sin_metodo', porcentajeDecimas: 500, centavos: monto - transferencia },
    ];
  }
  const t = BigInt(mz.total);
  const parte = (x: number, escala: number): number => dividirRedondeando(BigInt(x) * BigInt(escala), 2n * t);
  const ef = parte(mz.efectivo, monto);
  const ta = parte(mz.tarjeta, monto);
  const efPct = porcentajeDecimas(mz.efectivo, 2 * mz.total);
  const taPct = porcentajeDecimas(mz.tarjeta, 2 * mz.total);
  return [
    { metodo: 'efectivo', porcentajeDecimas: efPct, centavos: ef },
    { metodo: 'tarjeta', porcentajeDecimas: taPct, centavos: ta },
    { metodo: 'transferencia', porcentajeDecimas: 1000 - efPct - taPct, centavos: monto - ef - ta },
    { metodo: 'sin_metodo', porcentajeDecimas: 0, centavos: 0 },
  ];
}

/** Reparto de un monto con la mezcla de la regla R-5/Q4 (lo usa la proyección para Z; expuesto para la API y el PDF). */
export function repartoPorMetodo(monto: Centavos, mezcla: EntradaProyeccion['mezcla']): { fuente: FuenteMezcla; segmentos: SegmentoReparto[] } {
  enteroNoNegativo('monto', monto);
  const mz = elegirMezcla(mezcla);
  return { fuente: mz.fuente, segmentos: repartir(monto, mz) };
}

export function etiquetaConfianza(confianzaDecimas: number): EtiquetaConfianza {
  return confianzaDecimas >= 700 ? 'alta' : confianzaDecimas >= 400 ? 'media' : 'baja';
}

// --- estados de cobertura del Excel (PR_AddState, PR_Allocate, PR_Payment, PR_Due, PR_Advance) ---

/**
 * Distribución del primer periodo sin cubrir: periodo `v[k]` con peso `w[k]`, en orden de inserción (el orden de las sumas,
 * así que de los flotantes). Arreglos paralelos y no pares [periodo, peso]: con atrasos largos son decenas de estados por
 * miembro y paso, y un arreglo por estado era la mitad de la basura del cálculo (SCRUM-36).
 */
interface Estados {
  v: number[];
  w: number[];
}

const estado = (vence: number): Estados => ({ v: [vence], w: [1] });

/**
 * Estados en construcción. Conserva el orden de inserción y suma en el mismo orden que la búsqueda lineal original
 * (flotantes idénticos); el índice por periodo evita recorrer la lista en cada `agregar`, que con K estados hacía O(K²)
 * cada paso de la máquina de estados (SCRUM-36).
 */
class Acumulador {
  private readonly v: number[] = [];
  private readonly w: number[] = [];
  /** Posición de cada periodo, densa desde `desde`: ningún estado derivado queda antes del menor periodo de origen. */
  private readonly pos: number[] = [];

  constructor(private readonly desde: number) {}

  agregar(vence: number, peso: number): void {
    const i = this.pos[vence - this.desde];
    if (i !== undefined) {
      this.w[i] += peso;
      return;
    }
    this.pos[vence - this.desde] = this.v.length;
    this.v.push(vence);
    this.w.push(peso);
  }

  /** Sin el índice: lo que se guarda (p. ej. en `Miembro.estados`) no lo retiene. */
  estados(): Estados {
    return { v: this.v, w: this.w };
  }
}

/** Acumulador para lo que se deriva de `st` (pago o propagación): nada queda antes de su menor periodo. */
function acumuladorDe(st: Estados): Acumulador {
  let min = Infinity;
  for (const v of st.v) if (v < min) min = v;
  return new Acumulador(min);
}

/** Con 3+ periodos de atraso, el pago se reparte en escenarios: 20 % cubre atrasos, 30 % mitad y mitad, 50 % desde hoy. */
function asignar(b: Acumulador, vence: number, mes: number, meses: number, peso: number): void {
  if (mes - vence < 3) {
    b.agregar(vence + meses, peso);
    return;
  }
  const atras = Math.min(mes - vence, Math.floor(meses / 2));
  b.agregar(vence + meses, peso * 0.2);
  b.agregar(mes + meses - atras, peso * 0.3);
  b.agregar(mes + meses, peso * 0.5);
}

function pagar(st: Estados, mes: number, meses: number): Estados {
  const b = acumuladorDe(st);
  for (let k = 0; k < st.v.length; k++) asignar(b, st.v[k], mes, meses, st.w[k]);
  return b.estados();
}

function probVence(st: Estados, mes: number): number {
  let s = 0;
  for (let k = 0; k < st.v.length; k++) if (st.v[k] <= mes) s += st.w[k];
  return Math.min(1, Math.max(0, s));
}

/** Propagación (D-7): quien vence y no paga sigue debiendo con prob. 1−p; quien paga sigue su patrón. */
function avanzar(st: Estados, mes: number, p: number, pat: Patron): Estados {
  const b = acumuladorDe(st);
  for (let k = 0; k < st.v.length; k++) {
    const v = st.v[k];
    const w = st.w[k];
    if (v > mes) {
      b.agregar(v, w);
      continue;
    }
    b.agregar(v, w * (1 - p));
    for (let j = 0; j < pat.meses.length; j++) asignar(b, v, mes, pat.meses[j], w * p * pat.pesos[j]);
  }
  return b.estados();
}

// --- patrón e importe habitual (D-3, D-4) ---

interface Patron {
  meses: number[];
  pesos: number[];
  /** Importe habitual en meses de tarifa. */
  importe: number;
}

/**
 * Meses de tarifa que cuesta un pago de `meses`; la anualidad (12, solo `por_tag`) = amc + (12 − amc)·pAnualSinPromo (SCRUM-62; la
 * 025 solo contaba en línea, la 024 la dejó en amc y antes la D-3 sumaba (12−amc)·pTarjeta).
 */
type Tarifador = (meses: number) => number;

function patron(historial: readonly number[], cuota: Tarifador): Patron {
  const meses = historial.slice(-PAGOS_PATRON);
  const suma = (meses.length * (meses.length + 1)) / 2;
  const pesos = meses.map((_, k) => (k + 1) / suma);
  return { meses, pesos, importe: meses.reduce((s, q, k) => s + cuota(q) * pesos[k], 0) };
}

/** D-4: el atípico entra al patrón winsorizado; la cobertura sí usa los meses reales. */
function aPatron(meses: number): number {
  return meses > UMBRAL_ATIPICO ? MESES_WINSOR : meses;
}

// --- perfiles (PR_Profiles) y simulación (PR_Simulate) ---

interface Miembro {
  grupo: GrupoCohorte;
  pagos: Map<number, number>;
  /** Primer pago antes de M, o null si no tiene historial previo. */
  primerPago: number | null;
  /** Primer periodo sin cubrir al inicio de M (D-1). */
  venceInicio: number;
  /**
   * Cobertura reconstruida (PR_Payment/PR_Due) desde `primerPago`: no depende del origen, se calcula una vez. Solo se guarda
   * al inicio de los orígenes que lee el backtest (M−VENTANA..M−1), en `estados[origen + VENTANA]`: guardar cada mes desde el
   * primer pago hacía crecer la memoria con el historial (SCRUM-36).
   */
  estados: Estados[];
  /** Probabilidad de vencer en cada periodo desde `primerPago` hasta M−1. */
  vence: number[];
  /** Pagos anteriores a M en orden: [periodo, meses]. */
  previos: [number, number][];
  /** `atipicoAntes[n]`: alguno de los primeros n pagos previos es atípico (marcador "alguna vez", D-25). */
  atipicoAntes: boolean[];
}

interface Perfil {
  m: Miembro;
  st: Estados;
  /** Últimos pagos antes del origen, winsorizados (los que el patrón puede usar: a lo más `PAGOS_PATRON`). */
  historial: number[];
  pat: Patron;
  atipico: boolean;
  p: number;
}

function cantidad(m: Miembro, mes: number): number {
  return m.pagos.get(mes) ?? 0;
}

/**
 * Perfil de cada miembro en `origen`. En los orígenes del backtest (`actual` = false) la cobertura sale de la máquina de
 * estados del VBA sobre la serie (PR_Payment/PR_Due) desde el primer pago, antes y después del arranque: no hay
 * `pagado_hasta_anterior` para el periodo importado (spec 015). Solo en la corrida real el estado al origen es el
 * exacto de `pagado_hasta_anterior` (D-1) y entra también quien no tiene historial.
 */
function perfiles(miembros: readonly Miembro[], origen: number, actual: boolean, cuota: Tarifador): { lista: Perfil[]; pGrupo: Record<GrupoCohorte, number> } {
  const exitos = { al_corriente: 0, atraso: 0 };
  const intentos = { al_corriente: 0, atraso: 0 };
  const lista: Perfil[] = [];
  const exitosDe: number[] = [];
  const intentosDe: number[] = [];
  for (const m of miembros) {
    const primero = m.primerPago !== null && m.primerPago < origen ? m.primerPago : null;
    if (primero === null && !actual) continue;
    // En la corrida real el estado al origen es el exacto (D-1); en el backtest, el reconstruido (primero < origen ≥ −VENTANA).
    const st: Estados = actual ? estado(m.venceInicio) : m.estados[origen + VENTANA];
    let s = 0;
    let t = 0;
    let atipico = false;
    const historial: number[] = [];
    if (primero !== null) {
      for (let mes = Math.max(primero, origen - VENTANA); mes < origen; mes++) {
        const d = m.vence[mes - primero];
        t += d;
        if (cantidad(m, mes) > 0) s += d;
      }
      // Pagos previos al origen: los orígenes son los últimos periodos, así que se cuentan desde el final. El patrón solo
      // usa los últimos PAGOS_PATRON; recorrerlos todos en cada origen crecía con el historial (SCRUM-36).
      let n = m.previos.length;
      while (n > 0 && m.previos[n - 1][0] >= origen) n--;
      for (let k = Math.max(0, n - PAGOS_PATRON); k < n; k++) historial.push(aPatron(m.previos[k][1]));
      atipico = m.atipicoAntes[n];
    } else {
      // Sin historial (solo pasa en la corrida real): 1 mes (D-4); si ya pagó en M, ese pago define el patrón (Excel).
      const q = cantidad(m, origen);
      historial.push(q > 0 ? aPatron(q) : 1);
    }
    exitos[m.grupo] += s;
    intentos[m.grupo] += t;
    lista.push({ m, st, historial, pat: patron(historial, cuota), atipico, p: 0 });
    exitosDe.push(s);
    intentosDe.push(t);
  }
  const pGrupo = {
    al_corriente: (exitos.al_corriente + P_INICIAL.al_corriente) / (intentos.al_corriente + 1),
    atraso: (exitos.atraso + P_INICIAL.atraso) / (intentos.atraso + 1),
  };
  lista.forEach((r, i) => (r.p = (exitosDe[i] + pGrupo[r.m.grupo]) / (intentosDe[i] + 1)));
  return { lista, pGrupo };
}

interface Totales {
  x: number;
  z: number;
  probable: number;
  /** Z de filas atípicas en M (exposición, D-6). */
  expuesto: number;
}

/** `horizontes`: cuántos simular (el backtest no evalúa los que caen en M o después); los demás quedan en 0. */
function simular(lista: readonly Perfil[], origen: number, actual: boolean, avance: number, cuota: Tarifador, horizontes: number = HORIZONTES.length): Totales[] {
  const tot: Totales[] = HORIZONTES.map(() => ({ x: 0, z: 0, probable: 0, expuesto: 0 }));
  for (const r of lista) {
    let st = r.st;
    let pat = r.pat;
    for (const h of HORIZONTES) {
      if (h > horizontes) break;
      const mes = origen + h - 1;
      const d = probVence(st, mes);
      // Solo M tiene pagos: las ventanas de M+1 y M+2 aún no empiezan.
      const q = actual && h === 1 ? cantidad(r.m, mes) : 0;
      const t = tot[h - 1];
      t.x += d * pat.importe;
      if (q > 0) {
        st = pagar(st, mes, q);
        pat = patron([...r.historial, aPatron(q)], cuota);
        continue;
      }
      // Ajuste por avance del periodo (D-5): lo que queda por cobrar de M.
      const p = actual && h === 1 ? (r.p * (1 - avance)) / (1 - r.p * avance) : r.p;
      t.z += d * pat.importe;
      t.probable += d * pat.importe * p;
      if (actual && h === 1 && r.atipico) t.expuesto += d * pat.importe;
      // Tras el último horizonte nadie lee el estado: propagarlo era un tercio del costo del backtest (SCRUM-36).
      if (h < horizontes) st = avanzar(st, mes, p, pat);
    }
  }
  return tot;
}

/** Backtest (PR_Calibrate): hasta 12 orígenes previos a M, sin usar pagos posteriores a cada origen. */
function backtest(miembros: readonly Miembro[], mes: number, cuota: Tarifador): { wape: (number | null)[]; origenes: number } {
  const inicio = miembros.reduce<number | null>((min, m) => (m.primerPago !== null && (min === null || m.primerPago < min) ? m.primerPago : min), null);
  const err = [0, 0, 0];
  const real = [0, 0, 0];
  const pruebas = [0, 0, 0];
  if (inicio !== null) {
    const ultimo = mes - 1;
    for (let o = Math.max(inicio + 1, ultimo - VENTANA + 1); o <= ultimo; o++) {
      // Nunca vacía: el miembro con el primer pago de la cohorte ya tiene perfil en todo origen posterior.
      const { lista } = perfiles(miembros, o, false, cuota);
      const pred = simular(lista, o, false, 0, cuota, Math.min(HORIZONTES.length, ultimo - o + 1));
      for (const h of HORIZONTES) {
        const objetivo = o + h - 1;
        if (objetivo > ultimo) continue;
        const a = lista.reduce((s, r) => {
          const q = cantidad(r.m, objetivo);
          return q > 0 ? s + cuota(q) : s;
        }, 0);
        err[h - 1] += Math.abs(pred[h - 1].probable - a);
        real[h - 1] += a;
        pruebas[h - 1]++;
      }
    }
  }
  return { wape: HORIZONTES.map((h) => (pruebas[h - 1] === 0 ? null : real[h - 1] > 0 ? err[h - 1] / real[h - 1] : 1)), origenes: pruebas[0] };
}

// --- entrada ---

function validar(e: EntradaProyeccion): void {
  if (!esFecha(e.fechaCorrida)) throw new RangeError(`fechaCorrida inválida: ${e.fechaCorrida}`);
  if (!Number.isInteger(e.diaInicio) || e.diaInicio < 1 || e.diaInicio > 28) throw new RangeError('diaInicio debe ser un entero de 1 a 28');
  enteroNoNegativo('tarifaMensual', e.tarifaMensual);
  enteroNoNegativo('yCentavos', e.yCentavos);
  for (const m of METODOS) enteroNoNegativo(`anualidades.${m}`, e.anualidades[m] ?? 0);
}

/**
 * Serie por TAG con índices relativos a M. Los atípicos (p. ej. el arrastre anterior a 2022 en la primera columna
 * importada: 36 o 60 meses) se guardan con sus meses reales: cubren eso en la máquina de estados y solo el patrón los
 * winsoriza (D-4, `aPatron`).
 */
function indexarSerie(h: HistorialPagos, base: Mes): Map<string, Map<number, number>> {
  if (h.arranque !== null) normalizarMes(h.arranque);
  const serie = new Map<string, Map<number, number>>();
  const indices = new Map<string, number>();
  for (const p of h.pagos) {
    if (!Number.isInteger(p.meses) || p.meses < 1 || p.meses > 1200) throw new RangeError(`meses inválidos en ${p.tagId}: ${p.meses}`);
    let i = indices.get(p.mes);
    if (i === undefined) indices.set(p.mes, (i = diferenciaMeses(base, normalizarMes(p.mes))));
    let porMes = serie.get(p.tagId);
    if (!porMes) serie.set(p.tagId, (porMes = new Map()));
    porMes.set(i, (porMes.get(i) ?? 0) + p.meses);
  }
  return serie;
}

function aMiembro(f: FilaProyeccion, grupo: GrupoCohorte, base: Mes, pagos: Map<number, number>): Miembro {
  const previos = [...pagos].filter(([i]) => i < 0).sort((x, y) => x[0] - y[0]);
  const primerPago = previos.length === 0 ? null : previos[0][0];
  const atipicoAntes = [false];
  for (const [, q] of previos) atipicoAntes.push(atipicoAntes[atipicoAntes.length - 1] || q > UMBRAL_ATIPICO);
  const estados: Estados[] = [];
  const vence: number[] = [];
  if (primerPago !== null) {
    let st = estado(primerPago);
    for (let mes = primerPago; mes < 0; mes++) {
      if (mes >= -VENTANA) estados[mes + VENTANA] = st;
      vence.push(probVence(st, mes));
      const q = pagos.get(mes) ?? 0;
      if (q > 0) st = pagar(st, mes, q);
    }
  }
  // clasificarCohorte ya garantizó pagadoInicio no nulo.
  return { grupo, pagos, primerPago, venceInicio: diferenciaMeses(base, normalizarMes(f.pagadoInicio as Mes)) + 1, estados, vence, previos, atipicoAntes };
}

/** Corre la proyección de M (el periodo de `fechaCorrida`), M+1 y M+2 de una privada. */
export function proyectar(e: EntradaProyeccion): ResultadoProyeccion {
  validar(e);
  const mes = periodoDe(e.fechaCorrida, e.diaInicio);
  const excluidos: Record<MotivoExclusion, number> = { sacado: 0, cancelado: 0, pendiente_activar: 0, sin_cobro: 0, sin_pago: 0, atraso_2_o_mas: 0, suspendido: 0 };
  const miembros: Miembro[] = [];
  // Índices relativos a M (M = 0): los periodos se comparan como enteros.
  const serie = indexarSerie(e.historial, mes);
  const vistos = new Set<string>();
  for (const f of e.filas) {
    // La regla "gana la primera fila" es de la importación (015); aquí un id repetido es un error de quien llama.
    if (vistos.has(f.id)) throw new RangeError(`fila repetida: ${f.id}`);
    vistos.add(f.id);
    const c = clasificarCohorte(f, mes);
    if (c === 'al_corriente' || c === 'atraso') miembros.push(aMiembro(f, c, mes, serie.get(f.id) ?? new Map()));
    else excluidos[c]++;
  }

  const mz = elegirMezcla(e.mezcla);
  // SCRUM-62: la parte de las anualidades que se paga con un método sin mes de regalo (en línea nunca lo lleva) cobra los 12 meses.
  const amc = e.metodosMesRegalo.length > 0 ? MESES_ANUALIDAD - 1 : MESES_ANUALIDAD;
  const contar = (metodos: readonly Metodo[]): number => metodos.reduce((s, m) => s + (e.anualidades[m] ?? 0), 0);
  const anualidades = { enLinea: contar(['en_linea']), sinPromo: contar(METODOS.filter((m) => !aplicaConMetodo(e.metodosMesRegalo, m))), total: contar(METODOS) };
  const proporcion = (parte: number): number => (anualidades.total > 0 ? parte / anualidades.total : 0);
  const anual = amc + (MESES_ANUALIDAD - amc) * proporcion(anualidades.sinPromo);
  const cuota: Tarifador = (q) => (q === 12 && e.modalidad === 'por_tag' ? anual : q);

  const ini = inicioPeriodo(mes, e.diaInicio);
  const avance = diasEntre(ini, e.fechaCorrida) / diasEntre(ini, inicioPeriodo(sumarMeses(mes, 1), e.diaInicio));

  const { lista, pGrupo } = perfiles(miembros, 0, true, cuota);
  const tot = simular(lista, 0, true, avance, cuota);
  const { wape, origenes } = backtest(miembros, 0, cuota);

  const n = lista.length;
  const outliers = lista.filter((r) => r.atipico).length;
  // Calidad (D-22): 1 con cohorte, 0 sin ella (sin división entre cero); no hay filas inválidas en Keyloop.
  const calidad = n > 0 ? 1 : 0;
  const exposicion = tot[0].z > 0 ? Math.min(1, tot[0].expuesto / tot[0].z) : 0;
  const e1 = origenes < MIN_ORIGENES ? E1_SIN_BACKTEST : (wape[0] as number);

  const meses: MesProyectado[] = [];
  let confAnterior = 0;
  for (const h of HORIZONTES) {
    const t = tot[h - 1];
    // Con 3+ orígenes consecutivos siempre hay pruebas en h = 2 y 3.
    const eh = origenes < MIN_ORIGENES ? e1 : (wape[h - 1] as number);
    const error = Math.min(1, Math.max(eh, e1 * Math.sqrt(h)));
    let conf = decimas(Math.max(0, 1 - error) * calidad * (1 - exposicion));
    // Baja estricta: conf_h ≤ 0.9·conf_{h−1} (D-6), en décimas enteras para que el redondeo no la empate.
    if (h > 1) conf = Math.min(conf, Math.floor((9 * confAnterior) / 10));
    confAnterior = conf;

    const tarifa = e.tarifaMensual;
    const x = redondear(t.x * tarifa);
    const z = redondear(t.z * tarifa);
    const probable = redondear(t.probable * tarifa);
    const y = h === 1 ? e.yCentavos : null;
    const base = y ?? 0;
    meses.push({
      mes: sumarMeses(mes, h - 1),
      horizonte: h,
      xCentavos: x,
      yCentavos: y,
      zCentavos: z,
      probableCentavos: probable,
      estimadoCentavos: base + probable,
      rangoMinCentavos: base + redondear(t.probable * tarifa * (1 - error)),
      rangoMaxCentavos: base + Math.min(z, redondear(t.probable * tarifa * (1 + error))),
      errorDecimas: decimas(error),
      confianzaDecimas: conf,
      etiqueta: etiquetaConfianza(conf),
      reparto: repartir(z, mz),
    });
  }

  const alCorriente = miembros.filter((m) => m.grupo === 'al_corriente').length;
  const pct = (parte: number): number => porcentajeDecimas(parte, n);
  return {
    version: VERSION_MODELO,
    mes,
    meses,
    mezcla: { fuente: mz.fuente, porcentajes: repartir(0, mz).map(({ metodo, porcentajeDecimas }) => ({ metodo, porcentajeDecimas })) },
    conteos: {
      alCorriente,
      atraso: n - alCorriente,
      outliers,
      porcentajeAlCorrienteDecimas: pct(alCorriente),
      porcentajeAtrasoDecimas: pct(n - alCorriente),
      porcentajeOutliersDecimas: pct(outliers),
      excluidos,
    },
    parametros: {
      pGrupoDecimas: { al_corriente: decimas(pGrupo.al_corriente), atraso: decimas(pGrupo.atraso) },
      wapeDecimas: wape.map((w) => (w === null ? null : decimas(w))),
      origenes,
      avanceDecimas: decimas(avance),
      exposicionDecimas: decimas(exposicion),
      arranque: e.historial.arranque,
      anualidadMesesCobrados: amc,
      metodosMesRegalo: [...e.metodosMesRegalo],
      pAnualEnLineaDecimas: decimas(proporcion(anualidades.enLinea)),
      pAnualSinPromoDecimas: decimas(proporcion(anualidades.sinPromo)),
      anualidades,
    },
  };
}

// --- integración (T-1b): Y en caja, total de "Todas" y matriz ---

/** Renglones a los que se aplica primero el descuento (subtotal de `core/ticket.ts`): servicio y ciclo escolar. */
export type TipoRenglonSubtotal = 'mensual' | 'anual' | 'ciclo' | 'cuota_unidad';

/** Lo que Y necesita de un ticket vigente (D-2, Q7): sus renglones de subtotal, el ajuste y el descuento. */
export interface TicketIngreso {
  ajusteCentavos: Centavos;
  descuentoCentavos: Centavos;
  /** Descuento libre por TAG (spec 006, alcance `tags`); null si el descuento es del total o no hay. */
  descuentoPorTag: readonly { tagId: string; centavos: Centavos }[] | null;
  renglones: readonly { tipo: TipoRenglonSubtotal; tagId: string | null; importeCentavos: Centavos }[];
}

const ES_SERVICIO = (tipo: TipoRenglonSubtotal): boolean => tipo !== 'ciclo';

/**
 * Lo que un ticket aporta a Y (D-2, Q7): sus renglones `mensual|anual|cuota_unidad` sin IVA y netos de la parte del descuento
 * que les toca, con la misma regla que `calcularTicket`: el descuento por TAG cae en los renglones de ese TAG (en proporción
 * a su servicio) y el del total cae primero en el subtotal (renglones + ajuste), en proporción al servicio; lo que sobra va a
 * los extras y no toca Y. La anualidad cuenta completa (en caja).
 */
export function servicioNeto(t: TicketIngreso): Centavos {
  enteroNoNegativo('ajusteCentavos', t.ajusteCentavos);
  enteroNoNegativo('descuentoCentavos', t.descuentoCentavos);
  t.renglones.forEach((r) => enteroNoNegativo('importeCentavos', r.importeCentavos));
  const suma = (rs: TicketIngreso['renglones']): number => rs.reduce((s, r) => s + r.importeCentavos, 0);
  const servicio = suma(t.renglones.filter((r) => ES_SERVICIO(r.tipo)));
  if (servicio === 0) return 0;
  let descuento = 0;
  if (t.descuentoPorTag) {
    for (const d of t.descuentoPorTag) {
      enteroNoNegativo('descuento por TAG', d.centavos);
      const propios = t.renglones.filter((r) => r.tagId === d.tagId);
      const total = suma(propios);
      if (total > 0) descuento += dividirRedondeando(BigInt(d.centavos) * BigInt(suma(propios.filter((r) => ES_SERVICIO(r.tipo)))), BigInt(total));
    }
  } else {
    const base = suma(t.renglones) + t.ajusteCentavos;
    descuento = dividirRedondeando(BigInt(Math.min(t.descuentoCentavos, base)) * BigInt(servicio), BigInt(base));
  }
  return Math.max(0, servicio - descuento);
}

/** Un horizonte del total de "Todas" (D-9). */
export interface TotalHorizonte {
  horizonte: 1 | 2 | 3;
  xCentavos: Centavos;
  yCentavos: Centavos | null;
  zCentavos: Centavos;
  probableCentavos: Centavos;
  estimadoCentavos: Centavos;
  rangoMinCentavos: Centavos;
  rangoMaxCentavos: Centavos;
  confianzaDecimas: number;
  etiqueta: EtiquetaConfianza;
  reparto: SegmentoReparto[];
}

/**
 * "Todas" (D-9, Q6): X/Y/Z, probable, estimado, rango y reparto sumados por horizonte (las privadas pueden tener otro M si su
 * D o su zona difieren, por eso se suma por horizonte y no por mes); la confianza se pondera por X y conserva la baja estricta
 * conf_h ≤ 0.9·conf_{h−1} (R-7): ponderar con otra X en cada horizonte podría subirla.
 */
export function totalDePrivadas(resultados: readonly Pick<ResultadoProyeccion, 'meses'>[]): TotalHorizonte[] {
  let anterior = 0;
  return HORIZONTES.map((h) => {
    const meses = resultados.map((r) => r.meses[h - 1]);
    const sumar = (f: (m: MesProyectado) => number): number => meses.reduce((s, m) => s + f(m), 0);
    const x = sumar((m) => m.xCentavos);
    const z = sumar((m) => m.zCentavos);
    let conf = x === 0 ? 0 : dividirRedondeando(meses.reduce((s, m) => s + BigInt(m.xCentavos) * BigInt(m.confianzaDecimas), 0n), BigInt(x));
    if (h > 1) conf = Math.min(conf, Math.floor((9 * anterior) / 10));
    anterior = conf;
    const metodos: MetodoReparto[] = ['efectivo', 'tarjeta', 'transferencia', 'sin_metodo'];
    return {
      horizonte: h,
      xCentavos: x,
      yCentavos: h === 1 ? sumar((m) => m.yCentavos ?? 0) : null,
      zCentavos: z,
      probableCentavos: sumar((m) => m.probableCentavos),
      estimadoCentavos: sumar((m) => m.estimadoCentavos),
      rangoMinCentavos: sumar((m) => m.rangoMinCentavos),
      rangoMaxCentavos: sumar((m) => m.rangoMaxCentavos),
      confianzaDecimas: conf,
      etiqueta: etiquetaConfianza(conf),
      reparto: metodos.map((metodo) => {
        const centavos = sumar((m) => m.reparto.find((s) => s.metodo === metodo)?.centavos ?? 0);
        return { metodo, porcentajeDecimas: porcentajeDecimas(centavos, z), centavos };
      }),
    };
  });
}

/** Columnas de la matriz (R-2, AC-6): los 12 periodos que mira p_i (ventana del modelo), de M−11 a M. */
export function columnasMatriz(mes: Mes): Mes[] {
  return rangoMeses(sumarMeses(normalizarMes(mes), 1 - VENTANA), VENTANA);
}

/** Meses pagados de cada id en cada columna (0 si no pagó); los pagos fuera de las columnas o de otros ids se ignoran. */
export function celdasMatriz(historial: HistorialPagos, ids: readonly string[], columnas: readonly Mes[]): number[][] {
  const col = new Map(columnas.map((m, i) => [m, i]));
  const filas = new Map(ids.map((id) => [id, new Array<number>(columnas.length).fill(0)]));
  for (const p of historial.pagos) {
    const i = col.get(p.mes);
    const f = filas.get(p.tagId);
    if (i !== undefined && f) f[i] += p.meses;
  }
  return ids.map((id) => filas.get(id) as number[]);
}
