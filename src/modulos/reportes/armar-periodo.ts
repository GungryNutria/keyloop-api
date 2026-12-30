import type { Centavos } from '../../core/dinero';
import { diasEntre, rangoMeses, sumarDias, type Fecha } from '../../core/meses';
import type { Metodo } from '../../core/tipos';
import type { CorteDelDia } from '../cierres/movimientos';
import { resultadosPorPeriodo, type AgregadosPorDia, type EntradaReporte } from './armar';
import type { CortesPeriodoDto, FilaPeriodoDto, ReportePeriodoDto } from './periodo.dto';

export interface EntradaPeriodo extends Omit<AgregadosPorDia, 'ingresosPorDia'>, Pick<EntradaReporte, 'hoy' | 'privada' | 'empresa' | 'zonaHoraria' | 'datosDesde'> {
  tipo: ReportePeriodoDto['tipo'];
  /** AAAA-MM o AAAA. */
  periodo: string;
  desde: Fecha;
  /** Fin del periodo, u hoy si está en curso. */
  hasta: Fecha;
  /** `emitidos`: los tickets que cuenta la productividad de Día (total > 0, aunque no entrara dinero). */
  ingresosPorDia: readonly (EntradaReporte['ingresosPorDia'][number] & { emitidos: number })[];
  cortes: readonly CorteDelDia[];
  /** El primer cierre de la privada, de cualquier periodo, o el día anterior a su caja inicial (SCRUM-82); nulo si no tiene ninguno de los dos. */
  primerCorte: Fecha | null;
}

interface DineroDelDia {
  porMetodo: Record<Metodo, Centavos>;
  tickets: number;
  gastos: Centavos;
  devoluciones: Centavos;
  /** Las que salieron de la caja; las demás devoluciones no la tocan. */
  devolucionesEfectivo: Centavos;
  /** Hubo efectivo ese día, aunque sume $0: un ticket cubierto completo con saldo cuenta, igual que en el arrastre del corte (`netosPorDia`). */
  movioEfectivo: boolean;
}

const diaEnCero = (): DineroDelDia => ({ porMetodo: { efectivo: 0, tarjeta: 0, transferencia: 0, en_linea: 0 }, tickets: 0, gastos: 0, devoluciones: 0, devolucionesEfectivo: 0, movioEfectivo: false });

/**
 * Arma el reporte de Mes o Año (spec 054) a partir de los agregados por día. Puro. Las filas, los totales y los cortes salen de los mismos
 * agregados, así que cuadran entre sí por construcción; la tabla y el pastel son los de Día (`resultadosPorPeriodo`).
 */
export function armarPeriodo(e: EntradaPeriodo): ReportePeriodoDto {
  const { metodos, periodo } = resultadosPorPeriodo(e, e.desde, e.hasta);
  const { tabla, pastel } = periodo(e.desde);
  const dias = dineroPorDia(e);
  const filas = armarFilas(e, dias);
  return {
    tipo: e.tipo,
    periodo: e.periodo,
    desde: e.desde,
    hasta: e.hasta,
    hoy: e.hoy,
    enCurso: e.hasta === e.hoy,
    privada: e.privada,
    empresa: e.empresa,
    zonaHoraria: e.zonaHoraria,
    datosDesde: e.datosDesde,
    metodos,
    resultados: tabla,
    formaDePago: pastel,
    tickets: filas.reduce((s, f) => s + f.tickets, 0),
    cortes: armarCortes(e, dias, filas.reduce((s, f) => s + f.diasSinCerrar, 0)),
    filas,
  };
}

function dineroPorDia(e: EntradaPeriodo): Map<Fecha, DineroDelDia> {
  const dias = new Map<Fecha, DineroDelDia>();
  const dia = (f: Fecha): DineroDelDia => {
    const d = dias.get(f) ?? diaEnCero();
    dias.set(f, d);
    return d;
  };
  for (const i of e.ingresosPorDia) {
    const d = dia(i.fecha);
    d.porMetodo[i.metodo] += i.centavos;
    d.tickets += i.emitidos;
    if (i.metodo === 'efectivo') d.movioEfectivo = true;
  }
  for (const g of e.gastosPorDia) {
    const d = dia(g.fecha);
    d.gastos += g.centavos;
    d.movioEfectivo = true;
  }
  for (const r of e.reembolsosPorDia ?? []) {
    const d = dia(r.fecha);
    d.devoluciones += r.centavos;
    if (r.metodo === 'efectivo') {
      d.devolucionesEfectivo += r.centavos;
      d.movioEfectivo = true;
    }
  }
  return dias;
}

