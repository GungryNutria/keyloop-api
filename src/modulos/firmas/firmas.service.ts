import { Inject, Injectable } from '@nestjs/common';
import { DataSource, IsNull } from 'typeorm';
import { ErrorApi } from '../../comun/error-api';
import { fechaHora } from '../../comun/fecha-hora';
import { generarDocumento, type TextosFirma } from '../../comun/pdf-firma';
import type { SesionActual } from '../../comun/sesion';
import { type CatalogoTextos, sha256, type TextoCargado } from '../../comun/textos-firma';
import { nombreIncompleto, revisarTrazo, type Trazo } from '../../core/firmas';
import { puede } from '../../core/matriz';
import { type ClaseFirma, type DatosPrivada, datosUsados, documentoDe, firmaDocumentos, resolverTexto, sigueValiendo, type TipoQueFirma, TITULOS } from '../../core/textos-firma';
import { ContextoSolicitud } from '../../db/contexto-solicitud';
import { DocumentoTitular, FirmaTitular, ImpresionFirma, Privada, Titular, Unidad, Usuario } from '../../db/entidades';
import { type Tramo, tramosDe } from '../../db/tramo';
import { AltasEnEsperaService, quienDelAlta } from '../altas-en-espera/altas-en-espera.service';
import { BitacoraService } from '../bitacora/bitacora.service';
import { LogoService } from '../configuracion/logo.service';
import type { DocumentosTitularDto } from '../documentos/documentos.dto';
import { DocumentosService } from '../documentos/documentos.service';
import { archivoRecibido, GuardadoDocumentos, YaEstaba } from '../documentos/guardado';
import type { Recibidos } from '../documentos/recepcion';
import type { FirmaEnPapelDto, FirmarDto, MostradoDto, TextoFirmaCajaDto, TextoFirmaDto } from './firmas.dto';
import { firmasDe } from './pendientes';
import { duenoDe, idDe, impresoDe, type Persona, quienEs, type QuienFirma, suyo } from './persona';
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

/** Quien sí puede firmar: con nombre y, si es residente, con unidad. */
type Firma = QuienFirma & { persona: Persona; nombre: string };

/**
 * Firmar los textos vigentes (spec 045, G3b): en pantalla o en papel. Cada firma deja su evidencia, que no se edita ni se borra. Firma un titular o,
 * antes del cobro, la persona de un alta en espera (spec 050, F2): el camino es el mismo y la firma queda en la ancla hasta que el alta se registra.
 */
@Injectable()
export class FirmasService {
  constructor(
    private readonly contexto: ContextoSolicitud,
    private readonly bitacora: BitacoraService,
    private readonly guardado: GuardadoDocumentos,
    private readonly documentos: DocumentosService,
    private readonly logo: LogoService,
    private readonly altas: AltasEnEsperaService,
    @Inject(TEXTOS_FIRMA) private readonly textos: CatalogoTextos,
    @Inject(DataSource) private readonly ds: DataSource,
  ) {}

  private get m() {
    return this.contexto.manager();
  }

  // --- leer ---

  /** Lo que se va a firmar en la caja, con el nombre y el domicilio que irán impresos. El celular del cliente no los recibe. */
  async texto({ privadaId, usuarioId }: Pick<Firmante, 'privadaId' | 'usuarioId'>, persona: Persona, clase: ClaseFirma): Promise<TextoFirmaCajaDto> {
    this.guardado.almacen();
    const t = await this.quien(privadaId, persona, false);
    const { impreso, texto } = await this.conImpreso(t, usuarioId, clase);
    return { ...texto, impreso: { nombre: impreso.nombre, domicilio: impreso.domicilio || null }, huellaImpreso: this.huellaImpreso(impreso) };
  }

  /** Para el celular: el texto y, aparte, la huella de los datos que irán impresos. Los datos no salen del servidor. */
  async textoConHuella(f: Pick<Firmante, 'privadaId' | 'usuarioId'>, persona: Persona, clase: ClaseFirma): Promise<{ texto: TextoFirmaDto; huellaImpreso: string }> {
    const { impreso, texto } = await this.conImpreso(await this.quien(f.privadaId, persona, false), f.usuarioId, clase);
    return { texto, huellaImpreso: this.huellaImpreso(impreso) };
  }

