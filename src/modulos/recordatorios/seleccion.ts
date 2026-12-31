import { ultimoDiaDePago } from '../../core/calendario';
import { cubiertoPorCasa, type ModalidadCobro } from '../../core/casa';
import { celularVisible, consentimientoVigente } from '../../core/contacto';
import { estadoCobranza } from '../../core/estado-cobranza';
import { suspendeEl, venceEl } from '../../core/fechas-cobranza';
import { compararMeses, Fecha, Mes, normalizarMes, siguienteMes, sumarDias } from '../../core/meses';
import { estadoConReanudacion, reanudadoVigente, suspendidoVigente } from '../../core/suspendido';
import type { EstadoAdmin, TipoTitular } from '../../core/tipos';
import { ultimoDiaPago, type ReglasPago } from '../residente/limite-pago';
import type { TipoAviso } from './enviador-aviso';

/** Las reglas de cobranza de la privada más su configuración de recordatorios (spec 021). */
export interface ReglasRecordatorio extends ReglasPago {
  avisoVenceDias: number;
  avisoPlazoActivo: boolean;
  avisoPlazoDias: number;
  /** T-3b: en `por_unidad` los TAGs que cubre una casa no se avisan por TAG; la casa recibe un solo aviso. */
  modalidad: ModalidadCobro;
}

