import { Inject, Injectable } from '@nestjs/common';
import { DataSource, In, Not } from 'typeorm';
import { ErrorApi } from '../../comun/error-api';
import type { Config } from '../../comun/config';
import type { SesionActual } from '../../comun/sesion';
import type { CatalogoTextos } from '../../comun/textos-firma';
import { archivosAceptados, archivosFaltantes, archivosRequeridos, type ClaseDocumento, type ClaseRequerida } from '../../core/documentos';
import { ContextoSolicitud } from '../../db/contexto-solicitud';
import { CONFIG } from '../../db/db.module';
import { AltaEnEspera, DocumentoTitular, Unidad, Usuario } from '../../db/entidades';
import { type Tramo, tramosDe } from '../../db/tramo';
import { BitacoraService } from '../bitacora/bitacora.service';
import type { SubirDocumentoDto } from '../documentos/documentos.dto';
import { archivoRecibido, GuardadoDocumentos } from '../documentos/guardado';
import { apagado } from '../documentos/errores';
import { aReemplazar, descripcionDe } from '../documentos/reglas';
import type { Recibidos } from '../documentos/recepcion';
import { enlaceDe, firmasDe, ligarFirmas } from '../firmas/pendientes';
import { cancelarEnlaceRegistro } from '../pre-registros/enlace';
import { impresoDe, type QuienFirma } from '../firmas/persona';
import { TEXTOS_FIRMA } from '../firmas/textos.provider';
import type { DocumentosAltaDto, PrepararAltaDto } from './altas-en-espera.dto';

const NO_ENCONTRADO = () => new ErrorApi(404, 'NO_ENCONTRADO', 'No se encontró lo que buscas.');
const NO_APLICA = () => new ErrorApi(422, 'DOCUMENTO_NO_APLICA', 'Ese documento no se le pide a esta persona.');
const VENCIDA = () => new ErrorApi(410, 'ALTA_VENCIDA', 'Esta alta venció sin terminarse y lo que se subió ya no cuenta. Empieza el alta otra vez.');
const YA_REGISTRADA = (titularId: string) => new ErrorApi(409, 'ALTA_YA_REGISTRADA', 'Esta alta ya se registró.', { detalles: { titularId } });
const NOMBRES: Record<ClaseRequerida, string> = { ine: 'INE', comprobante_domicilio: 'comprobante de domicilio', contrato_arrendamiento: 'contrato de arrendamiento' };

/** Lo que se sabe de un alta en espera. */
export interface DatosAlta {
  tipo: string;
  tenencia: string | null;
  nombre: string | null;
  unidadId: string | null;
}

/** Quién sube un documento a un alta: la sesión de la caja o, en un pre-registro (spec 051), la persona con su enlace. */
export interface QuienSube {
  tramo: Tramo;
  empresaId: string;
  privadaId: string;
  usuarioId: string;
  /** Lo sube la persona: `usuarioId` es quien hizo el QR. `comprobar` corre en cada vuelta, ya con la ancla bloqueada en la segunda, y lanza si su enlace ya no sirve. */
  registro?: { enlaceId: string; comprobar: () => Promise<void> };
}

/** Quien firma en un alta (F2), con lo que la ancla sabe hoy de la persona. */
export const quienDelAlta = (a: AltaEnEspera): QuienFirma => ({ persona: { altaId: a.id }, privadaId: a.privadaId, tipo: a.tipo, nombre: a.nombre, unidadId: a.unidadId, baja: false });

/**
 * Altas en espera (spec 050): el alta sube sus documentos y firma antes de que exista el titular, colgados de una ancla cuyo id genera la web (`altaId`).
 * Al confirmar el alta, `ligar` (dentro de la transacción del alta) los pasa al titular nuevo. Pasado `expira_en` nada de esto se ve ni se usa, y la
 * purga (`PurgaAltasEnEspera`) borra lo que nadie ligó. Orden de candados: titular → ancla FOR UPDATE → lo suyo (sus documentos
 * ORDER BY id, su código del celular, su enlace de pre-registro).
 * Spec 051: a un pre-registro (`origen = 'residente'`) solo lo toca en la caja la sesión que lo tiene tomado. Se comprueba en dos lugares y solo ahí:
 * `vigente()`, por donde pasa toda ruta de la caja sobre una ancla, y `ligar()`. `buscar()` no lo comprueba.
 */
