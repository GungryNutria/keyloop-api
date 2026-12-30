import { Inject, Injectable } from '@nestjs/common';
import { QueryFailedError } from 'typeorm';
import { ErrorApi } from '../../comun/error-api';
import { sha256 } from '../../comun/sha256';
import type { CatalogoTextos } from '../../comun/textos-firma';
import { normalizarCelular, normalizarCorreo } from '../../core/contacto';
import { archivosFaltantes, MAX_ARCHIVOS_PRE_REGISTRO, MAX_VEHICULOS_PRE_REGISTRO } from '../../core/documentos';
import { ContextoSolicitud } from '../../db/contexto-solicitud';
import { type EnlaceRegistro, EnlacesPreRegistroDb } from '../../db/enlaces-pre-registro';
import { AltaEnEspera, type DatosPreRegistro, DocumentoTitular } from '../../db/entidades';
import { AltasEnEsperaService, quienDelAlta } from '../altas-en-espera/altas-en-espera.service';
import { BitacoraService } from '../bitacora/bitacora.service';
import type { SubirDocumentoDto } from '../documentos/documentos.dto';
import type { Recibidos } from '../documentos/recepcion';
import { cancelarCodigoDelAlta, candadoCodigos } from '../firmas/codigos';
import type { EnlaceCreadoDto } from '../firmas/firmas.dto';
import { EnlacesFirmaService } from '../firmas/enlaces.service';
import { firmasDe } from '../firmas/pendientes';
import { TEXTOS_FIRMA } from '../firmas/textos.provider';
import { TitularesService } from '../titulares/titulares.service';
import { codigoDe, huellaDelCodigo } from './enlace';

type Campo = { campo: string; codigo: string; mensaje: string };
export type PasoRegistro = 'datos' | 'vehiculos' | 'documentos' | 'firmas';
type Texto = string | null | undefined;
/** Los datos de la persona, como llegan. */
export interface DatosPersona {
  nombre: string;
  celular: string;
  correo?: Texto;
  tenencia?: Texto;
  razonSocial?: Texto;
  puesto?: Texto;
  alumno?: Texto;
  nivel?: Texto;
  escuela?: Texto;
}
type VehiculoCapturado = { marcaModelo?: string | null; placas?: string | null };

/** Con más de unos cuantos choques seguidos algo anda mal: con mil pre-registros vivos en una privada, uno ya es raro. */
const MAX_CODIGOS = 10;
const lleno = (x: Texto): string | undefined => x?.trim() || undefined;
export const noVigente = () => new ErrorApi(410, 'ENLACE_NO_VIGENTE', 'Este enlace ya no sirve. Pide uno nuevo en la caja.');
const incompleto = (paso: PasoRegistro) => new ErrorApi(409, 'REGISTRO_INCOMPLETO', 'Todavía falta algo para terminar.', { detalles: { paso } });
const codigoRepetido = (e: unknown): boolean => e instanceof QueryFailedError && (e.driverError as { code?: string; constraint?: string }).code === '23505' && (e.driverError as { constraint?: string }).constraint === 'enlaces_pre_registro_codigo_uq';

/** Lo que se guarda en `datos`: limpio y solo lo que es de ese tipo. */
export function borradorDe(tipo: string, d: DatosPersona): DatosPreRegistro {
  const x: DatosPreRegistro = { celular: normalizarCelular(d.celular) ?? undefined, correo: normalizarCorreo(d.correo) ?? undefined };
  if (tipo === 'proveedor') x.razonSocial = lleno(d.razonSocial);
  if (tipo === 'escolar') Object.assign(x, { puesto: lleno(d.puesto), alumno: lleno(d.alumno), nivel: lleno(d.nivel), escuela: lleno(d.escuela) });
  return x;
}
export const vehiculosDe = (vs: VehiculoCapturado[]): NonNullable<DatosPreRegistro['vehiculos']> => vs.map((v) => ({ marcaModelo: lleno(v.marcaModelo), placas: lleno(v.placas) }));

/**
 * Lo que la persona hace en su pre-registro con su enlace (spec 051), sin sesión. Las rutas públicas ponen encima los topes, el cupo de subidas y la misma
 * respuesta para todo enlace que no sirve; aquí están las reglas, y en cada escritura se comprueba otra vez el enlace con la ancla ya bloqueada: si la caja
 * lo tomó, lo canceló o dio otro QR mientras tanto, no se guarda nada (410 `ENLACE_NO_VIGENTE`). Terminado ya no se edita (409 `REGISTRO_TERMINADO`).
 */
