import type { ArgumentsHost } from '@nestjs/common';
import { ErrorNegocio } from '../core/errores';
import { FiltroErrores } from './filtro-errores';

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
});
