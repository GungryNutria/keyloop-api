import { Inject, Injectable } from '@nestjs/common';
import { hash, verify } from '@node-rs/argon2';
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import type { EntityManager } from 'typeorm';
import { ErrorApi } from '../../comun/error-api';
import { sha256 } from '../../comun/guards';
import type { Config } from '../../comun/config';
import type { SesionResidente } from '../../comun/sesion';
import { redDe } from '../../comun/red';
import { AVISO_PRIVACIDAD_VIGENTE, esAvisoVigente } from '../../core/aviso-privacidad';
import { normalizarCelularMx } from '../../core/contacto';
import { sonTerminosCondicionesVigentes, TERMINOS_VIGENTES } from '../../core/terminos';
import { AccesoResidenteDb, Canal, huellaCodigo, Proposito, SesionResidenteResuelta, TitularResidente } from '../../db/acceso-residente';
import { ContextoSolicitud } from '../../db/contexto-solicitud';
import { CONFIG } from '../../db/db.module';
import { BitacoraService } from '../bitacora/bitacora.service';
import { TitularesService } from '../titulares/titulares.service';
import type {
  AvisoPrivacidadDto, CambiarContrasenaResidenteDto, CodigoEnviadoDto, CrearContrasenaDto, CrearCuentaDto, EntrarResidenteDto, SesionResidenteDto, SiguientePasoDto, TerminosCondicionesDto, TitularBreveDto, VerificacionDto, YoDto,
} from './acceso-residente.dto';
import { ENVIADOR_CODIGO, EnviadorCodigo, enmascarar } from './codigo';

const REENVIO_SEGUNDOS = 60;
const VENCE_SEGUNDOS = 600;
const CONSULTAS = { ventana: 15 * 60, max: 120 }; // REQ-R20 y spec 055, por IP: cuenta todas; holgado porque la web pasa por aquí también para entrar
const ENTRADAS = { ventana: 15 * 60, max: 5 }; // REQ-R22, por celular
/** Argon2 corre en rutas públicas: además del límite por celular, topes por IP antes de hashear. Al entrar, uno de fallos (se libera al acertar) y otro de todas las entradas. */
const ENTRADAS_IP = { ventana: 15 * 60, max: 30 };
const ENTRADAS_TOTAL_IP = { ventana: 15 * 60, max: 120 };
const CONTRASENAS_IP = { ventana: 15 * 60, max: 20 };
/** Spec 031 y 055: crear cuenta sin código. Por IP solo cuentan los intentos que no crean la cuenta (varias personas en el WiFi de la caja no se estorban); por celular, quien insiste con uno. */
const CREAR_IP = { ventana: 60 * 60, max: 10 };
/** Spec 055: altas por IP (de una IPv6, su red: `redDe`). Sin código, es lo que frena la creación masiva de cuentas ajenas. */
const ALTAS_IP = { hora: 30, dia: 60 };
/** Spec 055: respuestas «no registrado» por IP, de `acceso/celular` y `acceso/crear` juntas: frena probar números para saber cuáles están dados de alta. */
const NO_REGISTRADOS_IP = { hora: 40, dia: 200 };
const CREAR_CELULAR = { ventana: 15 * 60, max: 5 };
/** Hash de relleno: el tiempo de una contraseña incorrecta no delata si el celular tiene cuenta. */
const HASH_RELLENO = hash('relleno-sin-uso');

const NO_ENCONTRADO = () => new ErrorApi(404, 'NO_ENCONTRADO', 'No se encontró lo que buscas.');
const SIN_TITULARES = () => new ErrorApi(401, 'SIN_TITULARES', 'Este celular no está registrado. Acércate a la caja para darlo de alta.');
const CONTRASENA_INCORRECTA = () => new ErrorApi(401, 'CONTRASENA_INCORRECTA', 'La contraseña no es correcta.');
const CUENTA_YA_EXISTE_SIN_CODIGO = () => new ErrorApi(409, 'CUENTA_YA_EXISTE', 'Este celular ya tiene contraseña. Entra con ella; si la olvidaste, pide en la caja que la restablezcan.');
const AVISO_DESACTUALIZADO = () => new ErrorApi(409, 'AVISO_DESACTUALIZADO', 'Actualizamos el aviso de privacidad. Recarga la página.');
const TERMINOS_DESACTUALIZADOS = () => new ErrorApi(409, 'TERMINOS_DESACTUALIZADOS', 'Actualizamos los términos y condiciones. Recarga la página.');