  /** El texto vigente, solo para leerlo (spec 051): no hace falta saber quién es ni sirve para firmar. */
  async textoParaLeer(privadaId: string, tipo: Firma['tipo'], clase: ClaseFirma): Promise<TextoFirmaDto> {
    return this.comoTexto(await this.resolver({ privadaId, tipo }, clase, false));
  }

  private comoTexto = (r: Resuelto): TextoFirmaDto => ({ clase: r.clase, titulo: TITULOS[documentoDe(r.clase, r.tipo)], version: r.version, borrador: r.borrador, texto: r.texto, huella: r.huellaTexto });

  private async conImpreso(t: Firma, usuarioId: string, clase: ClaseFirma): Promise<{ texto: TextoFirmaDto; impreso: Omit<TextosFirma, 'fecha'> }> {
    const texto = this.comoTexto(await this.resolver(t, clase, false));
    return { texto, impreso: await this.datosImpresos(t, usuarioId) };
  }

  private huellaImpreso = (t: Omit<TextosFirma, 'fecha'>) => sha256(JSON.stringify([t.nombre, t.domicilio, t.atendio]));

  /** Los datos del bloque de firma, para el PDF y para lo que enseña la caja. */
  private async datosImpresos(t: Firma, usuarioId: string): Promise<Omit<TextosFirma, 'fecha'>> {
    const { nombre: atendio } = await this.m.findOneByOrFail(Usuario, { id: usuarioId });
    return { ...(await impresoDe(this.m, t)), atendio };
  }

  /** El texto vigente de ese documento para esa persona, con los datos de su privada. */
  private async resolver(t: Pick<Firma, 'tipo' | 'privadaId'>, clase: ClaseFirma, bloquea: boolean): Promise<Resuelto> {
    const { tipo } = t;
    if (!firmaDocumentos(tipo)) throw this.noAplica();
    const vigente: TextoCargado | undefined = this.textos.vigente(documentoDe(clase, tipo));
    if (!vigente) throw new ErrorApi(409, 'DOCUMENTO_NO_DISPONIBLE', 'Ese documento todavía no se puede firmar.');
    const q = this.m.createQueryBuilder(Privada, 'p').where('p.id = :id', { id: t.privadaId });
    const privada = await (bloquea ? q.setLock('pessimistic_read') : q).getOneOrFail();
    const texto = resolverTexto(vigente.texto, privada);
    return { clase, tipo, version: vigente.version, borrador: vigente.borrador, texto, huellaOriginal: vigente.sha256, huellaTexto: sha256(texto), datosPrivada: datosUsados(vigente.variables, privada) };
  }

  // --- en pantalla ---

  async firmarEnCaja(s: SesionActual, persona: Persona, d: FirmarDto): Promise<DocumentosTitularDto> {
    const tramo = tramosDe(this.ds, this.contexto, s);
    await this.firmar({ tramo, empresaId: s.empresaId, privadaId: s.privadaActivaId as string, usuarioId: s.usuarioId, medio: 'caja', huellaImpreso: d.huellaImpreso }, persona, d);
    return tramo(() => this.lista(persona));
  }

