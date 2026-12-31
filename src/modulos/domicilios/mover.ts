import { derivarUnidad, normalizarInterior } from '../../core/unidad';

/** Spec 058 (E4), «mover»: qué pasaría con el catálogo si se aplican los movimientos. No lee ni escribe la base: la vista previa y la aplicación usan lo mismo. */
export type NivelMovible = 'calle' | 'edificio';
export type NivelContenedor = 'colonia' | NivelMovible;
export interface Referencia<N extends string = NivelContenedor> { nivel: N; id: string }
export interface Movimiento { origen: Referencia<NivelMovible>; destino: Referencia }
export interface Pareja { origenId: string; destinoId: string }
export interface PedidoMover { movimientos: Movimiento[]; juntar: Pareja[]; darDeBaja?: Referencia }

export interface FilaColonia { id: string; nombre: string; estado: string }
export interface FilaCalle { id: string; coloniaId: string | null; nombre: string; nombreNorm: string; claveCorta: string; estado: string }
export interface FilaEdificio { id: string; calleId: string; nombre: string; nombreNorm: string; dentro: boolean | null; estado: string }
/** `residentes`: titulares activos; `huella`: quiénes son; `ocupada`: además cuenta TAGs sin cancelar y altas vigentes (no se puede dar de baja). */
export interface FilaCasa { id: string; calleId: string; edificioId: string | null; interior: string; clave: string; busqueda: string; estado: string; residentes: number; quienes: string; ocupada: boolean }
export interface Catalogo { colonias: FilaColonia[]; calles: FilaCalle[]; edificios: FilaEdificio[]; casas: FilaCasa[] }

export interface Cuenta { domicilios: number; residentes: number }
export interface LadoCoincidencia extends Cuenta { id: string; nombre: string; padre: string | null }
export interface Coincidencia { nivel: NivelMovible; origen: LadoCoincidencia; destino: LadoCoincidencia }
export interface LadoRepetido { unidadId: string; clave: string; domicilio: string; interior: string; residentes: number; ocupada: boolean }
export interface Repetido { mismoDomicilio: boolean; clave: string; origen: LadoRepetido; destino: LadoRepetido }
export interface FilaMovida extends Cuenta { nivel: NivelMovible | 'sinEdificio'; id: string | null; nombre: string | null; antes: string | null; despues: string | null; seJuntaCon: { id: string; nombre: string } | null }
export interface MovimientoVisto extends Cuenta { origen: Referencia<NivelMovible> & { nombre: string }; destino: Referencia & { nombre: string }; filas: FilaMovida[] }
export interface DentroDistinto { edificioId: string; nombre: string; origen: boolean; queda: boolean }
export interface SinDestino extends Cuenta { nivel: 'calle' | 'edificio' | 'sinEdificio'; id: string | null; nombre: string | null }

/** Lo que se escribe, en el orden en que ocurre: el siguiente movimiento puede ocupar el lugar que dejó el anterior. */
export type Paso =
  | { tipo: 'colonia'; calleId: string; de: string | null; a: string }
  | { tipo: 'calle'; edificioId: string; de: string; a: string }
  | { tipo: 'casas'; ids: string[]; calleId: string; edificioId: string | null }
  | { tipo: 'dentro'; edificioId: string; valor: boolean }
  | { tipo: 'baja'; nivel: NivelContenedor; id: string; juntadoCon: string | null };

export interface CasaCambiada { id: string; calleId: string; edificio: string | null; antes: string; clave: string; busqueda: string }

export interface Resultado extends Cuenta {
  movimientos: MovimientoVisto[];
  coincidencias: Coincidencia[];
  repetidos: Repetido[];
  dentroDistinto: DentroDistinto[];
  sinDestino: SinDestino[];
  pasos: Paso[];
  /** Las casas a las que les cambia la clave o el texto de búsqueda. */
  casas: CasaCambiada[];
  /** Todo lo que entra en el movimiento, para la huella y los candados. */
  alcance: { colonias: Set<string>; calles: Set<string>; edificios: Set<string>; casas: Set<string> };
}

/** El pedido no tiene sentido (400); `campo` es la ruta del dato. */
export class MovimientoInvalido extends Error {
  constructor(readonly campo: string, mensaje: string) {
    super(mensaje);
  }
}
/** Un id que no existe, está en baja o es de otra privada (404). */
export class DomicilioNoEncontrado extends Error {}

