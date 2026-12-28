import { Inject, Injectable } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import type { Readable } from 'node:stream';
import { DataSource } from 'typeorm';
import { ErrorAlmacen } from '../../comun/almacen-archivos';
import { ErrorApi } from '../../comun/error-api';
import { estampar, revisarOriginal, type RechazoOriginal, type TextosFirma } from '../../comun/pdf-firma';
import type { SesionActual } from '../../comun/sesion';
import { Turnos } from '../../comun/turnos';
import { AVISO_PRIVACIDAD_VIGENTE } from '../../core/aviso-privacidad';
import { revisarPdf } from '../../core/documentos';
import { type CampoFirma, revisarCampos, sinMarcar, type Trazo } from '../../core/firma-pdf';
import { ContextoSolicitud } from '../../db/contexto-solicitud';
import { DocumentoFirma } from '../../db/entidades';
import { type Tramo, tramosDe } from '../../db/tramo';
import { BitacoraService } from '../bitacora/bitacora.service';
import { GuardadoDocumentos } from '../documentos/guardado';
import type { Recibidos } from '../documentos/recepcion';
import type { CampoFirmaDto, DocumentoFirmaDto, SubirDocumentoFirmaDto } from './firmas.dto';

const NO_ENCONTRADO = () => new ErrorApi(404, 'NO_ENCONTRADO', 'No se encontró lo que buscas.');
const invalido = (campo: string, mensaje: string) => new ErrorApi(400, 'VALIDACION', 'Hay datos inválidos en la solicitud.', { campos: [{ campo, codigo: 'invalido', mensaje }] });
const RECHAZOS: Record<RechazoOriginal, string> = {
  PDF_CON_CONTRASENA: 'El PDF está protegido con contraseña. Guárdalo sin contraseña y súbelo otra vez.',
  PDF_INVALIDO: 'El archivo no se puede leer. Revisa que sea un PDF y que abra bien.',
  PDF_CON_FORMULARIO: 'El PDF trae campos para llenar. Imprímelo como PDF y sube esa copia.',
  PDF_CON_FIRMA_DIGITAL: 'El PDF ya trae una firma digital. Sube el original sin firmar.',
  PDF_CON_SCRIPTS: 'El PDF trae programas adentro. Imprímelo como PDF y sube esa copia.',
  PDF_DEMASIADAS_PAGINAS: 'El PDF pasa de 30 hojas. Sube uno más corto.',
};
const EJEMPLO: { textos: TextosFirma; trazo: Trazo } = {
  textos: { nombre: 'Nombre Completo de Ejemplo', fecha: '1 ene 2027 10:30', domicilio: 'Calle Ejemplo 123, edificio A, int. 101, Privada Ejemplo', atendio: 'Persona de la Caja' },
  trazo: { ancho: 300, alto: 100, lineas: [[[10, 70], [40, 15], [55, 80], [75, 40], [95, 75], [120, 35], [140, 72], [170, 45], [200, 70], [290, 30]], [[30, 88], [260, 82]]] },
};

/**
 * Los PDF que se firman (spec 045, G3a): el administrador los sube, marca los recuadros una vez y los publica. Son de la empresa, iguales en todas las
 * privadas. Subir y ver son `@SinTransaccion()`: ninguna conexión espera al almacén ni a generar el PDF.
 */
@Injectable()
export class DocumentosFirmaService {
  /** Un PDF abierto ocupa varias veces lo que pesa: a lo más tres a la vez, en todo lo que usa `pdf-firma.ts`. */
  private readonly turnos = new Turnos(3);

  constructor(
    private readonly contexto: ContextoSolicitud,
    private readonly bitacora: BitacoraService,
    private readonly guardado: GuardadoDocumentos,
    @Inject(DataSource) private readonly ds: DataSource,
  ) {}

  private get m() {
    return this.contexto.manager();
  }

  async listar(): Promise<DocumentoFirmaDto[]> {
    return this.vista("d.estado IN ('borrador', 'vigente', 'retirada')", []);
  }

