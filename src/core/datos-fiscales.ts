import { normalizarCorreo } from './contacto';
import { validarRfc } from './rfc';

/**
 * Datos de facturación (spec 044): los de la Constancia de Situación Fiscal, el uso de CFDI y el correo al que se manda la factura. keyloop no
 * timbra: junta los datos para quien hace la factura. Catálogos del SAT para CFDI 4.0 (`c_RegimenFiscal` y `c_UsoCFDI`), cotejados el 2026-12-27.
 */

export interface DatosFiscalesCompletos {
  rfc: string;
  razonSocial: string;
  regimenFiscal: string;
  codigoPostal: string;
  usoCfdi: string;
  correo: string;
}

export interface RegimenFiscal {
  clave: string;
  nombre: string;
  fisica: boolean;
  moral: boolean;
}

export interface UsoCfdi {
  clave: string;
  nombre: string;
  /** Claves de los regímenes con los que va. */
  regimenes: readonly string[];
}

const regimen = (clave: string, nombre: string, para: 'fisica' | 'moral' | 'ambas'): RegimenFiscal => ({ clave, nombre, fisica: para !== 'moral', moral: para !== 'fisica' });

export const REGIMENES: readonly RegimenFiscal[] = [
  regimen('601', 'General de Ley Personas Morales', 'moral'),
  regimen('603', 'Personas Morales con Fines no Lucrativos', 'moral'),
  regimen('605', 'Sueldos y Salarios e Ingresos Asimilados a Salarios', 'fisica'),
  regimen('606', 'Arrendamiento', 'fisica'),
  regimen('607', 'Régimen de Enajenación o Adquisición de Bienes', 'fisica'),
  regimen('608', 'Demás ingresos', 'fisica'),
  regimen('610', 'Residentes en el Extranjero sin Establecimiento Permanente en México', 'ambas'),
  regimen('611', 'Ingresos por Dividendos (socios y accionistas)', 'fisica'),
  regimen('612', 'Personas Físicas con Actividades Empresariales y Profesionales', 'fisica'),
  regimen('614', 'Ingresos por intereses', 'fisica'),
  regimen('615', 'Régimen de los ingresos por obtención de premios', 'fisica'),
  regimen('616', 'Sin obligaciones fiscales', 'fisica'),
  regimen('620', 'Sociedades Cooperativas de Producción que optan por diferir sus ingresos', 'moral'),
  regimen('621', 'Incorporación Fiscal', 'fisica'),
  regimen('622', 'Actividades Agrícolas, Ganaderas, Silvícolas y Pesqueras', 'moral'),
  regimen('623', 'Opcional para Grupos de Sociedades', 'moral'),
  regimen('624', 'Coordinados', 'moral'),
  regimen('625', 'Régimen de las Actividades Empresariales con ingresos a través de Plataformas Tecnológicas', 'fisica'),
  regimen('626', 'Régimen Simplificado de Confianza', 'ambas'),
];

const GASTOS = ['601', '603', '606', '612', '620', '621', '622', '623', '624', '625', '626'];
const DEDUCCIONES = ['605', '606', '607', '608', '611', '612', '614', '615', '625'];

/** Sin CP01 (complemento de pago) ni CN01 (nómina): no son usos de la factura de un cobro. */
export const USOS: readonly UsoCfdi[] = [
  { clave: 'G01', nombre: 'Adquisición de mercancías', regimenes: GASTOS },
  { clave: 'G02', nombre: 'Devoluciones, descuentos o bonificaciones', regimenes: [...GASTOS, '616'].sort() },
  { clave: 'G03', nombre: 'Gastos en general', regimenes: GASTOS },
  { clave: 'I01', nombre: 'Construcciones', regimenes: GASTOS },
  { clave: 'I02', nombre: 'Mobiliario y equipo de oficina por inversiones', regimenes: GASTOS },
  { clave: 'I03', nombre: 'Equipo de transporte', regimenes: GASTOS },
  { clave: 'I04', nombre: 'Equipo de cómputo y accesorios', regimenes: GASTOS },
  { clave: 'I05', nombre: 'Dados, troqueles, moldes, matrices y herramental', regimenes: GASTOS },
  { clave: 'I06', nombre: 'Comunicaciones telefónicas', regimenes: GASTOS },
  { clave: 'I07', nombre: 'Comunicaciones satelitales', regimenes: GASTOS },
  { clave: 'I08', nombre: 'Otra maquinaria y equipo', regimenes: GASTOS },
  { clave: 'D01', nombre: 'Honorarios médicos, dentales y gastos hospitalarios', regimenes: DEDUCCIONES },
  { clave: 'D02', nombre: 'Gastos médicos por incapacidad o discapacidad', regimenes: DEDUCCIONES },
  { clave: 'D03', nombre: 'Gastos funerales', regimenes: DEDUCCIONES },
  { clave: 'D04', nombre: 'Donativos', regimenes: DEDUCCIONES },
  { clave: 'D05', nombre: 'Intereses reales efectivamente pagados por créditos hipotecarios (casa habitación)', regimenes: DEDUCCIONES },
  { clave: 'D06', nombre: 'Aportaciones voluntarias al SAR', regimenes: DEDUCCIONES },
  { clave: 'D07', nombre: 'Primas por seguros de gastos médicos', regimenes: DEDUCCIONES },
  { clave: 'D08', nombre: 'Gastos de transportación escolar obligatoria', regimenes: DEDUCCIONES },
  { clave: 'D09', nombre: 'Depósitos en cuentas para el ahorro, primas que tengan como base planes de pensiones', regimenes: DEDUCCIONES },
  { clave: 'D10', nombre: 'Pagos por servicios educativos (colegiaturas)', regimenes: DEDUCCIONES },
  { clave: 'S01', nombre: 'Sin efectos fiscales', regimenes: REGIMENES.map((r) => r.clave) },
];

