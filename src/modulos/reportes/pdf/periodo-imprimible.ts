import { ultimoDiaDelMes } from '../../../core/meses';
import type { Metodo } from '../../../core/tipos';
import type { FilaPeriodoDto, ReportePeriodoDto } from '../periodo.dto';
import type { ColumnaApilada } from './graficas';
import { dinero, ETIQUETA_METODO, fechaConDia, fechaCorta, MESES_LARGOS, notaCargoServicio, porcentaje, RAYA } from './reporte-imprimible';

/**
 * Los reportes de Mes y Año ya formateados para el PDF (spec 054): solo textos. Las cifras vienen hechas de `ReportesService.periodo`; aquí no se
 * suma ni se resta nada. Los negativos llevan raya corta (–): la Helvetica estándar no trae el signo menos (U+2212).
 */

export interface Tramo {
  texto: string;
  negrita?: boolean;
}

export interface FilaPeriodoImprimible {
  celdas: string[];
  /** Sin movimiento ni corte, o de antes de que hubiera datos: «—» en gris. */
  vacia: boolean;
  /** Mes: el corte de ese día falta (va en negritas). */
  sinCerrar: boolean;
}

export interface PeriodoImprimible {
  info: { titulo: string };
  encabezado: { titulo: string; estado: Tramo[]; datosDesde: string | null; generadoEl: string };
  /** El pie en tres partes: si no cabe en un renglón, se recorta el nombre de la privada y nunca la fecha. */
  pie: { antes: string; privada: string; despues: string };
  resumen: { etiqueta: string; monto: string; detalle: string; negrita?: boolean }[];
  formaDePago: {
    filas: { metodo: Metodo; celdas: string[] }[];
    devoluciones: { total: string; porMetodo: { metodo: string; monto: string }[] } | null;
    total: string[];
    ivaIncluido: string | null;
    notas: string[];
  };
  cortes: { filas: [string, string][]; parrafos: Tramo[][]; nota: string };
  /** Solo en Mes y con algún cobro: el eje lleva todos los días del mes. */
  grafica: { titulo: string; columnas: ColumnaApilada[]; nota: string } | null;
  renglones: { titulo: string; encabezados: string[]; filas: FilaPeriodoImprimible[]; total: string[]; nota: string };
}

export interface MetaPeriodo {
  generadoEl: { fecha: string; hora: string };
  generadoPor: string;
}

const CAMPO = { efectivo: 'efectivoCentavos', tarjeta: 'tarjetaCentavos', transferencia: 'transferenciaCentavos', en_linea: 'enLineaCentavos' } as const satisfies Record<Metodo, keyof FilaPeriodoDto>;

const monto = (centavos: number): string => dinero(centavos).replace('-', '–');
/** Lo que resta, venga con signo o sin él: `–$840.00`, y `$0.00` sin signo. */
const resta = (centavos: number): string => monto(centavos === 0 ? 0 : -Math.abs(centavos));
const numero = (n: number): string => n.toLocaleString('en-US');
const dias = (n: number): string => (n === 1 ? '1 día' : `${numero(n)} días`);
const nada = (f: FilaPeriodoDto): boolean => ![f.tickets, f.cobradoCentavos, f.gastosCentavos, f.devolucionesCentavos, f.cortes, f.diasSinCerrar].some((v) => v !== 0);
const nombreMes = (clave: string): string => MESES_LARGOS[Number(clave.slice(5, 7)) - 1];

