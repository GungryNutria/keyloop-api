import {
  armarCarga,
  CATEGORIAS_POR_OMISION,
  diferenciasCarga,
  ENCABEZADOS_CARGA,
  PanelPersona,
  TagDeCarga,
} from './carga-panel';
import { estadoAdminDesdeEstatus, claveAgrupacionTitular, motivoDesdeEstatus, pagadoHastaDesdeColumnas } from './precalculo-inovaccess';
import { validarRfc } from './rfc';
import { claveCortaLibre, claveUnidad, derivarUnidad, normalizarInterior, normalizarTexto, normalizarUnidad } from './unidad';

describe('unidad', () => {
  const calles = [{ nombreNorm: 'calle uno', claveCorta: 'Uno' }];
  it('normaliza y arma la clave UNO-B-204', () => {
    expect(normalizarUnidad({ calle: '  Calle  UNO ', edificio: 'Torre B', interior: '0204' }, calles)).toEqual({
      ok: true,
      calleNorm: 'calle uno',
      edificioNorm: 'b',
      interiorNorm: '204',
      clave: 'UNO-B-204',
    });
  });
  it('las mismas unidades escritas distinto dan la misma clave', () => {
    const a = normalizarUnidad({ calle: 'calle uno', edificio: 'torre b', interior: 'Depto 204' }, calles);
    const b = normalizarUnidad({ calle: 'CALLE UNO', edificio: 'B', interior: '204' }, calles);
    expect(a).toEqual(b);
  });
  it('sin edificio se omite; quita acentos y ceros a la izquierda', () => {
    expect(normalizarUnidad({ calle: 'Calle Uno', interior: '012' }, calles)).toMatchObject({ clave: 'UNO-12' });
    expect(normalizarTexto('Árbol  Ñandú')).toBe('arbol nandu');
    expect(normalizarInterior('0')).toBe('0');
    expect(claveUnidad('uno', 'b c', '4')).toBe('UNO-BC-4');
  });
  it('rechaza calles que no están en el catálogo e interiores vacíos', () => {
    expect(normalizarUnidad({ calle: 'Otra', interior: '1' }, calles)).toEqual({ ok: false, motivo: 'CALLE_NO_ENCONTRADA' });
    expect(normalizarUnidad({ calle: 'Calle Uno', interior: ' ' }, calles)).toEqual({ ok: false, motivo: 'INTERIOR_VACIO' });
  });
});

describe('rfc', () => {
  it('AC-93: acepta moral y física; rechaza corto, mal formado y numérico', () => {
    expect(validarRfc('JDE010101AB1')).toEqual({ valido: true, rfc: 'JDE010101AB1', tipo: 'moral' });
    expect(validarRfc(' ejem010101ab1 ')).toEqual({ valido: true, rfc: 'EJEM010101AB1', tipo: 'fisica' });
    expect(validarRfc('JDE0101').valido).toBe(false);
    expect(validarRfc('JDE01010AB1').valido).toBe(false);
    expect(validarRfc('1234567890123').valido).toBe(false);
    expect(validarRfc('JDE011301AB1').valido).toBe(false); // mes 13
  });
});

