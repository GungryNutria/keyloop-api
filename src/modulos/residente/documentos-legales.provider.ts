import type { Provider } from '@nestjs/common';
import { cargarDocumentosLegales } from '../../comun/documentos-legales';

export const DOCUMENTOS_LEGALES = 'DOCUMENTOS_LEGALES';

/** Los textos se leen y se comprueban al arrancar: si alguno no es el vigente, la API no arranca. */
export const documentosLegales: Provider = { provide: DOCUMENTOS_LEGALES, useFactory: () => cargarDocumentosLegales() };
