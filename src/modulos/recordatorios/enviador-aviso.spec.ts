import { Logger } from '@nestjs/common';
import { cargarConfig } from '../../comun/config';
import { avisoRegistro, avisoWhatsapp, enviadorAvisoPara } from './enviador-aviso';

const W = { token: 'token-de-prueba', numeroId: '1234567890', idioma: 'es_MX', version: 'v21.0' };
const PLANTILLAS = { vence: 'recordatorio_vence', vence_con_adeudo: 'recordatorio_vence_con_adeudo', plazo: 'recordatorio_plazo' };
const AVISO = { celular: '8711234567', tipo: 'plazo' as const, parametros: ['Las Lomas', '25 de diciembre', '$450.00'] };
const base = { APP_ENV: 'development', DATABASE_URL: 'postgres://a:x@h/k', DATABASE_URL_MIGRACIONES: 'postgres://o:x@h/k', APP_ORIGEN: 'http://localhost:5173' };

describe('ENVIADOR_AVISO (spec 021, T-1)', () => {
  it('registro: escribe el aviso en el log con el celular enmascarado y cuenta como enviado', async () => {
    const log = jest.spyOn(Logger.prototype, 'log').mockImplementation();
    expect(await avisoRegistro(AVISO)).toEqual({ ok: true, wamid: null });
    expect(log).toHaveBeenCalledWith('aviso-recordatorio ••• ••• 4567 plazo Las Lomas | 25 de diciembre | $450.00');
    expect(String(log.mock.calls[0][0])).not.toContain('871123');
    log.mockRestore();
  });

  it('whatsapp: la plantilla del tipo con los parámetros en el cuerpo, en E.164', async () => {
    const pedir = jest.fn().mockResolvedValue(new Response(JSON.stringify({ messages: [{ id: 'wamid.1' }] }), { status: 200 }));
    expect(await avisoWhatsapp(W, PLANTILLAS, pedir)(AVISO)).toEqual({ ok: true, wamid: 'wamid.1' });
    expect(JSON.parse(String((pedir.mock.calls[0] as [string, RequestInit])[1].body))).toMatchObject({
      to: '+528711234567',
      template: {
        name: 'recordatorio_plazo',
        language: { code: 'es_MX' },
        components: [{ type: 'body', parameters: AVISO.parametros.map((text) => ({ type: 'text', text })) }],
      },
    });
  });

  it('whatsapp: el aviso 1 con adeudo sale con su propia plantilla (spec 022, T-1b)', async () => {
    const pedir = jest.fn().mockResolvedValue(new Response(JSON.stringify({ messages: [{ id: 'wamid.2' }] }), { status: 200 }));
    await avisoWhatsapp(W, PLANTILLAS, pedir)({ ...AVISO, tipo: 'vence_con_adeudo' });
    expect(JSON.parse(String((pedir.mock.calls[0] as [string, RequestInit])[1].body)).template.name).toBe('recordatorio_vence_con_adeudo');
  });

  it('whatsapp: un fallo se devuelve, no se lanza; un celular inválido no llama a Meta', async () => {
    const pedir = jest.fn().mockResolvedValue(new Response('{}', { status: 429 }));
    expect(await avisoWhatsapp(W, PLANTILLAS, pedir)(AVISO)).toEqual({ ok: false, motivo: 'http', estado: 429, metaCodigo: null });
    pedir.mockClear();
    expect(await avisoWhatsapp(W, PLANTILLAS, pedir)({ ...AVISO, celular: '12' })).toEqual({ ok: false, motivo: 'celular', estado: null, metaCodigo: null });
    expect(pedir).not.toHaveBeenCalled();
  });

  it('k5: desde la config real (`cargarConfig` → `enviadorAvisoPara`), cada tipo sale con SU plantilla; la de adeudo con sus 5 variables', async () => {
    // El fetch del camino de producción (el `fetch` global), interceptado antes de armar el enviador.
    const pedir = jest.spyOn(global, 'fetch').mockImplementation(async () => new Response(JSON.stringify({ messages: [{ id: 'wamid.k5' }] }), { status: 200 }));
    const enviar = enviadorAvisoPara(cargarConfig({
      ...base, RECORDATORIOS_MODO: 'whatsapp', WHATSAPP_TOKEN: 't', WHATSAPP_NUMERO_ID: '1',
      WHATSAPP_PLANTILLA_VENCE: 'aviso_vence', WHATSAPP_PLANTILLA_VENCE_CON_ADEUDO: 'aviso_con_adeudo', WHATSAPP_PLANTILLA_PLAZO: 'aviso_plazo',
    }));
    try {
      const adeudo = ['Demo Sur', 'del TAG 20000003', '1 ene 2027', '$300.00', '$600.00'];
      await enviar({ celular: '8711234567', tipo: 'vence_con_adeudo', parametros: adeudo });
      await enviar({ celular: '8711234567', tipo: 'vence', parametros: ['Demo Sur', '1 ene 2027', '1 feb 2027', '$300.00'] });
      await enviar({ ...AVISO });
      const enviadas = pedir.mock.calls.map(([, init]) => JSON.parse(String((init as RequestInit).body)).template);
      expect(enviadas.map((t: { name: string }) => t.name)).toEqual(['aviso_con_adeudo', 'aviso_vence', 'aviso_plazo']);
      expect(enviadas[0].components).toEqual([{ type: 'body', parameters: adeudo.map((text) => ({ type: 'text', text })) }]);
    } finally {
      pedir.mockRestore();
    }
  });

  it('k2: los tres nombres de plantilla rechazan un formato inválido', () => {
    for (const v of ['WHATSAPP_PLANTILLA_VENCE', 'WHATSAPP_PLANTILLA_VENCE_CON_ADEUDO', 'WHATSAPP_PLANTILLA_PLAZO']) {
      expect(() => cargarConfig({ ...base, [v]: 'Con-Adeudo' })).toThrow(new RegExp(`${v}: debe ser el nombre de la plantilla`));
    }
  });

  it('enviadorAvisoPara elige por RECORDATORIOS_MODO; apagado no envía', async () => {
    expect(enviadorAvisoPara(cargarConfig({ ...base, RECORDATORIOS_MODO: 'registro' }))).toBe(avisoRegistro);
    const whatsapp = enviadorAvisoPara(
      cargarConfig({ ...base, RECORDATORIOS_MODO: 'whatsapp', WHATSAPP_TOKEN: 't', WHATSAPP_NUMERO_ID: '1', WHATSAPP_PLANTILLA_VENCE: 'v', WHATSAPP_PLANTILLA_VENCE_CON_ADEUDO: 'va', WHATSAPP_PLANTILLA_PLAZO: 'p' }),
    );
    expect(whatsapp).not.toBe(avisoRegistro);
    await expect(enviadorAvisoPara(cargarConfig(base))(AVISO)).rejects.toThrow(/apagados/);
  });
});
