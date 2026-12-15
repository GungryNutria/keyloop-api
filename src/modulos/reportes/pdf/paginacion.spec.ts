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
  });
});
