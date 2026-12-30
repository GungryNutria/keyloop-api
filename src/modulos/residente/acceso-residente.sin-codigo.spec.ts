import type { Config } from '../../comun/config';
import { AVISO_PRIVACIDAD_VIGENTE } from '../../core/aviso-privacidad';
import { TERMINOS_VIGENTES } from '../../core/terminos';
import type { AccesoResidenteDb } from '../../db/acceso-residente';
import type { ContextoSolicitud } from '../../db/contexto-solicitud';
import type { BitacoraService } from '../bitacora/bitacora.service';
import type { TitularesService } from '../titulares/titulares.service';
import { AccesoResidenteService } from './acceso-residente.service';

/**
 * Spec 031: los modos y sus rutas. Una `db` que falla si se toca prueba que el 404 por modo llega antes de cualquier límite,
 * consulta o argon2 (AC-2, AC-3).
 */
const AVISO = { version: AVISO_PRIVACIDAD_VIGENTE.version, sha256: AVISO_PRIVACIDAD_VIGENTE.sha256 };
const TERMINOS = { version: TERMINOS_VIGENTES.version, sha256: TERMINOS_VIGENTES.sha256 };

function armar(codigoModo: Config['codigoModo']) {
  const llamadas: string[] = [];
  const db = new Proxy({}, { get: (_t, nombre: string) => async () => { llamadas.push(nombre); throw new Error(`no debía tocar la base: ${nombre}`); } });
  const config = { codigoModo, residenteSesion: { vidaMaximaDias: 30, inactividadDias: 7 } } as unknown as Config;
  const s = new AccesoResidenteService(db as unknown as AccesoResidenteDb, jest.fn(), config, {} as ContextoSolicitud, {} as TitularesService, {} as BitacoraService);
  return { s, llamadas };
}
const sinBase = (llamadas: string[]) => expect(llamadas).toEqual([]);

describe('AccesoResidenteService: modos con y sin código (spec 031)', () => {
  it('409 CONTRASENA_CAMBIADA: si el hash comprobado ya no es el vigente no cambia nada', async () => {
    const { hash } = await import('@node-rs/argon2');
    const guardado = await hash('actual-clave-1');
    const db = {
      limite: async () => ({ permitido: true, reintentarEn: 0 }),
      buscarCuenta: async () => ({ id: 'c1', hash: guardado }),
      liberarLimite: async () => undefined,
      cambiarContrasena: jest.fn(async () => false),
    };
    const s = new AccesoResidenteService(db as unknown as AccesoResidenteDb, jest.fn(), { codigoModo: 'registro' } as unknown as Config, {} as ContextoSolicitud, {} as TitularesService, {} as BitacoraService);
    const sesion = { celular: '8710000003', tokenSha256: 'sha' } as never;
    await expect(s.cambiarContrasena(sesion, { actual: 'actual-clave-1', nueva: 'nueva-clave-77' })).rejects.toMatchObject({ status: 409, response: { codigo: 'CONTRASENA_CAMBIADA' } });
    expect(db.cambiarContrasena).toHaveBeenCalledWith('c1', guardado, expect.stringContaining('$argon2'), 'sha');
  });

  it('RQ-2: la contraseña nueva inválida se reporta en el campo `nueva`, sin contar intento', async () => {
    const { s, llamadas } = armar('registro');
    await expect(s.cambiarContrasena({ celular: '8710000003', tokenSha256: 'sha' } as never, { actual: 'x', nueva: 'corta1' })).rejects.toMatchObject({ status: 400, response: { campos: [{ campo: 'nueva', codigo: 'corta' }] } });
    sinBase(llamadas);
  });

  it.each(['registro', 'whatsapp', null] as const)('AC-3: con modo %s acceso/crear es 404 y no toca la base', async (modo) => {
    const { s, llamadas } = armar(modo);
    await expect(s.crearCuenta({ celular: '8710000003', contrasena: 'clave-nueva-123', avisoPrivacidad: AVISO, terminos: TERMINOS }, '203.0.113.1', 'app')).rejects.toMatchObject({ status: 404 });
    sinBase(llamadas);
  });

  it('AC-2: con modo ninguno los tres endpoints de código son 404 y no tocan la base', async () => {
    const { s, llamadas } = armar('ninguno');
    await expect(s.solicitarCodigo('8710000003', 'activar', '203.0.113.1')).rejects.toMatchObject({ status: 404 });
    await expect(s.verificar('8710000003', 'activar', '123456')).rejects.toMatchObject({ status: 404 });
    await expect(s.crearContrasena({ celular: '8710000003', proposito: 'activar', verificacion: 'v', contrasena: 'clave-nueva-123', avisoPrivacidad: AVISO, terminos: TERMINOS }, '203.0.113.1', 'app')).rejects.toMatchObject({ status: 404 });
    sinBase(llamadas);
  });

  it('AC-2: con modo ninguno `codigo` se traduce a `crear` y nunca se emite un código', async () => {
    const llamadas: string[] = [];
    const db = {
      limite: async () => ({ permitido: true, reintentarEn: 0 }),
      estadoCelular: async () => 'codigo',
      liberarLimite: async () => undefined,
      emitirCodigo: async () => void llamadas.push('emitirCodigo'),
    };
    const enviar = jest.fn();
    const s = new AccesoResidenteService(db as unknown as AccesoResidenteDb, enviar, { codigoModo: 'ninguno' } as unknown as Config, {} as ContextoSolicitud, {} as TitularesService, {} as BitacoraService);
    expect(await s.consultarCelular('8710000003', '203.0.113.1')).toEqual({ siguiente: 'crear' });
    expect(llamadas).toEqual([]);
    expect(enviar).not.toHaveBeenCalled();
  });
});
