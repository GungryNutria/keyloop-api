import type { RenglonVistaDto } from '../cobro.dto';
import { armarTicket, EntradaTicket, rangoMeses, telefonoLegible } from './ticket-imprimible';

const mensual = (tagId: string, numero: string, desde: string, hasta: string, meses: number): RenglonVistaDto => ({
  tipo: 'mensual', tagId, numero, sinNumero: false, desdeMes: desde, hastaMes: hasta, mesesCubiertos: meses, mesesCobrados: meses, mesesRegalo: 0, cantidadRegalo: 0, vigenteHasta: null, cantidad: 1, precioUnitarioCentavos: 9000, importeCentavos: 9000 * meses,
});
const anual = (tagId: string, numero: string): RenglonVistaDto => ({ ...mensual(tagId, numero, '2027-01', '2027-12', 12), tipo: 'anual', importeCentavos: 99000 });

const base: EntradaTicket = {
  formato: '80mm', privada: 'Demo Norte', logo: null, folio: 40251, fecha: '6 dic 2026 11:05', creadoEn: new Date('2026-12-06T17:05:00Z'), anulado: null,
  titular: { tipo: 'residente', nombre: 'María Ejemplo', razonSocial: null, escuela: null, alumno: null, celular: '5555500101' },
  domicilio: { calle: 'Roble 12', edificio: 'A', interior: '101' }, fiscal: null, metodo: 'efectivo', referencia: null,
  renglones: [mensual('a', '10000001', '2026-12', '2027-02', 3), mensual('b', '10000002', '2026-12', '2027-02', 3)],
  reemplazos: new Map(), creados: [], vehiculos: new Map([['a', 'Versa gris']]), ciclo: null,
  ajusteCentavos: 0, descuentoCentavos: 0, baseIvaCentavos: 54000, ivaBp: 1600, ivaCentavos: 0, totalCentavos: 54000, observaciones: null, cajero: 'caja.norte',
  agradecimiento: null, emergencia: '5555500100', publicidad: 'HOLA\nANUNCIATE', diaInicio: 1,
};
const marcados = (t: ReturnType<typeof armarTicket>) => (t.periodo?.marcados ?? []).flatMap((m, i) => (m ? [i + 1] : []));

describe('formato de fechas y teléfonos del ticket', () => {
  it('rangoMeses lleva el año una vez si es el mismo y dos si cruza', () => {
    expect([rangoMeses('2026-12-01', '2026-12-01'), rangoMeses('2026-10', '2026-12'), rangoMeses('2026-12', '2027-02'), rangoMeses('2027-01', '2027-12')]).toEqual(['dic 2026', 'oct a dic 2026', 'dic 2026 a feb 2027', 'ene a dic 2027']);
  });
  it('telefonoLegible', () => {
    expect([telefonoLegible('5555500100'), telefonoLegible('8710000099'), telefonoLegible('12')]).toEqual(['55 5550 0100', '871 000 0099', '12']);
  });
});

