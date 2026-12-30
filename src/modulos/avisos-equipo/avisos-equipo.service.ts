import { Injectable } from '@nestjs/common';
import { ErrorApi } from '../../comun/error-api';
import { ContextoSolicitud } from '../../db/contexto-solicitud';
import { BitacoraService } from '../bitacora/bitacora.service';
import type { AvisoDto, CrearAvisoDto, MiAvisoDto, MisAvisosDto } from './avisos-equipo.dto';

const NO_ENCONTRADO = () => new ErrorApi(404, 'NO_ENCONTRADO', 'No se encontró lo que buscas.');
const invalido = (campo: string, mensaje: string) => new ErrorApi(400, 'VALIDACION', 'Hay datos inválidos en la solicitud.', { campos: [{ campo, codigo: 'invalido', mensaje }] });

const COLUMNAS = 'a.id, a.titulo, a.texto, u.nombre AS autor, a.roles, a.inicio, a.fin';
const DE = 'FROM avisos_equipo a JOIN usuarios u ON u.id = a.creado_por';
const CON_ESTADO = `${COLUMNAS}, a.retirado_en AS "retiradoEn",
  CASE WHEN a.retirado_en IS NOT NULL THEN 'retirado' WHEN a.fin <= now() THEN 'terminado' WHEN a.inicio > now() THEN 'programado' ELSE 'vigente' END AS estado`;
/** La consulta del sondeo; `avisos_equipo_vigentes` salta lo terminado y lo retirado. Exportada para medirla. */
export const CONSULTA_MIOS = `SELECT ${COLUMNAS},
  EXISTS (SELECT 1 FROM avisos_equipo_vistos v WHERE v.aviso_id = a.id AND v.usuario_id = $3) AS entendido
  ${DE} WHERE a.privada_id = $1 AND a.retirado_en IS NULL AND a.fin > now() AND a.inicio <= now() AND $2 = ANY(a.roles)
  ORDER BY a.inicio, a.id`;

type Fila<T> = Omit<T, 'inicio' | 'fin' | 'retiradoEn'> & { inicio: Date; fin: Date; retiradoEn?: Date | null };

const miAviso = (f: Fila<MiAvisoDto>): MiAvisoDto => ({ id: f.id, titulo: f.titulo, texto: f.texto, autor: f.autor, roles: f.roles, inicio: f.inicio.toISOString(), fin: f.fin.toISOString(), entendido: f.entendido });
const aviso = (f: Fila<AvisoDto>): AvisoDto => ({ id: f.id, titulo: f.titulo, texto: f.texto, autor: f.autor, roles: f.roles, inicio: f.inicio.toISOString(), fin: f.fin.toISOString(), estado: f.estado, retiradoEn: f.retiradoEn?.toISOString() ?? null });

@Injectable()
export class AvisosEquipoService {
  constructor(
    private readonly contexto: ContextoSolicitud,
    private readonly bitacora: BitacoraService,
  ) {}

  private get m() {
    return this.contexto.manager();
  }

  private get privadaId(): string {
    return this.contexto.privadaActiva();
  }

  async mios(): Promise<MisAvisosDto> {
    const s = this.contexto.sesion();
    const filas: Fila<MiAvisoDto>[] = await this.m.query(CONSULTA_MIOS, [this.privadaId, s.rol, s.usuarioId]);
    return { privadaId: this.privadaId, avisos: filas.map(miAviso) };
  }

  async entendido(id: string): Promise<void> {
    const s = this.contexto.sesion();
    const [suyo]: unknown[] = await this.m.query('SELECT 1 FROM avisos_equipo WHERE id = $1 AND privada_id = $2 AND inicio <= now() AND $3 = ANY(roles)', [id, this.privadaId, s.rol]);
    if (!suyo) throw NO_ENCONTRADO();
    await this.m.query('INSERT INTO avisos_equipo_vistos (aviso_id, usuario_id, empresa_id, privada_id) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING', [id, s.usuarioId, s.empresaId, this.privadaId]);
  }

  async listar(): Promise<AvisoDto[]> {
    const filas: Fila<AvisoDto>[] = await this.m.query(`SELECT ${CON_ESTADO} ${DE} WHERE a.privada_id = $1 ORDER BY a.creado_en DESC, a.id LIMIT 100`, [this.privadaId]);
    return filas.map(aviso);
  }

