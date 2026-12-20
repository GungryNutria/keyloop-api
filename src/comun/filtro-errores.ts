import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import type { Response } from 'express';
import { QueryFailedError } from 'typeorm';
import { ErrorNegocio } from '../core/errores';
import { MENSAJE_DIAS_PARA_PAGAR } from '../core/estado-cobranza';
import type { CampoInvalido, CuerpoError } from './error-api';

/** Reglas del núcleo: 422 salvo estos conflictos, que son 409 (los del cierre de caja: spec 011, D-3, D-11, D-13; el sugerido del reembolso: spec 019). */
const CONFLICTOS = new Set(['MES_YA_PAGADO', 'DIA_CERRADO', 'CIERRE_FUERA_DE_ORDEN', 'CIFRAS_CAMBIARON', 'SUGERIDO_CAMBIO']);

const POR_ESTADO: Record<number, { codigo: string; mensaje: string }> = {
  400: { codigo: 'VALIDACION', mensaje: 'La solicitud no es válida.' },
  401: { codigo: 'NO_AUTENTICADO', mensaje: 'Inicia sesión para continuar.' },
  403: { codigo: 'SIN_PERMISO', mensaje: 'No tienes permiso para esta acción.' },
  404: { codigo: 'NO_ENCONTRADO', mensaje: 'No se encontró lo que buscas.' },
  429: { codigo: 'DEMASIADOS_INTENTOS', mensaje: 'Demasiados intentos; espera un momento.' },
};

/**
 * CHECKs de la base (23514) que son datos inválidos del cliente y no errores internos: la validación previa los cubre, pero
 * una petición concurrente (dos PATCH que cambian D y N a la vez) o un camino sin validar llega hasta el CHECK. Salen como
 * el 400 `VALIDACION` de la validación previa. Un CHECK que no está aquí sigue siendo 500: señala un error del servidor.
 */
const CHECKS_DE_VALIDACION: Record<string, CampoInvalido> = {
  privadas_dias_para_pagar_ck: { campo: 'diasParaPagar', codigo: 'invalido', mensaje: MENSAJE_DIAS_PARA_PAGAR }, // spec 017, D-2
};

/** El campo inválido de un CHECK conocido (23514), o nulo si el error no es uno de ellos. */
export function campoDeCheck(error: unknown): CampoInvalido | null {
  if (!(error instanceof QueryFailedError)) return null;
  const { code, constraint } = error.driverError as { code?: string; constraint?: string };
  return code === '23514' && constraint !== undefined && Object.hasOwn(CHECKS_DE_VALIDACION, constraint) ? CHECKS_DE_VALIDACION[constraint] : null;
}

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

    // El parser JSON de Express (límite de 100 kb de Nest) rechaza un cuerpo enorme antes de llegar a la ruta: es un 413 del cliente, no un
    // error del servidor (spec 020 F2, S10: el webhook público no debe responder 500 ni dejar un stack en el log por eso).
    if (typeof error === 'object' && error !== null && (error as { type?: unknown }).type === 'entity.too.large') {
      res.status(413).json({ codigo: 'CUERPO_DEMASIADO_GRANDE', mensaje: 'La solicitud es demasiado grande.' } satisfies CuerpoError);
      return;
    }

    const campo = campoDeCheck(error);
    if (campo) {
      this.log.warn(`CHECK de la base traducido a 400 VALIDACION (campo ${campo.campo}).`);
      res.status(400).json({ codigo: 'VALIDACION', mensaje: 'Hay datos inválidos en la solicitud.', campos: [campo] } satisfies CuerpoError);
      return;
    }

    this.log.error(error instanceof Error ? (error.stack ?? error.message) : String(error));
    res.status(500).json({ codigo: 'ERROR_INTERNO', mensaje: 'Ocurrió un error inesperado.' } satisfies CuerpoError);
  }
}
