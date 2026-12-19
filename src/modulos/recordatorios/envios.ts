import type { EntityManager } from 'typeorm';
import type { ContextoSistema } from '../../db/contexto';
import { compararMeses, normalizarMes } from '../../core/meses';
import type { Candidato } from './seleccion';
import { MAX_INTENTOS, type Desenlace } from './estados';

/**
 * SQL de la tarea de recordatorios (spec 021, T-3). Corre con el rol `tarea` de una privada. Ninguna tabla tiene trigger de
 * `actualizado_en`: cada UPDATE lo fija a mano.
 */

export interface Corrida {
  id: string;
  terminadaEn: Date | null;
}

/** Una corrida por privada y día local: la crea si no existe y devuelve la del día (terminada o por retomar). */
export async function reservarCorrida(m: EntityManager, ctx: ContextoSistema, fecha: string): Promise<Corrida> {
  await m.query(
    'INSERT INTO recordatorios_corridas (empresa_id, privada_id, fecha) VALUES ($1, $2, $3) ON CONFLICT (privada_id, fecha) DO NOTHING',
    [ctx.empresaId, ctx.privadaId, fecha],
  );
  const [f]: { id: string; terminada_en: Date | null }[] = await m.query('SELECT id, terminada_en FROM recordatorios_corridas WHERE privada_id = $1 AND fecha = $2', [ctx.privadaId, fecha]);
  return { id: f.id, terminadaEn: f.terminada_en };
}

export interface Reserva {
  id: string;
  intentos: number;
}

/** `true` si la casa del aviso, o alguno de sus TAGs, sigue sin cubrir el periodo (si ya pagó, no se avisa). */
async function siguePendiente(m: EntityManager, c: Candidato): Promise<boolean> {
  const filas: { pagado_hasta: string | null }[] = c.unidadId
    ? await m.query('SELECT pagado_hasta::text AS pagado_hasta FROM unidades WHERE id = $1', [c.unidadId])
    : await m.query('SELECT pagado_hasta::text AS pagado_hasta FROM tags WHERE id = ANY($1)', [c.tagIds]);
  return filas.some((t) => t.pagado_hasta === null || compararMeses(normalizarMes(t.pagado_hasta), c.periodo) < 0);
}

/**
 * Justo antes de llamar a Meta, una por una: vuelve a leer si ya pagó y reserva el envío (`enviando`). Si ya existe, solo se reserva
 * de nuevo un `fallido` con intentos de sobra. Nulo si no toca mandar nada (ya pagó, ya se envió, quedó incierto o agotó intentos).
 */
export async function reservarEnvio(m: EntityManager, ctx: ContextoSistema, corridaId: string, c: Candidato): Promise<Reserva | null> {
  if (!(await siguePendiente(m, c))) return null;
  const periodo = `${c.periodo}-01`;
  // T-3b: la llave es la casa (UNIQUE parcial `recordatorios_envios_casa_uq`) o el titular (`recordatorios_envios_uq`, solo sin casa).
  const conflicto = c.unidadId ? '(unidad_id, periodo, tipo) WHERE unidad_id IS NOT NULL' : '(titular_id, periodo, tipo) WHERE unidad_id IS NULL';
  const [nuevo]: Reserva[] = await m.query(
    `INSERT INTO recordatorios_envios (empresa_id, privada_id, titular_id, unidad_id, corrida_id, tipo, periodo, celular, estado, intentos)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'enviando', 1) ON CONFLICT ${conflicto} DO NOTHING RETURNING id, intentos`,
    [ctx.empresaId, ctx.privadaId, c.titularId, c.unidadId, corridaId, c.tipo, periodo, c.celular],
  );
  if (nuevo) return nuevo;
  // El reintento de una casa puede ir a otro destinatario (si el primero retiró su consentimiento): es la misma fila, nunca un segundo aviso.
  const llave = c.unidadId ? 'unidad_id = $1' : 'titular_id = $1 AND unidad_id IS NULL';
  const [reintento]: Reserva[] = await m.query(
    `UPDATE recordatorios_envios SET estado = 'enviando', intentos = intentos + 1, corrida_id = $4, celular = $5, titular_id = $7, error = NULL, actualizado_en = now()
     WHERE ${llave} AND periodo = $2 AND tipo = $3 AND estado = 'fallido' AND intentos < $6 RETURNING id, intentos`,
    [c.unidadId ?? c.titularId, periodo, c.tipo, corridaId, c.celular, MAX_INTENTOS, c.titularId],
  ).then((r: [Reserva[], number]) => r[0]);
  return reintento ?? null;
}

/** Guarda el desenlace y deja la entrada en la bitácora del titular con el autor `recordatorios` (Historial: "Sistema"). */
export async function guardarDesenlace(m: EntityManager, ctx: ContextoSistema, reserva: Reserva, c: Candidato, d: Desenlace): Promise<void> {
  // Un `fallido` que no tiene caso reintentar se agota en el acto: el resumen lo muestra como "ya no se reintenta".
  const intentos = d.estado === 'fallido' && d.agotado ? MAX_INTENTOS : reserva.intentos;
  await m.query(
    `UPDATE recordatorios_envios SET estado = $2, wamid = $3, error = $4, intentos = $5, enviado_en = CASE WHEN $2 = 'enviado' THEN now() END, actualizado_en = now()
     WHERE id = $1`,
    [reserva.id, d.estado, d.wamid, d.error, intentos],
  );
  await m.query(
    `INSERT INTO bitacora (empresa_id, privada_id, usuario_id, autor_sistema, entidad, entidad_id, accion, despues)
     VALUES ($1, $2, NULL, 'recordatorios', 'titular', $3, 'recordatorio_whatsapp', $4)`,
    [ctx.empresaId, ctx.privadaId, c.titularId, JSON.stringify({ tipo: c.tipo, periodo: c.periodo, estado: d.estado, intento: intentos, ...(c.unidadId ? { unidadId: c.unidadId } : {}), ...(d.error ? { error: d.error } : {}) })],
  );
}

/** Los conteos de la corrida (de sus envíos y de la selección) y, si ya no queda nada por hacer hoy, `terminada_en`. */
export async function cerrarCorrida(m: EntityManager, corridaId: string, conteos: { sinCelular: number; noAceptan: number }, terminar: boolean): Promise<void> {
  await m.query(
    `UPDATE recordatorios_corridas c SET
       enviados = (SELECT count(*) FROM recordatorios_envios e WHERE e.corrida_id = c.id AND e.estado = 'enviado'),
       fallidos = (SELECT count(*) FROM recordatorios_envios e WHERE e.corrida_id = c.id AND e.estado = 'fallido'),
       inciertos = (SELECT count(*) FROM recordatorios_envios e WHERE e.corrida_id = c.id AND e.estado IN ('incierto', 'enviando')),
       sin_celular = $2, sin_consentimiento = $3, terminada_en = CASE WHEN $4 THEN now() END
     WHERE c.id = $1`,
    [corridaId, conteos.sinCelular, conteos.noAceptan, terminar],
  );
}
