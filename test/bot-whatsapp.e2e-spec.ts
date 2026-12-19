import { Logger, type INestApplication } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { Client } from 'pg';
import request from 'supertest';
import { firmar } from '../src/comun/bot-firma';
import { RecordatoriosJob } from '../src/modulos/recordatorios/recordatorios.job';
import { appHttp, baseAislada, entrar, idsF1 } from './arnes';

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
        interactive: {
          type: 'list', body: { text: 'Hola, María. Soy el asistente de pagos de tu privada.\n\n*Demo Norte · UNO-A-101*\n¿Qué quieres hacer?' }, footer: { text: 'Escribe MENU para volver aquí.' },
          action: {
            button: 'Ver opciones',
            sections: [{ title: 'Opciones', rows: [{ id: 'menu:adeudo', title: 'Ver lo que debo', description: 'Tus TAGs, montos y fechas' }, { id: 'menu:oficina', title: 'Hablar con la oficina', description: 'Te contesta una persona' }] }],
          },
        },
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

  it('ver lo que debo: María debe (5-dic-2026): un bloque por TAG, el total de la caja y [Pagar $X] [Menú]', async () => {
    const r = await enviar(webhook([boton(MARIA, 'menu:adeudo')]));
    expect(r.body.mensajes).toHaveLength(1);
    const cuerpo = r.body.mensajes[0].interactive.body.text as string;
    expect(cuerpo).toMatch(/^\*Demo Norte · UNO-A-101\*\n\n(\*TAG 1000000[12]\*\n[a-z]{3} 2026( a [a-z]{3} 2026)? · \$[\d,]+\.\d{2}\n\n){2}\*Total: \$[\d,]+\.\d{2}\*\nPor aquí se paga todo lo que debes\.$/);
    const total = /\*Total: (\$[\d,]+\.\d{2})\*/.exec(cuerpo)?.[1];
    expect(r.body.mensajes[0].interactive.action.buttons).toEqual([{ type: 'reply', reply: { id: 'menu:pagar', title: `Pagar ${total}` } }, { type: 'reply', reply: { id: 'menu:menu', title: 'Menú' } }]);
  });

  it('ALTA y BAJA: consentimiento con origen whatsapp y bitácora con autor del sistema; la ficha de caja lo ve', async () => {
    const maria = ids().titulares.maria;
    expect((await enviar(webhook([texto(MARIA, 'ALTA')]))).body.mensajes[0].interactive.body.text).toMatch(/^Listo, otra vez te mando un aviso antes de que venza tu pago/);
    expect((await admin.query('SELECT acepta, origen, celular FROM avisos_whatsapp WHERE titular_id = $1', [maria])).rows).toEqual([{ acepta: true, origen: 'whatsapp', celular: '8710000001' }]);
    expect((await enviar(webhook([texto(MARIA, 'Baja.')]))).body.mensajes[0].interactive.body.text).toMatch(/^Listo, ya no te mando avisos de pago/);
    await enviar(webhook([texto(MARIA, 'STOP')])); // ya estaba de baja: no escribe otra vez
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

  it('AC-13: con el bot apagado en su privada, «Por ahora los trámites de…» una vez (ni ALTA ni botones); un celular desconocido, "no registrado" una vez', async () => {
    const norte = ids().privadas.norte;
    const antes = await conversacion('8710000001');
    const avisos = async () => (await admin.query('SELECT acepta FROM avisos_whatsapp WHERE titular_id = $1', [ids().titulares.maria])).rows;
    const consentimiento = await avisos();
    await admin.query('UPDATE privadas SET bot_activo = false WHERE id = $1', [norte]);
    try {
      expect((await enviar(webhook([texto(MARIA, 'hola')]))).body.mensajes).toEqual([
        expect.objectContaining({ type: 'text', text: { body: 'Por ahora los trámites de Demo Norte no se hacen por aquí. Acude a la caja de tu privada.', preview_url: false } }),
      ]);
      for (const m of [texto(MARIA, 'ALTA'), boton(MARIA, 'menu:adeudo')]) expect((await enviar(webhook([m]))).body.mensajes).toEqual([]);
      const despues = await conversacion('8710000001');
      expect(despues).toEqual({ ...antes, contexto: { ...antes.contexto, apagadoAvisadoEn: expect.any(String) } });
      expect(await avisos()).toEqual(consentimiento);
    } finally {
      await admin.query('UPDATE privadas SET bot_activo = true WHERE id = $1', [norte]);
    }
    const desconocido = await enviar(webhook([texto('528719999999', 'hola')]));
    expect(desconocido.body.mensajes[0].text.body).toContain('No encuentro este número en ninguna privada');
    expect((await enviar(webhook([texto('528719999999', 'hola?')]))).body.mensajes).toEqual([]);
  });

  it('N-a: con el bot apagado, BAJA (o STOP) sí da de baja los avisos y lo confirma; la conversación no cambia', async () => {
    const { privadas, titulares } = ids();
    const maria = titulares.maria;
    await admin.query("UPDATE avisos_whatsapp SET acepta = true, origen = 'caja' WHERE titular_id = $1", [maria]);
    const antes = await conversacion('8710000001');
    await admin.query('UPDATE privadas SET bot_activo = false WHERE id = $1', [privadas.norte]);
    try {
      expect((await enviar(webhook([texto(MARIA, 'STOP')]))).body.mensajes).toEqual([
        expect.objectContaining({ type: 'text', text: { body: 'Listo, ya no te mando avisos de pago a este número.', preview_url: false } }),
      ]);
      expect((await admin.query('SELECT acepta, origen FROM avisos_whatsapp WHERE titular_id = $1', [maria])).rows).toEqual([{ acepta: false, origen: 'whatsapp' }]);
      const log = (await admin.query("SELECT autor_sistema, despues FROM bitacora WHERE entidad_id = $1 AND accion = 'avisos_whatsapp' ORDER BY en DESC LIMIT 1", [maria])).rows;
      expect(log).toEqual([{ autor_sistema: 'whatsapp', despues: { acepta: false, origen: 'whatsapp' } }]);
      const despues = await conversacion('8710000001');
      expect([despues.estado, despues.version]).toEqual([antes.estado, antes.version]);
    } finally {
      await admin.query('UPDATE privadas SET bot_activo = true WHERE id = $1', [privadas.norte]);
    }
  });

  it('T8: un entrante que falla sin remedio queda en bot_entrantes con error = true, se contesta «no pude…» una vez y Meta no lo reprocesa', async () => {
    // Un CHECK que falla (23514, no transitorio) al guardar la conversación de este celular.
    await admin.query(`CREATE OR REPLACE FUNCTION e2e_falla_bot() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'falla de prueba' USING ERRCODE = '23514'; END $$`);
    await admin.query("CREATE TRIGGER e2e_falla_bot BEFORE UPDATE ON bot_conversaciones FOR EACH ROW WHEN (NEW.celular = '8719990002') EXECUTE FUNCTION e2e_falla_bot()");
    try {
      const m = texto('528719990002', 'hola');
      expect((await enviar(webhook([m]))).body.mensajes).toEqual([
        expect.objectContaining({ type: 'text', text: { body: 'No pude procesar tu mensaje. Intenta de nuevo en unos minutos o escribe *MENU*.', preview_url: false } }),
      ]);
      expect((await admin.query('SELECT celular, error FROM bot_entrantes WHERE wamid = $1', [m.id])).rows).toEqual([{ celular: '8719990002', error: true }]);
      expect((await enviar(webhook([m]))).body.mensajes).toEqual([]);
    } finally {
      await admin.query('DROP TRIGGER IF EXISTS e2e_falla_bot ON bot_conversaciones');
      await admin.query('DROP FUNCTION IF EXISTS e2e_falla_bot()');
    }
  });

  it('estados, ecos y números que no son de México no se guardan ni se contestan', async () => {
    const antes = await entrantes();
    const r = await enviar(webhook([texto('528715550000', 'eco'), texto('15551234567', 'hi')], { statuses: [{ id: 'x', status: 'read' }] }));
    expect([r.status, r.body.mensajes]).toEqual([200, []]);
    expect((await enviar(webhook([], { statuses: [{ id: 'y', status: 'delivered' }] }))).body.mensajes).toEqual([]);
    expect(await entrantes()).toBe(antes);
  });

  it('P-6: 20 mensajes en 10 minutos pasan; el 21 recibe UN aviso y queda en pausa 10 min; al terminar la pausa vuelve a contestar', async () => {
    const { titulares } = ids();
    await admin.query(
      `INSERT INTO titulares (empresa_id, privada_id, tipo, nombre, busqueda, unidad_id, tenencia, celular)
       SELECT empresa_id, privada_id, 'residente', 'Insistente', 'insistente', unidad_id, 'inquilino', '8719990001' FROM titulares WHERE id = $1`,
      [titulares.maria],
    );
    for (let i = 1; i <= 20; i++) expect([i, (await enviar(webhook([texto('528719990001', `hola ${i}`)]))).body.mensajes.length]).toEqual([i, 1]);
    const antes = Date.now();
    expect((await enviar(webhook([texto('528719990001', 'hola 21')]))).body.mensajes).toEqual([
      expect.objectContaining({ type: 'text', text: { body: 'Recibí muchos mensajes seguidos. Espera *10 minutos* y escribe *MENU* para seguir.', preview_url: false } }),
    ]);
    const pausa = new Date((await conversacion('8719990001')).silenciado_hasta).getTime() - antes;
    expect(pausa).toBeGreaterThan(9.5 * 60_000);
    expect(pausa).toBeLessThan(11 * 60_000);
    expect((await enviar(webhook([texto('528719990001', 'MENU')]))).body.mensajes).toEqual([]); // un solo aviso
    // Termina la pausa: vuelve a contestar.
    await admin.query("UPDATE bot_conversaciones SET silenciado_hasta = now() - interval '1 second' WHERE celular = '8719990001'");
    expect((await enviar(webhook([texto('528719990001', 'MENU')]))).body.mensajes).toEqual([expect.objectContaining({ type: 'interactive' })]);
  });

  it('cuerpo que no es JSON (bien firmado): 400', async () => {
    expect((await enviar('no-json')).status).toBe(400);
  });
});

