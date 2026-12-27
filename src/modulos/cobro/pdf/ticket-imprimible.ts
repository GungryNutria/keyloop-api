import { venceEl } from '../../../core/fechas-cobranza';
import { inicioPeriodo } from '../../../core/meses';
import type { RenglonVistaDto } from '../cobro.dto';

export type FormatoTicket = 'carta' | '80mm';

export interface CampoTicket {
  etiqueta: string;
  valor: string;
}

/** Spec 034 (R2, R3): el periodo que paga el ticket, centrado y grande donde antes iba la cuadrícula de 12 meses (con años: `dic 2026 a may 2027`). */
export interface PeriodoTicket {
  texto: string;
}

/**
 * La única fuente de datos de los renderizadores del PDF (plan.md §Ticket). Los bloques que van vacíos (`null`, `[]`) no se
 * dibujan y no dejan hueco (REQ-34).
 */
export interface TicketImprimible {
  formato: FormatoTicket;
  privada: string;
  /** `RECIBO PAGO DE SERVICIO`; en una entrega en $0 (spec 042), `ENTREGA DE TAG`. */
  titulo: string;
  /** Spec 042: «Personal especial, sin cobro», en un recuadro bajo el folio; `null` en los demás. */
  leyenda: string | null;
  /** PNG: en color para `carta`, monocromo para `80mm`; nulo si no hay logo (entonces va "InnovAccess" en texto). */
  logo: Buffer | null;
  folio: number | null;
  /** Spec 040 (B3): folio del ticket anulado al que sustituye; `null` = sin ese renglón. */
  sustituyeFolio: number | null;
  /** Spec 043: folio del ticket que sustituye a este anulado; `null` = sin ese renglón. */
  sustituidoPorFolio: number | null;
  fecha: string;
  /** Momento del cobro: fija las fechas del PDF para que reimprimir dé exactamente el mismo archivo. */
  creadoEn: Date;
  anulado: boolean;
  /** Bloque 3: según la variante del titular; sin datos vacíos ni teléfono provisional. */
  datos: CampoTicket[];
  /** `null` en una entrega en $0: no se pagó con nada. */
  metodo: string | null;
  /** `paga` o, en un ticket de entrega, `recibe`: «TAGs que …» y «Tarjetas que …». */
  verbo: 'paga' | 'recibe';
  numeroDeTags: number;
  /** `null` = no lleva la casilla (solo el residente la tiene); `true` = marcada. */
  anualidad: boolean | null;
  /** `null` = sin periodo único arriba (escolar, TAGs con periodos distintos o sin meses): cada TAG lleva el suyo en `tarjetas`. */
  periodo: PeriodoTicket | null;
  /**
   * Spec 007 (R-8, D-3) y 034 (R3): "Cubre del DD/MM/AAAA al DD/MM/AAAA" bajo el periodo cuando hay periodo único y el día de inicio
   * no es 1; sin periodo único va como segunda línea de cada TAG en `tarjetas`. Con día 1 (o escolar), nulo.
   */
  cubre: string | null;
  /** Escolar: ciclo y "Vigente hasta" en lugar de la cuadrícula. */
  ciclo: CampoTicket[];
  importes: CampoTicket[];
  total: string;
  /** Spec 043: renglones bajo el Total: el saldo usado y lo pagado o devuelto (ticket nuevo), o lo devuelto y a cuál pasó lo demás (anulado). Vacío en los demás. */
  bajoTotal: (CampoTicket & { negrita: boolean })[];
  /**
   * Spec 025: «Cargo por servicio en línea» y «Total pagado» bajo el Total, solo si el ticket lleva cargo por servicio (pago SPEI). El
   * cargo no es un importe del ticket: el Total sigue siendo el de las cuotas.
   */
  cargoServicio: { cargo: string; totalPagado: string } | null;
  /** Un renglón por TAG, solo con su número (spec 034, R4: sin vehículo); escolar conserva «Hijo: alumno» y, con periodos distintos, cada TAG su periodo con año. */
  tarjetas: string[];
  observaciones: string[];
  /** `null` en una entrega en $0: habla del pago. */
  agradecimiento: string | null;
  /** Siempre el fijo `TELEFONO_EMERGENCIA_TICKET`, ya con formato. */
  emergencia: string;
  publicidad: string[];
  /**
   * Bloque 11: `Cajero: <nombre> · <privada>`; solo la privada en la variante del residente (spec 020), y `Pago en línea · <privada>` en
   * un ticket sin cajero (spec 020 F2, método `en_linea`).
   */
  pie: string;
}

