import { claveCortaLibre, derivarUnidad, normalizarEdificio, normalizarInterior, normalizarTexto } from '../../core/unidad';
import type { Calle, Colonia, Edificio, Unidad } from '../../db/entidades';

type Accion = 'nueva' | 'actualizada' | 'sinCambios';

/** Lo del catálogo que escribe la confirmación. `colonia` es siempre su nombre normalizado (nulo: la calle no tiene). */
export interface PlanColonia { nombre: string; nombreNorm: string }
export interface PlanCalle {
  nombre: string; nombreNorm: string; claveCorta: string; accion: Accion;
  /** Los tres faltan en los planes anteriores a la E2, que no distinguían colonias. */
  colonia?: string | null;
  id?: string | null;
  /** La colonia que ya existía en la vista previa; nula si es nueva o no tiene. Falta en los planes anteriores a la E4. */
  coloniaId?: string | null;
  /** Ya existía sin colonia y toma la del archivo; conserva id, clave corta y casas. */
  asignar?: boolean;
  /** Salió de la hoja Domicilios: si al confirmar ya existe, se usa como esté. */
  generada?: boolean;
}
/**
 * Lo que ya existía en la vista previa (nulo: no existía): al confirmar debe seguir activo, en su lugar y con su nombre, o se vuelve a subir.
 * Faltan en los planes anteriores a la E4.
 */
export interface Existentes { calleId?: string | null; edificioId?: string | null }
/** Solo los de la hoja Domicilios que son nuevos o a los que les cambia `dentro`. */
export interface PlanEdificio extends Existentes { colonia: string | null; calleNorm: string; nombre: string; dentro: boolean | null }
export interface PlanUnidad extends Existentes { clave: string; calleNorm: string; colonia?: string | null; edificio: string | null; interior: string; busqueda: string }

export interface Rechazo { columna: 'domicilio_id' | 'colonia' | 'calle' | 'clave_corta' | 'edificio' | 'interior' | 'dentro_fraccionamiento'; motivo: string }
export const esRechazo = (x: object): x is Rechazo => 'motivo' in x;

export interface Textos { colonia: string; calle: string; edificio: string; interior: string }

export const CALLE_REPETIDA = 'Hay más de una calle con ese nombre: escribe la colonia.';

interface NodoEdificio { id: string | null; nombre: string; norm: string; dentro: boolean | null; nuevo: boolean; plan: PlanEdificio | null }
interface NodoCalle { id: string | null; nombre: string; norm: string; clave: string; colonia: string | null; edificios: Map<string, NodoEdificio>; plan: PlanCalle | null }
export interface NodoCasa { id: string | null; clave: string; activa: boolean; calle: NodoCalle; edificioNorm: string; edificio: string | null; interior: string }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const llave = (edificio: string, interior: string): string => `${edificio}|${interior}`;

/**
 * El catálogo de la privada en memoria, más lo que agrega el archivo (spec 058, E2). Aquí se decide a qué domicilio se refiere una fila; nunca adivina:
 * si hay cero o más de uno, lo rechaza con su motivo.
 */
export class CatalogoDomicilios {
  readonly planColonias = new Map<string, PlanColonia>();
  readonly planCalles: PlanCalle[] = [];
  readonly planEdificios: PlanEdificio[] = [];
  readonly planUnidades = new Map<string, PlanUnidad>();
  /** Cuántos edificios existentes cambian «dentro». */
  private readonly cambios = { edificios: 0 };

  private readonly colonias = new Map<string, { id: string | null; nombre: string; activa: boolean }>();
  private readonly calles = new Map<string, NodoCalle[]>();
  private readonly callesEnBaja: Set<string>;
  private readonly edificiosEnBaja = new Set<string>();
  private readonly casas = new Map<NodoCalle, Map<string, NodoCasa[]>>();
  private readonly porId = new Map<string, NodoCasa>();
  private readonly clavesCortas: Set<string>;
  private readonly claves = new Set<string>();
  /** En qué colonias trae el archivo cada calle. */
  private readonly coloniasDelArchivo = new Map<string, Set<string>>();

