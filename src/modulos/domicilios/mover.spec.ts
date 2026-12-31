import { derivarUnidad, normalizarEdificio, normalizarTexto } from '../../core/unidad';
import { type Catalogo, estadoDe, MovimientoInvalido, type PedidoMover, simular } from './mover';

/** Catálogo inventado: `{ colonia: { calle: { edificio: [casas] } } }`; edificio '' son las casas sueltas. Los ids son los nombres con su ruta. */
function armar(x: Record<string, Record<string, Record<string, string[]>>>): Catalogo {
  const c: Catalogo = { colonias: [], calles: [], edificios: [], casas: [] };
  for (const [colonia, calles] of Object.entries(x)) {
    c.colonias.push({ id: colonia, nombre: colonia, estado: 'activa' });
    for (const [nombre, edificios] of Object.entries(calles)) {
      const calle = { id: `${colonia}/${nombre}`, coloniaId: colonia, nombre, nombreNorm: normalizarTexto(nombre), claveCorta: `${colonia}${nombre}`, estado: 'activa' };
      c.calles.push(calle);
      for (const [edificio, casas] of Object.entries(edificios)) {
        const id = edificio ? `${calle.id}/${edificio}` : null;
        if (id) c.edificios.push({ id, calleId: calle.id, nombre: edificio, nombreNorm: normalizarEdificio(edificio), dentro: null, estado: 'activa' });
        for (const interior of casas) c.casas.push({ id: `${calle.id}/${edificio}/${interior}`, calleId: calle.id, edificioId: id, interior, ...derivarUnidad(calle, edificio, interior), estado: 'activa', residentes: 1, quienes: 'x', ocupada: true });
      }
    }
  }
  return c;
}
const calle = (id: string) => ({ nivel: 'calle' as const, id });
const edificio = (id: string) => ({ nivel: 'edificio' as const, id });
const colonia = (id: string) => ({ nivel: 'colonia' as const, id });
const mover = (movimientos: PedidoMover['movimientos'], juntar: PedidoMover['juntar'] = [], darDeBaja?: PedidoMover['darDeBaja']): PedidoMover => ({ movimientos, juntar, ...(darDeBaja ? { darDeBaja } : {}) });

