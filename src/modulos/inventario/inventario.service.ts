import { Injectable } from '@nestjs/common';
import { ErrorApi } from '../../comun/error-api';
import {
  type AccionInventario, ACCIONES_INVENTARIO, comoNumero, disponibilidad, type EstadoInventario, type EstadoVisible, estadoVisible, mensajeNoDisponible, type MotivoBloqueo, planearBase, siguienteNumero, SIGUIENTES_POR_OMISION,
  TOPE_BASE, transicionInventario, ultimoDelBloque,
} from '../../core/inventario';
import { puede } from '../../core/matriz';
import { ContextoSolicitud } from '../../db/contexto-solicitud';
import {
  bloquearNumeros, GENERADO_SIN_USAR, cambiarNumero, candadoBase, candadoInventario, numerosDeOtras, numerosDePrivada, rangoEnInventario, registrarBase, registrarBloque, situacionDe, soltarAsignacion,
} from '../../db/inventario';
import { BitacoraService } from '../bitacora/bitacora.service';
import { tagsReutilizables } from '../cobro/tags-reutilizables';
import type {
  AsignacionDto, BaseDto, BloqueAgregadoDto, BloqueDeshechoDto, BloqueDto, CambiarEstadoInventarioDto, ConsultaInventarioDto, CrearBaseDto, CrearBloqueDto, DisponibilidadTagDto, ListaBloquesDto, ListaInventarioDto, TagInventarioDetalleDto, TagInventarioDto,
  VistaPreviaBaseDto, VistaPreviaBloqueDto,
} from './inventario.dto';

const NO_ENCONTRADO = () => new ErrorApi(404, 'NO_ENCONTRADO', 'No se encontró lo que buscas.');
const SIN_NUEVOS = () => new ErrorApi(422, 'BLOQUE_SIN_NUEVOS', 'Esos TAGs ya están registrados. No hace falta agregarlos.');
const MUESTRA = 10;
const BLOQUES = 50;

/** El estado que se ve, en SQL: la misma regla que `core/inventario#disponibilidad` para una fila del inventario. */
const VISIBLE = "CASE WHEN g.id IS NOT NULL THEN CASE WHEN g.estado_admin = 'cancelado' THEN 'no_devuelto' ELSE 'en_uso' END WHEN i.estado = 'entregado' THEN 'no_devuelto' ELSE i.estado END";
const DESDE_INVENTARIO = 'FROM inventario_tags i LEFT JOIN tags g ON g.privada_id = i.privada_id AND g.numero = i.numero AND g.asignacion_actual LEFT JOIN titulares t ON t.id = g.titular_id';
const COLUMNAS = `i.id, i.numero, ${VISIBLE} AS estado, i.motivo_bloqueo AS motivo, i.origen, i.estado_desde, g.titular_id, t.nombre,
  CASE WHEN ${GENERADO_SIN_USAR('i')} THEN (SELECT b.creado_en FROM inventario_bloques b WHERE b.id = i.bloque_id) END AS generado_en,
  CASE WHEN g.id IS NULL THEN i.estado_desde WHEN g.estado_admin = 'cancelado' THEN coalesce(g.baja_en, g.actualizado_en) ELSE g.creado_en END AS desde`;
/** Un libre que nunca se ha entregado: lo que quita «Deshacer». */
const POR_QUITAR = "i.estado = 'libre' AND NOT EXISTS (SELECT 1 FROM tags g WHERE g.privada_id = i.privada_id AND g.numero = i.numero)";

interface FilaInventario {
  id: string;
  numero: string;
  estado: EstadoVisible;
  motivo: MotivoBloqueo | null;
  origen: TagInventarioDto['origen'];
  generado_en: Date | null;
  estado_desde: Date;
  titular_id: string | null;
  nombre: string | null;
  desde: Date;
}
const dto = (f: FilaInventario): TagInventarioDto => ({
  numero: f.numero, estado: f.estado, motivoBloqueo: f.motivo, persona: f.titular_id ? { titularId: f.titular_id, nombre: f.nombre ?? '' } : null, desde: f.desde.toISOString(),
  origen: f.origen, generadoEn: f.generado_en?.toISOString() ?? null,
});

