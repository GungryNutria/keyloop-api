import { Inject, Injectable, Logger } from '@nestjs/common';
import { randomBytes, randomUUID } from 'node:crypto';
import type { Readable } from 'node:stream';
import { DataSource, Not } from 'typeorm';
import type { Config } from '../../comun/config';
import { ENVIADOR_CORREO, type EnviadorCorreo } from '../../comun/correo';
import { ErrorApi } from '../../comun/error-api';
import type { SesionActual } from '../../comun/sesion';
import { sha256 } from '../../comun/sha256';
import { normalizarCorreo } from '../../core/contacto';
import { HORAS_PRE_REGISTRO } from '../../core/documentos';
import { AccesoResidenteDb } from '../../db/acceso-residente';
import { ContextoSolicitud } from '../../db/contexto-solicitud';
import { CONFIG } from '../../db/db.module';
import { EnlacesPreRegistroDb } from '../../db/enlaces-pre-registro';
import { AltaEnEspera, DocumentoTitular, Privada, Unidad } from '../../db/entidades';
import { tramosDe } from '../../db/tramo';
import type { DocumentosAltaDto } from '../altas-en-espera/altas-en-espera.dto';
import { AltasEnEsperaService } from '../altas-en-espera/altas-en-espera.service';
import { BitacoraService } from '../bitacora/bitacora.service';
import { GuardadoDocumentos } from '../documentos/guardado';
import { cancelarCodigoDelAlta } from '../firmas/codigos';
import { correoDePreRegistro } from './correo-registro';
import { cancelarEnlaceRegistro, huellaDelCodigo } from './enlace';
import type { CorreoPreRegistroDto, CrearPreRegistroDto, EnviarCorreoPreRegistroDto, EstadoPreRegistroDto, GuardarPreRegistroDto, PreRegistroCreadoDto, PreRegistroRetomadoDto, RetomarPreRegistroDto, UnidadPreRegistroDto } from './pre-registros.dto';
import { borradorDe, noVigente, RegistroService, vehiculosDe } from './registro.service';

const HORA = 3600;
/** QR por usuario en una hora, contando los nuevos de un mismo pre-registro. */
const MAX_QR = 30;
/** Códigos que no sirven. El código son solo 6 dígitos: lo que impide adivinarlo son estos dos topes. */
const FALLOS_USUARIO = { ventana: 600, max: 5 };
const FALLOS_PRIVADA = { ventana: HORA, max: 60 };
/** Correos que salieron por pre-registro; la ventana es toda su vida. */
const CORREOS_PRE_REGISTRO = { ventana: HORAS_PRE_REGISTRO * HORA, max: 3 };
/** Intentos de envío por usuario de caja, salgan o no. */
const CORREOS_USUARIO = { ventana: HORA, max: 30 };
/** Intentos a una misma dirección, sumando todos los pre-registros: para que no sirva para llenarle el buzón a alguien. */
const CORREOS_DIRECCION = { ventana: 24 * HORA, max: 5 };

const NO_ENCONTRADO = () => new ErrorApi(404, 'NO_ENCONTRADO', 'No se encontró lo que buscas.');
/** El mismo para todos los casos: no dice si el código existió. */
const CODIGO_NO_SIRVE = () => new ErrorApi(404, 'CODIGO_NO_SIRVE', 'Ese código no sirve. Revísalo con la persona: puede estar mal escrito, haber vencido o ya haberse usado.');
const VENCIDO = () => new ErrorApi(410, 'ALTA_VENCIDA', 'Este pre-registro venció o se canceló. Empieza otro.');
const YA_REGISTRADA = (titularId: string) => new ErrorApi(409, 'ALTA_YA_REGISTRADA', 'Esta alta ya se registró.', { detalles: { titularId } });
const TERMINADO = () => new ErrorApi(409, 'PRE_REGISTRO_TERMINADO', 'La persona ya terminó. Pídele su código para retomarlo.');

