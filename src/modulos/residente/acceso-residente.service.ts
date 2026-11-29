import { Inject, Injectable } from '@nestjs/common';
import { hash, verify } from '@node-rs/argon2';
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { ErrorApi } from '../../comun/error-api';
import { sha256 } from '../../comun/guards';
import type { SesionResidente } from '../../comun/sesion';
import { normalizarCorreo } from '../../core/contacto';
import { AccesoResidenteDb, huellaCodigo, Proposito, SesionResidenteResuelta, TitularResidente } from '../../db/acceso-residente';
import type { CodigoEnviadoDto, CrearContrasenaDto, EntrarResidenteDto, SesionResidenteDto, SiguientePasoDto, TitularBreveDto, VerificacionDto, YoDto } from './acceso-residente.dto';
import { ENVIADOR_CODIGO, EnviadorCodigo, enmascarar } from './codigo';

const REENVIO_SEGUNDOS = 60;
const VENCE_SEGUNDOS = 600;
const CONSULTAS = { ventana: 15 * 60, max: 30 }; // REQ-R20, por IP
const ENTRADAS = { ventana: 15 * 60, max: 5 }; // REQ-R22, por correo
/** Argon2 corre en rutas públicas: además del límite por correo, uno por IP antes de hashear. */
const ENTRADAS_IP = { ventana: 15 * 60, max: 30 };
const CONTRASENAS_IP = { ventana: 15 * 60, max: 20 };
/** Hash de relleno: el tiempo de una contraseña incorrecta no delata si el correo tiene cuenta. */
const HASH_RELLENO = hash('relleno-sin-uso');

const NO_ENCONTRADO = () => new ErrorApi(404, 'NO_ENCONTRADO', 'No se encontró lo que buscas.');
const SIN_TITULARES = () => new ErrorApi(401, 'SIN_TITULARES', 'Este correo no está registrado. Acércate a la caja para darlo de alta.');
const CONTRASENA_INCORRECTA = () => new ErrorApi(401, 'CONTRASENA_INCORRECTA', 'La contraseña no es correcta.');

const aBreve = (t: TitularResidente): TitularBreveDto => ({ id: t.id, nombre: t.nombre, privada: { id: t.privadaId, nombre: t.privadaNombre }, unidad: t.unidad });
const vistaYo = (s: Pick<SesionResidenteResuelta, 'correo' | 'titulares' | 'titularActivoId'>): YoDto => ({ correo: s.correo, titulares: s.titulares.map(aBreve), titularActivoId: s.titularActivoId });

/** Acceso de residente (spec 002): correo, códigos, contraseña, sesión por token opaco y titular elegido. */
@Injectable()
export class AccesoResidenteService {
  constructor(
    private readonly db: AccesoResidenteDb,
    @Inject(ENVIADOR_CODIGO) private readonly enviar: EnviadorCodigo,
  ) {}

  /** REQ-R4: recorta, pasa a minúsculas y valida (P-OPC-8). */
  private correoValido(crudo: string): string {
    const correo = normalizarCorreo(crudo);
    if (!correo) throw new ErrorApi(400, 'VALIDACION', 'Hay datos inválidos en la solicitud.', { campos: [{ campo: 'correo', codigo: 'invalido', mensaje: 'El correo no tiene un formato válido.' }] });
    return correo;
  }

  /** REQ-R21. */
  private validarContrasena(c: string): void {
    const campos = [
      c.length < 8 && { campo: 'contrasena', codigo: 'corta', mensaje: 'Usa 8 caracteres o más.' },
      c.length > 128 && { campo: 'contrasena', codigo: 'larga', mensaje: 'Usa 128 caracteres o menos.' },
      !/\d/.test(c) && { campo: 'contrasena', codigo: 'sin_numero', mensaje: 'Agrega al menos un número.' },
    ].filter((x) => x !== false);
    if (campos.length > 0) throw new ErrorApi(400, 'VALIDACION', 'Hay datos inválidos en la solicitud.', { campos });
  }

