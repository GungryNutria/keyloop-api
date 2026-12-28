import { ErrorApi } from '../../comun/error-api';

export const apagado = (): ErrorApi => new ErrorApi(409, 'DOCUMENTOS_APAGADOS', 'Los documentos no están disponibles todavía.');
