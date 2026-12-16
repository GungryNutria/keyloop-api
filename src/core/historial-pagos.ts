import { compararMeses, diferenciaMeses, Fecha, Mes, normalizarMes, periodoDe, sumarMeses } from './meses';

/**
 * Historial de pagos de residentes importado del Excel (spec 015): cuántos meses pagó cada TAG en cada mes, sin dinero ni
 * datos personales. Reglas puras de la hoja `Historial` (D-1, D-2, D-5, D-7) y de la serie que lee la proyección (D-6, 014).
 */

/** Primera columna de mes de `RESIDENTES` (N = marzo 2022); el CHECK `historial_pagos_importado_mes_ck` la replica. */
export const MES_INICIO_HISTORIAL: Mes = '2022-03';
/** Tope de una celda (H-2: el arrastre previo a 2022 llega a 60); el CHECK `historial_pagos_importado_meses_ck` lo replica. */
export const MAX_MESES_CELDA = 120;

export type OrigenPago = 'importado' | 'ticket';

/**
 * Renglón de la serie TAG × periodo: meses de servicio pagados en el periodo `mes`. Sin importes, método ni ticket (D-6):
 * Y y la mezcla de métodos salen solo de tickets. Un TAG tiene a lo más un renglón por periodo y origen.
 */
export interface PagoPeriodo {
  tagId: string;
  mes: Mes;
  meses: number;
  origen: OrigenPago;
}

/** Entrada de `core/proyeccion.ts` (014): antes de `arranque` la serie es la importada; desde `arranque`, la de tickets. */
export interface HistorialPagos {
  /** Periodo del primer ticket vigente de servicio de la privada; null si aún no hay. */
  arranque: Mes | null;
  pagos: readonly PagoPeriodo[];
}

/** Una celda guardada en `historial_pagos_importado`. */
export interface CeldaImportada {
  tagId: string;
  mes: Mes;
  meses: number;
}

/** Un renglón `mensual` o `anual` de un ticket vigente, con la fecha local de su ticket. */
export interface RenglonServicio {
  tagId: string;
  fechaLocal: Fecha;
  meses: number;
}

/** Mes de arranque de Keyloop en la privada (D-7): el periodo, con el D actual, de la fecha local del primer ticket vigente de servicio. */
export function arranqueDesde(primerTicketLocal: Fecha | null, diaInicio: number): Mes | null {
  return primerTicketLocal === null ? null : periodoDe(primerTicketLocal, diaInicio);
}

/**
 * La serie unificada (D-6): lo importado con meses > 0 y anterior al arranque (el corte se aplica también al leer: una
 * importación hecha antes del primer ticket no se cuenta dos veces) más los renglones de tickets, sumados por TAG y periodo.
 * Orden: TAG, mes y origen.
 */
export function unirHistorial(arranque: Mes | null, importado: readonly CeldaImportada[], renglones: readonly RenglonServicio[], diaInicio: number): HistorialPagos {
  const corte = arranque === null ? null : normalizarMes(arranque);
  // Agrupado por TAG y ordenado por grupo: el mismo orden (sorts estables, con los importados antes que los tickets en cada
  // TAG, como en la lista única) sin ordenar toda la serie, que crece con el historial (SCRUM-36).
  const porTag = new Map<string, PagoPeriodo[]>();
  const agregar = (p: PagoPeriodo): void => {
    const grupo = porTag.get(p.tagId);
    if (grupo) grupo.push(p);
    else porTag.set(p.tagId, [p]);
  };
  for (const c of importado) {
    if (c.meses > 0 && (corte === null || normalizarMes(c.mes) < corte)) agregar({ tagId: c.tagId, mes: normalizarMes(c.mes), meses: c.meses, origen: 'importado' });
  }
  const tickets = new Map<string, Map<Mes, PagoPeriodo>>();
  // Muchos renglones comparten día: el periodo se calcula una vez por fecha.
  const periodos = new Map<Fecha, Mes>();
  for (const r of renglones) {
    if (r.meses <= 0) continue;
    let mes = periodos.get(r.fechaLocal);
    if (mes === undefined) periodos.set(r.fechaLocal, (mes = periodoDe(r.fechaLocal, diaInicio)));
    let delTag = tickets.get(r.tagId);
    if (!delTag) tickets.set(r.tagId, (delTag = new Map()));
    const previo = delTag.get(mes);
    if (previo) previo.meses += r.meses;
    else delTag.set(mes, { tagId: r.tagId, mes, meses: r.meses, origen: 'ticket' });
  }
  for (const delTag of tickets.values()) for (const p of delTag.values()) agregar(p);
  const texto = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
  const pagos: PagoPeriodo[] = [];
  for (const tag of [...porTag.keys()].sort(texto)) {
    // `mes` ya viene normalizado ("AAAA-MM", año de 4 dígitos): el orden de texto es el cronológico de `compararMeses`.
    for (const p of (porTag.get(tag) as PagoPeriodo[]).sort((a, b) => texto(a.mes, b.mes) || texto(a.origen, b.origen))) pagos.push(p);
  }
  return { arranque, pagos };
}

