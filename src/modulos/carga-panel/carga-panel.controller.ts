import { Controller, Get, HttpCode, Inject, Injectable, Module, Param, ParseUUIDPipe, Post, Res, StreamableFile } from '@nestjs/common';
import { ApiOkResponse } from '@nestjs/swagger';
import type { Response } from 'express';
import { In } from 'typeorm';
import type { Config } from '../../comun/config';
import { Permiso } from '../../comun/decoradores';
import { ErrorApi } from '../../comun/error-api';
import { hoyEnZona } from '../../comun/hoy';
import { armarCarga, CATEGORIAS_POR_OMISION, CategoriasCarga, TAGS_POR_FILA, TagDeCarga } from '../../core/carga-panel';
import { estadoCobranza, suspension } from '../../core/estado-cobranza';
import { estadoConReanudacion, reanudadoVigente, suspendidoVigente } from '../../core/suspendido';
import { ContextoSolicitud } from '../../db/contexto-solicitud';
import { CONFIG } from '../../db/db.module';
import { CargaPanel, CargaPanelTag, PanelPersona, Privada, Tag, Titular, Usuario } from '../../db/entidades';
import { BitacoraService } from '../bitacora/bitacora.service';
import { CambioCargaDto, CargaDto, CargaGeneradaDto, ResumenCargaDto, TotalOrganizacionDto } from './carga-panel.dto';
import { escribirCarga, EXTENSION_CARGA, TIPO_ARCHIVO_CARGA } from './escritor-xlsx';

const LOTE = 2000;

