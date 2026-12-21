import type { Config } from '../../comun/config';
import { ErrorApi } from '../../comun/error-api';
import type { SesionResidente } from '../../comun/sesion';
import { AVISO_PRIVACIDAD_VIGENTE } from '../../core/aviso-privacidad';
import { TERMINOS_VIGENTES } from '../../core/terminos';
import type { AccesoResidenteDb, TitularResidente } from '../../db/acceso-residente';
import type { ContextoSolicitud } from '../../db/contexto-solicitud';
import type { TitularesService } from '../titulares/titulares.service';
import { AccesoResidenteService } from './acceso-residente.service';
import type { CrearContrasenaDto } from './acceso-residente.dto';

const T: TitularResidente = { id: 'tit-1', empresaId: 'emp-1', privadaId: 'priv-1', privadaNombre: 'Demo Norte', unidad: null, nombre: 'María' };
const AVISO = { version: AVISO_PRIVACIDAD_VIGENTE.version, sha256: AVISO_PRIVACIDAD_VIGENTE.sha256 };
const VIGENTES = { version: TERMINOS_VIGENTES.version, sha256: TERMINOS_VIGENTES.sha256 };
const IP = '203.0.113.9';

/** Spec 025 (T-5): los términos y condiciones al activar y la reaceptación. */
describe('términos y condiciones (spec 025, T-5)', () => {
  function armar(aceptados = true) {
    const db = {
      limite: jest.fn(async () => ({ permitido: true, reintentarEn: 0 })),
      verificacionVigente: jest.fn(async () => true),
      fijarContrasena: jest.fn(async () => ({ resultado: 'ok', cuentaId: 'cuenta-1' })),
      avisoAceptado: jest.fn(async () => true),
      terminosAceptados: jest.fn(async () => aceptados),
      aceptarTerminos: jest.fn(async () => undefined),
      resolverSesion: jest.fn(async () => ({ sesionId: 's', cuentaId: 'cuenta-1', celular: '8710000001', titulares: [T], titularActivoId: T.id })),
    };
    const config = { residenteSesion: { vidaMaximaDias: 30, inactividadDias: 7 } } as unknown as Config;
    const s = new AccesoResidenteService(db as unknown as AccesoResidenteDb, jest.fn(), config, {} as ContextoSolicitud, {} as TitularesService);
    return { s, db };
  }
  const dto = (extra: Partial<CrearContrasenaDto>): CrearContrasenaDto => ({ celular: '8710000001', proposito: 'activar', verificacion: 'v', contrasena: 'segura123', avisoPrivacidad: AVISO, ...extra });
  const error = async (p: Promise<unknown>) => {
    const e = (await p.then(() => null, (x: unknown) => x)) as ErrorApi;
    expect(e).toBeInstanceOf(ErrorApi);
    return { estado: e.getStatus(), ...(e.getResponse() as { codigo: string; mensaje: string; campos?: unknown }) };
  };

  it('activar con el aviso y sin terminos → 400 VALIDACION (terminos, requerido) sin tocar la verificación ni el límite', async () => {
    const { s, db } = armar();
    const e = await error(s.crearContrasena(dto({}), IP, 'web'));
    expect([e.estado, e.codigo, e.campos]).toEqual([400, 'VALIDACION', [expect.objectContaining({ campo: 'terminos', codigo: 'requerido' })]]);
    expect(db.verificacionVigente).not.toHaveBeenCalled();
    expect(db.limite).not.toHaveBeenCalled();
    expect(db.fijarContrasena).not.toHaveBeenCalled();
  });

  it('sin ninguno de los dos → un solo 400 con los dos campos', async () => {
    const { s } = armar();
    const e = await error(s.crearContrasena(dto({ avisoPrivacidad: undefined }), IP, 'web'));
    expect((e.campos as { campo: string }[]).map((c) => c.campo)).toEqual(['avisoPrivacidad', 'terminos']);
  });

  it('otra versión u otro hash → 409 TERMINOS_DESACTUALIZADOS sin tocar la verificación', async () => {
    for (const otro of [{ ...VIGENTES, version: '2020-01-01' }, { ...VIGENTES, sha256: 'f'.repeat(64) }]) {
      const { s, db } = armar();
      const e = await error(s.crearContrasena(dto({ terminos: otro }), IP, 'web'));
      expect([e.estado, e.codigo, e.mensaje]).toEqual([409, 'TERMINOS_DESACTUALIZADOS', 'Actualizamos los términos y condiciones. Recarga la página.']);
      expect(db.verificacionVigente).not.toHaveBeenCalled();
      expect(db.fijarContrasena).not.toHaveBeenCalled();
    }
  });

  it('aviso y términos desactualizados a la vez → 409 AVISO_DESACTUALIZADO (primero el aviso), sin tocar la verificación', async () => {
    const { s, db } = armar();
    const e = await error(s.crearContrasena(dto({ avisoPrivacidad: { ...AVISO, version: '2020-01-01' }, terminos: { ...VIGENTES, version: '2020-01-01' } }), IP, 'web'));
    expect([e.estado, e.codigo]).toEqual([409, 'AVISO_DESACTUALIZADO']);
    expect(db.verificacionVigente).not.toHaveBeenCalled();
  });

  it('con los dos vigentes, la aceptación de los términos (versión, hash e IP) va a fijarContrasena (misma transacción) y la sesión dice aceptados', async () => {
    const { s, db } = armar();
    const r = await s.crearContrasena(dto({ terminos: VIGENTES }), IP, 'web');
    const args = db.fijarContrasena.mock.calls[0] as unknown[];
    expect([args[8], args[9]]).toEqual([{ ...AVISO, ip: IP }, { ...VIGENTES, ip: IP }]);
    expect(r.terminos).toEqual({ vigente: TERMINOS_VIGENTES.version, aceptado: true });
  });

  it('recuperar sin terminos funciona y no guarda aceptación (la pide la compuerta)', async () => {
    const { s, db } = armar(false);
    const r = await s.crearContrasena(dto({ proposito: 'recuperar', avisoPrivacidad: undefined }), IP, 'app');
    expect((db.fijarContrasena.mock.calls[0] as unknown[])[9]).toBeUndefined();
    expect(r.terminos).toEqual({ vigente: TERMINOS_VIGENTES.version, aceptado: false });
  });

  const sesion = (terminosAceptados: boolean): SesionResidente => ({
    sesionId: 's', tokenSha256: 't', cuentaId: 'cuenta-1', celular: '8710000001', canal: 'app', titulares: [T], titular: T, avisoAceptado: true, terminosAceptados,
  });

  it('yo devuelve el estado de los términos de la sesión', () => {
    const { s } = armar();
    expect(s.yo(sesion(false)).terminos).toEqual({ vigente: TERMINOS_VIGENTES.version, aceptado: false });
  });

  it('la reaceptación guarda la vigente con la IP y el canal de la sesión; otra versión → 409 sin escribir', async () => {
    const { s, db } = armar(false);
    const r = await s.aceptarTerminos(sesion(false), VIGENTES, IP);
    expect(db.aceptarTerminos).toHaveBeenCalledWith('cuenta-1', { ...VIGENTES, ip: IP }, 'app');
    expect(r.terminos.aceptado).toBe(true);
    const e = await error(s.aceptarTerminos(sesion(false), { ...VIGENTES, version: '2020-01-01' }, IP));
    expect([e.estado, e.codigo]).toEqual([409, 'TERMINOS_DESACTUALIZADOS']);
    expect(db.aceptarTerminos).toHaveBeenCalledTimes(1);
  });
});
