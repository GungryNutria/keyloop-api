import type { Config } from '../../comun/config';
import type { ContextoSolicitud } from '../../db/contexto-solicitud';
import type { BitacoraService } from '../bitacora/bitacora.service';
import { ConfiguracionService } from './configuracion.service';

const PRIVADA = {
  id: 'priv-1', nombre: 'Demo', mesesGracia: 1, diasAviso: 7, diaInicioPeriodo: 1, diasParaPagar: 0, modalidadCobro: 'por_tag', formatoTicket: 'carta',
  textoAgradecimiento: null, textoPublicitario: null, telefonoEmergencia: null, categoriasCarga: {}, topeVigenciaEscolarMeses: 12,
  metodosPagoActivos: ['efectivo'], metodoPagoOmision: 'efectivo', zonaHoraria: 'America/Monterrey',
  recordatoriosActivos: false, recordatoriosHora: 9, avisoVenceDias: 3, avisoPlazoActivo: false, avisoPlazoDias: 2,
};

function leer(modo: 'apagado' | 'registro' | 'whatsapp') {
  const m = { findOneByOrFail: jest.fn(async () => PRIVADA), existsBy: jest.fn(async () => false) };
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