  /** Genera, guarda (solo su huella) y manda un código nuevo. REQ-R18, REQ-R19. */
  private async emitir(correo: string, proposito: Proposito, ip: string) {
    const codigo = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const r = await this.db.emitirCodigo(randomUUID(), correo, proposito, huellaCodigo(correo, proposito, codigo), ip);
    if (r.estado === 'emitido') await this.enviar(correo, proposito, codigo);
    return r;
  }

  private demasiadosEnvios(r: { estado: string; reintentarEn: number }): ErrorApi {
    const minutos = Math.ceil(r.reintentarEn / 60);
    const mensaje = r.estado === 'espera' ? `Espera ${r.reintentarEn} segundos para pedir otro código.` : `Pediste muchos códigos. Intenta de nuevo en ${minutos} ${minutos === 1 ? 'minuto' : 'minutos'}.`;
    return new ErrorApi(429, 'DEMASIADOS_ENVIOS', mensaje, { detalles: { reintentarEnSegundos: r.reintentarEn } });
  }

  /** REQ-R2 (FX-R1): a dónde sigue el residente; con `codigo` ya se mandó el de activar. */
  async consultarCorreo(crudo: string, ip: string): Promise<SiguientePasoDto> {
    const correo = this.correoValido(crudo);
    const l = await this.db.limite(`consulta:ip:${ip}`, CONSULTAS.ventana, CONSULTAS.max, true);
    if (!l.permitido) throw new ErrorApi(429, 'DEMASIADOS_INTENTOS', 'Demasiados intentos. Espera unos minutos.', { detalles: { reintentarEnSegundos: l.reintentarEn } });
    const siguiente = await this.db.estadoCorreo(correo);
    if (siguiente !== 'codigo') return { siguiente };
    const r = await this.emitir(correo, 'activar', ip);
    if (r.estado === 'limite') throw this.demasiadosEnvios(r);
    // 'espera': ya hay un código de hace menos de 60 s; no se manda otro.
    return { siguiente, correoEnmascarado: enmascarar(correo), reenviarEnSegundos: r.estado === 'espera' ? r.reintentarEn : REENVIO_SEGUNDOS, venceEnSegundos: VENCE_SEGUNDOS };
  }

  /** Responde igual aunque no haya nada que mandar (correo no registrado, o `activar` con cuenta, o `recuperar` sin ella). */
  async solicitarCodigo(crudo: string, proposito: Proposito, ip: string): Promise<CodigoEnviadoDto> {
    const correo = this.correoValido(crudo);
    const estado = await this.db.estadoCorreo(correo);
    if ((proposito === 'activar' && estado === 'codigo') || (proposito === 'recuperar' && estado === 'contrasena')) {
      const r = await this.emitir(correo, proposito, ip);
      if (r.estado !== 'emitido') throw this.demasiadosEnvios(r);
    }
    return { correoEnmascarado: enmascarar(correo), reenviarEnSegundos: REENVIO_SEGUNDOS, venceEnSegundos: VENCE_SEGUNDOS };
  }

  /** REQ-R3: correcto devuelve una verificación de un solo uso (15 minutos) para crear la contraseña. */
  async verificar(crudo: string, proposito: Proposito, codigo: string): Promise<VerificacionDto> {
    const correo = this.correoValido(crudo);
    const verificacion = randomBytes(32).toString('base64url');
    const r = await this.db.verificarCodigo(correo, proposito, huellaCodigo(correo, proposito, codigo), sha256(verificacion));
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
    if (!l.permitido) throw new ErrorApi(429, 'DEMASIADOS_INTENTOS', 'Demasiados intentos. Espera unos minutos.', { detalles: { reintentarEnSegundos: l.reintentarEn } });
  }

