import { Controller, Get, Inject, Injectable, Module, Query } from '@nestjs/common';
import { ApiOkResponse } from '@nestjs/swagger';
import { In } from 'typeorm';
import type { Config } from '../../comun/config';
import { Permiso } from '../../comun/decoradores';
import { diasAlCorte } from '../../core/calendario';
import { normalizarTexto } from '../../core/unidad';
import { ContextoSolicitud } from '../../db/contexto-solicitud';
import { CONFIG } from '../../db/db.module';
import { Calle, Tag, Titular, Unidad } from '../../db/entidades';
import { contextoEstado, resumenDeTags } from '../titulares/estado-tags';
import { nombresDeEdificios } from '../unidades/edificios';
import { ConsultaBusquedaDto, EstadoBusqueda, RespuestaBusquedaDto, ResultadoBusquedaDto, TipoResultado } from './busqueda.dto';
import { coincidencias } from './coincidencias-sql';
import { sqlEstadoTag } from './suspension-sql';

const MAXIMO = 10;
const ORDEN_TIPO: TipoResultado[] = ['ticket', 'tag', 'marbete', 'vehiculo', 'unidad', 'titular'];

interface Candidato {
  tipo: TipoResultado;
  id: string;
  titulo: string;
  coincide: string;
  exacta: boolean;
  score: number;
  titularId: string | null;
}

