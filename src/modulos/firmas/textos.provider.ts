import type { Provider } from '@nestjs/common';
import type { Config } from '../../comun/config';
import { type CatalogoTextos, cargarTextos } from '../../comun/textos-firma';
import { CONFIG } from '../../db/db.module';

export const TEXTOS_FIRMA = 'TEXTOS_FIRMA';

/** Los textos se leen y se comprueban al arrancar: si alguno no es el declarado, la API no arranca. */
export const textosFirma: Provider = { provide: TEXTOS_FIRMA, inject: [CONFIG], useFactory: (c: Config): CatalogoTextos => cargarTextos(c.appEnv === 'production') };