@Injectable()
export class RegistroService {
  constructor(
    private readonly contexto: ContextoSolicitud,
    private readonly db: EnlacesPreRegistroDb,
    private readonly altas: AltasEnEsperaService,
    private readonly titulares: TitularesService,
    private readonly bitacora: BitacoraService,
    private readonly enlacesFirma: EnlacesFirmaService,
    @Inject(TEXTOS_FIRMA) private readonly textos: CatalogoTextos,
  ) {}

  private get m() {
    return this.contexto.manager();
  }

  // --- reglas, también para la caja ---

  /** Las del alta, más la tenencia de un residente: decide qué documentos se piden. */
  camposDeDatos(tipo: string, d: DatosPersona): Campo[] {
    const campos = this.titulares.camposDeAlta(tipo, d);
    if (tipo === 'residente' && !lleno(d.tenencia)) campos.push({ campo: 'tenencia', codigo: 'requerido', mensaje: 'Elige si es propietario o inquilino.' });
    return campos;
  }

  camposDeVehiculos(vehiculos: VehiculoCapturado[]): Campo[] {
    if (vehiculos.length > MAX_VEHICULOS_PRE_REGISTRO) return [{ campo: 'vehiculos', codigo: 'invalido', mensaje: `Son hasta ${MAX_VEHICULOS_PRE_REGISTRO} vehículos.` }];
    return this.titulares.validarVehiculos(vehiculos);
  }

  lanzar(campos: Campo[]): void {
    if (campos.length > 0) throw new ErrorApi(400, 'VALIDACION', 'Hay datos inválidos en la solicitud.', { campos });
  }

  /** El primer paso incompleto; nulo si ya puede terminar. */
  async paso(a: AltaEnEspera): Promise<PasoRegistro | null> {
    const d = a.datos ?? {};
    if (this.camposDeDatos(a.tipo, { ...d, nombre: a.nombre ?? '', celular: d.celular ?? '', tenencia: a.tenencia }).length > 0) return 'datos';
    if (!d.vehiculos) return 'vehiculos';
    const subidos = await this.m.find(DocumentoTitular, { where: { altaId: a.id, privadaId: a.privadaId, estado: 'en_espera' }, select: { id: true, clase: true } });
    if (archivosFaltantes(a.tipo, a.tenencia, subidos.map((x) => x.clase)).length > 0) return 'documentos';
    return (await firmasDe(this.m, this.textos, quienDelAlta(a))).firmasPendientes.length > 0 ? 'firmas' : null;
  }

  // --- con el enlace ---

  /** La ancla bloqueada, si su enlace todavía sirve. Terminada también. */
  private async conEnlace(e: EnlaceRegistro, tokenSha256: string): Promise<AltaEnEspera> {
    const { a } = await this.altas.buscar(e.privadaId, e.altaId, true);
    await this.exigirEnlace(e, tokenSha256);
    return a;
  }

  /** `e` tiene que ser el enlace de ese token, no otro que también sirva. */
  private async exigirEnlace(e: EnlaceRegistro, tokenSha256: string): Promise<void> {
    const [sirve]: unknown[] = await this.m.query('SELECT 1 FROM pre_registro_resolver($1) WHERE enlace_id = $2', [tokenSha256, e.id]);
    if (!sirve) throw noVigente();
  }

  /** Como está ahora, si su enlace todavía sirve. Dentro de un tramo del enlace. */
  async leer(e: EnlaceRegistro, token: string): Promise<AltaEnEspera> {
    const { a } = await this.altas.buscar(e.privadaId, e.altaId, false);
    await this.exigirEnlace(e, sha256(token));
    return a;
  }

  exigirSinTerminar(a: AltaEnEspera): void {
    if (a.terminadoEn) throw new ErrorApi(409, 'REGISTRO_TERMINADO', 'Ya terminaste tu registro. Si algo está mal, dilo en la caja.');
  }

  async guardarDatos(e: EnlaceRegistro, token: string, d: DatosPersona): Promise<void> {
    await this.db.tramo(e)(async () => {
      const a = await this.conEnlace(e, sha256(token));
      this.exigirSinTerminar(a);
      this.lanzar(this.camposDeDatos(a.tipo, d));
      const datos = { ...borradorDe(a.tipo, d), vehiculos: a.datos?.vehiculos };
      await this.m.update(AltaEnEspera, { id: a.id }, { nombre: d.nombre.trim(), tenencia: a.tipo === 'residente' ? d.tenencia : null, datos, actualizadoEn: new Date(), actualizadoPor: e.usuarioId });
    });
  }

