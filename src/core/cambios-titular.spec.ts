import { avisoMovimiento, avisoOtraPersona, camposQueCambian, domicilio, type PosibleOtraPersona, valoresFinales, type ValoresTitular } from './cambios-titular';

describe('cambios de un titular al importar (spec 046)', () => {
  const nada: ValoresTitular = { nombre: null, celular: null, razonSocial: null, claveExterna: null, casa: null, correo: null, tenencia: null, conFactura: null, escuela: null, puesto: null, alumno: null, nivel: null, dependenciaMotivo: null, comentarios: null };
  const ana: ValoresTitular = { ...nada, nombre: 'Ana Prueba', claveExterna: 'A-1', casa: 'UNO-15', conFactura: true };

  it('lo que el archivo no trae se conserva, y se dice qué cambia: lo que se ve completo y los otros datos', () => {
    expect(valoresFinales({ ...nada, nombre: 'Ana P' }, ana)).toEqual({ ...ana, nombre: 'Ana P' });
    expect(valoresFinales({ ...nada, conFactura: false }, ana).conFactura).toBe(false);
    expect(camposQueCambian(ana, ana)).toEqual({ campos: [], otrosDatos: [] });
    expect(camposQueCambian(ana, { ...ana, casa: 'UNO-16', correo: 'a@ejemplo.test', conFactura: false, comentarios: 'x' })).toEqual({ campos: ['casa', 'correo'], otrosDatos: ['conFactura', 'comentarios'] });
  });

  it('la advertencia: por el TAG, por una clave con el TAG de otra persona, con casa nueva y de baja', () => {
    const x: PosibleOtraPersona = { actual: 'Ana Prueba', enBaja: false, nuevo: 'Importada Nueve', casaNueva: null, clave: 'X-9', tag: '10000003', tagAjeno: null, conserva: [] };
    expect(avisoOtraPersona(x)).toBe('El TAG 10000003 es de Ana Prueba. Al importar, esa persona pasará a llamarse Importada Nueve.');
    expect(avisoOtraPersona({ ...x, casaNueva: domicilio('Calle Uno', null, '15'), enBaja: true })).toBe('El TAG 10000003 es de Ana Prueba, que está dada de baja. Al importar, esa persona pasará a llamarse Importada Nueve y a vivir en Calle Uno 15.');
    const ajeno: PosibleOtraPersona = { ...x, clave: 'J-1', actual: 'José Muestra', tag: null, tagAjeno: { numero: '10000003', dueno: 'Ana Prueba' }, casaNueva: domicilio('Calle Uno', 'Torre B', '204') };
    expect(avisoOtraPersona(ajeno)).toBe('La clave J-1 es de José Muestra y el TAG 10000003 es de Ana Prueba. Al importar, José Muestra pasará a llamarse Importada Nueve y a vivir en Calle Uno, Torre B 204.');
    expect(avisoOtraPersona({ ...ajeno, enBaja: true, casaNueva: null })).toBe('La clave J-1 es de José Muestra, que está dada de baja, y el TAG 10000003 es de Ana Prueba. Al importar, José Muestra pasará a llamarse Importada Nueve.');
  });

  it('la advertencia dice lo que se queda con esa persona, solo lo que tiene', () => {
    const x: PosibleOtraPersona = { actual: 'Ana Prueba', enBaja: false, nuevo: 'Importada Nueve', casaNueva: null, clave: 'X-9', tag: '10000003', tagAjeno: null, conserva: ['datosFacturacion'] };
    expect(avisoOtraPersona(x)).toBe('El TAG 10000003 es de Ana Prueba. Al importar, esa persona pasará a llamarse Importada Nueve y conserva los datos de facturación de Ana Prueba.');
    expect(avisoOtraPersona({ ...x, casaNueva: 'Calle Uno 15' })).toBe('El TAG 10000003 es de Ana Prueba. Al importar, esa persona pasará a llamarse Importada Nueve y a vivir en Calle Uno 15, y conserva los datos de facturación de Ana Prueba.');
    const conserva = (d: PosibleOtraPersona['conserva']) => avisoOtraPersona({ ...x, conserva: d })?.split('Importada Nueve')[1];
    expect(conserva(['datosFacturacion', 'documentos', 'firmas'])).toBe(' y conserva los datos de facturación, los documentos y las firmas de Ana Prueba.');
    expect([conserva(['documentos', 'firmas']), conserva(['firmas']), conserva([])]).toEqual([' y conserva los documentos y las firmas de Ana Prueba.', ' y conserva las firmas de Ana Prueba.', '.']);
  });

  it('no hay advertencia si es el mismo nombre (sin contar mayúsculas, acentos ni espacios) o si su clave y sus TAGs coinciden', () => {
    const x: PosibleOtraPersona = { actual: 'Ana Prueba', enBaja: false, nuevo: 'x', casaNueva: null, clave: 'X-9', tag: '10000003', tagAjeno: null, conserva: [] };
    expect(['ANA PRUEBA', 'Ána  Prueba', ' ana prueba '].map((nuevo) => avisoOtraPersona({ ...x, nuevo }))).toEqual([null, null, null]);
    expect(avisoOtraPersona({ ...x, nuevo: 'Importada Nueve', tag: null })).toBeNull();
  });

  it('spec 047: el aviso de un TAG que cambia de persona, con hasta cuándo lo tenía pagado', () => {
    const x = { numero: '10000003', de: 'Ana Prueba', a: 'Importada Nueve' };
    expect(avisoMovimiento({ ...x, pagadoHasta: null })).toBe('El TAG 10000003 pasa de Ana Prueba a Importada Nueve.');
    expect(avisoMovimiento({ ...x, pagadoHasta: '2026-06' })).toBe('El TAG 10000003 pasa de Ana Prueba a Importada Nueve. Ana Prueba lo tenía pagado hasta jun 2026: esos meses no pasan, cuenta lo del archivo.');
  });
});
