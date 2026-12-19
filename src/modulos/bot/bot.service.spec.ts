import { Logger } from '@nestjs/common';
import { firmar } from '../../comun/bot-firma';
import type { Config } from '../../comun/config';
import { TEXTO } from '../../core/bot-conversacion';
import type { BotDb, TitularDelCelular } from '../../db/bot';
import type { CobroService } from '../cobro/cobro.service';
import { BotService } from './bot.service';

const SECRETO = 'secreto';
const MARIA = '5218710000001';
const TITULAR: TitularDelCelular = {
  titularId: 't-1', empresaId: 'e', privadaId: 'p', privadaNombre: 'Demo Norte', unidad: 'UNO-A-101', nombre: 'María Ejemplo', botActivo: true, modalidad: 'por_tag', tags: 1, avisosActivos: true,
};

/** Una base de mentira: lo justo para recorrer `procesar` sin Postgres (las integraciones están en test/bot-whatsapp.e2e-spec.ts). */
function escenario(o: { titulares?: TitularDelCelular[]; ventana?: number; falla?: (sql: string) => unknown; privada?: object; cobro?: object; hoy?: string } = {}) {
  const wamids = new Set<string>();
  const sql: { sql: string; params: unknown[] }[] = [];
  const m = {
    query: async (q: string, params: unknown[] = []) => {
      sql.push({ sql: q, params });
      const error = o.falla?.(q);
      if (error) throw error;
      if (q.startsWith('SELECT estado')) {
        return [{ estado: 'menu', contexto: { titularId: 't-1' }, ultimo_entrante_en: new Date(), ventana_inicio: o.ventana ? new Date() : null, entrantes_ventana: o.ventana ?? 0, silenciado_hasta: null }];
      }
      if (q.startsWith('INSERT INTO bot_entrantes')) {
        if (wamids.has(params[0] as string)) return [];
        wamids.add(params[0] as string);
        return [{ id: `id-${wamids.size}` }];
      }
      return [];
    },
    findOneByOrFail: async () => o.privada,
  };
  const privadas: string[] = [];
  const db = {
    transaccion: (fn: (x: typeof m) => Promise<unknown>) => fn(m), titulares: async () => o.titulares ?? [TITULAR],
    enPrivada: async (_m: unknown, ctx: { privadaId: string }) => void privadas.push(ctx.privadaId),
    comoSistema: (_m: unknown, _ctx: unknown, fn: () => Promise<unknown>) => fn(),
  } as unknown as BotDb;
  const config = { bot: { appSecret: SECRETO }, keyloopHoy: o.hoy } as unknown as Config;
  const servicio = new BotService(db, (o.cobro ?? {}) as CobroService, config);
  const enviar = (mensajes: object[]) => {
    const cuerpo = Buffer.from(JSON.stringify({ object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: { metadata: { display_phone_number: '528715550000' }, messages: mensajes } }] }] }));
    return servicio.entrantes(cuerpo, firmar(cuerpo, SECRETO));
  };
  return { enviar, sql, privadas };
}
const texto = (id: string, body: string, from = MARIA) => ({ from, id, type: 'text', text: { body } });
const cuerpos = (r: { mensajes: Record<string, unknown>[] }) => r.mensajes.map((x) => (x.text as { body: string } | undefined)?.body ?? (x.interactive as { body: { text: string } }).body.text);