/** Inventario de TAGs (spec 041, I3): qué plásticos hay, quién los ha tenido y el alta por bloque. */
@Injectable()
export class InventarioService {
  constructor(
    private readonly contexto: ContextoSolicitud,
    private readonly bitacora: BitacoraService,
  ) {}

  private get m() {
    return this.contexto.manager();
  }
  private get privadaId(): string {
    return this.contexto.sesion().privadaActivaId as string;
  }

  async listar(q: ConsultaInventarioDto): Promise<ListaInventarioDto> {
    const pagina = q.pagina ?? 1;
    const tamano = q.tamano ?? 50;
    const params: unknown[] = [this.privadaId];
    const cond = ["i.privada_id = $1 AND i.estado <> 'retirado'"];
    if (q.estado) cond.push(`${VISIBLE} = $${params.push(q.estado)}`);
    if (q.q) cond.push(`i.numero_rev LIKE $${params.push(`${[...q.q].reverse().join('')}%`)}`);
    const donde = `${DESDE_INVENTARIO} WHERE ${cond.join(' AND ')}`;
    const filas: FilaInventario[] = await this.m.query(`SELECT ${COLUMNAS} ${donde} ORDER BY i.numero LIMIT ${tamano} OFFSET ${(pagina - 1) * tamano}`, params);
    const [{ n }]: { n: number }[] = await this.m.query(`SELECT count(*)::int AS n ${donde}`, params);
    const porEstado: { estado: EstadoVisible; n: number }[] = await this.m.query(
      `SELECT ${VISIBLE} AS estado, count(*)::int AS n ${DESDE_INVENTARIO} WHERE i.privada_id = $1 AND i.estado <> 'retirado' GROUP BY 1`, [this.privadaId],
    );
    const de = (e: EstadoVisible) => porEstado.find((x) => x.estado === e)?.n ?? 0;
    return {
      items: filas.map(dto), cantidad: n, pagina, tamano,
      totales: { todos: porEstado.reduce((s, x) => s + x.n, 0), libres: de('libre'), enUso: de('en_uso'), noDevueltos: de('no_devuelto'), bloqueados: de('bloqueado') },
    };
  }

  async detalle(numero: string): Promise<TagInventarioDetalleDto> {
    const fila = await this.fila(numero);
    const asignaciones = await this.asignaciones(numero);
    // El cambio que dejó el estado de hoy escribió su bitácora en la misma transacción (`now()`): la venta o la importación posterior mueve `estado_desde`.
    const [cambio]: { nombre: string | null; en: Date }[] = await this.m.query(
      `SELECT u.nombre, b.en FROM bitacora b LEFT JOIN usuarios u ON u.id = b.usuario_id
       WHERE b.privada_id = $1 AND b.entidad = 'inventario_tag' AND b.entidad_id = $2 AND b.en >= $3 ORDER BY b.id DESC LIMIT 1`,
      [this.privadaId, fila.id, fila.estado_desde],
    );
    return {
      ...dto(fila), cambio: cambio ? { nombre: cambio.nombre ?? '', en: cambio.en.toISOString() } : null,
      acciones: ACCIONES_INVENTARIO.filter((a) => transicionInventario(a, fila.estado, asignaciones.length > 0) !== null), asignaciones,
    };
  }

  private async fila(numero: string): Promise<FilaInventario> {
    const [f]: FilaInventario[] = /^\d{8}$/.test(numero)
      ? await this.m.query(`SELECT ${COLUMNAS} ${DESDE_INVENTARIO} WHERE i.privada_id = $1 AND i.numero = $2 AND i.estado <> 'retirado'`, [this.privadaId, numero])
      : [];
    if (!f) throw NO_ENCONTRADO();
    return f;
  }