  private async una(id: string): Promise<DocumentoFirmaDto> {
    return (await this.vista('d.id = $1', [id]))[0];
  }

  private async vista(donde: string, params: unknown[]): Promise<DocumentoFirmaDto[]> {
    const filas: {
      id: string; clase: DocumentoFirmaDto['clase']; tipo_persona: DocumentoFirmaDto['tipoPersona']; version_aviso: string | null; estado: DocumentoFirmaDto['estado']; version: number | null; bytes: string; paginas: number;
      hojas: DocumentoFirmaDto['hojas']; campos: CampoFirma[]; exige: boolean; creado_en: Date; publicada_en: Date | null; publicada_por: string | null; quien: string | null; firmas: number;
    }[] = await this.m.query(
      `SELECT d.id, d.clase, d.tipo_persona, d.version_aviso, d.estado, d.version, d.bytes::text AS bytes, d.paginas, d.hojas, d.campos, d.exige_firmar_otra_vez AS exige, d.creado_en, d.publicada_en, d.publicada_por, u.nombre AS quien,
              (SELECT count(*)::int FROM firmas_titular f WHERE f.documento_firma_id = d.id AND f.reemplaza_a IS NULL) AS firmas
       FROM documentos_firma d LEFT JOIN usuarios u ON u.id = d.publicada_por WHERE ${donde} ORDER BY d.clase, d.tipo_persona, d.version DESC NULLS FIRST`,
      params,
    );
    return filas.map((f) => ({
      id: f.id, clase: f.clase, tipoPersona: f.tipo_persona, versionAviso: f.version_aviso, estado: f.estado, version: f.version, bytes: Number(f.bytes), paginas: f.paginas, hojas: f.hojas, campos: f.campos, sinMarcar: sinMarcar(f.campos),
      exigeFirmarOtraVez: f.exige, subidoEn: f.creado_en.toISOString(), publicadaEn: f.publicada_en?.toISOString() ?? null, publicadaPor: f.publicada_por ? { id: f.publicada_por, nombre: f.quien ?? '' } : null, firmas: f.firmas,
    }));
  }

  // --- subir ---

  /** El PDF nuevo queda como borrador y sustituye al borrador que hubiera de ese documento; lo publicado no cambia. */
  async subir(s: SesionActual, d: SubirDocumentoFirmaDto, recibidos: Recibidos): Promise<DocumentoFirmaDto> {
    const almacen = this.guardado.almacen();
    if (d.clase === 'reglamento' ? !d.tipoPersona : d.tipoPersona) throw invalido('tipoPersona', 'El reglamento es de un tipo de persona; el aviso, de todos.');
    if (d.clase === 'aviso_privacidad' ? !d.versionAviso : d.versionAviso) throw invalido('versionAviso', 'Solo el aviso de privacidad lleva su versión.');
    const pdf = recibidos.archivo?.[0];
    if (!pdf) throw new ErrorApi(400, 'ARCHIVO_REQUERIDO', 'Falta el PDF.');
    const barato = revisarPdf(pdf.pdf);
    const r = barato ? { rechazo: barato } : await this.turnos.usar(() => revisarOriginal(pdf.pdf));
    if ('rechazo' in r) throw new ErrorApi(422, r.rechazo, RECHAZOS[r.rechazo]);

    const tramo = tramosDe(this.ds, this.contexto, s);
    const id = randomUUID();
    const clave = `${s.empresaId}/para-firmar/${id}.pdf`;
    const grupo = { clase: d.clase, tipoPersona: d.tipoPersona ?? null };
    await tramo(() => this.m.insert(DocumentoFirma, {
      id, empresaId: s.empresaId, creadoPor: s.usuarioId, ...grupo, versionAviso: d.versionAviso ?? null, estado: 'pendiente', clave, huella: pdf.huella, bytes: pdf.pdf.length, paginas: r.hojas.length, hojas: r.hojas, campos: [],
    }));
    let anterior: DocumentoFirma | null;
    try {
      await almacen.guardar(clave, pdf.pdf);
      anterior = await tramo(async () => {
        await this.candado(s.empresaId, grupo);
        const previo = await this.enGrupo(grupo, 'borrador');
        if (previo) await this.m.update(DocumentoFirma, { id: previo.id }, { estado: 'descartada', actualizadoEn: new Date(), actualizadoPor: s.usuarioId });
        await this.m.update(DocumentoFirma, { id }, { estado: 'borrador', actualizadoEn: new Date(), actualizadoPor: s.usuarioId });
        await this.registrar(id, 'subir', { ...grupo, paginas: r.hojas.length });
        return previo;
      });
    } catch (e) {
      // Como en `GuardadoDocumentos`: solo se borra lo que la base confirma que sigue pendiente.
      const borrar = await tramo(async () => (await this.m.update(DocumentoFirma, { id, estado: 'pendiente' }, { estado: 'fallida', actualizadoEn: new Date() })).affected === 1).catch(() => false);
      if (borrar) await this.borrarObjeto(tramo, id, clave);
      throw this.guardado.traducir(e);
    }
    if (anterior) await this.borrarObjeto(tramo, anterior.id, anterior.clave);
    return tramo(() => this.una(id));
  }