export function periodoImprimible(r: ReportePeriodoDto, meta: MetaPeriodo): PeriodoImprimible {
  const mes = r.tipo === 'mes';
  const periodo = mes ? `${nombreMes(r.periodo)} ${r.periodo.slice(0, 4)}` : r.periodo;
  const titulo = mes ? 'Reporte del mes' : 'Reporte del año';
  const rango = r.desde === r.hasta ? fechaCorta(r.hasta) : `1 ${mes ? '' : 'ene '}al ${fechaCorta(r.hasta)}`;
  const generado = `${fechaCorta(meta.generadoEl.fecha)}, ${meta.generadoEl.hora}`;
  const c = r.cortes;
  const sinCerrar = c.diasSinCerrar > 0 ? `${dias(c.diasSinCerrar)} con efectivo sin cerrar` : null;
  const { reembolsos, cargoServicio, ivaIncluido, totalesColumna: [cobrado, gastos], granTotal } = r.resultados;

  return {
    info: { titulo: `${titulo} ${r.privada.nombre} ${r.periodo}` },
    encabezado: {
      titulo: `${titulo} · ${periodo}`,
      estado: [
        { texto: `${r.empresa} · ${r.privada.nombre} · ${rango}` },
        ...[r.enCurso ? `${mes ? 'Mes' : 'Año'} en curso` : null, sinCerrar].flatMap((t) => (t ? [{ texto: ' · ' }, { texto: t, negrita: true }] : [])),
      ],
      datosDesde: r.datosDesde !== null && r.datosDesde > r.desde ? `Datos registrados desde el ${fechaCorta(r.datosDesde)}; no incluye lo anterior.` : null,
      generadoEl: generado,
    },
    pie: { antes: `${titulo} · `, privada: r.privada.nombre, despues: ` · ${periodo} · Generado el ${generado} por ${meta.generadoPor}` },
    resumen: [
      { etiqueta: 'Cobrado', monto: monto(cobrado), detalle: r.tickets === 1 ? '1 ticket' : `${numero(r.tickets)} tickets` },
      { etiqueta: '– Gastos', monto: monto(Math.abs(gastos)), detalle: 'en efectivo' },
      ...(reembolsos ? [{ etiqueta: '– Devoluciones', monto: monto(Math.abs(reembolsos.totalCentavos)), detalle: '' }] : []),
      { etiqueta: '= Neto', monto: monto(granTotal), detalle: '', negrita: true },
    ],
    formaDePago: {
      filas: r.resultados.filas.map((f) => ({
        metodo: f.etiqueta,
        celdas: [
          ETIQUETA_METODO[f.etiqueta], monto(f.valores[0]), porcentaje(r.formaDePago.segmentos.find((s) => s.metodo === f.etiqueta)?.porcentajeDecimas ?? null),
          f.etiqueta === 'efectivo' ? resta(f.valores[1]) : RAYA, monto(f.total),
        ],
      })),
      devoluciones: reembolsos
        ? { total: resta(reembolsos.totalCentavos), porMetodo: reembolsos.porMetodo.filter((x) => x.centavos !== 0).map((x) => ({ metodo: ETIQUETA_METODO[x.metodo], monto: resta(x.centavos) })) }
        : null,
      total: ['Total', monto(cobrado), cobrado === 0 ? RAYA : '100.0 %', resta(gastos), monto(granTotal)],
      ivaIncluido: ivaIncluido ? monto(ivaIncluido.centavos) : null,
      notas: [
        'Todos los gastos son en efectivo.',
        ...(ivaIncluido ? [`IVA de los tickets vigentes con factura; puede no coincidir con lo que entró en el ${mes ? 'mes' : 'año'}.`] : []),
        ...(cargoServicio && cargoServicio.centavos > 0 ? [notaCargoServicio(monto(cargoServicio.centavos))] : []),
      ],
    },
    cortes: {
      filas: ([['Retiros para corte', c.retiroCentavos], ['Faltantes', c.faltantesCentavos], ['Sobrantes', c.sobrantesCentavos]] as const).map(([k, v]) => [k, v === null ? RAYA : monto(v)]),
      parrafos: [
        [
          { texto: textoCortes(c) },
          ...(sinCerrar ? [{ texto: ' ' }, { texto: sinCerrar, negrita: true }, { texto: '; lo cobrado y los gastos sí están sumados.' }] : []),
        ],
        ...correcciones(c, mes),
        ...(c.diasConCambios > 0
          ? [[{ texto: `${dias(c.diasConCambios)} con cambios después del cierre`, negrita: true }, { texto: `: ${c.efectoPosteriorCentavos > 0 ? '+' : ''}${monto(c.efectoPosteriorCentavos)} en efectivo, ya en el neto.` }]]
          : []),
      ],
      nota: `Un retiro puede llevar efectivo de ${mes ? 'meses' : 'años'} anteriores: no se resta del neto.`,
    },
    grafica: mes && cobrado > 0 ? grafica(r) : null,
    renglones: renglones(r, mes ? `Día por día · ${periodo}` : 'Mes por mes'),
  };
}

const corregido = (c: ReportePeriodoDto['cortes']): boolean => c.cortesCorregidos > 0 || c.cambioDesdeAntes;

function textoCortes(c: ReportePeriodoDto['cortes']): string {
  if (c.diasCerrados === 0) return 'Sin días cerrados: no hay retiros ni diferencias que mostrar.';
  const cuantos = c.diasCerrados === 1 ? 'un día' : dias(c.diasCerrados);
  return corregido(c) ? `Retiros y diferencias de ${cuantos}, ya con las correcciones.` : `Lo que se guardó al cerrar ${cuantos}.`;
}

/** Spec 057: cuántos cortes se corrigieron y cuánto era al cerrar; solo se nombra lo que cambió. */
function correcciones(c: ReportePeriodoDto['cortes'], mes: boolean): Tramo[][] {
  if (!corregido(c)) return [];
  const eran = ([['los faltantes', c.faltantesAlCerrarCentavos, c.faltantesCentavos], ['los sobrantes', c.sobrantesAlCerrarCentavos, c.sobrantesCentavos]] as const)
    .flatMap(([que, antes, ahora]) => (antes !== null && antes !== ahora ? [`${que} eran ${monto(antes)}`] : []));
  // Las dos si pasaron las dos cosas: el corte anterior al periodo no está en `cortesCorregidos`.
  const titulo = [
    ...(c.cortesCorregidos > 0 ? [`${c.cortesCorregidos === 1 ? '1 corte corregido' : `${numero(c.cortesCorregidos)} cortes corregidos`}.`] : []),
    ...(c.cambioDesdeAntes ? [`Cambió por una corrección de un corte anterior a este ${mes ? 'mes' : 'año'}.`] : []),
  ].join(' ');
  return [[{ texto: titulo, negrita: true }, ...(eran.length > 0 ? [{ texto: ` Al cerrar, ${eran.join(' y ')}.` }] : [])]];
}