const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];

/** `$1,500.00` */
export function pesos(centavos: number): string {
  const [e, d] = (centavos / 100).toFixed(2).split('.');
  return `$${e.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${d}`;
}

/** `dic 2026` */
export const mesLargo = (mes: string): string => `${MESES[Number(mes.slice(5, 7)) - 1]} ${mes.slice(0, 4)}`;

/** `5 dic 2026` */
export const fechaCorta = (f: string): string => `${Number(f.slice(8, 10))} ${MESES[Number(f.slice(5, 7)) - 1]} ${f.slice(0, 4)}`;

/** `dic 2026` o `oct a dic 2026` (con año en ambos extremos si cruza de año, como en `dic 2026 a feb 2027`). */
export function rangoMeses(desde: string, hasta: string): string {
  if (desde.slice(0, 7) === hasta.slice(0, 7)) return mesLargo(hasta);
  return `${mesLargo(desde)} a ${mesLargo(hasta)}`.replace(/^(\S+) (\d{4}) a (\S+) \2$/, '$1 a $3 $2');
}

/** `15/12/2026` */
const fechaNumerica = (f: string): string => `${f.slice(8, 10)}/${f.slice(5, 7)}/${f.slice(0, 4)}`;

/**
 * Teléfono de emergencia que imprime todo ticket (80 mm, carta y vista previa), en todas las privadas. Va fijo porque no cambia: ya no
 * se configura (la columna `privadas.telefono_emergencia` queda sin uso y no se escribe).
 */
export const TELEFONO_EMERGENCIA_TICKET = '5558867725';

/** `871 000 0099`; los 10 dígitos con lada de 2 cifras (55, 33, 81) van en 2-4-4. */
export function telefonoLegible(t: string): string {
  const d = t.replace(/\D/g, '');
  if (d.length !== 10) return t;
  return ['55', '33', '81'].includes(d.slice(0, 2)) ? `${d.slice(0, 2)} ${d.slice(2, 6)} ${d.slice(6)}` : `${d.slice(0, 3)} ${d.slice(3, 6)} ${d.slice(6)}`;
}

const NOMBRE_METODO: Record<string, string> = { efectivo: 'Efectivo', tarjeta: 'Tarjeta', transferencia: 'Transferencia', en_linea: 'En línea' };
export const nombreMetodo = (m: string): string => NOMBRE_METODO[m] ?? m;

const indice = (mes: string): number => Number(mes.slice(0, 4)) * 12 + Number(mes.slice(5, 7)) - 1;

/** Spec 043: dinero devuelto, como se imprime («Devuelto en efectivo»). */
export interface DevolucionImpresa {
  montoCentavos: number;
  metodo: 'efectivo' | 'transferencia';
}
const etiquetaDevuelto = (d: DevolucionImpresa): string => (d.metodo === 'efectivo' ? 'Devuelto en efectivo' : 'Devuelto por transferencia');

/** Entrada de `armarTicket`: lo que el servicio leyó de la base, sin formato. */
export interface EntradaTicket {
  formato: FormatoTicket;
  privada: string;
  logo: Buffer | null;
  folio: number | null;
  fecha: string;
  creadoEn: Date;
  anulado: { fecha: string; motivo: string | null } | null;
  titular: { tipo: string; nombre: string; razonSocial: string | null; escuela: string | null; alumno: string | null; celular: string | null };
  domicilio: { calle: string; edificio: string | null; interior: string | null } | null;
  fiscal: { rfc: string; razonSocial: string } | null;
  metodo: string;
  referencia: string | null;
  renglones: RenglonVistaDto[];
  /** Reposición: el TAG anterior (que lleva los meses) → el número nuevo con que se imprime. */
  reemplazos: Map<string, string>;
  /** TAGs que dio de alta este ticket (nuevo o reposición), por número. */
  creados: string[];
  /** Nombre del ciclo de los renglones `ciclo`. */
  ciclo: string | null;
  ajusteCentavos: number;
  descuentoCentavos: number;
  baseIvaCentavos: number;
  ivaBp: number;
  ivaCentavos: number;
  totalCentavos: number;
  /** Spec 025: `tickets.cargo_servicio_centavos` (0 o ausente: sin cargo). */
  cargoServicioCentavos?: number;
  observaciones: string | null;
  /** Spec 040 (B3): el folio del ticket anulado al que sustituye este; se imprime bajo el Folio. */
  sustituyeFolio?: number | null;
  /** Spec 042: la leyenda de un ticket a quien no paga mensualidad (`entrega.leyenda`). */
  leyenda?: string | null;
  /** Spec 044: el ticket pidió su factura. Se imprime «Solicitada» y no cambia al reimprimir, aunque ya esté hecha. */
  pideFactura?: boolean;
  /** Spec 043: el cobro que usó el saldo del ticket `sustituyeFolio`: el saldo completo, lo que se cobró y lo que sobró. */
  saldo?: { centavos: number; cobradoCentavos: number; sobrante: DevolucionImpresa | null } | null;
  /** Spec 043: un anulado que conserva su cobro: lo que se devolvió al anularlo y lo que pasó al ticket que lo sustituye. */
  sustituidoPorFolio?: number | null;
  devuelto?: DevolucionImpresa | null;
  pasoAlNuevoCentavos?: number;
  /** Spec 036: lo que el ticket reactivó con adeudo anterior a la suspensión (`etiqueta`: número del TAG o clave de la casa); se imprime como una línea de observaciones. */
  adeudosPrevios?: { etiqueta: string; desde: string; hasta: string }[];
  cajero: string | null;
  agradecimiento: string | null;
  publicidad: string | null;
  /** Día de inicio del periodo con que se cobró el ticket (`tickets.dia_inicio_periodo`, spec 007). */
  diaInicio: number;
}

