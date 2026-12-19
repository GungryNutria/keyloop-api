/**
 * Spec 022 (T-1): la conversación del bot de WhatsApp como función pura. Recibe el estado guardado (`bot_conversaciones`), el mensaje y
 * los titulares de ese celular, y devuelve el estado nuevo, las respuestas y, si hace falta, un efecto que el servicio ejecuta (leer el
 * adeudo, cambiar el consentimiento). Nada de I/O aquí: la API guarda, n8n solo entrega.
 *
 * Estados: `inicio` → (`elegir_titular` si el celular es de varios titulares) → `menu`; `con_oficina` calla al bot 24 h.
 * Comandos de texto en cualquier estado: MENU (vuelve al menú, también desde `con_oficina`), BAJA y ALTA (avisos de pago).
 * Pagar, suspender y cancelar llegan con el T-3 y el T-4: el menú no los ofrece; el botón "Pagar" de una plantilla contesta "pronto".
 */

export const INACTIVIDAD_MS = 30 * 60_000;
export const CALLA_OFICINA_MS = 24 * 3600_000;
export const REAVISO_SIN_REGISTRO_MS = 24 * 3600_000;
/** Límites de WhatsApp para los mensajes interactivos. */
export const MAX_BOTONES = 3;
export const MAX_FILAS = 10;
const LARGO_BOTON = 20;
const LARGO_FILA = 24;
const LARGO_DESCRIPCION = 72;

export type EstadoBot = 'inicio' | 'elegir_titular' | 'menu' | 'con_oficina';

export interface Conversacion {
  estado: EstadoBot;
  /** El titular con el que habla (uno de los suyos con el bot activo). */
  titularId: string | null;
  /** Los titulares de la lista que se le mostró, en orden (la opción `titular:N` es el índice). */
  opciones: string[];
  /** ISO: hasta cuándo calla el bot (`con_oficina`). */
  calladoHasta: string | null;
  /** ISO: la última vez que se le dijo a un celular sin titulares que no está registrado (una vez cada 24 h). */
  sinRegistroAvisadoEn: string | null;
  /** ISO: el último entrante antes de este. */
  ultimoEntranteEn: string | null;
}

export const CONVERSACION_NUEVA: Conversacion = { estado: 'inicio', titularId: null, opciones: [], calladoHasta: null, sinRegistroAvisadoEn: null, ultimoEntranteEn: null };

/** Un titular del celular (`bot_titulares`): residente activo en una privada activa. */
export interface TitularBot {
  id: string;
  nombre: string;
  privadaNombre: string;
  unidad: string | null;
  /** El bot está encendido en su privada (Q11). Los de privadas apagadas no existen para el bot. */
  botActivo: boolean;
}

export type Entrada = { tipo: 'texto'; texto: string } | { tipo: 'opcion'; id: string } | { tipo: 'otro' };

export interface Boton {
  id: string;
  titulo: string;
}
export interface Fila {
  id: string;
  titulo: string;
  descripcion?: string;
}

export type Respuesta =
  | { tipo: 'texto'; texto: string }
  | { tipo: 'botones'; texto: string; botones: Boton[] }
  | { tipo: 'lista'; texto: string; boton: string; filas: Fila[] }
  | { tipo: 'documento'; nombre: string; url: string; texto?: string };

/** Lo que el servicio hace después (en la misma transacción) y con lo que arma o completa las respuestas. */
export type Efecto = { tipo: 'ver_adeudo'; titularId: string; varios: boolean } | { tipo: 'avisos'; acepta: boolean; titularIds: string[] };

export interface Paso {
  conversacion: Conversacion;
  respuestas: Respuesta[];
  efecto: Efecto | null;
}

/** Las opciones que manda el bot (y los botones de las plantillas de aviso, Q2). */
export const OPCION = {
  adeudo: 'menu:adeudo',
  oficina: 'menu:oficina',
  cambiar: 'menu:cambiar',
  pagar: 'menu:pagar',
  titular: (i: number) => `titular:${i}`,
} as const;

const TEXTO = {
  sinRegistro: 'Hola. Este número no está registrado en ninguna privada. Si eres residente, pide en la caja de tu privada que registren tu celular.',
  elegir: 'Hola. Tu número está registrado con varios titulares. ¿Con cuál quieres continuar?',
  elegirOtraVez: 'Elige un titular de la lista para continuar.',
  noEntendi: 'No te entendí. Elige una opción del menú.',
  oficina: 'Listo, le avisamos a la oficina. Te contestarán por este mismo chat. Mientras tanto no te responderá el asistente; para volver al menú escribe MENU.',
  pagarPronto: 'Muy pronto podrás pagar por transferencia aquí mismo. Por ahora paga en la caja de tu privada.',
  baja: 'Listo, ya no te mandaremos avisos de pago por WhatsApp. Si cambias de opinión, escribe ALTA.',
  alta: 'Listo, te mandaremos avisos de pago por WhatsApp. Para dejar de recibirlos, escribe BAJA.',
};