describe('armarTicket: variantes y regla de la cuadrícula (FX-9, REQ-31 a REQ-34)', () => {
  it('AC-29: periodo que cruza de año conserva la cuadrícula, con enero, febrero y diciembre marcados', () => {
    const t = armarTicket(base);
    expect([t.periodo?.texto, marcados(t), t.numeroDeTags, t.anualidad]).toEqual(['dic 2026 a feb 2027', [1, 2, 12], 2, false]);
    expect(t.importes).toEqual([{ etiqueta: '6 mensualidades', valor: '$540.00' }]);
    expect(t.tarjetas).toEqual(['10000001 · Versa gris', '10000002']);
  });

  it('AC-30 y AC-UX-19: periodos distintos o más de 12 meses no llevan cuadrícula y cada TAG lleva su periodo con año', () => {
    const distintos = armarTicket({ ...base, renglones: [mensual('a', '10000001', '2026-12', '2026-12', 1), mensual('b', '10000002', '2026-10', '2026-12', 3)] });
    expect([distintos.periodo, distintos.tarjetas, distintos.importes[0].etiqueta]).toEqual([null, ['10000001 · Versa gris · dic 2026', '10000002 · oct a dic 2026'], 'Mensualidades']);
    const largo = armarTicket({ ...base, renglones: [mensual('a', '10000001', '2026-12', '2027-12', 13)] });
    expect([largo.periodo, largo.tarjetas[0]]).toEqual([null, '10000001 · Versa gris · dic 2026 a dic 2027']);
  });

  it('anualidad: casilla marcada, los 12 meses marcados y el periodo con años', () => {
    const t = armarTicket({ ...base, renglones: [anual('a', '10000001'), anual('b', '10000002')], totalCentavos: 198000 });
    expect([t.anualidad, marcados(t), t.periodo?.texto, t.importes]).toEqual([true, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], 'ene a dic 2027', [{ etiqueta: 'Anualidad x2', valor: '$1,980.00' }]]);
  });

  it('REQ-33: proveedor sin razón social lleva "Nombre"', () => {
    const t = armarTicket({ ...base, titular: { ...base.titular, tipo: 'proveedor', nombre: 'Taller', razonSocial: null }, domicilio: null });
    expect(t.datos).toEqual([{ etiqueta: 'Nombre', valor: 'Taller' }]);
  });

  it('anualidad con adeudo: sin periodo ni cuadrícula, anualidad marcada y la tarjeta con el rango completo', () => {
    const adeudo = mensual('a', '10000001', '2026-09', '2026-11', 3);
    const anualidad = { ...anual('a', '10000001'), desdeMes: '2026-12', hastaMes: '2027-11' };
    const t = armarTicket({ ...base, renglones: [adeudo, anualidad], totalCentavos: 126000 });
    expect([t.anualidad, t.periodo, t.tarjetas]).toEqual([true, null, ['10000001 · Versa gris · sep 2026 a nov 2027']]);
  });

  it('AC-31 proveedor: razón social y RFC, sin casilla de anualidad ni calle', () => {
    const t = armarTicket({ ...base, titular: { ...base.titular, tipo: 'proveedor', nombre: 'Taller', razonSocial: 'Taller SA' }, domicilio: null, fiscal: { rfc: 'TEJ010101AB1', razonSocial: 'Taller SA' } });
    expect([t.datos.map((d) => d.etiqueta), t.anualidad]).toEqual([['Razón social', 'RFC'], null]);
  });

  it('AC-31 escolar: escuela, alumno, ciclo y "Vigente hasta" en lugar de la cuadrícula', () => {
    const ciclo: RenglonVistaDto = { ...mensual('a', '10000060', '2026-08', '2027-07', 12), tipo: 'ciclo', desdeMes: null, hastaMes: null, vigenteHasta: '2027-07-31', importeCentavos: 360000 };
    const t = armarTicket({ ...base, titular: { ...base.titular, tipo: 'escolar', escuela: 'Colegio Demo', alumno: 'Luis Demo' }, domicilio: null, renglones: [ciclo], ciclo: '2026-2027', totalCentavos: 360000 });
    expect(t.datos.map((d) => d.etiqueta)).toEqual(['Nombre', 'Escuela', 'Alumno']);
    expect([t.periodo, t.ciclo, t.importes, t.tarjetas, t.anualidad]).toEqual([
      null, [{ etiqueta: 'Ciclo escolar', valor: '2026-2027' }, { etiqueta: 'Vigente hasta', valor: '31 jul 2027' }], [{ etiqueta: 'Ciclo escolar', valor: '$3,600.00' }], ['10000060 · Hijo: Luis Demo'], null,
    ]);
  });

  it('REQ-33 y REQ-13: sin domicilio ni teléfono provisional los datos vacíos no se imprimen', () => {
    const t = armarTicket({ ...base, domicilio: { calle: 'Roble 12', edificio: null, interior: '' }, titular: { ...base.titular, celular: null } });
    expect(t.datos.map((d) => d.etiqueta)).toEqual(['Nombre', 'Calle']);
  });

  it('AC-32: sin publicidad ni teléfono de emergencia esos bloques salen vacíos; el agradecimiento queda', () => {
    const t = armarTicket({ ...base, publicidad: '  ', emergencia: null });
    expect([t.publicidad, t.emergencia, t.agradecimiento]).toEqual([[], null, '¡Muchas gracias por tu pago!']);
    expect(armarTicket({ ...base, publicidad: 'A\r\nB' }).publicidad).toEqual(['A', 'B']);
  });

  it('reposición: los meses del TAG anterior se imprimen con el número nuevo, sin repetir', () => {
    const repo: RenglonVistaDto = { tipo: 'reposicion', tagId: 'n', numero: '10000778', sinNumero: false, desdeMes: null, hastaMes: null, mesesCubiertos: null, mesesCobrados: null, mesesRegalo: 0, cantidadRegalo: 0, vigenteHasta: null, cantidad: 1, precioUnitarioCentavos: 15000, importeCentavos: 15000 };
    const t = armarTicket({ ...base, renglones: [mensual('a', '10000001', '2026-12', '2026-12', 1), repo], reemplazos: new Map([['a', '10000778']]), creados: ['10000778'], totalCentavos: 24000 });
    expect([t.tarjetas, t.numeroDeTags, t.importes.map((i) => i.etiqueta)]).toEqual([['10000778 · Versa gris'], 1, ['1 mensualidad', 'Reposición']]);
  });

  it('importes: ajuste, extras, descuento y, con IVA, subtotal e IVA; la suma de lo impreso es el total', () => {
    const extra = (tipo: RenglonVistaDto['tipo'], cantidad: number, importe: number): RenglonVistaDto => ({ ...mensual('', '', '2026-12', '2026-12', 1), tipo, tagId: null, numero: null, desdeMes: null, hastaMes: null, mesesCubiertos: null, mesesCobrados: null, cantidad, importeCentavos: importe });
    const t = armarTicket({
      ...base, renglones: [mensual('a', '10000001', '2026-12', '2026-12', 1), extra('nuevo_tag', 2, 30000), extra('porta_tag', 1, 5000)],
      ajusteCentavos: 1000, descuentoCentavos: 2000, baseIvaCentavos: 43000, ivaCentavos: 6880, totalCentavos: 49880,
    });
    expect(t.importes).toEqual([
      { etiqueta: '1 mensualidad', valor: '$90.00' }, { etiqueta: 'Otros o anterior', valor: '$10.00' }, { etiqueta: 'TAG nuevo x2', valor: '$300.00' }, { etiqueta: 'Porta tag', valor: '$50.00' },
      { etiqueta: 'Descuento', valor: '-$20.00' }, { etiqueta: 'Subtotal', valor: '$430.00' }, { etiqueta: 'IVA 16%', valor: '$68.80' },
    ]);
  });

  it('spec 033 (AC-9): el porta TAG regalado va en su línea "(promo)" con $0.00, el suelto aparte, y los importes suman el total', () => {
    const porta = (cantidad: number, importe: number, regalo: number): RenglonVistaDto => ({
      ...mensual('', '', '2026-12', '2026-12', 1), tipo: 'porta_tag', tagId: null, numero: null, desdeMes: null, hastaMes: null, mesesCubiertos: null, mesesCobrados: null,
      cantidad, precioUnitarioCentavos: 3000, importeCentavos: importe, cantidadRegalo: regalo,
    });
    const centavos = (valor: string) => Math.round(Number(valor.replace(/[^0-9.]/g, '')) * 100);
    // El total sale de los renglones y los importes impresos deben sumarlo (REQ-31: sin IVA ni descuento aquí).
    const con = (...ps: RenglonVistaDto[]) => {
      const renglones = [mensual('a', '10000001', '2026-12', '2026-12', 1), ...ps];
      const total = renglones.reduce((s, r) => s + r.importeCentavos, 0);
      const t = armarTicket({ ...base, renglones, baseIvaCentavos: total, totalCentavos: total });
      expect(t.importes.reduce((s, i) => s + centavos(i.valor), 0)).toBe(centavos(t.total));
      expect(centavos(t.total)).toBe(total);
      return t.importes;
    };
    expect(con(porta(1, 0, 1))).toEqual([{ etiqueta: '1 mensualidad', valor: '$90.00' }, { etiqueta: 'Porta tag (promo)', valor: '$0.00' }]);
    expect(con(porta(2, 0, 2), porta(1, 3000, 0))).toEqual([
      { etiqueta: '1 mensualidad', valor: '$90.00' }, { etiqueta: 'Porta tag x2 (promo)', valor: '$0.00' }, { etiqueta: 'Porta tag', valor: '$30.00' },
    ]);
    // Sin promo (ticket anterior a la 033 o con la promo apagada): una sola línea, como siempre.
    expect(con(porta(1, 3000, 0))).toEqual([{ etiqueta: '1 mensualidad', valor: '$90.00' }, { etiqueta: 'Porta tag', valor: '$30.00' }]);
    // Un porta TAG con tarifa en $0 no es regalo: sin "(promo)".
    expect(con({ ...porta(1, 0, 0), precioUnitarioCentavos: 0 })).toEqual([{ etiqueta: '1 mensualidad', valor: '$90.00' }, { etiqueta: 'Porta tag', valor: '$0.00' }]);
  });

  it('ANULADO: la fecha y el motivo van en Observaciones, después de las del ticket', () => {
    const t = armarTicket({ ...base, observaciones: 'Pago de prueba', anulado: { fecha: '7 dic 2026', motivo: 'cobro duplicado' } });
    expect([t.anulado, t.observaciones]).toEqual([true, ['Pago de prueba', 'Anulado 7 dic 2026', 'Motivo: cobro duplicado']]);
  });
});

