import { ajustarTexto, encajarTrazo, estaFirmado, firmaDocumentos, matrizVisible, minimaExigida, paraFuente, revisarCampos, revisarTrazo, sinMarcar } from './firma-pdf';

const firma = { tipo: 'firma' as const, pagina: 1, x: 0.1, y: 0.8, ancho: 0.3, alto: 0.08 };

describe('quién firma y qué le falta (spec 045, G3b)', () => {
  it('residente, proveedor y escolar; especial y visita, nada', () => {
    expect(['residente', 'proveedor', 'escolar', 'personal_especial', 'visita_programada'].filter(firmaDocumentos)).toEqual(['residente', 'proveedor', 'escolar']);
  });

  it('una versión nueva solo se vuelve a firmar si lo exige; saltarse una que lo exigía cuenta', () => {
    const v = (...exige: boolean[]) => exige.map((e, i) => ({ version: i + 1, exigeFirmarOtraVez: e }));
    expect([minimaExigida(v(false)), minimaExigida(v(false, false)), minimaExigida(v(false, true)), minimaExigida(v(false, true, false))]).toEqual([1, 1, 2, 2]);
    expect([estaFirmado([], v(false)), estaFirmado([1], v(false, false)), estaFirmado([1], v(false, true)), estaFirmado([1], v(false, true, false)), estaFirmado([1, 2], v(false, true, false))]).toEqual([false, true, false, false, true]);
  });
});

describe('recuadros', () => {
  it('van dentro de la hoja, en una página que existe, con tamaño visible y a lo más 20', () => {
    expect(revisarCampos([firma, { ...firma, tipo: 'nombre', x: 0.7 }], 2)).toEqual([]);
    const mal = [{ ...firma, x: 0.8 }, { ...firma, y: 0.95 }, { ...firma, pagina: 3 }, { ...firma, ancho: 0.001 }, { ...firma, x: Number.NaN }];
    expect(revisarCampos(mal, 2).map((e) => [e.campo, e.codigo])).toEqual([['campos.0', 'fuera_de_la_hoja'], ['campos.1', 'fuera_de_la_hoja'], ['campos.2', 'pagina'], ['campos.3', 'muy_chico'], ['campos.4', 'fuera_de_la_hoja']]);
    expect(revisarCampos(Array(21).fill(firma), 1)).toEqual([expect.objectContaining({ campo: 'campos', codigo: 'demasiados' })]);
  });

  it('dice cuáles de los cinco faltan por marcar', () => {
    expect(sinMarcar([])).toEqual(['firma', 'nombre', 'fecha', 'domicilio', 'atendio']);
    expect(sinMarcar([firma, { ...firma, tipo: 'atendio' }, { ...firma, tipo: 'nombre' }])).toEqual(['fecha', 'domicilio']);
  });

  it('la matriz lleva las esquinas de lo que se ve a la hoja, con giro y recorte', () => {
    const hoja = { x: 10, y: 20, ancho: 600, alto: 800 };
    const punto = (giro: number, u: number, v: number) => {
      const [a, b, c, d, e, f] = matrizVisible(hoja, giro);
      return [a * u + c * v + e, b * u + d * v + f];
    };
    // Abajo a la izquierda de lo que se ve.
    expect([0, 90, 180, 270].map((g) => punto(g, 0, 0))).toEqual([[10, 20], [610, 20], [610, 820], [10, 820]]);
    // Arriba a la derecha (con 90 y 270, lo que se ve mide 800 × 600).
    expect([punto(0, 600, 800), punto(90, 800, 600), punto(180, 600, 800), punto(270, 800, 600)]).toEqual([[610, 820], [10, 820], [10, 20], [610, 20]]);
    expect([matrizVisible(hoja, -90), matrizVisible(hoja, 450)]).toEqual([matrizVisible(hoja, 270), matrizVisible(hoja, 90)]);
  });
});

describe('trazo', () => {
  const bien = { ancho: 400, alto: 200, lineas: [[[20, 100], [120, 60.5], [380, 150]], [[200, 20], [200, 180]]] };
  it('acepta números dentro del recuadro', () => expect(revisarTrazo(bien)).toEqual(bien));
  it('rechaza el vacío, el punto, el enorme y lo que no son números', () => {
    const malos: unknown[] = [
      null, 'x', {}, { ...bien, lineas: [] }, { ...bien, lineas: [[]] }, { ...bien, lineas: [[[5, 5]]] }, { ...bien, lineas: [[[5, 5], [6, 6]]] }, { ...bien, lineas: [[['1', 2], [300, 100]]] },
      { ...bien, lineas: [[[Number.NaN, 2], [300, 100]]] }, { ...bien, lineas: [[[0, 0], [401, 100]]] }, { ...bien, lineas: [[[-1, 0], [300, 100]]] }, { ...bien, lineas: [[[0, 0, 9], [300, 100]]] }, { ...bien, ancho: 0 }, { ...bien, ancho: 1e9 },
      { ...bien, lineas: [Array.from({ length: 5001 }, (_, i) => [i % 400, i % 200])] }, { ...bien, lineas: Array(301).fill([[0, 0], [300, 100]]) },
    ];
    expect(malos.map(revisarTrazo)).toEqual(malos.map(() => null));
  });
  it('se dibuja centrado, sin deformarse, con lo de arriba arriba', () => {
    expect(encajarTrazo({ ancho: 100, alto: 100, lineas: [[[10, 10], [50, 30]]] }, 200, 200)).toEqual([[[0, 150], [200, 50]]]);
  });
});

describe('texto', () => {
  const medir = (t: string, tamano: number) => t.length * tamano * 0.5;
  it('baja de tamaño o de renglón hasta caber completo', () => {
    expect(ajustarTexto('Ana', 200, 20, medir)).toEqual({ tamano: 12, lineas: ['Ana'] });
    const largo = 'Calle de los Robles Grandes 1234, edificio B, int. 402, Demo Norte';
    const r = ajustarTexto(largo, 120, 24, medir);
    expect(r.lineas.join(' ')).toBe(largo);
    for (const l of r.lineas) expect(medir(l, r.tamano)).toBeLessThanOrEqual(120);
    expect(r.lineas.length * r.tamano * 1.15).toBeLessThanOrEqual(24.001);
    expect(ajustarTexto('X'.repeat(200), 50, 8, medir).lineas.join('')).toBe('X'.repeat(200));
  });
  it('conserva los acentos y cambia lo que la fuente no tiene por lo más parecido', () => {
    const juego = new Set([...' ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyzáéíóúñÑüÜ?-'].map((c) => c.codePointAt(0) as number));
    expect(paraFuente('José Ñandú', juego)).toBe('José Ñandú');
    expect(paraFuente('Zoé Łucja Đặng\n Ngô 李 😀', juego)).toBe('Zoé Lucja Dang Ngo ? ?');
  });
});