/** Una sola búsqueda (REQ-35 a REQ-38, REQ-92, REQ-113), solo de la privada activa y con un máximo de 10 resultados. */
@Injectable()
export class BusquedaService {
  constructor(
    private readonly contexto: ContextoSolicitud,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  async buscar(q: string, incluirBajas: boolean, estado?: EstadoBusqueda): Promise<ResultadoBusquedaDto[]> {
    const m = this.contexto.manager();
    const p = this.contexto.sesion().privadaActivaId as string;
    const c = coincidencias(q);
    // Spec 017 (D-3) y 019: con `estado`, solo titulares con al menos un TAG activo Moroso o Suspendido. El filtro va en
    // cada consulta (antes de su límite) para no perder resultados; sin texto, lista esos titulares por nombre.
    const conEstado = estado ? await this.titularesEnEstado(estado) : null;
    if (!c) return conEstado ? this.listarEnEstado(conEstado, incluirBajas) : [];
    const { compacto, digitos } = c;
    const todos = new Map<string, Candidato>();
    const agregar = (x: Omit<Candidato, 'id'> & { id: string }) => {
      const k = `${x.tipo}:${x.id}`;
      const previo = todos.get(k);
      if (!previo || previo.score < x.score) todos.set(k, x);
    };
    const visible = 'AND ($3::boolean OR (t.estado = \'activo\' AND g.estado_admin <> \'cancelado\'))';

    // TAG exacto (8 dígitos) o por sus últimos dígitos (4 o más): índice de `numero_rev`.
    if (c.tag) {
      const completo = c.tagCompleto;
      const filas: { id: string; numero: string; titular_id: string }[] = await m.query(
        `SELECT g.id, g.numero, g.titular_id FROM tags g JOIN titulares t ON t.id = g.titular_id
         WHERE g.privada_id = $1 AND g.asignacion_actual AND ${c.tag.sql('$2')} ${visible} AND ($4::uuid[] IS NULL OR g.titular_id = ANY ($4)) ORDER BY g.numero LIMIT ${MAXIMO}`,
        [p, c.tag.valor, incluirBajas, conEstado],
      );
      for (const f of filas) agregar({ tipo: 'tag', id: f.id, titulo: `TAG ${f.numero}`, coincide: 'TAG', exacta: completo, score: completo ? 100 : 60, titularId: f.titular_id });
    }

    // Folio de ticket exacto.
    if (c.folio) {
      const filas: { id: string; folio: string; titular_id: string }[] = await m.query(`SELECT k.id, k.folio, k.titular_id FROM tickets k WHERE k.privada_id = $1 AND ${c.folio.sql('$2')} AND ($3::uuid[] IS NULL OR k.titular_id = ANY ($3))`, [p, c.folio.valor, conEstado]);
      for (const f of filas) agregar({ tipo: 'ticket', id: f.id, titulo: `Ticket ${f.folio}`, coincide: 'folio', exacta: digitos === String(Number(digitos)), score: digitos === String(Number(digitos)) ? 100 : 40, titularId: f.titular_id });
    }

    // Marbete por folio.
    const marbetes: { id: string; folio: string; placas: string | null; titular_id: string | null }[] = await m.query(
      `SELECT mb.id, mb.folio, v.placas, v.titular_id FROM marbetes mb LEFT JOIN vehiculos v ON v.id = mb.vehiculo_id WHERE mb.privada_id = $1 AND ${c.marbete.sql('$2')} AND ($3::uuid[] IS NULL OR v.titular_id = ANY ($3))`,
      [p, c.marbete.valor, conEstado],
    );
    for (const f of marbetes) agregar({ tipo: 'marbete', id: f.id, titulo: `Marbete ${f.folio}${f.placas ? ` · ${f.placas}` : ''}`, coincide: 'marbete', exacta: true, score: 90, titularId: f.titular_id });

    // Placas, sin guiones ni espacios.
    if (c.placas) {
      const filas: { id: string; placas: string; placas_norm: string; titular_id: string }[] = await m.query(
        `SELECT v.id, v.placas, v.placas_norm, v.titular_id FROM vehiculos v JOIN titulares t ON t.id = v.titular_id
         WHERE v.privada_id = $1 AND ${c.placas.sql('$2')} AND ($3::boolean OR t.estado = 'activo') AND ($4::uuid[] IS NULL OR t.id = ANY ($4)) ORDER BY v.placas LIMIT ${MAXIMO}`,
        [p, c.placas.valor, incluirBajas, conEstado],
      );
      for (const f of filas) agregar({ tipo: 'vehiculo', id: f.id, titulo: `Placas ${f.placas}`, coincide: 'placas', exacta: false, score: f.placas_norm === compacto ? 80 : 35, titularId: f.titular_id });
    }

    // Celular.
    if (c.celular) {
      const filas: { id: string; nombre: string; celular: string }[] = await m.query(
        `SELECT t.id, t.nombre, t.celular FROM titulares t WHERE t.privada_id = $1 AND ${c.celular.sql('$2')} AND ($3::boolean OR t.estado = 'activo') AND ($4::uuid[] IS NULL OR t.id = ANY ($4)) ORDER BY t.nombre LIMIT ${MAXIMO}`,
        [p, c.celular.valor, incluirBajas, conEstado],
      );
      for (const f of filas) agregar({ tipo: 'titular', id: f.id, titulo: f.nombre, coincide: 'celular', exacta: false, score: f.celular === digitos ? 80 : 30, titularId: f.id });
    }

    // Nombre, razón social y alumno (texto normalizado con índice trigram).
    if (c.nombre) {
      const filas: { id: string; nombre: string; busqueda: string }[] = await m.query(
        `SELECT t.id, t.nombre, t.busqueda FROM titulares t WHERE t.privada_id = $1 AND ${c.nombre.sql('$2')} AND ($3::boolean OR t.estado = 'activo') AND ($4::uuid[] IS NULL OR t.id = ANY ($4)) ORDER BY t.nombre LIMIT ${MAXIMO}`,
        [p, c.nombre.valor, incluirBajas, conEstado],
      );
      for (const f of filas) agregar({ tipo: 'titular', id: f.id, titulo: f.nombre, coincide: 'nombre', exacta: false, score: normalizarTexto(f.nombre).startsWith(c.texto) ? 50 : 45, titularId: f.id });
    }

    // Unidad (clave o texto) y sus titulares (REQ-113). Spec 058: primero la escrita completa, vacía u ocupada (el selector de casas de la web
    // elige de aquí); luego las ocupadas, cada una seguida de su gente; las demás vacías, al final de todo, para que no tapen a las personas.
    if (c.unidad) {
      const unidades: { id: string; clave: string; ocupada: boolean; completa: boolean }[] = await m.query(
        `SELECT u.id, u.clave, u.ocupada, u.completa FROM (
           SELECT u.id, u.clave, EXISTS (SELECT 1 FROM titulares t WHERE t.unidad_id = u.id AND ($3::boolean OR t.estado = 'activo')) AS ocupada,
             ${c.completa?.sql('$4') ?? 'false'} AS completa, u.busqueda
           FROM unidades u WHERE u.privada_id = $1 AND ${c.unidad.sql('$2')}
         ) u ORDER BY u.completa DESC, CASE WHEN u.completa THEN ${c.enOrden?.sql('$5') ?? 'false'} END DESC, u.ocupada DESC, u.clave LIMIT ${MAXIMO}`,
        [p, c.unidad.valor, incluirBajas, ...(c.completa && c.enOrden ? [c.completa.valor, c.enOrden.valor] : [])],
      );
      const puntos = new Map(unidades.map((u, i) => [u.id, u.completa ? 110 - i / 100 : u.ocupada ? 55 - i / 100 : 10]));
      // Con `estado` la unidad no se lista (no es un titular); sí sus habitantes que cumplen el filtro.
      for (const u of conEstado ? [] : unidades) {
        agregar({ tipo: 'unidad', id: u.id, titulo: `Unidad ${u.clave}`, coincide: 'unidad', exacta: false, score: puntos.get(u.id) as number, titularId: null });
      }
      if (unidades.some((u) => u.ocupada)) {
        const habitantes: { id: string; nombre: string; unidad_id: string }[] = await m.query(
          `SELECT t.id, t.nombre, t.unidad_id FROM titulares t WHERE t.privada_id = $1 AND t.unidad_id = ANY ($2::uuid[]) AND ($3::boolean OR t.estado = 'activo') AND ($4::uuid[] IS NULL OR t.id = ANY ($4)) ORDER BY t.nombre`,
          [p, unidades.map((u) => u.id), incluirBajas, conEstado],
        );
        for (const t of habitantes) agregar({ tipo: 'titular', id: t.id, titulo: t.nombre, coincide: 'unidad', exacta: false, score: (puntos.get(t.unidad_id) as number) - 0.005, titularId: t.id });
      }
    }

    const elegidos = [...todos.values()]
      .sort((a, b) => b.score - a.score || ORDEN_TIPO.indexOf(a.tipo) - ORDEN_TIPO.indexOf(b.tipo) || a.titulo.localeCompare(b.titulo))
      .slice(0, MAXIMO);
    return this.completar(elegidos);
  }

  /**
   * Titulares de la privada activa con al menos un TAG activo hoy (en la zona de la privada) en el estado pedido:
   * `moroso` = cualquier SUSPENDER (desde el primer corte; decisión del Chief del 2026-12-18) sin suspensión vigente;
   * `suspendido` (spec 019, reutilizado) = con suspensión vigente (lo suspendió un supervisor o administrador).
   */
  private async titularesEnEstado(estado: EstadoBusqueda): Promise<string[]> {
    const m = this.contexto.manager();
    const p = this.contexto.sesion().privadaActivaId as string;
    const ce = await contextoEstado(m, p, this.config);
    const condicion = sqlEstadoTag('dia.hoy', 'dia.dias')[estado];
    const filas: { titular_id: string }[] = await m.query(
      // Los parámetros van en `dia`: `suspendido` no usa los días para pagar y Postgres rechaza un parámetro sin usar.
      `SELECT DISTINCT g.titular_id FROM tags g JOIN privadas pr ON pr.id = g.privada_id CROSS JOIN (SELECT $2::date AS hoy, $3::int AS dias) dia
       WHERE g.privada_id = $1 AND g.estado_admin = 'activo' AND ${condicion}`,
      [p, ce.hoy, diasAlCorte(ce.hoy, ce.diaInicio, ce.diasParaPagar, ce.calendario)],
    );
    return filas.map((f) => f.titular_id);
  }

  /** Sin texto y con `estado`: los titulares filtrados, por nombre, hasta 10. */
  private async listarEnEstado(ids: string[], incluirBajas: boolean): Promise<ResultadoBusquedaDto[]> {
    const m = this.contexto.manager();
    const p = this.contexto.sesion().privadaActivaId as string;
    const filas: { id: string; nombre: string }[] = await m.query(
      `SELECT t.id, t.nombre FROM titulares t WHERE t.privada_id = $1 AND t.id = ANY ($2::uuid[]) AND ($3::boolean OR t.estado = 'activo') ORDER BY t.nombre, t.id LIMIT ${MAXIMO}`,
      [p, ids, incluirBajas],
    );
    return this.completar(filas.map((f) => ({ tipo: 'titular', id: f.id, titulo: f.nombre, coincide: 'estado', exacta: false, score: 0, titularId: f.id })));
  }

  /**
   * Tipo, domicilio, número de TAGs y cuántos están en SUSPENDER (y de esos, cuántos MOROSO; spec 017, D-3), por cada titular que se
   * muestra (REQ-36). Spec 019: los suspendidos se cuentan aparte (`tagsSuspendidos`) y no entran en los otros dos conteos.
   */
  private async completar(elegidos: Candidato[]): Promise<ResultadoBusquedaDto[]> {
    const m = this.contexto.manager();
    const p = this.contexto.sesion().privadaActivaId as string;
    const ids = [...new Set(elegidos.map((c) => c.titularId).filter((x): x is string => !!x))];
    const titulares = ids.length ? await m.find(Titular, { where: { id: In(ids) } }) : [];
    const unidades = titulares.some((t) => t.unidadId) ? await m.find(Unidad, { where: { id: In(titulares.map((t) => t.unidadId).filter((x): x is string => !!x)) } }) : [];
    const calles = unidades.length ? await m.find(Calle, { where: { id: In(unidades.map((u) => u.calleId)) } }) : [];
    const edificios = await nombresDeEdificios(m, unidades);
    const tags = ids.length ? await m.find(Tag, { where: { titularId: In(ids) } }) : [];
    const ce = await contextoEstado(m, p, this.config);
    return elegidos.map((c) => {
      const t = titulares.find((x) => x.id === c.titularId);
      const u = unidades.find((x) => x.id === t?.unidadId);
      const resumen = resumenDeTags(tags.filter((x) => x.titularId === c.titularId), t, ce);
      return {
        tipo: c.tipo,
        id: c.id,
        titulo: c.titulo,
        coincide: c.coincide,
        exacta: c.exacta,
        titularId: c.titularId,
        titularNombre: t?.nombre ?? null,
        tipoTitular: t?.tipo ?? null,
        domicilio: u ? [calles.find((x) => x.id === u.calleId)?.nombre, u.edificioId && edificios.get(u.edificioId), u.interior].filter(Boolean).join(', ') : null,
        numeroDeTags: resumen.total,
        tagsEnSuspender: resumen.enSuspender,
        tagsMorosos: resumen.morosos,
        tagsSuspendidos: resumen.suspendidos,
        accesoPadresSuspendido: resumen.accesoPadresSuspendido,
      };
    });
  }
}

@Controller('busqueda')
export class BusquedaController {
  constructor(private readonly busqueda: BusquedaService) {}

  /** Un solo campo: titular, TAG (completo o por sus últimos 4 dígitos o más), placas, celular, unidad, alumno, folio o marbete. */
  @Get()
  @Permiso('ticket.cobrar')
  @ApiOkResponse({ type: RespuestaBusquedaDto })
  async buscar(@Query() q: ConsultaBusquedaDto): Promise<RespuestaBusquedaDto> {
    return { resultados: await this.busqueda.buscar(q.q ?? '', q.incluirBajas ?? false, q.estado) };
  }
}

@Module({ controllers: [BusquedaController], providers: [BusquedaService] })
export class BusquedaModule {}
