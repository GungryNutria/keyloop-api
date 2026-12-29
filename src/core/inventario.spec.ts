import { type AccionInventario, disponibilidad, ESTADOS_VISIBLES, estadoVisible, mensajeNoDisponible, rangoDePrefijo, siguienteNumero, transicionInventario, ultimoDelBloque } from './inventario';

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

  it('el prefijo de la lupa de la caja: el rango cerrado de los números de 8 dígitos que empiezan así', () => {
    expect([rangoDePrefijo('1'), rangoDePrefijo('1000012'), rangoDePrefijo('10000123'), rangoDePrefijo('0')]).toEqual([
      { desde: '10000000', hasta: '19999999' }, { desde: '10000120', hasta: '10000129' }, { desde: '10000123', hasta: '10000123' }, { desde: '00000000', hasta: '09999999' },
    ]);
    for (const p of ['', '123456789', '12a', ' 1']) expect(() => rangoDePrefijo(p)).toThrow(RangeError);
  });
});