/**
 * El pre-registro en la caja (spec 051): crear el QR, ver cómo va, retomarlo con el código de 6 dígitos, corregirlo y abrir lo que subió la persona. Es una
 * alta en espera con `origen = 'residente'`: lo demás (subir, firmar, registrar) va por las rutas de siempre. El candado entre cajas está en
 * `AltasEnEsperaService`. Orden: ancla FOR UPDATE → su código para firmar → su enlace.
 */
@Injectable()
export class PreRegistrosService {
  private readonly log = new Logger(PreRegistrosService.name);

  constructor(
    private readonly contexto: ContextoSolicitud,
    @Inject(DataSource) private readonly ds: DataSource,
    private readonly altas: AltasEnEsperaService,
    private readonly registro: RegistroService,
    private readonly guardado: GuardadoDocumentos,
    private readonly bitacora: BitacoraService,
    private readonly limites: AccesoResidenteDb,
    private readonly enlaces: EnlacesPreRegistroDb,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(ENVIADOR_CORREO) private readonly enviador: EnviadorCorreo | null,
  ) {}

  private get m() {
    return this.contexto.manager();
  }
  private get privadaId(): string {
    return this.contexto.privadaActiva();
  }

  private tramo<T>(s: SesionActual, fn: () => Promise<T>): Promise<T> {
    return tramosDe(this.ds, this.contexto, s)(fn);
  }

  /** El pre-registro como esté, sin comprobar quién lo tiene. 404 si es un alta de la caja. */
  private async buscar(id: string, bloquea: boolean): Promise<{ a: AltaEnEspera; vencida: boolean }> {
    const r = await this.altas.buscar(this.privadaId, id, bloquea);
    if (r.a.origen !== 'residente') throw NO_ENCONTRADO();
    return r;
  }

  private async unidad(id: string | null): Promise<UnidadPreRegistroDto | null> {
    const u = id ? await this.m.findOneBy(Unidad, { id, privadaId: this.privadaId }) : null;
    return u && { id: u.id, clave: u.clave };
  }

  private anotar(a: Pick<AltaEnEspera, 'id' | 'tipo'>, accion: string, extra: object = {}): Promise<void> {
    return this.bitacora.registrar({ entidad: 'documento', entidadId: a.id, privadaId: this.privadaId, accion, despues: { altaId: a.id, tipo: a.tipo, ...extra } });
  }

  private exigirUnidadSegunTipo(tipo: string, unidadId: string | null | undefined): void {
    if (tipo === 'residente' && !unidadId) this.registro.lanzar([{ campo: 'unidadId', codigo: 'requerido', mensaje: 'Un residente necesita su unidad.' }]);
    if (tipo !== 'residente' && unidadId) this.registro.lanzar([{ campo: 'unidadId', codigo: 'invalido', mensaje: 'Solo un residente lleva unidad.' }]);
  }

  // --- QR ---

  async crear(s: SesionActual, d: CrearPreRegistroDto): Promise<PreRegistroCreadoDto> {
    this.guardado.almacen();
    this.exigirUnidadSegunTipo(d.tipo, d.unidadId);
    await this.limitar(`pre-registro:qr:${s.usuarioId}`, HORA, MAX_QR);
    return this.tramo(s, async () => {
      const a = await this.altas.preparar(randomUUID(), { tipo: d.tipo, tenencia: null, nombre: null, unidadId: d.unidadId ?? null }, HORAS_PRE_REGISTRO, 'residente');
      await this.anotar(a, 'crear_pre_registro');
      return this.enlazar(a);
    });
  }

