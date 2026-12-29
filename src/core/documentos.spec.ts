import { archivosAceptados, archivosFaltantes, archivosRequeridos, borradoAtrasado, descripcionLimpia, hayAlerta, revisarPdf } from './documentos';

describe('archivos del titular (spec 045)', () => {
  it('lo que se pide depende del tipo y de la tenencia', () => {
    expect(archivosRequeridos('residente', 'propietario')).toEqual(['ine', 'comprobante_domicilio']);
    expect(archivosRequeridos('residente', 'inquilino')).toEqual(['ine', 'comprobante_domicilio', 'contrato_arrendamiento']);
    expect(archivosRequeridos('residente', null)).toEqual(['ine', 'comprobante_domicilio']); // sin saberlo no se le pide el contrato
    for (const tipo of ['proveedor', 'escolar', 'personal_especial', 'visita_programada']) expect([tipo, archivosRequeridos(tipo, 'inquilino')]).toEqual([tipo, []]);
  });

  it('solo se reciben los que pueden hacer falta (el contrato, no de un propietario) y, de cualquiera, adicionales (spec 050, A4)', () => {
    expect(archivosAceptados('residente', 'propietario')).toEqual(['ine', 'comprobante_domicilio', 'adicional']);
    for (const tenencia of ['inquilino', null]) expect(archivosAceptados('residente', tenencia)).toEqual(['ine', 'comprobante_domicilio', 'contrato_arrendamiento', 'adicional']);
    for (const tipo of ['proveedor', 'escolar', 'personal_especial', 'visita_programada']) expect([tipo, archivosAceptados(tipo, null)]).toEqual([tipo, ['adicional']]);
  });

  it('un adicional nunca hace falta', () => {
    expect(archivosFaltantes('residente', 'propietario', ['adicional'])).toEqual(['ine', 'comprobante_domicilio']);
    expect(archivosFaltantes('proveedor', null, [])).toEqual([]);
  });

  it('la descripción de un adicional queda en una línea, sin caracteres de control; vacía es nula', () => {
    expect(descripcionLimpia('  Carta\u0000 poder\n\tfirmada ')).toBe('Carta poder firmada');
    for (const x of ['', '   ', '\n\u0007', null, undefined]) expect(descripcionLimpia(x)).toBeNull();
  });

  it('lo que falta es lo pedido menos lo que ya está, en orden', () => {
    expect(archivosFaltantes('residente', 'inquilino', ['comprobante_domicilio'])).toEqual(['ine', 'contrato_arrendamiento']);
    expect(archivosFaltantes('residente', 'propietario', ['ine', 'comprobante_domicilio', 'contrato_arrendamiento'])).toEqual([]);
    expect(archivosFaltantes('escolar', null, [])).toEqual([]);
  });
});

describe('revisarPdf: decide el contenido, no el nombre ni el tipo que dice el navegador', () => {
  const pdf = (cuerpo = '', fin = '%%EOF\n') => Buffer.from(`%PDF-1.7\n${cuerpo}\ntrailer << /Size 1 >>\nstartxref\n0\n${fin}`, 'latin1');
  it('acepta uno normal', () => expect(revisarPdf(pdf())).toBeNull());
  it('rechaza lo que no empieza como PDF, el cortado y el vacío', () => {
    for (const x of [Buffer.from('<html><script>alert(1)</script></html>'), Buffer.concat([Buffer.from('<html>'), pdf()]), Buffer.from('PK\x03\x04'), Buffer.alloc(0), pdf('', '')]) expect(revisarPdf(x)).toBe('PDF_INVALIDO');
  });
  it('rechaza el que tiene contraseña', () => {
    expect(revisarPdf(pdf('trailer << /Encrypt 5 0 R >>'))).toBe('PDF_CON_CONTRASENA');
    expect(revisarPdf(pdf('(texto /EncryptMetadata)'))).toBeNull();
  });
});

describe('borrado programado: cuándo avisar (G6)', () => {
  it('si algo falló, si algo se pasó de tiempo o si el almacén es otro', () => {
    const c = (fallidos: number, vencidos: number) => ({ borrados: 9, fallidos, vencidos });
    expect([c(0, 0), c(1, 0), c(0, 1), 'almacen_equivocado' as const, 'ocupado' as const, 'apagado' as const].map(hayAlerta)).toEqual([false, true, true, true, false, false]);
  });
  it('si lleva más de 48 horas sin correr, o nunca ha corrido', () => {
    const ahora = new Date('2027-01-10T12:00:00Z');
    expect([null, new Date('2027-01-08T12:00:00Z'), new Date('2027-01-08T11:59:59Z')].map((u) => borradoAtrasado(u, ahora))).toEqual([true, false, true]);
  });
});
