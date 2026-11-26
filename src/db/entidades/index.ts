import * as plataforma from './plataforma.entity';
import * as catalogos from './catalogos.entity';
import * as titulares from './titulares.entity';
import * as cobro from './cobro.entity';
import * as panel from './panel.entity';

export * from './plataforma.entity';
export * from './catalogos.entity';
export * from './titulares.entity';
export * from './cobro.entity';
export * from './panel.entity';

/** Todas las entidades, para DataSources que no pueden usar globs (pruebas). */
export const ENTIDADES = [
  ...Object.values(plataforma),
  ...Object.values(catalogos),
  ...Object.values(titulares),
  ...Object.values(cobro),
  ...Object.values(panel),
];
