/** Error de regla de negocio del núcleo. La capa HTTP lo traduce a { codigo, mensaje, detalles }. */
export class ErrorNegocio extends Error {
  constructor(
    readonly codigo: string,
    mensaje: string,
    readonly detalles?: Record<string, unknown>,
  ) {
    super(mensaje);
    this.name = 'ErrorNegocio';
  }
}