  private async uno(campo: 'id' | 'idempotency_key', valor: string): Promise<AvisoDto | null> {
    const [f]: Fila<AvisoDto>[] = await this.m.query(`SELECT ${CON_ESTADO} ${DE} WHERE a.privada_id = $1 AND a.${campo} = $2`, [this.privadaId, valor]);
    return f ? aviso(f) : null;
  }

  async crear(d: CrearAvisoDto, llave: string | undefined): Promise<AvisoDto> {
    if (!llave || llave.length > 100) throw invalido('Idempotency-Key', 'Falta la cabecera Idempotency-Key (hasta 100 caracteres).');
    // Antes de revisar las fechas: el reintento de un aviso ya publicado lo devuelve aunque ya haya terminado.
    const previo = await this.uno('idempotency_key', llave);
    if (previo) return previo;
    for (const [campo, hora] of [['inicio', d.inicio], ['fin', d.fin]] as const) {
      // Que el día exista: `2027-02-30` tiene la forma pero no es una fecha.
      if (hora && new Date(`${hora}Z`).toISOString().slice(0, 16) !== hora) throw invalido(campo, 'Esa fecha no existe.');
    }
    const s = this.contexto.sesion();
    // La hora de pared se convierte en la base con la zona de la privada; «ahora», con su reloj.
    const [h]: { inicio: Date; fin: Date; pasado: boolean; alReves: boolean }[] = await this.m.query(
      `SELECT x.inicio, x.fin, x.fin <= now() AS pasado, x.fin <= x.inicio AS "alReves" FROM (
         SELECT COALESCE($2::timestamp AT TIME ZONE p.zona_horaria, now()) AS inicio, $3::timestamp AT TIME ZONE p.zona_horaria AS fin FROM privadas p WHERE p.id = $1) x`,
      [this.privadaId, d.inicio ?? null, d.fin],
    );
    if (h.pasado) throw new ErrorApi(422, 'FIN_PASADO', 'La hora en que termina ya pasó.');
    if (h.alReves) throw new ErrorApi(422, 'FIN_ANTES_DE_INICIO', 'Termina antes de empezar. Cambia la fecha o la hora.');
    // Dos envíos a la vez con la misma llave: el segundo espera al primero, no inserta y lee el suyo.
    const [nuevo]: { id: string }[] = await this.m.query(
      `INSERT INTO avisos_equipo (empresa_id, privada_id, creado_por, titulo, texto, roles, inicio, fin, idempotency_key)
       VALUES ($1, $2, $3, $4, $5, $6, COALESCE($7::timestamptz, now()), $8, $9) ON CONFLICT (privada_id, idempotency_key) DO NOTHING RETURNING id`,
      [s.empresaId, this.privadaId, s.usuarioId, d.titulo, d.texto, d.roles, d.inicio ? h.inicio : null, h.fin, llave],
    );
    const creado = (await this.uno('idempotency_key', llave)) as AvisoDto;
    // Sin título ni texto: la bitácora la lee también el supervisor y un aviso puede ser solo para administradores.
    if (nuevo) await this.bitacora.registrar({ entidad: 'aviso_equipo', entidadId: nuevo.id, privadaId: this.privadaId, accion: 'crear', despues: { roles: creado.roles, inicio: creado.inicio, fin: creado.fin } });
    return creado;
  }

  async retirar(id: string): Promise<AvisoDto> {
    const s = this.contexto.sesion();
    // `UPDATE … RETURNING` por TypeORM devuelve [filas, n].
    const [, retirados]: [unknown[], number] = await this.m.query(
      'UPDATE avisos_equipo SET retirado_en = now(), retirado_por = $3, actualizado_en = now(), actualizado_por = $3 WHERE id = $1 AND privada_id = $2 AND retirado_en IS NULL',
      [id, this.privadaId, s.usuarioId],
    );
    const a = await this.uno('id', id);
    if (!a) throw NO_ENCONTRADO();
    if (retirados > 0) await this.bitacora.registrar({ entidad: 'aviso_equipo', entidadId: id, privadaId: this.privadaId, accion: 'retirar', despues: { roles: a.roles, inicio: a.inicio, fin: a.fin, retiradoEn: a.retiradoEn } });
    return a;
  }
}