  private async borrarObjeto(tramo: Tramo, id: string, clave: string): Promise<void> {
    await this.guardado.almacen().borrar(clave)
      .then(() => tramo(() => this.m.update(DocumentoFirma, { id }, { objetoBorradoEn: () => 'now()' })))
      .catch((e: unknown) => this.guardado.anotar(e));
  }

  // --- recuadros, vista previa y publicar ---

  async guardarCampos(id: string, campos: CampoFirmaDto[]): Promise<DocumentoFirmaDto> {
    this.guardado.almacen();
    const d = await this.borrador(id);
    this.exigirCampos(campos, d.paginas);
    await this.m.update(DocumentoFirma, { id }, { campos: campos.map(({ tipo, pagina, x, y, ancho, alto }) => ({ tipo, pagina, x, y, ancho, alto })), actualizadoEn: new Date(), actualizadoPor: this.contexto.sesion().usuarioId });
    return this.una(id);
  }

  private exigirCampos(campos: readonly CampoFirma[], paginas: number): void {
    const errores = revisarCampos(campos, paginas);
    if (errores.length > 0) throw new ErrorApi(400, 'VALIDACION', 'Hay recuadros que no se pueden usar.', { campos: errores });
  }

  /** El PDF con datos de ejemplo, generado con el mismo código que la firma. No guarda nada. */
  async vistaPrevia(s: SesionActual, id: string, campos?: CampoFirmaDto[]): Promise<Buffer> {
    this.guardado.almacen();
    const d = await tramosDe(this.ds, this.contexto, s)(() => this.visible(id, true));
    if (campos) this.exigirCampos(campos, d.paginas);
    return this.generar(d, campos ?? d.campos, EJEMPLO.trazo, EJEMPLO.textos);
  }

  async publicar(id: string, exigeFirmarOtraVez: boolean): Promise<DocumentoFirmaDto> {
    this.guardado.almacen();
    const s = this.contexto.sesion();
    const visto = await this.visible(id, true);
    await this.candado(s.empresaId, visto);
    const d = await this.borrador(id);
    const faltan = sinMarcar(d.campos);
    if (faltan.length > 0) throw new ErrorApi(422, 'FALTAN_CAMPOS', 'Faltan recuadros por poner en la hoja.', { detalles: { faltan } });
    if (d.clase === 'aviso_privacidad' && d.versionAviso !== AVISO_PRIVACIDAD_VIGENTE.version) {
      throw new ErrorApi(422, 'AVISO_NO_VIGENTE', 'Ese PDF no es el aviso de privacidad vigente.', { detalles: { vigente: AVISO_PRIVACIDAD_VIGENTE.version } });
    }
    const anterior = await this.enGrupo(d, 'vigente');
    if (anterior) await this.m.update(DocumentoFirma, { id: anterior.id }, { estado: 'retirada', retiradaEn: () => 'now()', retiradaPor: s.usuarioId, actualizadoEn: new Date(), actualizadoPor: s.usuarioId });
    const [{ ultima }]: { ultima: number }[] = await this.m.query('SELECT coalesce(max(version), 0)::int AS ultima FROM documentos_firma WHERE clase = $1 AND tipo_persona IS NOT DISTINCT FROM $2', [d.clase, d.tipoPersona]);
    await this.m.update(DocumentoFirma, { id }, { estado: 'vigente', version: ultima + 1, exigeFirmarOtraVez, publicadaEn: () => 'now()', publicadaPor: s.usuarioId, actualizadoEn: new Date(), actualizadoPor: s.usuarioId });
    await this.registrar(id, 'publicar', { clase: d.clase, tipoPersona: d.tipoPersona, version: ultima + 1, exigeFirmarOtraVez });
    return this.una(id);
  }

