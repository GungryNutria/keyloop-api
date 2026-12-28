import { archivosAceptados, archivosFaltantes, archivosRequeridos, revisarPdf } from './documentos';

describe('archivos del titular (spec 045)', () => {
  it('lo que se pide depende del tipo y de la tenencia', () => {
    expect(archivosRequeridos('residente', 'propietario')).toEqual(['ine', 'comprobante_domicilio']);
    expect(archivosRequeridos('residente', 'inquilino')).toEqual(['ine', 'comprobante_domicilio', 'contrato_arrendamiento']);
    expect(archivosRequeridos('residente', null)).toEqual(['ine', 'comprobante_domicilio']); // sin saberlo no se le pide el contrato
    for (const tipo of ['proveedor', 'escolar', 'personal_especial', 'visita_programada']) expect([tipo, archivosRequeridos(tipo, 'inquilino')]).toEqual([tipo, []]);
  });

  it('solo se reciben los que pueden hacer falta: el contrato, no de un propietario; de los demás tipos, ninguno', () => {
    expect(archivosAceptados('residente', 'propietario')).toEqual(['ine', 'comprobante_domicilio']);
    for (const tenencia of ['inquilino', null]) expect(archivosAceptados('residente', tenencia)).toEqual(['ine', 'comprobante_domicilio', 'contrato_arrendamiento']);
    expect(archivosAceptados('proveedor', null)).toEqual([]);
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
