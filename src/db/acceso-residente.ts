import { Inject, Injectable } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { cambiarContexto } from './contexto';
import { sha256 } from '../comun/sha256';

export type Proposito = 'activar' | 'recuperar';
/** `app`: Bearer; `web`: cookie `__Host-keyloop-residente` (spec 020, T-4). Las dos vencen igual (spec 055). */
export type Canal = 'app' | 'web';

export interface TitularResidente {
  id: string;
  empresaId: string;
  privadaId: string;
  privadaNombre: string;
  /** Clave de la unidad (`UNO-B-204`). */
  unidad: string | null;
  nombre: string;
}

export interface SesionResidenteResuelta {
  sesionId: string;
  cuentaId: string;
  /** Los 10 dígitos con los que entra la cuenta (spec 020). */
  celular: string;
  titulares: TitularResidente[];
  titularActivoId: string | null;
}

export interface Limite {
  permitido: boolean;
  reintentarEn: number;
}

/** Lo que se guarda del código: nunca el código en claro. El celular y el propósito hacen de sal. */
export const huellaCodigo = (celular: string, proposito: Proposito, codigo: string): string => sha256(`${celular}:${proposito}:${codigo}`);

/** Vencimiento de la sesión del residente en días, igual en la web y en la app (spec 055). */
export interface VidaSesion {
  inactividadDias: number;
  vidaMaximaDias: number;
}

const dias = (n: number) => `${n} days`;

/** Lo que el residente aceptó del aviso de privacidad (spec 023) o de los términos y condiciones (spec 025, T-5), con la IP de la petición (`@Ip()`). */
export interface AceptacionAviso {
  version: string;
  sha256: string;
  ip: string;
}

/**
 * Funciones SECURITY DEFINER `residente_*` de la migración `residentes`: la app no tiene grants sobre las tablas de
 * cuentas, sesiones, códigos y límites, solo sobre estas funciones. Antes de tener contexto, como `AccesoDb`.
 */
@Injectable()
export class AccesoResidenteDb {
  constructor(@Inject(DataSource) private readonly ds: DataSource) {}

  async estadoCelular(celular: string): Promise<'contrasena' | 'codigo' | 'no_registrado'> {
    const [f] = await this.ds.query('SELECT residente_estado_celular($1) AS estado', [celular]);
    return f.estado;
  }

  /** Cuenta los intentos de la ventana y, si `registrar` y no se pasó, anota uno nuevo (atómico por llave). */
  async limite(llave: string, ventanaSegundos: number, max: number, registrar: boolean): Promise<Limite> {
    const [f] = await this.ds.query('SELECT * FROM residente_limite($1, make_interval(secs => $2), $3, $4)', [llave, ventanaSegundos, max, registrar]);
    return { permitido: f.permitido, reintentarEn: f.reintentar_en };
  }

  /** Quita el intento más reciente de la llave (el que la propia petición acaba de registrar). */
  async liberarLimite(llave: string): Promise<void> {
    await this.ds.query('SELECT residente_limite_liberar($1)', [llave]);
  }

  /** ¿Sirve esa verificación (vigente y sin usar)? No la consume. */
  async verificacionVigente(celular: string, proposito: Proposito, verificacionSha: string): Promise<boolean> {
    const [f] = await this.ds.query('SELECT residente_verificacion_vigente($1, $2, $3) AS ok', [celular, proposito, verificacionSha]);
    return f.ok;
  }

  async emitirCodigo(id: string, celular: string, proposito: Proposito, codigoSha: string, ip: string | null): Promise<{ estado: 'emitido' | 'espera' | 'limite'; reintentarEn: number }> {
    const [f] = await this.ds.query('SELECT * FROM residente_emitir_codigo($1, $2, $3, $4, $5)', [id, celular, proposito, codigoSha, ip]);
    return { estado: f.estado, reintentarEn: f.reintentar_en };
  }

  async verificarCodigo(celular: string, proposito: Proposito, codigoSha: string, verificacionSha: string): Promise<{ resultado: 'ok' | 'incorrecto' | 'vencido' | 'agotado' | 'sin_codigo'; intentosRestantes: number }> {
    const [f] = await this.ds.query('SELECT * FROM residente_verificar_codigo($1, $2, $3, $4)', [celular, proposito, codigoSha, verificacionSha]);
    return { resultado: f.resultado, intentosRestantes: f.intentos_restantes };
  }

