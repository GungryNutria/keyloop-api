import { Inject, Injectable } from '@nestjs/common';
import { In, Not } from 'typeorm';
import type { Config } from '../../comun/config';
import { diasAlCorte } from '../../core/calendario';
import { ContextoSolicitud } from '../../db/contexto-solicitud';
import { CONFIG } from '../../db/db.module';
import { Tag, Titular, Unidad } from '../../db/entidades';
import { coincidencias, sqlTitularCoincide } from '../busqueda/coincidencias-sql';
import { sqlEstadoTag } from '../busqueda/suspension-sql';
import { contextoEstado, resumenDeTags, type ResumenDeTags } from './estado-tags';
import type { ConsultaTitularesDto, EstadoTitular, PaginaTitularesDto, TitularFilaDto } from './lista-titulares.dto';

const TAGS_A_LA_VISTA = 2;
/** `rango` es el lugar de `estadoDe`: 1 moroso, 2 suspendido, 3 sin pagos, 4 al corriente y 5 sin TAG. */
const COLUMNA = { nombre: 'b.nombre', unidad: 'b.clave', estado: 'b.rango' } as const;

function estadoDe(r: ResumenDeTags): EstadoTitular {
  if (r.enSuspender > 0) return 'moroso';
  if (r.suspendidos > 0) return 'suspendido';
  if (r.sinPago > 0) return 'sin_pagos';
  return r.activos > 0 ? 'al_corriente' : 'sin_tag';
}

/** La lista de titulares de Caja (spec 056, E1): el SQL elige y ordena la página; los conteos de cada fila salen de `resumenDeTags`, como en la búsqueda. */
@Injectable()
export class ListaTitularesService {
  constructor(
    private readonly contexto: ContextoSolicitud,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  async listar(d: ConsultaTitularesDto): Promise<PaginaTitularesDto> {
    const m = this.contexto.manager();
    // El RLS deja al administrador ver todas sus privadas: toda consulta filtra además por la activa.
    const privadaId = this.contexto.privadaActiva();
    const pagina = d.pagina ?? 1;
    const tamano = d.tamano ?? 25;
    const ce = await contextoEstado(m, privadaId, this.config);

    const params: unknown[] = [privadaId, ce.hoy, diasAlCorte(ce.hoy, ce.diaInicio, ce.diasParaPagar, ce.calendario)];
    const param = (valor: unknown) => `$${params.push(valor)}`;
    const texto = coincidencias(d.q ?? '');
    const filtros = [
      ...(d.tipo ? [`t.tipo = ${param(d.tipo)}`] : []),
      ...(texto ? [`(${sqlTitularCoincide(texto, '$1', param)})`] : []),
    ].map((x) => ` AND ${x}`).join('');
    const tag = sqlEstadoTag('$2::date', '$3::int');
    const elegidos = d.estado ? `b.${d.estado}` : 'true';
    const orden = `${COLUMNA[d.orden ?? 'nombre']} ${d.direccion === 'desc' ? 'DESC' : 'ASC'} NULLS LAST, b.id`;

    // El estado de un TAG sale de cuatro columnas que se repiten en casi todos: se evalúa una vez por combinación y no por TAG. Con 15,000 TAGs,
    // llamar a las funciones SQL de la regla en cada uno pasaba de 1 s.
    const [r]: { ids: string[]; total: number; morosos: number; suspendidos: number }[] = await m.query(
      `WITH e AS MATERIALIZED (
         SELECT x.titular_id, bool_or(k.moroso) AS moroso, bool_or(k.suspendido) AS suspendido, bool_or(k.sin_pagos) AS sin_pagos
         FROM (
           SELECT array_agg(g.titular_id) AS titulares, ${tag.moroso} AS moroso, ${tag.suspendido} AS suspendido, ${tag.sinPagos} AS sin_pagos
           FROM tags g JOIN privadas pr ON pr.id = g.privada_id WHERE g.privada_id = $1 AND g.estado_admin = 'activo'
           GROUP BY pr.id, g.pagado_hasta, g.sin_cobro, g.suspendido_desde, g.reanudado_periodo
         ) k CROSS JOIN LATERAL unnest(k.titulares) AS x(titular_id) GROUP BY x.titular_id
       ), b AS MATERIALIZED (
         SELECT t.id, t.nombre, u.clave, coalesce(e.moroso, false) AS moroso, coalesce(e.suspendido, false) AS suspendido,
                CASE WHEN e.titular_id IS NULL THEN 5 WHEN e.moroso THEN 1 WHEN e.suspendido THEN 2 WHEN e.sin_pagos THEN 3 ELSE 4 END AS rango
         FROM titulares t LEFT JOIN unidades u ON u.id = t.unidad_id LEFT JOIN e ON e.titular_id = t.id
         WHERE t.privada_id = $1 AND t.estado = 'activo'${filtros}
       )
       SELECT ARRAY(SELECT b.id FROM b WHERE ${elegidos} ORDER BY ${orden} LIMIT ${param(tamano)} OFFSET ${param((pagina - 1) * tamano)}) AS ids,
              (count(*) FILTER (WHERE ${elegidos}))::int AS total, (count(*) FILTER (WHERE b.moroso))::int AS morosos, (count(*) FILTER (WHERE b.suspendido))::int AS suspendidos
       FROM b`,
      params,
    );

    const titulares = r.ids.length ? await m.find(Titular, { where: { id: In(r.ids), privadaId } }) : [];
    const tags = r.ids.length ? await m.find(Tag, { where: { titularId: In(r.ids), privadaId, estadoAdmin: Not('cancelado') }, order: { numero: 'ASC' } }) : [];
    const idsUnidad = titulares.map((t) => t.unidadId).filter((x): x is string => x !== null);
    const unidades = idsUnidad.length ? await m.find(Unidad, { where: { id: In(idsUnidad), privadaId }, select: { id: true, clave: true } }) : [];
    const items = r.ids.map((id): TitularFilaDto => {
      const t = titulares.find((x) => x.id === id) as Titular;
      const propios = tags.filter((x) => x.titularId === id);
      const resumen = resumenDeTags(propios, t, ce);
      return {
        id, nombre: t.nombre, tipo: t.tipo as TitularFilaDto['tipo'], unidad: unidades.find((u) => u.id === t.unidadId)?.clave ?? null,
        tags: propios.slice(0, TAGS_A_LA_VISTA).map((x) => x.numero),
        tagsTotal: resumen.total, tagsActivos: resumen.activos, tagsMorosos: resumen.enSuspender, tagsSuspendidos: resumen.suspendidos,
        accesoPadresSuspendido: resumen.accesoPadresSuspendido, estado: estadoDe(resumen),
      };
    });
    return { items, total: r.total, morosos: r.morosos, suspendidos: r.suspendidos, pagina, tamano };
  }
}
