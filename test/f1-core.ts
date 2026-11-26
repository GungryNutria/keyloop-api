/** Datos ficticios del escenario F1 (Demo Norte) que comparten las pruebas del núcleo. Solo para pruebas. */
import type { Ciclo, Tarifa } from '../src/core/precios';
import type { TagCobro } from '../src/core/ticket';
import type { TipoTitular } from '../src/core/tipos';

export const HOY = '2026-12-05';

export const TARIFA_NORTE: Tarifa = {
  vigenteDesde: '2026-01-01',
  mensualResidente: 9000,
  mensualProveedor: 11500,
  mensualPersonalEspecial: 0,
  cicloEscolar: 20000,
  nuevoTag: 20000,
  reposicion: 15000,
  portaTag: 3000,
  anualidadMesesCobrados: 11,
  anualidadTarjetaSinPromo: true,
  ivaBp: 1600,
};

export const CICLOS_NORTE: Ciclo[] = [
  { id: 'c1', nombre: '2026-2027', inicio: '2026-08-01', fin: '2027-07-31' },
  { id: 'c2', nombre: '2027-2028', inicio: '2027-08-01', fin: '2028-07-31' },
];

export function tag(
  tagId: string,
  titularId: string,
  tipoTitular: TipoTitular,
  pagadoHasta: string | null,
  extra: Partial<TagCobro> = {},
): TagCobro {
  return { tagId, titularId, tipoTitular, pagadoHasta, sinCobro: false, estadoAdmin: 'activo', ...extra };
}
