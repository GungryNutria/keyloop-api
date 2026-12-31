import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { In, Not } from 'typeorm';
import { ErrorApi } from '../../comun/error-api';
import { derivarUnidad, normalizarEdificio, normalizarTexto } from '../../core/unidad';
import { ContextoSolicitud } from '../../db/contexto-solicitud';
import { Calle, Colonia, Edificio, Unidad } from '../../db/entidades';
import { BitacoraService } from '../bitacora/bitacora.service';
import type { EdificioDto, ColoniaDto } from '../calles/calles.dto';
import { modalidadBloqueada } from '../unidades/casa';
import type { BajaHechaDto, BajaVaciasHechaDto, CrearEdificioDto, EditarEdificioDto, MoverPedidoDto, MovidoDto, NivelVistoDto, VistaPreviaMoverDto, VistaPreviaMoverPedidoDto } from './domicilios.dto';
import { type Catalogo, DomicilioNoEncontrado, estadoDe, MovimientoInvalido, type PedidoMover, type Resultado, simular } from './mover';
import { candadoDomicilios, darDeBaja, invalido, marcarBaja, NO_ENCONTRADO, ocupadas, reescribirCasas } from './niveles';

const COLONIA_DUPLICADA = (x: { id: string; nombre: string }) => new ErrorApi(409, 'COLONIA_DUPLICADA', 'Ya existe una colonia con ese nombre.', { detalles: { existente: { id: x.id, nombre: x.nombre } } });
const EDIFICIO_DUPLICADO = (x: { id: string; nombre: string }) => new ErrorApi(409, 'EDIFICIO_DUPLICADO', 'Ya existe un edificio con ese nombre en la calle.', { detalles: { existente: { id: x.id, nombre: x.nombre } } });

/** Configuración › Domicilios (spec 058, E4): lo que solo hace el administrador con colonias y edificios, mover y juntar. Las calles, en `CallesService`. */
@Injectable()
export class DomiciliosService {
  constructor(
    private readonly contexto: ContextoSolicitud,
    private readonly bitacora: BitacoraService,
  ) {}

  private get m() {
    return this.contexto.manager();
  }
  private get quien() {
    const s = this.contexto.sesion();
    return { empresaId: s.empresaId as string, privadaId: s.privadaActivaId as string, usuarioId: s.usuarioId };
  }

  // --- colonias ---

  private async nombreColonia(nombre: string, excepto?: string): Promise<{ nombre: string; nombreNorm: string }> {
    const nombreNorm = normalizarTexto(nombre);
    if (!nombreNorm) throw invalido('nombre', 'El nombre es obligatorio.');
    const otra = await this.m.findOneBy(Colonia, { privadaId: this.quien.privadaId, nombreNorm, estado: 'activa', ...(excepto ? { id: Not(excepto) } : {}) });
    if (otra) throw COLONIA_DUPLICADA(otra);
    return { nombre: nombre.trim(), nombreNorm };
  }

  async crearColonia(d: { nombre: string }): Promise<ColoniaDto> {
    const { empresaId, privadaId, usuarioId } = this.quien;
    await candadoDomicilios(this.m, privadaId);
    const nueva = await this.nombreColonia(d.nombre);
    const id = (await this.m.insert(Colonia, { ...nueva, empresaId, privadaId, creadoPor: usuarioId })).identifiers[0].id as string;
    await this.bitacora.registrar({ entidad: 'colonia', entidadId: id, privadaId, accion: 'crear', despues: { nombre: nueva.nombre } });
    return { id, nombre: nueva.nombre, calles: 0, unidades: 0, residentes: 0 };
  }

