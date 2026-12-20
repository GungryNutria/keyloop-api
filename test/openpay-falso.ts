import type { CargoCreado, DatosCargo, PasarelaPagos, ResultadoOpenpay } from '../src/comun/openpay';

/** La URL del formulario de pago que daría el sandbox de Openpay para el cargo `id`. */
export const urlSandbox = (id: string) => `https://sandbox-api.openpay.mx/v1/mprueba0000000000000/charges/${id}/card_capture`;

/**
 * Pasarela falsa para las pruebas (spec 020 F2): guarda lo que recibió cada cargo y responde lo que diga `responder` (por omisión, el cargo
 * con la URL del sandbox). No usa la red ni las llaves.
 */
export function openpayFalso() {
  const cargos: DatosCargo[] = [];
  let siguiente = 1;
  const f = {
    cargos,
    /** Lo que responde el próximo cargo; vuelve al de omisión después de usarse. */
    responder: null as ((d: DatosCargo) => ResultadoOpenpay<CargoCreado>) | null,
    pasarela: {
      crearCargo: async (d: DatosCargo): Promise<ResultadoOpenpay<CargoCreado>> => {
        cargos.push(d);
        const r = f.responder;
        f.responder = null;
        if (r) return r(d);
        const id = `trprueba${String(siguiente++).padStart(4, '0')}`;
        return { ok: true, valor: { id, estado: 'charge_pending', url: urlSandbox(id) } };
      },
    } satisfies PasarelaPagos,
  };
  return f;
}
