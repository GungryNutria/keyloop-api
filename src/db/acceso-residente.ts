import { Inject, Injectable } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { cambiarContexto } from './contexto';
import { sha256 } from '../comun/sha256';

export type Proposito = 'activar' | 'recuperar';
/** `app`: Bearer sin vencimiento; `web`: cookie `__Host-keyloop-residente` con vencimiento (spec 020, T-4). */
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

/** Vencimiento de la sesión web en días (la app no vence). */
export interface VidaSesion {
  inactividadDias: number;
  vidaMaximaDias: number;
}

const dias = (n: number) => `${n} days`;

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
   * tampoco queda la cuenta.
   */
  async fijarContrasena(
    celular: string, proposito: Proposito, verificacionSha: string, hash: string, tokenSha: string, canal: Canal, vida: VidaSesion,
    porTitular?: (m: EntityManager, cuentaId: string, t: TitularResidente) => Promise<void>,
  ): Promise<{ resultado: 'ok' | 'verificacion_invalida' | 'cuenta_ya_existe'; cuentaId: string | null }> {
    return this.ds.transaction(async (m) => {
      const [f] = await m.query('SELECT * FROM residente_fijar_contrasena($1, $2, $3, $4, $5, $6, $7::interval)', [celular, proposito, verificacionSha, hash, tokenSha, canal, dias(vida.vidaMaximaDias)]);
      if (f.resultado === 'ok' && porTitular) {
        const [s] = await m.query('SELECT * FROM residente_resolver_sesion($1, $2, $3::interval)', [tokenSha, canal, dias(vida.inactividadDias)]);
        for (const t of (s?.titulares ?? []) as TitularResidente[]) {
          await cambiarContexto(m, { empresaId: t.empresaId, privadas: [t.privadaId], privadaId: t.privadaId, rol: 'residente', titularId: t.id, cuentaId: f.cuenta_id });
          await porTitular(m, f.cuenta_id, t);
        }
      }
      return { resultado: f.resultado, cuentaId: f.cuenta_id };
    });
  }

  async buscarCuenta(celular: string): Promise<{ id: string; hash: string } | null> {
    const [f] = await this.ds.query('SELECT * FROM residente_buscar_cuenta($1)', [celular]);
    return f ? { id: f.id, hash: f.hash } : null;
  }

  async crearSesion(cuentaId: string, tokenSha: string, canal: Canal, vida: VidaSesion): Promise<void> {
    await this.ds.query('SELECT residente_crear_sesion($1, $2, $3, $4::interval)', [cuentaId, tokenSha, canal, dias(vida.vidaMaximaDias)]);
  }

  /** Solo con el canal por el que llegó el token; una sesión web vencida (sin uso o por vida máxima) se borra y da `null`. */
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

  async eliminarCuenta(cuentaId: string): Promise<void> {
    await this.ds.query('SELECT residente_eliminar_cuenta($1)', [cuentaId]);
  }
}