  async guardarVehiculos(e: EnlaceRegistro, token: string, vehiculos: VehiculoCapturado[]): Promise<void> {
    this.lanzar(this.camposDeVehiculos(vehiculos));
    await this.db.tramo(e)(async () => {
      const a = await this.conEnlace(e, sha256(token));
      this.exigirSinTerminar(a);
      await this.m.update(AltaEnEspera, { id: a.id }, { datos: { ...a.datos, vehiculos: vehiculosDe(vehiculos) }, actualizadoEn: new Date(), actualizadoPor: e.usuarioId });
    });
  }

  /** 409 `SUBIDAS_AGOTADAS` con `MAX_ARCHIVOS_PRE_REGISTRO` ya guardados, también los que reemplazó. Lo que falló no cuenta. */
  async exigirLugar(e: EnlaceRegistro): Promise<void> {
    const [{ n }]: { n: number }[] = await this.m.query(
      "SELECT count(*)::int AS n FROM documentos_titular WHERE privada_id = $1 AND alta_id = $2 AND enlace_registro_id IS NOT NULL AND estado NOT IN ('pendiente', 'fallido')", [e.privadaId, e.altaId],
    );
    if (n >= MAX_ARCHIVOS_PRE_REGISTRO) throw new ErrorApi(409, 'SUBIDAS_AGOTADAS', 'Ya subiste muchos archivos. Si falta algo, llévalo a la caja.', { detalles: { maximo: MAX_ARCHIVOS_PRE_REGISTRO } });
  }

  /** Como en la caja, pero queda dicho que lo subió la persona. */
  subir(e: EnlaceRegistro, token: string, d: SubirDocumentoDto, recibidos: Recibidos): Promise<void> {
    const comprobar = async () => {
      await this.exigirEnlace(e, sha256(token));
      this.exigirSinTerminar((await this.altas.buscar(e.privadaId, e.altaId, false)).a);
      await this.exigirLugar(e);
    };
    return this.altas.recibir({ tramo: this.db.tramo(e), empresaId: e.empresaId, privadaId: e.privadaId, usuarioId: e.usuarioId, registro: { enlaceId: e.id, comprobar } }, e.altaId, d, recibidos);
  }

  /** Un código para firmar en `/firma/*` lo que falta, con los pasos anteriores completos. 409 `NADA_POR_FIRMAR`. */
  codigoDeFirma(e: EnlaceRegistro, token: string): Promise<EnlaceCreadoDto> {
    return this.db.tramo(e)(async () => {
      await candadoCodigos(this.m, e.usuarioId); // va antes que la ancla, como en la caja
      const a = await this.conEnlace(e, sha256(token));
      this.exigirSinTerminar(a);
      const paso = await this.paso(a);
      if (paso && paso !== 'firmas') throw incompleto(paso);
      return this.enlacesFirma.crear({ altaId: a.id });
    });
  }

  /**
   * Terminar con todo completo, y su código. Repetirlo devuelve el mismo. 409 `REGISTRO_INCOMPLETO` con `detalles.paso`. Los códigos para firmar que
   * sigan vivos dejan de servir.
   */
  async terminar(e: EnlaceRegistro, token: string): Promise<string> {
    for (let n = 0; n < MAX_CODIGOS; n++) {
      try {
        return await this.db.tramo(e)(async () => {
          const a = await this.conEnlace(e, sha256(token));
          if (a.terminadoEn) return (await this.codigo(e, token)) as string;
          const paso = await this.paso(a);
          if (paso) throw incompleto(paso);
          const codigo = codigoDe(token, n);
          await this.m.query('UPDATE enlaces_pre_registro SET codigo_huella = $2, codigo_n = $3, actualizado_en = now() WHERE id = $1', [e.id, huellaDelCodigo(e.privadaId, codigo), n]);
          await cancelarCodigoDelAlta(this.m, e.privadaId, a.id, e.usuarioId);
          await this.m.update(AltaEnEspera, { id: a.id }, { terminadoEn: () => 'now()', actualizadoEn: new Date(), actualizadoPor: e.usuarioId });
          await this.bitacora.registrar({ entidad: 'documento', entidadId: a.id, privadaId: e.privadaId, accion: 'terminar_pre_registro', despues: { altaId: a.id, enSuCelular: true } });
          return codigo;
        });
      } catch (x) {
        if (!codigoRepetido(x)) throw x;
      }
    }
    throw new Error('No se encontró un código libre para el pre-registro');
  }

  /** El código de un pre-registro terminado, calculado otra vez con el token; nulo si no ha terminado. Dentro de un tramo del enlace. */
  async codigo(e: EnlaceRegistro, token: string): Promise<string | null> {
    const [f]: { n: number | null }[] = await this.m.query('SELECT codigo_n AS n FROM enlaces_pre_registro WHERE id = $1', [e.id]);
    return f?.n == null ? null : codigoDe(token, f.n);
  }
}