@Injectable()
export class AltasEnEsperaService {
  constructor(
    private readonly contexto: ContextoSolicitud,
    private readonly bitacora: BitacoraService,
    @Inject(DataSource) private readonly ds: DataSource,
    private readonly guardado: GuardadoDocumentos,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(TEXTOS_FIRMA) private readonly textos: CatalogoTextos,
  ) {}

  private get m() {
    return this.contexto.manager();
  }
  private get privadaId(): string {
    return this.contexto.privadaActiva();
  }
  /** La sesión de la caja o, sin ella, quien dio el enlace. */
  private get usuarioId(): string {
    return this.contexto.autor().usuarioId as string;
  }

  /**
   * Crea la ancla o actualiza sus datos; no alarga su vida ni cambia su origen. No necesita sesión. 404 si la unidad no es de la privada o si el id es de
   * una ancla de otro origen (por aquí se le cambiaría el tipo a un pre-registro); 409 `ALTA_YA_REGISTRADA`; 410 `ALTA_VENCIDA`.
   */
  async preparar(altaId: string, datos: DatosAlta, horas: number, origen: 'caja' | 'residente' = 'caja'): Promise<AltaEnEspera> {
    const usuarioId = this.usuarioId;
    await this.exigirUnidad(datos.unidadId);
    // Un id que ya usa otra privada no choca: no se inserta nada y, como no se ve, es 404.
    await this.m.query(
      `INSERT INTO altas_en_espera (id, empresa_id, privada_id, creado_por, tipo, tenencia, nombre, unidad_id, expira_en, origen)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now() + make_interval(hours => $9), $10) ON CONFLICT (id) DO NOTHING`,
      [altaId, this.contexto.empresaActiva(), this.privadaId, usuarioId, datos.tipo, datos.tenencia, datos.nombre, datos.unidadId, horas, origen],
    );
    const { a, vencida } = await this.buscar(this.privadaId, altaId, true);
    if (a.origen !== origen) throw NO_ENCONTRADO();
    if (a.titularId) throw YA_REGISTRADA(a.titularId);
    if (vencida) throw VENCIDA();
    await this.m.update(AltaEnEspera, { id: altaId }, { ...datos, actualizadoEn: new Date(), actualizadoPor: usuarioId });
    return { ...a, ...datos };
  }

  /** 404 si la unidad no es de la privada o está en baja. FOR SHARE: una baja en curso termina antes, y una que llega después ya cuenta esta alta (spec 058). */
  async exigirUnidad(unidadId: string | null): Promise<void> {
    if (!unidadId) return;
    if (!(await this.m.findOne(Unidad, { where: { id: unidadId, privadaId: this.privadaId, estado: 'activa' }, lock: { mode: 'pessimistic_read' } }))) throw NO_ENCONTRADO();
  }

  async prepararEnCaja(altaId: string, d: PrepararAltaDto, horas: number): Promise<DocumentosAltaDto> {
    this.guardado.almacen();
    const a = await this.preparar(altaId, { tipo: d.tipo, tenencia: d.tenencia ?? null, nombre: d.nombre?.trim() || null, unidadId: d.unidadId ?? null }, horas);
    return this.lista(a, false);
  }

  /**
   * La ancla de la privada, sin ligar; `bloquea`: FOR UPDATE. Vencida es 410, salvo con `aunVencida`. No necesita sesión: también la lee el celular (F2).
   * Con una sesión de la caja, un pre-registro que no tiene tomado es 409 `PRE_REGISTRO_PERDIDO` (spec 051).
   */
  async vigente(privadaId: string, altaId: string, bloquea: boolean, aunVencida = false): Promise<{ a: AltaEnEspera; vencida: boolean }> {
    const r = await this.buscar(privadaId, altaId, bloquea);
    if (r.a.titularId) throw YA_REGISTRADA(r.a.titularId);
    if (r.vencida && !aunVencida) throw VENCIDA();
    await this.exigirTomado(r.a);
    return r;
  }