/** La sesión recién creada siempre trae su token; el controlador decide si va en el cuerpo (app) o en la cookie (web). */
export type SesionConToken = SesionResidenteDto & { token: string };

const aBreve = (t: TitularResidente): TitularBreveDto => ({ id: t.id, nombre: t.nombre, privada: { id: t.privadaId, nombre: t.privadaNombre }, unidad: t.unidad });
/** Lo que la cuenta ya aceptó de la versión vigente de cada documento (spec 023 y 025 T-5). */
interface Aceptados {
  avisoAceptado: boolean;
  terminosAceptados: boolean;
}
const vistaYo = (s: Pick<SesionResidenteResuelta, 'celular' | 'titulares' | 'titularActivoId'>, a: Aceptados): YoDto => ({
  celular: s.celular,
  titulares: s.titulares.map(aBreve),
  titularActivoId: s.titularActivoId,
  avisoPrivacidad: { vigente: AVISO_PRIVACIDAD_VIGENTE.version, aceptado: a.avisoAceptado },
  terminos: { vigente: TERMINOS_VIGENTES.version, aceptado: a.terminosAceptados },
});

/**
 * Acceso de residente (spec 002 y 020): celular, códigos por WhatsApp, contraseña, sesión por token opaco (Bearer en la
 * app, cookie en la web) y titular elegido.
 */
@Injectable()
export class AccesoResidenteService {
  constructor(
    private readonly db: AccesoResidenteDb,
    @Inject(ENVIADOR_CODIGO) private readonly enviar: EnviadorCodigo,
    @Inject(CONFIG) private readonly config: Config,
    private readonly contexto: ContextoSolicitud,
    private readonly titulares: TitularesService,
    private readonly bitacora: BitacoraService,
  ) {}

  /** Spec 031: con `CODIGO_MODO=ninguno` no hay código: sus rutas responden 404 antes de cualquier límite o argon2. */
  private exigirConCodigo(): void {
    if (this.config.codigoModo === 'ninguno') throw NO_ENCONTRADO();
  }

  /** Spec 031: `acceso/crear` existe solo con `CODIGO_MODO=ninguno`; en los demás modos es 404 y no toca nada. */
  private exigirSinCodigo(): void {
    if (this.config.codigoModo !== 'ninguno') throw NO_ENCONTRADO();
  }

  /** Spec 020: los 10 dígitos del celular de México (acepta separadores y la lada 52). */
  private celularValido(crudo: string): string {
    const celular = normalizarCelularMx(crudo);
    if (!celular) throw new ErrorApi(400, 'VALIDACION', 'Hay datos inválidos en la solicitud.', { campos: [{ campo: 'celular', codigo: 'invalido', mensaje: 'Escribe tu celular a 10 dígitos.' }] });
    return celular;
  }

  /** REQ-R21. */
  private validarContrasena(c: string, campo = 'contrasena'): void {
    const campos = [
      c.length < 8 && { campo, codigo: 'corta', mensaje: 'Usa 8 caracteres o más.' },
      c.length > 128 && { campo, codigo: 'larga', mensaje: 'Usa 128 caracteres o menos.' },
      !/\d/.test(c) && { campo, codigo: 'sin_numero', mensaje: 'Agrega al menos un número.' },
    ].filter((x) => x !== false);
    if (campos.length > 0) throw new ErrorApi(400, 'VALIDACION', 'Hay datos inválidos en la solicitud.', { campos });
  }

  /** Genera, guarda (solo su huella) y manda un código nuevo. REQ-R18, REQ-R19. */
  private async emitir(celular: string, proposito: Proposito, ip: string) {
    const codigo = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const r = await this.db.emitirCodigo(randomUUID(), celular, proposito, huellaCodigo(celular, proposito, codigo), ip);
    if (r.estado === 'emitido') await this.enviar(celular, proposito, codigo);
    return r;
  }

