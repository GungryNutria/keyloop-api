import type { INestApplication } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { Client } from 'pg';
import request from 'supertest';
import { firmar } from '../src/comun/bot-firma';
import { appHttp, baseAislada, idsF1 } from './arnes';

const RUTA = '/api/v1/bot/entrantes';
const TOKEN = 'token-del-bot-e2e';
const SECRETO = 'app-secret-e2e';
const MARIA = '5218710000001'; // wa_id con el 1 viejo de México: 8710000001

let n = 0;
const wamid = () => `wamid.e2e.${++n}`;
const webhook = (mensajes: object[], extra: object = {}) => ({
  object: 'whatsapp_business_account',
  entry: [{ id: 'waba', changes: [{ field: 'messages', value: { messaging_product: 'whatsapp', metadata: { display_phone_number: '528715550000', phone_number_id: '1' }, messages: mensajes, ...extra } }] }],
});
const texto = (from: string, body: string, id = wamid()) => ({ from, id, timestamp: '1', type: 'text', text: { body } });
const boton = (from: string, idOpcion: string, id = wamid()) => ({ from, id, timestamp: '1', type: 'interactive', interactive: { type: 'button_reply', button_reply: { id: idOpcion, title: 'x' } } });

/**
 * Spec 022, T-1 de punta a punta: la API recibe el webhook crudo que reenvía n8n, verifica la firma, quita duplicados, conversa y contesta
 * los mensajes listos para la Graph API. Demo Norte con el bot encendido; María (8710000001) es residente ahí.
 */