  constructor(d: { colonias: readonly Colonia[]; calles: readonly Calle[]; edificios: readonly Edificio[]; unidades: readonly Unidad[] }) {
    const nombreColonia = new Map(d.colonias.map((c) => [c.id, c.nombreNorm]));
    for (const c of d.colonias) if (c.estado === 'activa' || !this.colonias.get(c.nombreNorm)?.activa) this.colonias.set(c.nombreNorm, { id: c.id, nombre: c.nombre, activa: c.estado === 'activa' });
    const nodos = new Map<string, NodoCalle>();
    for (const c of d.calles) {
      const nodo: NodoCalle = { id: c.id, nombre: c.nombre, norm: c.nombreNorm, clave: c.claveCorta, colonia: c.coloniaId ? nombreColonia.get(c.coloniaId) ?? null : null, edificios: new Map(), plan: null };
      nodos.set(c.id, nodo);
      if (c.estado === 'activa') this.agregarCalle(nodo);
    }
    this.callesEnBaja = new Set(d.calles.filter((c) => c.estado !== 'activa').map((c) => c.nombreNorm));
    this.clavesCortas = new Set(d.calles.map((c) => c.claveCorta)); // también las de baja: sus casas conservan la clave que se armó con ella
    const edificios = new Map(d.edificios.map((e) => [e.id, e]));
    for (const e of d.edificios) {
      if (e.estado === 'activa') nodos.get(e.calleId)?.edificios.set(e.nombreNorm, { id: e.id, nombre: e.nombre, norm: e.nombreNorm, dentro: e.dentroFraccionamiento, nuevo: false, plan: null });
      else this.edificiosEnBaja.add(`${e.calleId}|${e.nombreNorm}`);
    }
    for (const u of d.unidades) {
      const calle = nodos.get(u.calleId);
      if (!calle) continue;
      const e = u.edificioId ? edificios.get(u.edificioId) : undefined;
      this.agregarCasa({ id: u.id, clave: u.clave, activa: u.estado === 'activa', calle, edificioNorm: e?.nombreNorm ?? '', edificio: e?.nombre ?? null, interior: u.interior });
    }
  }

  private agregarCalle(c: NodoCalle): void {
    this.calles.set(c.norm, [...(this.calles.get(c.norm) ?? []), c]);
  }

  private agregarCasa(c: NodoCasa): void {
    let deCalle = this.casas.get(c.calle);
    if (!deCalle) this.casas.set(c.calle, (deCalle = new Map()));
    const k = llave(c.edificioNorm, normalizarInterior(c.interior));
    const iguales = deCalle.get(k);
    if (iguales) iguales.push(c);
    else deCalle.set(k, [c]);
    if (c.id) this.porId.set(c.id, c);
    if (c.activa) this.claves.add(c.clave);
  }

  /** La privada usa colonias, o las va a usar con este archivo: un domicilio por texto debe estar en el catálogo. */
  get conColonias(): boolean {
    return this.planColonias.size > 0 || [...this.colonias.values()].some((c) => c.activa);
  }

  /** Antes de `calleDelArchivo`: una calle que ya existe sin colonia solo la toma si el archivo la trae en una. */
  anotarColonias(filas: readonly { v: Record<string, string> }[], columnaCalle: string): void {
    for (const { v } of filas) {
      const colonia = normalizarTexto(v.colonia ?? '');
      const calle = normalizarTexto(v[columnaCalle] ?? '');
      if (!colonia || !calle) continue;
      const vistas = this.coloniasDelArchivo.get(calle);
      if (vistas) vistas.add(colonia);
      else this.coloniasDelArchivo.set(calle, new Set([colonia]));
    }
  }

  /** La calle que ya existe (o ya trae el archivo) con ese nombre en esa colonia; nula si es nueva. `asignar`: existe sin colonia y la toma. */
  private ubicar(colonia: string | null, norm: string): { calle: NodoCalle; asignar: boolean } | Rechazo | null {
    const iguales = this.calles.get(norm) ?? [];
    if (colonia === null) {
      if (iguales.length > 1) return { columna: 'calle', motivo: CALLE_REPETIDA };
      return iguales.length === 1 ? { calle: iguales[0], asignar: false } : null;
    }
    const enBaja = this.colonias.get(colonia);
    if (enBaja && !enBaja.activa) return { columna: 'colonia', motivo: 'La colonia está dada de baja.' };
    const suya = iguales.find((c) => c.colonia === colonia);
    if (suya) return { calle: suya, asignar: false };
    const sin = iguales.find((c) => c.colonia === null);
    if (!sin) return null;
    if ((this.coloniasDelArchivo.get(norm)?.size ?? 0) > 1) {
      return { columna: 'colonia', motivo: 'Esa calle ya existe sin colonia y el archivo la trae en más de una: asígnale antes la suya.' };
    }
    return { calle: sin, asignar: true };
  }

