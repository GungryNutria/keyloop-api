import { paginar, type Elemento, type Pagina } from './paginacion';

const bloque = (id: string, alto: number): Elemento => ({ tipo: 'bloque', id, alto });
const titulo = (id: string, alto = 10): Elemento => ({ tipo: 'titulo', id, alto });
const tabla = (id: string, filas: number, altoFila = 10, altoEncabezado = 10): Elemento => ({
  tipo: 'tabla',
  id,
  altoEncabezado,
  altosFilas: new Array<number>(filas).fill(altoFila),
});
/** Resumen legible: por página, `id` o `id[desde-hasta)`. */
const ids = (p: Pagina[]): string[][] => p.map((x) => x.elementos.map((e) => (e.filas ? `${e.id}[${e.filas.desde}-${e.filas.hasta})` : e.id)));

describe('paginación del reporte de cierre (spec 012, R-8, D-7)', () => {
  it('AC-7: sin elementos no hay páginas (nunca una página vacía)', () => {
    expect(paginar([], { altoPagina: 100 })).toEqual([]);
  });

  it('acomoda con separación y salta solo si el bloque no cabe', () => {
    const p = paginar([bloque('a', 40), bloque('b', 40), bloque('c', 30)], { altoPagina: 100, separacion: 10 });
    expect(ids(p)).toEqual([['a', 'b'], ['c']]);
    expect(p[0].elementos.map((e) => e.y)).toEqual([0, 50]);
    expect(p[1].elementos[0].y).toBe(0); // sin separación arriba de la página
  });

  it('cabe justo al borde sin saltar', () => {
    expect(ids(paginar([bloque('a', 50), bloque('b', 50)], { altoPagina: 100 }))).toEqual([['a', 'b']]);
  });

  it('un bloque más alto que la página va solo y se marca desborda, sin dejar página vacía antes', () => {
    const p = paginar([bloque('gigante', 150), bloque('b', 10)], { altoPagina: 100 });
    expect(ids(p)).toEqual([['gigante'], ['b']]);
    expect(p[0].elementos[0].desborda).toBe(true);
    const q = paginar([bloque('a', 10), bloque('gigante', 150)], { altoPagina: 100 });
    expect(ids(q)).toEqual([['a'], ['gigante']]);
  });

  it('el título va con su bloque: si el bloque no cabe, salta el título también', () => {
    const p = paginar([bloque('a', 70), titulo('t'), bloque('b', 30)], { altoPagina: 100 });
    expect(ids(p)).toEqual([['a'], ['t', 'b']]);
    expect(p[1].elementos.map((e) => e.y)).toEqual([0, 10]);
  });

  it('una cadena de títulos reserva lugar para lo que encabeza', () => {
    const p = paginar([bloque('a', 60), titulo('t1'), titulo('t2'), bloque('b', 25)], { altoPagina: 100 });
    expect(ids(p)).toEqual([['a'], ['t1', 't2', 'b']]);
  });

  it('un título no se separa de un bloque más alto que la página (desborda con él)', () => {
    const p = paginar([bloque('a', 10), titulo('t'), bloque('gigante', 120)], { altoPagina: 100 });
    expect(ids(p)).toEqual([['a'], ['t', 'gigante']]);
    expect(p[1].elementos[1].desborda).toBe(true);
  });

  it('un título al final cabe solo', () => {
    expect(ids(paginar([bloque('a', 85), titulo('t')], { altoPagina: 100 }))).toEqual([['a', 't']]);
    expect(ids(paginar([bloque('a', 95), titulo('t')], { altoPagina: 100 }))).toEqual([['a'], ['t']]);
  });

  it('las tablas se parten por fila y repiten el encabezado', () => {
    const p = paginar([tabla('dias', 20)], { altoPagina: 100 });
    expect(ids(p)).toEqual([['dias[0-9)'], ['dias[9-18)'], ['dias[18-20)']]);
    expect(p.map((x) => x.elementos[0].alto)).toEqual([100, 100, 30]); // encabezado + filas en cada tramo
    expect(p.map((x) => x.elementos[0].continuacion)).toEqual([undefined, true, true]);
  });

  it('una tabla con su título salta si no caben título + encabezado + primera fila', () => {
    const p = paginar([bloque('a', 75), titulo('t'), tabla('x', 3)], { altoPagina: 100 });
    expect(ids(p)).toEqual([['a'], ['t', 'x[0-3)']]);
    const q = paginar([bloque('a', 65), titulo('t'), tabla('x', 3)], { altoPagina: 100 });
    expect(ids(q)).toEqual([['a', 't', 'x[0-1)'], ['x[1-3)']]);
  });

  it('una tabla tras otro contenido empieza ahí si caben encabezado y una fila', () => {
    const p = paginar([bloque('a', 76), tabla('x', 3)], { altoPagina: 100, separacion: 5 });
    expect(ids(p)).toEqual([['a'], ['x[0-3)']]);
    const q = paginar([bloque('a', 70), tabla('x', 3)], { altoPagina: 100, separacion: 5 });
    expect(ids(q)).toEqual([['a', 'x[0-1)'], ['x[1-3)']]);
    expect(q[0].elementos[1].y).toBe(75);
  });

  it('tabla sin filas: solo el encabezado; tabla con fila más alta que la página: una fila por página (desborda)', () => {
    expect(ids(paginar([tabla('vacia', 0)], { altoPagina: 100 }))).toEqual([['vacia[0-0)']]);
    expect(ids(paginar([bloque('a', 85), tabla('vacia', 0)], { altoPagina: 100 }))).toEqual([['a', 'vacia[0-0)']]);
    expect(ids(paginar([bloque('a', 95), tabla('vacia', 0)], { altoPagina: 100 }))).toEqual([['a'], ['vacia[0-0)']]);
    const p = paginar([tabla('alta', 2, 120)], { altoPagina: 100 });
    expect(ids(p)).toEqual([['alta[0-1)'], ['alta[1-2)']]);
    expect(p.every((x) => x.elementos[0].desborda)).toBe(true);
  });

  it('AC-7: día pesado y día vacío nunca dejan páginas vacías', () => {
    const reporte = (filas: number): Elemento[] => [
      titulo('encabezado', 30),
      titulo('productividad'),
      tabla('productividad', Math.min(filas, 24)),
      titulo('dia'),
      tabla('dia', 4),
      titulo('formas'),
      bloque('pies', 60),
      titulo('gasto-ytd'),
      tabla('gasto-ytd', 12),
      bloque('columnas', 80),
      titulo('recaudacion'),
      tabla('recaudacion', filas),
    ];
    for (const filas of [0, 31, 500]) {
      const p = paginar(reporte(filas), { altoPagina: 180, separacion: 8 });
      expect(p.every((x) => x.elementos.length > 0)).toBe(true);
      for (const pag of p) for (const e of pag.elementos) expect(e.y + e.alto).toBeLessThanOrEqual(180);
      // ningún título queda último en su página
      p.forEach((pag) => expect(pag.elementos[pag.elementos.length - 1].tipo).not.toBe('titulo'));
      // todas las filas de la recaudación aparecen exactamente una vez
      const tramos = p.flatMap((x) => x.elementos).filter((e) => e.id === 'recaudacion' && e.tipo === 'tabla');
      expect(tramos.reduce((s, e) => s + (e.filas!.hasta - e.filas!.desde), 0)).toBe(filas);
    }
  });

  it('valida medidas', () => {
    expect(() => paginar([], { altoPagina: 0 })).toThrow('mayor que 0');
    expect(() => paginar([], { altoPagina: Number.POSITIVE_INFINITY })).toThrow(RangeError);
    expect(() => paginar([], { altoPagina: 100, separacion: -1 })).toThrow(RangeError);
    expect(() => paginar([bloque('a', Number.NaN)], { altoPagina: 100 })).toThrow('a.alto');
    expect(() => paginar([{ tipo: 'tabla', id: 't', altoEncabezado: -1, altosFilas: [] }], { altoPagina: 100 })).toThrow('t.altoEncabezado');
    expect(() => paginar([{ tipo: 'tabla', id: 't', altoEncabezado: 1, altosFilas: [1, -1] }], { altoPagina: 100 })).toThrow('t.altosFilas[1]');
    for (const filasMinimas of [0, 1.5, Number.NaN])
      expect(() => paginar([{ ...tabla('t', 2), filasMinimas } as Elemento], { altoPagina: 100 })).toThrow('t.filasMinimas');
  });

  describe('D-13: filasMinimas y ultimaFilaEsTotal', () => {
    const tablaCon = (id: string, filas: number, extra: { filasMinimas?: number; ultimaFilaEsTotal?: boolean }): Elemento => ({
      ...tabla(id, filas),
      ...extra,
    });

    it('filasMinimas: la tabla empieza en la página solo si caben encabezado + filasMinimas filas', () => {
      const tres = { filasMinimas: 3 };
      expect(ids(paginar([bloque('a', 60), tablaCon('x', 5, tres)], { altoPagina: 100 }))).toEqual([['a', 'x[0-3)'], ['x[3-5)']]);
      expect(ids(paginar([bloque('a', 65), tablaCon('x', 5, tres)], { altoPagina: 100 }))).toEqual([['a'], ['x[0-5)']]);
      // con el mínimo por omisión (1) la misma tabla sí empezaba ahí
      expect(ids(paginar([bloque('a', 65), tabla('x', 5)], { altoPagina: 100 }))).toEqual([['a', 'x[0-2)'], ['x[2-5)']]);
    });

    it('filasMinimas: el título reserva título + encabezado + filasMinimas filas', () => {
      const tres = { filasMinimas: 3 };
      expect(ids(paginar([bloque('a', 50), titulo('t'), tablaCon('x', 5, tres)], { altoPagina: 100 }))).toEqual([['a', 't', 'x[0-3)'], ['x[3-5)']]);
      expect(ids(paginar([bloque('a', 55), titulo('t'), tablaCon('x', 5, tres)], { altoPagina: 100 }))).toEqual([['a'], ['t', 'x[0-5)']]);
    });

    it('filasMinimas: una tabla con menos filas que filasMinimas exige todas (o solo el encabezado si no tiene)', () => {
      const tres = { filasMinimas: 3 };
      expect(ids(paginar([bloque('a', 70), tablaCon('x', 2, tres)], { altoPagina: 100 }))).toEqual([['a', 'x[0-2)']]);
      expect(ids(paginar([bloque('a', 75), tablaCon('x', 2, tres)], { altoPagina: 100 }))).toEqual([['a'], ['x[0-2)']]);
      expect(ids(paginar([bloque('a', 90), tablaCon('x', 0, tres)], { altoPagina: 100 }))).toEqual([['a', 'x[0-0)']]);
    });

    it('ultimaFilaEsTotal: una tabla de 1 fila que es la total se coloca normal', () => {
      const total = { ultimaFilaEsTotal: true };
      expect(ids(paginar([tablaCon('x', 1, total)], { altoPagina: 100 }))).toEqual([['x[0-1)']]);
      expect(ids(paginar([bloque('a', 80), tablaCon('x', 1, total)], { altoPagina: 100 }))).toEqual([['a', 'x[0-1)']]);
      expect(ids(paginar([bloque('a', 85), tablaCon('x', 1, total)], { altoPagina: 100 }))).toEqual([['a'], ['x[0-1)']]);
    });

    it('ultimaFilaEsTotal: si el total caería solo al inicio de página, baja con él la fila anterior', () => {
      const total = { ultimaFilaEsTotal: true };
      // sin la opción: 9 filas caben y el total abre solo la página 2
      expect(ids(paginar([tabla('x', 10)], { altoPagina: 100 }))).toEqual([['x[0-9)'], ['x[9-10)']]);
      const p = paginar([tablaCon('x', 10, total)], { altoPagina: 100 });
      expect(ids(p)).toEqual([['x[0-8)'], ['x[8-10)']]);
      expect(p.map((x) => x.elementos[0].alto)).toEqual([90, 30]);
      // también en un tramo de continuación
      expect(ids(paginar([tablaCon('x', 19, total)], { altoPagina: 100 }))).toEqual([['x[0-9)'], ['x[9-17)'], ['x[17-19)']]);
      // y combinado con filasMinimas, si el primer tramo conserva su mínimo
      expect(ids(paginar([bloque('a', 50), tablaCon('x', 5, { ...total, filasMinimas: 3 })], { altoPagina: 100 }))).toEqual([
        ['a', 'x[0-3)'],
        ['x[3-5)'],
      ]);
    });

    it('filasMinimas gana al total: si bajar la fila anterior deja el primer tramo bajo el mínimo, la tabla salta entera', () => {
      const opciones = { filasMinimas: 3, ultimaFilaEsTotal: true };
      // caben justo encabezado + 3 filas; bajar la 3.ª con el total dejaría 2 < 3
      const p = paginar([bloque('a', 60), tablaCon('x', 4, opciones)], { altoPagina: 100 });
      expect(ids(p)).toEqual([['a'], ['x[0-4)']]);
      expect(p[1].elementos[0]).toMatchObject({ y: 0, alto: 50, filas: { desde: 0, hasta: 4 } });
      expect(p[1].elementos[0].continuacion).toBeUndefined();
      // bajo un título no salta (lo dejaría huérfano): se queda el ajuste del total
      const q = paginar([bloque('a', 40), titulo('t'), tablaCon('x', 4, opciones)], { altoPagina: 100, separacion: 5 });
      expect(ids(q)).toEqual([['a', 't', 'x[0-2)'], ['x[2-4)']]);
    });

    it('ultimaFilaEsTotal: si el tramo actual se quedaría sin filas, el total va solo', () => {
      const total = { ultimaFilaEsTotal: true };
      expect(ids(paginar([bloque('a', 80), tablaCon('x', 2, total)], { altoPagina: 100 }))).toEqual([['a', 'x[0-1)'], ['x[1-2)']]);
      // filas más altas que la página: una por página (desborda), sin mover nada
      const p = paginar([{ tipo: 'tabla', id: 'x', altoEncabezado: 10, altosFilas: [120, 120], ultimaFilaEsTotal: true }], { altoPagina: 100 });
      expect(ids(p)).toEqual([['x[0-1)'], ['x[1-2)']]);
    });

    it('invariantes con las opciones: sin páginas vacías ni títulos al final, nada se sale y cada fila una vez', () => {
      const alto = 100;
      for (const conTitulo of [true, false])
        for (const previo of [0, 20, 45, 55, 60, 75, 85])
          for (const filas of [0, 1, 2, 3, 4, 8, 9, 10, 17, 18, 19, 25])
            for (const filasMinimas of [undefined, 1, 3, 5])
              for (const ultimaFilaEsTotal of [undefined, false, true]) {
                const elementos: Elemento[] = [
                  ...(previo > 0 ? [bloque('a', previo)] : []),
                  ...(conTitulo ? [titulo('t')] : []),
                  tablaCon('x', filas, { filasMinimas, ultimaFilaEsTotal }),
                  bloque('z', 30),
                ];
                const p = paginar(elementos, { altoPagina: alto, separacion: 5 });
                expect(p.every((x) => x.elementos.length > 0)).toBe(true);
                p.forEach((pag) => expect(pag.elementos[pag.elementos.length - 1].tipo).not.toBe('titulo'));
                for (const pag of p) for (const e of pag.elementos) expect(e.y + e.alto).toBeLessThanOrEqual(alto);
                const tramos = p.flatMap((x) => x.elementos).filter((e) => e.tipo === 'tabla');
                // cada fila exactamente una vez, en orden y sin huecos
                expect(tramos.map((e) => e.filas!.desde)).toEqual([0, ...tramos.slice(0, -1).map((e) => e.filas!.hasta)]);
                expect(tramos[tramos.length - 1].filas!.hasta).toBe(filas);
                // un primer tramo que comparte página con contenido anterior lleva su mínimo
                // (bajo un título, el ajuste del total puede quitarle una fila)
                const pagina = p.find((x) => x.elementos.includes(tramos[0]))!;
                const primero = tramos[0].filas!.hasta - tramos[0].filas!.desde;
                const minimo = Math.min(filas, filasMinimas ?? 1);
                const movida = ultimaFilaEsTotal && tramos.length > 1 ? 1 : 0;
                if (pagina.elementos[0].id === 'a') expect(primero).toBeGreaterThanOrEqual(conTitulo ? minimo - movida : minimo);
                // el total no abre solo un tramo si el anterior podía ceder una fila
                if (ultimaFilaEsTotal)
                  tramos.slice(1).forEach((e, i) => {
                    const previoTramo = tramos[i].filas!;
                    if (e.filas!.hasta - e.filas!.desde === 1) expect(previoTramo.hasta - previoTramo.desde).toBe(1);
                  });
              }
    });
  });
});