  /** Otro QR del mismo pre-registro: el anterior deja de servir y lo guardado se conserva. */
  async renovar(s: SesionActual, id: string): Promise<PreRegistroCreadoDto> {
    this.guardado.almacen();
    await this.limitar(`pre-registro:qr:${s.usuarioId}`, HORA, MAX_QR);
    return this.tramo(s, async () => {
      const { a, vencida } = await this.buscar(id, true);
      if (a.titularId) throw YA_REGISTRADA(a.titularId);
      if (vencida) throw VENCIDO();
      // El código sale del token: con otro enlace, el que la persona ya tiene no serviría.
      if (a.terminadoEn) throw TERMINADO();
      await this.apagarEnlaces(a, s);
      await this.anotar(a, 'renovar_pre_registro');
      return this.enlazar(a);
    });
  }

  private async apagarEnlaces(a: AltaEnEspera, s: SesionActual): Promise<void> {
    await cancelarCodigoDelAlta(this.m, a.privadaId, a.id, s.usuarioId);
    await cancelarEnlaceRegistro(this.m, a.privadaId, a.id, s.usuarioId);
  }

  private async enlazar(a: AltaEnEspera): Promise<PreRegistroCreadoDto> {
    const token = randomBytes(32).toString('base64url');
    const { usuarioId, empresaId } = this.contexto.sesion();
    await this.m.query(
      'INSERT INTO enlaces_pre_registro (empresa_id, privada_id, alta_id, creado_por, token_sha256, expira_en) SELECT $1, privada_id, id, $3, $4, expira_en FROM altas_en_espera WHERE id = $2',
      [empresaId, a.id, usuarioId, sha256(token)],
    );
    return { id: a.id, token, venceEn: a.expiraEn.toISOString(), tipo: a.tipo as PreRegistroCreadoDto['tipo'], unidad: await this.unidad(a.unidadId), correoDisponible: this.enviador !== null };
  }

  async estado(id: string): Promise<EstadoPreRegistroDto> {
    const { a, vencida } = await this.buscar(id, false);
    const [e]: { abierto_en: Date | null }[] = await this.m.query('SELECT abierto_en FROM enlaces_pre_registro WHERE privada_id = $1 AND alta_id = $2 ORDER BY creado_en DESC LIMIT 1', [this.privadaId, id]);
    const abiertoEn = e?.abierto_en ?? null;
    return {
      id, estado: a.titularId ? 'registrado' : vencida ? 'vencido' : a.tomadoEn ? 'tomado' : a.terminadoEn ? 'terminado' : abiertoEn ? 'abierto' : 'sin_abrir',
      venceEn: a.expiraEn.toISOString(), tipo: a.tipo as EstadoPreRegistroDto['tipo'], unidad: await this.unidad(a.unidadId),
      abiertoEn: abiertoEn?.toISOString() ?? null, terminadoEn: a.terminadoEn?.toISOString() ?? null, tomadoPor: await this.altas.tomadoPor(a), tomadoEn: a.tomadoEn?.toISOString() ?? null, correoDisponible: this.enviador !== null,
    };
  }

  /**
   * Cancelar es vencerlo ya: lo que comprueba la vigencia (subir, firmar, registrar, la purga) lo trata como muerto. Los datos se borran aquí; los archivos
   * y las firmas, en la siguiente purga. También se suelta: `now()` es la hora en que empezó cada transacción, así que un registro que ya venía en camino no
   * lo ve vencido, pero sí que ya no lo tiene. Repetirlo no hace nada.
   */
  async cancelar(id: string): Promise<void> {
    const s = this.contexto.sesion();
    const { a, vencida } = await this.buscar(id, true);
    if (a.titularId) throw YA_REGISTRADA(a.titularId);
    if (!vencida && a.tomadoSesion && a.tomadoSesion !== s.sesionId) throw await this.altas.perdido(a);
    await this.apagarEnlaces(a, s);
    await this.m.update(AltaEnEspera, { id }, { expiraEn: () => 'LEAST(expira_en, now())', nombre: null, unidadId: null, datos: null, tomadoPor: null, tomadoSesion: null, tomadoEn: null, actualizadoEn: new Date(), actualizadoPor: s.usuarioId });
    if (!vencida) await this.anotar(a, 'cancelar_pre_registro');
  }

