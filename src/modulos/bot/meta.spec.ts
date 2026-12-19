import type { Respuesta } from '../../core/bot-conversacion';
import { mensajeGraph } from './graph';
import { entrantesDe } from './meta';

const webhook = (value: object, field = 'messages') => ({ object: 'whatsapp_business_account', entry: [{ id: 'waba', changes: [{ field, value }] }] });
const metadata = { display_phone_number: '52 871 555 0000', phone_number_id: '123' };

describe('entrantesDe: el webhook de Meta (spec 022)', () => {
  it('texto, botón, lista y respuesta de plantilla; la identidad sale del from (521 o 52)', () => {
    const v = {
      metadata,
      messages: [
        { from: '5218711234567', id: 'w1', type: 'text', text: { body: 'hola' } },
        { from: '528711234567', id: 'w2', type: 'interactive', interactive: { type: 'button_reply', button_reply: { id: 'menu:adeudo', title: 'Ver' } } },
        { from: '528711234567', id: 'w3', type: 'interactive', interactive: { type: 'list_reply', list_reply: { id: 'titular:1', title: 'X' } } },
        { from: '528711234567', id: 'w4', type: 'button', button: { payload: 'menu:pagar', text: 'Pagar' } },
        { from: '528711234567', id: 'w5', type: 'image', image: { id: 'media' } },
        { from: '15551234567', id: 'w6', type: 'text', text: { body: 'de EUA' } },
      ],
    };
    expect(entrantesDe(webhook(v))).toEqual([
      { wamid: 'w1', waId: '5218711234567', celular: '8711234567', entrada: { tipo: 'texto', texto: 'hola' }, opcion: null },
      { wamid: 'w2', waId: '528711234567', celular: '8711234567', entrada: { tipo: 'opcion', id: 'menu:adeudo' }, opcion: 'menu:adeudo' },
      { wamid: 'w3', waId: '528711234567', celular: '8711234567', entrada: { tipo: 'opcion', id: 'titular:1' }, opcion: 'titular:1' },
      { wamid: 'w4', waId: '528711234567', celular: '8711234567', entrada: { tipo: 'opcion', id: 'menu:pagar' }, opcion: 'menu:pagar' },
      { wamid: 'w5', waId: '528711234567', celular: '8711234567', entrada: { tipo: 'otro' }, opcion: null },
      { wamid: 'w6', waId: '15551234567', celular: null, entrada: { tipo: 'texto', texto: 'de EUA' }, opcion: null },
    ]);
  });

  it('ignora estados, ecos (del número del negocio o smb_message_echoes), otros objetos y basura', () => {
    expect(entrantesDe(webhook({ metadata, statuses: [{ id: 'w1', status: 'read' }] }))).toEqual([]);
    expect(entrantesDe(webhook({ metadata, messages: [{ from: '528715550000', id: 'w1', type: 'text', text: { body: 'eco' } }] }))).toEqual([]);
    expect(entrantesDe(webhook({ metadata, message_echoes: [{ from: '528715550000', id: 'w1' }] }, 'smb_message_echoes'))).toEqual([]);
    expect(entrantesDe({ object: 'page', entry: [] })).toEqual([]);
    for (const basura of [null, 'x', [], { object: 'whatsapp_business_account', entry: 'x' }, webhook({ messages: [{ id: 'w', type: 'text' }, null, { from: '528711234567', type: 'text' }] })]) expect(entrantesDe(basura)).toEqual([]);
    expect(entrantesDe(webhook({ messages: [{ from: '528711234567', id: 'w', type: 'text', text: {} }, { from: '528711234567', id: 'w2', type: 'interactive', interactive: {} }, { from: '528711234567', id: 'w3', type: 'button', button: {} }] })).map((x) => x.entrada)).toEqual([{ tipo: 'otro' }, { tipo: 'otro' }, { tipo: 'otro' }]);
  });
});

describe('mensajeGraph', () => {
  const to = '5218711234567';
  it('arma cada tipo listo para la Graph API', () => {
    const r: Respuesta[] = [
      { tipo: 'texto', texto: 'hola' },
      { tipo: 'botones', texto: 'menú', botones: [{ id: 'a', titulo: 'A' }] },
      { tipo: 'lista', texto: 'elige', boton: 'Elegir', seccion: 'Tus casas', filas: [{ id: 'f', titulo: 'F', descripcion: 'd' }, { id: 'g', titulo: 'G' }] },
      { tipo: 'lista', texto: 'menú', boton: 'Ver opciones', seccion: 'Opciones', pie: 'Escribe MENU', filas: [{ id: 'f', titulo: 'F' }] },
      { tipo: 'documento', nombre: 'ticket.pdf', url: 'https://x/t.pdf', texto: 'Tu ticket' },
      { tipo: 'documento', nombre: 'ticket.pdf', url: 'https://x/t.pdf' },
    ];
    const base = { messaging_product: 'whatsapp', recipient_type: 'individual', to };
    expect(r.map((x) => mensajeGraph(to, x))).toEqual([
      { ...base, type: 'text', text: { body: 'hola', preview_url: false } },
      { ...base, type: 'interactive', interactive: { type: 'button', body: { text: 'menú' }, action: { buttons: [{ type: 'reply', reply: { id: 'a', title: 'A' } }] } } },
      { ...base, type: 'interactive', interactive: { type: 'list', body: { text: 'elige' }, action: { button: 'Elegir', sections: [{ title: 'Tus casas', rows: [{ id: 'f', title: 'F', description: 'd' }, { id: 'g', title: 'G' }] }] } } },
      { ...base, type: 'interactive', interactive: { type: 'list', body: { text: 'menú' }, footer: { text: 'Escribe MENU' }, action: { button: 'Ver opciones', sections: [{ title: 'Opciones', rows: [{ id: 'f', title: 'F' }] }] } } },
      { ...base, type: 'document', document: { link: 'https://x/t.pdf', filename: 'ticket.pdf', caption: 'Tu ticket' } },
      { ...base, type: 'document', document: { link: 'https://x/t.pdf', filename: 'ticket.pdf' } },
    ]);
  });
});