export interface TitularSeleccion {
  id: string;
  estado: string;
  celular: string | null;
  tipo: string;
  unidadId: string | null;
  /** Para elegir al destinatario de la casa: el más antiguo primero. */
  creadoEn: Date;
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

/** Una casa (cobro por casa, spec 008) con su pagado, su suspensión y su reanudación (spec 019): la fuente de verdad de sus TAGs cubiertos. */
export interface CasaSeleccion {
  id: string;
  estado: string;
  pagadoHasta: string | null;
  suspendidaDesde: string | null;
  reanudadaPeriodo: string | null;
}

/** A quién avisar: un aviso por titular (o por casa) y tipo, del periodo más antiguo que toca hoy. */
export interface Candidato {
  /** El destinatario. En un aviso de casa, el titular elegido (`destinatarioDeCasa`). */
  titularId: string;
  celular: string;
  tipo: TipoAviso;
  /** El periodo que vence o que se debe (AAAA-MM): la llave de idempotencia con el titular (o la casa) y el tipo. */
  periodo: Mes;
  /** Último día al corriente del periodo pagado (`venceEl`). */
  venceEl: Fecha;
  /** Último día para pagar antes del corte (inclusivo). */
  ultimoDia: Fecha;
  /** TAGs del aviso por TAG (vacío en un aviso de casa). */
  tagIds: string[];
  /** T-3b: la casa del aviso (cobro por casa); nulo en un aviso por TAG. La llave de idempotencia es entonces casa + periodo + tipo. */
  unidadId: string | null;
}

export interface Seleccion {
  candidatos: Candidato[];
  /** Titulares (o casas) a los que les tocaba un aviso pero nadie tiene celular real. */
  sinCelular: number;
  /** Titulares (o casas) a los que les tocaba un aviso, con celular, pero sin consentimiento vigente (AC-14). Solo el número (decisión del Chief). */
  noAceptan: number;
}

type Consentimientos = Map<string, { acepta: boolean; celular: string }>;
type Aviso = Pick<Candidato, 'tipo' | 'periodo' | 'venceEl' | 'ultimoDia'>;

const enVentana = (hoy: Fecha, limite: Fecha, dias: number): boolean => hoy >= sumarDias(limite, -dias) && hoy <= limite;

/**
 * Los avisos que tocan hoy a un pagado (de un TAG o de una casa), con la misma regla que la caja y el portal (`estadoCobranza`, la capa de
 * reanudación, `venceEl` y `ultimoDiaPago`). Nada si nunca pagó o tiene una suspensión vigente.
 * - Aviso 1 (`vence`): al corriente (OK o AVISAR) y `venceEl` entre hoy y hoy + `avisoVenceDias`.
 * - Aviso 2 (`plazo`, solo con `avisoPlazoActivo`): MOROSO y el último día para pagar entre hoy y hoy + `avisoPlazoDias`.
 */
function avisosDe(pagadoHasta: string | null, suspendidoDesde: string | null, reanudadoPeriodo: string | null, r: ReglasRecordatorio): Aviso[] {
  if (pagadoHasta === null || suspendidoVigente(suspendidoDesde, r.hoy, r.diaInicio)) return [];
  const reanudado = reanudadoVigente(reanudadoPeriodo, pagadoHasta, r.hoy, r.diaInicio);
  const estado = estadoConReanudacion(estadoCobranza({ ...r, pagadoHasta, sinCobro: false }), reanudado);
  const periodo = siguienteMes(normalizarMes(pagadoHasta));
  const vence = venceEl(pagadoHasta, r.diaInicio);
  const avisos: Aviso[] = [];
  if ((estado === 'OK' || estado === 'AVISAR') && enVentana(r.hoy, vence, r.avisoVenceDias)) {
    avisos.push({ tipo: 'vence', periodo, venceEl: vence, ultimoDia: ultimoDiaDePago(suspendeEl(pagadoHasta, r.mesesGracia, r.diaInicio, r.diasParaPagar, r.calendario), r.calendario) });
  }
  if (r.avisoPlazoActivo && estado === 'MOROSO') {
    const ultimoDia = ultimoDiaPago({ pagadoHasta, sinCobro: false, reanudado: reanudadoPeriodo }, r);
    if (ultimoDia && enVentana(r.hoy, ultimoDia, r.avisoPlazoDias)) avisos.push({ tipo: 'plazo', periodo, venceEl: vence, ultimoDia });
  }
  return avisos;
}

/** Un titular puede recibir: celular real y consentimiento vigente con ese celular. */
const califica = (t: TitularSeleccion, consentimientos: Consentimientos): boolean => celularVisible(t.celular) !== null && consentimientoVigente(consentimientos.get(t.id), t.celular);

/**
 * T-3b (decisión del Chief): el destinatario del aviso de una casa. Entre los residentes activos de la casa con celular y consentimiento
 * vigente, el más antiguo (`creado_en`, y el id para desempatar). El modelo no tiene "titular principal" y la tenencia (propietario o
 * inquilino) es opcional, así que no se usa. Nulo si nadie califica.
 */
export function destinatarioDeCasa(residentes: TitularSeleccion[], consentimientos: Consentimientos): TitularSeleccion | null {
  const orden = [...residentes].sort((a, b) => a.creadoEn.getTime() - b.creadoEn.getTime() || a.id.localeCompare(b.id));
  return orden.find((t) => califica(t, consentimientos)) ?? null;
}

/**
 * Spec 021: quién recibe aviso hoy.
 * - Por TAG (privadas por TAG, y en una privada por casa los TAGs que la casa no cubre: proveedores, escolares…): se evalúa cada TAG y se
 *   agrupa por titular. Fuera: titulares en baja, TAGs que no están activos (cancelados o por activar), sin cobro, nunca pagados o
 *   suspendidos.
 * - Por casa (T-3b, privadas por casa): UN aviso por casa, periodo y tipo con la regla de cobranza de la casa (su pagado, su suspensión y su
 *   reanudación), aunque la casa no tenga TAGs. Va al destinatario de `destinatarioDeCasa`; si nadie califica, la casa cuenta una vez en
 *   `sinCelular` (nadie tiene celular real) o en `noAceptan`. Una casa sin residentes activos no se avisa (la caja no le propone cuota).
 * Una ventana (y no un solo día) deja que un día sin corrida no se pierda el aviso; la llave de idempotencia evita repetirlo.
 */
export function seleccionar(titulares: TitularSeleccion[], tags: TagSeleccion[], consentimientos: Consentimientos, r: ReglasRecordatorio, casas: CasaSeleccion[] = []): Seleccion {
  const porTitular = new Map(titulares.map((t) => [t.id, t]));
  const grupos = new Map<string, Omit<Candidato, 'celular'>>();
  const sinCelular = new Set<string>();
  const noAceptan = new Set<string>();
  const candidatos: Candidato[] = [];

  for (const g of tags) {
    const t = porTitular.get(g.titularId);
    if (!t || t.estado !== 'activo' || g.estadoAdmin !== 'activo' || g.sinCobro) continue;
    const enCasa = cubiertoPorCasa(r.modalidad, { tipoTitular: t.tipo as TipoTitular, titularActivo: true, unidadId: t.unidadId, sinCobro: g.sinCobro, estadoAdmin: g.estadoAdmin as EstadoAdmin });
    if (enCasa) continue; // lo avisa su casa
    for (const a of avisosDe(g.pagadoHasta, g.suspendidoDesde, g.reanudadoPeriodo, r)) {
      const llave = `${t.id}:${a.tipo}`;
      const previo = grupos.get(llave);
      const orden = previo ? compararMeses(a.periodo, previo.periodo) : -1;
      if (!previo || orden < 0) grupos.set(llave, { ...a, titularId: t.id, tagIds: [g.id], unidadId: null });
      else if (orden === 0) previo.tagIds.push(g.id);
    }
  }
  for (const c of grupos.values()) {
    const t = porTitular.get(c.titularId) as TitularSeleccion;
    const celular = celularVisible(t.celular);
    if (celular === null) sinCelular.add(t.id);
    else if (!consentimientoVigente(consentimientos.get(t.id), t.celular)) noAceptan.add(t.id);
    else candidatos.push({ ...c, celular });
  }

  if (r.modalidad === 'por_unidad') {
    for (const casa of casas) {
      if (casa.estado !== 'activa') continue;
      const residentes = titulares.filter((t) => t.unidadId === casa.id && t.tipo === 'residente' && t.estado === 'activo');
      if (residentes.length === 0) continue;
      const avisos = avisosDe(casa.pagadoHasta, casa.suspendidaDesde, casa.reanudadaPeriodo, r);
      if (avisos.length === 0) continue;
      const d = destinatarioDeCasa(residentes, consentimientos);
      if (!d) {
        (residentes.some((t) => celularVisible(t.celular) !== null) ? noAceptan : sinCelular).add(`casa:${casa.id}`);
        continue;
      }
      for (const a of avisos) candidatos.push({ ...a, titularId: d.id, celular: celularVisible(d.celular) as string, tagIds: [], unidadId: casa.id });
    }
  }
  candidatos.sort((a, b) => (a.unidadId ?? '').localeCompare(b.unidadId ?? '') || a.titularId.localeCompare(b.titularId) || a.tipo.localeCompare(b.tipo));
  return { candidatos, sinCelular: sinCelular.size, noAceptan: noAceptan.size };
}