// --- hoja `Historial` de la importación ---

/** Motivos por los que una fila de la hoja no entra (R-4, AC-9). El traslape no es de la fila: lo decide el arranque (`planearHistorial`). */
export type MotivoOmision = 'tagInvalido' | 'mesInvalido' | 'anteriorA2022' | 'tagInexistente' | 'tagRepetido' | 'valorInvalido';
export const MOTIVOS_OMISION: readonly MotivoOmision[] = ['tagInvalido', 'mesInvalido', 'anteriorA2022', 'tagInexistente', 'tagRepetido', 'valorInvalido'];

/** Fila cruda de la hoja (`tag`, `mes` AAAA-MM, `meses_pagados`). */
export interface FilaHistorial {
  fila: number;
  tag: string;
  mes: string;
  meses: string;
}

const RE_TAG = /^\d{8}$/;
const RE_MES = /^\d{4}-(0[1-9]|1[0-2])(-\d{2})?$/;
const RE_ENTERO = /^\d+$/;

/** Una celda válida; `meses` es null si el TAG y el mes son válidos pero el valor no (lo guardado se conserva: no pasa a 0); 0 = sin pago. */
export interface CeldaValida {
  fila: number;
  numero: string;
  mes: Mes;
  meses: number | null;
}

export interface Validacion {
  celdas: CeldaValida[];
  omitidas: Record<MotivoOmision, number>;
  /** TAGs que no existen en la privada ni entran con el archivo, con su primera fila. */
  inexistentes: Map<string, number>;
}

/**
 * Valida la hoja (R-4, AC-9). `existeTag(numero)`: el TAG está en la privada o lo crea la hoja `Tags` del mismo archivo. Una celda
 * (TAG, mes) repetida: gana la primera fila, como en `Tags` (D-5), nunca se suman. `meses_pagados` válido: entero de 0 a 120; el 0
 * explícito es "sin pago ese mes" (como la celda vacía del Excel). Nada aborta el resto.
 */
export function validarHistorial(filas: readonly FilaHistorial[], existeTag: (numero: string) => boolean): Validacion {
  const omitidas = Object.fromEntries(MOTIVOS_OMISION.map((m) => [m, 0])) as Record<MotivoOmision, number>;
  const celdas: CeldaValida[] = [];
  const vistas = new Set<string>();
  const inexistentes = new Map<string, number>();
  for (const f of filas) {
    const numero = f.tag.trim();
    const crudoMes = f.mes.trim();
    const crudo = f.meses.trim();
    let motivo: MotivoOmision | null = null;
    if (!RE_TAG.test(numero)) motivo = 'tagInvalido';
    else if (!RE_MES.test(crudoMes)) motivo = 'mesInvalido';
    else if (compararMeses(normalizarMes(crudoMes), MES_INICIO_HISTORIAL) < 0) motivo = 'anteriorA2022';
    else if (!existeTag(numero)) {
      motivo = 'tagInexistente';
      if (!inexistentes.has(numero)) inexistentes.set(numero, f.fila);
    } else if (vistas.has(`${numero}|${normalizarMes(crudoMes)}`)) motivo = 'tagRepetido';
    if (motivo) {
      omitidas[motivo]++;
      continue;
    }
    const mes = normalizarMes(crudoMes);
    vistas.add(`${numero}|${mes}`);
    const valido = RE_ENTERO.test(crudo) && Number(crudo) <= MAX_MESES_CELDA;
    if (!valido) omitidas.valorInvalido++;
    celdas.push({ fila: f.fila, numero, mes, meses: valido ? Number(crudo) : null });
  }
  return { celdas, omitidas, inexistentes };
}

/** Rango del archivo (meses de las celdas válidas) o null si no hay. */
export function rangoHistorial(celdas: readonly CeldaValida[]): { desde: Mes; hasta: Mes } | null {
  if (celdas.length === 0) return null;
  let desde = celdas[0].mes;
  let hasta = celdas[0].mes;
  for (const c of celdas) {
    if (compararMeses(c.mes, desde) < 0) desde = c.mes;
    if (compararMeses(c.mes, hasta) > 0) hasta = c.mes;
  }
  return { desde, hasta };
}