  private demasiadosEnvios(r: { estado: string; reintentarEn: number }): ErrorApi {
    const minutos = Math.ceil(r.reintentarEn / 60);
    const mensaje = r.estado === 'espera' ? `Espera ${r.reintentarEn} segundos para pedir otro código.` : `Pediste muchos códigos. Intenta de nuevo en ${minutos} ${minutos === 1 ? 'minuto' : 'minutos'}.`;
    return new ErrorApi(429, 'DEMASIADOS_ENVIOS', mensaje, { detalles: { reintentarEnSegundos: r.reintentarEn } });
  }

  private demasiadosIntentos(segundos: number): ErrorApi {
    const espera = segundos > 60 * 60 ? 'Intenta de nuevo más tarde.' : 'Espera unos minutos.';
    return new ErrorApi(429, 'DEMASIADOS_INTENTOS', `Demasiados intentos. ${espera}`, { detalles: { reintentarEnSegundos: segundos } });
  }

  /**
   * Aparta un lugar de la red en dos topes, por hora y en 24 h. Una llave por tope, para que cada uno sea atómico con peticiones simultáneas; si el del
   * día rechaza, devuelve el lugar de la hora. `lleno`: el 429 si no hubo lugar (y no queda nada apartado). `liberar` devuelve los dos.
   */
  private async apartarIp(nombre: 'altas' | 'noreg', ip: string, topes: { hora: number; dia: number }): Promise<{ lleno: ErrorApi | null; liberar: () => Promise<void> }> {
    const [hora, dia] = [`${nombre}:ip:${redDe(ip)}`, `${nombre}-dia:ip:${redDe(ip)}`];
    const nada = async (): Promise<void> => undefined;
    const h = await this.db.limite(hora, 60 * 60, topes.hora, true);
    if (!h.permitido) return { lleno: this.demasiadosIntentos(h.reintentarEn), liberar: nada };
    const d = await this.db.limite(dia, 24 * 60 * 60, topes.dia, true);
    if (!d.permitido) {
      await this.db.liberarLimite(hora);
      return { lleno: this.demasiadosIntentos(d.reintentarEn), liberar: nada };
    }
    return {
      lleno: null,
      liberar: async () => {
        await this.db.liberarLimite(hora);
        await this.db.liberarLimite(dia);
      },
    };
  }

  /** `estadoCelular` con el tope de «no registrado» de la red: aparta el lugar antes de consultar y lo libera si el celular sí está registrado. */
  private async estadoConTope(celular: string, ip: string) {
    const { lleno, liberar } = await this.apartarIp('noreg', ip, NO_REGISTRADOS_IP);
    const estado = await this.db.estadoCelular(celular);
    if (estado !== 'no_registrado') await liberar();
    return { estado, lleno };
  }

  /** REQ-R2 (FX-R1): a dónde sigue el residente; con `codigo` ya se mandó el de activar. */
  async consultarCelular(crudo: string, ip: string): Promise<SiguientePasoDto> {
    const celular = this.celularValido(crudo);
    await this.limitarIp(`consulta:ip:${redDe(ip)}`, CONSULTAS);
    const { estado: siguiente, lleno } = await this.estadoConTope(celular, ip);
    // Con el tope lleno, quien ya tiene cuenta sigue entrando; sin cuenta y no registrado dan el mismo 429, para no delatar cuáles están dados de alta.
    if (lleno && siguiente !== 'contrasena') throw lleno;
    // Spec 031: sin código, la primera vez es `crear` (nunca emite ni manda nada) y quien olvidó su contraseña va a la caja.
    if (this.config.codigoModo === 'ninguno') {
      if (siguiente === 'codigo') return { siguiente: 'crear' };
      return siguiente === 'contrasena' ? { siguiente, recuperacion: 'caja' } : { siguiente };
    }
    if (siguiente !== 'codigo') return { siguiente };
    const r = await this.emitir(celular, 'activar', ip);
    if (r.estado === 'limite') throw this.demasiadosEnvios(r);
    // 'espera': ya hay un código de hace menos de 60 s; no se manda otro.
    return { siguiente, celularEnmascarado: enmascarar(celular), reenviarEnSegundos: r.estado === 'espera' ? r.reintentarEn : REENVIO_SEGUNDOS, venceEnSegundos: VENCE_SEGUNDOS };
  }