const PADRE: Record<NivelMovible, NivelContenedor> = { calle: 'colonia', edificio: 'calle' };
const activa = (x: { estado: string }): boolean => x.estado === 'activa';

export function simular(catalogo: Catalogo, pedido: PedidoMover, juntarTodo = false): Resultado {
  const colonias = new Map(catalogo.colonias.map((x) => [x.id, { ...x }]));
  const calles = new Map(catalogo.calles.map((x) => [x.id, { ...x }]));
  const edificios = new Map(catalogo.edificios.map((x) => [x.id, { ...x }]));
  const casas = new Map(catalogo.casas.map((x) => [x.id, { ...x }]));
  const deCalle = new Map(catalogo.calles.map((x) => [x.id, x]));
  const deEdificio = new Map(catalogo.edificios.map((x) => [x.id, x]));
  const original = new Map(catalogo.casas.map((x) => [x.id, x]));

  const pasos: Paso[] = [];
  const coincidencias: Coincidencia[] = [];
  const dentroDistinto: DentroDistinto[] = [];
  const movidas = new Set<string>();
  const alcance: Resultado['alcance'] = { colonias: new Set(), calles: new Set(), edificios: new Set(), casas: new Set() };
  const parejas = new Set(pedido.juntar.map((p) => `${p.origenId}|${p.destinoId}`));

  const nombreDe = (r: Referencia): string => (r.nivel === 'colonia' ? colonias : r.nivel === 'calle' ? calles : edificios).get(r.id)?.nombre ?? '';
  const padreDe = (nivel: NivelMovible, id: string): string | null => {
    if (nivel === 'edificio') return calles.get(edificios.get(id)?.calleId as string)?.nombre ?? null;
    const c = calles.get(id)?.coloniaId;
    return c ? colonias.get(c)?.nombre ?? null : null;
  };
  const casasDe = (nivel: NivelMovible, id: string) => [...casas.values()].filter((u) => (nivel === 'calle' ? u.calleId === id : u.edificioId === id));
  const cuenta = (us: readonly FilaCasa[]): Cuenta => {
    const vivas = us.filter(activa);
    return { domicilios: vivas.length, residentes: vivas.reduce((n, u) => n + u.residentes, 0) };
  };
  const mover = (us: readonly FilaCasa[]) => us.forEach((u) => movidas.add(u.id));
  /** Un nivel con todo lo de adentro. */
  const incluir = (nivel: NivelMovible, id: string) => {
    if (nivel === 'calle') {
      alcance.calles.add(id);
      for (const x of edificios.values()) if (x.calleId === id) alcance.edificios.add(x.id);
    } else alcance.edificios.add(id);
    for (const u of casasDe(nivel, id)) alcance.casas.add(u.id);
  };
  /** Si en el destino hay uno del mismo nombre: ¿la persona dijo que son el mismo? Anota la pareja cuando falta la respuesta. */
  const mismo = (nivel: NivelMovible, o: { id: string; nombre: string }, d: { id: string; nombre: string }): boolean => {
    incluir(nivel, d.id);
    if (juntarTodo || parejas.has(`${o.id}|${d.id}`)) return true;
    const lado = (x: { id: string; nombre: string }): LadoCoincidencia => ({ id: x.id, nombre: x.nombre, padre: padreDe(nivel, x.id), ...cuenta(casasDe(nivel, x.id)) });
    coincidencias.push({ nivel, origen: lado(o), destino: lado(d) });
    return false;
  };
  const baja = (nivel: NivelMovible, x: { id: string; estado: string }, juntadoCon: string | null) => {
    x.estado = 'baja';
    pasos.push({ tipo: 'baja', nivel, id: x.id, juntadoCon });
  };

  const juntarEdificio = (o: FilaEdificio, d: FilaEdificio) => {
    const us = casasDe('edificio', o.id);
    if (us.length) pasos.push({ tipo: 'casas', ids: us.map((u) => u.id), calleId: d.calleId, edificioId: d.id });
    for (const u of us) Object.assign(u, { calleId: d.calleId, edificioId: d.id });
    mover(us);
    // «Dentro del fraccionamiento» es el del destino, salvo que esté vacío.
    if (d.dentro === null && o.dentro !== null) {
      d.dentro = o.dentro;
      pasos.push({ tipo: 'dentro', edificioId: d.id, valor: o.dentro });
    } else if (o.dentro !== null && d.dentro !== null && o.dentro !== d.dentro) dentroDistinto.push({ edificioId: d.id, nombre: d.nombre, origen: o.dentro, queda: d.dentro });
    baja('edificio', o, d.id);
  };
  /** Devuelve con quién se juntó, o nulo si solo cambió de calle o falta confirmar. */
  const moverEdificio = (o: FilaEdificio, calleId: string): FilaEdificio | null => {
    const igual = activa(o) ? [...edificios.values()].find((x) => x.calleId === calleId && x.id !== o.id && activa(x) && x.nombreNorm === o.nombreNorm) : undefined;
    if (igual) {
      if (!mismo('edificio', o, igual)) return null;
      juntarEdificio(o, igual);
      return igual;
    }
    const us = casasDe('edificio', o.id);
    pasos.push({ tipo: 'calle', edificioId: o.id, de: o.calleId, a: calleId });
    o.calleId = calleId;
    for (const u of us) u.calleId = calleId;
    mover(us);
    return null;
  };
  const juntarCalle = (o: FilaCalle, d: FilaCalle): FilaMovida[] => {
    const filas: FilaMovida[] = [];
    const vista = { antes: o.nombre, despues: d.nombre };
    for (const x of [...edificios.values()].filter((y) => y.calleId === o.id)) {
      const n = cuenta(casasDe('edificio', x.id));
      const era = activa(x);
      const con = moverEdificio(x, d.id);
      if (era) filas.push({ nivel: 'edificio', id: x.id, nombre: x.nombre, ...vista, ...n, seJuntaCon: con && { id: con.id, nombre: con.nombre } });
    }
    const sueltas = casasDe('calle', o.id).filter((u) => u.edificioId === null);
    if (sueltas.length) {
      const n = cuenta(sueltas);
      pasos.push({ tipo: 'casas', ids: sueltas.map((u) => u.id), calleId: d.id, edificioId: null });
      for (const u of sueltas) u.calleId = d.id;
      mover(sueltas);
      if (n.domicilios) filas.push({ nivel: 'sinEdificio', id: null, nombre: null, ...vista, ...n, seJuntaCon: null });
    }
    baja('calle', o, d.id);
    return filas;
  };

  const origenes = new Set<string>();
  pedido.movimientos.forEach(({ origen, destino }, i) => {
    const campo = `movimientos.${i}`;
    if (destino.nivel !== origen.nivel && destino.nivel !== PADRE[origen.nivel]) throw new MovimientoInvalido(`${campo}.destino.nivel`, 'Una calle va a una colonia o a otra calle; un edificio, a una calle o a otro edificio.');
    if (origenes.has(origen.id)) throw new MovimientoInvalido(`${campo}.origen.id`, 'Está dos veces en el movimiento.');
    origenes.add(origen.id);
  });
  pedido.movimientos.forEach(({ destino }, i) => {
    if (origenes.has(destino.id)) throw new MovimientoInvalido(`movimientos.${i}.destino.id`, 'El destino es el mismo o también se mueve.');
  });
  const existe = (r: Referencia) => {
    const x = (r.nivel === 'colonia' ? catalogo.colonias : r.nivel === 'calle' ? catalogo.calles : catalogo.edificios).find((y) => y.id === r.id);
    if (!x || !activa(x)) throw new DomicilioNoEncontrado();
  };
  for (const m of pedido.movimientos) [m.origen, m.destino].forEach(existe);
  if (pedido.darDeBaja) {
    existe(pedido.darDeBaja);
    if (pedido.movimientos.some((m) => m.destino.id === pedido.darDeBaja?.id)) throw new MovimientoInvalido('darDeBaja.id', 'No se puede dar de baja el destino.');
    // Lo que se mueve hacia arriba conserva a su gente adentro: darlo de baja la dejaría en un domicilio que ya no existe.
    if (pedido.movimientos.some((m) => m.origen.id === pedido.darDeBaja?.id && m.destino.nivel !== m.origen.nivel)) throw new MovimientoInvalido('darDeBaja.id', 'No se puede dar de baja lo mismo que se mueve.');
  }

  const movimientos = pedido.movimientos.map(({ origen, destino }, i): MovimientoVisto => {
    const campo = `movimientos.${i}`;
    const o = (origen.nivel === 'calle' ? calles : edificios).get(origen.id) as FilaCalle | FilaEdificio;
    const d = (destino.nivel === 'colonia' ? colonias : destino.nivel === 'calle' ? calles : edificios).get(destino.id) as { estado: string };
    // Un movimiento anterior del mismo pedido ya lo juntó con otro.
    if (!activa(o) || !activa(d)) throw new MovimientoInvalido(campo, 'Otro movimiento del mismo envío ya lo junta: déjalo solo una vez.');
    incluir(origen.nivel, origen.id);
    if (destino.nivel === origen.nivel) incluir(destino.nivel as NivelMovible, destino.id);
    else (destino.nivel === 'colonia' ? alcance.colonias : alcance.calles).add(destino.id);
    const vista = { origen: { ...origen, nombre: o.nombre }, destino: { ...destino, nombre: nombreDe(destino) }, ...cuenta(casasDe(origen.nivel, origen.id)) };
    const antes = padreDe(origen.nivel, origen.id);
    const fila = (con: { id: string; nombre: string } | null, despues: string | null): FilaMovida[] =>
      [{ nivel: origen.nivel, id: o.id, nombre: o.nombre, antes, despues, domicilios: vista.domicilios, residentes: vista.residentes, seJuntaCon: con && { id: con.id, nombre: con.nombre } }];
    if (origen.nivel === 'edificio') {
      const e = o as FilaEdificio;
      if (destino.nivel === 'edificio') {
        const x = edificios.get(destino.id) as FilaEdificio;
        juntarEdificio(e, x);
        return { ...vista, filas: fila(x, padreDe('edificio', x.id)) };
      }
      if (e.calleId === destino.id) throw new MovimientoInvalido(`${campo}.destino.id`, 'Ya está en esa calle.');
      return { ...vista, filas: fila(moverEdificio(e, destino.id), vista.destino.nombre) };
    }
    const c = o as FilaCalle;
    if (destino.nivel === 'calle') return { ...vista, filas: juntarCalle(c, calles.get(destino.id) as FilaCalle) };
    if (c.coloniaId === destino.id) throw new MovimientoInvalido(`${campo}.destino.id`, 'Ya está en esa colonia.');
    const igual = [...calles.values()].find((x) => x.id !== c.id && x.coloniaId === destino.id && activa(x) && x.nombreNorm === c.nombreNorm);
    if (igual && mismo('calle', c, igual)) {
      juntarCalle(c, igual);
      return { ...vista, filas: fila(igual, vista.destino.nombre) };
    }
    if (!igual) {
      pasos.push({ tipo: 'colonia', calleId: c.id, de: c.coloniaId, a: destino.id });
      c.coloniaId = destino.id;
    }
    return { ...vista, filas: fila(null, vista.destino.nombre) };
  });

  // Lo que se da de baja al final tiene que haber quedado vacío. Lo que solo espera una respuesta no cuenta como olvidado.
  const sinDestino: SinDestino[] = [];
  const b = pedido.darDeBaja;
  if (b) {
    if (b.nivel === 'colonia') alcance.colonias.add(b.id);
    else incluir(b.nivel, b.id);
    const pendientes = new Set(coincidencias.map((c) => c.origen.id));
    if (b.nivel === 'colonia') {
      for (const c of calles.values()) if (c.coloniaId === b.id && activa(c) && !origenes.has(c.id)) sinDestino.push({ nivel: 'calle', id: c.id, nombre: c.nombre, ...cuenta(casasDe('calle', c.id)) });
    } else if (!origenes.has(b.id)) {
      if (b.nivel === 'calle') for (const x of edificios.values()) if (x.calleId === b.id && activa(x) && !pendientes.has(x.id)) sinDestino.push({ nivel: 'edificio', id: x.id, nombre: x.nombre, ...cuenta(casasDe('edificio', x.id)) });
      const sueltas = cuenta(casasDe(b.nivel, b.id).filter((u) => b.nivel === 'edificio' || u.edificioId === null));
      if (sueltas.domicilios) sinDestino.push({ nivel: 'sinEdificio', id: null, nombre: null, ...sueltas });
    }
    const x = (b.nivel === 'colonia' ? colonias : b.nivel === 'calle' ? calles : edificios).get(b.id) as { estado: string };
    if (activa(x)) pasos.push({ tipo: 'baja', nivel: b.nivel, id: b.id, juntadoCon: null });
  }

  // Clave y búsqueda de lo que se movió, con la regla de siempre. Dos casas activas no pueden terminar con la misma clave ni ser el mismo domicilio (importar
  // otra clave corta deja las casas de la calle con la anterior, y por la clave no se vería).
  const domicilio = (u: FilaCasa): string => [u.edificioId && deEdificio.get(u.edificioId)?.nombre, deCalle.get(u.calleId)?.nombre].filter(Boolean).join(', ');
  const lado = (id: string): LadoRepetido => {
    const u = original.get(id) as FilaCasa;
    return { unidadId: id, clave: u.clave, domicilio: domicilio(u), interior: u.interior, residentes: u.residentes, ocupada: u.ocupada };
  };
  const lugar = (u: FilaCasa): string => `${u.calleId}|${u.edificioId ?? ''}|${normalizarInterior(u.interior)}`;
  const quietas = [...casas.values()].filter((u) => activa(u) && !movidas.has(u.id));
  const porClave = new Map(quietas.map((u) => [u.clave, u]));
  const porLugar = new Map(quietas.map((u) => [lugar(u), u]));
  const repetidos: Repetido[] = [];
  const cambiadas: CasaCambiada[] = [];
  for (const id of movidas) {
    const u = casas.get(id) as FilaCasa;
    const e = u.edificioId ? edificios.get(u.edificioId) as FilaEdificio : null;
    const nuevo = derivarUnidad(calles.get(u.calleId) as FilaCalle, e?.nombre, u.interior);
    cambiadas.push({ id, calleId: u.calleId, edificio: e?.nombre ?? null, antes: u.clave, ...nuevo });
    if (!activa(u)) continue;
    const otra = porLugar.get(lugar(u)) ?? porClave.get(nuevo.clave);
    if (!otra) {
      porClave.set(nuevo.clave, u);
      porLugar.set(lugar(u), u);
    } else {
      alcance.casas.add(otra.id);
      repetidos.push({ mismoDomicilio: lugar(otra) === lugar(u), clave: nuevo.clave, origen: lado(id), destino: lado(otra.id) });
    }
  }
  const orden = new Intl.Collator('es', { numeric: true });
  repetidos.sort((x, y) => orden.compare(x.origen.domicilio, y.origen.domicilio) || orden.compare(x.origen.interior, y.origen.interior));
  for (const m of movimientos) m.filas.sort((x, y) => orden.compare(x.nombre ?? '\uffff', y.nombre ?? '\uffff'));
  return {
    domicilios: movimientos.reduce((n, m) => n + m.domicilios, 0), residentes: movimientos.reduce((n, m) => n + m.residentes, 0),
    movimientos, coincidencias, repetidos, dentroDistinto, sinDestino, pasos, casas: cambiadas, alcance,
  };
}