  /** Aplica en memoria la calle de una fila válida: la crea, o le asigna la colonia. */
  private tomarCalle(u: { calle: NodoCalle; asignar: boolean } | null, nombre: string, colonia: string, claveCorta: string | null): NodoCalle {
    const coloniaNorm = normalizarTexto(colonia) || null;
    if (coloniaNorm && !this.colonias.has(coloniaNorm)) {
      this.colonias.set(coloniaNorm, { id: null, nombre: colonia.trim(), activa: true });
      this.planColonias.set(coloniaNorm, { nombre: colonia.trim(), nombreNorm: coloniaNorm });
    }
    if (u) {
      const { calle } = u;
      if (u.asignar) {
        calle.colonia = coloniaNorm;
        if (calle.plan) calle.plan.colonia = coloniaNorm;
        if (calle.id) {
          if (calle.plan) calle.plan.asignar = true;
          else this.planCalles.push((calle.plan = { nombre: calle.nombre, nombreNorm: calle.norm, claveCorta: calle.clave, accion: 'actualizada', colonia: coloniaNorm, id: calle.id, asignar: true }));
        }
      }
      return calle;
    }
    const norm = normalizarTexto(nombre);
    const clave = claveCorta ?? claveCortaLibre(nombre, this.clavesCortas);
    this.clavesCortas.add(clave);
    const plan: PlanCalle = { nombre: nombre.trim(), nombreNorm: norm, claveCorta: clave, accion: 'nueva', colonia: coloniaNorm, id: null, ...(claveCorta === null ? { generada: true } : {}) };
    const calle: NodoCalle = { id: null, nombre: plan.nombre, norm, clave, colonia: coloniaNorm, edificios: new Map(), plan };
    this.planCalles.push(plan);
    this.agregarCalle(calle);
    return calle;
  }

  /** Una fila válida de la hoja Calles (sin repetidas en el archivo). */
  calleDeHoja(nombre: string, claveCorta: string, colonia: string): Accion | Rechazo {
    const u = this.ubicar(normalizarTexto(colonia) || null, normalizarTexto(nombre));
    if (u && esRechazo(u)) return u;
    if (!u) {
      this.tomarCalle(null, nombre, colonia, claveCorta);
      return 'nueva';
    }
    // Como en la pantalla Calles: la clave de cada casa se armó con la clave corta. Con otra, el archivo no encontraría esas casas y crearía otras sin lo pagado.
    const casas = u.calle.clave === claveCorta ? 0 : [...(this.casas.get(u.calle)?.values() ?? [])].flat().filter((c) => c.activa).length;
    if (casas > 0) return { columna: 'clave_corta', motivo: `La calle tiene ${casas} ${casas === 1 ? 'casa' : 'casas'} con la clave corta ${u.calle.clave}: no se puede cambiar. Escribe ${u.calle.clave}.` };
    const accion: Accion = u.asignar || u.calle.clave !== claveCorta ? 'actualizada' : 'sinCambios';
    const calle = this.tomarCalle(u, nombre, colonia, claveCorta);
    // Como siempre: con otra clave corta también toma el nombre como viene escrito.
    const cambiaClave = calle.clave !== claveCorta;
    const datos = { nombre: cambiaClave ? nombre : calle.nombre, claveCorta, accion };
    calle.clave = claveCorta;
    this.clavesCortas.add(claveCorta);
    if (calle.plan) Object.assign(calle.plan, datos);
    else this.planCalles.push((calle.plan = { ...datos, nombreNorm: calle.norm, colonia: calle.colonia, id: calle.id }));
    return accion;
  }

