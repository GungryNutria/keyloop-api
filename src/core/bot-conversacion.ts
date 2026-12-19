/**
 * Spec 022 (T-1): la conversación del bot de WhatsApp como función pura. Recibe el estado guardado (`bot_conversaciones`), el mensaje y
 * los titulares de ese celular, y devuelve el estado nuevo, las respuestas y, si hace falta, un efecto que el servicio ejecuta (leer el
 * adeudo, cambiar el consentimiento). Nada de I/O aquí: la API guarda, n8n solo entrega. Los textos son los del guion de la T-5
 * (`docs/diseno/022/spec/022-guion.md` de keyloop-web).
 *
 * Estados: `inicio` → (`elegir_titular` si el celular es de varias casas) → `menu`; `con_oficina` calla al bot 24 h.
 * Comandos de texto en cualquier estado: MENU (vuelve al menú, también desde `con_oficina`), BAJA o STOP y ALTA (avisos de pago).
 * Pagar, suspender y cancelar llegan con el T-3 y el T-4: el menú no los ofrece; el botón "Pagar" contesta "pronto".
 */

export const INACTIVIDAD_MS = 30 * 60_000;
export const CALLA_OFICINA_MS = 24 * 3600_000;
/** "No registrado" y "tu privada no tiene el bot": una vez cada 24 h por número (guion b02). */
export const REAVISO_SIN_REGISTRO_MS = 24 * 3600_000;
/** Límites de WhatsApp para los mensajes interactivos. */
export const MAX_BOTONES = 3;
export const MAX_FILAS = 10;
const LARGO_BOTON = 20;
const LARGO_FILA = 24;
const LARGO_DESCRIPCION = 72;
const LARGO_CUERPO = 1024;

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
  /** ISO: la última vez que se le dijo que su privada no tiene el bot (Q11; una vez cada 24 h). */
  apagadoAvisadoEn: string | null;
  /** ISO: el último entrante antes de este. */
  ultimoEntranteEn: string | null;
}

export const CONVERSACION_NUEVA: Conversacion = { estado: 'inicio', titularId: null, opciones: [], calladoHasta: null, sinRegistroAvisadoEn: null, apagadoAvisadoEn: null, ultimoEntranteEn: null };

