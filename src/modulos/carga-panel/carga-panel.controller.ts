import { Controller, Get, HttpCode, Inject, Injectable, Module, Param, ParseUUIDPipe, Post, Res, StreamableFile } from '@nestjs/common';
import { ApiOkResponse } from '@nestjs/swagger';
import type { Response } from 'express';
import { In } from 'typeorm';
import type { Config } from '../../comun/config';
import { Permiso } from '../../comun/decoradores';
import { ErrorApi } from '../../comun/error-api';
import { hoyEnZona } from '../../comun/hoy';
import { fueraPorAccesoPadres, motivoEntrada } from '../../core/acceso-padres';
import { armarCarga, CATEGORIAS_POR_OMISION, CategoriasCarga, TAGS_POR_FILA, TagDeCarga } from '../../core/carga-panel';
import { estadoCobranza, suspension } from '../../core/estado-cobranza';
import { estadoConReanudacion, reanudadoVigente, suspendidoVigente } from '../../core/suspendido';
import { ContextoSolicitud } from '../../db/contexto-solicitud';
import { CONFIG } from '../../db/db.module';
import { CargaPanel, CargaPanelTag, PanelPersona, Privada, Tag, Titular, Usuario } from '../../db/entidades';
import { BitacoraService } from '../bitacora/bitacora.service';
import { calendarioDe } from '../calendario/calendario';
import { CambioCargaDto, CargaDto, CargaGeneradaDto, ResumenCargaDto, TotalOrganizacionDto } from './carga-panel.dto';
import { escribirCarga, EXTENSION_CARGA, TIPO_ARCHIVO_CARGA } from './escritor-xlsx';
import { instanteDeLaBase, modalidadBloqueada } from '../unidades/casa';
import { tagsVigentes } from './tags-vigentes';

const LOTE = 2000;