  /** Renombrar no cambia la clave ni la búsqueda de ninguna casa. */
  async editarColonia(id: string, d: { nombre: string }): Promise<{ id: string; nombre: string }> {
    const { privadaId, usuarioId } = this.quien;
    await candadoDomicilios(this.m, privadaId);
    const actual = await this.m.findOne(Colonia, { where: { id, privadaId, estado: 'activa' }, lock: { mode: 'pessimistic_write' } });
    if (!actual) throw NO_ENCONTRADO();
    const cambios = await this.nombreColonia(d.nombre, id);
    await this.m.update(Colonia, { id }, { ...cambios, actualizadoEn: new Date(), actualizadoPor: usuarioId });
    await this.bitacora.registrar({ entidad: 'colonia', entidadId: id, privadaId, accion: 'editar', antes: { nombre: actual.nombre }, despues: { nombre: cambios.nombre } });
    return { id, nombre: cambios.nombre };
  }

  // --- edificios ---

  private async nombreEdificio(calleId: string, nombre: string, excepto?: string): Promise<{ nombre: string; nombreNorm: string }> {
    const nombreNorm = normalizarEdificio(nombre);
    if (!nombreNorm) throw invalido('nombre', 'El nombre es obligatorio.');
    const otro = await this.m.findOneBy(Edificio, { privadaId: this.quien.privadaId, calleId, nombreNorm, estado: 'activa', ...(excepto ? { id: Not(excepto) } : {}) });
    if (otro) throw EDIFICIO_DUPLICADO(otro);
    return { nombre: nombre.trim(), nombreNorm };
  }

  async crearEdificio(calleId: string, d: CrearEdificioDto): Promise<EdificioDto> {
    const { empresaId, privadaId, usuarioId } = this.quien;
    await candadoDomicilios(this.m, privadaId);
    if (!(await this.m.findOne(Calle, { where: { id: calleId, privadaId, estado: 'activa' }, lock: { mode: 'pessimistic_read' } }))) throw NO_ENCONTRADO();
    const nuevo = { ...(await this.nombreEdificio(calleId, d.nombre)), dentroFraccionamiento: d.dentroFraccionamiento ?? null };
    const id = (await this.m.insert(Edificio, { ...nuevo, calleId, empresaId, privadaId, creadoPor: usuarioId })).identifiers[0].id as string;
    await this.bitacora.registrar({ entidad: 'edificio', entidadId: id, privadaId, accion: 'crear', despues: { nombre: nuevo.nombre, calleId, dentroFraccionamiento: nuevo.dentroFraccionamiento } });
    return { id, nombre: nuevo.nombre, dentroFraccionamiento: nuevo.dentroFraccionamiento, unidades: 0, residentes: 0 };
  }

  /** Renombrar rehace la clave y la búsqueda de sus casas (también las de baja), todo o nada: si una choca, 409 con la lista. */
  async editarEdificio(id: string, d: EditarEdificioDto): Promise<{ id: string; nombre: string; dentroFraccionamiento: boolean | null }> {
    const { privadaId, usuarioId } = this.quien;
    await candadoDomicilios(this.m, privadaId);
    const previo = await this.m.findOneBy(Edificio, { id, privadaId, estado: 'activa' });
    // Calle antes que edificio, como el alta.
    const calle = previo && (await this.m.findOne(Calle, { where: { id: previo.calleId }, lock: { mode: 'pessimistic_read' } }));
    const actual = calle && (await this.m.findOne(Edificio, { where: { id, estado: 'activa' }, lock: { mode: 'pessimistic_write' } }));
    if (!actual) throw NO_ENCONTRADO();
    const cambios = { ...(d.nombre != null ? await this.nombreEdificio(calle.id, d.nombre, id) : {}), ...(d.dentroFraccionamiento !== undefined ? { dentroFraccionamiento: d.dentroFraccionamiento } : {}) };
    const nombre = cambios.nombre ?? actual.nombre;
    // Primero el edificio y después el texto de sus casas (el trigger de la versión anterior).
    await this.m.update(Edificio, { id }, { ...cambios, actualizadoEn: new Date(), actualizadoPor: usuarioId });
    if (nombre !== actual.nombre) {
      const casas = await this.m.find(Unidad, { where: { edificioId: id, privadaId }, order: { id: 'ASC' }, lock: { mode: 'pessimistic_write' } });
      const nuevas = casas.map((u) => ({ id: u.id, activa: u.estado === 'activa', edificio: nombre, antes: u.clave, ...derivarUnidad(calle, nombre, u.interior) }));
      const vivas = nuevas.filter((n) => n.activa);
      const existentes = vivas.length ? await this.m.find(Unidad, { where: { privadaId, estado: 'activa', clave: In(vivas.map((n) => n.clave)) } }) : [];
      const ajenas = new Map(existentes.filter((u) => u.edificioId !== id).map((u) => [u.clave, u]));
      const conflictos = vivas.flatMap((n) => {
        const x = ajenas.get(n.clave);
        return x ? [{ unidadId: n.id, clave: n.antes, claveDestino: n.clave, existente: { id: x.id, clave: x.clave } }] : [];
      });
      if (conflictos.length) throw new ErrorApi(409, 'UNIDADES_EN_CONFLICTO', 'Algunas unidades chocan con claves que ya existen: no se cambió nada.', { detalles: { conflictos } });
      await reescribirCasas(this.m, nuevas, usuarioId);
      await this.claves(nuevas);
    }
    const vista = (x: { nombre: string; dentroFraccionamiento: boolean | null }) => ({ nombre: x.nombre, dentroFraccionamiento: x.dentroFraccionamiento });
    const queda = vista({ ...actual, ...cambios });
    await this.bitacora.registrar({ entidad: 'edificio', entidadId: id, privadaId, accion: 'editar', antes: vista(actual), despues: queda });
    return { id, ...queda };
  }

