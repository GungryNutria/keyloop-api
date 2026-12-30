import { Inject, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { Rol } from '../core/matriz';

export interface UsuarioLogin {
  id: string;
  empresaId: string;
  rol: Rol;
  nombre: string;
  hash: string;
  activo: boolean;
  privadas: string[];
}

export interface SesionResuelta {
  sesionId: string;
  usuarioId: string;
  empresaId: string;
  rol: Rol;
  nombre: string;
  privadas: string[];
  privadaActivaId: string | null;
}

interface FilaSesion {
  sesion_id: string;
  usuario_id: string;
  empresa_id: string;
  rol: Rol;
  nombre: string;
  privadas: string[];
  privada_activa_id: string | null;
}

const sesionDe = (f: FilaSesion): SesionResuelta => ({ sesionId: f.sesion_id, usuarioId: f.usuario_id, empresaId: f.empresa_id, rol: f.rol, nombre: f.nombre, privadas: f.privadas, privadaActivaId: f.privada_activa_id });

/**
 * Funciones SECURITY DEFINER de la migración `acceso`: entrar y resolver la sesión antes de tener contexto.
 * Cada una recibe un dato exacto y devuelve solo lo de esa fila.
 */
@Injectable()
export class AccesoDb {
  constructor(@Inject(DataSource) private readonly ds: DataSource) {}

  async buscarUsuario(usuario: string): Promise<UsuarioLogin | null> {
    const [f] = await this.ds.query('SELECT * FROM acceso_buscar_usuario($1)', [usuario]);
    return f ? { id: f.id, empresaId: f.empresa_id, rol: f.rol, nombre: f.nombre, hash: f.hash, activo: f.activo, privadas: f.privadas } : null;
  }

  /** Intentos fallidos desde el último acceso exitoso, en los últimos 15 minutos. */
  async fallidosRecientes(usuario: string): Promise<number> {
    const [f] = await this.ds.query("SELECT * FROM acceso_bloqueo($1, interval '15 minutes')", [usuario]);
    return f?.fallidos ?? 0;
  }

  async registrarIntento(usuario: string, exito: boolean): Promise<void> {
    await this.ds.query('SELECT acceso_registrar_intento($1, $2)', [usuario, exito]);
  }

  async crearSesion(usuarioId: string, tokenSha256: string, privadaId: string | null, vidaHoras: number): Promise<void> {
    await this.ds.query('SELECT acceso_crear_sesion($1, $2, $3, make_interval(hours => $4))', [usuarioId, tokenSha256, privadaId, vidaHoras]);
  }

  async resolverSesion(tokenSha256: string, inactividadHoras: number): Promise<SesionResuelta | null> {
    const [f] = await this.ds.query('SELECT * FROM acceso_resolver_sesion($1, make_interval(hours => $2))', [tokenSha256, inactividadHoras]);
    return f ? sesionDe(f) : null;
  }

  /** Spec 056 (E4): como `resolverSesion`, sin marcar actividad: para lo que la pantalla pregunta sola (`X-Sondeo: 1`). */
  async sondearSesion(tokenSha256: string, inactividadHoras: number): Promise<SesionResuelta | null> {
    const [f] = await this.ds.query('SELECT * FROM acceso_sondear_sesion($1, make_interval(hours => $2))', [tokenSha256, inactividadHoras]);
    return f ? sesionDe(f) : null;
  }

  async fijarPrivada(tokenSha256: string, privadaId: string): Promise<boolean> {
    const [f] = await this.ds.query('SELECT acceso_fijar_privada($1, $2) AS ok', [tokenSha256, privadaId]);
    return f.ok;
  }

  /** Hash de quien tiene esa sesión (para comprobar su contraseña actual). */
  async hashDeSesion(tokenSha256: string, inactividadHoras: number): Promise<string | null> {
    const [f] = await this.ds.query('SELECT acceso_hash_sesion($1, make_interval(hours => $2)) AS hash', [tokenSha256, inactividadHoras]);
    return f?.hash ?? null;
  }

  /** Cambia la contraseña de quien tiene la sesión, cierra sus demás sesiones y deja bitácora; devuelve cuántas cerró (nulo si la sesión no vale). */
  async cambiarContrasena(tokenSha256: string, hash: string, inactividadHoras: number): Promise<number | null> {
    const [f] = await this.ds.query('SELECT acceso_cambiar_contrasena($1, $2, make_interval(hours => $3)) AS cerradas', [tokenSha256, hash, inactividadHoras]);
    return f?.cerradas ?? null;
  }

  async cerrarSesion(tokenSha256: string): Promise<void> {
    await this.ds.query('SELECT acceso_cerrar_sesion($1)', [tokenSha256]);
  }
}
