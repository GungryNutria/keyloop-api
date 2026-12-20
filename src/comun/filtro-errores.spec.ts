import { Logger, type ArgumentsHost } from '@nestjs/common';
import { QueryFailedError } from 'typeorm';
import { ErrorNegocio } from '../core/errores';
import { MENSAJE_DIAS_PARA_PAGAR } from '../core/estado-cobranza';
import { campoDeCheck, FiltroErrores } from './filtro-errores';

/** El estado HTTP de un `ErrorNegocio` del núcleo: 422 salvo los conflictos (409). */
function estadoDe(codigo: string): number {
  let estado = 0;
  const res = { status: (s: number) => ((estado = s), res), json: () => res };
  const host = { switchToHttp: () => ({ getResponse: () => res }) } as unknown as ArgumentsHost;
  new FiltroErrores().catch(new ErrorNegocio(codigo, 'x'), host);
  return estado;
}

describe('FiltroErrores: conflictos del núcleo', () => {
  it('spec 011 (D-13): DIA_CERRADO, CIERRE_FUERA_DE_ORDEN y CIFRAS_CAMBIARON son 409; las demás reglas del cierre, 422', () => {
    expect(['MES_YA_PAGADO', 'DIA_CERRADO', 'CIERRE_FUERA_DE_ORDEN', 'CIFRAS_CAMBIARON'].map(estadoDe)).toEqual([409, 409, 409, 409]);
    expect(['FECHA_FUTURA', 'RETIRO_MAYOR_QUE_CONTADO', 'OBSERVACIONES_REQUERIDAS', 'MOTIVO_REQUERIDO'].map(estadoDe)).toEqual([422, 422, 422, 422]);
  });

  it('spec 019: SUGERIDO_CAMBIO es 409; REEMBOLSO_REQUERIDO, REEMBOLSO_EXCEDE y METODO_REQUERIDO son 422', () => {
    expect(['SUGERIDO_CAMBIO', 'REEMBOLSO_REQUERIDO', 'REEMBOLSO_EXCEDE', 'METODO_REQUERIDO'].map(estadoDe)).toEqual([409, 422, 422, 422]);
  });
});

/** Respuesta de `FiltroErrores` para un error cualquiera. */
function respuesta(error: unknown): { estado: number; cuerpo: unknown } {
  const r = { estado: 0, cuerpo: undefined as unknown };
  const res = { status: (s: number) => ((r.estado = s), res), json: (c: unknown) => ((r.cuerpo = c), res) };
  const host = { switchToHttp: () => ({ getResponse: () => res }) } as unknown as ArgumentsHost;
  new FiltroErrores().catch(error, host);
  return r;
}

/** Un error de pg como lo envuelve TypeORM: `driverError` con `code` y `constraint`. */
const errorPg = (code: string, constraint?: string): QueryFailedError =>
  new QueryFailedError('UPDATE "privadas" SET ...', [], Object.assign(new Error('violación'), { code, constraint }));

describe('FiltroErrores: CHECKs de la base (23514)', () => {
  beforeAll(() => jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined));
  beforeAll(() => jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined));
  afterAll(() => jest.restoreAllMocks());

  it('spec 017 (D-2): privadas_dias_para_pagar_ck → 400 VALIDACION con campos[diasParaPagar] (mismo cuerpo que la validación del PATCH)', () => {
    expect(respuesta(errorPg('23514', 'privadas_dias_para_pagar_ck'))).toEqual({
      estado: 400,
      cuerpo: { codigo: 'VALIDACION', mensaje: 'Hay datos inválidos en la solicitud.', campos: [{ campo: 'diasParaPagar', codigo: 'invalido', mensaje: MENSAJE_DIAS_PARA_PAGAR }] },
    });
  });

  it('un CHECK que no es de validación, otro código de pg con esa restricción o un error cualquiera siguen siendo 500', () => {
    const interno = { codigo: 'ERROR_INTERNO', mensaje: 'Ocurrió un error inesperado.' };
    for (const e of [errorPg('23514', 'tags_estado_admin_ck'), errorPg('23514'), errorPg('23514', 'constructor'), errorPg('23505', 'privadas_dias_para_pagar_ck'), new Error('x')]) {
      expect(respuesta(e)).toEqual({ estado: 500, cuerpo: interno });
    }
    expect(campoDeCheck(errorPg('23514', 'privadas_dias_para_pagar_ck'))?.campo).toBe('diasParaPagar');
    expect(campoDeCheck({ driverError: { code: '23514', constraint: 'privadas_dias_para_pagar_ck' } })).toBeNull();
  });
});

describe('FiltroErrores: cuerpo demasiado grande (spec 020 F2, S10)', () => {
  it('el error del parser JSON (entity.too.large) es 413 sin stack en el log; otro error del parser no cambia', () => {
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation();
    try {
      const grande = Object.assign(new Error('request entity too large'), { type: 'entity.too.large', status: 413, expose: true });
      expect(respuesta(grande)).toEqual({ estado: 413, cuerpo: { codigo: 'CUERPO_DEMASIADO_GRANDE', mensaje: 'La solicitud es demasiado grande.' } });
      expect(error).not.toHaveBeenCalled();
      expect(respuesta(Object.assign(new Error('x'), { type: 'otro' })).estado).toBe(500);
    } finally {
      error.mockRestore();
    }
  });
});