describe('bot de WhatsApp: entrantes (spec 022, T-1)', () => {
  let base: Awaited<ReturnType<typeof baseAislada>>;
  let app: INestApplication;
  let admin: Client;
  const ids = () => idsF1();

  const enviar = (payload: object | string, o: { firma?: string; token?: string | null; xff?: string } = {}) => {
    const cuerpo = typeof payload === 'string' ? payload : JSON.stringify(payload);
    let r = request(app.getHttpServer()).post(RUTA).set('Content-Type', 'application/json').set('X-Hub-Signature-256', o.firma ?? firmar(cuerpo, SECRETO));
    if (o.token !== null) r = r.set('Authorization', `Bearer ${o.token ?? TOKEN}`);
    if (o.xff) r = r.set('X-Forwarded-For', o.xff);
    return r.send(cuerpo);
  };
  const entrantes = async () => (await admin.query('SELECT count(*)::int AS n FROM bot_entrantes')).rows[0].n as number;
  const conversacion = async (celular: string) => (await admin.query('SELECT estado, contexto, version, silenciado_hasta FROM bot_conversaciones WHERE celular = $1', [celular])).rows[0];

  beforeAll(async () => {
    base = await baseAislada();
    Object.assign(process.env, { BOT_MODO: 'activo', BOT_TOKENS_SHA256: createHash('sha256').update(TOKEN).digest('hex'), WHATSAPP_APP_SECRET: SECRETO });
    app = await appHttp(base.urlApp);
    admin = new Client({ connectionString: base.urlAdmin });
    await admin.connect();
    await admin.query('UPDATE privadas SET bot_activo = true WHERE id = $1', [ids().privadas.norte]);
  });
  afterAll(async () => {
    for (const v of ['BOT_MODO', 'BOT_TOKENS_SHA256', 'WHATSAPP_APP_SECRET']) delete process.env[v];
    await admin?.end();
    await app?.close();
    await base?.destruir();
  });

  it('AC-1: firma inválida (otro secreto, cuerpo alterado o sin firma) es 401 y no guarda nada; sin token 401; por el proxy público 403', async () => {
    const p = webhook([texto(MARIA, 'hola')]);
    const cuerpo = JSON.stringify(p);
    for (const firma of [firmar(cuerpo, 'otro-secreto'), firmar(`${cuerpo} `, SECRETO), '']) {
      const r = await enviar(p, { firma });
      expect([r.status, r.body.codigo]).toEqual([401, 'FIRMA_INVALIDA']);
    }
    expect((await enviar(p, { token: null })).status).toBe(401);
    expect((await enviar(p, { token: 'otro' })).status).toBe(401);
    expect((await enviar(p, { xff: '203.0.113.9' })).status).toBe(403);
    expect(await entrantes()).toBe(0);
  });

  it('un saludo de María: el menú listo para la Graph API, al wa_id que escribió; se guarda sin el texto', async () => {
    const r = await enviar(webhook([texto(MARIA, 'hola, ¿cuánto debo?')]));
    expect(r.status).toBe(200);
    expect(r.body.mensajes).toEqual([
      expect.objectContaining({
        messaging_product: 'whatsapp', to: MARIA, type: 'interactive',
        interactive: expect.objectContaining({ type: 'button', action: { buttons: [{ type: 'reply', reply: { id: 'menu:adeudo', title: 'Ver lo que debo' } }, { type: 'reply', reply: { id: 'menu:oficina', title: 'Hablar con oficina' } }] } }),
      }),
    ]);
    const filas = (await admin.query("SELECT * FROM bot_entrantes WHERE celular = '8710000001'")).rows;
    expect(filas).toEqual([expect.objectContaining({ celular: '8710000001', tipo: 'texto', opcion: null })]);
    expect(JSON.stringify(filas)).not.toContain('cuánto');
    expect(await conversacion('8710000001')).toMatchObject({ estado: 'menu', contexto: expect.objectContaining({ titularId: ids().titulares.maria }) });
  });

  it('AC-2: el mismo wamid otra vez (reenvío de n8n o de Meta) no se procesa ni se contesta', async () => {
    const m = texto(MARIA, 'otra vez');
    const primero = await enviar(webhook([m]));
    const antes = await conversacion('8710000001');
    const otra = await enviar(webhook([m]));
    expect([otra.status, otra.body.mensajes]).toEqual([200, []]);
    expect(primero.body.mensajes).toHaveLength(1);
    expect((await conversacion('8710000001')).version).toBe(antes.version);
  });

  it('ver lo que debo: el adeudo con la cuenta de la caja y el menú', async () => {
    const r = await enviar(webhook([boton(MARIA, 'menu:adeudo')]));
    expect(r.body.mensajes).toHaveLength(2);
    expect(r.body.mensajes[0]).toMatchObject({ type: 'text', text: { body: expect.stringMatching(/^(Debes|Estás al corriente\. Tu próxima mensualidad es de) \$[\d,]+\.\d{2}:\n• TAG \d+: /) } });
    expect(r.body.mensajes[0].text.body).toContain('Paga en la caja de tu privada.');
    expect(r.body.mensajes[1]).toMatchObject({ type: 'interactive' });
  });

  it('ALTA y BAJA: consentimiento con origen whatsapp y bitácora con autor del sistema; la ficha de caja lo ve', async () => {
    const maria = ids().titulares.maria;
    expect((await enviar(webhook([texto(MARIA, 'ALTA')]))).body.mensajes[0].text.body).toContain('te mandaremos avisos');
    expect((await admin.query('SELECT acepta, origen, celular FROM avisos_whatsapp WHERE titular_id = $1', [maria])).rows).toEqual([{ acepta: true, origen: 'whatsapp', celular: '8710000001' }]);
    await enviar(webhook([texto(MARIA, 'baja')]));
    await enviar(webhook([texto(MARIA, 'Baja')])); // ya estaba de baja: no escribe otra vez
    expect((await admin.query('SELECT acepta, origen FROM avisos_whatsapp WHERE titular_id = $1', [maria])).rows).toEqual([{ acepta: false, origen: 'whatsapp' }]);
    const log = (await admin.query("SELECT autor_sistema, usuario_id, antes, despues FROM bitacora WHERE entidad_id = $1 AND accion = 'avisos_whatsapp' ORDER BY en", [maria])).rows;
    expect(log).toEqual([
      { autor_sistema: 'whatsapp', usuario_id: null, antes: { acepta: false }, despues: { acepta: true, origen: 'whatsapp' } },
      { autor_sistema: 'whatsapp', usuario_id: null, antes: { acepta: true }, despues: { acepta: false, origen: 'whatsapp' } },
    ]);
  });

  it('hablar con la oficina: el bot calla (24 h) hasta que escriba MENU', async () => {
    expect((await enviar(webhook([boton(MARIA, 'menu:oficina')]))).body.mensajes[0].text.body).toContain('oficina');
    expect((await enviar(webhook([texto(MARIA, 'hola?')]))).body.mensajes).toEqual([]);
    expect((await enviar(webhook([texto(MARIA, 'menu')]))).body.mensajes).toEqual([expect.objectContaining({ type: 'interactive' })]);
  });

  it('AC-13: un residente de una privada con el bot apagado no recibe nada; un celular desconocido, "no registrado" una vez', async () => {
    const norte = ids().privadas.norte;
    const antes = await conversacion('8710000001');
    await admin.query('UPDATE privadas SET bot_activo = false WHERE id = $1', [norte]);
    try {
      for (const m of [texto(MARIA, 'hola'), texto(MARIA, 'ALTA'), boton(MARIA, 'menu:adeudo')]) expect((await enviar(webhook([m]))).body.mensajes).toEqual([]);
      expect(await conversacion('8710000001')).toEqual(antes);
    } finally {
      await admin.query('UPDATE privadas SET bot_activo = true WHERE id = $1', [norte]);
    }
    const desconocido = await enviar(webhook([texto('528719999999', 'hola')]));
    expect(desconocido.body.mensajes[0].text.body).toContain('no está registrado');
    expect((await enviar(webhook([texto('528719999999', 'hola?')]))).body.mensajes).toEqual([]);
  });

  it('estados, ecos y números que no son de México no se guardan ni se contestan', async () => {
    const antes = await entrantes();
    const r = await enviar(webhook([texto('528715550000', 'eco'), texto('15551234567', 'hi')], { statuses: [{ id: 'x', status: 'read' }] }));
    expect([r.status, r.body.mensajes]).toEqual([200, []]);
    expect((await enviar(webhook([], { statuses: [{ id: 'y', status: 'delivered' }] }))).body.mensajes).toEqual([]);
    expect(await entrantes()).toBe(antes);
  });

  it('más de 30 mensajes en 10 minutos: el 31 ya no se contesta y queda silenciado 1 h', async () => {
    const { titulares } = ids();
    await admin.query(
      `INSERT INTO titulares (empresa_id, privada_id, tipo, nombre, busqueda, unidad_id, tenencia, celular)
       SELECT empresa_id, privada_id, 'residente', 'Insistente', 'insistente', unidad_id, 'inquilino', '8719990001' FROM titulares WHERE id = $1`,
      [titulares.maria],
    );
    for (let i = 0; i < 30; i++) expect((await enviar(webhook([texto('528719990001', `hola ${i}`)]))).body.mensajes).toHaveLength(1);
    expect((await enviar(webhook([texto('528719990001', 'hola 31')]))).body.mensajes).toEqual([]);
    expect((await conversacion('8719990001')).silenciado_hasta).not.toBeNull();
    expect((await enviar(webhook([texto('528719990001', 'MENU')]))).body.mensajes).toEqual([]);
  });

  it('cuerpo que no es JSON (bien firmado): 400', async () => {
    expect((await enviar('no-json')).status).toBe(400);
  });
});