  /** Activar crea la cuenta; recuperar cambia la contraseña y cierra todas las sesiones anteriores. En los dos casos entra con sesión nueva (FX-R2, FX-R4). */
  async crearContrasena(d: CrearContrasenaDto, ip: string): Promise<SesionResidenteDto> {
    const correo = this.correoValido(d.correo);
    this.validarContrasena(d.contrasena);
    await this.limitarIp(`contrasena:ip:${ip}`, CONTRASENAS_IP);
    // Una verificación inventada o vencida se rechaza sin calcular argon2; `fijarContrasena` la vuelve a comprobar y la consume.
    if (!(await this.db.verificacionVigente(correo, d.proposito, sha256(d.verificacion)))) throw new ErrorApi(422, 'VERIFICACION_INVALIDA', 'La verificación venció. Pide un código nuevo.');
    const token = randomBytes(32).toString('base64url');
    const r = await this.db.fijarContrasena(correo, d.proposito, sha256(d.verificacion), await hash(d.contrasena), sha256(token));
    if (r.resultado === 'verificacion_invalida') throw new ErrorApi(422, 'VERIFICACION_INVALIDA', 'La verificación venció. Pide un código nuevo.');
    if (r.resultado === 'cuenta_ya_existe') throw new ErrorApi(409, 'CUENTA_YA_EXISTE', 'Este correo ya tiene cuenta. Entra con tu contraseña.');
    return this.sesionNueva(token);
  }

  /** REQ-R22: 5 contraseñas incorrectas por correo en 15 minutos bloquean ese correo. */
  async entrar(d: EntrarResidenteDto, ip: string): Promise<SesionResidenteDto> {
    const correo = this.correoValido(d.correo);
    await this.limitarIp(`entrar:ip:${ip}`, ENTRADAS_IP);
    const cuenta = await this.comprobarContrasena(correo, d.contrasena);
    const token = randomBytes(32).toString('base64url');
    await this.db.crearSesion(cuenta.id, sha256(token));
    return this.sesionNueva(token);
  }

  /**
   * La cuenta del correo si la contraseña es correcta. El intento se registra ANTES de verificar (atómico con peticiones
   * en paralelo: nunca pasan más de 5 por ventana) y se libera si la contraseña era correcta, así que solo los fallos cuentan (REQ-R22).
   */
  private async comprobarContrasena(correo: string, contrasena: string): Promise<{ id: string; hash: string }> {
    const llave = `entrar:${correo}`;
    const l = await this.db.limite(llave, ENTRADAS.ventana, ENTRADAS.max, true);
    if (!l.permitido) throw new ErrorApi(429, 'DEMASIADOS_INTENTOS', 'Demasiados intentos. Espera 15 minutos o recupera tu contraseña.', { detalles: { reintentarEnSegundos: l.reintentarEn } });
    const cuenta = await this.db.buscarCuenta(correo);
    const ok = await verify(cuenta?.hash ?? (await HASH_RELLENO), contrasena).catch(() => false);
    if (!cuenta || !ok) throw CONTRASENA_INCORRECTA();
    await this.db.liberarLimite(llave);
    return cuenta;
  }

  /** La vista de la sesión recién creada; si la cuenta ya no ve ningún titular, la cierra (REQ-R16). */
  private async sesionNueva(token: string): Promise<SesionResidenteDto> {
    const s = await this.db.resolverSesion(sha256(token));
    if (!s || s.titulares.length === 0) {
      await this.db.cerrarSesion(sha256(token));
      throw SIN_TITULARES();
    }
    return { token, ...vistaYo(s), requiereElegirTitular: s.titularActivoId === null };
  }

  /** Salir nunca falla: cierra la sesión si existe. */
  async salir(token: string | undefined): Promise<void> {
    if (token) await this.db.cerrarSesion(sha256(token));
  }

  yo(s: SesionResidente): YoDto {
    return vistaYo({ correo: s.correo, titulares: s.titulares, titularActivoId: s.titular?.id ?? null });
  }

  /** Un titular que la cuenta no ve responde igual que uno inexistente. */
  async elegirTitular(s: SesionResidente, titularId: string): Promise<YoDto> {
    if (!(await this.db.fijarTitular(s.tokenSha256, titularId))) throw NO_ENCONTRADO();
    const actual = await this.db.resolverSesion(s.tokenSha256);
    if (!actual) throw NO_ENCONTRADO();
    return vistaYo(actual);
  }

  /** REQ-R24: pide la contraseña (cuenta para el límite de REQ-R22) y borra la cuenta de la app; el titular y sus datos siguen en la caja. */
  async eliminarCuenta(s: SesionResidente, contrasena: string): Promise<void> {
    const cuenta = await this.comprobarContrasena(s.correo, contrasena);
    await this.db.eliminarCuenta(cuenta.id);
  }
}
