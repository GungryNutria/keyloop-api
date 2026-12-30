import { Injectable } from '@nestjs/common';
import { ContextoSolicitud } from '../../db/contexto-solicitud';
import { Tag, Ticket, Titular, Usuario, Vehiculo } from '../../db/entidades';
import { In } from 'typeorm';
import { ErrorApi } from '../../comun/error-api';
import { autorBitacora } from '../bitacora/bitacora.service';
import { ContextoFrase, frase, tipoDeEntidad, TipoMovimiento } from './historial.frases';
import type { ConsultaHistorialDto, HistorialTitularDto, MovimientoDto } from './titulares.dto';

interface Fila {
  id: number;
  en: Date;
  entidad: string;
  entidad_id: string;
  accion: string;
  antes: unknown;
  despues: unknown;
  motivo: string | null;
  usuario_id: string | null;
  cuenta_residente_id: string | null;
  autor_sistema: string | null;
  autorizo_id: string | null;
}

/** REQ-47 y REQ-48: lo que la bitácora tiene de un titular, de sus vehículos, sus TAGs (también los cancelados), sus tickets y sus documentos. */
@Injectable()
export class HistorialService {
  constructor(private readonly contexto: ContextoSolicitud) {}

  private get m() {
    return this.contexto.manager();
  }

  async listar(titularId: string, q: ConsultaHistorialDto): Promise<HistorialTitularDto> {
    const privadaId = this.contexto.sesion().privadaActivaId as string;
    if (!(await this.m.existsBy(Titular, { id: titularId, privadaId }))) throw new ErrorApi(404, 'NO_ENCONTRADO', 'No se encontró lo que buscas.');
    const [vehiculos, tags, tickets, delAlta] = await Promise.all([
      this.m.find(Vehiculo, { where: { titularId }, select: { id: true, marcaModelo: true, placas: true } }),
      this.m.find(Tag, { where: { titularId }, select: { id: true, numero: true } }),
      this.m.find(Ticket, { where: { titularId }, select: { id: true, folio: true } }),
      // Spec 050: lo que se subió o firmó en su alta, antes de que existiera, se anotó con `altaId` (también lo que se reemplazó ahí mismo); lo impreso y
      // los códigos del celular, a nombre de la ancla.
      this.m.query('SELECT d.id FROM documentos_titular d JOIN altas_en_espera a ON a.privada_id = d.privada_id AND a.id = d.alta_id WHERE a.privada_id = $1 AND a.titular_id = $2 UNION ALL SELECT id FROM altas_en_espera WHERE privada_id = $1 AND titular_id = $2', [privadaId, titularId]) as Promise<{ id: string }[]>,
    ]);

    // Un predicado por tipo de entidad; `tipo` elige cuáles entran. `bitacora_entidad (privada_id, entidad, entidad_id, en)` y
    // `bitacora_documento_titular` dejan que cada rama use índice. Solo viajan los parámetros que el filtro usa.
    const ramas: Record<TipoMovimiento, (p: (x: unknown) => string) => string> = {
      titular: (p) => `((b.entidad = 'titular' AND b.entidad_id = ${p(titularId)}) OR (b.entidad = 'vehiculo' AND b.entidad_id = ANY(${p(vehiculos.map((v) => v.id))})))`,
      tags: (p) => `(b.entidad = 'tag' AND b.entidad_id = ANY(${p(tags.map((t) => t.id))}))`,
      tickets: (p) => `(b.entidad = 'ticket' AND b.entidad_id = ANY(${p(tickets.map((t) => t.id))}))`,
      documentos: (p) => `(b.entidad = 'documento' AND (b.despues->>'titularId' = ${p(titularId)}${delAlta.length ? ` OR b.entidad_id = ANY(${p(delAlta.map((d) => d.id))})` : ''}))`,
    };
    const donde = (tipo: string): { sql: string; params: unknown[] } => {
      const params: unknown[] = [privadaId];
      const p = (x: unknown) => `$${params.push(x)}`;
      const elegidas = tipo === 'todos' ? Object.values(ramas) : [ramas[tipo as TipoMovimiento]];
      return { sql: `b.privada_id = $1 AND (${elegidas.map((r) => r(p)).join(' OR ')})`, params };
    };

    const tipo = q.tipo ?? 'todos';
    const pagina = q.pagina ?? 1;
    const tamano = q.tamano ?? 50;
    const filtro = donde(tipo);
    const [{ cantidad }] = (await this.m.query(`SELECT count(*)::int AS cantidad FROM bitacora b WHERE ${filtro.sql}`, filtro.params)) as { cantidad: number }[];
    // Sin filtro: el primer movimiento que existe del titular, para decir desde cuándo hay registro (REQ-48).
    const sinFiltro = donde('todos');
    const [{ primero }] = (await this.m.query(`SELECT min(b.en) AS primero FROM bitacora b WHERE ${sinFiltro.sql}`, sinFiltro.params)) as { primero: Date | null }[];
    const filas = (await this.m.query(
      `SELECT b.id, b.en, b.entidad, b.entidad_id, b.accion, b.antes, b.despues, b.motivo, b.usuario_id, b.cuenta_residente_id, b.autor_sistema, b.autorizo_id
         FROM bitacora b WHERE ${filtro.sql} ORDER BY b.en DESC, b.id DESC LIMIT $${filtro.params.length + 1} OFFSET $${filtro.params.length + 2}`,
      [...filtro.params, tamano, (pagina - 1) * tamano],
    )) as Fila[];

    const ids = [...new Set(filas.flatMap((f) => [f.usuario_id, f.autorizo_id]).filter((x): x is string => x !== null))];
    const nombres = new Map((ids.length ? await this.m.find(Usuario, { where: { id: In(ids) }, select: { id: true, nombre: true } }) : []).map((u) => [u.id, u.nombre]));
    const persona = (id: string | null) => (id ? { id, nombre: nombres.get(id) ?? '' } : null);
    const ctx: ContextoFrase = {
      tags: new Map(tags.map((t) => [t.id, t.numero])),
      tickets: new Map(tickets.map((t) => [t.id, t.folio])),
      vehiculos: new Map(vehiculos.map((v) => [v.id, [v.marcaModelo, v.placas].filter(Boolean).join(' ')])),
    };
    const items: MovimientoDto[] = filas.map((f) => ({
      id: f.id,
      en: f.en.toISOString(),
      tipo: tipoDeEntidad(f.entidad) as TipoMovimiento,
      accion: f.accion,
      frase: frase({ entidad: f.entidad, entidadId: f.entidad_id, accion: f.accion, antes: f.antes, despues: f.despues, motivo: f.motivo }, ctx),
      autor: autorBitacora({ cuentaResidenteId: f.cuenta_residente_id, autorSistema: f.autor_sistema }),
      usuario: persona(f.usuario_id),
      autorizo: persona(f.autorizo_id),
      antes: f.antes,
      despues: f.despues,
      motivo: f.motivo,
    }));
    return { items, cantidad, primerRegistro: primero ? primero.toISOString() : null };
  }
}