  /** Responde igual aunque no haya nada que mandar (celular no registrado, o `activar` con cuenta, o `recuperar` sin ella). */
  async solicitarCodigo(crudo: string, proposito: Proposito, ip: string): Promise<CodigoEnviadoDto> {
    this.exigirConCodigo();
    const celular = this.celularValido(crudo);
    const estado = await this.db.estadoCelular(celular);
    if ((proposito === 'activar' && estado === 'codigo') || (proposito === 'recuperar' && estado === 'contrasena')) {
      const r = await this.emitir(celular, proposito, ip);
      if (r.estado !== 'emitido') throw this.demasiadosEnvios(r);
    }
    return { celularEnmascarado: enmascarar(celular), reenviarEnSegundos: REENVIO_SEGUNDOS, venceEnSegundos: VENCE_SEGUNDOS };
  }

  /** REQ-R3: correcto devuelve una verificación de un solo uso (15 minutos) para crear la contraseña. */
  async verificar(crudo: string, proposito: Proposito, codigo: string): Promise<VerificacionDto> {
    this.exigirConCodigo();
    const celular = this.celularValido(crudo);
    const verificacion = randomBytes(32).toString('base64url');
    const r = await this.db.verificarCodigo(celular, proposito, huellaCodigo(celular, proposito, codigo), sha256(verificacion));
    switch (r.resultado) {
      case 'ok':
        return { verificacion };
      case 'incorrecto':
        throw new ErrorApi(422, 'CODIGO_INCORRECTO', `El código no coincide. Te quedan ${r.intentosRestantes} ${r.intentosRestantes === 1 ? 'intento' : 'intentos'}.`, { detalles: { intentosRestantes: r.intentosRestantes } });
      case 'vencido':
        throw new ErrorApi(422, 'CODIGO_VENCIDO', 'El código venció. Pide uno nuevo.');
      case 'agotado':
        throw new ErrorApi(422, 'CODIGO_AGOTADO', 'Demasiados intentos. Pide un código nuevo.');
      default:
        throw new ErrorApi(422, 'SIN_CODIGO', 'No hay un código vigente. Pide uno nuevo.');
    }
  }

  /** Registra un intento de esa IP (atómico) y, si ya rebasó el tope, responde 429 sin gastar CPU en argon2. */
  private async limitarIp(llave: string, tope: { ventana: number; max: number }): Promise<void> {
    const l = await this.db.limite(llave, tope.ventana, tope.max, true);
    if (!l.permitido) throw this.demasiadosIntentos(l.reintentarEn);
  }

  /** Activar crea la cuenta; recuperar cambia la contraseña y cierra todas las sesiones anteriores. En los dos casos entra con sesión nueva (FX-R2, FX-R4). */
  async crearContrasena(d: CrearContrasenaDto, ip: string, canal: Canal): Promise<SesionConToken> {
    this.exigirConCodigo();
    const celular = this.celularValido(d.celular);
    this.validarContrasena(d.contrasena);
    // Spec 023 (R-2) y 025 (T-5): sin la aceptación del aviso y de los términos vigentes no hay cuenta. Antes de tocar la verificación: no se consume.
    const { aviso, terminos } = d.proposito === 'activar' ? this.documentosParaActivar(d.avisoPrivacidad, d.terminos, ip) : {};
    await this.limitarIp(`contrasena:ip:${redDe(ip)}`, CONTRASENAS_IP);
    // Una verificación inventada o vencida se rechaza sin calcular argon2; `fijarContrasena` la vuelve a comprobar y la consume.
    if (!(await this.db.verificacionVigente(celular, d.proposito, sha256(d.verificacion)))) throw new ErrorApi(422, 'VERIFICACION_INVALIDA', 'La verificación venció. Pide un código nuevo.');
    const token = randomBytes(32).toString('base64url');
    // Spec 021: la casilla del registro. Con la misma regla y bitácora que `PUT /residente/avisos`, en la transacción que crea la cuenta.
    const aceptar = d.aceptaAvisos === true && d.proposito === 'activar' ? this.aceptarAvisos(celular, canal) : undefined;
    const r = await this.db.fijarContrasena(celular, d.proposito, sha256(d.verificacion), await hash(d.contrasena), sha256(token), canal, this.config.residenteSesion, aceptar, aviso, terminos);
    if (r.resultado === 'verificacion_invalida') throw new ErrorApi(422, 'VERIFICACION_INVALIDA', 'La verificación venció. Pide un código nuevo.');
    if (r.resultado === 'cuenta_ya_existe') throw new ErrorApi(409, 'CUENTA_YA_EXISTE', 'Este celular ya tiene cuenta. Entra con tu contraseña.');
    return this.sesionNueva(token, canal);
  }