  /** Cómo terminó cada una: `DEVUELTO` si el número se soltó al marcarlo devuelto (su bitácora `soltar_numero`); si no, por qué se canceló. */
  private async asignaciones(numero: string): Promise<AsignacionDto[]> {
    const filas: { id: string; titular_id: string; nombre: string; creado_en: Date; estado_admin: string; actual: boolean; baja_en: Date | null; motivo: string | null; causa: string | null }[] = await this.m.query(
      `SELECT g.id, g.titular_id, t.nombre, g.creado_en, g.estado_admin, g.asignacion_actual AS actual, g.baja_en, g.motivo_estado AS motivo,
         (SELECT b.despues->>'causa' FROM bitacora b WHERE b.privada_id = $1 AND b.entidad = 'tag' AND b.entidad_id = g.id::text AND b.accion = 'soltar_numero' ORDER BY b.id DESC LIMIT 1) AS causa
       FROM tags g JOIN titulares t ON t.id = g.titular_id WHERE g.privada_id = $1 AND g.numero = $2 ORDER BY g.asignacion_actual DESC, g.creado_en DESC`,
      [this.privadaId, numero],
    );
    return filas.map((f) => {
      const tiene = f.estado_admin !== 'cancelado';
      return {
        tagId: f.id, titularId: f.titular_id, nombre: f.nombre, desde: f.creado_en.toISOString(), hasta: tiene ? null : f.baja_en?.toISOString() ?? null,
        fin: tiene ? ('LO_TIENE' as const) : !f.actual && f.causa === 'devuelto' ? ('DEVUELTO' as const) : ('CANCELADO' as const), motivo: tiene ? null : f.motivo,
      };
    });
  }

  /**
   * Marcar devuelto, bloquear, quitar el bloqueo y corregir uno marcado por error. Candados: la asignación más reciente del número y después
   * el inventario (como la caja). Con ellos se vuelve a leer: si la caja lo vendió mientras tanto, ya está en uso y se rechaza.
   */
  async cambiarEstado(numero: string, d: CambiarEstadoInventarioDto): Promise<TagInventarioDetalleDto> {
    const { id } = await this.fila(numero);
    if (d.accion === 'bloquear' && !d.motivo) throw new ErrorApi(422, 'MOTIVO_REQUERIDO', 'Elige por qué se bloquea: perdido, robado o dañado.');
    const reciente = async (): Promise<{ id: string; actual: boolean } | undefined> =>
      (await this.m.query('SELECT id, asignacion_actual AS actual FROM tags WHERE privada_id = $1 AND numero = $2 ORDER BY asignacion_actual DESC, creado_en DESC LIMIT 1', [this.privadaId, numero]))[0];
    const previa = await reciente();
    if (previa) await this.m.query('SELECT 1 FROM tags WHERE id = $1 FOR UPDATE', [previa.id]);
    await bloquearNumeros(this.m, this.privadaId, [numero]);
    const [s] = await situacionDe(this.m, this.privadaId, [numero]);
    const tag = await reciente();
    const estado = estadoVisible(disponibilidad(s));
    if (!estado) throw NO_ENCONTRADO();
    const hacia = transicionInventario(d.accion, estado, tag !== undefined && !tag.actual);
    if (!hacia) throw this.noAplica(numero, estado, d.accion);

    const usuarioId = this.contexto.sesion().usuarioId;
    const motivo = d.accion === 'bloquear' ? (d.motivo as MotivoBloqueo) : null;
    if (tag && hacia === 'no_devuelto') {
      await this.m.query('UPDATE tags SET asignacion_actual = true, actualizado_en = now(), actualizado_por = $2 WHERE id = $1', [tag.id, usuarioId]);
      await this.bitacora.registrar({ entidad: 'tag', entidadId: tag.id, privadaId: this.privadaId, accion: 'recuperar_numero', despues: { numero } });
    } else if (tag?.actual) {
      await soltarAsignacion(this.m, tag.id, usuarioId);
      await this.bitacora.registrar({
        entidad: 'tag', entidadId: tag.id, privadaId: this.privadaId, accion: 'soltar_numero', despues: { numero, causa: motivo ? 'bloqueado' : 'devuelto', ...(motivo ? { motivoBloqueo: motivo } : {}) },
      });
    }
    const guardado: EstadoInventario = hacia === 'no_devuelto' ? 'entregado' : hacia === 'bloqueado' ? 'bloqueado' : 'libre';
    await cambiarNumero(this.m, this.privadaId, numero, guardado, motivo, usuarioId);
    await this.bitacora.registrar({
      entidad: 'inventario_tag', entidadId: id, privadaId: this.privadaId, accion: d.accion, antes: { numero, estado, ...(s.motivoBloqueo ? { motivoBloqueo: s.motivoBloqueo } : {}) },
      despues: { numero, estado: hacia, ...(motivo ? { motivoBloqueo: motivo } : {}) },
    });
    return this.detalle(numero);
  }