  // --- lo que usan los demás ---

  /** El PDF sin firmar: los tres roles ven lo publicado y vigente; el administrador, también borradores y retiradas. */
  async archivo(s: SesionActual, id: string): Promise<{ flujo: Readable; bytes: number }> {
    const almacen = this.guardado.almacen();
    const d = await tramosDe(this.ds, this.contexto, s)(() => this.visible(id, s.rol === 'administrador'));
    try {
      return { flujo: await almacen.abrir(d.clave), bytes: d.bytes };
    } catch (e) {
      throw this.guardado.traducir(e);
    }
  }

  /** El original de `d`, comprobado contra su huella, con la firma y los textos. */
  async generar(d: DocumentoFirma, campos: readonly CampoFirma[], trazo: Trazo, textos: TextosFirma): Promise<Buffer> {
    return this.turnos.usar(async () => {
      try {
        const partes: Buffer[] = [];
        for await (const p of await this.guardado.almacen().abrir(d.clave)) partes.push(p as Buffer);
        const original = Buffer.concat(partes);
        if (createHash('sha256').update(original).digest('hex') !== d.huella) throw new ErrorAlmacen('abrir', 'el archivo no es el que se publicó');
        return await estampar(original, campos, trazo, textos);
      } catch (e) {
        throw this.guardado.traducir(e);
      }
    });
  }

  private async visible(id: string, todos: boolean): Promise<DocumentoFirma> {
    const d = await this.m.findOneBy(DocumentoFirma, { id });
    if (!d || !(todos ? ['borrador', 'vigente', 'retirada'] : ['vigente']).includes(d.estado)) throw NO_ENCONTRADO();
    return d;
  }

  /** El borrador, bloqueado; 409 si ya se publicó. */
  private async borrador(id: string): Promise<DocumentoFirma> {
    const d = await this.m.createQueryBuilder(DocumentoFirma, 'd').setLock('pessimistic_write').where('d.id = :id', { id }).getOne();
    if (!d || !['borrador', 'vigente', 'retirada'].includes(d.estado)) throw NO_ENCONTRADO();
    if (d.estado !== 'borrador') throw new ErrorApi(409, 'DOCUMENTO_PUBLICADO', 'Esta versión ya se publicó y no se cambia. Para corregirla, sube otra.');
    return d;
  }

  private enGrupo(g: { clase: string; tipoPersona: string | null }, estado: string): Promise<DocumentoFirma | null> {
    return this.m.createQueryBuilder(DocumentoFirma, 'd').where('d.clase = :clase AND d.tipoPersona IS NOT DISTINCT FROM :tipo AND d.estado = :estado', { clase: g.clase, tipo: g.tipoPersona, estado }).getOne();
  }

  /** Dos administradores con el mismo documento se forman: subir y publicar cambian cuál es el borrador y cuál la vigente. */
  private async candado(empresaId: string, g: { clase: string; tipoPersona: string | null }): Promise<void> {
    await this.m.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`documentos_firma:${empresaId}:${g.clase}:${g.tipoPersona ?? ''}`]);
  }

  private registrar(id: string, accion: string, despues: object): Promise<void> {
    return this.bitacora.registrar({ entidad: 'documento_firma', entidadId: id, accion, despues });
  }
}
