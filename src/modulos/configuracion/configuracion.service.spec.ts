import type { Config } from '../../comun/config';
import type { ContextoSolicitud } from '../../db/contexto-solicitud';
import type { BitacoraService } from '../bitacora/bitacora.service';
import { ConfiguracionService } from './configuracion.service';

/** SCRUM-92: sin calendario de cobro (el corte fijo). */
jest.mock('../calendario/calendario', () => ({ calendarioDe: async () => null }));

const PRIVADA = {
  id: 'priv-1', nombre: 'Demo', mesesGracia: 1, diasAviso: 7, diaInicioPeriodo: 1, diasParaPagar: 0, modalidadCobro: 'por_tag', formatoTicket: 'carta',
  textoAgradecimiento: null, textoPublicitario: null, telefonoEmergencia: '8710000099', categoriasCarga: {}, topeVigenciaEscolarMeses: 12,
  metodosPagoActivos: ['efectivo'], metodoPagoOmision: 'efectivo', zonaHoraria: 'America/Monterrey',
  recordatoriosActivos: false, recordatoriosHora: 9, avisoVenceDias: 3, avisoPlazoActivo: false, avisoPlazoDias: 2,
};

function leer(modo: 'apagado' | 'registro' | 'whatsapp', promo: object | null = null) {
  const m = { findOneByOrFail: jest.fn(async () => PRIVADA), existsBy: jest.fn(async () => false), findOneBy: jest.fn(async () => promo) };
  const contexto = { manager: () => m, sesion: () => ({ privadaActivaId: 'priv-1', empresaId: 'emp-1' }) };
  const config = { keyloopHoy: '2026-12-05', recordatorios: { modo, plantillaVence: null, plantillaVenceConAdeudo: null, plantillaPlazo: null } } as unknown as Config;
  return new ConfiguracionService(contexto as unknown as ContextoSolicitud, {} as BitacoraService, config).leer();
}

describe('ConfiguracionService: recordatorios (spec 021, AC-1)', () => {
  it('expone los 5 campos de la privada y recordatoriosDisponibles según RECORDATORIOS_MODO', async () => {
    expect(await leer('apagado')).toMatchObject({ recordatoriosActivos: false, recordatoriosHora: 9, avisoVenceDias: 3, avisoPlazoActivo: false, avisoPlazoDias: 2, recordatoriosDisponibles: false });
    expect((await leer('registro')).recordatoriosDisponibles).toBe(true);
    expect((await leer('whatsapp')).recordatoriosDisponibles).toBe(true);
  });
});

describe('ConfiguracionService: teléfono de emergencia fijo', () => {
  it('GET devuelve el fijo del ticket sin importar lo guardado en la columna', async () => {
    expect((await leer('apagado')).telefonoEmergencia).toBe('5558867725');
  });
});

describe('ConfiguracionService: portaTagGratis (spec 033, AC-13)', () => {
  const promo = (activa: boolean, inicio: string | null, fin: string | null, metodos = ['efectivo', 'tarjeta', 'transferencia']) => ({ activa, inicio, fin, metodos });
  it('sale de la promo con el hoy de la privada (2026-12-05): sin fila, apagada, fuera de fechas y vigente en sus dos bordes', async () => {
    const lee = async (p: object | null) => (await leer('apagado', p)).portaTagGratis;
    expect([
      await lee(null), await lee(promo(false, null, null)), await lee(promo(true, '2026-12-06', null)), await lee(promo(true, null, '2026-12-04')),
      await lee(promo(true, null, null)), await lee(promo(true, '2026-12-05', '2026-12-05')),
    ]).toEqual([false, false, false, false, true, true]);
  });

  it('portaTagGratisMetodos trae los métodos que marcó el administrador cuando aplica hoy, y vacío si no aplica', async () => {
    expect((await leer('apagado', promo(true, null, null, ['efectivo']))).portaTagGratisMetodos).toEqual(['efectivo']);
    expect((await leer('apagado', promo(false, null, null, ['efectivo']))).portaTagGratisMetodos).toEqual([]);
    expect((await leer('apagado', null)).portaTagGratisMetodos).toEqual([]);
  });

  it('mesRegaloMetodos: los de la promo si aplica hoy; sin fila o apagada, vacío (mismo patrón que el porta TAG)', async () => {
    expect((await leer('apagado', promo(true, null, null, ['efectivo', 'transferencia']))).mesRegaloMetodos).toEqual(['efectivo', 'transferencia']);
    expect((await leer('apagado', promo(true, null, '2026-12-04', ['efectivo']))).mesRegaloMetodos).toEqual([]);
    expect((await leer('apagado', null)).mesRegaloMetodos).toEqual([]);
  });
});