  /** El candado entre cajas: un pre-registro es de la sesión que lo tomó, no del usuario. */
  private async exigirTomado(a: AltaEnEspera): Promise<void> {
    const s = this.contexto.sesionOpcional();
    if (a.origen !== 'residente' || !s || a.tomadoSesion === s.sesionId) return;
    throw await this.perdido(a);
  }

  async perdido(a: AltaEnEspera): Promise<ErrorApi> {
    const motivo = !a.tomadoPor ? 'SIN_TOMAR' : a.tomadoPor === this.usuarioId ? 'OTRA_SESION' : 'OTRA_CAJA';
    const por = await this.tomadoPor(a);
    const mensaje = { SIN_TOMAR: 'Este pre-registro no está abierto en esta caja. Retómalo con su código.', OTRA_SESION: 'Este pre-registro se abrió en otro equipo con tu usuario. Retómalo otra vez con su código.', OTRA_CAJA: `${por?.nombre || 'Otra persona'} abrió este pre-registro en otra caja.` }[motivo];
    return new ErrorApi(409, 'PRE_REGISTRO_PERDIDO', mensaje, { detalles: { motivo, tomadoPor: por, desde: a.tomadoEn?.toISOString() ?? null } });
  }

  async tomadoPor(a: AltaEnEspera): Promise<{ nombre: string } | null> {
    if (!a.tomadoPor) return null;
    return { nombre: (await this.m.findOne(Usuario, { where: { id: a.tomadoPor }, select: { id: true, nombre: true } }))?.nombre ?? '' };
  }

  /** La ancla tal como está (también ligada, vencida o tomada por otra caja). Quien la use para algo más que leer su estado aplica sus propias reglas. */
  async buscar(privadaId: string, altaId: string, bloquea: boolean): Promise<{ a: AltaEnEspera; vencida: boolean }> {
    const q = this.m.createQueryBuilder(AltaEnEspera, 'a').addSelect('"a"."expira_en" <= now()', 'vencida').where('a.id = :id AND a.privadaId = :p', { id: altaId, p: privadaId });
    const { entities: [a], raw: [r] } = await (bloquea ? q.setLock('pessimistic_write') : q).getRawAndEntities<{ vencida: boolean }>();
    if (!a) throw NO_ENCONTRADO();
    return { a, vencida: r.vencida };
  }

  /** Lo que se subió en una ancla vencida y nadie ligó: en espera hasta la purga, y después `fallido` con bytes (una subida que falló no tiene). */
  private async vencidos(altaId: string): Promise<ClaseDocumento[]> {
    const filas: { clase: ClaseDocumento }[] = await this.m.query(
      "SELECT DISTINCT clase FROM documentos_titular WHERE privada_id = $1 AND alta_id = $2 AND titular_id IS NULL AND origen <> 'firma' AND (estado = 'en_espera' OR (estado = 'fallido' AND bytes IS NOT NULL)) ORDER BY clase",
      [this.privadaId, altaId],
    );
    return filas.map((f) => f.clase);
  }

  // --- lista ---

  /** Con la forma de la lista del titular. Una ancla vencida responde 200 con `vencida` y `vencidos`. Sin el almacén, `habilitado: false` y nada más. */
  async vista(altaId: string): Promise<DocumentosAltaDto> {
    if (!this.guardado.habilitado) return { habilitado: false, acepta: [], requeridos: [], faltan: [], documentos: [], firmas: [], firmasPendientes: [], enlaceFirma: null, venceEn: null, vencida: false, vencidos: [] };
    const { a, vencida } = await this.vigente(this.privadaId, altaId, false, true);
    return this.lista(a, vencida);
  }

