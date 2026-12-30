import { ErrorApi } from '../../comun/error-api';
import { celularVisible, normalizarCelular } from '../../core/contacto';

type Valor = string | boolean | null | undefined;

const recortado = (x: Valor): string | null => (typeof x === 'string' && x.trim() !== '' ? x.trim() : null);
/** Como se compara cada campo; los demás, recortados. Vacío, nulo y el teléfono provisional son lo mismo. */
const COMPARABLE: Record<string, (x: Valor) => string | boolean | null> = {
  celular: (x) => celularVisible(normalizarCelular(recortado(x)) ?? recortado(x)),
  correo: (x) => recortado(x)?.toLowerCase() ?? null,
  unidadId: (x) => recortado(x)?.toLowerCase() ?? null,
  vehiculoId: (x) => recortado(x)?.toLowerCase() ?? null,
  conFactura: (x) => x === true,
};

/**
 * SCRUM-85: 409 `TITULAR_CAMBIO` si algún campo que se manda ya no vale lo que la persona tenía en pantalla (`visto`) ni lo que quiere guardar: otra
 * persona lo cambió. Los campos que no vengan en `visto` no se revisan. `vigente` se lee con la fila ya bloqueada, y se llama antes de escribir.
 */
export function exigirVistos<C extends string>(campos: readonly C[], vigente: Record<C, Valor>, nuevos: Partial<Record<C, Valor>>, visto: Partial<Record<C, Valor>> | null | undefined): void {
  if (!visto) return;
  const distintos = campos.filter((c) => {
    if (visto[c] === undefined || nuevos[c] === undefined) return false;
    const comparable = COMPARABLE[c] ?? recortado;
    const actual = comparable(vigente[c]);
    return actual !== comparable(visto[c]) && actual !== comparable(nuevos[c]);
  });
  if (distintos.length === 0) return;
  throw new ErrorApi(409, 'TITULAR_CAMBIO', 'Otra persona cambió estos datos. Revísalos y vuelve a guardar.', {
    detalles: { campos: distintos, vigentes: Object.fromEntries(distintos.map((c) => [c, c === 'celular' ? celularVisible(vigente[c] as string | null) : vigente[c]])) },
  });
}