  private noAplica(numero: string, estado: EstadoVisible, accion: AccionInventario): ErrorApi {
    const detalles = { detalles: { numero, estado, accion } };
    if (estado === 'en_uso') return new ErrorApi(422, 'TAG_EN_USO', `El TAG ${numero} está en uso: primero cancélalo en la ficha de la persona.`, detalles);
    if (accion === 'no_devuelto' && estado === 'bloqueado') return new ErrorApi(422, 'TRANSICION_INVALIDA', `El TAG ${numero} está bloqueado: quita antes el bloqueo.`, detalles);
    return new ErrorApi(422, 'TRANSICION_INVALIDA', `Eso no se puede hacer con el TAG ${numero} como está ahora: revisa su estado.`, detalles);
  }

  // --- bloques ---

  private rango(d: BloqueDto): string {
    const ultimo = ultimoDelBloque(d.primero, d.cantidad);
    if (!ultimo) throw new ErrorApi(422, 'BLOQUE_FUERA_DE_RANGO', 'El último número pasaría de 8 dígitos.', { detalles: { primero: d.primero, cantidad: d.cantidad } });
    return ultimo;
  }

  async vistaPreviaBloque(d: BloqueDto): Promise<VistaPreviaBloqueDto> {
    const ultimo = this.rango(d);
    const { registrados, generados, enUsoSinRegistrar } = await rangoEnInventario(this.m, this.privadaId, d.primero, ultimo);
    if (registrados.length === d.cantidad) throw SIN_NUEVOS();
    return {
      primero: d.primero, ultimo, cantidad: d.cantidad, nuevos: d.cantidad - registrados.length - generados.length - enUsoSinRegistrar.length, generados: generados.length, enUsoSinRegistrar: enUsoSinRegistrar.length,
      yaRegistrados: registrados.length, numerosRegistrados: registrados.slice(0, MUESTRA),
    };
  }

  /** La misma llave devuelve el mismo bloque. Dos altas a la vez se forman en `candadoInventario`. */
  async crearBloque(d: CrearBloqueDto, cabecera: string | undefined): Promise<BloqueAgregadoDto> {
    const llave = this.llave(cabecera);
    const ultimo = this.rango(d);
    await candadoInventario(this.m, this.privadaId);
    const previo = await this.conLlave(llave);
    if (previo) return previo;
    const s = this.contexto.sesion();
    const b = await registrarBloque(this.m, { empresaId: s.empresaId as string, privadaId: this.privadaId, usuarioId: s.usuarioId, primero: d.primero, cantidad: d.cantidad, llave }, (nuevos, enUsoSinRegistrar, generados) => {
      if (nuevos + enUsoSinRegistrar + generados === 0) throw SIN_NUEVOS();
      if (nuevos !== d.nuevosEsperados) throw new ErrorApi(409, 'BLOQUE_CAMBIO', 'El inventario cambió. Revisa de nuevo.', { detalles: { nuevos, nuevosEsperados: d.nuevosEsperados } });
    });
    await this.bitacora.registrar({ entidad: 'inventario_bloque', entidadId: b.id, privadaId: this.privadaId, accion: 'crear', despues: { primero: d.primero, ultimo, agregados: b.agregados, ...(b.generados > 0 ? { generados: b.generados } : {}) } });
    return this.bloque(b.id);
  }