  private async lista(a: AltaEnEspera, vencida: boolean): Promise<DocumentosAltaDto> {
    const filas = vencida ? [] : await this.m.find(DocumentoTitular, { where: { altaId: a.id, privadaId: this.privadaId, estado: 'en_espera', origen: Not('firma') }, order: { activoEn: 'ASC' } });
    const personas = filas.length ? await this.m.find(Usuario, { where: { id: In(filas.map((f) => f.creadoPor)) }, select: { id: true, nombre: true } }) : [];
    // Vencida, lo firmado tampoco cuenta.
    const quien = { ...quienDelAlta(a), ...(vencida ? { persona: null } : {}) };
    return {
      habilitado: true, acepta: archivosAceptados(a.tipo, a.tenencia), requeridos: archivosRequeridos(a.tipo, a.tenencia), faltan: archivosFaltantes(a.tipo, a.tenencia, filas.map((f) => f.clase)),
      venceEn: a.expiraEn.toISOString(), vencida, vencidos: vencida ? await this.vencidos(a.id) : [],
      documentos: filas.map((f) => ({
        id: f.id, clase: f.clase as ClaseDocumento, descripcion: f.descripcion, origen: f.origen as 'pdf' | 'fotos', paginas: f.paginas, bytes: f.bytes as number, subidoEn: (f.activoEn as Date).toISOString(),
        subidoPor: { id: f.creadoPor as string, nombre: personas.find((p) => p.id === f.creadoPor)?.nombre ?? '' }, enSuCelular: f.enlaceRegistroId !== null,
      })),
      ...(await firmasDe(this.m, this.textos, quien)), enlaceFirma: await enlaceDe(this.m, quien),
    };
  }

  // --- subir ---

  /** Como en la ficha, pero quien sube reemplaza lo suyo sin `documento.abrir`: el alta todavía no es de nadie. */
  async subir(s: SesionActual, altaId: string, d: SubirDocumentoDto, recibidos: Recibidos): Promise<DocumentosAltaDto> {
    await this.recibir({ tramo: tramosDe(this.ds, this.contexto, s), empresaId: s.empresaId, privadaId: s.privadaActivaId as string, usuarioId: s.usuarioId }, altaId, d, recibidos);
    return tramosDe(this.ds, this.contexto, s)(async () => this.lista((await this.vigente(this.privadaId, altaId, false)).a, false));
  }

  /** El camino de toda subida a un alta; no necesita sesión. */
  async recibir({ registro, ...quien }: QuienSube, altaId: string, d: SubirDocumentoDto, recibidos: Recibidos): Promise<void> {
    this.guardado.almacen();
    const descripcion = descripcionDe(d);
    const archivo = archivoRecibido(recibidos);
    const { origen, paginas, huella } = archivo;
    await this.guardado.guardar({
      ...quien, altaId, enlaceRegistroId: registro?.enlaceId, clase: d.clase, descripcion, origen, paginas, huella,
      revisar: (bloquea) => this.revisar(altaId, d, huella, bloquea, registro?.comprobar),
      datos: async () => ({ datos: await archivo.datos(), paginas }),
      activar: async (anterior, id) => {
        if (anterior) await this.m.update(DocumentoTitular, { id: anterior.id }, { estado: 'reemplazado', bajaEn: () => 'now()', bajaPor: quien.usuarioId, actualizadoEn: new Date(), actualizadoPor: quien.usuarioId });
        await this.bitacora.registrar({
          entidad: 'documento', entidadId: id, privadaId: this.privadaId, accion: anterior ? 'reemplazar' : 'adjuntar', despues: { altaId, clase: d.clase, origen, ...(registro ? { enSuCelular: true } : {}), ...(anterior ? { reemplazaA: anterior.id } : {}) },
        });
      },
    });
  }

  /** Antes de recibir el archivo: la ancla es de la privada, sigue en espera y se le piden documentos. */
  exigirQueReciba(s: SesionActual, altaId: string): Promise<void> {
    return tramosDe(this.ds, this.contexto, s)(async () => {
      // Todo tipo acepta al menos el adicional (A4): basta con que la ancla siga viva; la clase se revisa en `revisar`.
      await this.vigente(this.privadaId, altaId, false);
    });
  }

  /** Las reglas de una subida, antes de mandar el archivo y otra vez al activarlo con la ancla bloqueada. Devuelve el que se reemplaza. */
  private async revisar(altaId: string, d: SubirDocumentoDto, huella: string, bloquea: boolean, comprobar?: () => Promise<void>): Promise<DocumentoTitular | null> {
    const { a } = await this.vigente(this.privadaId, altaId, bloquea);
    await comprobar?.();
    if (!archivosAceptados(a.tipo, a.tenencia).includes(d.clase)) throw NO_APLICA();
    return aReemplazar(await this.m.find(DocumentoTitular, { where: { altaId, privadaId: this.privadaId, clase: d.clase, estado: 'en_espera' }, order: { id: 'ASC' } }), d, huella);
  }