/**
 * Plan compacto que se guarda en `importaciones.resultado` (D-8): las celdas como enteros planos
 * `[índice del TAG en numeros, meses desde desde, valor]`; valor −1 = conservar lo guardado (celda con valor inválido).
 * Reemplazo (D-2): cada TAG de `numeros` × [desde, hasta]; lo guardado que no esté en `celdas` queda en 0.
 */
export interface PlanHistorial {
  desde: Mes;
  hasta: Mes;
  numeros: string[];
  celdas: number[];
}

export const CONSERVAR = -1;

/** Conteos del reemplazo por celda TAG × mes (no por fila): nuevas, actualizadas, sin cambios y las guardadas que pasan a 0. */
export interface ConteosHistorial {
  nuevas: number;
  actualizadas: number;
  sinCambios: number;
  aCero: number;
  /** Celdas con valor válido (0 incluido) y mes ≥ arranque: se descartan (las cubren los tickets, D-5). Una celda inválida solo cuenta como `valorInvalido`. */
  traslape: number;
}

/** El último mes que puede reemplazarse: el mes del archivo o el anterior al arranque, el menor (D-5, D-7). */
export function hastaConCorte(hasta: Mes, arranque: Mes | null): Mes {
  if (arranque === null) return hasta;
  const previo = sumarMeses(arranque, -1);
  return compararMeses(hasta, previo) <= 0 ? hasta : previo;
}

/**
 * Clasifica las celdas válidas contra lo guardado y arma el plan (R-4, D-2, D-5). `guardado(numero)`: lo que ya tiene ese TAG,
 * mes → meses (vacío si es nuevo). Las celdas en traslape no entran al plan. Un 0 deja al TAG presente y no entra al upsert: lo guardado
 * > 0 de ese mes pasa a 0 (`aCero`). Cada celda cuenta en un solo motivo. Null si no queda nada que reemplazar.
 */
export function planearHistorial(celdas: readonly CeldaValida[], arranque: Mes | null, guardado: (numero: string) => ReadonlyMap<Mes, number>): { plan: PlanHistorial | null; conteos: ConteosHistorial } {
  const conteos: ConteosHistorial = { nuevas: 0, actualizadas: 0, sinCambios: 0, aCero: 0, traslape: 0 };
  const rango = rangoHistorial(celdas);
  if (rango === null) return { plan: null, conteos };
  const enCorte = celdas.filter((c) => arranque === null || compararMeses(c.mes, arranque) < 0);
  conteos.traslape = celdas.filter((c) => c.meses !== null && arranque !== null && compararMeses(c.mes, arranque) >= 0).length;
  const hasta = hastaConCorte(rango.hasta, arranque);
  if (enCorte.length === 0 || compararMeses(hasta, rango.desde) < 0) return { plan: null, conteos };
  const numeros: string[] = [];
  const indice = new Map<string, number>();
  const porTag = new Map<string, Map<Mes, number | null>>();
  for (const c of enCorte) {
    if (!indice.has(c.numero)) {
      indice.set(c.numero, numeros.length);
      numeros.push(c.numero);
      porTag.set(c.numero, new Map());
    }
    (porTag.get(c.numero) as Map<Mes, number | null>).set(c.mes, c.meses);
  }
  const plano: number[] = [];
  for (const numero of numeros) {
    const archivo = porTag.get(numero) as Map<Mes, number | null>;
    const previo = guardado(numero);
    for (const [mes, meses] of archivo) {
      const antes = previo.get(mes) ?? 0;
      if (meses === null) {
        plano.push(indice.get(numero) as number, diferenciaMeses(rango.desde, mes), CONSERVAR);
        continue;
      }
      if (meses === 0) {
        // Sin pago: como la celda retirada, no se escribe; lo guardado > 0 pasa a 0 con el UPDATE del reemplazo.
        if (antes > 0) conteos.aCero++;
        continue;
      }
      plano.push(indice.get(numero) as number, diferenciaMeses(rango.desde, mes), meses);
      if (meses === antes) conteos.sinCambios++;
      else if (antes === 0) conteos.nuevas++;
      else conteos.actualizadas++;
    }
    // Lo guardado del TAG dentro del rango que el archivo ya no trae queda en 0 (D-2, sin DELETE).
    for (const [mes, meses] of previo) {
      if (meses > 0 && !archivo.has(mes) && compararMeses(mes, rango.desde) >= 0 && compararMeses(mes, hasta) <= 0) conteos.aCero++;
    }
  }
  return { plan: { desde: rango.desde, hasta, numeros, celdas: plano }, conteos };
}