/** RFC de público en general y de extranjeros: no identifican a nadie. */
const GENERICOS = ['XAXX010101000', 'XEXX010101000'];

export interface CampoFiscal {
  campo: keyof DatosFiscalesCompletos;
  codigo: 'requerido' | 'invalido' | 'generico' | 'incompatible';
  mensaje: string;
}
export type ResultadoFiscales = { valido: true; datos: DatosFiscalesCompletos } | { valido: false; campos: CampoFiscal[] };

/** Solo a residentes y proveedores se les hace factura. */
export const aceptaFactura = (tipo: string): boolean => tipo === 'residente' || tipo === 'proveedor';

/** Los datos limpios, o qué falta corregir en cada campo. También decide si los guardados están completos para cobrar con factura. */
export function normalizarFiscales(d: { [K in keyof DatosFiscalesCompletos]?: string | null }): ResultadoFiscales {
  const campos: CampoFiscal[] = [];
  const texto = (k: keyof DatosFiscalesCompletos): string => (d[k] ?? '').trim().replace(/\s+/g, ' ');
  const mal = (campo: CampoFiscal['campo'], codigo: CampoFiscal['codigo'], mensaje: string) => campos.push({ campo, codigo, mensaje });
  /** `requerido` si está vacío; si no, `invalido`. */
  const faltaOMal = (campo: CampoFiscal['campo'], mensaje: string) => mal(campo, texto(campo) === '' ? 'requerido' : 'invalido', mensaje);

  const rfc = validarRfc(texto('rfc'));
  if (GENERICOS.includes(texto('rfc').toUpperCase())) mal('rfc', 'generico', 'Ese RFC es genérico: escribe el de la persona.');
  else if (!rfc.valido) faltaOMal('rfc', 'El RFC lleva 13 letras y números, o 12 si es empresa.');
  if (texto('razonSocial') === '') mal('razonSocial', 'requerido', 'Falta el nombre.');
  const suRegimen = REGIMENES.find((r) => r.clave === texto('regimenFiscal'));
  if (!suRegimen) faltaOMal('regimenFiscal', 'Elige el régimen.');
  else if (rfc.valido && !suRegimen[rfc.tipo]) mal('regimenFiscal', 'incompatible', `El régimen ${suRegimen.clave} no es para una ${rfc.tipo === 'moral' ? 'empresa' : 'persona'}. Elige otro.`);
  if (!/^\d{5}$/.test(texto('codigoPostal'))) faltaOMal('codigoPostal', 'Escribe los 5 números.');
  const uso = USOS.find((u) => u.clave === texto('usoCfdi').toUpperCase());
  if (!uso) faltaOMal('usoCfdi', 'Elige el uso.');
  // Con el régimen ya mal, el uso se revisa cuando se corrija.
  else if (suRegimen && !campos.some((c) => c.campo === 'regimenFiscal') && !uso.regimenes.includes(suRegimen.clave)) {
    mal('usoCfdi', 'incompatible', `No va con el régimen ${suRegimen.clave}. Elige S01 · Sin efectos fiscales.`);
  }
  const correo = normalizarCorreo(d.correo ?? undefined);
  if (texto('correo') === '') mal('correo', 'requerido', 'Falta el correo para la factura.');
  else if (correo === null) mal('correo', 'invalido', 'El correo no tiene un formato válido.');

  if (campos.length > 0 || !rfc.valido || !uso || correo === null) return { valido: false, campos };
  return { valido: true, datos: { rfc: rfc.rfc, razonSocial: texto('razonSocial'), regimenFiscal: texto('regimenFiscal'), codigoPostal: texto('codigoPostal'), usoCfdi: uso.clave, correo } };
}

/** El folio fiscal (UUID del CFDI) se pega con o sin guiones: queda en mayúsculas y con guiones; nulo si no son sus 32 letras y números. */
export function normalizarFolioFiscal(entrada: string): string | null {
  const x = entrada.replace(/[\s-]/g, '').toUpperCase();
  return /^[0-9A-F]{32}$/.test(x) ? x.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5') : null;
}

export const ESTADOS_FACTURA = ['pendiente', 'hecha', 'rechazada', 'cancelada', 'por_cancelar'] as const;
export type EstadoFactura = (typeof ESTADOS_FACTURA)[number];
/** Lo que alguien tiene que atender. */
export const POR_ATENDER: readonly EstadoFactura[] = ['pendiente', 'por_cancelar'];

/** `anular_ticket`: se anuló el ticket; sin factura hecha ya no se hace, y con ella hay que cancelarla ante el SAT (`cancelar_sat`). */
export type AccionFactura = 'hacer' | 'rechazar' | 'cancelar_sat' | 'anular_ticket';
const TRANSICIONES: Record<EstadoFactura, Partial<Record<AccionFactura, EstadoFactura>>> = {
  pendiente: { hacer: 'hecha', rechazar: 'rechazada', anular_ticket: 'cancelada' },
  hecha: { anular_ticket: 'por_cancelar' },
  por_cancelar: { cancelar_sat: 'cancelada' },
  rechazada: {},
  cancelada: {},
};

/** El estado en que queda, o nulo si esa acción no aplica. */
export const siguienteEstadoFactura = (estado: EstadoFactura, accion: AccionFactura): EstadoFactura | null => TRANSICIONES[estado][accion] ?? null;