  /** Quien atiende el alta quita algo que subió en ella (p. ej. un adicional): deja de verse y la purga borra su archivo al vencer. 404 si no está en espera; 409 si es una firma. */
  async quitar(altaId: string, documentoId: string): Promise<DocumentosAltaDto> {
    this.guardado.almacen();
    const s = this.contexto.sesion();
    const { a } = await this.vigente(this.privadaId, altaId, true);
    const f = await this.m.findOneBy(DocumentoTitular, { id: documentoId, altaId, privadaId: this.privadaId, estado: 'en_espera' });
    if (!f) throw NO_ENCONTRADO();
    if (f.origen === 'firma') throw new ErrorApi(409, 'DOCUMENTO_FIRMADO', 'Un documento firmado no se elimina.');
    await this.m.update(DocumentoTitular, { id: f.id }, { estado: 'eliminado', bajaEn: () => 'now()', bajaPor: s.usuarioId, motivoBaja: 'Se quitó en el alta', actualizadoEn: new Date(), actualizadoPor: s.usuarioId });
    await this.bitacora.registrar({ entidad: 'documento', entidadId: f.id, privadaId: this.privadaId, accion: 'eliminar', antes: { estado: 'en_espera' }, despues: { altaId, clase: f.clase }, motivo: 'Se quitó en el alta' });
    return this.lista(a, false);
  }

  // --- ligar ---

  /** 409 `ALTA_YA_REGISTRADA` sin escribir nada: quien revisa el celular lo pregunta antes, o el reintento diría «en uso» por su propio titular. */
  async exigirSinRegistrar(altaId: string | undefined): Promise<void> {
    if (!altaId) return;
    const a = await this.m.findOneBy(AltaEnEspera, { id: altaId, privadaId: this.privadaId });
    if (a?.titularId) throw YA_REGISTRADA(a.titularId);
  }

