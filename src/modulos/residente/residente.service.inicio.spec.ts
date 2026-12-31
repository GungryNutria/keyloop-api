import { cargarConfig, type Config } from '../../comun/config';
import { AVISO_PRIVACIDAD_VIGENTE } from '../../core/aviso-privacidad';
import type { ContextoSolicitud } from '../../db/contexto-solicitud';
import { Privada, Titular } from '../../db/entidades';
import type { TitularesService } from '../titulares/titulares.service';
import { ResidenteService } from './residente.service';

/** SCRUM-92: sin calendario de cobro (el corte fijo). */
jest.mock('../calendario/calendario', () => ({ calendarioDe: async () => null }));

const T = { id: 'tit-1', empresaId: 'emp', privadaId: 'priv', privadaNombre: 'Demo Norte', unidad: null, nombre: 'María Ejemplo' };
const BASE = { APP_ENV: 'development', DATABASE_URL: 'postgres://a:x@h/k', DATABASE_URL_MIGRACIONES: 'postgres://o:x@h/k', APP_ORIGEN: 'https://keyloop.example' };
const LLAVES = {
  OPENPAY_MERCHANT_ID: 'mzdtln0bmtms6o3kck8f', OPENPAY_LLAVE_PRIVADA: 'sk_0123456789abcdef0123456789abcdef', OPENPAY_WEBHOOK_USUARIO: 'openpay-webhook', OPENPAY_WEBHOOK_CLAVE_SHA256: 'a'.repeat(64),
};
const DEFINITIVOS = { version: '2027-01-01', sha256: 'c'.repeat(64), borrador: false };
const BORRADOR = { ...DEFINITIVOS, borrador: true };

/**
 * `InicioDto.privada.pagosEnLinea` (spec 020 F2, T-2b): la misma condición con la que el Pagar responde PAGO_EN_LINEA_NO_DISPONIBLE. Las
 * configuraciones salen de `cargarConfig` real, así que un mutante en `residente.service` (quitar `config.pagosEnLinea.pagar &&`) o en
 * `config.ts` (calcular `pagar` solo con el modo, sin los términos) pone en rojo un caso.
 */
describe('ResidenteService.inicio: pagosEnLinea (T-2b)', () => {
  const inicio = async (config: Config, privadaActiva: boolean) => {
    const m = {
      findOneBy: async (e: unknown) => (e === Titular ? { id: T.id, nombre: T.nombre, celular: '8710000001', tenencia: 'propietario' } : null),
      findOneByOrFail: async (e: unknown) => (e === Privada ? { id: 'priv', empresaId: 'emp', nombre: 'Demo Norte', zonaHoraria: 'America/Monterrey' } : null),
      find: async () => [],
      query: async () => [{ existe: false, pagar: privadaActiva }],
    };
    const contexto = { manager: () => m, sesionResidente: () => ({ cuentaId: 'c', titular: T }) } as unknown as ContextoSolicitud;
    return (await new ResidenteService(contexto, {} as TitularesService, config).inicio()).privada.pagosEnLinea;
  };

  it('verdadero solo con el Pagar disponible (modo encendido y términos que lo permiten) y la privada activa', async () => {
    const sandbox = cargarConfig({ ...BASE, PAGOS_EN_LINEA_MODO: 'sandbox', ...LLAVES });
    expect([await inicio(sandbox, true), await inicio(sandbox, false)]).toEqual([true, false]);
  });

  it('mata «quitar la condición del servidor»: modo apagado con la privada activa es falso', async () => {
    const apagado = cargarConfig({ ...BASE, ...LLAVES });
    expect(apagado.pagosEnLinea.modo).toBe('apagado');
    expect(await inicio(apagado, true)).toBe(false);
  });

  it('mata «pagar solo con el modo»: modo activo en producción con términos en borrador es falso; con definitivos, verdadero', async () => {
    const env = { ...BASE, APP_ENV: 'production', PAGOS_EN_LINEA_MODO: 'produccion', ...LLAVES };
    const borrador = cargarConfig(env, AVISO_PRIVACIDAD_VIGENTE, BORRADOR);
    expect([borrador.pagosEnLinea.modo, await inicio(borrador, true)]).toEqual(['produccion', false]);
    expect(await inicio(cargarConfig(env, AVISO_PRIVACIDAD_VIGENTE, DEFINITIVOS), true)).toBe(true);
  });
});