  private llave(cabecera: string | undefined): string {
    if (cabecera && cabecera.trim() !== '' && cabecera.length <= 100) return cabecera;
    throw new ErrorApi(400, 'VALIDACION', 'Hay datos inválidos en la solicitud.', { campos: [{ campo: 'Idempotency-Key', codigo: 'invalido', mensaje: 'Falta la cabecera Idempotency-Key (hasta 100 caracteres).' }] });
  }

  private async conLlave(llave: string): Promise<BloqueAgregadoDto | null> {
    const [previo]: { id: string }[] = await this.m.query('SELECT id FROM inventario_bloques WHERE privada_id = $1 AND idempotency_key = $2', [this.privadaId, llave]);
    return previo ? this.bloque(previo.id) : null;
  }

  // --- inventario base (spec 049) ---

  private async planBase(d: BaseDto): Promise<{ vista: VistaPreviaBaseDto; numeros: number[] }> {
    const siguientes = d.siguientes ?? SIGUIENTES_POR_OMISION;
    const { registrados, ultimo } = await numerosDePrivada(this.m, this.privadaId);
    if (registrados.length === 0 && d.desde === undefined) throw new ErrorApi(422, 'INVENTARIO_VACIO', 'Todavía no hay TAGs en el inventario. Escribe desde qué número generar.');
    // Con solo generados no hay último: se propone desde el primero de ellos, que ya está, y no se alarga.
    const sugerido = ultimo !== null ? ultimo + 1 : registrados.length > 0 ? registrados.reduce((a, b) => Math.min(a, b)) : null;
    const desde = d.desde !== undefined ? Number(d.desde) : (sugerido as number);
    const hasta = desde + siguientes - 1;
    if (siguientes > 0 && comoNumero(hasta) === null) throw new ErrorApi(422, 'BLOQUE_FUERA_DE_RANGO', 'El último número pasaría de 8 dígitos.', { detalles: { desde: comoNumero(desde), siguientes } });
    const limites = registrados.reduce<[number, number]>(([a, b], n) => [Math.min(a, n), Math.max(b, n)], siguientes > 0 ? [desde, hasta] : [Infinity, -Infinity]);
    const deOtras = limites[0] <= limites[1] ? await numerosDeOtras(this.m, this.privadaId, ...limites) : new Set<number>();
    const p = planearBase(registrados, { desde, siguientes }, deOtras);
    const nuevos = p.rellenados.length + p.generados.length;
    if (nuevos > TOPE_BASE) throw new ErrorApi(422, 'BASE_DEMASIADO_GRANDE', `Serían ${nuevos.toLocaleString('es-MX')} números: el tope es ${TOPE_BASE.toLocaleString('es-MX')} de una vez.`, { detalles: { nuevos, tope: TOPE_BASE } });
    const enTramo = siguientes > 0 ? registrados.filter((n) => n >= desde && n <= hasta).length : 0;
    const vista: VistaPreviaBaseDto = {
      registrados: registrados.length, ultimoRegistrado: ultimo === null ? null : comoNumero(ultimo), desdeSugerido: sugerido === null ? null : comoNumero(sugerido), huecos: p.huecos, rellenados: p.rellenados.length, siguientes,
      primero: siguientes > 0 ? comoNumero(desde) : null, ultimo: siguientes > 0 ? comoNumero(hasta) : null, yaRegistrados: enTramo, enOtraPrivada: p.ajenos, nuevos,
    };
    // Con las cifras: la pantalla las muestra igual, y de ahí sale el número que se propone.
    if (nuevos === 0) throw new ErrorApi(422, 'BASE_SIN_NUEVOS', 'Esos números ya están en el inventario. No hay números nuevos.', { detalles: { ...vista } });
    return { numeros: [...p.rellenados, ...p.generados], vista };
  }