  private claves(casas: readonly { id: string; antes: string; clave: string }[]): Promise<void> {
    return this.bitacora.registrarVarios(casas.filter((c) => c.antes !== c.clave).map((c) => ({ entidad: 'unidad', entidadId: c.id, privadaId: this.quien.privadaId, accion: 'editar', antes: { clave: c.antes }, despues: { clave: c.clave } })));
  }

  // --- baja ---

  async baja(nivel: 'colonia' | 'edificio', id: string, incluirVacios?: boolean): Promise<BajaHechaDto> {
    return { id, ...(await darDeBaja(this.m, this.bitacora, this.contexto, nivel, [id], incluirVacios)) };
  }

  /** Todo o nada. Un id que no es de la privada es 404; las que ya están en baja se ignoran, para poder reintentar. */
  async bajaCasas(unidadIds: readonly string[], exigirActiva = false): Promise<BajaVaciasHechaDto> {
    const ids = [...new Set(unidadIds.map((x) => x.toLowerCase()))];
    const { privadaId } = this.quien;
    await candadoDomicilios(this.m, privadaId);
    const activas = await this.m.countBy(Unidad, { id: In(ids), privadaId, estado: 'activa' });
    if ((exigirActiva ? activas : await this.m.countBy(Unidad, { id: In(ids), privadaId })) < ids.length) throw NO_ENCONTRADO();
    await darDeBaja(this.m, this.bitacora, this.contexto, 'unidad', ids);
    return { bajas: activas };
  }

  // --- mover ---