function armarFilas(e: EntradaPeriodo, dias: ReadonlyMap<Fecha, DineroDelDia>): FilaPeriodoDto[] {
  const claves = e.tipo === 'mes'
    ? Array.from({ length: diasEntre(e.desde, e.hasta) + 1 }, (_, i) => sumarDias(e.desde, i))
    : rangoMeses(e.desde.slice(0, 7), Number(e.hasta.slice(5, 7)));
  const filas = new Map(claves.map((clave): [string, FilaPeriodoDto] => [clave, {
    clave, efectivoCentavos: 0, tarjetaCentavos: 0, transferenciaCentavos: 0, enLineaCentavos: 0, cobradoCentavos: 0, gastosCentavos: 0, devolucionesCentavos: 0, netoCentavos: 0, tickets: 0, cortes: 0, diasSinCerrar: 0,
  }]));
  const filaDe = (f: Fecha): FilaPeriodoDto => {
    const fila = filas.get(e.tipo === 'mes' ? f : f.slice(0, 7));
    if (!fila) throw new RangeError(`día fuera del periodo: ${f}`);
    return fila;
  };
  const cerrados = new Set(e.cortes.map((c) => c.fecha));
  const sinCerrar = (fecha: Fecha, d: DineroDelDia) => e.primerCorte !== null && fecha > e.primerCorte && fecha < e.hoy && !cerrados.has(fecha) && d.movioEfectivo;
  for (const [fecha, d] of dias) {
    const f = filaDe(fecha);
    const cobrado = d.porMetodo.efectivo + d.porMetodo.tarjeta + d.porMetodo.transferencia + d.porMetodo.en_linea;
    f.efectivoCentavos += d.porMetodo.efectivo;
    f.tarjetaCentavos += d.porMetodo.tarjeta;
    f.transferenciaCentavos += d.porMetodo.transferencia;
    f.enLineaCentavos += d.porMetodo.en_linea;
    f.cobradoCentavos += cobrado;
    f.gastosCentavos += d.gastos;
    f.devolucionesCentavos += d.devoluciones;
    f.netoCentavos += cobrado - d.gastos - d.devoluciones;
    f.tickets += d.tickets;
    if (sinCerrar(fecha, d)) f.diasSinCerrar += 1;
  }
  for (const c of e.cortes) filaDe(c.fecha).cortes += 1;
  return [...filas.values()];
}

function armarCortes(e: EntradaPeriodo, dias: ReadonlyMap<Fecha, DineroDelDia>, diasSinCerrar: number): CortesPeriodoDto {
  let [retiro, faltantes, sobrantes, diasConCambios, efectoPosterior] = [0, 0, 0, 0, 0];
  let [faltantesAlCerrar, sobrantesAlCerrar] = [0, 0];
  for (const c of e.cortes) {
    const vivo = dias.get(c.fecha) ?? diaEnCero();
    const cambios = [
      vivo.porMetodo.efectivo - c.efectivoCobradoCentavos,
      c.gastosEfectivoCentavos - vivo.gastos,
      c.reembolsosEfectivoCentavos - vivo.devolucionesEfectivo,
    ];
    retiro += c.retiroCentavos;
    if (c.diferenciaCentavos < 0) faltantes -= c.diferenciaCentavos;
    else sobrantes += c.diferenciaCentavos;
    const alCerrar = c.diferenciaCentavos + c.saldoInicialCorreccionCentavos; // spec 057
    if (alCerrar < 0) faltantesAlCerrar -= alCerrar;
    else sobrantesAlCerrar += alCerrar;
    // Por componente y no por el neto: una anulación y un gasto cancelado del mismo monto se compensan, pero el día sí cambió.
    if (cambios.some((x) => x !== 0)) diasConCambios += 1;
    efectoPosterior += cambios.reduce((s, x) => s + x, 0);
  }
  const hay = e.cortes.length > 0;
  return {
    diasCerrados: e.cortes.length,
    diasSinCerrar,
    retiroCentavos: hay ? retiro : null,
    faltantesCentavos: hay ? faltantes : null,
    sobrantesCentavos: hay ? sobrantes : null,
    diasConCambios,
    efectoPosteriorCentavos: efectoPosterior,
    cortesCorregidos: e.cortes.filter((c) => c.corregido).length,
    faltantesAlCerrarCentavos: hay ? faltantesAlCerrar : null,
    sobrantesAlCerrarCentavos: hay ? sobrantesAlCerrar : null,
    // El cambio pasa solo al corte siguiente: el que viene de otro periodo cae en el primero de este (`cortes` va por fecha).
    cambioDesdeAntes: hay && e.cortes[0].saldoInicialCorreccionCentavos !== 0,
  };
}
