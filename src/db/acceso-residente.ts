import { Inject, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { sha256 } from '../comun/sha256';

export type Proposito = 'activar' | 'recuperar';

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
  correo: string;
  titulares: TitularResidente[];
  titularActivoId: string | null;
}

export interface Limite {
  permitido: boolean;
  reintentarEn: number;
}

/** Lo que se guarda del código: nunca el código en claro. El correo y el propósito hacen de sal. */
export const huellaCodigo = (correo: string, proposito: Proposito, codigo: string): string => sha256(`${correo}:${proposito}:${codigo}`);

/**
 * Funciones SECURITY DEFINER `residente_*` de la migración `residentes`: la app no tiene grants sobre las tablas de
 * cuentas, sesiones, códigos y límites, solo sobre estas funciones. Antes de tener contexto, como `AccesoDb`.
 */
@Injectable()
export class AccesoResidenteDb {
  constructor(@Inject(DataSource) private readonly ds: DataSource) {}

  async estadoCorreo(correo: string): Promise<'contrasena' | 'codigo' | 'no_registrado'> {
    const [f] = await this.ds.query('SELECT residente_estado_correo($1) AS estado', [correo]);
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
  async verificacionVigente(correo: string, proposito: Proposito, verificacionSha: string): Promise<boolean> {
    const [f] = await this.ds.query('SELECT residente_verificacion_vigente($1, $2, $3) AS ok', [correo, proposito, verificacionSha]);
    return f.ok;
  }

  async emitirCodigo(id: string, correo: string, proposito: Proposito, codigoSha: string, ip: string | null): Promise<{ estado: 'emitido' | 'espera' | 'limite'; reintentarEn: number }> {
    const [f] = await this.ds.query('SELECT * FROM residente_emitir_codigo($1, $2, $3, $4, $5)', [id, correo, proposito, codigoSha, ip]);
    return { estado: f.estado, reintentarEn: f.reintentar_en };
  }

  async verificarCodigo(correo: string, proposito: Proposito, codigoSha: string, verificacionSha: string): Promise<{ resultado: 'ok' | 'incorrecto' | 'vencido' | 'agotado' | 'sin_codigo'; intentosRestantes: number }> {
    const [f] = await this.ds.query('SELECT * FROM residente_verificar_codigo($1, $2, $3, $4)', [correo, proposito, codigoSha, verificacionSha]);
    return { resultado: f.resultado, intentosRestantes: f.intentos_restantes };
  }

  async fijarContrasena(correo: string, proposito: Proposito, verificacionSha: string, hash: string, tokenSha: string): Promise<{ resultado: 'ok' | 'verificacion_invalida' | 'cuenta_ya_existe'; cuentaId: string | null }> {
    const [f] = await this.ds.query('SELECT * FROM residente_fijar_contrasena($1, $2, $3, $4, $5)', [correo, proposito, verificacionSha, hash, tokenSha]);
    return { resultado: f.resultado, cuentaId: f.cuenta_id };
  }

  async buscarCuenta(correo: string): Promise<{ id: string; hash: string } | null> {
    const [f] = await this.ds.query('SELECT * FROM residente_buscar_cuenta($1)', [correo]);
    return f ? { id: f.id, hash: f.hash } : null;
  }

  async crearSesion(cuentaId: string, tokenSha: string): Promise<void> {
    await this.ds.query('SELECT residente_crear_sesion($1, $2)', [cuentaId, tokenSha]);
  }

  async resolverSesion(tokenSha: string): Promise<SesionResidenteResuelta | null> {
    const [f] = await this.ds.query('SELECT * FROM residente_resolver_sesion($1)', [tokenSha]);
    return f ? { sesionId: f.sesion_id, cuentaId: f.cuenta_id, correo: f.correo, titulares: f.titulares, titularActivoId: f.titular_activo_id } : null;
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