  /**
   * Spec 031 (`CODIGO_MODO=ninguno`): primera vez sin código. Orden: modo (404) → celular, contraseña, aviso y términos (400/409) → límites (429) →
   * estado del celular (cuenta existente o celular sin titulares, 409/401, sin gastar argon2) → tope de altas de la IP (429) → hash → una transacción con la cuenta, la
   * evidencia del aviso y de los términos (spec 025 T-5, como `acceso/contrasena`), la bitácora `activar_portal` (`sinCodigo`) de cada titular y la casilla de WhatsApp. Nunca cambia una cuenta existente.
   */
  async crearCuenta(d: CrearCuentaDto, ip: string, canal: Canal): Promise<SesionConToken> {
    this.exigirSinCodigo();
    const celular = this.celularValido(d.celular);
    this.validarContrasena(d.contrasena);
    const { aviso, terminos } = this.documentosParaActivar(d.avisoPrivacidad, d.terminos, ip);
    const llaveIp = `crear:ip:${redDe(ip)}`;
    await this.limitarIp(llaveIp, CREAR_IP);
    const llave = `crear:${celular}`;
    const l = await this.db.limite(llave, CREAR_CELULAR.ventana, CREAR_CELULAR.max, true);
    if (!l.permitido) throw new ErrorApi(429, 'DEMASIADOS_INTENTOS', 'Demasiados intentos. Espera unos minutos.', { detalles: { reintentarEnSegundos: l.reintentarEn } });
    const { estado, lleno } = await this.estadoConTope(celular, ip);
    if (lleno) throw lleno;
    if (estado === 'no_registrado') throw SIN_TITULARES();
    if (estado === 'contrasena') throw CUENTA_YA_EXISTE_SIN_CODIGO();
    const alta = await this.apartarIp('altas', ip, ALTAS_IP); // no se libera, aunque la creación falle
    if (alta.lleno) throw alta.lleno;
    const token = randomBytes(32).toString('base64url');
    const porTitular = this.activarPortal(celular, canal, d.aceptaAvisos === true);
    const r = await this.db.crearCuenta(celular, await hash(d.contrasena), sha256(token), canal, this.config.residenteSesion, aviso, terminos, porTitular);
    if (r.resultado === 'no_registrado') throw SIN_TITULARES();
    if (r.resultado === 'cuenta_ya_existe') throw CUENTA_YA_EXISTE_SIN_CODIGO();
    // Solo cuentan los intentos que no lograron crear
    await this.db.liberarLimite(llave);
    await this.db.liberarLimite(llaveIp);
    return this.sesionNueva(token, canal);
  }

  /** Por cada titular que ve la cuenta, ya con su contexto de residente: la bitácora `activar_portal` firmada por la cuenta y, si lo marcó, el consentimiento de WhatsApp. */
  private activarPortal(celular: string, canal: Canal, aceptaAvisos: boolean) {
    const avisos = aceptaAvisos ? this.aceptarAvisos(celular, canal) : undefined;
    return async (m: EntityManager, cuentaId: string, t: TitularResidente): Promise<void> => {
      const residente: SesionResidente = { sesionId: '', tokenSha256: '', cuentaId, celular, canal, titulares: [t], titular: t, avisoAceptado: true, terminosAceptados: true };
      await this.contexto.ejecutarResidente(m, residente, () =>
        this.bitacora.registrar({ entidad: 'titular', entidadId: t.id, privadaId: t.privadaId, empresaId: t.empresaId, cuentaResidenteId: cuentaId, accion: 'activar_portal', despues: { sinCodigo: true } }),
      );
      if (avisos) await avisos(m, cuentaId, t);
    };
  }