  /**
   * Dentro de la transacción del alta, con el titular recién insertado (`datos`: los suyos). Con el almacén encendido (D1) exige lo que
   * `archivosRequeridos` pide a un residente y el aviso y el reglamento firmados con ese nombre, esa unidad y ese tipo (R-7, R-8): si no, 422
   * `DOCUMENTOS_REQUERIDOS` con `detalles.faltan` y `detalles.firmas`. Después pasa al titular los documentos que se le aceptan y sus firmas; lo demás se
   * queda y se purga. 409 `ALTA_YA_REGISTRADA` si la ancla ya se ligó a otro. Una ancla vencida no aporta nada ni se liga: falta todo y el 422 lo dice
   * en `detalles.vencidos`. Sin almacén no hace nada.
   * Compatibilidad con la web anterior: con `DOCUMENTOS_ALTA_EXIGIR` apagado, los documentos solo se exigen si el alta trae ancla; con
   * `FIRMAS_ALTA_EXIGIR` apagado, las firmas no se exigen nunca (la web de la F1 manda ancla y no sabe firmar), pero lo firmado se liga igual.
   * Un pre-registro (spec 051) no depende de esas variables: sin sus firmas, o vencido, es 422 en los tres tipos; con el tipo cambiado, 400; si esta
   * sesión no lo tiene tomado, 409 `PRE_REGISTRO_PERDIDO`; y con el almacén apagado, 409 `DOCUMENTOS_APAGADOS`. Al ligarlo se borra su borrador (`datos`) y su enlace deja de servir.
   */
  async ligar(titularId: string, altaId: string | undefined, datos: DatosAlta): Promise<void> {
    const delResidente = !!altaId && (await this.m.existsBy(AltaEnEspera, { id: altaId, privadaId: this.privadaId, origen: 'residente' }));
    if (!this.guardado.habilitado) {
      if (delResidente) throw apagado();
      return;
    }
    const exigeFirmas = delResidente || this.config.firmasAltaExigir;
    const exigeDocumentos = !!altaId || this.config.documentosAltaExigir;
    if (!exigeDocumentos && !exigeFirmas) return;
    const { tipo, tenencia } = datos;
    // Sin ancla no hay nada que ligar: solo importa si se exigía algo.
    const ancla = altaId ? await this.m.createQueryBuilder(AltaEnEspera, 'a').addSelect('"a"."expira_en" <= now()', 'vencida').setLock('pessimistic_write')
      .where('a.id = :id AND a.privadaId = :p', { id: altaId, p: this.privadaId }).getRawAndEntities<{ vencida: boolean }>() : null;
    const encontrada = ancla?.entities[0];
    if (encontrada?.titularId) throw YA_REGISTRADA(encontrada.titularId);
    const vencida = !!encontrada && !!ancla?.raw[0].vencida;
    const a = vencida ? undefined : encontrada;
    if (a && delResidente) {
      await this.exigirTomado(a);
      // Un tipo que no firma se saltaría las firmas.
      if (a.tipo !== tipo) throw new ErrorApi(400, 'VALIDACION', 'Hay datos inválidos en la solicitud.', { campos: [{ campo: 'tipo', codigo: 'invalido', mensaje: 'El tipo de un pre-registro no se cambia.' }] });
    }
    const filas = a ? (await this.m.createQueryBuilder(DocumentoTitular, 'd').setLock('pessimistic_write')
      .where("d.altaId = :id AND d.privadaId = :p AND d.estado = 'en_espera'", { id: a.id, p: this.privadaId }).orderBy('d.id').getMany()).filter((f) => f.origen !== 'firma') : [];
    const quien: QuienFirma = { persona: a ? { altaId: a.id } : null, privadaId: this.privadaId, tipo, nombre: datos.nombre, unidadId: datos.unidadId, baja: false };
    // Una sola lectura para comprobar y para ligar: la calle o la privada pueden cambiar de nombre en medio.
    const impreso = await impresoDe(this.m, quien);
    const faltan = exigeDocumentos ? archivosFaltantes(tipo, tenencia, filas.map((f) => f.clase)) : [];
    const sinFirmar = exigeFirmas ? (await firmasDe(this.m, this.textos, quien, impreso)).firmasPendientes : [];
    if (faltan.length + sinFirmar.length > 0 || (delResidente && vencida)) {
      const vencidos = vencida ? await this.vencidos(encontrada.id) : [];
      const mensaje = [
        faltan.length > 0 && `Faltan documentos del titular: ${faltan.map((c) => NOMBRES[c]).join(', ')}.`,
        sinFirmar.length > 0 && `Falta firmar: ${sinFirmar.map((f) => f.titulo).join(', ')}.`,
        sinFirmar.some((f) => f.motivo === 'DATOS_CAMBIARON') && 'El nombre o el domicilio cambiaron después de firmar: hay que firmar otra vez.',
        vencidos.length > 0 ? 'Lo que se subió venció: empieza el alta otra vez.' : vencida && 'Esta alta venció: empiézala otra vez.',
      ].filter(Boolean).join(' ');
      throw new ErrorApi(422, 'DOCUMENTOS_REQUERIDOS', mensaje, {
        detalles: { faltan, requeridos: exigeDocumentos ? archivosRequeridos(tipo, tenencia) : [], vencidos, firmas: sinFirmar.map(({ clase, titulo, version, motivo }) => ({ clase, titulo, version, motivo })) },
      });
    }
    if (!a) return;
    const aceptados: string[] = archivosAceptados(tipo, tenencia);
    const ligados = filas.filter((f) => aceptados.includes(f.clase)).map((f) => f.id);
    const s = this.contexto.sesion();
    if (ligados.length > 0) await this.m.update(DocumentoTitular, { id: In(ligados), estado: 'en_espera' }, { titularId, estado: 'activo', actualizadoEn: new Date(), actualizadoPor: s.usuarioId });
    await ligarFirmas(this.m, a.id, titularId, quien, impreso, s.usuarioId);
    if (delResidente) await cancelarEnlaceRegistro(this.m, this.privadaId, a.id, s.usuarioId);
    await this.m.update(AltaEnEspera, { id: a.id }, { titularId, ligadaEn: () => 'now()', datos: null, actualizadoEn: new Date(), actualizadoPor: s.usuarioId });
  }
}
