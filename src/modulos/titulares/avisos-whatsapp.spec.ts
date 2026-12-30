import { getMetadataArgsStorage } from 'typeorm';
import type { AltasEnEsperaService } from '../altas-en-espera/altas-en-espera.service';
import type { Config } from '../../comun/config';
import { ErrorApi } from '../../comun/error-api';
import { TELEFONO_PROVISIONAL } from '../../core/contacto';
import type { ContextoSolicitud } from '../../db/contexto-solicitud';
import { Privada } from '../../db/entidades';
import type { BitacoraService } from '../bitacora/bitacora.service';
import type { TarifasService } from '../catalogos/catalogos.service';
import { TitularesService } from './titulares.service';
import { vistaAviso } from './avisos-whatsapp';

const TITULAR = { id: 'tit-1', empresaId: 'emp-1', privadaId: 'priv-1', estado: 'activo', celular: '8711234567' };
const EN = new Date('2026-12-05T15:00:00Z');

/** El servicio con la base y la bitácora de mentira: `filas` son las lecturas de `consentimientos_whatsapp`, en orden. */
function armar(titular: object | null = TITULAR, filas: unknown[][] = [[], []]) {
  const lecturas = [...filas];
  const query = jest.fn(async (sql: string, _params?: unknown[]) => (sql.startsWith('SELECT') ? (lecturas.shift() ?? []) : []));
  const qb = { setLock: () => qb, where: () => qb, getOne: jest.fn(async () => titular) };
  const m = { query, createQueryBuilder: jest.fn(() => qb) };
  const contexto = { manager: () => m, sesion: () => ({ privadaActivaId: 'priv-1', usuarioId: 'usr-1' }) };
  const bitacora = { registrar: jest.fn(async () => undefined) };
  const s = new TitularesService(contexto as unknown as ContextoSolicitud, bitacora as unknown as BitacoraService, {} as TarifasService, {} as Config, {} as AltasEnEsperaService);
  const escrituras = () => query.mock.calls.filter(([sql]) => sql.startsWith('INSERT'));
  return { s, bitacora, escrituras };
}
const fila = (acepta: boolean, celular = '8711234567', origen = 'caja') => ({ acepta, celular, origen, actualizado_en: EN });

describe('TitularesService.avisosWhatsapp (spec 021, AC-13 a AC-15)', () => {
  it('caja: aceptar guarda con el celular de hoy y deja la bitácora con el usuario', async () => {
    const { s, bitacora, escrituras } = armar(TITULAR, [[], [fila(true)]]);
    expect(await s.avisosWhatsapp('tit-1', true)).toEqual({ acepta: true, actualizadoEn: EN.toISOString(), origen: 'caja' });
    expect(escrituras()[0][1]).toEqual(['emp-1', 'priv-1', 'tit-1', '8711234567', true, 'caja', null, 'usr-1']);
    expect(bitacora.registrar).toHaveBeenCalledWith({ entidad: 'titular', entidadId: 'tit-1', privadaId: 'priv-1', accion: 'avisos_whatsapp', antes: { acepta: false }, despues: { acepta: true, origen: 'caja' } });
  });

  it('portal: la bitácora y la fila llevan la cuenta del residente y no el usuario', async () => {
    const { s, bitacora, escrituras } = armar(TITULAR, [[fila(true)], [fila(false, '8711234567', 'portal')]]);
    const autor = { cuentaResidenteId: 'cta-1', empresaId: 'emp-1', privadaId: 'priv-1', titularId: 'tit-1' };
    expect((await s.avisosWhatsapp('tit-1', false, autor)).acepta).toBe(false);
    expect(escrituras()[0][1]).toEqual(['emp-1', 'priv-1', 'tit-1', '8711234567', false, 'portal', 'cta-1', null]);
    expect(bitacora.registrar).toHaveBeenCalledWith(expect.objectContaining({ accion: 'avisos_whatsapp', despues: { acepta: false, origen: 'portal' }, empresaId: 'emp-1', cuentaResidenteId: 'cta-1' }));
    await expect(s.avisosWhatsapp('otro', true, autor)).rejects.toMatchObject({ status: 404 });
  });

  it('si lo vigente no cambia no escribe ni deja bitácora', async () => {
    const { s, bitacora, escrituras } = armar(TITULAR, [[fila(true)]]);
    expect((await s.avisosWhatsapp('tit-1', true)).acepta).toBe(true);
    expect([escrituras().length, bitacora.registrar.mock.calls.length]).toEqual([0, 0]);
  });

  it('AC-14: aceptado con otro celular cuenta como no aceptado: aceptar otra vez sí escribe', async () => {
    const { s, bitacora } = armar(TITULAR, [[fila(true, '8719999999')], [fila(true)]]);
    await s.avisosWhatsapp('tit-1', true);
    expect(bitacora.registrar).toHaveBeenCalledWith(expect.objectContaining({ antes: { acepta: false } }));
  });

  it('sin celular real es 422 SIN_CELULAR; en baja, 409; inexistente, 404; nada se escribe', async () => {
    for (const [titular, estado, codigo] of [
      [{ ...TITULAR, celular: TELEFONO_PROVISIONAL }, 422, 'SIN_CELULAR'],
      [{ ...TITULAR, estado: 'baja' }, 409, 'TITULAR_EN_BAJA'],
      [null, 404, 'NO_ENCONTRADO'],
    ] as const) {
      const { s, bitacora, escrituras } = armar(titular);
      const e = (await s.avisosWhatsapp('tit-1', true).catch((x: unknown) => x)) as ErrorApi;
      expect([e.getStatus(), (e.getResponse() as { codigo: string }).codigo]).toEqual([estado, codigo]);
      expect([escrituras().length, bitacora.registrar.mock.calls.length]).toEqual([0, 0]);
    }
  });

  it('vistaAviso: sin fila, todo nulo y no acepta', () => {
    expect(vistaAviso(null, '8711234567')).toEqual({ acepta: false, actualizadoEn: null, origen: null });
  });
});

describe('Privada: valores por omisión de los recordatorios (spec 021, AC-1)', () => {
  it('apagados, a las 9, aviso 1 a 3 días y aviso 2 apagado a 2 días', () => {
    const omision = Object.fromEntries(
      getMetadataArgsStorage().columns.filter((c) => c.target === Privada && ['recordatoriosActivos', 'recordatoriosHora', 'avisoVenceDias', 'avisoPlazoActivo', 'avisoPlazoDias'].includes(c.propertyName)).map((c) => [c.propertyName, c.options.default]),
    );
    expect(omision).toEqual({ recordatoriosActivos: false, recordatoriosHora: 9, avisoVenceDias: 3, avisoPlazoActivo: false, avisoPlazoDias: 2 });
  });
});