  /**
   * Spec 023 y 025 (T-5): al activar, `avisoPrivacidad` y `terminos` son obligatorios (un solo 400 con los que falten) y tienen que ser las
   * versiones vigentes (409, primero el aviso).
   */
  private documentosParaActivar(a: AvisoPrivacidadDto | undefined, t: TerminosCondicionesDto | undefined, ip: string) {
    const campos = [
      !a && { campo: 'avisoPrivacidad', codigo: 'requerido', mensaje: 'Acepta el aviso de privacidad para crear tu cuenta.' },
      !t && { campo: 'terminos', codigo: 'requerido', mensaje: 'Acepta los términos y condiciones para crear tu cuenta.' },
    ].filter((x) => x !== false);
    if (!a || !t) throw new ErrorApi(400, 'VALIDACION', 'Hay datos inválidos en la solicitud.', { campos });
    if (!esAvisoVigente(a)) throw AVISO_DESACTUALIZADO();
    if (!sonTerminosCondicionesVigentes(t)) throw TERMINOS_DESACTUALIZADOS();
    return { aviso: { version: a.version, sha256: a.sha256, ip }, terminos: { version: t.version, sha256: t.sha256, ip } };
  }

  /** Acepta los avisos de un titular como lo haría él desde el Perfil: origen `portal`, autor la cuenta (spec 021). */
  private aceptarAvisos(celular: string, canal: Canal) {
    return (m: EntityManager, cuentaId: string, t: TitularResidente): Promise<void> => {
      const residente: SesionResidente = { sesionId: '', tokenSha256: '', cuentaId, celular, canal, titulares: [t], titular: t, avisoAceptado: true, terminosAceptados: true };
      const autor = { cuentaResidenteId: cuentaId, empresaId: t.empresaId, privadaId: t.privadaId, titularId: t.id };
      return this.contexto.ejecutarResidente(m, residente, async () => void (await this.titulares.avisosWhatsapp(t.id, true, autor)));
    };
  }

  /** REQ-R22: 5 contraseñas incorrectas por celular en 15 minutos bloquean ese celular. Spec 055: por IP, 30 fallos y 120 entradas en total en 15 minutos. */
  async entrar(d: EntrarResidenteDto, ip: string, canal: Canal): Promise<SesionConToken> {
    const celular = this.celularValido(d.celular);
    await this.limitarIp(`entrar-total:ip:${redDe(ip)}`, ENTRADAS_TOTAL_IP);
    const llaveIp = `entrar:ip:${redDe(ip)}`;
    await this.limitarIp(llaveIp, ENTRADAS_IP);
    const cuenta = await this.comprobarContrasena(celular, d.contrasena);
    await this.db.liberarLimite(llaveIp); // solo cuentan los fallos: varias personas en la misma red no se estorban
    const token = randomBytes(32).toString('base64url');
    await this.db.crearSesion(cuenta.id, sha256(token), canal, this.config.residenteSesion);
    return this.sesionNueva(token, canal);
  }

  /**
   * La cuenta del celular si la contraseña es correcta. El intento se registra ANTES de verificar (atómico con peticiones
   * en paralelo: nunca pasan más de 5 por ventana) y se libera si la contraseña era correcta, así que solo los fallos cuentan (REQ-R22).
   */
  private async comprobarContrasena(celular: string, contrasena: string): Promise<{ id: string; hash: string }> {
    const llave = `entrar:${celular}`;
    const l = await this.db.limite(llave, ENTRADAS.ventana, ENTRADAS.max, true);
    if (!l.permitido) throw new ErrorApi(429, 'DEMASIADOS_INTENTOS', 'Demasiados intentos. Espera 15 minutos o recupera tu contraseña.', { detalles: { reintentarEnSegundos: l.reintentarEn } });
    const cuenta = await this.db.buscarCuenta(celular);
    const ok = await verify(cuenta?.hash ?? (await HASH_RELLENO), contrasena).catch(() => false);
    if (!cuenta || !ok) throw CONTRASENA_INCORRECTA();
    await this.db.liberarLimite(llave);
    return cuenta;
  }