/** Un titular del celular (`bot_titulares`): residente activo en una privada activa. */
export interface TitularBot {
  id: string;
  nombre: string;
  privadaNombre: string;
  unidad: string | null;
  /** El bot está encendido en su privada (Q11). Los de privadas apagadas solo reciben "por ahora no se hace por aquí". */
  botActivo: boolean;
  /** La modalidad de cobro de su privada: en `por_unidad` (con casa) paga la cuota de la casa, no sus TAGs. */
  modalidad: 'por_tag' | 'por_unidad';
  /** Sus TAGs no cancelados. */
  tags: number;
  /** Su privada manda avisos de pago (spec 021). */
  avisosActivos: boolean;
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
  | { tipo: 'lista'; texto: string; boton: string; seccion: string; filas: Fila[]; pie?: string }
  | { tipo: 'documento'; nombre: string; url: string; texto?: string };

/** Lo que el servicio hace después (en la misma transacción) y con lo que arma o completa las respuestas. */
export type Efecto = { tipo: 'ver_adeudo'; titularId: string; varios: boolean } | { tipo: 'avisos'; acepta: boolean; titularIds: string[] };

export interface Paso {
  conversacion: Conversacion;
  respuestas: Respuesta[];
  efecto: Efecto | null;
  /**
   * Ninguno de sus titulares está en una privada con el bot encendido (AC-13): el servicio no toca el estado de la conversación (ni la
   * actividad); solo guarda `apagadoAvisadoEn` y, con BAJA (N-a), aplica el efecto.
   */
  apagado: boolean;
}

/** Las opciones que manda el bot (y los botones de las plantillas de aviso, Q2). */
export const OPCION = {
  adeudo: 'menu:adeudo',
  oficina: 'menu:oficina',
  cambiar: 'menu:cambiar',
  pagar: 'menu:pagar',
  menu: 'menu:menu',
  titular: (i: number) => `titular:${i}`,
} as const;

/** Los textos del guion de la T-5 (b01, b02, b03, b08, b09). */
export const TEXTO = {
  sinRegistro: 'Hola. Soy el asistente de pagos de InnovAccess.\n\nNo encuentro este número en ninguna privada. Para registrarlo, acude a la caja de tu privada.\n\nSi estás registrado con otro celular, escríbeme desde ese.',
  apagado: (privadas: string) => `Por ahora los trámites de ${privadas} no se hacen por aquí. Acude a la caja de tu privada.`,
  elegir: (saludo: string, casas: number) => `${saludo} Tu número está en *${casas} casas*. ¿Con cuál seguimos?`,
  elegirOtraVez: 'Elige una casa de la lista para seguir.',
  muchasCasas: ' Si no aparece la que buscas, escribe "hablar" y te atiende la oficina.',
  noEntendi: 'Todavía no entiendo mensajes escritos. Elige una opción del menú.',
  oficina: 'Listo, le avisé a la oficina. Te escriben por este mismo chat.\n\nMientras, yo no contesto para no interrumpir. Para volver al menú, escribe *MENU*.',
  pagarPronto: 'Muy pronto podrás pagar por transferencia aquí mismo. Por ahora paga en la caja de tu privada.',
  baja: 'Listo, ya no te mando avisos de pago a este número.\n\nPuedes seguir escribiéndome para ver lo que debes o pagar. Si cambias de opinión, escribe *ALTA*.',
  /** BAJA con el bot apagado en todas sus privadas (N-a): sin menú ni "puedes seguir escribiéndome". */
  bajaApagado: 'Listo, ya no te mando avisos de pago a este número.',
  alta: 'Listo, otra vez te mando un aviso antes de que venza tu pago, a este número.',
  altaSinAvisos: 'Tu privada por ahora no manda avisos.',
  limite: 'Recibí muchos mensajes seguidos. Espera *10 minutos* y escribe *MENU* para seguir.',
  error: 'No pude procesar tu mensaje. Intenta de nuevo en unos minutos o escribe *MENU*.',
  sinSaldo: 'No pude consultar lo que debes en este momento. Intenta más tarde o pregunta en la caja de tu privada.',
};

const corta = (x: string, n: number) => (x.length <= n ? x : `${x.slice(0, n - 1)}…`);

/** El texto del mensaje en minúsculas, sin acentos, signos ni espacios de más: para reconocer MENU, BAJA, STOP y ALTA ("Baja.", "baja!"). */
export function comando(texto: string): string {
  return texto.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

/** `Privada · casa` (la casa si la tiene). */
export function etiqueta(t: TitularBot): string {
  return t.unidad ? `${t.privadaNombre} · ${t.unidad}` : t.privadaNombre;
}

/** El nombre de pila (el primer nombre). */
const pila = (nombre: string) => nombre.trim().split(/\s+/)[0] ?? '';

/** Cuota por casa: privada `por_unidad` y el titular con casa (la cuota cubre sus TAGs). */
export const porCasa = (t: TitularBot) => t.modalidad === 'por_unidad' && t.unidad !== null;

const botonMenu: Boton = { id: OPCION.menu, titulo: 'Menú' };

/** El menú (guion b02, "Menú (lista)"): solo lo que existe en la T-1; «Cambiar de casa» solo con más de una. */
export function menu(t: TitularBot, varios: boolean, encabezado?: string): Respuesta {
  const filas: Fila[] = [
    { id: OPCION.adeudo, titulo: 'Ver lo que debo', descripcion: porCasa(t) ? 'Tu cuota, montos y fechas' : 'Tus TAGs, montos y fechas' },
    { id: OPCION.oficina, titulo: 'Hablar con la oficina', descripcion: 'Te contesta una persona' },
    ...(varios ? [{ id: OPCION.cambiar, titulo: 'Cambiar de casa', descripcion: `Ahora: ${etiqueta(t)}` }] : []),
  ];
  const texto = `${encabezado ? `${encabezado}\n\n` : ''}*${etiqueta(t)}*\n¿Qué quieres hacer?`;
  return {
    tipo: 'lista', texto: corta(texto, LARGO_CUERPO), boton: 'Ver opciones', seccion: 'Opciones', pie: 'Escribe MENU para volver aquí.',
    filas: filas.slice(0, MAX_FILAS).map((f) => ({ id: f.id, titulo: corta(f.titulo, LARGO_FILA), descripcion: corta(f.descripcion ?? '', LARGO_DESCRIPCION) })),
  };
}

/** Tras elegir la casa: «Listo: *Demo Norte · CR-114*.» y el menú. */
function menuElegido(t: TitularBot, varios: boolean): Respuesta {
  const m = menu(t, varios) as Extract<Respuesta, { tipo: 'lista' }>;
  return { ...m, texto: `Listo: *${etiqueta(t)}*.\n¿Qué quieres hacer?` };
}

/** La descripción de una casa en «Elegir casa»: el titular y sus TAGs, o «cuota por casa». */
function descripcionCasa(t: TitularBot): string {
  const cobro = porCasa(t) ? 'cuota por casa' : t.tags === 1 ? '1 TAG' : `${t.tags} TAGs`;
  return `${t.nombre} · ${cobro}`;
}

/** Guion b02, «Elegir casa»: `Privada · casa` y en la descripción el titular con sus TAGs (o «cuota por casa»). */
function listaCasas(activos: TitularBot[], texto: string): { respuesta: Respuesta; opciones: string[] } {
  const visibles = activos.slice(0, MAX_FILAS);
  const filas = visibles.map((t, i) => ({ id: OPCION.titular(i), titulo: corta(etiqueta(t), LARGO_FILA), descripcion: corta(descripcionCasa(t), LARGO_DESCRIPCION) }));
  const extra = activos.length > MAX_FILAS ? TEXTO.muchasCasas : '';
  return { respuesta: { tipo: 'lista', texto: `${texto}${extra}`, boton: 'Elegir casa', seccion: 'Tus casas', filas }, opciones: visibles.map((t) => t.id) };
}

/** «Hola, Mariana.» si todas sus casas son del mismo nombre de pila; si no, «Hola.». */
function saludo(activos: TitularBot[]): string {
  const nombres = new Set(activos.map((t) => pila(t.nombre)));
  return nombres.size === 1 ? `Hola, ${[...nombres][0]}.` : 'Hola.';
}

/** Las privadas (sin repetir) de unos titulares: «Demo Sur» o «Demo Sur y Demo Norte». */
function privadas(ts: TitularBot[]): string {
  const xs = [...new Set(ts.map((t) => t.privadaNombre))];
  return xs.length <= 1 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} y ${xs[xs.length - 1]}`;
}

/**
 * Un paso de la conversación. `ahora` es la hora del servidor al procesar el entrante.
 * - Sin titulares: "no registrado" una vez cada 24 h; si no, silencio.
 * - Con titulares pero ninguno en una privada con el bot encendido (AC-13, Q11): «Por ahora los trámites de <privada> no se hacen por aquí»
 *   una vez cada 24 h; nada más (ni ALTA ni botones) y sin tocar el estado. BAJA y STOP sí valen (N-a): el aviso de la 021 dice "escribe
 *   BAJA" aunque la privada no tenga el bot.
 * - BAJA (o STOP) vale siempre (también con el bot callado o apagado) y da de baja los avisos de TODOS los titulares del celular (el
 *   consentimiento es del número, guion b09). ALTA solo cambia los de sus titulares con el bot encendido.
 * - Con la oficina (24 h) solo contesta a MENU, BAJA y ALTA.
 * - 30 min sin escribir: vuelve a empezar (saludo y menú).
 */
export function conversar(previa: Conversacion, e: Entrada, titulares: TitularBot[], ahora: Date): Paso {
  const iso = ahora.toISOString();
  const base: Conversacion = { ...previa, ultimoEntranteEn: iso };
  const paso = (conversacion: Conversacion, respuestas: Respuesta[], efecto: Efecto | null = null): Paso => ({ conversacion, respuestas, efecto, apagado: false });
  const yaAvisado = (en: string | null) => en !== null && ahora.getTime() - new Date(en).getTime() < REAVISO_SIN_REGISTRO_MS;

  if (titulares.length === 0) {
    const c: Conversacion = { ...base, estado: 'inicio', titularId: null, opciones: [] };
    if (yaAvisado(previa.sinRegistroAvisadoEn)) return paso(c, []);
    return paso({ ...c, sinRegistroAvisadoEn: iso }, [{ tipo: 'texto', texto: TEXTO.sinRegistro }]);
  }
  const activos = titulares.filter((t) => t.botActivo);
  const cmd = e.tipo === 'texto' ? comando(e.texto) : null;
  const baja = cmd === 'baja' || cmd === 'stop';
  const bajaDeTodos: Efecto = { tipo: 'avisos', acepta: false, titularIds: titulares.map((t) => t.id) };
  if (activos.length === 0) {
    // N-a: BAJA se aplica y se confirma siempre; la conversación sigue sin cambiar (AC-13).
    if (baja) return { conversacion: previa, respuestas: [{ tipo: 'texto', texto: TEXTO.bajaApagado }], efecto: bajaDeTodos, apagado: true };
    // AC-13: el bot no existe para esta privada; no se registra la actividad ni cambia el estado.
    if (yaAvisado(previa.apagadoAvisadoEn)) return { conversacion: previa, respuestas: [], efecto: null, apagado: true };
    return { conversacion: { ...previa, apagadoAvisadoEn: iso }, respuestas: [{ tipo: 'texto', texto: TEXTO.apagado(privadas(titulares)) }], efecto: null, apagado: true };
  }

  if (baja) return paso(base, [{ tipo: 'botones', texto: TEXTO.baja, botones: [botonMenu] }], bajaDeTodos);
  if (cmd === 'alta') {
    const texto = activos.some((t) => t.avisosActivos) ? TEXTO.alta : `${TEXTO.alta}\n\n${TEXTO.altaSinAvisos}`;
    return paso(base, [{ tipo: 'botones', texto, botones: [botonMenu] }], { tipo: 'avisos', acepta: true, titularIds: activos.map((t) => t.id) });
  }
  const pideMenu = cmd === 'menu' || (e.tipo === 'opcion' && e.id === OPCION.menu);

  const callado = previa.estado === 'con_oficina' && previa.calladoHasta !== null && new Date(previa.calladoHasta) > ahora;
  if (callado && !pideMenu) return paso(base, []);

  const inactivo = previa.ultimoEntranteEn !== null && ahora.getTime() - new Date(previa.ultimoEntranteEn).getTime() > INACTIVIDAD_MS;
  let c: Conversacion = inactivo || previa.estado === 'con_oficina' ? { ...base, estado: 'inicio', opciones: [], calladoHasta: null, titularId: inactivo ? null : previa.titularId } : base;
  const varios = activos.length > 1;
  // El titular elegido solo vale mientras siga siendo de este celular y con el bot encendido.
  let titular = activos.find((t) => t.id === c.titularId) ?? (varios ? null : activos[0]);
  if (!titular && c.titularId) c = { ...c, titularId: null };

  if (c.estado === 'elegir_titular' && e.tipo === 'opcion' && e.id.startsWith('titular:')) {
    const elegido = activos.find((t) => t.id === c.opciones[Number(e.id.slice('titular:'.length))]);
    if (elegido) return paso({ ...c, estado: 'menu', titularId: elegido.id, opciones: [] }, [menuElegido(elegido, varios)]);
  }

  const pideCambiar = e.tipo === 'opcion' && e.id === OPCION.cambiar && varios;
  if (!titular || pideCambiar) {
    if (c.estado === 'elegir_titular' && !pideCambiar) {
      const l = listaCasas(activos, TEXTO.elegirOtraVez);
      return paso({ ...c, opciones: l.opciones }, [l.respuesta]);
    }
    const l = listaCasas(activos, TEXTO.elegir(saludo(activos), activos.length));
    return paso({ ...c, estado: 'elegir_titular', titularId: null, opciones: l.opciones }, [l.respuesta]);
  }
  titular = titular as TitularBot;
  c = { ...c, titularId: titular.id };

  // Un botón del menú (o de una plantilla de aviso) vale desde cualquier estado; un texto en `inicio` o MENU muestran el menú.
  if (e.tipo === 'opcion') {
    switch (e.id) {
      case OPCION.adeudo:
        return paso({ ...c, estado: 'menu' }, [], { tipo: 'ver_adeudo', titularId: titular.id, varios });
      case OPCION.oficina:
        return paso({ ...c, estado: 'con_oficina', calladoHasta: new Date(ahora.getTime() + CALLA_OFICINA_MS).toISOString() }, [{ tipo: 'texto', texto: TEXTO.oficina }]);
      case OPCION.pagar:
        return paso({ ...c, estado: 'menu' }, [{ tipo: 'texto', texto: TEXTO.pagarPronto }, menu(titular, varios)]);
    }
  }
  if (c.estado === 'inicio' || pideMenu) {
    return paso({ ...c, estado: 'menu', opciones: [] }, [menu(titular, varios, `${saludo([titular])} Soy el asistente de pagos de tu privada.`)]);
  }
  if (cmd === 'hablar' || cmd === 'oficina') {
    return paso({ ...c, estado: 'con_oficina', calladoHasta: new Date(ahora.getTime() + CALLA_OFICINA_MS).toISOString() }, [{ tipo: 'texto', texto: TEXTO.oficina }]);
  }
  return paso({ ...c, estado: 'menu' }, [menu(titular, varios, TEXTO.noEntendi)]);
}

/** Un concepto de lo que se cobraría, como lo cuenta la caja (`vistaPrevia`). */
export interface ConceptoBot {
  /** `TAG 10000001`, o nulo para la cuota de la casa. */
  tag: string | null;
  desdeMes: string;
  hastaMes: string;
  importeCentavos: number;
}

/** "Ver lo que debo" (spec 022, Q3; guion b03), del borrador compartido con el aviso (`monto.ts#borradorAPagar`). */
export interface AdeudoBot {
  variante: 'debe' | 'por_vencer' | 'al_corriente';
  /** Lo que se cobraría hoy (0 si está al corriente y no hay nada que ofrecer). */
  totalCentavos: number;
  conceptos: ConceptoBot[];
  /** Al corriente sin monto: el periodo desde el que le toca pagar. */
  siguiente: string | null;
  /** Lo por vencer: el último día al corriente del periodo que vence y el último para pagar (las fechas del aviso 1). */
  venceEl: string | null;
  ultimoDia: string | null;
}

const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const DIAS = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
/** `2026-12` → `dic 2026`. */
export function mesBot(m: string): string {
  const [a, mm] = m.split('-');
  return `${MESES[Number(mm) - 1]} ${a}`;
}
/** `2026-12-15` → `mar 15 dic`. */
export function diaBot(f: string): string {
  const [a, m, d] = f.split('-').map(Number);
  return `${DIAS[new Date(Date.UTC(a, m - 1, d)).getUTCDay()]} ${d} ${MESES[m - 1]}`;
}
/** Centavos → `$1,234.50`. */
export function pesosBot(centavos: number): string {
  const c = Math.max(0, Math.round(centavos));
  return `$${Math.floor(c / 100).toLocaleString('en-US')}.${String(c % 100).padStart(2, '0')}`;
}

/** Regla del botón de pago (T-5): «Pagar $X» si cabe en 20 caracteres; si no, «Pagar». El monto nunca viaja en el payload. */
export function botonPago(verbo: 'Pagar' | 'Adelantar', centavos: number): Boton {
  const largo = `${verbo} ${pesosBot(centavos)}`;
  return { id: OPCION.pagar, titulo: largo.length <= LARGO_BOTON ? largo : verbo === 'Pagar' ? 'Pagar' : 'Adelantar pago' };
}

/**
 * La respuesta de "Ver lo que debo" (guion b03); `adeudo` nulo si no se pudo calcular. Siempre termina con una acción (botones o menú).
 * - `debe`: un bloque por TAG o por la casa y «Por aquí se paga todo lo que debes.»
 * - `por_vencer`: «Por vencer:», los bloques, el total y las fechas del aviso 1; no dice «estás al corriente».
 * - `al_corriente`: «Estás al corriente» y, si queda algo del periodo que vence, «Tu próximo pago es…» con [Adelantar]; si no, «Tu
 *   siguiente pago es <mes>» sin botón de pago.
 */
export function respuestasAdeudo(t: TitularBot, varios: boolean, adeudo: AdeudoBot | null | 'nada'): Respuesta[] {
  if (adeudo === null) return [menu(t, varios, TEXTO.sinSaldo)];
  const cabeza = `*${etiqueta(t)}*`;
  if (adeudo === 'nada') return [{ tipo: 'botones', texto: `${cabeza}\n\nEstás al corriente y no tienes pagos pendientes.`, botones: [botonMenu] }];
  const total = pesosBot(adeudo.totalCentavos);
  const periodo = (x: ConceptoBot) => (x.desdeMes === x.hastaMes ? mesBot(x.desdeMes) : `${mesBot(x.desdeMes)} a ${mesBot(x.hastaMes)}`);
  const bloques = adeudo.conceptos.map((x) => `${x.tag ? `*${x.tag}*` : 'Cuota de la casa'}\n${periodo(x)} · ${pesosBot(x.importeCentavos)}`).join('\n\n');
  const responder = (texto: string, botones: Boton[]): Respuesta[] => [{ tipo: 'botones', texto: corta(texto, LARGO_CUERPO), botones: [...botones, botonMenu] }];

  if (adeudo.variante === 'debe' && adeudo.totalCentavos > 0) {
    return responder(`${cabeza}\n\n${bloques}\n\n*Total: ${total}*\nPor aquí se paga todo lo que debes.`, [botonPago('Pagar', adeudo.totalCentavos)]);
  }
  if (adeudo.variante === 'por_vencer' && adeudo.totalCentavos > 0) {
    const fechas = adeudo.venceEl && adeudo.ultimoDia ? `\nVence el *${diaBot(adeudo.venceEl)}*. Puedes pagar hasta el ${diaBot(adeudo.ultimoDia)}.` : '';
    return responder(`${cabeza}\n\nPor vencer:\n${bloques}\n\n*Total: ${total}*${fechas}`, [botonPago('Pagar', adeudo.totalCentavos)]);
  }
  if (adeudo.totalCentavos > 0 && adeudo.conceptos.length > 0) {
    const vence = adeudo.venceEl ? ` Vence el ${diaBot(adeudo.venceEl)}.` : '';
    return responder(`${cabeza}\n\nEstás al corriente.\n\nTu próximo pago es *${mesBot(adeudo.conceptos[0].desdeMes)}: ${total}*.${vence} Si quieres, lo puedes adelantar.`, [botonPago('Adelantar', adeudo.totalCentavos)]);
  }
  const siguiente = adeudo.siguiente ? `\n\nTu siguiente pago es *${mesBot(adeudo.siguiente)}*.` : '';
  return responder(`${cabeza}\n\nEstás al corriente.${siguiente}`, []);
}
