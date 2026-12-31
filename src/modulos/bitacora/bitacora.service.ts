import { Injectable } from '@nestjs/common';
import { ContextoSolicitud } from '../../db/contexto-solicitud';
import { Bitacora } from '../../db/entidades';
import type { ConsultaBitacoraDto, PaginaBitacoraDto } from './bitacora.dto';

export interface EventoBitacora {
  entidad: string;
  entidadId: string;
  accion: string;
  antes?: unknown;
  despues?: unknown;
  motivo?: string | null;
  autorizoId?: string | null;
  /** Quien hizo la acción; por omisión, el autor del contexto (`ContextoSolicitud.autor()`; en una autorización, quien la solicitó). */
  usuarioId?: string;
  /** Por omisión, la empresa de la sesión (obligatoria con `cuentaResidenteId`). */
  empresaId?: string;
  /** Nulo en eventos de empresa (usuarios, logo de empresa). */
  privadaId?: string | null;
  /** Autor "residente (app)": la cuenta que hizo la acción. Sin él, el autor es el usuario del panel y `usuario_id` va NULL en el otro caso. */
  cuentaResidenteId?: string;
}

const json = (x: unknown): string | null => (x === undefined ? null : JSON.stringify(x));

/** Quién escribió la entrada: `sistema` (una migración, spec 017 D-5; los recordatorios, 021; la pasarela, 020 F2), `residente` (la app) o `usuario` (el panel). */
export type AutorBitacora = 'usuario' | 'residente' | 'sistema';
export function autorBitacora(b: { cuentaResidenteId: string | null; autorSistema: string | null }): AutorBitacora {
  if (b.autorSistema) return 'sistema';
  return b.cuentaResidenteId ? 'residente' : 'usuario';
}

/** REQ-46. Se escribe explícitamente, dentro de la misma transacción del cambio. */
@Injectable()
export class BitacoraService {
  constructor(private readonly contexto: ContextoSolicitud) {}

  async registrar(e: EventoBitacora): Promise<void> {
    if (e.cuentaResidenteId) {
      // INSERT sin RETURNING: el rol residente no puede leer la bitácora (ni siquiera lo que acaba de escribir).
      await this.contexto.manager().query(
        'INSERT INTO bitacora (empresa_id, privada_id, usuario_id, cuenta_residente_id, entidad, entidad_id, accion, antes, despues, motivo) VALUES ($1, $2, NULL, $3, $4, $5, $6, $7, $8, $9)',
        [e.empresaId, e.privadaId ?? null, e.cuentaResidenteId, e.entidad, e.entidadId, e.accion, json(e.antes), json(e.despues), e.motivo ?? null],
      );
      return;
    }
    // Spec 020 F2: el autor es el usuario del panel o, en el contexto de escritura del sistema (la pasarela), `autor_sistema`.
    const autor = this.contexto.autor();
    const usuarioId = e.usuarioId ?? autor.usuarioId;
    await this.contexto.manager().insert(Bitacora, {
      empresaId: e.empresaId ?? this.contexto.empresaActiva(),
      privadaId: e.privadaId ?? null,
      usuarioId,
      autorSistema: usuarioId === null ? autor.autorSistema : null,
      autorizoId: e.autorizoId ?? null,
      entidad: e.entidad,
      entidadId: e.entidadId,
      accion: e.accion,
      antes: e.antes as object | undefined,
      despues: e.despues as object | undefined,
      motivo: e.motivo ?? null,
    });
  }

  /** Muchos eventos del usuario del panel en pocas sentencias (mover o dar de baja miles de casas, spec 058). */
  async registrarVarios(eventos: readonly Pick<EventoBitacora, 'entidad' | 'entidadId' | 'accion' | 'antes' | 'despues' | 'privadaId'>[]): Promise<void> {
    const { usuarioId } = this.contexto.autor();
    const comun = { empresaId: this.contexto.empresaActiva(), usuarioId };
    for (let i = 0; i < eventos.length; i += 500) await this.contexto.manager().insert(Bitacora, eventos.slice(i, i + 500).map((e) => ({ ...comun, ...e }) as object));
  }

  /** Eventos de la privada activa y de la empresa; RLS limita además a la empresa y a las privadas permitidas. */
  async listar(q: ConsultaBitacoraDto): Promise<PaginaBitacoraDto> {
    const pagina = q.pagina ?? 1;
    const tamano = q.tamano ?? 50;
    const sesion = this.contexto.sesion();
    const qb = this.contexto
      .manager()
      .createQueryBuilder(Bitacora, 'b')
      .where('(b.privadaId = :privada OR b.privadaId IS NULL)', { privada: sesion.privadaActivaId });
    if (q.entidad) qb.andWhere('b.entidad = :entidad', { entidad: q.entidad });
    if (q.entidadId) qb.andWhere('b.entidadId = :entidadId', { entidadId: q.entidadId });
    if (q.desde) qb.andWhere('b.en >= :desde', { desde: q.desde });
    if (q.hasta) qb.andWhere('b.en <= :hasta', { hasta: q.hasta });
    const [filas, total] = await qb
      .orderBy('b.id', 'DESC')
      .skip((pagina - 1) * tamano)
      .take(tamano)
      .getManyAndCount();
    return {
      items: filas.map((b) => ({
        id: b.id,
        en: b.en.toISOString(),
        usuarioId: b.usuarioId,
        autor: autorBitacora(b),
        autorizoId: b.autorizoId,
        privadaId: b.privadaId,
        entidad: b.entidad,
        entidadId: b.entidadId,
        accion: b.accion,
        antes: b.antes,
        despues: b.despues,
        motivo: b.motivo,
      })),
      total,
      pagina,
      tamano,
    };
  }
}
