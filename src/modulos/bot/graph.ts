import type { Respuesta } from '../../core/bot-conversacion';

/**
 * Una respuesta del bot como el cuerpo listo para `POST /{numero}/messages` de la Graph API (spec 022): n8n solo lo entrega, sin armarlo.
 * `to` es el `wa_id` del entrante.
 */
export function mensajeGraph(to: string, r: Respuesta): Record<string, unknown> {
  const base = { messaging_product: 'whatsapp', recipient_type: 'individual', to };
  switch (r.tipo) {
    case 'texto':
      return { ...base, type: 'text', text: { body: r.texto, preview_url: false } };
    case 'botones':
      return {
        ...base, type: 'interactive',
        interactive: { type: 'button', body: { text: r.texto }, action: { buttons: r.botones.map((b) => ({ type: 'reply', reply: { id: b.id, title: b.titulo } })) } },
      };
    case 'lista':
      return {
        ...base, type: 'interactive',
        interactive: {
          type: 'list', body: { text: r.texto }, ...(r.pie ? { footer: { text: r.pie } } : {}),
          action: { button: r.boton, sections: [{ title: r.seccion, rows: r.filas.map((f) => ({ id: f.id, title: f.titulo, ...(f.descripcion ? { description: f.descripcion } : {}) })) }] },
        },
      };
    case 'documento':
      return { ...base, type: 'document', document: { link: r.url, filename: r.nombre, ...(r.texto ? { caption: r.texto } : {}) } };
  }
}