  /**
   * Crea la cuenta o cambia su contraseña y abre la sesión. Con `porTitular` (spec 021: aceptar avisos al activar), en la MISMA transacción
   * corre `porTitular` una vez por cada titular que ve la cuenta, con el contexto de RLS del rol `residente` de ese titular: si falla,
   * tampoco queda la cuenta. Con `aviso` (spec 023, al activar), la evidencia de la aceptación del aviso de privacidad entra en
   * esa misma transacción, antes de `porTitular`: si no se puede guardar, no queda la cuenta. Igual con `terminos` (spec 025, T-5).
   */
  async fijarContrasena(
    celular: string, proposito: Proposito, verificacionSha: string, hash: string, tokenSha: string, canal: Canal, vida: VidaSesion,
    porTitular?: (m: EntityManager, cuentaId: string, t: TitularResidente) => Promise<void>,
    aviso?: AceptacionAviso,
    terminos?: AceptacionAviso,
  ): Promise<{ resultado: 'ok' | 'verificacion_invalida' | 'cuenta_ya_existe'; cuentaId: string | null }> {
    return this.ds.transaction(async (m) => {
      const [f] = await m.query('SELECT * FROM residente_fijar_contrasena($1, $2, $3, $4, $5, $6, $7::interval)', [celular, proposito, verificacionSha, hash, tokenSha, canal, dias(vida.vidaMaximaDias)]);
      if (f.resultado === 'ok') await completarAlta(m, f.cuenta_id, tokenSha, canal, vida, porTitular, aviso, terminos);
      return { resultado: f.resultado, cuentaId: f.cuenta_id };
    });
  }

  /**
   * Spec 031 (`CODIGO_MODO=ninguno`): crea la cuenta de un celular que no la tiene, sin verificación, y abre la sesión. En la MISMA
   * transacción van la cuenta, la evidencia del aviso de privacidad (`aviso`, obligatoria), la de los términos y condiciones
   * (`terminos`, obligatoria, spec 025 T-5: la misma que guarda `fijarContrasena`) y lo que haga `porTitular` por cada titular
   * que ve la cuenta (bitácora `activar_portal`, consentimiento de WhatsApp): si cualquiera falla, no queda la cuenta. La función SQL
   * no actualiza nunca una cuenta existente (`cuenta_ya_existe`).
   */
  async crearCuenta(
    celular: string, hash: string, tokenSha: string, canal: Canal, vida: VidaSesion, aviso: AceptacionAviso, terminos: AceptacionAviso,
    porTitular: (m: EntityManager, cuentaId: string, t: TitularResidente) => Promise<void>,
  ): Promise<{ resultado: 'ok' | 'no_registrado' | 'cuenta_ya_existe'; cuentaId: string | null }> {
    return this.ds.transaction(async (m) => {
      const [f] = await m.query('SELECT * FROM residente_crear_cuenta($1, $2, $3, $4, $5::interval)', [celular, hash, tokenSha, canal, dias(vida.vidaMaximaDias)]);
      if (f.resultado === 'ok') await completarAlta(m, f.cuenta_id, tokenSha, canal, vida, porTitular, aviso, terminos);
      return { resultado: f.resultado, cuentaId: f.cuenta_id };
    });
  }

  /** Spec 031: cambia el hash solo si sigue siendo `hashActual` (el que se comprobó) y cierra las demás sesiones; `false` si ya no coincidía. */
  async cambiarContrasena(cuentaId: string, hashActual: string, hashNuevo: string, tokenSha: string): Promise<boolean> {
    const [f] = await this.ds.query('SELECT residente_cambiar_contrasena($1, $2, $3, $4) AS ok', [cuentaId, hashActual, hashNuevo, tokenSha]);
    return f.ok;
  }

  async buscarCuenta(celular: string): Promise<{ id: string; hash: string } | null> {
    const [f] = await this.ds.query('SELECT * FROM residente_buscar_cuenta($1)', [celular]);
    return f ? { id: f.id, hash: f.hash } : null;
  }

