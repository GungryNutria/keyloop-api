import type { Config } from '../../comun/config';
import type { ContextoSolicitud } from '../../db/contexto-solicitud';
import { RecordatoriosService } from './recordatorios.service';

/** Spec 021 (M9): el resumen nunca trae el celular completo; solo los últimos 4 dígitos. */
describe('RecordatoriosService.resumen', () => {
  it('enmascara el celular de los pendientes y marca qué se reintenta', async () => {
    const ahora = new Date('2026-12-30T15:00:00Z');
    const query = jest.fn(async (sql: string) =>
      sql.includes('FROM recordatorios_corridas')
        ? [{ id: 'cor-1', iniciada_en: ahora, terminada_en: null, enviados: 3, fallidos: 1, inciertos: 1, sin_celular: 2, sin_consentimiento: 4 }]
        : [
            { titular_id: 't-1', nombre: 'Ana', celular: '8711234410', tipo: 'vence', casa: 'UNO-B-204', estado: 'fallido', error: '400', intentos: 1, actualizado_en: ahora },
            { titular_id: 't-2', nombre: 'Beto', celular: '8719998877', tipo: 'plazo', estado: 'incierto', error: 'timeout', intentos: 1, actualizado_en: ahora },
          ],
    );
    const contexto = { manager: () => ({ query, findOneByOrFail: jest.fn() }), privadaActiva: () => 'priv-1' } as unknown as ContextoSolicitud;
    const r = await new RecordatoriosService(contexto, { keyloopHoy: '2026-12-30' } as unknown as Config).resumen('2026-12-30');
    expect(r.pendientes.map((x) => [x.celular, x.seReintenta, x.casa])).toEqual([['••• ••• 4410', true, 'UNO-B-204'], ['••• ••• 8877', false, null]]);
    expect(JSON.stringify(r)).not.toMatch(/8711234410|8719998877|871123|871999/);
    expect(r).toMatchObject({ enviados: 3, fallidos: 1, inciertos: 1, sinCelular: 2, noAceptan: 4 });
  });
});