/** Carga al panel de acceso (REQ-68 a REQ-71): se genera sola, desde los datos de TAGs y titulares de la privada activa. */
@Injectable()
export class CargaPanelService {
  constructor(
    private readonly contexto: ContextoSolicitud,
    private readonly bitacora: BitacoraService,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  private get m() {
    return this.contexto.manager();
  }
  private get privadaId(): string {
    return this.contexto.sesion().privadaActivaId as string;
  }

  private async calcular() {
    const p = await this.m.findOneByOrFail(Privada, { id: this.privadaId });
    const hoy = hoyEnZona(p.zonaHoraria, this.config.keyloopHoy);
    const calendario = await calendarioDe(this.m, p.id);
    // Spec 028: con el switch de padres encendido, los padres vigentes salen; la regla de cobranza no cambia.
    const tags = (await tagsVigentes(this.m, p, hoy, calendario)).filter((x) => !fueraPorAccesoPadres(p.padresSuspendidos, x));
    const personas = await this.m.find(PanelPersona, { where: { privadaId: this.privadaId } });
    const guardadas = p.categoriasCarga as Partial<CategoriasCarga>;
    const categorias: CategoriasCarga = {
      organizacion: { ...CATEGORIAS_POR_OMISION.organizacion, ...guardadas.organizacion },
      nombre: { ...CATEGORIAS_POR_OMISION.nombre, ...guardadas.nombre },
    };
    const { filas, personasNuevas } = armarCarga(tags.map((x) => ({ titularId: x.titular_id, tipo: x.tipo, numero: x.numero })), p.organizacionCarga, personas, categorias);

    const tipos = Object.keys(categorias.organizacion) as TagDeCarga['tipo'][];
    const porOrganizacion: TotalOrganizacionDto[] = tipos.map((tipo) => {
      const porTitular = new Map<string, number>();
      for (const x of tags) if (x.tipo === tipo) porTitular.set(x.titular_id, (porTitular.get(x.titular_id) ?? 0) + 1);
      const numeros = [...porTitular.values()];
      return { tipo, organizacion: categorias.organizacion[tipo], filas: numeros.reduce((a, n) => a + Math.ceil(n / TAGS_POR_FILA), 0), tags: numeros.reduce((a, n) => a + n, 0) };
    });

    const anterior = await this.m.findOne(CargaPanel, { where: { privadaId: this.privadaId }, order: { generadaEn: 'DESC', id: 'DESC' }, select: { id: true, generadaEn: true, padresSuspendidos: true } });
    // Spec 041: el panel conoce al titular y el número, no la fila: el mismo número entregado otra vez a la misma persona ni sale ni entra, y si
    // sale, el motivo es el de su asignación actual. Entregado a otra persona, sale de una y entra a la otra.
    const previos: { tag_id: string; numero: string; titular_id: string }[] = anterior
      ? await this.m.query(
        `SELECT coalesce(a.id, g.id) AS tag_id, g.numero, g.titular_id FROM carga_panel_tags c JOIN tags g ON g.id = c.tag_id
         LEFT JOIN tags a ON a.privada_id = g.privada_id AND a.numero = g.numero AND a.titular_id = g.titular_id AND a.asignacion_actual
         WHERE c.privada_id = $1 AND c.carga_id = $2`,
        [this.privadaId, anterior.id],
      )
      : [];
    const clave = (x: { titular_id: string; numero: string }): string => `${x.titular_id}:${x.numero}`;
    const ahora = new Set(tags.map(clave));
    const antes = new Set(previos.map(clave));
    const nuevosIds = tags.filter((x) => !antes.has(clave(x))).map((x) => x.id);
    const salenIds = previos.filter((x) => !ahora.has(clave(x))).map((x) => x.tag_id);

    const datosNuevos = nuevosIds.length ? await this.m.find(Tag, { where: { id: In(nuevosIds) } }) : [];
    const datosSalen = salenIds.length ? await this.m.find(Tag, { where: { id: In(salenIds) } }) : [];
    const titulares = await this.m.find(Titular, { where: { id: In([...new Set([...datosNuevos, ...datosSalen].map((x) => x.titularId))]) }, select: { id: true, nombre: true, tipo: true, puesto: true } });
    const porId = new Map(titulares.map((x) => [x.id, x]));
    const nombre = (id: string) => porId.get(id)?.nombre ?? null;

    const puestosAntes = anterior?.padresSuspendidos ? await this.puestosEn(anterior.generadaEn, datosNuevos.map((x) => x.titularId)) : new Map<string, string | null>();

    // Un TAG cancelado por reposición sale con el número del que lo reemplazó (003/REQ-27).
    const reemplazos = salenIds.length ? await this.m.find(Tag, { where: { reponeATagId: In(salenIds) }, select: { id: true, numero: true, reponeATagId: true } }) : [];
    const entran: CambioCargaDto[] = datosNuevos.map((t) => ({ tagId: t.id, numero: t.numero, titular: nombre(t.titularId), motivo: motivoEntrada(t.creadoEn, porId.get(t.titularId) as Titular, anterior, puestosAntes.get(t.titularId)), suspension: null, reemplazadoPor: null }));
    const salen: CambioCargaDto[] = datosSalen.map((t) => {
      const entrada = { pagadoHasta: t.pagadoHasta, sinCobro: t.sinCobro, hoy, mesesGracia: p.mesesGracia, diasAviso: p.diasAviso, diaInicio: p.diaInicioPeriodo, diasParaPagar: p.diasParaPagar, calendario };
      const estado = estadoConReanudacion(estadoCobranza(entrada), reanudadoVigente(t.reanudadoPeriodo, t.pagadoHasta, hoy, p.diaInicioPeriodo));
      const reemplazo = t.estadoAdmin === 'cancelado' && t.motivoEstado === 'reposición' ? reemplazos.find((x) => x.reponeATagId === t.id) : undefined;
      const motivo = reemplazo ? 'REPOSICION' : t.estadoAdmin === 'cancelado' ? 'CANCELADO' : t.estadoAdmin === 'pendiente_activar' ? 'PENDIENTE_ACTIVAR'
        : suspendidoVigente(t.suspendidoDesde, hoy, p.diaInicioPeriodo) ? 'SUSPENDIDO' : estado === 'SUSPENDER' || estado === 'SIN_PAGO' ? 'SUSPENDER'
          : fueraPorAccesoPadres(p.padresSuspendidos, porId.get(t.titularId) as Titular) ? 'ACCESO_PADRES' : 'otro';
      // La etiqueta solo acompaña a la salida por SUSPENDER (no a SIN_PAGO, que comparte el motivo, ni a las administrativas).
      return { tagId: t.id, numero: t.numero, titular: nombre(t.titularId), motivo, suspension: motivo === 'SUSPENDER' ? suspension(entrada) : null, reemplazadoPor: reemplazo ? { tagId: reemplazo.id, numero: reemplazo.numero } : null };
    });
    const porNumero = (a: CambioCargaDto, b: CambioCargaDto) => a.numero.localeCompare(b.numero);
    return { filas, tags, porOrganizacion, personasNuevas, padresSuspendidos: p.padresSuspendidos, anteriorId: anterior?.id ?? null, entran: entran.sort(porNumero), salen: salen.sort(porNumero) };
  }

  /**
   * Spec 028: el puesto que tenían en ese momento los titulares a los que se les cambió después (los demás no aparecen): el `antes` de su
   * primer cambio en la bitácora. Editar otros datos no cuenta.
   */
  private async puestosEn(momento: Date, titularIds: string[]): Promise<Map<string, string | null>> {
    if (titularIds.length === 0) return new Map();
    const filas: { titular_id: string; puesto: string | null }[] = await this.m.query(
      `SELECT DISTINCT ON (entidad_id) entidad_id AS titular_id, antes->>'puesto' AS puesto FROM bitacora
       WHERE privada_id = $1 AND entidad = 'titular' AND entidad_id = ANY ($2::text[]) AND accion IN ('editar', 'completar') AND en > $3
         AND antes->>'puesto' IS DISTINCT FROM despues->>'puesto'
       ORDER BY entidad_id, en, id`,
      [this.privadaId, [...new Set(titularIds)], momento],
    );
    return new Map(filas.map((f) => [f.titular_id, f.puesto]));
  }

  /** El resumen de altas y bajas respecto a la carga anterior, antes de descargar (REQ-71). */
  async vistaPrevia(): Promise<ResumenCargaDto> {
    const c = await this.calcular();
    return { cargaAnteriorId: c.anteriorId, filas: c.filas.length, tags: c.tags.length, porOrganizacion: c.porOrganizacion, entran: c.entran, salen: c.salen };
  }

  async generar(): Promise<CargaGeneradaDto> {
    const s = this.contexto.sesion();
    // Spec 028: la privada FOR SHARE primero; un cambio del switch de padres queda completo antes o después de esta carga.
    await modalidadBloqueada(this.m, this.privadaId);
    const generadaEn = await instanteDeLaBase(this.m);
    const c = await this.calcular();
    const base = { empresaId: s.empresaId as string, privadaId: this.privadaId };
    if (c.personasNuevas.length) {
      // `numero_nombre` ya no se usa (Person Name sale del Person ID, spec 017 S-5): toma su DEFAULT 0 (migración 1797275750000).
      for (let i = 0; i < c.personasNuevas.length; i += LOTE) await this.m.insert(PanelPersona, c.personasNuevas.slice(i, i + LOTE).map((x) => ({ ...base, ...x })));
    }
    const archivo = await escribirCarga(c.filas);
    const id = (await this.m.insert(CargaPanel, { ...base, generadaEn, generadaPor: s.usuarioId, filas: c.filas.length, tags: c.tags.length, padresSuspendidos: c.padresSuspendidos, archivo, creadoPor: s.usuarioId })).identifiers[0].id as string;
    for (let i = 0; i < c.tags.length; i += LOTE) {
      await this.m.insert(CargaPanelTag, c.tags.slice(i, i + LOTE).map((x) => ({ ...base, cargaId: id, tagId: x.id, numero: x.numero })));
    }
    await this.bitacora.registrar({ entidad: 'carga_panel', entidadId: id, privadaId: this.privadaId, accion: 'generar', despues: { filas: c.filas.length, tags: c.tags.length, entran: c.entran.length, salen: c.salen.length } });
    const [carga] = await this.listar(id);
    return { ...carga, entran: c.entran, salen: c.salen };
  }

  async listar(id?: string): Promise<CargaDto[]> {
    const filas = await this.m.find(CargaPanel, { where: { privadaId: this.privadaId, ...(id ? { id } : {}) }, order: { generadaEn: 'DESC', id: 'DESC' }, select: { id: true, generadaEn: true, generadaPor: true, filas: true, tags: true } });
    const usuarios = filas.length ? await this.m.find(Usuario, { where: { id: In([...new Set(filas.map((f) => f.generadaPor))]) } }) : [];
    return filas.map((f) => ({
      id: f.id, generadaEn: f.generadaEn.toISOString(), generadaPor: { id: f.generadaPor, nombre: usuarios.find((u) => u.id === f.generadaPor)?.nombre ?? '' }, filas: f.filas, tags: f.tags,
    }));
  }

  /** Cualquier carga anterior se descarga exactamente como se generó (REQ-70, AC-51). */
  async archivo(id: string): Promise<{ datos: Buffer; nombre: string }> {
    const c = await this.m.findOneBy(CargaPanel, { id, privadaId: this.privadaId });
    if (!c) throw new ErrorApi(404, 'NO_ENCONTRADO', 'No se encontró lo que buscas.');
    const p = await this.m.findOneByOrFail(Privada, { id: this.privadaId });
    const dia = c.generadaEn.toLocaleDateString('en-CA', { timeZone: p.zonaHoraria });
    return { datos: c.archivo, nombre: `carga-panel-${dia}.${EXTENSION_CARGA}` };
  }
}

@Controller('cargas')
@Permiso('panel.exportar')
export class CargaPanelController {
  constructor(private readonly cargas: CargaPanelService) {}

  /** Altas y bajas contra la carga anterior; no guarda nada. */
  @Post('vista-previa')
  @HttpCode(200)
  @ApiOkResponse({ type: ResumenCargaDto })
  vistaPrevia(): Promise<ResumenCargaDto> {
    return this.cargas.vistaPrevia();
  }

  @Post()
  @ApiOkResponse({ type: CargaGeneradaDto })
  generar(): Promise<CargaGeneradaDto> {
    return this.cargas.generar();
  }

  @Get()
  @ApiOkResponse({ type: [CargaDto] })
  listar(): Promise<CargaDto[]> {
    return this.cargas.listar();
  }

  @Get(':id/archivo')
  async archivo(@Param('id', ParseUUIDPipe) id: string, @Res({ passthrough: true }) res: Response): Promise<StreamableFile> {
    const { datos, nombre } = await this.cargas.archivo(id);
    res.set({ 'Content-Type': TIPO_ARCHIVO_CARGA, 'Content-Disposition': `attachment; filename="${nombre}"`, 'Cache-Control': 'private, no-store' });
    return new StreamableFile(datos);
  }
}

@Module({ controllers: [CargaPanelController], providers: [CargaPanelService] })
export class CargaPanelModule {}
