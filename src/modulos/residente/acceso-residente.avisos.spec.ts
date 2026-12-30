import type { Config } from '../../comun/config';
import { AVISO_PRIVACIDAD_VIGENTE } from '../../core/aviso-privacidad';
import { TERMINOS_VIGENTES } from '../../core/terminos';
import type { AccesoResidenteDb, TitularResidente } from '../../db/acceso-residente';
import type { ContextoSolicitud } from '../../db/contexto-solicitud';
import type { TitularesService } from '../titulares/titulares.service';
import type { BitacoraService } from '../bitacora/bitacora.service';
import { AccesoResidenteService } from './acceso-residente.service';
import type { CrearContrasenaDto } from './acceso-residente.dto';

const T: TitularResidente = { id: 'tit-1', empresaId: 'emp-1', privadaId: 'priv-1', privadaNombre: 'Demo Norte', unidad: null, nombre: 'María' };

/** Spec 021: la casilla "Acepto recibir avisos por WhatsApp" al activar la cuenta (`POST /residente/acceso/contrasena`, `aceptaAvisos`). */
describe('activar con aceptaAvisos (spec 021)', () => {
  function armar() {
    const db = {
      limite: jest.fn(async () => ({ permitido: true, reintentarEn: 0 })),
      verificacionVigente: jest.fn(async () => true),
      fijarContrasena: jest.fn(async (...args: unknown[]) => {
        const porTitular = args[7] as ((m: unknown, cuentaId: string, t: TitularResidente) => Promise<void>) | undefined;
        if (porTitular) await porTitular({ manager: true }, 'cuenta-1', T);
        return { resultado: 'ok', cuentaId: 'cuenta-1' };
      }),
      avisoAceptado: jest.fn(async () => true),
      terminosAceptados: jest.fn(async () => true),
      resolverSesion: jest.fn(async () => ({ sesionId: 's', cuentaId: 'cuenta-1', celular: '8710000001', titulares: [T], titularActivoId: T.id })),
    };
    const contexto = { ejecutarResidente: jest.fn((_m: unknown, _r: unknown, fn: () => Promise<unknown>) => fn()) };
    const titulares = { avisosWhatsapp: jest.fn(async () => ({ acepta: true, actualizadoEn: 'x', origen: 'portal' })) };
    const config = { residenteSesion: { vidaMaximaDias: 90, inactividadDias: 30 } } as unknown as Config;
    const s = new AccesoResidenteService(db as unknown as AccesoResidenteDb, jest.fn(), config, contexto as unknown as ContextoSolicitud, titulares as unknown as TitularesService, {} as unknown as BitacoraService);
    return { s, db, contexto, titulares };
  }
  const dto = (extra: Partial<CrearContrasenaDto>): CrearContrasenaDto => ({
    celular: '8710000001', proposito: 'activar', verificacion: 'v', contrasena: 'segura123', avisoPrivacidad: { version: AVISO_PRIVACIDAD_VIGENTE.version, sha256: AVISO_PRIVACIDAD_VIGENTE.sha256 },
    terminos: { version: TERMINOS_VIGENTES.version, sha256: TERMINOS_VIGENTES.sha256 }, ...extra,
  });

  it('con true al activar: acepta los avisos de cada titular de la cuenta, como el residente desde el Perfil (origen portal, autor la cuenta)', async () => {
    const { s, contexto, titulares } = armar();
    await s.crearContrasena(dto({ aceptaAvisos: true }), '203.0.113.1', 'web');
    expect(titulares.avisosWhatsapp).toHaveBeenCalledWith('tit-1', true, { cuentaResidenteId: 'cuenta-1', empresaId: 'emp-1', privadaId: 'priv-1', titularId: 'tit-1' });
    expect(contexto.ejecutarResidente).toHaveBeenCalledWith({ manager: true }, expect.objectContaining({ cuentaId: 'cuenta-1', titular: T }), expect.any(Function));
  });

  it('omitido, false o al recuperar la contraseña: no escribe nada (opt-in explícito)', async () => {
    for (const extra of [{}, { aceptaAvisos: false }, { aceptaAvisos: true, proposito: 'recuperar' as const }]) {
      const { s, db, titulares } = armar();
      await s.crearContrasena(dto(extra), '203.0.113.1', 'web');
      expect(db.fijarContrasena.mock.calls[0][7]).toBeUndefined();
      expect(titulares.avisosWhatsapp).not.toHaveBeenCalled();
    }
  });
});