  async vistaPreviaBase(d: BaseDto): Promise<VistaPreviaBaseDto> {
    return (await this.planBase(d)).vista;
  }

  /** La misma llave devuelve el mismo inventario base. Se calcula otra vez con los candados: si ya son otros, no se crea nada. */
  async crearBase(d: CrearBaseDto, cabecera: string | undefined): Promise<BloqueAgregadoDto> {
    const llave = this.llave(cabecera);
    const s = this.contexto.sesion();
    await candadoBase(this.m, s.empresaId as string);
    await candadoInventario(this.m, this.privadaId);
    const previo = await this.conLlave(llave);
    if (previo) return previo;
    const { vista, numeros } = await this.planBase(d);
    if (vista.nuevos !== d.nuevosEsperados) throw new ErrorApi(409, 'INVENTARIO_CAMBIO', 'El inventario cambió. Revisa de nuevo.', { detalles: { nuevos: vista.nuevos, nuevosEsperados: d.nuevosEsperados } });
    const id = await registrarBase(this.m, { empresaId: s.empresaId as string, privadaId: this.privadaId, usuarioId: s.usuarioId, llave, rellenados: vista.rellenados }, numeros);
    const { huecos, rellenados, siguientes, primero, ultimo, nuevos } = vista;
    await this.bitacora.registrar({ entidad: 'inventario_bloque', entidadId: id, privadaId: this.privadaId, accion: 'crear_base', despues: { huecos, rellenados, siguientes, primero, ultimo, agregados: nuevos } });
    return this.bloque(id);
  }

  /** Quita del inventario los que siguen libres y nunca se han entregado; los demás se quedan. Un inventario base, solo el administrador. */
  async deshacerBloque(id: string): Promise<BloqueDeshechoDto> {
    const [b]: { id: string; tipo: string }[] = await this.m.query('SELECT id, tipo FROM inventario_bloques WHERE privada_id = $1 AND id = $2', [this.privadaId, id]);
    if (!b) throw NO_ENCONTRADO();
    if (b.tipo === 'base' && !puede('inventario.base', this.contexto.sesion().rol)) throw new ErrorApi(403, 'SIN_PERMISO', 'No tienes permiso para esta acción.', { detalles: { accion: 'inventario.base', rolRequerido: ['administrador'] } });
    await candadoInventario(this.m, this.privadaId);
    await this.m.query('SELECT 1 FROM inventario_tags WHERE privada_id = $1 AND bloque_id = $2 ORDER BY numero FOR UPDATE', [this.privadaId, id]);
    const usuarioId = this.contexto.sesion().usuarioId;
    const [, quitados]: [unknown, number] = await this.m.query(
      `UPDATE inventario_tags i SET estado = 'retirado', estado_desde = now(), actualizado_en = now(), actualizado_por = $3 WHERE i.privada_id = $1 AND i.bloque_id = $2 AND ${POR_QUITAR}`,
      [this.privadaId, id, usuarioId],
    );
    if (quitados === 0) throw new ErrorApi(409, 'BLOQUE_SIN_LIBRES', 'De este bloque ya no queda ninguno por quitar.');
    const [[total]]: [{ quedan: number }[], number] = await this.m.query(
      `UPDATE inventario_bloques SET deshecho_en = now(), deshecho_por = $3, quitados = quitados + $4, actualizado_en = now(), actualizado_por = $3
       WHERE privada_id = $1 AND id = $2 RETURNING agregados - quitados - pasados AS quedan`,
      [this.privadaId, id, usuarioId, quitados],
    );
    await this.bitacora.registrar({ entidad: 'inventario_bloque', entidadId: id, privadaId: this.privadaId, accion: 'deshacer', despues: { quitados } });
    return { id, quitados, seQuedaron: total.quedan };
  }