interface FilaTag {
  id: string;
  numero: string;
  titular_id: string;
  tipo: TagDeCarga['tipo'];
  nombre: string;
}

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
    // Entran los TAGs activos en OK, AVISAR o MOROSO: la función SQL (7 argumentos, con el día de inicio y los días para pagar; spec 017) es la misma regla que `core/estado-cobranza`.
    // Spec 019: sin suspensión vigente (`suspendido_vigente` = `core/suspendido#suspendidoVigente`); un reanudado en su periodo entra
    // aunque haya pasado el corte (`reanudado_vigente` = `reanudadoVigente`: SUSPENDER cuenta como la ventana de pago).
    const tags: FilaTag[] = await this.m.query(
      `SELECT g.id, g.numero, g.titular_id, t.tipo, t.nombre FROM tags g JOIN titulares t ON t.id = g.titular_id
       WHERE g.privada_id = $1 AND g.estado_admin = 'activo' AND t.estado = 'activo'
         AND (estado_cobranza(g.pagado_hasta, g.sin_cobro, $2::date, $3, $4, $5, $6) IN ('OK', 'AVISAR', 'MOROSO')
              OR reanudado_vigente(g.reanudado_periodo, g.pagado_hasta, $2::date, $5))
         AND NOT suspendido_vigente(g.suspendido_desde, $2::date, $5)
       ORDER BY CASE t.tipo WHEN 'residente' THEN 1 WHEN 'proveedor' THEN 2 WHEN 'escolar' THEN 3 WHEN 'visita_programada' THEN 4 ELSE 5 END,
                t.nombre, t.id, g.numero`,
      [this.privadaId, hoy, p.mesesGracia, p.diasAviso, p.diaInicioPeriodo, p.diasParaPagar],
    );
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

    const anterior = await this.m.findOne(CargaPanel, { where: { privadaId: this.privadaId }, order: { generadaEn: 'DESC', id: 'DESC' }, select: { id: true, generadaEn: true } });
    const previos = anterior ? await this.m.find(CargaPanelTag, { where: { cargaId: anterior.id } }) : [];
    const ahora = new Set(tags.map((x) => x.id));
    const antes = new Set(previos.map((x) => x.tagId));
    const nuevosIds = tags.filter((x) => !antes.has(x.id)).map((x) => x.id);
    const salenIds = previos.filter((x) => !ahora.has(x.tagId)).map((x) => x.tagId);

    const datosNuevos = nuevosIds.length ? await this.m.find(Tag, { where: { id: In(nuevosIds) } }) : [];
    const datosSalen = salenIds.length ? await this.m.find(Tag, { where: { id: In(salenIds) } }) : [];
    const titulares = await this.m.find(Titular, { where: { id: In([...new Set([...datosNuevos, ...datosSalen].map((x) => x.titularId))]) }, select: { id: true, nombre: true } });
    const nombre = (id: string) => titulares.find((x) => x.id === id)?.nombre ?? null;

    // Un TAG cancelado por reposición sale con el número del que lo reemplazó (003/REQ-27).
    const reemplazos = salenIds.length ? await this.m.find(Tag, { where: { reponeATagId: In(salenIds) }, select: { id: true, numero: true, reponeATagId: true } }) : [];
    const entran: CambioCargaDto[] = datosNuevos.map((t) => ({ tagId: t.id, numero: t.numero, titular: nombre(t.titularId), motivo: anterior && t.creadoEn <= anterior.generadaEn ? 'pagó' : 'nuevo', suspension: null, reemplazadoPor: null }));
    const salen: CambioCargaDto[] = datosSalen.map((t) => {
      const entrada = { pagadoHasta: t.pagadoHasta, sinCobro: t.sinCobro, hoy, mesesGracia: p.mesesGracia, diasAviso: p.diasAviso, diaInicio: p.diaInicioPeriodo, diasParaPagar: p.diasParaPagar };
      const estado = estadoConReanudacion(estadoCobranza(entrada), reanudadoVigente(t.reanudadoPeriodo, t.pagadoHasta, hoy, p.diaInicioPeriodo));
      const reemplazo = t.estadoAdmin === 'cancelado' && t.motivoEstado === 'reposición' ? reemplazos.find((x) => x.reponeATagId === t.id) : undefined;
      const motivo = reemplazo ? 'REPOSICION' : t.estadoAdmin === 'cancelado' ? 'CANCELADO' : t.estadoAdmin === 'pendiente_activar' ? 'PENDIENTE_ACTIVAR'
        : suspendidoVigente(t.suspendidoDesde, hoy, p.diaInicioPeriodo) ? 'SUSPENDIDO' : estado === 'SUSPENDER' || estado === 'SIN_PAGO' ? 'SUSPENDER' : 'otro';
      // La etiqueta solo acompaña a la salida por SUSPENDER (no a SIN_PAGO, que comparte el motivo, ni a las administrativas).
      return { tagId: t.id, numero: t.numero, titular: nombre(t.titularId), motivo, suspension: motivo === 'SUSPENDER' ? suspension(entrada) : null, reemplazadoPor: reemplazo ? { tagId: reemplazo.id, numero: reemplazo.numero } : null };
    });
    const porNumero = (a: CambioCargaDto, b: CambioCargaDto) => a.numero.localeCompare(b.numero);
    return { filas, tags, porOrganizacion, personasNuevas, anteriorId: anterior?.id ?? null, entran: entran.sort(porNumero), salen: salen.sort(porNumero) };
  }

  /** El resumen de altas y bajas respecto a la carga anterior, antes de descargar (REQ-71). */
  async vistaPrevia(): Promise<ResumenCargaDto> {
    const c = await this.calcular();
    return { cargaAnteriorId: c.anteriorId, filas: c.filas.length, tags: c.tags.length, porOrganizacion: c.porOrganizacion, entran: c.entran, salen: c.salen };
  }

  async generar(): Promise<CargaGeneradaDto> {
    const s = this.contexto.sesion();
    const c = await this.calcular();
    const base = { empresaId: s.empresaId as string, privadaId: this.privadaId };
    if (c.personasNuevas.length) {
      // `numero_nombre` ya no se usa (Person Name sale del Person ID, spec 017 S-5): toma su DEFAULT 0 (migración 1797275750000).
      for (let i = 0; i < c.personasNuevas.length; i += LOTE) await this.m.insert(PanelPersona, c.personasNuevas.slice(i, i + LOTE).map((x) => ({ ...base, ...x })));
    }
    const archivo = await escribirCarga(c.filas);
    const id = (await this.m.insert(CargaPanel, { ...base, generadaPor: s.usuarioId, filas: c.filas.length, tags: c.tags.length, archivo, creadoPor: s.usuarioId })).identifiers[0].id as string;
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
