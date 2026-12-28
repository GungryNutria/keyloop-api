import { Inject, Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { Readable } from 'node:stream';
import { DataSource } from 'typeorm';
import { ErrorApi } from '../../comun/error-api';
import { fechaHora } from '../../comun/fecha-hora';
import type { TextosFirma } from '../../comun/pdf-firma';
import type { SesionActual } from '../../comun/sesion';
import { type ClaseFirma, firmaDocumentos, minimaExigida, revisarTrazo, type Trazo } from '../../core/firma-pdf';
import { puede } from '../../core/matriz';
import { ContextoSolicitud } from '../../db/contexto-solicitud';
import { Calle, DocumentoFirma, DocumentoTitular, FirmaTitular, ImpresionFirma, Privada, Titular, Unidad, Usuario } from '../../db/entidades';
import { type Tramo, tramosDe } from '../../db/tramo';
import { BitacoraService } from '../bitacora/bitacora.service';
import type { DocumentosTitularDto } from '../documentos/documentos.dto';
import { DocumentosService } from '../documentos/documentos.service';
import { archivoRecibido, GuardadoDocumentos, YaEstaba } from '../documentos/guardado';
import type { Recibidos } from '../documentos/recepcion';
import { DocumentosFirmaService } from './documentos-firma.service';
import type { FirmaEnPapelDto, FirmarDto } from './firmas.dto';
import { publicadas } from './pendientes';

const NO_ENCONTRADO = () => new ErrorApi(404, 'NO_ENCONTRADO', 'No se encontró lo que buscas.');
const huellaDe = (x: string | Buffer): string => createHash('sha256').update(x).digest('hex');

/** Quién recaba la firma: en la caja, la sesión del panel; en el celular, quien dio el código. El resto del camino es el mismo. */
export interface Firmante {
  tramo: Tramo;
  empresaId: string;
  privadaId: string;
  /** Quien atendió: sale impreso y en la evidencia. */
  usuarioId: string;
  medio: 'caja' | 'celular';
}

interface Lectura {
  documento: DocumentoFirma;
  tipo: string;
  textos: TextosFirma;
  firmadoEn: Date;
}

/** Firmar los documentos publicados (spec 045, G3b): en pantalla o en papel. Cada firma deja su evidencia, que no se edita ni se borra. */
@Injectable()
export class FirmasService {
  constructor(
    private readonly contexto: ContextoSolicitud,
    private readonly bitacora: BitacoraService,
    private readonly guardado: GuardadoDocumentos,
    private readonly documentos: DocumentosService,
    private readonly paraFirmar: DocumentosFirmaService,
    @Inject(DataSource) private readonly ds: DataSource,
  ) {}

  private get m() {
    return this.contexto.manager();
  }

  // --- en pantalla ---

  async firmarEnCaja(s: SesionActual, titularId: string, d: FirmarDto): Promise<DocumentosTitularDto> {
    const tramo = tramosDe(this.ds, this.contexto, s);
    await this.firmar({ tramo, empresaId: s.empresaId, privadaId: s.privadaActivaId as string, usuarioId: s.usuarioId, medio: 'caja' }, titularId, d);
    return tramo(() => this.documentos.listar(titularId));
  }

  /** El camino de toda firma en pantalla. No usa la sesión: el firmante trae su contexto. Repetir el mismo envío no firma otra vez. */
  async firmar(f: Firmante, titularId: string, d: Pick<FirmarDto, 'documentoFirmaId' | 'paginasMostradas'> & { trazo: unknown }): Promise<void> {
    this.guardado.almacen();
    const trazo = revisarTrazo(d.trazo);
    if (!trazo) throw new ErrorApi(422, 'TRAZO_INVALIDO', 'La firma quedó muy corta. Repítela.');
    const huella = huellaDe(JSON.stringify(trazo));
    // Se necesita la clase y las hojas para la fila pendiente; `revisar` vuelve a comprobar todo, también con candados.
    const vista = await f.tramo(() => this.porId(d.documentoFirmaId, false));
    let primera: Lectura | null = null;
    await this.guardado.guardar<Lectura>({
      tramo: f.tramo, empresaId: f.empresaId, privadaId: f.privadaId, usuarioId: f.usuarioId, titularId, clase: vista.clase, origen: 'firma', paginas: vista.paginas, huella,
      revisar: async (bloquea) => {
        const t = await this.titular(f.privadaId, titularId, bloquea);
        const documento = await this.porId(d.documentoFirmaId, bloquea);
        this.exigirQueAplique(t, documento);
        const previa = await this.firmaVigente(titularId, documento.id);
        if (previa?.huella === huella) throw new YaEstaba();
        if (previa) throw new ErrorApi(409, 'YA_FIRMADO', 'Esta persona ya firmó esta versión.', { detalles: { documentoId: previa.documentoId } });
        if (documento.estado !== 'vigente') throw await this.noVigente(documento, 'Hay una versión nueva de este documento. Vuelve a abrirlo para leerla y firmarla.');
        if (d.paginasMostradas !== documento.paginas) throw new ErrorApi(422, 'LECTURA_INCOMPLETA', 'Faltan hojas por ver para poder firmar.');
        const lectura = await this.leer(f, t, documento, primera?.firmadoEn);
        // El PDF ya se generó con lo de la primera vuelta: si alguien cambió el nombre o la casa, lo impreso ya no es cierto.
        if (primera && JSON.stringify(primera.textos) !== JSON.stringify(lectura.textos)) throw new ErrorApi(409, 'DATOS_CAMBIARON', 'Los datos de la persona cambiaron mientras firmaba. Vuelve a intentar.');
        primera = lectura;
        return lectura;
      },
      datos: (l) => this.paraFirmar.generar(l.documento, l.documento.campos, trazo, l.textos),
      activar: (l, documentoId, datos) => this.registrar(f, titularId, l, documentoId, datos, { trazo, impreso: l.textos, paginasMostradas: d.paginasMostradas }),
    });
  }

  /** Los textos que se imprimen, con la hora de la base. En la segunda vuelta se conserva la hora de la primera, que es la impresa. */
  private async leer(f: Firmante, t: Titular, documento: DocumentoFirma, firmadoEn?: Date): Promise<Lectura> {
    const privada = await this.m.findOneByOrFail(Privada, { id: f.privadaId });
    const usuario = await this.m.findOneByOrFail(Usuario, { id: f.usuarioId });
    const unidad = t.unidadId ? await this.m.findOneBy(Unidad, { id: t.unidadId }) : null;
    const calle = unidad ? await this.m.findOneBy(Calle, { id: unidad.calleId }) : null;
    const en = firmadoEn ?? ((await this.m.query('SELECT now() AS en')) as { en: Date }[])[0].en;
    const domicilio = unidad ? [calle?.nombre, unidad.edificio && `edificio ${unidad.edificio}`, unidad.interior && `int. ${unidad.interior}`, privada.nombre].filter(Boolean).join(', ') : '';
    return { documento, tipo: t.tipo, firmadoEn: en, textos: { nombre: t.nombre, fecha: fechaHora(en, privada.zonaHoraria), domicilio, atendio: usuario.nombre } };
  }

  // --- en papel ---

  /** Registra qué versión se imprime para esta persona, antes de entregar el PDF sin firmar. */
  async imprimir(s: SesionActual, titularId: string, documentoFirmaId: string): Promise<{ flujo: Readable; bytes: number }> {
    this.guardado.almacen();
    await tramosDe(this.ds, this.contexto, s)(async () => {
      const t = await this.titular(s.privadaActivaId as string, titularId, false);
      const documento = await this.porId(documentoFirmaId, false);
      this.exigirQueAplique(t, documento);
      if (documento.estado !== 'vigente') throw await this.noVigente(documento, 'Hay una versión nueva. Imprímela otra vez.');
      await this.m.insert(ImpresionFirma, { empresaId: s.empresaId, privadaId: s.privadaActivaId as string, creadoPor: s.usuarioId, titularId, documentoFirmaId });
      await this.bitacora.registrar({ entidad: 'documento', entidadId: documentoFirmaId, privadaId: s.privadaActivaId, accion: 'imprimir_para_firmar', despues: { titularId, clase: documento.clase, version: documento.version } });
    });
    return this.paraFirmar.archivo(s, documentoFirmaId);
  }

  /** Lo firmado con pluma, en PDF o fotos, ligado a la versión que se imprimió. Con `reemplaza` corrige una foto que salió mal; la anterior se conserva. */
  async subirPapel(s: SesionActual, titularId: string, d: FirmaEnPapelDto, recibidos: Recibidos): Promise<DocumentosTitularDto> {
    this.guardado.almacen();
    const archivo = archivoRecibido(recibidos);
    const tramo = tramosDe(this.ds, this.contexto, s);
    const f = { tramo, empresaId: s.empresaId, privadaId: s.privadaActivaId as string, usuarioId: s.usuarioId };
    const vista = await tramo(() => this.porId(d.documentoFirmaId, false));
    type Papel = { lectura: Lectura; impresionId: string; previa: Awaited<ReturnType<FirmasService['firmaVigente']>> };
    await this.guardado.guardar<Papel>({
      ...f, titularId, clase: vista.clase, origen: 'firma', paginas: archivo.paginas, huella: archivo.huella,
      revisar: async (bloquea) => {
        const t = await this.titular(f.privadaId, titularId, bloquea);
        const documento = await this.porId(d.documentoFirmaId, bloquea);
        const previa = await this.firmaVigente(titularId, documento.id);
        if (previa?.huella === archivo.huella) throw new YaEstaba();
        if (previa || d.reemplaza) this.exigirReemplazo(previa, d.reemplaza);
        const impresion = previa?.impresionId ?? (await this.m.findOne(ImpresionFirma, { where: { titularId, documentoFirmaId: documento.id }, order: { creadoEn: 'DESC' } }))?.id;
        if (!previa) {
          this.exigirQueAplique(t, documento);
          if (!impresion) throw new ErrorApi(409, 'SIN_IMPRIMIR', 'Primero imprímelo.');
          if (!(await this.sigueValiendo(documento, bloquea))) throw await this.noVigente(documento, 'Hay una versión nueva. Imprímela otra vez.');
        }
        return { lectura: { documento, tipo: previa?.tipoPersona ?? t.tipo, textos: { nombre: '', fecha: '', domicilio: '', atendio: '' }, firmadoEn: new Date() }, impresionId: impresion as string, previa };
      },
      datos: () => archivo.datos(),
      activar: async ({ lectura, impresionId, previa }, documentoId, datos) => {
        if (previa) await this.m.update(DocumentoTitular, { id: previa.documentoId }, { estado: 'reemplazado', bajaEn: () => 'now()', bajaPor: s.usuarioId, actualizadoEn: new Date(), actualizadoPor: s.usuarioId });
        await this.registrar({ ...f, medio: 'papel' }, titularId, lectura, documentoId, datos, { impresionId, reemplazaA: previa?.id ?? null });
      },
    });
    return tramo(() => this.documentos.listar(titularId));
  }

  private exigirReemplazo(previa: { documentoId: string; medio: string } | null, reemplaza: string | undefined): void {
    if (previa && !reemplaza) throw new ErrorApi(409, 'YA_FIRMADO', 'Esta persona ya firmó esta versión.', { detalles: { documentoId: previa.documentoId } });
    if (previa?.documentoId !== reemplaza) throw new ErrorApi(409, 'DOCUMENTO_CAMBIO', 'El documento que ibas a reemplazar ya no está. Actualiza y vuelve a intentar.');
    if (previa?.medio !== 'papel') throw new ErrorApi(409, 'DOCUMENTO_FIRMADO', 'Lo firmado en pantalla no se reemplaza.');
    if (!puede('documento.abrir', this.contexto.sesion().rol)) throw new ErrorApi(403, 'SIN_PERMISO', 'No tienes permiso para esta acción.', { detalles: { accion: 'documento.abrir', rolRequerido: ['supervisor', 'administrador'] } });
  }

  /** Lo impreso vale mientras ninguna versión posterior exija firmar otra vez. */
  private async sigueValiendo(documento: DocumentoFirma, bloquea: boolean): Promise<boolean> {
    // Publicar cambia la vigente: con ella bloqueada, nadie publica otra hasta que esta firma quede guardada.
    if (bloquea) await this.m.query("SELECT id FROM documentos_firma WHERE clase = $1 AND tipo_persona IS NOT DISTINCT FROM $2 AND estado = 'vigente' FOR SHARE", [documento.clase, documento.tipoPersona]);
    return (documento.version as number) >= minimaExigida(await publicadas(this.m, documento));
  }

  // --- comunes ---

  /** Antes de recibir el archivo de una firma en papel. */
  exigirQueFirme(s: SesionActual, titularId: string): Promise<void> {
    return tramosDe(this.ds, this.contexto, s)(async () => {
      const t = await this.titular(s.privadaActivaId as string, titularId, false);
      if (!firmaDocumentos(t.tipo)) throw this.noAplica();
    });
  }

  private async titular(privadaId: string, id: string, bloquea: boolean): Promise<Titular> {
    const q = this.m.createQueryBuilder(Titular, 't').where('t.id = :id AND t.privadaId = :p', { id, p: privadaId });
    const t = await (bloquea ? q.setLock('pessimistic_write') : q).getOne();
    if (!t) throw NO_ENCONTRADO();
    if (t.estado === 'baja') throw new ErrorApi(409, 'TITULAR_EN_BAJA', 'El titular está dado de baja: no firma documentos.');
    return t;
  }

  /** Una versión publicada. Con `bloquea`, nadie la retira hasta que termine esta transacción. */
  private async porId(id: string, bloquea: boolean): Promise<DocumentoFirma> {
    const q = this.m.createQueryBuilder(DocumentoFirma, 'd').where('d.id = :id', { id });
    const d = await (bloquea ? q.setLock('pessimistic_read') : q).getOne();
    if (!d || d.version === null) throw NO_ENCONTRADO();
    return d;
  }

  private noAplica(): ErrorApi {
    return new ErrorApi(422, 'DOCUMENTO_NO_APLICA', 'Ese documento no se le pide a esta persona.');
  }

  private exigirQueAplique(t: Titular, d: DocumentoFirma): void {
    if (!firmaDocumentos(t.tipo) || (d.clase === 'reglamento' && d.tipoPersona !== t.tipo)) throw this.noAplica();
  }

  private async noVigente(d: DocumentoFirma, mensaje: string): Promise<ErrorApi> {
    return new ErrorApi(409, 'DOCUMENTO_NO_VIGENTE', mensaje, { detalles: { vigenteId: (await publicadas(this.m, d)).find((v) => v.vigente)?.id ?? null } });
  }

  /** La firma del titular a esa versión; de las corregidas en papel, la última. */
  private async firmaVigente(titularId: string, documentoFirmaId: string): Promise<{ id: string; documentoId: string; medio: string; huella: string; impresionId: string | null; tipoPersona: string } | null> {
    const [f] = await this.m.query(
      `SELECT f.id, f.documento_id AS "documentoId", f.medio, d.huella, f.impresion_id AS "impresionId", f.tipo_persona AS "tipoPersona" FROM firmas_titular f JOIN documentos_titular d ON d.id = f.documento_id
       WHERE f.titular_id = $1 AND f.documento_firma_id = $2 AND NOT EXISTS (SELECT 1 FROM firmas_titular r WHERE r.reemplaza_a = f.id)`,
      [titularId, documentoFirmaId],
    );
    return f ?? null;
  }

  private async registrar(
    f: Omit<Firmante, 'medio'> & { medio: Firmante['medio'] | 'papel' }, titularId: string, l: Lectura, documentoId: string, datos: Buffer,
    evidencia: { trazo?: Trazo; impreso?: TextosFirma; paginasMostradas?: number; impresionId?: string; reemplazaA?: string | null },
  ): Promise<void> {
    const { documento: d } = l;
    await this.m.insert(FirmaTitular, {
      empresaId: f.empresaId, privadaId: f.privadaId, creadoPor: f.usuarioId, titularId, documentoFirmaId: d.id, documentoId, clase: d.clase, tipoPersona: l.tipo, version: d.version as number, medio: f.medio, atendioPor: f.usuarioId,
      firmadoEn: f.medio === 'papel' ? () => 'now()' : l.firmadoEn, huellaOriginal: d.huella, huellaFirmado: huellaDe(datos),
      trazo: evidencia.trazo ? { ...evidencia.trazo } : null, impreso: evidencia.impreso ? { ...evidencia.impreso } : null, paginasMostradas: evidencia.paginasMostradas ?? null, impresionId: evidencia.impresionId ?? null, reemplazaA: evidencia.reemplazaA ?? null,
    });
    await this.bitacora.registrar({
      entidad: 'documento', entidadId: documentoId, privadaId: f.privadaId, usuarioId: f.usuarioId, accion: evidencia.reemplazaA ? 'reemplazar' : 'firmar',
      despues: { titularId, clase: d.clase as ClaseFirma, version: d.version, medio: f.medio, ...(evidencia.reemplazaA ? { reemplazaA: evidencia.reemplazaA } : {}) },
    });
  }
}