  private async bloques(id: string | null): Promise<BloqueAgregadoDto[]> {
    const filas: { id: string; tipo: 'bloque' | 'base'; primero: string; ultimo: string; agregados: number; rellenados: number; generados: number; pasados: number; quitados: number; creado_en: Date; creado_por: string | null; nombre: string | null; deshecho_en: Date | null; por_quitar: number }[] = await this.m.query(
      `SELECT b.id, b.tipo, b.primero, b.ultimo, b.agregados, b.rellenados, b.generados, b.pasados, b.quitados, b.creado_en, b.creado_por, u.nombre, b.deshecho_en,
         (SELECT count(*)::int FROM inventario_tags i WHERE i.privada_id = b.privada_id AND i.bloque_id = b.id AND ${POR_QUITAR}) AS por_quitar
       FROM inventario_bloques b LEFT JOIN usuarios u ON u.id = b.creado_por
       WHERE b.privada_id = $1 AND ($2::uuid IS NULL OR b.id = $2) ORDER BY b.creado_en DESC, b.id DESC LIMIT ${BLOQUES}`,
      [this.privadaId, id],
    );
    return filas.map((f) => ({
      id: f.id, tipo: f.tipo, primero: f.primero, ultimo: f.ultimo, agregados: f.agregados, rellenados: f.rellenados, generados: f.generados, pasados: f.pasados, en: f.creado_en.toISOString(), por: f.creado_por ? { id: f.creado_por, nombre: f.nombre ?? '' } : null,
      porQuitar: f.por_quitar, quitados: f.quitados, seQuedan: f.agregados - f.quitados - f.pasados - f.por_quitar, deshechoEn: f.deshecho_en?.toISOString() ?? null,
    }));
  }

  private async bloque(id: string): Promise<BloqueAgregadoDto> {
    return (await this.bloques(id))[0];
  }

  async listarBloques(): Promise<ListaBloquesDto> {
    const items = await this.bloques(null);
    // El inventario base no cuenta: propondría un número después de los generados y se saltaría el paquete real.
    const [ultimo]: { ultimo: string }[] = await this.m.query(
      "SELECT ultimo FROM inventario_bloques WHERE privada_id = $1 AND tipo = 'bloque' AND deshecho_en IS NULL AND agregados > 0 ORDER BY creado_en DESC, id DESC LIMIT 1", [this.privadaId],
    );
    return { items, siguienteNumero: ultimo ? siguienteNumero(ultimo.ultimo) : null };
  }

  // --- caja ---

  /** Lo que la caja dice bajo el número al completar 8 dígitos. No aparta nada: al cobrar se vuelve a revisar con candado. */
  async disponibilidad(numero: string, sustituyeTicketId?: string): Promise<DisponibilidadTagDto> {
    const [s] = await situacionDe(this.m, this.privadaId, [numero]);
    const estado = disponibilidad(s);
    const reutiliza = estado === 'NO_DEVUELTO' && sustituyeTicketId && s.titularId
      ? (await tagsReutilizables(this.m, this.privadaId, sustituyeTicketId, s.titularId)).some((t) => t.tagId === s.tagId)
      : false;
    const disponible = estado === 'LIBRE' || reutiliza;
    return {
      numero, disponible, estado, persona: s.titularId ? { titularId: s.titularId, nombre: s.titular ?? '' } : null, motivoBloqueo: s.motivoBloqueo,
      mensaje: disponible ? null : mensajeNoDisponible(estado, { numero, titular: s.titular, motivoBloqueo: s.motivoBloqueo, gestiona: puede('inventario.gestionar', this.contexto.sesion().rol) }),
    };
  }
}