describe('BotService (spec 022, T-1)', () => {
  let logs: string[];
  beforeEach(() => {
    logs = [];
    for (const nivel of ['log', 'warn', 'error'] as const) jest.spyOn(Logger.prototype, nivel).mockImplementation((...args: unknown[]) => void logs.push(String(args[0])));
  });
  afterEach(() => jest.restoreAllMocks());

  it('L1/L2: los logs del bot nunca llevan el celular completo, solo ••• ••• NNNN', async () => {
    const e = escenario();
    await e.enviar([texto('w1', 'hola'), texto('w1', 'hola'), texto('w2', 'hi', '15551234567')]);
    await escenario({ ventana: 20 }).enviar([texto('w3', 'otra')]);
    await escenario({ titulares: [{ ...TITULAR, botActivo: false }] }).enviar([texto('w4', 'hola')]);
    await escenario({ falla: (q) => (q.startsWith('SELECT estado') ? Object.assign(new Error('x'), { code: '23514' }) : null) }).enviar([texto('w5', 'hola')]);
    const prefijos = logs.map((l) => l.split(' ').slice(0, 2).join(' '));
    expect(prefijos).toEqual(expect.arrayContaining([
      'bot-entrante celular=•••', 'bot-duplicado celular=•••', 'bot-celular-no-mx wa=•••', 'bot-silenciado celular=•••', 'bot-apagado celular=•••', 'bot-error celular=•••',
    ]));
    for (const l of logs) {
      expect(l).not.toMatch(/\d{7,}/); // ni el celular de 10 dígitos ni el wa_id
      for (const completo of ['8710000001', '15551234567', '0000001']) expect(l).not.toContain(completo);
      if (/celular=|wa=/.test(l)) expect(l).toMatch(/(celular|wa)=••• ••• \d{4}( |$)/);
    }
    expect(logs.join('\n')).toContain('bot-celular-no-mx wa=••• ••• 4567');
  });

  it('s3: «Ver lo que debo» usa los días de aviso de la privada (`enAvisoDeVence`): fuera, al corriente con [Adelantar]; dentro, «Por vencer»', async () => {
    // Hoy 30-dic, D = 1: ene vence el 1-ene. Con 1 día de aviso la ventana empieza el 31; con 2, el 30.
    const cobro = {
      propuesta: async () => ({ titularId: 't-1', nombre: 'María', avisos: [], renglones: [{ tagId: 'g', numero: '10000001', estadoActual: 'AVISAR', esquema: 'mensual', desdeMes: '2027-01', meses: 1 }] }),
      vistaPrevia: async () => ({ totalCentavos: 30000, renglones: [{ tipo: 'mensual', numero: '10000001', desdeMes: '2027-01', hastaMes: '2027-01', importeCentavos: 30000 }] }),
    };
    const privada = (avisoVenceDias: number) => ({ zonaHoraria: 'America/Monterrey', diaInicioPeriodo: 1, mesesGracia: 1, diasParaPagar: 0, metodoPagoOmision: 'efectivo', avisoVenceDias });
    const boton = { from: MARIA, id: 'b1', type: 'interactive', interactive: { type: 'button_reply', button_reply: { id: 'menu:adeudo', title: 'x' } } };
    const fuera = cuerpos(await escenario({ cobro, hoy: '2026-12-30', privada: privada(1) }).enviar([boton]));
    expect(fuera).toEqual(['*Demo Norte · UNO-A-101*\n\nEstás al corriente.\n\nTu próximo pago es *ene 2027: $300.00*. Vence el vie 1 ene. Si quieres, lo puedes adelantar.']);
    const dentro = cuerpos(await escenario({ cobro, hoy: '2026-12-30', privada: privada(2) }).enviar([{ ...boton, id: 'b2' }]));
    expect(dentro[0]).toMatch(/^\*Demo Norte · UNO-A-101\*\n\nPor vencer:\n\*TAG 10000001\*/);
  });

  it('P-6: el 21 recibe UN mensaje («Espera 10 minutos…») y el celular queda en pausa 10 min', async () => {
    const e = escenario({ ventana: 20 });
    expect(cuerpos(await e.enviar([texto('w1', 'hola')]))).toEqual([TEXTO.limite]);
    expect(TEXTO.limite).toBe('Recibí muchos mensajes seguidos. Espera *10 minutos* y escribe *MENU* para seguir.');
    const update = e.sql.find((x) => x.sql.startsWith('UPDATE bot_conversaciones'));
    expect(update?.params.slice(1, 3)).toEqual([null, 0]);
    expect((update?.params[3] as Date).getTime() - Date.now()).toBeGreaterThan(9 * 60_000);
  });

  it('N3: con el bot apagado el UPDATE fija actualizado_en y no toca estado ni actividad', async () => {
    const e = escenario({ titulares: [{ ...TITULAR, botActivo: false }] });
    expect(cuerpos(await e.enviar([texto('w1', 'hola')]))).toEqual(['Por ahora los trámites de Demo Norte no se hacen por aquí. Acude a la caja de tu privada.']);
    const update = e.sql.filter((x) => x.sql.startsWith('UPDATE bot_conversaciones'));
    expect(update).toHaveLength(1);
    expect(update[0].sql).toContain('actualizado_en = now()');
    expect(update[0].sql).not.toMatch(/estado =|ultimo_entrante_en|version/);
    // A7: cuándo se le avisó queda guardado (el reaviso es a las 24 h).
    expect(update[0].sql).toContain("jsonb_build_object('apagadoAvisadoEn', $5::text)");
    expect(new Date(update[0].params[4] as string).getTime()).toBeGreaterThan(Date.now() - 60_000);
  });

  it('N-a: BAJA con el bot apagado cambia los avisos de cada titular del celular en su privada y lo confirma', async () => {
    const e = escenario({ titulares: [{ ...TITULAR, botActivo: false }, { ...TITULAR, titularId: 't-2', privadaId: 'p-2', botActivo: false }] });
    expect(cuerpos(await e.enviar([texto('w1', 'BAJA')]))).toEqual([TEXTO.bajaApagado]);
    expect(e.privadas).toEqual(['p', 'p-2']);
    expect(e.sql.filter((x) => x.sql.startsWith('SELECT celular FROM titulares')).map((x) => x.params[0])).toEqual(['t-1', 't-2']);
    // ALTA no hace nada con el bot apagado.
    const alta = escenario({ titulares: [{ ...TITULAR, botActivo: false }] });
    await alta.enviar([texto('w2', 'ALTA')]);
    expect(alta.privadas).toEqual([]);
  });

  it('N1: un error que no es transitorio guarda el wamid con error, contesta «no pude…» y sigue con el siguiente mensaje', async () => {
    let primera = true;
    const e = escenario({ falla: (q) => (q.startsWith('SELECT estado') && primera ? ((primera = false), Object.assign(new Error('x'), { code: '23514' })) : null) });
    const r = await e.enviar([texto('w1', 'hola'), texto('w2', 'hola')]);
    expect(cuerpos(r)[0]).toBe(TEXTO.error);
    expect(r.mensajes).toHaveLength(2);
    const conError = e.sql.filter((x) => x.sql.includes(', error) VALUES'));
    expect(conError.map((x) => x.params[0])).toEqual(['w1']);
    // T8: queda marcado con error = true.
    expect(conError[0].sql).toContain('VALUES ($1, $2, $3, $4, true)');
    // Meta lo reintenta: ya está guardado, no se contesta otra vez.
    expect((await e.enviar([texto('w1', 'hola')])).mensajes).toEqual([]);
  });

  it('N1: un error transitorio (serialización, deadlock o conexión) revierte y se propaga para que n8n reintente', async () => {
    for (const code of ['40001', '40P01', '08006']) {
      const e = escenario({ falla: (q) => (q.startsWith('SELECT estado') ? Object.assign(new Error('x'), { code }) : null) });
      await expect(e.enviar([texto('w1', 'hola')])).rejects.toMatchObject({ code });
      expect(e.sql.some((x) => x.sql.includes(', error) VALUES'))).toBe(false);
    }
  });
});
