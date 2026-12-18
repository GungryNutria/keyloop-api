import type { ModalidadCobro } from '../../core/casa';
import type { Fecha, Mes } from '../../core/meses';
import type { MontosPorMetodo, ResultadoProyeccion } from '../../core/proyeccion';

/** Versión del jsonb `parametros` de `proyecciones_historial` (el CHECK exige 1). */
export const VERSION_PARAMETROS = 1;

export interface DatosCorrida {
  fecha: Fecha;
  mes: Mes;
  diaInicioPeriodo: number;
  zonaHoraria: string;
  modalidad: ModalidadCobro;
  tarifaMensual: number;
  anualidadMesesCobrados: number;
  mezcla: { ytd: MontosPorMetodo; anioAnterior: MontosPorMetodo };
  resultado: ResultadoProyeccion;
}

/**
 * Conteos con `excluidos.suspendido` (spec 019): las corridas guardadas antes no lo traen y cuentan 0. Se aplica al leer o
 * devolver conteos para que todo consumidor vea siempre la misma forma.
 */
export function conteosNormalizados(c: ResultadoProyeccion['conteos']): ResultadoProyeccion['conteos'] {
  return { ...c, excluidos: { ...c.excluidos, suspendido: c.excluidos.suspendido ?? 0 } };
}

/**
 * Las 3 filas de `proyecciones_historial` de una privada (R-9, D-13), sin empresa, privada, corrida ni auditoría: lo único que el PDF
 * (`pdf/proyeccion-imprimible.ts`) y la calibración leen después. Pura, para que la prueba del PDF use las mismas filas que la API.
 */
export function filasDeCorrida(c: DatosCorrida) {
  const r = c.resultado;
  return r.meses.map((x) => ({
    fechaCorrida: c.fecha, mesObjetivo: `${x.mes}-01`, horizonte: x.horizonte,
    xCentavos: x.xCentavos, yCentavos: x.yCentavos, zCentavos: x.zCentavos, probableCentavos: x.probableCentavos,
    rangoMinCentavos: x.rangoMinCentavos, rangoMaxCentavos: x.rangoMaxCentavos, confianzaDecimas: x.confianzaDecimas,
    conteos: conteosNormalizados(r.conteos),
    mezcla: { ...r.mezcla, ...c.mezcla },
    parametros: {
      version: VERSION_PARAMETROS, modelo: r.version, mes: c.mes, diaInicioPeriodo: c.diaInicioPeriodo, zonaHoraria: c.zonaHoraria,
      modalidad: c.modalidad, tarifaMensualCentavos: c.tarifaMensual, anualidadMesesCobrados: c.anualidadMesesCobrados,
      errorDecimas: x.errorDecimas, ...r.parametros,
    },
  }));
}