const corta = (x: string, n: number) => (x.length <= n ? x : `${x.slice(0, n - 1)}…`);

/** El texto del mensaje en minúsculas, sin acentos ni espacios de más: para reconocer MENU, BAJA y ALTA. */
export function comando(texto: string): string {
  return texto.normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function etiqueta(t: TitularBot): string {
  return t.unidad ? `${t.privadaNombre} · ${t.unidad}` : t.privadaNombre;
}

export function menu(t: TitularBot, varios: boolean, encabezado?: string): Respuesta {
  const botones: Boton[] = [
    { id: OPCION.adeudo, titulo: 'Ver lo que debo' },
    { id: OPCION.oficina, titulo: 'Hablar con oficina' },
    ...(varios ? [{ id: OPCION.cambiar, titulo: 'Cambiar titular' }] : []),
  ];
  const texto = `${encabezado ? `${encabezado}\n\n` : ''}${t.nombre} (${etiqueta(t)}). ¿Qué quieres hacer?`;
  return { tipo: 'botones', texto, botones: botones.slice(0, MAX_BOTONES).map((b) => ({ ...b, titulo: corta(b.titulo, LARGO_BOTON) })) };
}

function listaTitulares(activos: TitularBot[], texto: string): { respuesta: Respuesta; opciones: string[] } {
  const visibles = activos.slice(0, MAX_FILAS);
  const filas = visibles.map((t, i) => ({ id: OPCION.titular(i), titulo: corta(t.nombre, LARGO_FILA), descripcion: corta(etiqueta(t), LARGO_DESCRIPCION) }));
  const extra = activos.length > MAX_FILAS ? ' Si no aparece el que buscas, escribe "hablar" y te atiende la oficina.' : '';
  return { respuesta: { tipo: 'lista', texto: `${texto}${extra}`, boton: 'Elegir titular', filas }, opciones: visibles.map((t) => t.id) };
}

/**
 * Un paso de la conversación. `ahora` es la hora del servidor al procesar el entrante.
 * - Sin titulares: "no registrado" una vez cada 24 h; si no, silencio.
 * - Con titulares pero ninguno en una privada con el bot encendido (AC-13): silencio, no se cambia nada.
 * - BAJA y ALTA valen siempre (también con el bot callado): cambian los avisos de TODOS sus titulares con el bot encendido.
 * - Con la oficina (24 h) solo contesta a MENU, BAJA y ALTA.
 * - 30 min sin escribir: vuelve a empezar (saludo y menú).
 */
export function conversar(previa: Conversacion, e: Entrada, titulares: TitularBot[], ahora: Date): Paso {
  const iso = ahora.toISOString();
  const base: Conversacion = { ...previa, ultimoEntranteEn: iso };
  const silencio = (c: Conversacion = base): Paso => ({ conversacion: c, respuestas: [], efecto: null });

  if (titulares.length === 0) {
    const avisado = previa.sinRegistroAvisadoEn ? new Date(previa.sinRegistroAvisadoEn) : null;
    if (avisado && ahora.getTime() - avisado.getTime() < REAVISO_SIN_REGISTRO_MS) return silencio({ ...base, estado: 'inicio', titularId: null, opciones: [] });
    return { conversacion: { ...base, estado: 'inicio', titularId: null, opciones: [], sinRegistroAvisadoEn: iso }, respuestas: [{ tipo: 'texto', texto: TEXTO.sinRegistro }], efecto: null };
  }
  const activos = titulares.filter((t) => t.botActivo);
  if (activos.length === 0) return silencio(previa); // AC-13: el bot no existe para esta privada; ni siquiera se registra la actividad

  const cmd = e.tipo === 'texto' ? comando(e.texto) : null;
  if (cmd === 'baja' || cmd === 'alta') {
    const acepta = cmd === 'alta';
    return { conversacion: base, respuestas: [{ tipo: 'texto', texto: acepta ? TEXTO.alta : TEXTO.baja }], efecto: { tipo: 'avisos', acepta, titularIds: activos.map((t) => t.id) } };
  }

  const callado = previa.estado === 'con_oficina' && previa.calladoHasta !== null && new Date(previa.calladoHasta) > ahora;
  if (callado && cmd !== 'menu') return silencio();

  const inactivo = previa.ultimoEntranteEn !== null && ahora.getTime() - new Date(previa.ultimoEntranteEn).getTime() > INACTIVIDAD_MS;
  let c: Conversacion = inactivo || previa.estado === 'con_oficina' ? { ...base, estado: 'inicio', opciones: [], calladoHasta: null, titularId: inactivo ? null : previa.titularId } : base;
  const varios = activos.length > 1;
  // El titular elegido solo vale mientras siga siendo de este celular y con el bot encendido.
  let titular = activos.find((t) => t.id === c.titularId) ?? (varios ? null : activos[0]);
  if (!titular && c.titularId) c = { ...c, titularId: null };

  if (c.estado === 'elegir_titular' && e.tipo === 'opcion' && e.id.startsWith('titular:')) {
    const elegido = activos.find((t) => t.id === c.opciones[Number(e.id.slice('titular:'.length))]);
    if (elegido) return { conversacion: { ...c, estado: 'menu', titularId: elegido.id, opciones: [] }, respuestas: [menu(elegido, varios)], efecto: null };
  }

  const pideCambiar = e.tipo === 'opcion' && e.id === OPCION.cambiar && varios;
  if (!titular || pideCambiar) {
    if (c.estado === 'elegir_titular' && !pideCambiar) {
      const l = listaTitulares(activos, TEXTO.elegirOtraVez);
      return { conversacion: { ...c, opciones: l.opciones }, respuestas: [l.respuesta], efecto: null };
    }
    const l = listaTitulares(activos, TEXTO.elegir);
    return { conversacion: { ...c, estado: 'elegir_titular', titularId: null, opciones: l.opciones }, respuestas: [l.respuesta], efecto: null };
  }
  titular = titular as TitularBot;
  c = { ...c, titularId: titular.id };

  // Un botón del menú (o de una plantilla de aviso) vale desde cualquier estado; un texto en `inicio` o MENU muestran el menú.
  if (e.tipo === 'opcion') {
    switch (e.id) {
      case OPCION.adeudo:
        return { conversacion: { ...c, estado: 'menu' }, respuestas: [], efecto: { tipo: 'ver_adeudo', titularId: titular.id, varios } };
      case OPCION.oficina:
        return { conversacion: { ...c, estado: 'con_oficina', calladoHasta: new Date(ahora.getTime() + CALLA_OFICINA_MS).toISOString() }, respuestas: [{ tipo: 'texto', texto: TEXTO.oficina }], efecto: null };
      case OPCION.pagar:
        return { conversacion: { ...c, estado: 'menu' }, respuestas: [{ tipo: 'texto', texto: TEXTO.pagarPronto }, menu(titular, varios)], efecto: null };
    }
  }
  if (c.estado === 'inicio' || cmd === 'menu') {
    return { conversacion: { ...c, estado: 'menu', opciones: [] }, respuestas: [menu(titular, varios, 'Hola, soy el asistente de pagos de tu privada.')], efecto: null };
  }
  if (cmd === 'hablar' || cmd === 'oficina') {
    return { conversacion: { ...c, estado: 'con_oficina', calladoHasta: new Date(ahora.getTime() + CALLA_OFICINA_MS).toISOString() }, respuestas: [{ tipo: 'texto', texto: TEXTO.oficina }], efecto: null };
  }
  return { conversacion: { ...c, estado: 'menu' }, respuestas: [menu(titular, varios, TEXTO.noEntendi)], efecto: null };
}

/** Un concepto del adeudo como lo cobraría la caja (`vistaPrevia`). */
export interface ConceptoBot {
  /** `TAG 10000001` o `Casa UNO-B-204`. */
  etiqueta: string;
  desdeMes: string;
  hastaMes: string;
  importeCentavos: number;
}

/** El monto de `borradorAPagar` (spec 022, Q3): todo el adeudo si `debe`; si no, la mensualidad que vence. */
export interface AdeudoBot {
  debe: boolean;
  totalCentavos: number;
  conceptos: ConceptoBot[];
}

const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
/** `2026-12` → `dic 2026`. */
export function mesBot(m: string): string {
  const [a, mm] = m.split('-');
  return `${MESES[Number(mm) - 1]} ${a}`;
}
/** Centavos → `$1,234.50`. */
export function pesosBot(centavos: number): string {
  const c = Math.max(0, Math.round(centavos));
  return `$${Math.floor(c / 100).toLocaleString('en-US')}.${String(c % 100).padStart(2, '0')}`;
}

/** La respuesta de "Ver lo que debo"; `adeudo` nulo si no se pudo calcular. Siempre termina con el menú. */
export function respuestasAdeudo(t: TitularBot, varios: boolean, adeudo: AdeudoBot | null | 'nada'): Respuesta[] {
  if (adeudo === null) return [menu(t, varios, 'No pude consultar tu saldo en este momento. Intenta más tarde o pregunta en la caja de tu privada.')];
  if (adeudo === 'nada' || adeudo.totalCentavos <= 0) return [menu(t, varios, 'Estás al corriente y no tienes pagos pendientes.')];
  const lineas = adeudo.conceptos.map((x) => `• ${x.etiqueta}: ${x.desdeMes === x.hastaMes ? mesBot(x.desdeMes) : `${mesBot(x.desdeMes)} a ${mesBot(x.hastaMes)}`}, ${pesosBot(x.importeCentavos)}`);
  const titulo = adeudo.debe ? `Debes ${pesosBot(adeudo.totalCentavos)}:` : `Estás al corriente. Tu próxima mensualidad es de ${pesosBot(adeudo.totalCentavos)}:`;
  return [{ tipo: 'texto', texto: [titulo, ...lineas, '', 'Paga en la caja de tu privada.'].join('\n') }, menu(t, varios)];
}
