import { sumarDias } from '../../../core/meses';
import type { CalendarioDto } from '../calendario.dto';

export type Marca = 'vence' | 'pagar' | 'corte';

/** Qué es cada día según los cortes: los días para pagar van del vencimiento al anterior al corte, y pueden seguir en el mes siguiente. */
export function marcasDelAnio(c: Pick<CalendarioDto, 'mesAnterior' | 'meses'>): Map<string, Marca> {
  const marcas = new Map<string, Marca>();
  for (const m of [c.mesAnterior, ...c.meses]) {
    for (let dia = sumarDias(m.inicio, 1); dia < m.corte; dia = sumarDias(dia, 1)) marcas.set(dia, 'pagar');
    marcas.set(m.corte, 'corte');
  }
  // Después: con D + N cerca de 28 el corte recorrido puede caer en el vencimiento siguiente o pasarlo, y el vencimiento manda.
  for (const m of c.meses) if (marcas.get(m.inicio) !== 'corte') marcas.set(m.inicio, 'vence');
  return marcas;
}