describe('spec 007 (R-8, D-3, AC-11): línea "Cubre del…" con día de inicio distinto de 1', () => {
  const dic = [mensual('a', '10000001', '2026-12', '2026-12', 1), mensual('b', '10000002', '2026-12', '2026-12', 1)];
  const distintos = [mensual('a', '10000001', '2026-12', '2026-12', 1), mensual('b', '10000002', '2026-10', '2026-12', 3)];
  const ciclo: RenglonVistaDto = { ...mensual('a', '10000060', '2026-08', '2027-07', 12), tipo: 'ciclo', desdeMes: null, hastaMes: null, vigenteHasta: '2027-07-31', importeCentavos: 360000 };
  const escolar = { titular: { ...base.titular, tipo: 'escolar', escuela: 'Colegio Demo', alumno: 'Luis Demo' }, domicilio: null, renglones: [ciclo], ciclo: '2026-2027' };

  it('con cuadrícula: va bajo "Periodo" con las fechas reales del periodo', () => {
    const t = armarTicket({ ...base, renglones: dic, diaInicio: 15 });
    expect([t.periodo?.texto, t.cubre, t.tarjetas]).toEqual(['dic 2026', 'Cubre del 15/12/2026 al 15/01/2027', ['10000001 · Versa gris', '10000002']]);
    expect(armarTicket({ ...base, diaInicio: 28 }).cubre).toBe('Cubre del 28/12/2026 al 28/03/2027');
  });

  it('sin cuadrícula: segunda línea bajo cada TAG en "Tarjetas que paga"', () => {
    const t = armarTicket({ ...base, renglones: distintos, diaInicio: 15 });
    expect([t.periodo, t.cubre, t.tarjetas]).toEqual([null, null, ['10000001 · Versa gris · dic 2026\nCubre del 15/12/2026 al 15/01/2027', '10000002 · oct a dic 2026\nCubre del 15/10/2026 al 15/01/2027']]);
  });

  it('escolar: no lleva la línea (ya trae "Vigente hasta")', () => {
    const t = armarTicket({ ...base, ...escolar, diaInicio: 15 });
    expect([t.cubre, t.tarjetas]).toEqual([null, ['10000060 · Hijo: Luis Demo']]);
  });

  it('con día 1 no hay línea y lo impreso es igual en todas las variantes', () => {
    for (const e of [base, { ...base, renglones: dic }, { ...base, renglones: distintos }, { ...base, ...escolar }]) {
      const t = armarTicket({ ...e, diaInicio: 1 });
      expect(t.cubre).toBeNull();
      expect(t.tarjetas.some((x) => x.includes('Cubre'))).toBe(false);
    }
  });
});

