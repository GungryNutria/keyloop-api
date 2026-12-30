import type { Metodo } from '../../src/core/tipos';
import { sumarDias, ultimoDiaDelMes } from '../../src/core/meses';
import type { EntradaPeriodo } from '../../src/modulos/reportes/armar-periodo';

/**
 * Un año inventado, día por día, para el PDF de Mes y Año (spec 054): se cobra de lunes a sábado (más del 1 al 5), en línea el 10 y el 24, y se cierra
 * todos los días con caja menos el 8, el 19 y el 28. Los cierres del 4 y del 15 guardaron otra cifra: son los días con cambios posteriores.
 */
export function entradaPeriodo(tipo: 'mes' | 'anio', periodo: string, extra: Partial<EntradaPeriodo> = {}): EntradaPeriodo {
  const desde = tipo === 'mes' ? `${periodo}-01` : `${periodo}-01-01`;
  const fin = tipo === 'mes' ? ultimoDiaDelMes(periodo) : `${periodo}-12-31`;
  const hoy = extra.hoy ?? '2028-01-12';
  const hasta = hoy < fin ? hoy : fin;
  const datosDesde = extra.datosDesde === undefined ? '2026-10-01' : extra.datosDesde;
  const e = { ingresosPorDia: [] as EntradaPeriodo['ingresosPorDia'][number][], gastosPorDia: [] as { fecha: string; centavos: number }[], reembolsosPorDia: [] as NonNullable<EntradaPeriodo['reembolsosPorDia']>[number][], cortes: [] as EntradaPeriodo['cortes'][number][] };
  for (let fecha = datosDesde !== null && datosDesde > desde ? datosDesde : desde; datosDesde !== null && fecha <= hasta; fecha = sumarDias(fecha, 1)) {
    const d = Number(fecha.slice(8));
    const domingo = new Date(`${fecha}T00:00:00Z`).getUTCDay() === 0;
    const k = domingo ? 0 : (d <= 5 ? 9 : 2) + ((d * 7 + Number(fecha.slice(5, 7))) % 5);
    const cobro = (metodo: Metodo, centavos: number, tickets: number) => {
      if (centavos > 0) e.ingresosPorDia.push({ fecha, metodo, centavos, tickets, emitidos: tickets });
    };
    cobro('efectivo', k * 70_000, k);
    cobro('tarjeta', Math.floor(k * 0.6) * 70_000, Math.floor(k * 0.5));
    cobro('transferencia', Math.floor(k * 0.7) * 70_000, Math.floor(k * 0.5));
    cobro('en_linea', d === 10 || d === 24 ? 70_000 : 0, 1);
    const gastos = !domingo && d % 4 === 1 ? 18_050 + d * 9_550 : 0;
    if (gastos > 0) e.gastosPorDia.push({ fecha, centavos: gastos });
    if (d === 7) e.reembolsosPorDia.push({ fecha, metodo: 'transferencia', centavos: 70_000 });
    if (d === 21) e.reembolsosPorDia.push({ fecha, metodo: 'efectivo', centavos: 35_000 });
    if (domingo || fecha === hoy || [8, 19, 28].includes(d)) continue;
    e.cortes.push({
      fecha, efectivoCobradoCentavos: k * 70_000 + (d === 4 ? 35_000 : d === 15 ? -45_000 : 0), gastosEfectivoCentavos: gastos, reembolsosEfectivoCentavos: d === 21 ? 35_000 : 0,
      retiroCentavos: d % 6 === 0 ? 1_000_000 : 0, diferenciaCentavos: d === 6 ? -12_000 : d === 22 ? -5_000 : d === 13 ? 4_500 : 0, corregido: false, saldoInicialCorreccionCentavos: 0,
    });
  }
  return {
    tipo, periodo, desde, hasta, hoy, datosDesde, privada: { id: '11111111-1111-4111-8111-111111111111', nombre: 'Demo Norte' }, empresa: 'Accesos Demo', zonaHoraria: 'America/Mexico_City',
    metodosActivos: ['efectivo', 'tarjeta', 'transferencia'], primerCorte: '2026-10-01', ...e, ...extra,
  };
}
