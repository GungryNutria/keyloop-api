import { ivaCentavos } from './dinero';
import { aceptaFactura, normalizarFiscales, normalizarFolioFiscal, REGIMENES, siguienteEstadoFactura, USOS } from './datos-fiscales';

const ANA = { rfc: 'PUAA900101AB1', razonSocial: 'Ana Prueba', regimenFiscal: '605', codigoPostal: '27000', usoCfdi: 'S01', correo: 'ana@ejemplo.test' };
const errores = (x: object) => {
  const r = normalizarFiscales({ ...ANA, ...x });
  return r.valido ? [] : r.campos.map((c) => [c.campo, c.codigo, c.mensaje]);
};

describe('datos fiscales (spec 044)', () => {
  it('limpia mayúsculas y espacios', () => {
    expect(normalizarFiscales({ ...ANA, rfc: ' puaa900101ab1 ', razonSocial: '  Ana   Prueba ', correo: ' Ana@Ejemplo.test ' })).toEqual({ valido: true, datos: ANA });
  });

  it('cada campo dice qué le falta', () => {
    expect(errores({ rfc: 'ABC' })).toEqual([['rfc', 'invalido', 'El RFC lleva 13 letras y números, o 12 si es empresa.']]);
    for (const rfc of ['XAXX010101000', 'xexx010101000']) expect(errores({ rfc })).toEqual([['rfc', 'generico', 'Ese RFC es genérico: escribe el de la persona.']]);
    expect(errores({ razonSocial: ' ' })).toEqual([['razonSocial', 'requerido', 'Falta el nombre.']]);
    for (const regimenFiscal of ['', '999']) expect(errores({ regimenFiscal })).toEqual([['regimenFiscal', regimenFiscal ? 'invalido' : 'requerido', 'Elige el régimen.']]);
    expect(errores({ regimenFiscal: '601', usoCfdi: 'G03' })).toEqual([['regimenFiscal', 'incompatible', 'El régimen 601 no es para una persona. Elige otro.']]);
    expect(errores({ rfc: 'JDE010101AB1' })).toEqual([['regimenFiscal', 'incompatible', 'El régimen 605 no es para una empresa. Elige otro.']]);
    for (const codigoPostal of ['2700', '27000A', '']) expect(errores({ codigoPostal })[0]).toEqual(['codigoPostal', codigoPostal ? 'invalido' : 'requerido', 'Escribe los 5 números.']);
    for (const usoCfdi of ['', 'Z99', 'CP01']) expect(errores({ usoCfdi })[0]?.[2]).toBe('Elige el uso.');
    expect(errores({ usoCfdi: 'G03' })).toEqual([['usoCfdi', 'incompatible', 'No va con el régimen 605. Elige S01 · Sin efectos fiscales.']]);
    expect(errores({ correo: null })).toEqual([['correo', 'requerido', 'Falta el correo para la factura.']]);
    expect(errores({ correo: 'no-es' })).toEqual([['correo', 'invalido', 'El correo no tiene un formato válido.']]);
    expect(normalizarFiscales({}).valido).toBe(false);
  });

  it('catálogos: S01 va con todos los regímenes y ningún uso apunta a un régimen que no existe', () => {
    const claves = REGIMENES.map((r) => r.clave);
    expect([claves.length, USOS.length]).toEqual([19, 22]);
    expect([...(USOS.find((u) => u.clave === 'S01')?.regimenes ?? [])].sort()).toEqual([...claves].sort());
    for (const u of USOS) expect([u.clave, u.regimenes.filter((r) => !claves.includes(r))]).toEqual([u.clave, []]);
    for (const r of REGIMENES) expect([r.clave, r.fisica || r.moral]).toEqual([r.clave, true]);
  });

  it('solo residente y proveedor piden factura', () => {
    expect(['residente', 'proveedor', 'escolar', 'visita_programada', 'personal_especial'].filter(aceptaFactura)).toEqual(['residente', 'proveedor']);
  });

  it('el folio fiscal se pega con o sin guiones, en mayúsculas o minúsculas', () => {
    const bien = 'AAAA1111-BB22-CC33-DD44-EEEE55556666';
    for (const x of [bien, bien.toLowerCase(), bien.replace(/-/g, ''), ` ${bien} `]) expect(normalizarFolioFiscal(x)).toBe(bien);
    for (const x of ['', 'AAAA', `${bien}0`, bien.replace('AAAA', 'ZZZZ')]) expect(normalizarFolioFiscal(x)).toBeNull();
  });

  it('estados: qué se puede hacer desde cada uno y qué pasa al anular el ticket', () => {
    const acciones = ['hacer', 'rechazar', 'cancelar_sat', 'anular_ticket'] as const;
    const tabla = (['pendiente', 'hecha', 'rechazada', 'cancelada', 'por_cancelar'] as const).map((e) => [e, ...acciones.map((a) => siguienteEstadoFactura(e, a))]);
    expect(tabla).toEqual([
      ['pendiente', 'hecha', 'rechazada', null, 'cancelada'],
      ['hecha', null, null, null, 'por_cancelar'],
      ['rechazada', null, null, null, null],
      ['cancelada', null, null, null, null],
      ['por_cancelar', null, null, 'cancelada', null],
    ]);
  });
});

/** IVA del 16 % sobre la base completa, una vez, en centavos (mitad hacia arriba). */
describe('tabla de IVA (spec 044)', () => {
  it.each([
    [1, 1600, 0], [3, 1600, 0], [4, 1600, 1], [9_000, 1600, 1_440], [11_500, 1600, 1_840], [27_000, 1600, 4_320], [54_000, 1600, 8_640], [99_000, 1600, 15_840], [33_333, 1600, 5_333], [9_999, 1600, 1_600], [9_000, 800, 720],
  ])('base %i al %i bp: IVA %i', (base, bp, iva) => expect(ivaCentavos(base, bp)).toBe(iva));

  it('una vez sobre la suma y no por renglón: 3 × $0.03 da 1 centavo, no 0', () => {
    expect([ivaCentavos(9, 1600), 3 * ivaCentavos(3, 1600)]).toEqual([1, 0]);
  });
});