  /** El camino de toda firma en pantalla. No usa la sesión: el firmante trae su contexto. Repetir el mismo envío no firma otra vez. */
  async firmar(f: Firmante, persona: Persona, d: Omit<FirmarDto, 'trazo' | 'huellaImpreso'> & { trazo: unknown; mostrado?: MostradoDto }): Promise<void> {
    this.guardado.almacen();
    const trazo = revisarTrazo(d.trazo);
    const huella = this.huellaEnvio(d);
    if (!trazo || !huella) throw new ErrorApi(422, 'TRAZO_INVALIDO', 'La firma quedó muy corta. Repítela.');
    let primera: Lectura | null = null;
    await this.guardado.guardar<Lectura>({
      tramo: f.tramo, empresaId: f.empresaId, privadaId: f.privadaId, usuarioId: f.usuarioId, ...persona, clase: d.clase, origen: 'firma', paginas: null, huella,
      revisar: async (bloquea) => {
        // La privada antes que el titular o la ancla, como en el cobro: así dos caminos nunca se esperan uno al otro.
        if (bloquea) await this.m.createQueryBuilder(Privada, 'p').setLock('pessimistic_read').where('p.id = :id', { id: f.privadaId }).getOneOrFail();
        const t = await this.quien(f.privadaId, persona, bloquea);
        const leido = await f.enlace?.comprobar(bloquea);
        if (!firmaDocumentos(t.tipo)) throw this.noAplica();
        const previa = await this.firmaDe(t, d.clase, t.tipo, d.version);
        if (previa?.huella === huella) throw new YaEstaba();
        if (previa) throw this.yaFirmado(previa);
        const vigente = this.textos.vigente(documentoDe(d.clase, t.tipo));
        if (vigente && vigente.version !== d.version) throw new ErrorApi(409, 'DOCUMENTO_NO_VIGENTE', 'Hay una versión nueva de este documento. Vuelve a abrirlo para leerla y firmarla.', { detalles: { version: vigente.version } });
        const lectura = await this.leer(f, t, d.clase, primera);
        if (lectura.resuelto.huellaTexto !== d.huella || (f.enlace ? leido : f.huellaImpreso) !== this.huellaImpreso(lectura.textos)) throw this.datosCambiaron();
        if (d.mostrado && !(await this.esLoMostrado(t, d.mostrado, lectura.textos.nombre))) throw this.datosCambiaron();
        if (d.leidoCompleto !== true) throw new ErrorApi(422, 'LECTURA_INCOMPLETA', 'Falta texto por leer para poder firmar.');
        // El PDF ya se generó con lo de la primera vuelta: si alguien cambió el nombre o la casa, lo impreso ya no es cierto.
        if (primera && JSON.stringify(primera.textos) !== JSON.stringify(lectura.textos)) throw this.datosCambiaron();
        primera = lectura;
        return lectura;
      },
      datos: async (l) => this.pdf(l, trazo),
      activar: (l, documentoId, datos) => this.registrar(f, persona, l.resuelto, documentoId, datos.datos, { trazo, impreso: l.textos, firmadoEn: l.firmadoEn }),
    });
  }