  // --- correo ---

  /**
   * Manda por correo el mismo enlace del QR (spec 051, E4): la caja devuelve el token, que aquí solo se compara con su huella, así que el QR sigue
   * sirviendo. El envío va fuera de toda transacción y sin reintento. Si falla no cambia nada y el intento no cuenta para los 3 del pre-registro.
   * La dirección y el token no van a la bitácora ni al log.
   */
  async enviarCorreo(s: SesionActual, id: string, d: EnviarCorreoPreRegistroDto): Promise<CorreoPreRegistroDto> {
    const enviar = this.enviador;
    if (!enviar) throw NO_ENCONTRADO();
    this.guardado.almacen();
    const para = normalizarCorreo(d.correo);
    if (!para) this.registro.lanzar([{ campo: 'correo', codigo: 'invalido', mensaje: 'El correo no tiene un formato válido.' }]);
    await this.limitar(`pre-registro:correo-usuario:${s.usuarioId}`, CORREOS_USUARIO.ventana, CORREOS_USUARIO.max);

    const { a, privada } = await this.tramo(s, async () => {
      const { a, vencida } = await this.buscar(id, false);
      if (a.titularId) throw YA_REGISTRADA(a.titularId);
      if (vencida) throw VENCIDO();
      if (a.terminadoEn) throw TERMINADO();
      return { a, privada: await this.m.findOneByOrFail(Privada, { id: this.privadaId }) };
    });
    // Fuera del tramo: usa su propia conexión. Solo pasa el token del enlace vivo de ESTE pre-registro (también 410 si ya cambió el QR).
    const enlace = await this.enlaces.resolver(sha256(d.token));
    if (enlace?.altaId !== id) throw noVigente();

    const porDireccion = `pre-registro:correo-a:${sha256(para as string)}`;
    const porPreRegistro = `pre-registro:correo:${id}`;
    const direccion = await this.limites.limite(porDireccion, CORREOS_DIRECCION.ventana, CORREOS_DIRECCION.max, true);
    if (!direccion.permitido) {
      throw new ErrorApi(429, 'CORREO_DIRECCION_LIMITE', 'A ese correo ya se intentó mandar varias veces hoy. Usa el QR u otro correo.', { detalles: { reintentarEn: direccion.reintentarEn } });
    }
    const lugar = await this.limites.limite(porPreRegistro, CORREOS_PRE_REGISTRO.ventana, CORREOS_PRE_REGISTRO.max, true);
    if (!lugar.permitido) {
      await this.limites.liberarLimite(porDireccion);
      throw new ErrorApi(429, 'CORREOS_AGOTADOS', 'Ya se mandó este enlace las veces permitidas. La persona puede usar el QR.', { detalles: { reintentarEn: lugar.reintentarEn } });
    }

    const r = await enviar(correoDePreRegistro({ para: para as string, privada: privada.nombre, zona: privada.zonaHoraria, origen: this.config.appOrigen, token: d.token, venceEn: a.expiraEn }));
    if (!r.ok) {
      await this.limites.liberarLimite(porPreRegistro);
      // Una falla nuestra no debe dejar bloqueada la dirección.
      if (r.noSalio) await this.limites.liberarLimite(porDireccion);
      this.log.warn(`No se mandó el correo de un pre-registro: ${r.motivo}`);
      throw new ErrorApi(502, 'CORREO_NO_ENVIADO', 'No se pudo mandar el correo. Intenta otra vez o usa el QR, que sigue sirviendo.');
    }
    // El correo ya salió: responder un error haría que se mande otra vez.
    try {
      await this.tramo(s, () => this.anotar(a, 'enviar_correo_pre_registro'));
    } catch (e) {
      this.log.error(`El correo de un pre-registro salió pero no quedó en la bitácora (alta ${id}): ${(e as { code?: string }).code ?? 'ERROR'}`);
    }
    return { enviadoEn: new Date().toISOString(), restantes: await this.restantes(porPreRegistro) };
  }