  /** Toda la privada: son unos miles de renglones ligeros, y así la clave repetida se busca contra todas. */
  private async catalogo(): Promise<Catalogo> {
    const { privadaId } = this.quien;
    const p = [privadaId];
    const conGente = new Map((await ocupadas(this.m, privadaId)).map((x) => [x.unidadId, x]));
    const casas: Omit<Catalogo['casas'][number], 'residentes' | 'ocupada'>[] = await this.m.query(
      `SELECT u.id, u.calle_id AS "calleId", u.edificio_id AS "edificioId", u.interior, u.clave, u.busqueda, u.estado, coalesce(t.quienes, '') AS quienes FROM unidades u
       LEFT JOIN (SELECT unidad_id, md5(string_agg(id::text, ',' ORDER BY id)) AS quienes FROM titulares WHERE privada_id = $1 AND estado = 'activo' AND unidad_id IS NOT NULL GROUP BY 1) t ON t.unidad_id = u.id
       WHERE u.privada_id = $1 ORDER BY u.id`, p);
    return {
      colonias: await this.m.query('SELECT id, nombre, estado FROM colonias WHERE privada_id = $1 ORDER BY id', p),
      calles: await this.m.query('SELECT id, colonia_id AS "coloniaId", nombre, nombre_norm AS "nombreNorm", clave_corta AS "claveCorta", estado FROM calles WHERE privada_id = $1 ORDER BY id', p),
      edificios: await this.m.query('SELECT id, calle_id AS "calleId", nombre, nombre_norm AS "nombreNorm", dentro_fraccionamiento AS dentro, estado FROM edificios WHERE privada_id = $1 ORDER BY id', p),
      casas: casas.map((u) => ({ ...u, residentes: conGente.get(u.id)?.residentes ?? 0, ocupada: conGente.has(u.id) })),
    };
  }

  /** `completo`: todo lo que se podría tocar, se confirme lo que se confirme; de ahí salen la huella y los candados. */
  private async calcular(d: VistaPreviaMoverPedidoDto): Promise<{ r: Resultado; huella: string; completo: Resultado['alcance']; catalogo: Catalogo }> {
    const min = <T extends { id: string }>(x: T): T => ({ ...x, id: x.id.toLowerCase() });
    const pedido: PedidoMover = {
      movimientos: d.movimientos.map((x) => ({ origen: min(x.origen), destino: min(x.destino) })),
      juntar: (d.juntar ?? []).map((x) => ({ origenId: x.origenId.toLowerCase(), destinoId: x.destinoId.toLowerCase() })),
      ...(d.darDeBaja ? { darDeBaja: min(d.darDeBaja) } : {}),
    };
    const catalogo = await this.catalogo();
    try {
      const r = simular(catalogo, pedido);
      const completo = simular(catalogo, pedido, true).alcance;
      return { r, completo, catalogo, huella: createHash('sha256').update(JSON.stringify(estadoDe(catalogo, completo))).digest('hex') };
    } catch (e) {
      if (e instanceof MovimientoInvalido) throw invalido(e.campo, e.message);
      if (e instanceof DomicilioNoEncontrado) throw NO_ENCONTRADO();
      throw e;
    }
  }

  private vista(r: Resultado, huella: string): VistaPreviaMoverDto {
    const { domicilios, residentes, movimientos, coincidencias, repetidos, dentroDistinto, sinDestino } = r;
    return { domicilios, residentes, movimientos, coincidencias, repetidos, dentroDistinto, sinDestino, listo: coincidencias.length + repetidos.length + sinDestino.length === 0, huella };
  }

  async vistaPrevia(d: VistaPreviaMoverPedidoDto): Promise<VistaPreviaMoverDto> {
    const { r, huella } = await this.calcular(d);
    return this.vista(r, huella);
  }