/**
 * Spec 022 (Q3, H1) con las dos modalidades de cobro (precedente: `recordatorios-casa.e2e-spec.ts`). Hoy 30-dic-2026, D = 1, gracia 1:
 * el periodo que vence es ene 2027. "Ver lo que debo" por vencer = EXACTAMENTE el aviso 1 que manda el job de la 021 (RECORDATORIOS_MODO
 * registro, leído del log) y la vista previa de la caja.
 * - Demo Norte por casa: María (UNO-A-101, con 2 TAGs que cubre la casa) y la casa UNO-C-1 (sin TAGs), pagadas hasta dic.
 * - Demo Sur por TAG: "Sur Residente" con 2 TAGs pagados hasta dic.
 * - Titular mixto: el mismo celular es UNO-C-1 en Norte (cuota por casa) y SUR-A-1 en Sur (un TAG pagado hasta dic y otro hasta nov, que
 *   debe).
 */
describe('bot de WhatsApp: ver lo que debo en las dos modalidades (spec 022, Q3)', () => {
  const V = '/api/v1';
  const CUOTA = 25000;
  const A_LAS_9 = new Date(Date.UTC(2026, 11, 30, 15));
  const MIXTA = '5218710000009';
  const SUR = '5218710000010';
  const PESOS = /\*Total: (\$[\d,]+\.\d{2})\*/;
  let base: Awaited<ReturnType<typeof baseAislada>>;
  let app: INestApplication;
  let admin: Client;
  let api: Awaited<ReturnType<typeof entrar>>['api'];
  let mixtaNorte = '';
  let mixtaSur = '';
  let surResidente = '';
  const tags: Record<string, string> = {};
  /** El total de cada aviso 1 que mandó el job: `NNNN Privada` → `$X`. */
  const avisos = new Map<string, string>();
  /** La plantilla y las variables de cada aviso 1: `NNNN Privada` → { plantilla, parametros }. */
  const plantillas = new Map<string, { plantilla: string; parametros: string[] }>();

  const enviar = (payload: object) => {
    const cuerpo = JSON.stringify(payload);
    return request(app.getHttpServer()).post(RUTA).set('Content-Type', 'application/json').set('X-Hub-Signature-256', firmar(cuerpo, SECRETO)).set('Authorization', `Bearer ${TOKEN}`).send(cuerpo);
  };
  const cuerpoDe = (m: { type: string; text?: { body: string }; interactive?: { body: { text: string } } }) => (m.type === 'text' ? m.text?.body : m.interactive?.body.text) as string;
  const verLoQueDebo = async (from: string) => {
    const r = await enviar(webhook([boton(from, 'menu:adeudo')]));
    expect(r.body.mensajes).toHaveLength(1);
    return r.body.mensajes[0];
  };
  const vistaPrevia = async (privadaId: string, borrador: object) => {
    await api.put(`${V}/sesion/privada`, { privadaId });
    const r = await api.post(`${V}/cobro/vista-previa`, borrador);
    expect(r.status).toBe(200);
    return r.body.totalCentavos as number;
  };
  const pesos = (c: number) => `$${Math.floor(c / 100).toLocaleString('en-US')}.${String(c % 100).padStart(2, '0')}`;

  beforeAll(async () => {
    base = await baseAislada();
    Object.assign(process.env, { BOT_MODO: 'activo', BOT_TOKENS_SHA256: createHash('sha256').update(TOKEN).digest('hex'), WHATSAPP_APP_SECRET: SECRETO, RECORDATORIOS_MODO: 'registro' });
    app = await appHttp(base.urlApp, '2026-12-30');
    admin = new Client({ connectionString: base.urlAdmin });
    await admin.connect();
    const { privadas, titulares } = idsF1();
    api = (await entrar(app, 'admin.demo')).api;
    await api.put(`${V}/sesion/privada`, { privadaId: privadas.norte });
    const tarifa = await api.post(`${V}/tarifas`, {
      mensualResidente: 9000, mensualProveedor: 11500, mensualPersonalEspecial: 0, cicloEscolar: 20000, nuevoTag: 20000, reposicion: 15000, portaTag: 3000,
      anualidadMesesCobrados: 12, ivaBp: 1600, mensualUnidad: CUOTA,
    });
    expect(tarifa.status).toBe(201);
    expect((await api.patch(`${V}/configuracion`, { modalidadCobro: 'por_unidad' })).status).toBe(200);
    await admin.query(
      `UPDATE privadas SET bot_activo = true, recordatorios_activos = true, aviso_plazo_activo = false, dia_inicio_periodo = 1, dias_para_pagar = 0, meses_gracia = 1, dias_aviso = 7
       WHERE id = ANY($1)`,
      [[privadas.norte, privadas.sur]],
    );
    // Norte: la casa de María y sus TAGs (su espejo) pagados hasta dic; UNO-C-1 sin TAGs, de la titular mixta.
    const casaA = (await admin.query("SELECT id FROM unidades WHERE clave = 'UNO-A-101'")).rows[0].id;
    await admin.query("UPDATE unidades SET pagado_hasta = '2026-12-01' WHERE id = $1", [casaA]);
    await admin.query("UPDATE tags SET pagado_hasta = '2026-12-01' WHERE titular_id = $1", [titulares.maria]);
    const casaC = (await admin.query(
      `INSERT INTO unidades (empresa_id, privada_id, calle_id, edificio, interior, clave, pagado_hasta)
       SELECT empresa_id, privada_id, calle_id, 'C', '1', 'UNO-C-1', '2026-12-01' FROM unidades WHERE id = $1 RETURNING id`,
      [casaA],
    )).rows[0].id;
    const residente = async (unidad: string, nombre: string, celular: string) => (await admin.query(
      `INSERT INTO titulares (empresa_id, privada_id, tipo, nombre, busqueda, unidad_id, tenencia, celular)
       SELECT empresa_id, privada_id, 'residente', $2, lower($2), id, 'propietario', $3 FROM unidades WHERE id = $1 RETURNING id`,
      [unidad, nombre, celular],
    )).rows[0].id as string;
    mixtaNorte = await residente(casaC, 'Mariana Mixta', '8710000009');
    // Sur (por TAG): una calle, dos casas y sus TAGs.
    const calle = (await admin.query(
      "INSERT INTO calles (empresa_id, privada_id, nombre, nombre_norm, clave_corta) SELECT empresa_id, id, 'Calle Sur', 'calle sur', 'SUR' FROM privadas WHERE id = $1 RETURNING id",
      [privadas.sur],
    )).rows[0].id;
    const casaSur = async (interior: string) => (await admin.query(
      "INSERT INTO unidades (empresa_id, privada_id, calle_id, edificio, interior, clave) SELECT empresa_id, privada_id, id, 'A', $2::text, 'SUR-A-' || $2::text FROM calles WHERE id = $1 RETURNING id",
      [calle, interior],
    )).rows[0].id as string;
    mixtaSur = await residente(await casaSur('1'), 'Mariana Mixta', '8710000009');
    surResidente = await residente(await casaSur('2'), 'Sur Residente', '8710000010');
    const tag = async (numero: string, titular: string, pagado: string) => {
      tags[numero] = (await admin.query(
        'INSERT INTO tags (empresa_id, privada_id, numero, titular_id, unidad_id, pagado_hasta) SELECT empresa_id, privada_id, $1, id, unidad_id, $3 FROM titulares WHERE id = $2 RETURNING id',
        [numero, titular, pagado],
      )).rows[0].id;
    };
    await tag('20000001', surResidente, '2026-12-01');
    await tag('20000002', surResidente, '2026-12-01');
    await tag('20000003', mixtaSur, '2026-12-01');
    await tag('20000004', mixtaSur, '2026-11-01');
    for (const t of [titulares.maria, mixtaNorte, mixtaSur, surResidente]) {
      await admin.query(
        "INSERT INTO avisos_whatsapp (empresa_id, privada_id, titular_id, celular, acepta, origen) SELECT empresa_id, privada_id, id, celular, true, 'caja' FROM titulares WHERE id = $1",
        [t],
      );
    }
    // El aviso 1 de hoy con el job de la 021 (modo registro: el aviso va al log con el celular enmascarado).
    const log = jest.spyOn(Logger.prototype, 'log');
    try {
      await app.get(RecordatoriosJob).correr({ ahora: A_LAS_9, pausaMs: 0 });
      for (const [msg] of log.mock.calls) {
        const m = /^aviso-recordatorio ••• ••• (\d{4}) (vence|vence_con_adeudo) (.+)$/.exec(String(msg));
        if (!m) continue;
        const parametros = m[3].split(' | ');
        avisos.set(`${m[1]} ${parametros[0]}`, parametros[parametros.length - 1]);
        plantillas.set(`${m[1]} ${parametros[0]}`, { plantilla: m[2], parametros });
      }
    } finally {
      log.mockRestore();
    }
  });
  afterAll(async () => {
    for (const v of ['BOT_MODO', 'BOT_TOKENS_SHA256', 'WHATSAPP_APP_SECRET', 'RECORDATORIOS_MODO']) delete process.env[v];
    await admin?.end();
    await app?.close();
    await base?.destruir();
  });

  it('el job mandó el aviso 1 de ene 2027 por casa y por TAG; a la mixta también en Sur, aunque ahí debe otro TAG (spec 022, decisión del Chief)', () => {
    expect([...avisos.keys()].sort()).toEqual(['0001 Demo Norte', '0009 Demo Norte', '0009 Demo Sur', '0010 Demo Sur']);
    // Sin adeudo, la plantilla de siempre con su «puedes pagar hasta» (1 feb: D = 1, gracia 1, N = 0).
    expect(plantillas.get('0010 Demo Sur')).toEqual({ plantilla: 'vence', parametros: ['Demo Sur', '1 ene 2027', '1 feb 2027', expect.stringMatching(/^\$[\d,]+\.\d{2}$/)] });
  });

  it('por casa (Demo Norte): «Por vencer» con la cuota de la casa UNA vez y ningún TAG, aunque la casa tenga 2; mismo total que el aviso 1', async () => {
    const m = await verLoQueDebo(MARIA);
    const cuerpo = cuerpoDe(m);
    expect(cuerpo).toMatch(/^\*Demo Norte · UNO-A-101\*\n\nPor vencer:\nCuota de la casa\nene 2027 · (\$[\d,]+\.\d{2})\n\n\*Total: \1\*\nVence el \*vie 1 ene\*\. Puedes pagar hasta el [a-záé]{3} \d{1,2} [a-z]{3}\.$/);
    expect(cuerpo).not.toMatch(/TAG|al corriente/i);
    const total = PESOS.exec(cuerpo)?.[1];
    expect(total).toBe(avisos.get('0001 Demo Norte'));
    const { privadas, titulares } = idsF1();
    expect(total).toBe(pesos(await vistaPrevia(privadas.norte, { titularId: titulares.maria, renglones: [], cuotaCasa: { desde: '2027-01', meses: 1 }, metodo: 'efectivo' })));
    expect(m.interactive.action.buttons.map((b: { reply: { title: string } }) => b.reply.title)).toEqual([`Pagar ${total}`, 'Menú']);
  });

  it('por TAG (Demo Sur): «Por vencer» con un bloque por TAG; mismo total que el aviso 1 y que la caja', async () => {
    const cuerpo = cuerpoDe(await verLoQueDebo(SUR));
    expect(cuerpo).toMatch(/^\*Demo Sur · SUR-A-2\*\n\nPor vencer:\n\*TAG 20000001\*\nene 2027 · \$[\d,]+\.\d{2}\n\n\*TAG 20000002\*\nene 2027 · \$[\d,]+\.\d{2}\n\n\*Total: \$[\d,]+\.\d{2}\*\nVence el /);
    expect(cuerpo).not.toMatch(/Cuota de la casa|al corriente/i);
    const total = PESOS.exec(cuerpo)?.[1];
    expect(total).toBe(avisos.get('0010 Demo Sur'));
    const renglones = ['20000001', '20000002'].map((n) => ({ tagId: tags[n], esquema: 'mensual', desde: '2027-01', meses: 1 }));
    expect(total).toBe(pesos(await vistaPrevia(idsF1().privadas.sur, { titularId: surResidente, renglones, metodo: 'tarjeta' })));
  });

  it('titular mixto: «Elegir casa» con «cuota por casa» y «2 TAGs»; en la casa, la cuota del aviso 1; en Sur debe: lo que propone la caja', async () => {
    const hola = (await enviar(webhook([texto(MIXTA, 'hola')]))).body.mensajes[0];
    expect(hola.interactive).toMatchObject({
      type: 'list', body: { text: 'Hola, Mariana. Tu número está en *2 casas*. ¿Con cuál seguimos?' },
      action: {
        button: 'Elegir casa',
        sections: [{ title: 'Tus casas', rows: [
          { id: 'titular:0', title: 'Demo Norte · UNO-C-1', description: 'Mariana Mixta · cuota por casa' },
          { id: 'titular:1', title: 'Demo Sur · SUR-A-1', description: 'Mariana Mixta · 2 TAGs' },
        ] }],
      },
    });
    const elegido = (await enviar(webhook([boton(MIXTA, 'titular:0')]))).body.mensajes[0];
    expect(elegido.interactive.body.text).toBe('Listo: *Demo Norte · UNO-C-1*.\n¿Qué quieres hacer?');
    expect(elegido.interactive.action.sections[0].rows.map((r: { title: string }) => r.title)).toEqual(['Ver lo que debo', 'Hablar con la oficina', 'Cambiar de casa']);
    const casa = cuerpoDe(await verLoQueDebo(MIXTA));
    expect(casa).toMatch(/^\*Demo Norte · UNO-C-1\*\n\nPor vencer:\nCuota de la casa\nene 2027 · (\$[\d,]+\.\d{2})\n\n\*Total: \1\*/);
    expect(PESOS.exec(casa)?.[1]).toBe(avisos.get('0009 Demo Norte'));
    expect(PESOS.exec(casa)?.[1]).toBe(pesos(await vistaPrevia(idsF1().privadas.norte, { titularId: mixtaNorte, renglones: [], cuotaCasa: { desde: '2027-01', meses: 1 }, metodo: 'efectivo' })));

    expect((await enviar(webhook([boton(MIXTA, 'menu:cambiar')]))).body.mensajes[0].interactive.action.button).toBe('Elegir casa');
    await enviar(webhook([boton(MIXTA, 'titular:1')]));
    const sur = cuerpoDe(await verLoQueDebo(MIXTA));
    // Spec 022 (decisión del Chief): con un TAG que debe (20000004, nov), el que vence en el periodo (20000003, AVISAR de ene) entra junto a
    // él en la caja (`proponerCobro`), en el aviso 1 y aquí, con el mismo total. Antes solo salía el moroso y el aviso 1 no se mandaba.
    expect(sur).toMatch(/^\*Demo Sur · SUR-A-1\*\n\n/);
    expect(sur).toContain('*TAG 20000003*\nene 2027 · $');
    expect(sur).toContain('*TAG 20000004*\ndic 2026 · $');
    expect(sur).toMatch(/\n\n\*Total: \$[\d,]+\.\d{2}\*\nPor aquí se paga todo lo que debes\.$/);
    const total = PESOS.exec(sur)?.[1];
    expect(total).toBe(avisos.get('0009 Demo Sur'));
    const ambos = [{ tagId: tags['20000003'], esquema: 'mensual', desde: '2027-01', meses: 1 }, { tagId: tags['20000004'], esquema: 'mensual', desde: '2026-12', meses: 1 }];
    expect(total).toBe(pesos(await vistaPrevia(idsF1().privadas.sur, { titularId: mixtaSur, metodo: 'tarjeta', renglones: ambos })));
    // Discriminante: solo el moroso da otro total.
    const pendiente = pesos(await vistaPrevia(idsF1().privadas.sur, { titularId: mixtaSur, metodo: 'tarjeta', renglones: [ambos[1]] }));
    expect(total).not.toBe(pendiente);
    // El aviso 1 sale con la plantilla con adeudo (T-1b): vence el 1 ene (lo de 20000003), lo pendiente (20000004) y el total. Sin «puedes
    // pagar hasta»: el último día de 20000003 (1 feb) es falso para 20000004, que ya venció.
    expect(plantillas.get('0009 Demo Sur')).toEqual({ plantilla: 'vence_con_adeudo', parametros: ['Demo Sur', 'del TAG 20000003', '1 ene 2027', pendiente, total] });
    expect(plantillas.get('0009 Demo Sur')?.parametros).not.toContain('1 feb 2027');
    // La caja propone los dos.
    const propuesta = (await api.get(`${V}/cobro/propuesta?titularId=${mixtaSur}`)).body;
    expect(propuesta.renglones.map((r: { numero: string; estadoActual: string; desdeMes: string; meses: number }) => [r.numero, r.estadoActual, r.desdeMes, r.meses]))
      .toEqual([['20000003', 'AVISAR', '2027-01', 1], ['20000004', 'MOROSO', '2026-12', 1]]);
  });

  it('N-b: «Por vencer» solo en los días de aviso; antes, «Estás al corriente» con [Adelantar $X] (el mismo total); bordes de la ventana', async () => {
    const sur = idsF1().privadas.sur;
    const dias = async (n: number) => admin.query('UPDATE privadas SET aviso_vence_dias = $2 WHERE id = $1', [sur, n]);
    try {
      // Hoy 30-dic y ene vence el vie 1 ene: con 1 día la ventana empieza el 31 (justo fuera).
      await dias(1);
      const m = await verLoQueDebo(SUR);
      const cuerpo = cuerpoDe(m);
      expect(cuerpo).toMatch(/^\*Demo Sur · SUR-A-2\*\n\nEstás al corriente\.\n\nTu próximo pago es \*ene 2027: (\$[\d,]+\.\d{2})\*\. Vence el vie 1 ene\. Si quieres, lo puedes adelantar\.$/);
      expect(cuerpo).not.toMatch(/Por vencer/);
      const total = /\*ene 2027: (\$[\d,]+\.\d{2})\*/.exec(cuerpo)?.[1];
      expect(total).toBe(avisos.get('0010 Demo Sur'));
      expect(m.interactive.action.buttons.map((b: { reply: { id: string; title: string } }) => [b.reply.id, b.reply.title])).toEqual([['menu:pagar', `Adelantar ${total}`], ['menu:menu', 'Menú']]);
      // Con 2 días empieza el 30 (justo dentro).
      await dias(2);
      expect(cuerpoDe(await verLoQueDebo(SUR))).toMatch(/^\*Demo Sur · SUR-A-2\*\n\nPor vencer:\n/);
    } finally {
      await dias(3);
    }
  });
});
