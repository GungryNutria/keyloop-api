import { HttpException } from '@nestjs/common';

export interface CampoInvalido {
  campo: string;
  codigo: string;
  mensaje: string;
}

export interface CuerpoError {
  codigo: string;
  mensaje: string;
  campos?: CampoInvalido[];
  detalles?: Record<string, unknown>;
}

/** Error de negocio con el formato del contrato: { codigo, mensaje, campos?, detalles? }. */
export class ErrorApi extends HttpException {
  constructor(estado: number, codigo: string, mensaje: string, extra: Pick<CuerpoError, 'campos' | 'detalles'> = {}) {
    super({ codigo, mensaje, ...extra } satisfies CuerpoError, estado);
  }
}
