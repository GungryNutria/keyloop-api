import { type AccionInventario, comoNumero, disponibilidad, ESTADOS_VISIBLES, estadoVisible, MAX_HUECO, mensajeNoDisponible, planearBase, siguienteNumero, transicionInventario, ultimoDelBloque } from './inventario';

describe('inventario de TAGs (spec 041)', () => {
  it.each([
    ['activo', 'entregado', 'EN_USO', 'en_uso'], ['pendiente_activar', 'entregado', 'EN_USO', 'en_uso'], ['cancelado', 'entregado', 'NO_DEVUELTO', 'no_devuelto'], ['activo', null, 'EN_USO', 'en_uso'],
    [null, 'libre', 'LIBRE', 'libre'], [null, 'bloqueado', 'BLOQUEADO', 'bloqueado'], [null, 'retirado', 'NO_REGISTRADO', null], [null, null, 'NO_REGISTRADO', null], [null, 'entregado', 'NO_DEVUELTO', 'no_devuelto'],
  ] as const)('asignación %s e inventario %s: %s', (asignacion, inventario, esperado, visible) => {
    const d = disponibilidad({ asignacion, inventario });
    expect([d, estadoVisible(d)]).toEqual([esperado, visible]);
  });

  it('el mensaje dice qué hacer según quien lo lee', () => {
    const de = (d: Parameters<typeof mensajeNoDisponible>[0], gestiona: boolean) => mensajeNoDisponible(d, { numero: '10000002', titular: 'José Muestra', motivoBloqueo: 'danado', gestiona });
    expect(de('LIBRE', false)).toBeNull();
    expect(de('EN_USO', false)).toBe('El TAG 10000002 ya existe y es de José Muestra.');
    expect([de('NO_REGISTRADO', false), de('NO_REGISTRADO', true)]).toEqual(['El TAG 10000002 no está en el inventario. Pide a un supervisor que lo agregue.', 'El TAG 10000002 no está en el inventario. Agrégalo en Inventario.']);
    expect([de('NO_DEVUELTO', false), de('NO_DEVUELTO', true)]).toEqual([
      'El TAG 10000002 lo tuvo José Muestra y no está marcado como devuelto. Si ya lo tienes, avisa a un supervisor.', 'El TAG 10000002 lo tuvo José Muestra y no está marcado como devuelto. Si ya lo tienes, márcalo en Inventario.',
    ]);
    expect(de('BLOQUEADO', true)).toBe('El TAG 10000002 está bloqueado (dañado). Usa otro.');
  });

  it('el bloque: de 1 a 1,000 números de 8 dígitos, sin pasar de 99999999', () => {
    expect([ultimoDelBloque('10000251', 50), ultimoDelBloque('00000001', 1), ultimoDelBloque('99999990', 10), ultimoDelBloque('99999990', 11)]).toEqual(['10000300', '00000001', '99999999', null]);
    expect([siguienteNumero('10000300'), siguienteNumero('00000009'), siguienteNumero('99999999')]).toEqual(['10000301', '00000010', null]);
    for (const [p, n] of [['1000025', 1], ['10000251', 0], ['10000251', 1001], ['10000251', 1.5]] as const) expect(() => ultimoDelBloque(p, n)).toThrow(RangeError);
  });

  it('transiciones: un TAG en uso no se toca y quitar un bloqueo siempre lo deja libre', () => {
    const tabla = (a: AccionInventario, recuperable = true) => ESTADOS_VISIBLES.map((e) => transicionInventario(a, e, recuperable));
    expect(tabla('devolver')).toEqual([null, null, 'libre', null]);
    expect(tabla('bloquear')).toEqual(['bloqueado', null, 'bloqueado', null]);
    expect(tabla('desbloquear')).toEqual([null, null, null, 'libre']);
    expect(tabla('no_devuelto')).toEqual(['no_devuelto', null, null, null]);
    expect(tabla('no_devuelto', false)).toEqual([null, null, null, null]);
  });
});

describe('qué le falta a un inventario (spec 049)', () => {
  const sin = { desde: 0, siguientes: 0 };
  const cuantos = (registrados: number[]) => planearBase(registrados, sin).rellenados.length;
  it('un hueco es de 1 a 100 números que faltan, inclusive; con 101 es otra serie', () => {
    expect(MAX_HUECO).toBe(100);
    expect([cuantos([10000001, 10000002]), cuantos([10000001, 10000003]), cuantos([10000001, 10000102]), cuantos([10000001, 10000103])]).toEqual([0, 1, 100, 0]);
    expect(planearBase([10000005, 10000001], sin)).toEqual({ huecos: 1, rellenados: [10000002, 10000003, 10000004], generados: [], ajenos: 0 }); // en cualquier orden
    expect(planearBase([], sin)).toEqual({ huecos: 0, rellenados: [], generados: [], ajenos: 0 });
  });

  it('el tramo: ignora los que están, rellena el hueco que lo separa y repetirlo ya no encuentra nada', () => {
    const tramo = { desde: 10000010, siguientes: 3 };
    const p = planearBase([10000007, 10000011], tramo);
    expect(p).toEqual({ huecos: 1, rellenados: [10000008, 10000009], generados: [10000010, 10000012], ajenos: 0 });
    expect(planearBase([10000007, 10000011, ...p.rellenados, ...p.generados], tramo)).toEqual({ huecos: 0, rellenados: [], generados: [], ajenos: 0 });
  });

  it('los de otra privada se saltan, en los huecos y en el tramo, y un hueco que es todo de otra no cuenta', () => {
    expect(planearBase([10000001, 10000003, 10000006], { desde: 10000007, siguientes: 2 }, new Set([10000002, 10000005, 10000008]))).toEqual({ huecos: 1, rellenados: [10000004], generados: [10000007], ajenos: 3 });
  });

  it('un retirado falta como cualquier otro (no va en `registrados`): un tramo deshecho no une al paquete que se registra después', () => {
    expect(planearBase([10000000, 10002035], { desde: 10002036, siguientes: 2 })).toEqual({ huecos: 0, rellenados: [], generados: [10002036, 10002037], ajenos: 0 });
  });

  it('el número con sus 8 dígitos, o nada si no cabe', () => {
    expect([comoNumero(5), comoNumero(99999999), comoNumero(100000000)]).toEqual(['00000005', '99999999', null]);
  });
});