/**
 * Lo que la persona vio: los niveles que se mueven o se juntan, con sus casas activas y quién vive en ellas, y qué hay en cada destino. No depende de las
 * parejas que ya se confirmaron: contestar «es la misma» no cambia la huella. Un cambio en otra parte del catálogo tampoco.
 */
export function estadoDe(catalogo: Catalogo, alcance: Resultado['alcance']): unknown[] {
  const orden = <T extends { id: string }>(xs: T[]): T[] => [...xs].sort((a, b) => (a.id < b.id ? -1 : 1));
  const { colonias, calles, edificios, casas } = alcance;
  return [
    orden(catalogo.colonias.filter((x) => colonias.has(x.id))).map((x) => [x.id, x.nombre, x.estado]),
    orden(catalogo.calles.filter((x) => calles.has(x.id) || (activa(x) && x.coloniaId !== null && colonias.has(x.coloniaId)))).map((x) => [x.id, x.coloniaId, x.nombre, x.claveCorta, x.estado]),
    orden(catalogo.edificios.filter((x) => edificios.has(x.id) || (activa(x) && calles.has(x.calleId)))).map((x) => [x.id, x.calleId, x.nombre, x.dentro, x.estado]),
    orden(catalogo.casas.filter((x) => casas.has(x.id) && activa(x))).map((x) => [x.id, x.calleId, x.edificioId, x.interior, x.clave, x.quienes]),
  ];
}
