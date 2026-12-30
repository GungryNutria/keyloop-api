import type { Config } from '../../comun/config';
import { ErrorApi } from '../../comun/error-api';
import type { SesionResidente } from '../../comun/sesion';
import { AVISO_PRIVACIDAD_VIGENTE } from '../../core/aviso-privacidad';
import { TERMINOS_VIGENTES } from '../../core/terminos';
import type { AccesoResidenteDb, TitularResidente } from '../../db/acceso-residente';
import type { ContextoSolicitud } from '../../db/contexto-solicitud';
import type { TitularesService } from '../titulares/titulares.service';
import type { BitacoraService } from '../bitacora/bitacora.service';
import { AccesoResidenteService } from './acceso-residente.service';
import type { CrearContrasenaDto } from './acceso-residente.dto';

const T: TitularResidente = { id: 'tit-1', empresaId: 'emp-1', privadaId: 'priv-1', privadaNombre: 'Demo Norte', unidad: null, nombre: 'María' };
const VIGENTE = { version: AVISO_PRIVACIDAD_VIGENTE.version, sha256: AVISO_PRIVACIDAD_VIGENTE.sha256 };
const IP = '203.0.113.9';
/** Spec 025 (T-5): activar exige también los términos; aquí siempre van los vigentes para probar solo el aviso. */
const TERMINOS = { version: TERMINOS_VIGENTES.version, sha256: TERMINOS_VIGENTES.sha256 };

/** Spec 023: el aviso de privacidad al activar y la reaceptación. */
describe('aviso de privacidad (spec 023)', () => {
  function armar(aceptado = true) {
    const db = {
      limite: jest.fn(async () => ({ permitido: true, reintentarEn: 0 })),
      verificacionVigente: jest.fn(async () => true),
      fijarContrasena: jest.fn(async () => ({ resultado: 'ok', cuentaId: 'cuenta-1' })),
      avisoAceptado: jest.fn(async () => aceptado),
      terminosAceptados: jest.fn(async () => true),
      aceptarAviso: jest.fn(async () => undefined),
      resolverSesion: jest.fn(async () => ({ sesionId: 's', cuentaId: 'cuenta-1', celular: '8710000001', titulares: [T], titularActivoId: T.id })),
    };
    const config = { residenteSesion: { vidaMaximaDias: 30, inactividadDias: 7 } } as unknown as Config;
    const s = new AccesoResidenteService(db as unknown as AccesoResidenteDb, jest.fn(), config, {} as ContextoSolicitud, {} as TitularesService, {} as BitacoraService);
    return { s, db };
  }
  const dto = (extra: Partial<CrearContrasenaDto>): CrearContrasenaDto => ({ celular: '8710000001', proposito: 'activar', verificacion: 'v', contrasena: 'segura123', terminos: TERMINOS, ...extra });
  const error = async (p: Promise<unknown>) => {
    const e = (await p.then(() => null, (x: unknown) => x)) as ErrorApi;
    expect(e).toBeInstanceOf(ErrorApi);
    return { estado: e.getStatus(), ...(e.getResponse() as { codigo: string; mensaje: string; campos?: unknown }) };
  };

  it('AC-1: activar sin avisoPrivacidad → 400 VALIDACION (avisoPrivacidad, requerido) sin tocar la verificación ni el límite', async () => {
    const { s, db } = armar();
    const e = await error(s.crearContrasena(dto({}), IP, 'web'));
    expect([e.estado, e.codigo, e.campos]).toEqual([400, 'VALIDACION', [expect.objectContaining({ campo: 'avisoPrivacidad', codigo: 'requerido' })]]);
    expect(db.verificacionVigente).not.toHaveBeenCalled();
    expect(db.limite).not.toHaveBeenCalled();
    expect(db.fijarContrasena).not.toHaveBeenCalled();
  });

  it('AC-2: otra versión u otro hash → 409 AVISO_DESACTUALIZADO sin tocar la verificación', async () => {
    for (const otro of [{ ...VIGENTE, version: '2020-01-01' }, { ...VIGENTE, sha256: 'f'.repeat(64) }]) {
      const { s, db } = armar();
      const e = await error(s.crearContrasena(dto({ avisoPrivacidad: otro }), IP, 'web'));
      expect([e.estado, e.codigo, e.mensaje]).toEqual([409, 'AVISO_DESACTUALIZADO', 'Actualizamos el aviso de privacidad. Recarga la página.']);
      expect(db.verificacionVigente).not.toHaveBeenCalled();
      expect(db.fijarContrasena).not.toHaveBeenCalled();
    }
  });

  it('AC-3: con la vigente, la aceptación (versión, hash e IP) va a fijarContrasena (misma transacción) y la sesión dice aceptado', async () => {
    const { s, db } = armar();
    const r = await s.crearContrasena(dto({ avisoPrivacidad: VIGENTE }), IP, 'web');
    expect(db.fijarContrasena.mock.calls[0]).toHaveLength(10);
    expect((db.fijarContrasena.mock.calls[0] as unknown[])[8]).toEqual({ ...VIGENTE, ip: IP });
    expect(r.avisoPrivacidad).toEqual({ vigente: AVISO_PRIVACIDAD_VIGENTE.version, aceptado: true });
  });

  it('AC-9: recuperar sin avisoPrivacidad funciona y no guarda aceptación (la pide la compuerta)', async () => {
    const { s, db } = armar(false);
    const r = await s.crearContrasena(dto({ proposito: 'recuperar' }), IP, 'app');
    expect((db.fijarContrasena.mock.calls[0] as unknown[])[8]).toBeUndefined();
    expect(r.avisoPrivacidad).toEqual({ vigente: AVISO_PRIVACIDAD_VIGENTE.version, aceptado: false });
  });

  const sesion = (avisoAceptado: boolean): SesionResidente => ({
    sesionId: 's', tokenSha256: 't', cuentaId: 'cuenta-1', celular: '8710000001', canal: 'app', titulares: [T], titular: T, avisoAceptado, terminosAceptados: true,
  });

  it('AC-6: yo devuelve el estado del aviso de la sesión', () => {
    const { s } = armar();
    expect(s.yo(sesion(false)).avisoPrivacidad).toEqual({ vigente: AVISO_PRIVACIDAD_VIGENTE.version, aceptado: false });
  });

  it('AC-7: la reaceptación guarda la vigente con la IP y el canal de la sesión; otra versión → 409 sin escribir', async () => {
    const { s, db } = armar(false);
    const r = await s.aceptarAvisoPrivacidad(sesion(false), VIGENTE, IP);
    expect(db.aceptarAviso).toHaveBeenCalledWith('cuenta-1', { ...VIGENTE, ip: IP }, 'app');
    expect(r.avisoPrivacidad.aceptado).toBe(true);
    const e = await error(s.aceptarAvisoPrivacidad(sesion(false), { ...VIGENTE, version: '2020-01-01' }, IP));
    expect([e.estado, e.codigo]).toEqual([409, 'AVISO_DESACTUALIZADO']);
    expect(db.aceptarAviso).toHaveBeenCalledTimes(1);
  });
});
