import { celularVisible, consentimientoVigente } from '../../core/contacto';
import { estadoCobranza } from '../../core/estado-cobranza';
import { suspendeEl, venceEl } from '../../core/fechas-cobranza';
import { compararMeses, Fecha, Mes, normalizarMes, siguienteMes, sumarDias } from '../../core/meses';
import { estadoConReanudacion, reanudadoVigente, suspendidoVigente } from '../../core/suspendido';
import { ultimoDiaPago, type ReglasPago } from '../residente/limite-pago';
import type { TipoAviso } from './enviador-aviso';

/** Las reglas de cobranza de la privada más su configuración de recordatorios (spec 021). */
export interface ReglasRecordatorio extends ReglasPago {
  avisoVenceDias: number;
  avisoPlazoActivo: boolean;
  avisoPlazoDias: number;
}

export interface TitularSeleccion {
  id: string;
  estado: string;
  celular: string | null;
}

export interface TagSeleccion {
  id: string;
  titularId: string;
  pagadoHasta: string | null;
  sinCobro: boolean;
  estadoAdmin: string;
  suspendidoDesde: string | null;
  reanudadoPeriodo: string | null;
}

/** A quién avisar: un aviso por titular y tipo, del periodo más antiguo que toca hoy. */
export interface Candidato {
  titularId: string;
  celular: string;
  tipo: TipoAviso;
  /** El periodo que vence o que se debe (AAAA-MM): la llave de idempotencia con el titular y el tipo. */
  periodo: Mes;
  /** Último día al corriente del periodo pagado (`venceEl`). */
  venceEl: Fecha;
  /** Último día para pagar antes del corte (inclusivo). */
  ultimoDia: Fecha;
  tagIds: string[];
}

export interface Seleccion {
  candidatos: Candidato[];
  /** Titulares a los que les tocaba un aviso pero no tienen celular real. */
  sinCelular: number;
  /** Titulares a los que les tocaba un aviso, con celular, pero sin consentimiento vigente (AC-14). Solo el número (decisión del Chief). */
  noAceptan: number;
}

const enVentana = (hoy: Fecha, limite: Fecha, dias: number): boolean => hoy >= sumarDias(limite, -dias) && hoy <= limite;

/**
 * Spec 021: quién recibe aviso hoy, con la misma regla de cobranza que la caja y el portal (`estadoCobranza`, la capa de reanudación,
 * `venceEl` y `ultimoDiaPago`). Se evalúa por TAG (en una privada por casa los TAGs cubiertos son espejo de su casa) y se agrupa por titular.
 * - Aviso 1 (`vence`): TAG al corriente (OK o AVISAR) cuyo `venceEl` cae entre hoy y hoy + `avisoVenceDias`.
 * - Aviso 2 (`plazo`, solo con `avisoPlazoActivo`): TAG en MOROSO cuyo último día para pagar cae entre hoy y hoy + `avisoPlazoDias`.
 * Fuera: titulares en baja, TAGs que no están activos (cancelados o por activar), sin cobro, nunca pagados o con suspensión vigente.
 * Una ventana (y no un solo día) deja que un día sin corrida no se pierda el aviso; la llave titular + periodo + tipo evita repetirlo.
 */
export function seleccionar(titulares: TitularSeleccion[], tags: TagSeleccion[], consentimientos: Map<string, { acepta: boolean; celular: string }>, r: ReglasRecordatorio): Seleccion {
  const porTitular = new Map(titulares.map((t) => [t.id, t]));
  const grupos = new Map<string, Omit<Candidato, 'celular'>>();
  const agregar = (c: Omit<Candidato, 'celular' | 'tagIds'>, tagId: string) => {
    const llave = `${c.titularId}:${c.tipo}`;
    const previo = grupos.get(llave);
    const orden = previo ? compararMeses(c.periodo, previo.periodo) : -1;
    if (!previo || orden < 0) grupos.set(llave, { ...c, tagIds: [tagId] });
    else if (orden === 0) previo.tagIds.push(tagId);
  };
  for (const g of tags) {
    const t = porTitular.get(g.titularId);
    if (!t || t.estado !== 'activo' || g.estadoAdmin !== 'activo' || g.sinCobro || g.pagadoHasta === null) continue;
    if (suspendidoVigente(g.suspendidoDesde, r.hoy, r.diaInicio)) continue;
    const reanudado = reanudadoVigente(g.reanudadoPeriodo, g.pagadoHasta, r.hoy, r.diaInicio);
    const estado = estadoConReanudacion(estadoCobranza({ ...r, pagadoHasta: g.pagadoHasta, sinCobro: false }), reanudado);
    const periodo = siguienteMes(normalizarMes(g.pagadoHasta));
    const vence = venceEl(g.pagadoHasta, r.diaInicio);
    if ((estado === 'OK' || estado === 'AVISAR') && enVentana(r.hoy, vence, r.avisoVenceDias)) {
      const ultimoDia = sumarDias(suspendeEl(g.pagadoHasta, r.mesesGracia, r.diaInicio, r.diasParaPagar), -1);
      agregar({ titularId: t.id, tipo: 'vence', periodo, venceEl: vence, ultimoDia }, g.id);
    }
    if (r.avisoPlazoActivo && estado === 'MOROSO') {
      const ultimoDia = ultimoDiaPago({ pagadoHasta: g.pagadoHasta, sinCobro: false, reanudado: g.reanudadoPeriodo }, r);
      if (ultimoDia && enVentana(r.hoy, ultimoDia, r.avisoPlazoDias)) agregar({ titularId: t.id, tipo: 'plazo', periodo, venceEl: vence, ultimoDia }, g.id);
    }
  }
  const candidatos: Candidato[] = [];
  const sinCelular = new Set<string>();
  const noAceptan = new Set<string>();
  for (const c of grupos.values()) {
    const t = porTitular.get(c.titularId) as TitularSeleccion;
    const celular = celularVisible(t.celular);
    if (celular === null) sinCelular.add(t.id);
    else if (!consentimientoVigente(consentimientos.get(t.id), t.celular)) noAceptan.add(t.id);
    else candidatos.push({ ...c, celular });
  }
  candidatos.sort((a, b) => a.titularId.localeCompare(b.titularId) || a.tipo.localeCompare(b.tipo));
  return { candidatos, sinCelular: sinCelular.size, noAceptan: noAceptan.size };
}