/** Anterior al primer ticket o gasto de la privada. */
const sinDatos = (r: ReportePeriodoDto, clave: string): boolean => r.datosDesde === null || clave < r.datosDesde.slice(0, clave.length);

function grafica(r: ReportePeriodoDto): PeriodoImprimible['grafica'] {
  const porClave = new Map(r.filas.map((f) => [f.clave, f]));
  return {
    titulo: 'Cobrado por día y forma de pago',
    columnas: Array.from({ length: Number(ultimoDiaDelMes(r.periodo).slice(8)) }, (_, i) => {
      const clave = `${r.periodo}-${String(i + 1).padStart(2, '0')}`;
      const f = porClave.get(clave);
      return {
        etiqueta: String(i + 1),
        apagada: !f || sinDatos(r, clave),
        conFondo: new Date(`${clave}T00:00:00Z`).getUTCDay() === 0,
        segmentos: f ? r.metodos.map((metodo) => ({ metodo, centavos: f[CAMPO[metodo]] })) : [],
      };
    }),
    nota: `De abajo hacia arriba: ${r.metodos.map((m) => ETIQUETA_METODO[m].toLowerCase()).join(', ')}. Domingos con fondo gris.`,
  };
}

function renglones(r: ReportePeriodoDto, titulo: string): PeriodoImprimible['renglones'] {
  const mes = r.tipo === 'mes';
  const { reembolsos, totalesColumna: [cobrado, gastos], granTotal } = r.resultados;
  const nombre = (clave: string) => (mes ? fechaConDia(clave).split(' ').slice(0, 2).join(' ') : nombreMes(clave));
  const encabezados = [mes ? 'Día' : 'Mes', ...r.metodos.map((m) => ETIQUETA_METODO[m]), 'Cobrado', 'Gastos', ...(reembolsos ? ['Devoluciones'] : []), 'Neto', 'Tickets', mes ? 'Corte' : 'Días cerrados'];
  const vacia = (primera: string): FilaPeriodoImprimible => ({ celdas: [primera, ...encabezados.slice(1).map(() => RAYA)], vacia: true, sinCerrar: false });
  const corte = (f: FilaPeriodoDto): string => {
    if (!mes) return numero(f.cortes);
    if (f.cortes > 0) return 'Cerrado';
    if (f.diasSinCerrar > 0) return 'Sin cerrar';
    return f.clave === r.hoy ? 'En curso' : RAYA;
  };

  // Lo anterior al primer ticket o gasto no tiene datos: sus filas se juntan en un renglón.
  const conDatos = r.filas.findIndex((f) => !(sinDatos(r, f.clave) && nada(f)));
  const antes = r.filas.slice(0, conDatos === -1 ? r.filas.length : conDatos).map((f) => f.clave);
  const juntas = (): string => {
    if (antes.length === 1) return nombre(antes[0]);
    return mes ? `1 al ${antes.length}` : `${nombre(antes[0])} a ${nombre(antes[antes.length - 1]).toLowerCase()}`;
  };
  const cerrados = r.cortes.diasCerrados;
  return {
    titulo,
    encabezados,
    filas: [
      ...(antes.length > 0 ? [vacia(juntas())] : []),
      ...r.filas.slice(antes.length).map((f) =>
        nada(f)
          ? vacia(nombre(f.clave))
          : {
              celdas: [
                nombre(f.clave), ...r.metodos.map((m) => monto(f[CAMPO[m]])), monto(f.cobradoCentavos), resta(f.gastosCentavos), ...(reembolsos ? [resta(f.devolucionesCentavos)] : []),
                monto(f.netoCentavos), numero(f.tickets), corte(f),
              ],
              vacia: false,
              sinCerrar: mes && f.diasSinCerrar > 0,
            },
      ),
    ],
    total: [
      'Total', ...r.resultados.filas.map((f) => monto(f.valores[0])), monto(cobrado), resta(gastos), ...(reembolsos ? [resta(reembolsos.totalCentavos)] : []),
      monto(granTotal), numero(r.tickets), mes ? `${cerrados} ${cerrados === 1 ? 'cerrado' : 'cerrados'}` : numero(cerrados),
    ],
    nota: 'Estas cifras se calcularon al generar este PDF. «—» es que no hubo movimientos.',
  };
}
