import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import type { Response } from 'express';
import { ErrorNegocio } from '../core/errores';
import type { CuerpoError } from './error-api';

/** Reglas del núcleo: 422 salvo estos conflictos, que son 409 (los del cierre de caja: spec 011, D-3, D-11, D-13). */
const CONFLICTOS = new Set(['MES_YA_PAGADO', 'DIA_CERRADO', 'CIERRE_FUERA_DE_ORDEN', 'CIFRAS_CAMBIARON']);

const POR_ESTADO: Record<number, { codigo: string; mensaje: string }> = {
  400: { codigo: 'VALIDACION', mensaje: 'La solicitud no es válida.' },
  401: { codigo: 'NO_AUTENTICADO', mensaje: 'Inicia sesión para continuar.' },
  403: { codigo: 'SIN_PERMISO', mensaje: 'No tienes permiso para esta acción.' },
  404: { codigo: 'NO_ENCONTRADO', mensaje: 'No se encontró lo que buscas.' },
  429: { codigo: 'DEMASIADOS_INTENTOS', mensaje: 'Demasiados intentos; espera un momento.' },
};

function esCuerpoError(x: unknown): x is CuerpoError {
  return typeof x === 'object' && x !== null && 'codigo' in x && 'mensaje' in x;
}

/** Todo error sale como { codigo, mensaje, campos?, detalles? } con mensaje en español. */
@Catch()
export class FiltroErrores implements ExceptionFilter {
  private readonly log = new Logger(FiltroErrores.name);

  catch(error: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();

    if (error instanceof ErrorNegocio) {
      const cuerpo: CuerpoError = { codigo: error.codigo, mensaje: error.message, ...(error.detalles ? { detalles: error.detalles } : {}) };
      res.status(CONFLICTOS.has(error.codigo) ? 409 : 422).json(cuerpo);
      return;
    }

    if (error instanceof HttpException) {
      const estado = error.getStatus();
      const cuerpo = error.getResponse();
      const generico = POR_ESTADO[estado] ?? { codigo: 'ERROR_HTTP', mensaje: 'No se pudo completar la solicitud.' };
      res.status(estado).json(esCuerpoError(cuerpo) ? cuerpo : generico);
      return;
    }

    this.log.error(error instanceof Error ? (error.stack ?? error.message) : String(error));
    res.status(500).json({ codigo: 'ERROR_INTERNO', mensaje: 'Ocurrió un error inesperado.' } satisfies CuerpoError);
  }
}