  /** Una fila de la hoja Domicilios. Si se rechaza, no deja nada a medias en el plan. `calleEnBaja`: se crea otra igual a una dada de baja. */
  domicilioDeHoja(t: Textos, dentro: boolean | null, usaColonias: boolean): { accion: Accion; calleEnBaja: boolean } | Rechazo {
    const colonia = normalizarTexto(t.colonia) || null;
    const calleNorm = normalizarTexto(t.calle);
    const edificioNorm = normalizarEdificio(t.edificio);
    const u = this.ubicar(colonia, calleNorm);
    if (u && esRechazo(u)) return u;
    if (!u && colonia === null && usaColonias) return { columna: 'colonia', motivo: 'Falta la colonia de esa calle.' };
    const previa = u?.calle;
    const edificio = previa?.edificios.get(edificioNorm);
    if (edificioNorm && previa && !edificio && this.edificiosEnBaja.has(`${previa.id}|${edificioNorm}`)) return { columna: 'edificio', motivo: 'El edificio está dado de baja: el archivo no lo reactiva.' };
    const iguales = (previa && this.casas.get(previa)?.get(llave(edificioNorm, normalizarInterior(t.interior)))) ?? [];
    const casa = iguales.find((c) => c.activa);
    if (!casa && iguales.length > 0) return { columna: 'interior', motivo: 'El domicilio está dado de baja: el archivo no lo reactiva.' };
    const nombreEdificio = edificioNorm ? edificio?.nombre ?? t.edificio.trim() : null;
    const datosDe = (c: Pick<NodoCalle, 'nombre' | 'clave'>) => derivarUnidad({ nombre: c.nombre, claveCorta: c.clave }, nombreEdificio, t.interior);
    if (!casa && previa && this.claves.has(datosDe(previa).clave)) return { columna: 'interior', motivo: `Su clave ${datosDe(previa).clave} ya la usa otro domicilio: cambia la clave corta de una de las calles.` };

    const calle = this.tomarCalle(u, t.calle, t.colonia, null);
    let cambia = u?.asignar === true && calle.id !== null;
    if (nombreEdificio) {
      let e = calle.edificios.get(edificioNorm);
      if (!e) calle.edificios.set(edificioNorm, (e = { id: null, nombre: nombreEdificio, norm: edificioNorm, dentro: null, nuevo: true, plan: null }));
      const cambiaDentro = dentro !== null && e.dentro !== dentro;
      if (cambiaDentro) e.dentro = dentro;
      if (!e.plan && (e.nuevo || cambiaDentro)) {
        // `colonia` se completa en `plan()`: la calle todavía puede tomar la suya en una fila posterior.
        this.planEdificios.push((e.plan = { colonia: calle.colonia, calleNorm, nombre: e.nombre, dentro: e.dentro }));
        this.deCalle.set(e.plan, calle);
        if (!e.nuevo) this.cambios.edificios++;
      } else if (e.plan) e.plan.dentro = e.dentro;
      if (cambiaDentro && !e.nuevo) cambia = true;
    }
    if (casa) return { accion: cambia ? 'actualizada' : 'sinCambios', calleEnBaja: false };
    const datos = datosDe(calle);
    this.agregarCasa({ id: null, clave: datos.clave, activa: true, calle, edificioNorm, edificio: nombreEdificio, interior: t.interior.trim() });
    this.agregarPlan({ ...datos, calleNorm, edificio: nombreEdificio, interior: t.interior.trim() }, calle);
    return { accion: 'nueva', calleEnBaja: !u && this.callesEnBaja.has(calleNorm) };
  }

  private readonly deCalle = new Map<PlanEdificio | PlanUnidad, NodoCalle>();
  private agregarPlan(u: PlanUnidad, calle: NodoCalle): void {
    this.planUnidades.set(u.clave, u);
    this.deCalle.set(u, calle);
  }

  /** Una privada sin colonias crea la casa que no encuentra, como siempre (la clave ya salió de la calle del catálogo). */
  crearComoAntes(u: PlanUnidad): void {
    this.agregarPlan(u, (this.calles.get(u.calleNorm) as NodoCalle[])[0]);
  }

  plan(): { colonias: PlanColonia[]; calles: PlanCalle[]; edificios: PlanEdificio[]; unidades: PlanUnidad[] } {
    for (const c of this.planCalles) c.coloniaId = c.colonia ? this.colonias.get(c.colonia)?.id ?? null : null;
    for (const [p, calle] of this.deCalle) {
      const edificio = normalizarEdificio(('nombre' in p ? p.nombre : p.edificio) ?? '');
      Object.assign(p, { colonia: calle.colonia, calleId: calle.id, edificioId: calle.edificios.get(edificio)?.id ?? null });
    }
    return { colonias: [...this.planColonias.values()], calles: this.planCalles, edificios: this.planEdificios, unidades: [...this.planUnidades.values()] };
  }