  /**
   * Aplica lo que se vio, todo o nada. Orden: candado del catálogo → privada FOR SHARE → colonias, calles, edificios y casas FOR UPDATE, cada grupo por id; nunca un
   * titular ni un TAG. Con todo tomado se vuelve a calcular. Ningún `unidad_id` cambia: residentes, TAGs, pagos y tickets no se tocan.
   */
  async mover(d: MoverPedidoDto): Promise<MovidoDto> {
    const { privadaId, usuarioId } = this.quien;
    await candadoDomicilios(this.m, privadaId);
    await modalidadBloqueada(this.m, privadaId);
    const previo = await this.calcular(d);
    this.exigirIgual(previo, d.huella);
    for (const [tabla, ids] of [['colonias', previo.completo.colonias], ['calles', previo.completo.calles], ['edificios', previo.completo.edificios], ['unidades', previo.completo.casas]] as const) {
      if (ids.size) await this.m.query(`SELECT 1 FROM ${tabla} WHERE privada_id = $1 AND id = ANY ($2::uuid[]) ORDER BY id FOR UPDATE`, [privadaId, [...ids]]);
    }
    const actual = await this.calcular(d);
    this.exigirIgual(actual, d.huella);
    const { r, catalogo } = actual;
    if (r.coincidencias.length) throw new ErrorApi(409, 'MISMO_NOMBRE_SIN_CONFIRMAR', 'En el destino ya hay uno con el mismo nombre: di si es el mismo. No se movió nada.', { detalles: { coincidencias: r.coincidencias } });
    if (r.repetidos.length) throw new ErrorApi(409, 'DOMICILIOS_REPETIDOS', 'Hay domicilios que están en los dos lados: no se movió nada.', { detalles: { repetidos: r.repetidos } });
    if (r.sinDestino.length) throw new ErrorApi(409, 'DOMICILIOS_SIN_DESTINO', 'Falta elegir a dónde pasa todo lo que tiene adentro: no se movió nada.', { detalles: { sinDestino: r.sinDestino } });

    const sello = 'actualizado_en = now(), actualizado_por';
    for (const p of r.pasos) {
      if (p.tipo === 'colonia') await this.m.query(`UPDATE calles SET colonia_id = $2, ${sello} = $3 WHERE id = $1`, [p.calleId, p.a, usuarioId]);
      else if (p.tipo === 'calle') await this.m.query(`UPDATE edificios SET calle_id = $2, ${sello} = $3 WHERE id = $1`, [p.edificioId, p.a, usuarioId]); // sus casas la siguen (ON UPDATE CASCADE)
      else if (p.tipo === 'dentro') await this.m.query(`UPDATE edificios SET dentro_fraccionamiento = $2, ${sello} = $3 WHERE id = $1`, [p.edificioId, p.valor, usuarioId]);
      else if (p.tipo === 'casas') {
        await this.m.query('UPDATE unidades SET calle_id = $2, edificio_id = $3, edificio = (SELECT nombre FROM edificios WHERE id = $3) WHERE id = ANY ($1::uuid[])', [p.ids, p.calleId, p.edificioId]);
      } else await marcarBaja(this.m, this.bitacora, this.contexto, p.nivel, [p.id], p.juntadoCon ? { juntadoCon: p.juntadoCon } : {});
    }
    await reescribirCasas(this.m, r.casas, usuarioId);

    await this.bitacora.registrarVarios(r.pasos.flatMap((p): Parameters<BitacoraService['registrarVarios']>[0][number][] =>
      p.tipo === 'colonia' ? [{ entidad: 'calle', entidadId: p.calleId, privadaId, accion: 'mover', antes: { coloniaId: p.de }, despues: { coloniaId: p.a } }]
      : p.tipo === 'calle' ? [{ entidad: 'edificio', entidadId: p.edificioId, privadaId, accion: 'mover', antes: { calleId: p.de }, despues: { calleId: p.a } }]
      : p.tipo === 'dentro' ? [{ entidad: 'edificio', entidadId: p.edificioId, privadaId, accion: 'editar', antes: { dentroFraccionamiento: null }, despues: { dentroFraccionamiento: p.valor } }] : []));
    await this.claves(r.casas);
    const nombre = new Map([...catalogo.colonias, ...catalogo.calles, ...catalogo.edificios].map((x) => [x.id, x.nombre]));
    const dadosDeBaja = r.pasos.flatMap((p): NivelVistoDto[] => (p.tipo === 'baja' ? [{ nivel: p.nivel, id: p.id, nombre: nombre.get(p.id) as string }] : []));
    return { domicilios: r.domicilios, residentes: r.residentes, dadosDeBaja };
  }

  private exigirIgual({ r, huella }: { r: Resultado; huella: string }, vista: string): void {
    if (huella !== vista) throw new ErrorApi(409, 'DOMICILIOS_CAMBIARON', 'Algo cambió mientras revisabas: no se movió nada.', { detalles: { vistaPrevia: this.vista(r, huella) } });
  }
}
