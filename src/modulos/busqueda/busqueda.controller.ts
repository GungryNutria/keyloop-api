import { Controller, Get, Inject, Injectable, Module, Query } from '@nestjs/common';
import { ApiOkResponse } from '@nestjs/swagger';
import { In } from 'typeorm';
import type { Config } from '../../comun/config';
import { Permiso } from '../../comun/decoradores';
import { estadoCobranza, suspension } from '../../core/estado-cobranza';
import { estadoConReanudacion, reanudadoVigente, suspendidoVigente } from '../../core/suspendido';
import { normalizarTexto } from '../../core/unidad';
import { ContextoSolicitud } from '../../db/contexto-solicitud';
import { CONFIG } from '../../db/db.module';
import { Calle, Tag, Titular, Unidad } from '../../db/entidades';
import { accesoPadresSuspendido, contextoEstado } from '../titulares/estado-tags';
import { ConsultaBusquedaDto, EstadoBusqueda, RespuestaBusquedaDto, ResultadoBusquedaDto, TipoResultado } from './busqueda.dto';
import { sqlSuspension } from './suspension-sql';

const MAXIMO = 10;
const ORDEN_TIPO: TipoResultado[] = ['ticket', 'tag', 'marbete', 'vehiculo', 'unidad', 'titular'];
/** Palabras que describen la dirección pero no están en el texto normalizado de la unidad. */
const PALABRAS_DE_DIRECCION = new Set(['torre', 'edificio', 'edif', 'depto', 'dpto', 'departamento', 'casa', 'int', 'interior']);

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
    const qn = normalizarTexto(q);
    // Spec 017 (D-3) y 019: con `estado`, solo titulares con al menos un TAG activo Moroso o Suspendido. El filtro va en
    // cada consulta (antes de su límite) para no perder resultados; sin texto, lista esos titulares por nombre.
    const conEstado = estado ? await this.titularesEnEstado(estado) : null;
    if (qn.length < 2) return conEstado ? this.listarEnEstado(conEstado, incluirBajas) : [];
    const digitos = q.replace(/\D/g, '');
    const compacto = qn.replace(/[^a-z0-9]/g, '');
    const palabras = qn.split(/[^a-z0-9ñ]+/).filter(Boolean);
    const patrones = (ps: string[]) => ps.map((x) => `(^| )${x}`);
    const todos = new Map<string, Candidato>();
    const agregar = (c: Omit<Candidato, 'id'> & { id: string }) => {
      const k = `${c.tipo}:${c.id}`;
      const previo = todos.get(k);
      if (!previo || previo.score < c.score) todos.set(k, c);
    };
    const visible = 'AND ($3::boolean OR (t.estado = \'activo\' AND g.estado_admin <> \'cancelado\'))';

    // TAG exacto (8 dígitos) o por sus últimos dígitos (4 o más): índice de `numero_rev`.
    if (/^\d{4,8}$/.test(digitos) && digitos.length === compacto.length) {
      const completo = digitos.length === 8;
      const filas: { id: string; numero: string; titular_id: string }[] = await m.query(
        `SELECT g.id, g.numero, g.titular_id FROM tags g JOIN titulares t ON t.id = g.titular_id
         WHERE g.privada_id = $1 AND g.asignacion_actual AND ${completo ? 'g.numero = $2' : 'g.numero_rev LIKE $2'} ${visible} AND ($4::uuid[] IS NULL OR g.titular_id = ANY ($4)) ORDER BY g.numero LIMIT ${MAXIMO}`,
        [p, completo ? digitos : `${[...digitos].reverse().join('')}%`, incluirBajas, conEstado],
      );
      for (const f of filas) agregar({ tipo: 'tag', id: f.id, titulo: `TAG ${f.numero}`, coincide: 'TAG', exacta: completo, score: completo ? 100 : 60, titularId: f.titular_id });
    }

    // Folio de ticket exacto.
    if (digitos.length > 0 && digitos.length === compacto.length && digitos.length <= 9 && Number(digitos) > 0) {
      const filas: { id: string; folio: string; titular_id: string }[] = await m.query('SELECT id, folio, titular_id FROM tickets WHERE privada_id = $1 AND folio = $2 AND ($3::uuid[] IS NULL OR titular_id = ANY ($3))', [p, Number(digitos), conEstado]);
      for (const f of filas) agregar({ tipo: 'ticket', id: f.id, titulo: `Ticket ${f.folio}`, coincide: 'folio', exacta: digitos === String(Number(digitos)), score: digitos === String(Number(digitos)) ? 100 : 40, titularId: f.titular_id });
    }

    // Marbete por folio.
    const marbetes: { id: string; folio: string; placas: string | null; titular_id: string | null }[] = await m.query(
      `SELECT mb.id, mb.folio, v.placas, v.titular_id FROM marbetes mb LEFT JOIN vehiculos v ON v.id = mb.vehiculo_id WHERE mb.privada_id = $1 AND mb.folio = $2 AND ($3::uuid[] IS NULL OR v.titular_id = ANY ($3))`,
      [p, q.trim(), conEstado],
    );
    for (const f of marbetes) agregar({ tipo: 'marbete', id: f.id, titulo: `Marbete ${f.folio}${f.placas ? ` · ${f.placas}` : ''}`, coincide: 'marbete', exacta: true, score: 90, titularId: f.titular_id });

    // Placas, sin guiones ni espacios.
    if (compacto.length >= 3) {
      const filas: { id: string; placas: string; placas_norm: string; titular_id: string }[] = await m.query(
        `SELECT v.id, v.placas, v.placas_norm, v.titular_id FROM vehiculos v JOIN titulares t ON t.id = v.titular_id
         WHERE v.privada_id = $1 AND v.placas_norm LIKE $2 AND ($3::boolean OR t.estado = 'activo') AND ($4::uuid[] IS NULL OR t.id = ANY ($4)) ORDER BY v.placas LIMIT ${MAXIMO}`,
        [p, `%${compacto}%`, incluirBajas, conEstado],
      );
      for (const f of filas) agregar({ tipo: 'vehiculo', id: f.id, titulo: `Placas ${f.placas}`, coincide: 'placas', exacta: false, score: f.placas_norm === compacto ? 80 : 35, titularId: f.titular_id });
    }

    // Celular.
    if (digitos.length >= 4 && digitos.length === compacto.length) {
      const filas: { id: string; nombre: string; celular: string }[] = await m.query(
        `SELECT t.id, t.nombre, t.celular FROM titulares t WHERE t.privada_id = $1 AND t.celular <> '0000000000' AND t.celular LIKE $2 AND ($3::boolean OR t.estado = 'activo') AND ($4::uuid[] IS NULL OR t.id = ANY ($4)) ORDER BY t.nombre LIMIT ${MAXIMO}`,
        [p, `%${digitos}%`, incluirBajas, conEstado],
      );
      for (const f of filas) agregar({ tipo: 'titular', id: f.id, titulo: f.nombre, coincide: 'celular', exacta: false, score: f.celular === digitos ? 80 : 30, titularId: f.id });
    }

    // Nombre, razón social y alumno (texto normalizado con índice trigram).
    if (palabras.length > 0) {
      const filas: { id: string; nombre: string; busqueda: string }[] = await m.query(
        `SELECT t.id, t.nombre, t.busqueda FROM titulares t WHERE t.privada_id = $1 AND t.busqueda ~ ALL ($2::text[]) AND ($3::boolean OR t.estado = 'activo') AND ($4::uuid[] IS NULL OR t.id = ANY ($4)) ORDER BY t.nombre LIMIT ${MAXIMO}`,
        [p, patrones(palabras), incluirBajas, conEstado],
      );
      for (const f of filas) agregar({ tipo: 'titular', id: f.id, titulo: f.nombre, coincide: 'nombre', exacta: false, score: normalizarTexto(f.nombre).startsWith(qn) ? 50 : 45, titularId: f.id });
    }

    // Unidad (clave o texto) y sus titulares (REQ-113).
    const palabrasUnidad = palabras.filter((x) => !PALABRAS_DE_DIRECCION.has(x));
    if (palabrasUnidad.length > 0) {
      const unidades: { id: string; clave: string }[] = await m.query(
        `SELECT u.id, u.clave FROM unidades u WHERE u.privada_id = $1 AND u.busqueda ~ ALL ($2::text[]) AND u.estado = 'activa' ORDER BY u.clave LIMIT ${MAXIMO}`,
        [p, patrones(palabrasUnidad)],
      );
      // Con `estado` la unidad no se lista (no es un titular); sí sus habitantes que cumplen el filtro.
      for (const u of conEstado ? [] : unidades) {
        agregar({ tipo: 'unidad', id: u.id, titulo: `Unidad ${u.clave}`, coincide: 'unidad', exacta: false, score: 55, titularId: null });
      }
      if (unidades.length > 0) {
        const habitantes: { id: string; nombre: string }[] = await m.query(
          `SELECT t.id, t.nombre FROM titulares t WHERE t.privada_id = $1 AND t.unidad_id = ANY ($2::uuid[]) AND ($3::boolean OR t.estado = 'activo') AND ($4::uuid[] IS NULL OR t.id = ANY ($4)) ORDER BY t.nombre`,
          [p, unidades.map((u) => u.id), incluirBajas, conEstado],
        );
        for (const t of habitantes) agregar({ tipo: 'titular', id: t.id, titulo: t.nombre, coincide: 'unidad', exacta: false, score: 54, titularId: t.id });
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
    const vigente = 'suspendido_vigente(g.suspendido_desde, $2::date, pr.dia_inicio_periodo)';
    const etiqueta = sqlSuspension({ pagadoHasta: 'g.pagado_hasta', sinCobro: 'g.sin_cobro', hoy: '$2::date', gracia: 'pr.meses_gracia', aviso: 'pr.dias_aviso', dia: 'pr.dia_inicio_periodo', diasPagar: 'pr.dias_para_pagar' });
    // Un reanudado en su periodo no es Moroso aunque haya pasado el corte (`reanudado_vigente`, spec 019).
    const reanudado = 'reanudado_vigente(g.reanudado_periodo, g.pagado_hasta, $2::date, pr.dia_inicio_periodo)';
    const condicion = estado === 'suspendido' ? vigente : `NOT ${vigente} AND NOT ${reanudado} AND (${etiqueta}) IN ('SUSPENDIDO', 'MOROSO')`;
    const filas: { titular_id: string }[] = await m.query(
      `SELECT DISTINCT g.titular_id FROM tags g JOIN privadas pr ON pr.id = g.privada_id
       WHERE g.privada_id = $1 AND g.estado_admin = 'activo' AND ${condicion}`,
      [p, ce.hoy],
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
    const tags = ids.length ? await m.find(Tag, { where: { titularId: In(ids) } }) : [];
    const ce = await contextoEstado(m, p, this.config);
    return elegidos.map((c) => {
      const t = titulares.find((x) => x.id === c.titularId);
      const u = unidades.find((x) => x.id === t?.unidadId);
      const propios = tags.filter((x) => x.titularId === c.titularId && x.estadoAdmin !== 'cancelado');
      const activos = propios.filter((x) => x.estadoAdmin === 'activo');
      const suspendidos = activos.filter((x) => suspendidoVigente(x.suspendidoDesde, ce.hoy, ce.diaInicio));
      const enSuspender = activos
        .filter((x) => !suspendidoVigente(x.suspendidoDesde, ce.hoy, ce.diaInicio))
        .map((x) => ({ pagadoHasta: x.pagadoHasta, sinCobro: x.sinCobro, hoy: ce.hoy, mesesGracia: ce.mesesGracia, diasAviso: ce.diasAviso, diaInicio: ce.diaInicio, diasParaPagar: ce.diasParaPagar, reanudado: reanudadoVigente(x.reanudadoPeriodo, x.pagadoHasta, ce.hoy, ce.diaInicio) }))
        .filter((e) => estadoConReanudacion(estadoCobranza(e), e.reanudado) === 'SUSPENDER');
      return {
        tipo: c.tipo,
        id: c.id,
        titulo: c.titulo,
        coincide: c.coincide,
        exacta: c.exacta,
        titularId: c.titularId,
        titularNombre: t?.nombre ?? null,
        tipoTitular: t?.tipo ?? null,
        domicilio: u ? [calles.find((x) => x.id === u.calleId)?.nombre, u.edificio, u.interior].filter(Boolean).join(', ') : null,
        numeroDeTags: propios.length,
        tagsEnSuspender: enSuspender.length,
        tagsMorosos: enSuspender.filter((e) => suspension(e) === 'MOROSO').length,
        tagsSuspendidos: suspendidos.length,
        accesoPadresSuspendido: t !== undefined && activos.some((x) => accesoPadresSuspendido(x, t, ce)),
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