  async crearSesion(cuentaId: string, tokenSha: string, canal: Canal, vida: VidaSesion): Promise<void> {
    await this.ds.query('SELECT residente_crear_sesion($1, $2, $3, $4::interval)', [cuentaId, tokenSha, canal, dias(vida.vidaMaximaDias)]);
  }

  /** Solo con el canal por el que llegó el token; una sesión vencida (sin uso o por vida máxima) se borra y da `null`. */
  async resolverSesion(tokenSha: string, canal: Canal, vida: VidaSesion): Promise<SesionResidenteResuelta | null> {
    const [f] = await this.ds.query('SELECT * FROM residente_resolver_sesion($1, $2, $3::interval)', [tokenSha, canal, dias(vida.inactividadDias)]);
    return f ? { sesionId: f.sesion_id, cuentaId: f.cuenta_id, celular: f.celular, titulares: f.titulares, titularActivoId: f.titular_activo_id } : null;
  }

  async fijarTitular(tokenSha: string, titularId: string): Promise<boolean> {
    const [f] = await this.ds.query('SELECT residente_fijar_titular($1, $2) AS ok', [tokenSha, titularId]);
    return f.ok;
  }

  async cerrarSesion(tokenSha: string): Promise<void> {
    await this.ds.query('SELECT residente_cerrar_sesion($1)', [tokenSha]);
  }

  /** Spec 023: la reaceptación (idempotente por cuenta y versión). */
  async aceptarAviso(cuentaId: string, aviso: AceptacionAviso, canal: Canal): Promise<void> {
    await aceptarAviso(this.ds.manager, cuentaId, aviso, canal, 'reaceptacion');
  }

  /** Spec 023 (compuerta de `ResidenteGuard`): ¿la cuenta ya aceptó esa versión? */
  async avisoAceptado(cuentaId: string, version: string): Promise<boolean> {
    const [f] = await this.ds.query('SELECT residente_aviso_aceptado($1, $2) AS ok', [cuentaId, version]);
    return f.ok;
  }

  /** Spec 025 (T-5): la reaceptación de los términos y condiciones (idempotente por cuenta y versión). */
  async aceptarTerminos(cuentaId: string, terminos: AceptacionAviso, canal: Canal): Promise<void> {
    await aceptarTerminos(this.ds.manager, cuentaId, terminos, canal, 'reaceptacion');
  }

  /** Spec 025 (T-5, compuerta `ACEPTAR_TERMINOS` de `ResidenteGuard`): ¿la cuenta ya aceptó esa versión de los términos? */
  async terminosAceptados(cuentaId: string, version: string): Promise<boolean> {
    const [f] = await this.ds.query('SELECT residente_terminos_aceptado($1, $2) AS ok', [cuentaId, version]);
    return f.ok;
  }

  /** Spec 023 y 025 (compuertas de `ResidenteGuard`): las dos aceptaciones en una sola consulta (una ida a la base por petición). */
  async documentosAceptados(cuentaId: string, versionAviso: string, versionTerminos: string): Promise<{ avisoAceptado: boolean; terminosAceptados: boolean }> {
    const [f] = await this.ds.query('SELECT residente_aviso_aceptado($1, $2) AS a, residente_terminos_aceptado($1, $3) AS t', [cuentaId, versionAviso, versionTerminos]);
    return { avisoAceptado: f.a, terminosAceptados: f.t };
  }

  async eliminarCuenta(cuentaId: string): Promise<void> {
    await this.ds.query('SELECT residente_eliminar_cuenta($1)', [cuentaId]);
  }
}

function aceptarAviso(m: EntityManager, cuentaId: string, a: AceptacionAviso, canal: Canal, momento: 'registro' | 'reaceptacion'): Promise<unknown> {
  return m.query('SELECT residente_aceptar_aviso($1, $2, $3, $4, $5, $6)', [cuentaId, a.version, a.sha256, a.ip, canal, momento]);
}

function aceptarTerminos(m: EntityManager, cuentaId: string, a: AceptacionAviso, canal: Canal, momento: 'registro' | 'reaceptacion'): Promise<unknown> {
  return m.query('SELECT residente_aceptar_terminos($1, $2, $3, $4, $5, $6)', [cuentaId, a.version, a.sha256, a.ip, canal, momento]);
}