describe('mover domicilios (spec 058, E4)', () => {
  it('un edificio toma el lugar que dejó otro del mismo nombre en el mismo envío, y al revés pide confirmar', () => {
    const c = armar({ A: { Uno: { T1: ['1'] }, Dos: { T1: ['1'] }, Tres: {} } });
    const sale = { origen: edificio('A/Dos/T1'), destino: calle('A/Tres') };
    const entra = { origen: edificio('A/Uno/T1'), destino: calle('A/Dos') };
    const r = simular(c, mover([sale, entra]));
    expect([r.coincidencias, r.repetidos, r.casas.map((x) => [x.id, x.clave])]).toEqual([[], [], [['A/Dos/T1/1', 'ATRES-T1-1'], ['A/Uno/T1/1', 'ADOS-T1-1']]]);
    expect(simular(c, mover([entra, sale])).coincidencias).toHaveLength(1);
  });

  it('juntar calles pregunta por cada edificio de adentro solo cuando la calle ya está confirmada; la huella no cambia al contestar', () => {
    const c = armar({ A: { Uno: { T1: ['1'], T2: ['1'], '': ['9'] } }, B: { uno: { 'Torre T1': ['2'], '': ['9'] } } });
    const m = [{ origen: calle('A/Uno'), destino: colonia('B') }];
    const calles = { origenId: 'A/Uno', destinoId: 'B/uno' };
    const edificios = { origenId: 'A/Uno/T1', destinoId: 'B/uno/Torre T1' };
    expect(simular(c, mover(m)).coincidencias).toEqual([{ nivel: 'calle', origen: { id: 'A/Uno', nombre: 'Uno', padre: 'A', domicilios: 3, residentes: 3 }, destino: { id: 'B/uno', nombre: 'uno', padre: 'B', domicilios: 2, residentes: 2 } }]);
    expect(simular(c, mover(m, [calles])).coincidencias.map((x) => [x.nivel, x.origen.id])).toEqual([['edificio', 'A/Uno/T1']]);
    const r = simular(c, mover(m, [calles, edificios]));
    expect([r.coincidencias, r.repetidos.map((x) => [x.origen.unidadId, x.destino.unidadId, x.mismoDomicilio])]).toEqual([[], [['A/Uno//9', 'B/uno//9', true]]]);
    expect(r.pasos.filter((p) => p.tipo === 'baja').map((p) => p.tipo === 'baja' && p.id)).toEqual(['A/Uno/T1', 'A/Uno']);
    const huella = (j: PedidoMover['juntar']) => JSON.stringify(estadoDe(c, simular(c, mover(m, j), true).alcance));
    expect(huella([])).toBe(huella([calles, edificios]));
  });

  it('dos calles con la misma clave corta: el choque sale como repetido aunque no sean el mismo domicilio', () => {
    const c = armar({ A: { Uno: { T1: ['1'] }, Dos: { T1: ['1'] }, Tres: {} } });
    c.calles.forEach((x) => { if (x.nombre !== 'Dos') x.claveCorta = 'AUNO'; });
    expect(simular(c, mover([{ origen: edificio('A/Dos/T1'), destino: calle('A/Tres') }])).repetidos).toMatchObject([{ mismoDomicilio: false, clave: 'AUNO-T1-1', origen: { domicilio: 'T1, Dos' }, destino: { domicilio: 'T1, Uno' } }]);
  });

  it('el mismo domicilio en los dos lados sale como repetido aunque el del destino conserve una clave vieja', () => {
    const c = armar({ A: { Uno: { T1: ['1'] }, Dos: { T1: ['01'] } } });
    c.casas.filter((x) => x.calleId === 'A/Dos').forEach((x) => { x.clave = 'VIEJA-T1-1'; });
    const juntar = [{ origenId: 'A/Uno/T1', destinoId: 'A/Dos/T1' }];
    expect(simular(c, mover([{ origen: calle('A/Uno'), destino: calle('A/Dos') }], juntar)).repetidos).toMatchObject([{ mismoDomicilio: true, destino: { clave: 'VIEJA-T1-1' } }]);
  });

  it('baja con destino: dice qué se quedaría adentro; rechaza lo que no tiene sentido', () => {
    const c = armar({ A: { Uno: { T1: ['1'], '': ['5'] }, Dos: {} }, B: {} });
    expect(simular(c, mover([{ origen: calle('A/Uno'), destino: colonia('B') }], [], colonia('A'))).sinDestino).toEqual([{ nivel: 'calle', id: 'A/Dos', nombre: 'Dos', domicilios: 0, residentes: 0 }]);
    expect(simular(c, mover([{ origen: edificio('A/Uno/T1'), destino: calle('A/Dos') }], [], calle('A/Uno'))).sinDestino).toEqual([{ nivel: 'sinEdificio', id: null, nombre: null, domicilios: 1, residentes: 1 }]);
    const uno = calle('A/Uno');
    for (const malo of [
      mover([{ origen: uno, destino: uno }]), mover([{ origen: uno, destino: colonia('A') }]), mover([{ origen: uno, destino: edificio('A/Uno/T1') }]), mover([{ origen: uno, destino: colonia('B') }, { origen: uno, destino: calle('A/Dos') }]),
      mover([{ origen: uno, destino: calle('A/Dos') }, { origen: calle('A/Dos'), destino: colonia('B') }]), mover([{ origen: uno, destino: calle('A/Dos') }], [], calle('A/Dos')), mover([{ origen: edificio('A/Uno/T1'), destino: uno }]),
      mover([{ origen: edificio('A/Uno/T1'), destino: calle('A/Dos') }], [], edificio('A/Uno/T1')), mover([{ origen: uno, destino: colonia('B') }], [], uno),
    ]) expect(() => simular(c, malo)).toThrow(MovimientoInvalido);
  });
});