describe('carga al panel', () => {
  const tags = (titularId: string, tipo: TagDeCarga['tipo'], n: number, desde = 1): TagDeCarga[] =>
    Array.from({ length: n }, (_, i) => ({ titularId, tipo, numero: String(10000000 + desde + i) }));

  it('AC-49 / 017 S-5: filas con el formato de la plantilla del panel, sin nombre del titular', () => {
    const { filas } = armarCarga(tags('maria', 'residente', 2), 'DEMO', []);
    expect(filas).toEqual([
      {
        '*Person ID': '1000001',
        '*Organization': 'DEMO/Residente',
        '*Person Name': 'Residente 1000001',
        'Card No.': '10000001;10000002',
        Contact: '',
        Email: '',
        '*Gender': 1,
        'Room No.': 1,
        'Effective Time': '',
        'Expiry Time': '',
        'Floor No.': '',
      },
    ]);
    expect(Object.keys(filas[0])).toEqual([...ENCABEZADOS_CARGA]);
    expect(ENCABEZADOS_CARGA.slice(-2)).toEqual(['Room No.', 'Floor No.']);
  });

  it('017 S-5: Person Name = prefijo del tipo + el Person ID sin ceros a la izquierda', () => {
    const previas: PanelPersona[] = [{ titularId: 'a', bloque: 0, personId: 45837 }];
    const { filas } = armarCarga([...tags('a', 'residente', 1), ...tags('b', 'escolar', 1, 5)], 'DEMO', previas);
    expect(filas.map((f) => [f['*Person ID'], f['*Person Name']])).toEqual([
      ['0045837', 'Residente 45837'],
      ['1000001', 'Escuelas 1000001'],
    ]);
  });

  it('bloques de 5: 7 TAGs son dos filas con distinto Person ID', () => {
    const { filas } = armarCarga(tags('maria', 'proveedor', 7), 'DEMO', []);
    expect(filas.map((f) => f['Card No.'].split(';').length)).toEqual([5, 2]);
    expect(new Set(filas.map((f) => f['*Person ID'])).size).toBe(2);
    expect(filas[0]['*Organization']).toBe('DEMO/Proveedor');
  });

  it('AC-50: los Person ID y Person Name se conservan entre cargas', () => {
    const lista = [...tags('a', 'residente', 1), ...tags('b', 'escolar', 1, 5)];
    const primera = armarCarga(lista, 'DEMO', []);
    const segunda = armarCarga(lista, 'DEMO', primera.personasNuevas);
    expect(segunda.filas).toEqual(primera.filas);
    expect(segunda.personasNuevas).toEqual([]);
    expect(primera.filas[1]['*Person Name']).toBe('Escuelas 1000002');
  });

  it('una persona nueva toma el siguiente número', () => {
    const previas: PanelPersona[] = [{ titularId: 'a', bloque: 0, personId: 1000050 }];
    const { filas, personasNuevas } = armarCarga([...tags('a', 'residente', 1), ...tags('c', 'visita_programada', 1, 9)], 'DEMO', previas, CATEGORIAS_POR_OMISION);
    expect(personasNuevas).toEqual([{ titularId: 'c', bloque: 0, personId: 1000051 }]);
    expect(filas[1]).toMatchObject({ '*Organization': 'DEMO/Visitas Programadas', '*Person Name': 'VPIA 1000051' });
  });

  it('falla si se agota la numeración', () => {
    const agotadas: PanelPersona[] = [{ titularId: 'x', bloque: 0, personId: 9_999_999 }];
    expect(() => armarCarga(tags('a', 'residente', 1), 'DEMO', agotadas)).toThrow(RangeError);
  });

  it('REQ-70: altas y bajas contra la carga anterior', () => {
    expect(diferenciasCarga(['1', '2', '3'], ['2', '3', '4'])).toEqual({ entran: ['4'], salen: ['1'] });
  });
});

describe('precálculo de INOVACCESS', () => {
  it('pagado hasta = primer mes con pago + MESES − 1', () => {
    expect(pagadoHastaDesdeColumnas({ '2026-01': 0, '2026-02': 2, '2026-05': 1 })).toBe('2026-04');
    expect(pagadoHastaDesdeColumnas({ '2026-10': 3 })).toBe('2026-12');
  });
  it('sin pagos queda vacío (SIN PAGO)', () => {
    expect(pagadoHastaDesdeColumnas({})).toBeNull();
    expect(pagadoHastaDesdeColumnas({ '2026-01': 0, '2026-02': NaN })).toBeNull();
  });
  it('ESTATUS (spec 017, D-7): SACAR y CANCELAR → cancelado; solo SACAR lleva motivo sacado; lo demás es activo', () => {
    expect(estadoAdminDesdeEstatus('SACAR')).toBe('cancelado');
    expect(estadoAdminDesdeEstatus(' Cancelar ')).toBe('cancelado');
    expect(estadoAdminDesdeEstatus('ACTIVO')).toBe('activo');
    expect([motivoDesdeEstatus(' sacar '), motivoDesdeEstatus('CANCELAR'), motivoDesdeEstatus('OK')]).toEqual(['sacado', null, null]);
  });
  it('agrupa titulares por nombre y teléfono normalizados', () => {
    expect(claveAgrupacionTitular('María  Ejemplo', '871 000-0001')).toBe(claveAgrupacionTitular('maria ejemplo', '8710000001'));
  });
});

describe('domicilios (spec 058)', () => {
  it('la clave y la búsqueda de una casa salen de su calle, su edificio y su interior', () => {
    const calle = { nombre: 'Prol. Jacarandá', claveCorta: 'PJ' };
    expect(derivarUnidad(calle, 'Torre Álamo', 'Depto 0204')).toEqual({ clave: 'PJ-ALAMO-204', busqueda: 'prol. jacaranda alamo 204' });
    expect(derivarUnidad(calle, null, '7')).toEqual({ clave: 'PJ-7', busqueda: 'prol. jacaranda 7' });
  });

  it('la clave corta de una calle nueva no repite otra y nunca pasa de 10', () => {
    expect(claveCortaLibre('Prol Jacaranda', new Set())).toBe('PROLJACARA');
    expect(claveCortaLibre('Olivo', new Set(['OLIVO', 'OLIVO2']))).toBe('OLIVO3');
    expect(claveCortaLibre('Prol Jacaranda', new Set(['PROLJACARA']))).toBe('PROLJACAR2');
    expect(claveCortaLibre('¿?', new Set())).toBe('CALLE');
  });
});