/**
 * Lo que sigue a crear una cuenta, en la transacción que la creó: la evidencia del aviso (spec 023), la de los términos y condiciones (spec 025, T-5) y, por cada titular que ve la cuenta
 * y con su contexto de RLS de residente, `porTitular` (spec 021 y 031). Es el mismo orden de siempre en `fijarContrasena`.
 */
async function completarAlta(
  m: EntityManager, cuentaId: string, tokenSha: string, canal: Canal, vida: VidaSesion,
  porTitular: ((m: EntityManager, cuentaId: string, t: TitularResidente) => Promise<void>) | undefined, aviso: AceptacionAviso | undefined,
  terminos: AceptacionAviso | undefined,
): Promise<void> {
  if (aviso) await aceptarAviso(m, cuentaId, aviso, canal, 'registro');
  if (terminos) await aceptarTerminos(m, cuentaId, terminos, canal, 'registro');
  if (porTitular) {
    const [s] = await m.query('SELECT * FROM residente_resolver_sesion($1, $2, $3::interval)', [tokenSha, canal, dias(vida.inactividadDias)]);
    for (const t of (s?.titulares ?? []) as TitularResidente[]) {
      await cambiarContexto(m, { empresaId: t.empresaId, privadas: [t.privadaId], privadaId: t.privadaId, rol: 'residente', titularId: t.id, cuentaId });
      await porTitular(m, cuentaId, t);
    }
  }
}

/** Spec 031: la caja restablece el portal de un celular (borra su cuenta y cierra sus sesiones), en la transacción de la petición. */
export async function restablecerCuenta(m: EntityManager, celular: string): Promise<{ resultado: 'ok' | 'sin_cuenta'; cuentaId: string | null; sesiones: number }> {
  const [f] = await m.query('SELECT * FROM residente_restablecer($1)', [celular]);
  return { resultado: f.resultado, cuentaId: f.cuenta_id, sesiones: f.sesiones };
}

/**
 * SCRUM-84: los candados `cuenta:` de esos celulares, siempre en el orden de su hash. Van antes de bloquear cualquier fila: el alta del portal
 * toma `cuenta:` y luego al titular, y al revés habría interbloqueo.
 */
export async function bloquearCuentas(m: EntityManager, celulares: readonly (string | null)[]): Promise<void> {
  const llaves = celulares.filter((c): c is string => c !== null).map((c) => `cuenta:${c}`);
  if (llaves.length === 0) return;
  await m.query('SELECT pg_advisory_xact_lock(h) FROM (SELECT DISTINCT hashtext(x)::bigint AS h FROM unnest($1::text[]) x ORDER BY h OFFSET 0) q', [llaves]);
}

export type CambioPortal = 'movida' | 'separada' | 'ya_tenia' | 'sin_cuenta' | 'retirada';

/** SCRUM-84: la cuenta del portal sigue al número. Quien llama ya guardó al titular y tiene `bloquearCuentas` de los dos celulares. */
export async function cambiarCelularPortal(
  m: EntityManager, titularId: string, anterior: string | null, nuevo: string | null, conservar: boolean,
): Promise<{ resultado: CambioPortal; cuentaId: string | null; cuentaAnteriorId: string | null; sesiones: number }> {
  const [f] = await m.query('SELECT * FROM residente_cambiar_celular($1, $2, $3, $4)', [titularId, anterior, nuevo, conservar]);
  return { resultado: f.resultado, cuentaId: f.cuenta_id, cuentaAnteriorId: f.cuenta_anterior_id, sesiones: f.sesiones };
}

/** La cuenta del portal a la que está ligado el titular (SCRUM-84): con qué celular entra y desde cuándo, o `null`. */
export async function cuentaDeTitular(m: EntityManager, titularId: string): Promise<{ celular: string; activadoEn: string } | null> {
  const [f] = await m.query('SELECT * FROM residente_cuenta_titular($1)', [titularId]);
  return f ? { celular: f.celular, activadoEn: (f.creada_en as Date).toISOString() } : null;
}
