import { ValidationError, ValidationPipe } from '@nestjs/common';
import { CampoInvalido, ErrorApi } from './error-api';

function aplanar(errores: ValidationError[], prefijo = ''): CampoInvalido[] {
  return errores.flatMap((e) => {
    const campo = prefijo ? `${prefijo}.${e.property}` : e.property;
    const propios = Object.keys(e.constraints ?? {}).map((codigo) => ({
      campo,
      codigo,
      mensaje: `El campo "${campo}" no es válido.`,
    }));
    return [...propios, ...aplanar(e.children ?? [], campo)];
  });
}

/** ValidationPipe global: rechaza campos desconocidos y responde 400 VALIDACION con `campos`. */
export function crearValidationPipe(): ValidationPipe {
  return new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
    exceptionFactory: (errores) =>
      new ErrorApi(400, 'VALIDACION', 'Hay datos inválidos en la solicitud.', { campos: aplanar(errores) }),
  });
}