  /** La vista de la sesión recién creada; si la cuenta ya no ve ningún titular, la cierra (REQ-R16). */
  private async sesionNueva(token: string, canal: Canal): Promise<SesionConToken> {
    const s = await this.db.resolverSesion(sha256(token), canal, this.config.residenteSesion);
    if (!s || s.titulares.length === 0) {
      await this.db.cerrarSesion(sha256(token));
      throw SIN_TITULARES();
    }
    const avisoAceptado = await this.db.avisoAceptado(s.cuentaId, AVISO_PRIVACIDAD_VIGENTE.version);
    const terminosAceptados = await this.db.terminosAceptados(s.cuentaId, TERMINOS_VIGENTES.version);
    return { token, ...vistaYo(s, { avisoAceptado, terminosAceptados }), requiereElegirTitular: s.titularActivoId === null };
  }

  /** Salir nunca falla: cierra la sesión si existe. */
  async salir(token: string | undefined): Promise<void> {
    if (token) await this.db.cerrarSesion(sha256(token));
  }

  yo(s: SesionResidente): YoDto {
    return vistaYo({ celular: s.celular, titulares: s.titulares, titularActivoId: s.titular?.id ?? null }, s);
  }

  /** Spec 023 (R-4): acepta la versión vigente (idempotente) con la IP de la petición y el canal de la sesión. */
  async aceptarAvisoPrivacidad(s: SesionResidente, a: AvisoPrivacidadDto, ip: string): Promise<YoDto> {
    if (!esAvisoVigente(a)) throw AVISO_DESACTUALIZADO();
    await this.db.aceptarAviso(s.cuentaId, { version: a.version, sha256: a.sha256, ip }, s.canal);
    return this.yo({ ...s, avisoAceptado: true });
  }

  /** Spec 025 (T-5): acepta la versión vigente de los términos y condiciones (idempotente) con la IP de la petición y el canal de la sesión. */
  async aceptarTerminos(s: SesionResidente, t: TerminosCondicionesDto, ip: string): Promise<YoDto> {
    if (!sonTerminosCondicionesVigentes(t)) throw TERMINOS_DESACTUALIZADOS();
    await this.db.aceptarTerminos(s.cuentaId, { version: t.version, sha256: t.sha256, ip }, s.canal);
    return this.yo({ ...s, terminosAceptados: true });
  }

  /** Un titular que la cuenta no ve responde igual que uno inexistente. */
  async elegirTitular(s: SesionResidente, titularId: string): Promise<YoDto> {
    if (!(await this.db.fijarTitular(s.tokenSha256, titularId))) throw NO_ENCONTRADO();
    const actual = await this.db.resolverSesion(s.tokenSha256, s.canal, this.config.residenteSesion);
    if (!actual) throw NO_ENCONTRADO();
    return vistaYo(actual, s);
  }

  /**
   * Spec 031 (todos los modos): cambia la contraseña desde el Perfil con la actual (los mismos 5 intentos en 15 minutos de REQ-R22) y
   * cierra las demás sesiones; la actual sigue abierta. La nueva se valida antes de contar un intento.
   */
  async cambiarContrasena(s: SesionResidente, d: CambiarContrasenaResidenteDto): Promise<void> {
    this.validarContrasena(d.nueva, 'nueva');
    const cuenta = await this.comprobarContrasena(s.celular, d.actual);
    if (!(await this.db.cambiarContrasena(cuenta.id, cuenta.hash, await hash(d.nueva), s.tokenSha256))) {
      throw new ErrorApi(409, 'CONTRASENA_CAMBIADA', 'Tu contraseña cambió mientras la actualizabas. Vuelve a intentarlo.');
    }
  }

  /** REQ-R24: pide la contraseña (cuenta para el límite de REQ-R22) y borra la cuenta de la app; el titular y sus datos siguen en la caja. */
  async eliminarCuenta(s: SesionResidente, contrasena: string): Promise<void> {
    const cuenta = await this.comprobarContrasena(s.celular, contrasena);
    await this.db.eliminarCuenta(cuenta.id);
  }
}
