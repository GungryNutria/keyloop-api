import { Inject, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { ErrorApi } from '../../comun/error-api';
import { fechaHora } from '../../comun/fecha-hora';
import { generarDocumento, type TextosFirma } from '../../comun/pdf-firma';
import type { SesionActual } from '../../comun/sesion';
import { type CatalogoTextos, sha256, type TextoCargado } from '../../comun/textos-firma';
import { revisarTrazo, type Trazo } from '../../core/firmas';
import { puede } from '../../core/matriz';
import { type ClaseFirma, type DatosPrivada, datosUsados, documentoDe, faltanDatos, firmaDocumentos, resolverTexto, sigueValiendo, type TipoQueFirma, TITULOS } from '../../core/textos-firma';
import { ContextoSolicitud } from '../../db/contexto-solicitud';
import { Calle, DocumentoTitular, FirmaTitular, ImpresionFirma, Privada, Titular, Unidad, Usuario } from '../../db/entidades';
import { type Tramo, tramosDe } from '../../db/tramo';
import { BitacoraService } from '../bitacora/bitacora.service';
import { LogoService } from '../configuracion/logo.service';
import type { DocumentosTitularDto } from '../documentos/documentos.dto';
import { DocumentosService } from '../documentos/documentos.service';
import { archivoRecibido, GuardadoDocumentos, YaEstaba } from '../documentos/guardado';
import type { Recibidos } from '../documentos/recepcion';
import type { FirmaEnPapelDto, FirmarDto, TextoFirmaCajaDto, TextoFirmaDto } from './firmas.dto';
import { firmasDe } from './pendientes';
import { TEXTOS_FIRMA } from './textos.provider';

/** Quién recaba la firma: en la caja, la sesión del panel; en el celular, quien dio el código. El resto del camino es el mismo. */
export interface Firmante {
  tramo: Tramo;
  empresaId: string;
  privadaId: string;
  /** Quien atendió: sale impreso y en la evidencia. */
  usuarioId: string;
  medio: 'caja' | 'celular';
  /**
   * La huella de lo que se dijo que iría impreso (nombre, domicilio y quien atiende); si al guardar ya es otro, no hay firma. En el celular
   * la da `enlace.comprobar`.
   */
  huellaImpreso?: string;
  /** Solo en el celular (G5). */
  enlace?: {
    id: string;
    ip: string;
    navegador: string | null;
    /** En cada vuelta, dentro de la transacción: lanza si el código ya no sirve. Devuelve la huella de lo que se imprimiría cuando se leyó ese texto. */
    comprobar: (bloquea: boolean) => Promise<string | null>;
  };
}

/** Un texto ya con los datos de la privada: lo que se muestra, se imprime y queda en la evidencia. */
interface Resuelto {
  clase: ClaseFirma;
  tipo: TipoQueFirma;
  version: string;
  borrador: boolean;
  texto: string;
  huellaOriginal: string;
  huellaTexto: string;
  datosPrivada: Partial<DatosPrivada>;
}

interface Lectura {
  resuelto: Resuelto;
  textos: TextosFirma;
  firmadoEn: Date;
  logo: Buffer | null;
}

interface Previa {
  id: string;
  documentoId: string;
  medio: string;
  huella: string;
  impresionId: string | null;
}

/** Firmar los textos vigentes (spec 045, G3b): en pantalla o en papel. Cada firma deja su evidencia, que no se edita ni se borra. */
@Injectable()
export class FirmasService {
  constructor(
    private readonly contexto: ContextoSolicitud,
    private readonly bitacora: BitacoraService,
    private readonly guardado: GuardadoDocumentos,
    private readonly documentos: DocumentosService,
    private readonly logo: LogoService,
    @Inject(TEXTOS_FIRMA) private readonly textos: CatalogoTextos,
    @Inject(DataSource) private readonly ds: DataSource,
  ) {}

  private get m() {
    return this.contexto.manager();
  }

  // --- leer ---

  /** Lo que se va a firmar en la caja, con el nombre y el domicilio que irán impresos. El celular del cliente no los recibe. */
  async texto({ privadaId, usuarioId }: Pick<Firmante, 'privadaId' | 'usuarioId'>, titularId: string, clase: ClaseFirma): Promise<TextoFirmaCajaDto> {
    this.guardado.almacen();
    const t = await this.titular(privadaId, titularId, false);
    const { impreso, texto } = await this.conImpreso(t, usuarioId, clase);
    return { ...texto, impreso: { nombre: impreso.nombre, domicilio: impreso.domicilio || null }, huellaImpreso: this.huellaImpreso(impreso) };
  }

  /** Para el celular: el texto y, aparte, la huella de los datos que irán impresos. Los datos no salen del servidor. */
  async textoConHuella(f: Pick<Firmante, 'privadaId' | 'usuarioId'>, titularId: string, clase: ClaseFirma): Promise<{ texto: TextoFirmaDto; huellaImpreso: string }> {
    const { impreso, texto } = await this.conImpreso(await this.titular(f.privadaId, titularId, false), f.usuarioId, clase);
    return { texto, huellaImpreso: this.huellaImpreso(impreso) };
  }

  private async conImpreso(t: Titular, usuarioId: string, clase: ClaseFirma): Promise<{ texto: TextoFirmaDto; impreso: Omit<TextosFirma, 'fecha'> }> {
    const r = await this.resolver(t, clase, false);
    const texto = { clase, titulo: TITULOS[documentoDe(clase, r.tipo)], version: r.version, borrador: r.borrador, texto: r.texto, huella: r.huellaTexto };
    return { texto, impreso: await this.datosImpresos(t, usuarioId) };
  }

  private huellaImpreso = (t: Omit<TextosFirma, 'fecha'>) => sha256(JSON.stringify([t.nombre, t.domicilio, t.atendio]));

  /** Los datos del bloque de firma: la única regla, para el PDF y para lo que enseña la caja. El domicilio va vacío si no tiene casa. */
  private async datosImpresos(t: Titular, usuarioId: string): Promise<Omit<TextosFirma, 'fecha'>> {
    const { nombre: atendio } = await this.m.findOneByOrFail(Usuario, { id: usuarioId });
    const unidad = t.unidadId ? await this.m.findOneBy(Unidad, { id: t.unidadId }) : null;
    if (!unidad) return { nombre: t.nombre, domicilio: '', atendio };
    const calle = await this.m.findOneBy(Calle, { id: unidad.calleId });
    const privada = await this.m.findOneByOrFail(Privada, { id: t.privadaId });
    return { nombre: t.nombre, domicilio: [calle?.nombre, unidad.edificio && `edificio ${unidad.edificio}`, unidad.interior && `int. ${unidad.interior}`, privada.nombre].filter(Boolean).join(', '), atendio };
  }

  /** El texto vigente de ese documento para esa persona, con los datos de su privada. */
  private async resolver(t: Titular, clase: ClaseFirma, bloquea: boolean): Promise<Resuelto> {
    const { tipo } = t;
    if (!firmaDocumentos(tipo)) throw this.noAplica();
    const vigente: TextoCargado | undefined = this.textos.vigente(documentoDe(clase, tipo));
    if (!vigente) throw new ErrorApi(409, 'DOCUMENTO_NO_DISPONIBLE', 'Ese documento todavía no se puede firmar.');
    const q = this.m.createQueryBuilder(Privada, 'p').where('p.id = :id', { id: t.privadaId });
    const privada = await (bloquea ? q.setLock('pessimistic_read') : q).getOneOrFail();
    const faltan = faltanDatos(vigente.variables, privada);
    if (faltan.length > 0) throw new ErrorApi(409, 'FALTAN_DATOS_PRIVADA', 'A la privada le faltan datos que lleva este documento. Avisa al administrador.', { detalles: { faltan } });
    const texto = resolverTexto(vigente.texto, privada);
    return { clase, tipo, version: vigente.version, borrador: vigente.borrador, texto, huellaOriginal: vigente.sha256, huellaTexto: sha256(texto), datosPrivada: datosUsados(vigente.variables, privada) };
  }

  // --- en pantalla ---

  async firmarEnCaja(s: SesionActual, titularId: string, d: FirmarDto): Promise<DocumentosTitularDto> {
    const tramo = tramosDe(this.ds, this.contexto, s);
    await this.firmar({ tramo, empresaId: s.empresaId, privadaId: s.privadaActivaId as string, usuarioId: s.usuarioId, medio: 'caja', huellaImpreso: d.huellaImpreso }, titularId, d);
    return tramo(() => this.documentos.listar(titularId));
  }

  /** El camino de toda firma en pantalla. No usa la sesión: el firmante trae su contexto. Repetir el mismo envío no firma otra vez. */
  async firmar(f: Firmante, titularId: string, d: Omit<FirmarDto, 'trazo' | 'huellaImpreso'> & { trazo: unknown }): Promise<void> {
    this.guardado.almacen();
    const trazo = revisarTrazo(d.trazo);
    const huella = this.huellaEnvio(d);
    if (!trazo || !huella) throw new ErrorApi(422, 'TRAZO_INVALIDO', 'La firma quedó muy corta. Repítela.');
    let primera: Lectura | null = null;
    await this.guardado.guardar<Lectura>({
      tramo: f.tramo, empresaId: f.empresaId, privadaId: f.privadaId, usuarioId: f.usuarioId, titularId, clase: d.clase, origen: 'firma', paginas: null, huella,
      revisar: async (bloquea) => {
        // La privada antes que el titular, como en el cobro: así dos caminos nunca se esperan uno al otro.
        if (bloquea) await this.m.createQueryBuilder(Privada, 'p').setLock('pessimistic_read').where('p.id = :id', { id: f.privadaId }).getOneOrFail();
        const t = await this.titular(f.privadaId, titularId, bloquea);
        const leido = await f.enlace?.comprobar(bloquea);
        if (!firmaDocumentos(t.tipo)) throw this.noAplica();
        const previa = await this.firmaDe(titularId, d.clase, t.tipo, d.version);
        if (previa?.huella === huella) throw new YaEstaba();
        if (previa) throw this.yaFirmado(previa);
        const vigente = this.textos.vigente(documentoDe(d.clase, t.tipo));
        if (vigente && vigente.version !== d.version) throw new ErrorApi(409, 'DOCUMENTO_NO_VIGENTE', 'Hay una versión nueva de este documento. Vuelve a abrirlo para leerla y firmarla.', { detalles: { version: vigente.version } });
        const lectura = await this.leer(f, t, d.clase, primera);
        if (lectura.resuelto.huellaTexto !== d.huella || (f.enlace ? leido : f.huellaImpreso) !== this.huellaImpreso(lectura.textos)) throw this.datosCambiaron();
        if (d.leidoCompleto !== true) throw new ErrorApi(422, 'LECTURA_INCOMPLETA', 'Falta texto por leer para poder firmar.');
        // El PDF ya se generó con lo de la primera vuelta: si alguien cambió el nombre o la casa, lo impreso ya no es cierto.
        if (primera && JSON.stringify(primera.textos) !== JSON.stringify(lectura.textos)) throw this.datosCambiaron();
        primera = lectura;
        return lectura;
      },
      datos: async (l) => this.pdf(l, trazo),
      activar: (l, documentoId, datos) => this.registrar(f, titularId, l.resuelto, documentoId, datos.datos, { trazo, impreso: l.textos, firmadoEn: l.firmadoEn }),
    });
  }

  /** Para reconocer el mismo envío repetido; nula si el trazo no sirve. */
  huellaEnvio(d: { version: string; huella: string; trazo: unknown }): string | null {
    const trazo = revisarTrazo(d.trazo);
    return trazo && sha256(JSON.stringify([d.version, d.huella, trazo]));
  }

  private async pdf(l: Lectura, trazo: Trazo | null): Promise<{ datos: Buffer; paginas: number }> {
    const r = l.resuelto;
    const { pdf, paginas } = await generarDocumento({
      titulo: TITULOS[documentoDe(r.clase, r.tipo)], version: r.version, borrador: r.borrador, texto: r.texto, huella: r.huellaTexto, logo: l.logo, trazo, textos: l.textos,
      declaracion: r.clase === 'aviso_privacidad' ? 'Leí el aviso de privacidad.' : 'Leí el reglamento y lo acepto.',
    });
    return { datos: pdf, paginas };
  }

  /** El texto y los datos que se imprimen, con la hora de la base. En la segunda vuelta se conserva la hora de la primera, que es la impresa. */
  private async leer(f: Pick<Firmante, 'privadaId' | 'usuarioId'>, t: Titular, clase: ClaseFirma, antes: Lectura | null): Promise<Lectura> {
    const resuelto = await this.resolver(t, clase, antes !== null);
    const privada = await this.m.findOneByOrFail(Privada, { id: f.privadaId });
    const firmadoEn = antes?.firmadoEn ?? ((await this.m.query('SELECT now() AS en')) as { en: Date }[])[0].en;
    const logo = antes ? antes.logo : (await this.logo.resolver('color'))?.datos ?? null;
    return { resuelto, firmadoEn, logo, textos: { ...(await this.datosImpresos(t, f.usuarioId)), fecha: fechaHora(firmadoEn, privada.zonaHoraria) } };
  }

  // --- en papel ---

  /** El PDF para firmar con pluma. Antes de entregarlo registra qué texto llevaba, con qué datos, quién lo imprimió y cuándo; el archivo no se guarda. */
  async imprimir(s: SesionActual, titularId: string, clase: ClaseFirma): Promise<Buffer> {
    this.guardado.almacen();
    const privadaId = s.privadaActivaId as string;
    const lectura = await tramosDe(this.ds, this.contexto, s)(async () => {
      const t = await this.titular(privadaId, titularId, false);
      const l = await this.leer({ privadaId, usuarioId: s.usuarioId }, t, clase, null);
      await this.m.insert(ImpresionFirma, { empresaId: s.empresaId, privadaId, creadoPor: s.usuarioId, titularId, ...this.columnas(l.resuelto), impreso: { ...l.textos, fecha: '' } });
      await this.bitacora.registrar({ entidad: 'documento', entidadId: titularId, privadaId, accion: 'imprimir_para_firmar', despues: { titularId, clase, version: l.resuelto.version } });
      return l;
    });
    return (await this.pdf({ ...lectura, textos: { ...lectura.textos, fecha: '' } }, null)).datos;
  }

  /** Lo firmado con pluma, en PDF o fotos: vale por el texto que se imprimió. Con `reemplaza` corrige una foto que salió mal; la anterior se conserva. */
  async subirPapel(s: SesionActual, titularId: string, d: FirmaEnPapelDto, recibidos: Recibidos): Promise<DocumentosTitularDto> {
    this.guardado.almacen();
    const archivo = archivoRecibido(recibidos);
    const tramo = tramosDe(this.ds, this.contexto, s);
    const f = { tramo, empresaId: s.empresaId, privadaId: s.privadaActivaId as string, usuarioId: s.usuarioId };
    const clase = await tramo(async () => (await this.impresion(titularId, d)).clase);
    await this.guardado.guardar<{ impresion: ImpresionFirma; previa: Previa | null }>({
      ...f, titularId, clase, origen: 'firma', paginas: archivo.paginas, huella: archivo.huella,
      revisar: async (bloquea) => {
        const t = await this.titular(f.privadaId, titularId, bloquea);
        const impresion = await this.impresion(titularId, d);
        const previa = await this.firmaDe(titularId, impresion.clase as ClaseFirma, impresion.tipoPersona, impresion.version);
        if (previa?.huella === archivo.huella) throw new YaEstaba();
        if (previa || d.reemplaza) this.exigirReemplazo(previa, d.reemplaza);
        else {
          if (!firmaDocumentos(t.tipo) || (impresion.clase === 'reglamento' && impresion.tipoPersona !== t.tipo)) throw this.noAplica();
          const documento = documentoDe(impresion.clase as ClaseFirma, t.tipo);
          if (!sigueValiendo(impresion.version, this.textos.versiones(documento))) {
            throw new ErrorApi(409, 'DOCUMENTO_NO_VIGENTE', 'Hay una versión nueva. Imprímela otra vez.', { detalles: { version: this.textos.vigente(documento)?.version ?? null } });
          }
        }
        return { impresion, previa };
      },
      datos: async () => ({ datos: await archivo.datos(), paginas: archivo.paginas }),
      activar: async ({ impresion: i, previa }, documentoId, { datos }) => {
        if (previa) await this.m.update(DocumentoTitular, { id: previa.documentoId }, { estado: 'reemplazado', bajaEn: () => 'now()', bajaPor: s.usuarioId, actualizadoEn: new Date(), actualizadoPor: s.usuarioId });
        const texto = { clase: i.clase as ClaseFirma, tipo: i.tipoPersona as TipoQueFirma, version: i.version, huellaOriginal: i.huellaOriginal, huellaTexto: i.huellaTexto, datosPrivada: i.datosPrivada };
        await this.registrar({ ...f, medio: 'papel' }, titularId, texto, documentoId, datos, { impreso: i.impreso, impresionId: i.id, reemplazaA: previa?.id ?? null });
      },
    });
    return tramo(() => this.documentos.listar(titularId));
  }

  /** La impresión que se está subiendo o, al reemplazar, la del firmado que se corrige. */
  private async impresion(titularId: string, d: FirmaEnPapelDto): Promise<ImpresionFirma> {
    const anterior = d.reemplaza ? await this.m.findOneBy(FirmaTitular, { titularId, documentoId: d.reemplaza }) : null;
    if (d.reemplaza && !anterior) throw this.documentoCambio();
    if (anterior && anterior.medio !== 'papel') throw new ErrorApi(409, 'DOCUMENTO_FIRMADO', 'Lo firmado en pantalla no se reemplaza.');
    const id = anterior?.impresionId ?? d.impresionId;
    const i = id ? await this.m.findOneBy(ImpresionFirma, { id, titularId }) : null;
    if (!i) throw new ErrorApi(409, 'SIN_IMPRIMIR', 'Primero imprímelo.');
    return i;
  }

  private exigirReemplazo(previa: Previa | null, reemplaza: string | undefined): void {
    if (previa && !reemplaza) throw this.yaFirmado(previa);
    if (previa?.documentoId !== reemplaza) throw this.documentoCambio();
    if (!puede('documento.abrir', this.contexto.sesion().rol)) throw new ErrorApi(403, 'SIN_PERMISO', 'No tienes permiso para esta acción.', { detalles: { accion: 'documento.abrir', rolRequerido: ['supervisor', 'administrador'] } });
  }

  // --- comunes ---

  /** Antes de recibir el archivo de una firma en papel. */
  exigirQueFirme(s: SesionActual, titularId: string): Promise<void> {
    return tramosDe(this.ds, this.contexto, s)(async () => {
      if (!firmaDocumentos((await this.titular(s.privadaActivaId as string, titularId, false)).tipo)) throw this.noAplica();
    });
  }

  async titular(privadaId: string, id: string, bloquea: boolean): Promise<Titular> {
    const q = this.m.createQueryBuilder(Titular, 't').where('t.id = :id AND t.privadaId = :p', { id, p: privadaId });
    const t = await (bloquea ? q.setLock('pessimistic_write') : q).getOne();
    if (!t) throw new ErrorApi(404, 'NO_ENCONTRADO', 'No se encontró lo que buscas.');
    if (t.estado === 'baja') throw new ErrorApi(409, 'TITULAR_EN_BAJA', 'El titular está dado de baja: no firma documentos.');
    return t;
  }

  private noAplica = () => new ErrorApi(422, 'DOCUMENTO_NO_APLICA', 'Ese documento no se le pide a esta persona.');
  private datosCambiaron = () => new ErrorApi(409, 'DATOS_CAMBIARON', 'Los datos cambiaron mientras se leía. Vuelve a abrir el documento.');
  private documentoCambio = () => new ErrorApi(409, 'DOCUMENTO_CAMBIO', 'El documento que ibas a reemplazar ya no está. Actualiza y vuelve a intentar.');
  private yaFirmado = (p: Previa) => new ErrorApi(409, 'YA_FIRMADO', 'Esta persona ya firmó esta versión.', { detalles: { documentoId: p.documentoId } });

  /** La firma del titular a esa versión; de las corregidas en papel, la última. */
  private async firmaDe(titularId: string, clase: ClaseFirma, tipo: string, version: string): Promise<Previa | null> {
    const [f]: Previa[] = await this.m.query(
      `SELECT f.id, f.documento_id AS "documentoId", f.medio, d.huella, f.impresion_id AS "impresionId" FROM firmas_titular f JOIN documentos_titular d ON d.id = f.documento_id
       WHERE f.titular_id = $1 AND f.clase = $2 AND f.version = $3 AND (f.clase <> 'reglamento' OR f.tipo_persona = $4) AND NOT EXISTS (SELECT 1 FROM firmas_titular r WHERE r.reemplaza_a = f.id)`,
      [titularId, clase, version, tipo],
    );
    return f ?? null;
  }

  private columnas(r: Omit<Resuelto, 'texto' | 'borrador'>) {
    return { clase: r.clase, tipoPersona: r.tipo, version: r.version, huellaOriginal: r.huellaOriginal, huellaTexto: r.huellaTexto, datosPrivada: { ...r.datosPrivada } };
  }

  private async registrar(
    f: Omit<Firmante, 'medio'> & { medio: Firmante['medio'] | 'papel' }, titularId: string, r: Omit<Resuelto, 'texto' | 'borrador'>, documentoId: string, datos: Buffer,
    evidencia: { trazo?: Trazo; impreso: TextosFirma; firmadoEn?: Date; impresionId?: string; reemplazaA?: string | null },
  ): Promise<void> {
    await this.m.insert(FirmaTitular, {
      empresaId: f.empresaId, privadaId: f.privadaId, creadoPor: f.usuarioId, titularId, ...this.columnas(r), documentoId, medio: f.medio, atendioPor: f.usuarioId, firmadoEn: evidencia.firmadoEn ?? (() => 'now()'), huellaFirmado: sha256(datos),
      trazo: evidencia.trazo ? { ...evidencia.trazo } : null, impreso: { ...evidencia.impreso }, impresionId: evidencia.impresionId ?? null, reemplazaA: evidencia.reemplazaA ?? null,
      enlaceId: f.enlace?.id ?? null, ip: f.enlace?.ip ?? null, navegador: f.enlace?.navegador ?? null,
    });
    await this.bitacora.registrar({
      entidad: 'documento', entidadId: documentoId, privadaId: f.privadaId, usuarioId: f.usuarioId, accion: evidencia.reemplazaA ? 'reemplazar' : 'firmar',
      despues: { titularId, clase: r.clase, version: r.version, medio: f.medio, ...(evidencia.reemplazaA ? { reemplazaA: evidencia.reemplazaA } : {}) },
    });
    await this.terminarCodigo(f.privadaId, titularId);
  }

  /** Firmado lo último que faltaba, donde haya sido, el código del celular ya cumplió: no revive si después falta otra cosa. */
  private async terminarCodigo(privadaId: string, titularId: string): Promise<void> {
    const { firmasPendientes } = await firmasDe(this.m, this.textos, await this.m.findOneByOrFail(Titular, { id: titularId, privadaId }));
    if (firmasPendientes.some((p) => p.faltanDatos.length === 0)) return;
    await this.m.query('UPDATE enlaces_firma SET cancelado_en = now(), terminado_en = now(), actualizado_en = now() WHERE privada_id = $1 AND titular_id = $2 AND cancelado_en IS NULL', [privadaId, titularId]);
  }
}