/** Los renglones del texto publicitario, tal como los escribió el administrador. */
export const renglonesPublicidad = (texto: string | null): string[] =>
  (texto ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

/** Arma el ticket de FX-9: variantes por tipo, regla del periodo único y bloques vacíos fuera. */
export function armarTicket(e: EntradaTicket): TicketImprimible {
  const { titular: t } = e;
  const esResidente = t.tipo === 'residente';
  const esProveedor = t.tipo === 'proveedor';
  const anuales = e.renglones.filter((r) => r.tipo === 'anual');
  const mensuales = e.renglones.filter((r) => r.tipo === 'mensual');
  const ciclos = e.renglones.filter((r) => r.tipo === 'ciclo');
  // Spec 008 (P-17): la cuota de la casa lleva el periodo; de los TAGs solo van los plásticos que vendió este ticket.
  const cuota = e.renglones.find((r) => r.tipo === 'cuota_unidad' && r.desdeMes && r.hastaMes);

  // --- Bloque 3: datos del titular, según la variante ---
  const datos: CampoTicket[] = [];
  const dato = (etiqueta: string, valor: string | null | undefined) => {
    if (valor && valor.trim()) datos.push({ etiqueta, valor: valor.trim() });
  };
  const razon = e.fiscal?.razonSocial ?? t.razonSocial ?? null;
  if (esProveedor) {
    dato(razon ? 'Razón social' : 'Nombre', razon ?? t.nombre);
    dato('RFC', e.fiscal?.rfc);
  } else {
    dato('Nombre', t.nombre);
    if (esResidente) {
      dato('Calle', e.domicilio?.calle);
      dato('Edificio', e.domicilio?.edificio);
      dato('Int.', e.domicilio?.interior);
      dato('Teléfono', t.celular ? telefonoLegible(t.celular) : null);
    }
    if (t.tipo === 'escolar') {
      dato('Escuela', t.escuela);
      dato('Alumno', t.alumno);
    }
    if (e.ivaCentavos > 0 || e.pideFactura) {
      dato('Razón social', razon);
      dato('RFC', e.fiscal?.rfc);
    }
  }

  // --- TAGs del ticket y su periodo (la reposición imprime el número nuevo) ---
  interface TagImpreso { numero: string; desde: string | null; hasta: string | null }
  const porClave = new Map<string, TagImpreso>();
  for (const r of e.renglones) {
    if (!r.tagId || !r.numero) continue;
    const numero = e.reemplazos.get(r.tagId) ?? r.numero;
    const tag = porClave.get(numero) ?? { numero, desde: null, hasta: null };
    if (['mensual', 'anual'].includes(r.tipo) && r.desdeMes && r.hastaMes) {
      if (!tag.desde || indice(r.desdeMes) < indice(tag.desde)) tag.desde = r.desdeMes;
      if (!tag.hasta || indice(r.hastaMes) > indice(tag.hasta)) tag.hasta = r.hastaMes;
    }
    porClave.set(numero, tag);
  }
  for (const numero of e.creados) if (!porClave.has(numero)) porClave.set(numero, { numero, desde: null, hasta: null });
  const tags = [...porClave.values()].sort((a, b) => a.numero.localeCompare(b.numero));
  const conPeriodo = tags.filter((x) => x.desde && x.hasta);

  // --- Periodo único (FX-9.3, REQ-32, AC-UX-19; spec 034: ya sin cuadrícula, así que no hay tope de 12 meses) ---
  let periodo: PeriodoTicket | null = null;
  const iguales = conPeriodo.length > 0 && conPeriodo.every((x) => x.desde === conPeriodo[0].desde && x.hasta === conPeriodo[0].hasta);
  const rango = cuota ? { desde: cuota.desdeMes as string, hasta: cuota.hastaMes as string } : iguales ? (conPeriodo[0] as { desde: string; hasta: string }) : null;
  if (ciclos.length === 0 && rango && indice(rango.hasta) >= indice(rango.desde)) periodo = { texto: rangoMeses(rango.desde, rango.hasta) };
  // D-3: con día de inicio 1 no se imprime y el PDF queda como siempre. D-8: acaba el día D del mes siguiente, inclusive.
  const lineaCubre = (desde: string, hasta: string): string | null =>
    e.diaInicio === 1 ? null : `Cubre del ${fechaNumerica(inicioPeriodo(desde, e.diaInicio))} al ${fechaNumerica(venceEl(hasta, e.diaInicio))}`;
  const cubre = periodo && rango ? lineaCubre(rango.desde, rango.hasta) : null;

  // Spec 034 (R4): solo el número del TAG; escolar conserva al alumno y, sin periodo único, cada TAG su periodo y sus fechas.
  const tarjetas = tags.map((x) => {
    const texto = [x.numero, t.tipo === 'escolar' && t.alumno ? `Hijo: ${t.alumno}` : null].filter(Boolean).join(' · ');
    if (periodo || !x.desde || !x.hasta) return texto;
    const linea = lineaCubre(x.desde, x.hasta);
    return `${texto} · ${rangoMeses(x.desde, x.hasta)}${linea ? `\n${linea}` : ''}`;
  });

  // --- Escolar: ciclo y "Vigente hasta" en lugar de la cuadrícula ---
  const ciclo: CampoTicket[] = [];
  if (ciclos.length > 0) {
    if (e.ciclo) ciclo.push({ etiqueta: 'Ciclo escolar', valor: e.ciclo });
    const hasta = ciclos.map((r) => r.vigenteHasta).filter((x): x is string => !!x).sort().pop();
    if (hasta) ciclo.push({ etiqueta: 'Vigente hasta', valor: fechaCorta(hasta) });
  }

  // --- Bloque 6: importes, de modo que su suma es el total ---
  const suma = (rs: RenglonVistaDto[]) => rs.reduce((s, r) => s + r.importeCentavos, 0);
  const importes: CampoTicket[] = [];
  const importe = (etiqueta: string, centavos: number, signo = '') => importes.push({ etiqueta, valor: `${signo}${pesos(centavos)}` });
  if (cuota) {
    const n = cuota.mesesCubiertos ?? 0;
    importe(`${n} ${n === 1 ? 'cuota' : 'cuotas'} de la casa${cuota.unidadClave ? ` ${cuota.unidadClave}` : ''}`, cuota.importeCentavos);
  }
  if (anuales.length > 0) importe(`Anualidad x${anuales.length}`, suma(anuales));
  if (mensuales.length > 0) {
    const n = mensuales.reduce((s, r) => s + (r.mesesCubiertos ?? r.mesesCobrados ?? 0), 0);
    importe(periodo && n > 0 ? `${n} ${n === 1 ? 'mensualidad' : 'mensualidades'}` : 'Mensualidades', suma(mensuales));
  }
  if (ciclos.length > 0) importe('Ciclo escolar', suma(ciclos));
  if (e.ajusteCentavos > 0) importe('Otros o anterior', e.ajusteCentavos);
  const extra = (tipo: string, etiqueta: string, filtro: (r: RenglonVistaDto) => boolean = () => true) => {
    const rs = e.renglones.filter((r) => r.tipo === tipo && filtro(r));
    if (rs.length === 0) return;
    const cantidad = rs.reduce((s, r) => s + r.cantidad, 0);
    importe(cantidad > 1 ? `${etiqueta} x${cantidad}` : etiqueta, suma(rs));
  };
  extra('nuevo_tag', 'TAG nuevo');
  // Spec 033: el porta TAG regalado (renglón con precio de tarifa e importe 0) va en su propia línea, antes del suelto; el PDF lo lee del
  // renglón guardado, así que no cambia si la promo se apaga después.
  const portas = e.renglones.filter((r) => r.tipo === 'porta_tag');
  const regalados = portas.filter((r) => r.cantidadRegalo > 0);
  const regaladas = regalados.reduce((s, r) => s + r.cantidadRegalo, 0);
  if (regaladas > 0) importe(regaladas > 1 ? `Porta tag x${regaladas} (promo)` : 'Porta tag (promo)', suma(regalados));
  extra('porta_tag', 'Porta tag', (r) => r.cantidadRegalo === 0);
  extra('reposicion', 'Reposición');
  if (e.descuentoCentavos > 0) importe('Descuento', e.descuentoCentavos, '-');
  if (e.ivaCentavos > 0) {
    importe('Subtotal', e.baseIvaCentavos);
    importe(`IVA ${e.ivaBp / 100}%`, e.ivaCentavos);
  }

  // Spec 043: bajo el Total. Un cobro cubierto por completo con el saldo no lleva método de pago.
  const saldo = e.saldo && e.saldo.centavos > 0 ? e.saldo : null;
  const bajoTotal: TicketImprimible['bajoTotal'] = [];
  const bajo = (etiqueta: string, valor: string, negrita = true) => bajoTotal.push({ etiqueta, valor, negrita });
  if (saldo) {
    bajo(`Saldo del ticket ${e.sustituyeFolio}`, `-${pesos(saldo.centavos)}`, false);
    if (saldo.cobradoCentavos > 0) bajo('Pagado', pesos(saldo.cobradoCentavos));
    if (saldo.sobrante) bajo(etiquetaDevuelto(saldo.sobrante), pesos(saldo.sobrante.montoCentavos));
  }
  if (e.devuelto) bajo(etiquetaDevuelto(e.devuelto), pesos(e.devuelto.montoCentavos));
  if (e.sustituidoPorFolio && e.pasoAlNuevoCentavos) bajo(`Pasó al ticket ${e.sustituidoPorFolio}`, pesos(e.pasoAlNuevoCentavos));

  if (e.pideFactura) bajo('Factura', 'Solicitada', false);

  // Spec 036: «Incluye sep 2026, adeudo anterior a la suspensión.» (con varios TAGs o la casa, cada línea lleva a quién corresponde).
  const adeudos = e.adeudosPrevios ?? [];
  const observaciones = [
    ...(e.observaciones ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean),
    ...adeudos.map((a) => `${adeudos.length > 1 ? `${a.etiqueta}: ` : ''}Incluye ${rangoMeses(a.desde, a.hasta)}, adeudo anterior a la suspensión.`),
    ...(e.anulado ? [`Anulado ${e.anulado.fecha}`, ...(e.anulado.motivo ? [`Motivo: ${e.anulado.motivo}`] : [])] : []),
  ];

  // Spec 042: una entrega en $0 no es un recibo de pago.
  const leyenda = e.leyenda ?? null;
  const sinCobro = leyenda !== null && e.totalCentavos === 0;
  return {
    formato: e.formato,
    privada: e.privada,
    titulo: sinCobro ? 'ENTREGA DE TAG' : 'RECIBO PAGO DE SERVICIO',
    leyenda,
    verbo: leyenda ? 'recibe' : 'paga',
    logo: e.logo,
    folio: e.folio,
    sustituyeFolio: e.sustituyeFolio ?? null,
    sustituidoPorFolio: e.sustituidoPorFolio ?? null,
    bajoTotal,
    fecha: e.fecha,
    creadoEn: e.creadoEn,
    anulado: !!e.anulado,
    datos,
    metodo: sinCobro ? null : saldo && saldo.cobradoCentavos === 0 ? 'Saldo a favor' : `${nombreMetodo(e.metodo)}${e.referencia ? ` · ref. ${e.referencia}` : ''}`,
    numeroDeTags: tags.length,
    anualidad: esResidente ? anuales.length > 0 : null,
    periodo,
    cubre,
    ciclo,
    importes,
    total: pesos(e.totalCentavos),
    cargoServicio: e.cargoServicioCentavos ? { cargo: pesos(e.cargoServicioCentavos), totalPagado: pesos(e.totalCentavos + e.cargoServicioCentavos) } : null,
    tarjetas,
    observaciones,
    agradecimiento: sinCobro ? null : e.agradecimiento?.trim() || '¡Muchas gracias por tu pago!',
    emergencia: telefonoLegible(TELEFONO_EMERGENCIA_TICKET),
    publicidad: renglonesPublicidad(e.publicidad),
    pie: e.metodo === 'en_linea' ? `Pago en línea · ${e.privada}` : e.cajero ? `Cajero: ${e.cajero} · ${e.privada}` : e.privada,
  };
}