  resumen(): { coloniasNuevas: number; callesNuevas: number; callesActualizadas: number; edificiosNuevos: number; edificiosActualizados: number; domiciliosNuevos: number } {
    const nuevos = this.planEdificios.length - this.cambios.edificios;
    return {
      coloniasNuevas: this.planColonias.size, callesNuevas: this.planCalles.filter((c) => c.accion === 'nueva').length, callesActualizadas: this.planCalles.filter((c) => c.accion === 'actualizada').length,
      edificiosNuevos: nuevos, edificiosActualizados: this.cambios.edificios, domiciliosNuevos: this.planUnidades.size,
    };
  }

  /** La única calle activa con ese nombre (o la del archivo); indefinida si no hay, o si hay varias. */
  calleUnica(norm: string): Pick<NodoCalle, 'nombre' | 'clave'> | undefined {
    const iguales = this.calles.get(norm) ?? [];
    return iguales.length === 1 ? iguales[0] : undefined;
  }

  /** Por `domicilio_id`; los textos que vengan solo comprueban. «No existe» y «es de otra privada» dicen lo mismo: aquí solo está la activa. */
  porDomicilioId(id: string, t: Textos): NodoCasa | Rechazo {
    const casa = UUID.test(id) ? this.porId.get(id.toLowerCase()) : undefined;
    if (!UUID.test(id)) return { columna: 'domicilio_id', motivo: 'El domicilio_id no es válido.' };
    if (!casa) return { columna: 'domicilio_id', motivo: 'El domicilio_id no existe en esta privada.' };
    if (!casa.activa) return { columna: 'domicilio_id', motivo: 'El domicilio está dado de baja.' };
    const comparar: [Rechazo['columna'], string, string][] = [
      ['colonia', normalizarTexto(t.colonia), casa.calle.colonia ?? ''], ['calle', normalizarTexto(t.calle), casa.calle.norm],
      ['edificio', normalizarEdificio(t.edificio), casa.edificioNorm], ['interior', normalizarInterior(t.interior), normalizarInterior(casa.interior)],
    ];
    const distinto = comparar.find(([columna, escrito, real]) => (t[columna as keyof Textos] ?? '').trim() !== '' && escrito !== real);
    return distinto ? { columna: distinto[0], motivo: 'No coincide con el domicilio de su domicilio_id.' } : casa;
  }

  /** Por textos, estricto: exacto y único entre los activos. */
  porTextos(t: Textos): NodoCasa | Rechazo {
    const colonia = normalizarTexto(t.colonia) || null;
    if (colonia && !this.colonias.has(colonia)) return { columna: 'colonia', motivo: 'La colonia no está en el catálogo.' };
    const calles = (this.calles.get(normalizarTexto(t.calle)) ?? []).filter((c) => colonia === null || c.colonia === colonia);
    if (calles.length === 0) return { columna: 'calle', motivo: colonia && this.calles.has(normalizarTexto(t.calle)) ? 'La calle no está en esa colonia.' : 'La calle no está en el catálogo.' };
    const edificio = normalizarEdificio(t.edificio);
    const iguales = calles.flatMap((c) => this.casas.get(c)?.get(llave(edificio, normalizarInterior(t.interior))) ?? []);
    const activas = iguales.filter((c) => c.activa);
    if (activas.length === 1) return activas[0];
    if (activas.length > 1) return { columna: colonia ? 'interior' : 'colonia', motivo: `Hay más de un domicilio así${colonia ? '' : ': escribe la colonia'}.` };
    if (iguales.length > 0) return { columna: 'interior', motivo: 'El domicilio está dado de baja.' };
    if (edificio && !calles.some((c) => c.edificios.has(edificio))) return { columna: 'edificio', motivo: 'El edificio no está en esa calle.' };
    if (!edificio && calles.some((c) => c.edificios.size > 0)) return { columna: 'edificio', motivo: 'Falta el edificio, o esa casa no está en el catálogo.' };
    return { columna: 'interior', motivo: 'El departamento o casa no está en el catálogo.' };
  }
}