  /** Sin anotar nada: cuántos caben todavía en la ventana. */
  private async restantes(llave: string): Promise<number> {
    let libres = 0;
    for (const max of Array.from({ length: CORREOS_PRE_REGISTRO.max }, (_, i) => i + 1)) {
      if ((await this.limites.limite(llave, CORREOS_PRE_REGISTRO.ventana, max, false)).permitido) libres += 1;
    }
    return libres;
  }

  // --- retomar ---

  /**
   * Con el código de la persona, esta sesión lo toma. Solo cuentan para el tope los códigos que no sirven: el intento se aparta antes de buscar y se
   * devuelve si se encontró, también cuando falta confirmar que se le quita a otra persona.
   */
  async retomar(s: SesionActual, d: RetomarPreRegistroDto): Promise<PreRegistroRetomadoDto> {
    this.guardado.almacen();
    const [usuario, privada] = [`pre-registro:codigo:${s.usuarioId}`, `pre-registro:codigo-privada:${s.privadaActivaId}`];
    await this.limitar(usuario, FALLOS_USUARIO.ventana, FALLOS_USUARIO.max);
    try {
      await this.limitar(privada, FALLOS_PRIVADA.ventana, FALLOS_PRIVADA.max);
    } catch (e) {
      await this.limites.liberarLimite(usuario);
      throw e;
    }
    let sirve = true;
    try {
      const r = await this.tramo(s, () => this.tomar(s, huellaDelCodigo(s.privadaActivaId as string, d.codigo), d.tomar === true));
      sirve = r !== null;
      if (!r) throw CODIGO_NO_SIRVE();
      return r;
    } finally {
      if (sirve) for (const llave of [usuario, privada]) await this.limites.liberarLimite(llave);
    }
  }

  private async conCodigo(huella: string): Promise<string | undefined> {
    const [f]: { id: string }[] = await this.m.query(
      `SELECT a.id FROM enlaces_pre_registro e JOIN altas_en_espera a ON a.id = e.alta_id
       WHERE e.privada_id = $1 AND e.codigo_huella = $2 AND e.cancelado_en IS NULL AND a.titular_id IS NULL AND a.expira_en > now()`, [this.privadaId, huella],
    );
    return f?.id;
  }

  private async tomar(s: SesionActual, huella: string, aunqueLoTengaOtro: boolean): Promise<PreRegistroRetomadoDto | null> {
    const id = await this.conCodigo(huella);
    if (!id) return null;
    const { a } = await this.buscar(id, true);
    // Mientras se esperaba el candado se pudo registrar o cancelar.
    if ((await this.conCodigo(huella)) !== id) return null;
    if (a.tomadoPor && a.tomadoPor !== s.usuarioId && !aunqueLoTengaOtro) {
      const por = await this.altas.tomadoPor(a);
      throw new ErrorApi(409, 'PRE_REGISTRO_TOMADO', `${por?.nombre || 'Otra persona'} tiene abierto este pre-registro. Si lo tomas, ya no podrá guardar.`, { detalles: { por, desde: a.tomadoEn?.toISOString() ?? null } });
    }
    await cancelarCodigoDelAlta(this.m, a.privadaId, id, s.usuarioId);
    await this.m.update(AltaEnEspera, { id }, { tomadoPor: s.usuarioId, tomadoSesion: s.sesionId, tomadoEn: () => 'now()', actualizadoEn: new Date(), actualizadoPor: s.usuarioId });
    await this.anotar(a, 'retomar_pre_registro', a.tomadoPor && a.tomadoPor !== s.usuarioId ? { loTenia: a.tomadoPor } : {});
    const d = a.datos ?? {};
    return {
      id, venceEn: a.expiraEn.toISOString(), terminadoEn: (a.terminadoEn as Date).toISOString(), tipo: a.tipo as PreRegistroRetomadoDto['tipo'], unidad: await this.unidad(a.unidadId),
      nombre: a.nombre, tenencia: a.tenencia as PreRegistroRetomadoDto['tenencia'], celular: d.celular ?? null, correo: d.correo ?? null, razonSocial: d.razonSocial ?? null,
      puesto: d.puesto ?? null, alumno: d.alumno ?? null, nivel: d.nivel ?? null, escuela: d.escuela ?? null, vehiculos: d.vehiculos ?? [], documentos: await this.altas.vista(id),
    };
  }

