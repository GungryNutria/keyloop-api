import type { CargoCreado, DatosCargo, PasarelaPagos, ResultadoOpenpay } from '../src/comun/openpay';

/** La URL del formulario de pago que daría el sandbox de Openpay para el cargo `id` (host y ruta confirmados contra el sandbox). */
export const urlSandbox = (id: string) => `https://sandbox-api.openpay.mx/v1/mprueba0000000000000/charges/${id}/card_capture`;

type Respuesta = ResultadoOpenpay<CargoCreado>;

/**
 * Pasarela falsa para las pruebas (spec 020 F2): guarda lo que recibió cada cargo y responde lo que diga `responder` (por omisión, el cargo
 * con la URL del sandbox). `responder` puede ser asíncrono (p. ej. para revisar la base mientras la api espera a Openpay, AC-27) y recibe
 * `normal()`, que da la respuesta de omisión. No usa la red ni las llaves.
 */
export function openpayFalso() {
  const cargos: DatosCargo[] = [];
  let siguiente = 1;
  const normal = (): Respuesta => {
    const id = `trprueba${String(siguiente++).padStart(4, '0')}`;
    return { ok: true, valor: { id, estado: 'charge_pending', url: urlSandbox(id) } };
  };
  const f = {
    cargos,
    /** Lo que responde el próximo cargo; vuelve al de omisión después de usarse. */
    responder: null as ((d: DatosCargo, normal: () => Respuesta) => Respuesta | Promise<Respuesta>) | null,
    pasarela: {
      crearCargo: async (d: DatosCargo): Promise<Respuesta> => {
        cargos.push(d);
        const r = f.responder;
        f.responder = null;
        return r ? r(d, normal) : normal();
      },
    } satisfies PasarelaPagos,
  };
  return f;
}