  /**
   * Lo que la persona dice que vio contra lo que se va a imprimir. Lo anotado al leer no basta: una lectura abandonada que llega tarde anota el
   * dato nuevo mientras la pantalla sigue con el viejo. `nombre` es el de la impresión; la casa se compara por su clave, que es lo que se enseña.
   */
  private async esLoMostrado(t: Firma, m: MostradoDto, nombre: string): Promise<boolean> {
    const limpio = (x: string) => x.trim().replace(/\s+/g, ' ');
    const visto = limpio(m.nombre);
    if (visto !== limpio(nombre) && (m.unidad !== undefined || visto !== nombreIncompleto(nombre))) return false;
    if (m.unidad === undefined) return true;
    const casa = t.unidadId ? await this.m.findOneBy(Unidad, { id: t.unidadId }) : null;
    return limpio(m.unidad ?? '') === limpio(casa?.clave ?? '');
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
  private async leer(f: Pick<Firmante, 'privadaId' | 'usuarioId'>, t: Firma, clase: ClaseFirma, antes: Lectura | null): Promise<Lectura> {
    const resuelto = await this.resolver(t, clase, antes !== null);
    const privada = await this.m.findOneByOrFail(Privada, { id: f.privadaId });
    const firmadoEn = antes?.firmadoEn ?? ((await this.m.query('SELECT now() AS en')) as { en: Date }[])[0].en;
    const logo = antes ? antes.logo : (await this.logo.resolver('color'))?.datos ?? null;
    return { resuelto, firmadoEn, logo, textos: { ...(await this.datosImpresos(t, f.usuarioId)), fecha: fechaHora(firmadoEn, privada.zonaHoraria) } };
  }

  // --- en papel ---

  /** El PDF para firmar con pluma. Antes de entregarlo registra qué texto llevaba, con qué datos, quién lo imprimió y cuándo; el archivo no se guarda. */
  async imprimir(s: SesionActual, persona: Persona, clase: ClaseFirma): Promise<Buffer> {
    this.guardado.almacen();
    const privadaId = s.privadaActivaId as string;
    const lectura = await tramosDe(this.ds, this.contexto, s)(async () => {
      const t = await this.quien(privadaId, persona, false);
      const l = await this.leer({ privadaId, usuarioId: s.usuarioId }, t, clase, null);
      await this.m.insert(ImpresionFirma, { empresaId: s.empresaId, privadaId, creadoPor: s.usuarioId, ...duenoDe(persona), ...this.columnas(l.resuelto), impreso: { ...l.textos, fecha: '' } });
      await this.bitacora.registrar({ entidad: 'documento', entidadId: idDe(persona) as string, privadaId, accion: 'imprimir_para_firmar', despues: { ...duenoDe(persona), clase, version: l.resuelto.version } });
      return l;
    });
    return (await this.pdf({ ...lectura, textos: { ...lectura.textos, fecha: '' } }, null)).datos;
  }

  /** Lo firmado con pluma, en PDF o fotos: vale por el texto que se imprimió. Con `reemplaza` corrige una foto que salió mal; la anterior se conserva. En un alta en espera la corrige quien la atiende. */
  async subirPapel(s: SesionActual, persona: Persona, d: FirmaEnPapelDto, recibidos: Recibidos): Promise<DocumentosTitularDto> {
    this.guardado.almacen();
    const archivo = archivoRecibido(recibidos);
    const tramo = tramosDe(this.ds, this.contexto, s);
    const f = { tramo, empresaId: s.empresaId, privadaId: s.privadaActivaId as string, usuarioId: s.usuarioId };
    const clase = await tramo(async () => (await this.impresion(persona, d)).clase);
    await this.guardado.guardar<{ impresion: ImpresionFirma; previa: Previa | null }>({
      ...f, ...persona, clase, origen: 'firma', paginas: archivo.paginas, huella: archivo.huella,
      revisar: async (bloquea) => {
        const t = await this.quien(f.privadaId, persona, bloquea);
        const impresion = await this.impresion(persona, d);
        // R-8: en un alta, una hoja con otro nombre u otro domicilio no serviría para registrarla.
        if (persona.altaId) {
          const { nombre, domicilio } = await impresoDe(this.m, t);
          if (impresion.impreso.nombre !== nombre || impresion.impreso.domicilio !== domicilio) throw this.datosCambiaron('El nombre o el domicilio cambiaron desde que se imprimió. Imprímelo otra vez.');
        }
        const previa = await this.firmaDe(t, impresion.clase as ClaseFirma, impresion.tipoPersona, impresion.version);
        if (previa?.huella === archivo.huella) throw new YaEstaba();
        if (previa || d.reemplaza) this.exigirReemplazo(persona, previa, d.reemplaza);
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
        await this.registrar({ ...f, medio: 'papel' }, persona, texto, documentoId, datos, { impreso: i.impreso, impresionId: i.id, reemplazaA: previa?.id ?? null });
      },
    });
    return tramo(() => this.lista(persona));
  }

  /** La impresión que se está subiendo o, al reemplazar, la del firmado que se corrige. */
  private async impresion(persona: Persona, d: FirmaEnPapelDto): Promise<ImpresionFirma> {
    const suya = persona.titularId ? { titularId: persona.titularId } : { altaId: persona.altaId, titularId: IsNull() };
    const anterior = d.reemplaza ? await this.m.findOneBy(FirmaTitular, { ...suya, documentoId: d.reemplaza }) : null;
    if (d.reemplaza && !anterior) throw this.documentoCambio();
    if (anterior && anterior.medio !== 'papel') throw new ErrorApi(409, 'DOCUMENTO_FIRMADO', 'Lo firmado en pantalla no se reemplaza.');
    const id = anterior?.impresionId ?? d.impresionId;
    const i = id ? await this.m.findOneBy(ImpresionFirma, { id, ...suya }) : null;
    if (!i) throw new ErrorApi(409, 'SIN_IMPRIMIR', 'Primero imprímelo.');
    return i;
  }

  private exigirReemplazo(persona: Persona, previa: Previa | null, reemplaza: string | undefined): void {
    if (previa && !reemplaza) throw this.yaFirmado(previa);
    if (previa?.documentoId !== reemplaza) throw this.documentoCambio();
    // Como con los documentos del alta: todavía no es de nadie.
    if (persona.altaId) return;
    if (!puede('documento.abrir', this.contexto.sesion().rol)) throw new ErrorApi(403, 'SIN_PERMISO', 'No tienes permiso para esta acción.', { detalles: { accion: 'documento.abrir', rolRequerido: ['supervisor', 'administrador'] } });
  }

  // --- comunes ---

  /** Antes de recibir el archivo de una firma en papel. */
  exigirQueFirme(s: SesionActual, persona: Persona): Promise<void> {
    return tramosDe(this.ds, this.contexto, s)(async () => {
      if (!firmaDocumentos((await this.quien(s.privadaActivaId as string, persona, false)).tipo)) throw this.noAplica();
    });
  }

  /** La lista completa después de firmar: la del titular o la de su alta. */
  private lista(p: Persona): Promise<DocumentosTitularDto> {
    return p.titularId ? this.documentos.listar(p.titularId) : this.altas.vista(p.altaId as string);
  }

  /**
   * Quien firma; `bloquea`: su fila (el titular o la ancla) FOR UPDATE. De un alta en espera: 409 `ALTA_YA_REGISTRADA` si ya se ligó, 410 `ALTA_VENCIDA`
   * y 422 `DATOS_INCOMPLETOS` si falta lo que sale impreso (el nombre y, en un residente, la unidad).
   */
  async quien(privadaId: string, persona: Persona, bloquea: boolean): Promise<Firma> {
    if (persona.titularId) {
      const t = await this.titular(privadaId, persona.titularId, bloquea);
      return { ...quienEs(t), persona, nombre: t.nombre };
    }
    const { a } = await this.altas.vigente(privadaId, persona.altaId as string, bloquea);
    const faltan = [...(a.nombre ? [] : ['nombre']), ...(a.tipo === 'residente' && !a.unidadId ? ['unidadId'] : [])];
    if (firmaDocumentos(a.tipo) && faltan.length > 0) throw new ErrorApi(422, 'DATOS_INCOMPLETOS', 'Antes de firmar captura el nombre y, si es residente, su unidad.', { detalles: { faltan } });
    return { ...quienDelAlta(a), persona, nombre: a.nombre ?? '' };
  }

  private async titular(privadaId: string, id: string, bloquea: boolean): Promise<Titular> {
    const q = this.m.createQueryBuilder(Titular, 't').where('t.id = :id AND t.privadaId = :p', { id, p: privadaId });
    const t = await (bloquea ? q.setLock('pessimistic_write') : q).getOne();
    if (!t) throw new ErrorApi(404, 'NO_ENCONTRADO', 'No se encontró lo que buscas.');
    if (t.estado === 'baja') throw new ErrorApi(409, 'TITULAR_EN_BAJA', 'El titular está dado de baja: no firma documentos.');
    return t;
  }

  private noAplica = () => new ErrorApi(422, 'DOCUMENTO_NO_APLICA', 'Ese documento no se le pide a esta persona.');
  private datosCambiaron = (mensaje = 'Los datos cambiaron mientras se leía. Vuelve a abrir el documento.') => new ErrorApi(409, 'DATOS_CAMBIARON', mensaje);
  private documentoCambio = () => new ErrorApi(409, 'DOCUMENTO_CAMBIO', 'El documento que ibas a reemplazar ya no está. Actualiza y vuelve a intentar.');
  private yaFirmado = (p: Previa) => new ErrorApi(409, 'YA_FIRMADO', 'Esta persona ya firmó esta versión.', { detalles: { documentoId: p.documentoId } });

  /** Su firma a esa versión; de las corregidas en papel, la última. En un alta en espera, solo la que lleva el nombre y el domicilio de ahora (R-8). */
  private async firmaDe(q: Firma, clase: ClaseFirma, tipo: string, version: string): Promise<Previa | null> {
    const ahora = q.persona.altaId ? await impresoDe(this.m, q) : null;
    const [f]: Previa[] = await this.m.query(
      `SELECT f.id, f.documento_id AS "documentoId", f.medio, d.huella, f.impresion_id AS "impresionId" FROM firmas_titular f JOIN documentos_titular d ON d.id = f.documento_id
       WHERE ${suyo(q.persona, 1, 'f.')} AND f.clase = $2 AND f.version = $3 AND (f.clase <> 'reglamento' OR f.tipo_persona = $4) AND NOT EXISTS (SELECT 1 FROM firmas_titular r WHERE r.reemplaza_a = f.id)
         AND ($5::text IS NULL OR (f.impreso->>'nombre' = $5 AND f.impreso->>'domicilio' = $6::text))`,
      [idDe(q.persona), clase, version, tipo, ahora?.nombre ?? null, ahora?.domicilio ?? null],
    );
    return f ?? null;
  }

  private columnas(r: Omit<Resuelto, 'texto' | 'borrador'>) {
    return { clase: r.clase, tipoPersona: r.tipo, version: r.version, huellaOriginal: r.huellaOriginal, huellaTexto: r.huellaTexto, datosPrivada: { ...r.datosPrivada } };
  }

  private async registrar(
    f: Omit<Firmante, 'medio'> & { medio: Firmante['medio'] | 'papel' }, persona: Persona, r: Omit<Resuelto, 'texto' | 'borrador'>, documentoId: string, datos: Buffer,
    evidencia: { trazo?: Trazo; impreso: TextosFirma; firmadoEn?: Date; impresionId?: string; reemplazaA?: string | null },
  ): Promise<void> {
    await this.m.insert(FirmaTitular, {
      empresaId: f.empresaId, privadaId: f.privadaId, creadoPor: f.usuarioId, ...duenoDe(persona), ...this.columnas(r), documentoId, medio: f.medio, atendioPor: f.usuarioId, firmadoEn: evidencia.firmadoEn ?? (() => 'now()'), huellaFirmado: sha256(datos),
      trazo: evidencia.trazo ? { ...evidencia.trazo } : null, impreso: { ...evidencia.impreso }, impresionId: evidencia.impresionId ?? null, reemplazaA: evidencia.reemplazaA ?? null,
      enlaceId: f.enlace?.id ?? null, ip: f.enlace?.ip ?? null, navegador: f.enlace?.navegador ?? null,
    });
    await this.bitacora.registrar({
      entidad: 'documento', entidadId: documentoId, privadaId: f.privadaId, usuarioId: f.usuarioId, accion: evidencia.reemplazaA ? 'reemplazar' : 'firmar',
      despues: { ...duenoDe(persona), clase: r.clase, version: r.version, medio: f.medio, ...(evidencia.reemplazaA ? { reemplazaA: evidencia.reemplazaA } : {}) },
    });
    await this.terminarCodigo(f.privadaId, persona);
  }

  /** Firmado lo último que faltaba, donde haya sido, el código del celular ya cumplió: no revive si después falta otra cosa. */
  private async terminarCodigo(privadaId: string, persona: Persona): Promise<void> {
    const { firmasPendientes } = await firmasDe(this.m, this.textos, await this.quien(privadaId, persona, false));
    if (firmasPendientes.length > 0) return;
    await this.m.query(`UPDATE enlaces_firma SET cancelado_en = now(), terminado_en = now(), actualizado_en = now() WHERE privada_id = $1 AND ${suyo(persona, 2)} AND cancelado_en IS NULL`, [privadaId, idDe(persona)]);
  }
}