describe('armarTicket: el pie con o sin cajero (spec 020)', () => {
  it('la caja lleva el cajero y la privada; el residente, solo la privada', () => {
    expect(armarTicket(base).pie).toBe('Cajero: caja.norte · Demo Norte');
    expect(armarTicket({ ...base, cajero: null }).pie).toBe('Demo Norte');
  });

  it('F2: un ticket cobrado en línea (sin cajero) dice «Pago en línea» en el pie y «En línea» como método, en las dos variantes', () => {
    const t = armarTicket({ ...base, metodo: 'en_linea', referencia: null, cajero: null });
    expect([t.pie, t.metodo]).toEqual(['Pago en línea · Demo Norte', 'En línea']);
  });
});

describe('armarTicket: cargo por servicio en línea (spec 025, T-1)', () => {
  it('un ticket SPEI lleva «Cargo por servicio en línea» y «Total pagado» aparte; el Total y los importes siguen siendo las cuotas', () => {
    const t = armarTicket({ ...base, metodo: 'en_linea', cajero: null, cargoServicioCentavos: 600 });
    expect([t.total, t.cargoServicio]).toEqual(['$540.00', { cargo: '$6.00', totalPagado: '$546.00' }]);
    expect(t.importes).toEqual(armarTicket(base).importes);
  });

  it('sin cargo (caja, tarjeta de la F2 o tickets viejos) no lleva el bloque', () => {
    expect([armarTicket(base).cargoServicio, armarTicket({ ...base, cargoServicioCentavos: 0 }).cargoServicio]).toEqual([null, null]);
  });
});