  /** Lo suelta con el mismo código. Si no lo tiene esta sesión, no hace nada. */
  async soltar(id: string): Promise<void> {
    const s = this.contexto.sesion();
    const { a } = await this.buscar(id, true);
    if (a.titularId || a.tomadoSesion !== s.sesionId) return;
    await cancelarCodigoDelAlta(this.m, a.privadaId, id, s.usuarioId);
    await this.m.update(AltaEnEspera, { id }, { tomadoPor: null, tomadoSesion: null, tomadoEn: null, actualizadoEn: new Date(), actualizadoPor: s.usuarioId });
    await this.anotar(a, 'soltar_pre_registro');
  }

  // --- con el pre-registro tomado ---

  /** 404 si no es un pre-registro; después, lo de toda ruta de la caja: 409 si ya se registró o no lo tiene esta sesión y 410 si venció. */
  private async tomado(id: string, bloquea: boolean): Promise<AltaEnEspera> {
    await this.buscar(id, bloquea);
    return (await this.altas.vigente(this.privadaId, id, false)).a;
  }

  async guardar(id: string, d: GuardarPreRegistroDto): Promise<DocumentosAltaDto> {
    const s = this.contexto.sesion();
    const a = await this.tomado(id, true);
    this.registro.lanzar([...this.registro.camposDeDatos(a.tipo, d), ...this.registro.camposDeVehiculos(d.vehiculos)]);
    this.exigirUnidadSegunTipo(a.tipo, d.unidadId);
    await this.altas.exigirUnidad(d.unidadId ?? null);
    await this.m.update(AltaEnEspera, { id }, {
      nombre: d.nombre.trim(), tenencia: a.tipo === 'residente' ? d.tenencia : null, unidadId: d.unidadId ?? null, datos: { ...borradorDe(a.tipo, d), vehiculos: vehiculosDe(d.vehiculos) },
      actualizadoEn: new Date(), actualizadoPor: s.usuarioId,
    });
    return this.altas.vista(id);
  }

  /** Lo que subió la persona o la caja; lo firmado no. La apertura queda en la bitácora, ya confirmada, antes de pedir el archivo. */
  async abrir(s: SesionActual, id: string, documentoId: string): Promise<{ flujo: Readable; bytes: number }> {
    const almacen = this.guardado.almacen();
    const { clave, bytes } = await this.tramo(s, async () => {
      await this.tomado(id, false);
      const f = await this.m.findOneBy(DocumentoTitular, { id: documentoId, altaId: id, privadaId: this.privadaId, estado: 'en_espera', origen: Not('firma') });
      if (!f) throw NO_ENCONTRADO();
      await this.bitacora.registrar({ entidad: 'documento', entidadId: documentoId, privadaId: this.privadaId, accion: 'abrir', despues: { altaId: id, clase: f.clase } });
      return { clave: f.clave, bytes: f.bytes as number };
    });
    try {
      return { flujo: await almacen.abrir(clave), bytes };
    } catch (e) {
      throw this.guardado.traducir(e);
    }
  }

  private async limitar(llave: string, ventana: number, max: number): Promise<void> {
    const l = await this.limites.limite(llave, ventana, max, true);
    if (!l.permitido) throw new ErrorApi(429, 'DEMASIADOS_INTENTOS', 'Demasiados intentos. Espera unos minutos.', { detalles: { reintentarEn: l.reintentarEn } });
  }
}
