import type { CargoConsultado, CargoCreado, DatosCargo, PasarelaPagos, ReembolsoHecho, ResultadoOpenpay } from '../src/comun/openpay';
import { METODO_PASARELA } from '../src/core/pago-en-linea';

/** La URL del formulario de pago que daría el sandbox de Openpay para el cargo `id` (host y ruta confirmados contra el sandbox). */
export const urlSandbox = (id: string) => `https://sandbox-api.openpay.mx/v1/mprueba0000000000000/charges/${id}/card_capture`;

type Respuesta = ResultadoOpenpay<CargoCreado>;
/** Una operación de la pasarela, para la sonda `durante`. */
export type OperacionFalsa = 'crear' | 'consultar' | 'buscar' | 'reembolsar';

const centavos = (importe: string) => Math.round(Number(importe) * 100);

/** Spec 025: la referencia SPEI que daría el sandbox para el cargo `id` (la CLABE de 18 dígitos cambia con el cargo). */
export const referenciaSandbox = (id: string) => ({
  clabe: `6461801094${String(id.replace(/\D/g, '')).padStart(8, '0').slice(-8)}`, banco: 'STP', referencia: `REF${id}`, convenio: '1411217',
});

/**
 * Pasarela falsa para las pruebas (spec 020 F2): guarda lo que recibió cada cargo y responde lo que diga `responder` (por omisión, el cargo
 * con la URL del sandbox; con SPEI, spec 025, la referencia del sandbox). `responder` puede ser asíncrono (p. ej. para revisar la base mientras la api espera a Openpay, AC-27) y recibe
 * `normal()`, que da la respuesta de omisión. No usa la red ni las llaves.
 *
 * T-3: además lleva el estado de los cargos «en Openpay» (`remotos`): `normal()` registra el cargo `charge_pending` con su importe, su
 * `order_id` y su método (aunque luego la respuesta se pierda: `responder = (_d, normal) => (normal(), timeout)`); `cobrar` lo pasa a
 * `completed` (con cambios para los discriminantes); `consultas` guarda cada GET (`<cargo>` o `orden:<pagoId>`) y `reembolsos` cada POST de
 * reembolso (T-0 019: con `importeCentavos` si fue parcial; el falso acumula los parciales en `reembolsadoCentavos`, supuesto que verifica la
 * T-8 en el sandbox). `durante` (persistente) corre dentro de cada llamada, antes de responder: para sondear la base o sincronizar carreras.
 */
export function openpayFalso() {
  const cargos: DatosCargo[] = [];
  const remotos = new Map<string, CargoConsultado>();
  const consultas: string[] = [];
  const reembolsos: { cargoId: string; descripcion: string; importeCentavos?: number }[] = [];
  let siguiente = 1;
  const registrar = (d: DatosCargo): Respuesta => {
    const id = `trprueba${String(siguiente++).padStart(4, '0')}`;
    // Spec 025: con SPEI el cargo es `bank_account`, `in_progress`, sin URL y con la referencia de la transferencia.
    const spei = d.medio === 'spei';
    const estado = spei ? 'in_progress' : 'charge_pending';
    const url = spei ? null : urlSandbox(id);
    remotos.set(id, {
      id, estado, importeCentavos: centavos(d.importe), moneda: 'MXN', ordenId: d.ordenId, metodo: METODO_PASARELA[d.medio], reembolsado: false, autorizacion: null, pagadoEn: null, url,
      spei: spei ? referenciaSandbox(id) : null,
    });
    return { ok: true, valor: { id, estado, url, spei: spei ? referenciaSandbox(id) : null } };
  };
  const f = {
    cargos,
    remotos,
    consultas,
    reembolsos,
    /** Lo que responde el próximo cargo; vuelve al de omisión después de usarse. */
    responder: null as ((d: DatosCargo, normal: () => Respuesta) => Respuesta | Promise<Respuesta>) | null,
    /** Lo que responde el próximo reembolso (por omisión: hecho, y el cargo queda reembolsado); vuelve al de omisión después de usarse. */
    responderReembolso: null as ((cargoId: string) => ResultadoOpenpay<ReembolsoHecho>) | null,
    /** Corre dentro de cada llamada a la pasarela (persistente hasta que se quite). */
    durante: null as ((op: OperacionFalsa, id: string) => Promise<void>) | null,
    /** El cargo de ese pago (por `order_id`). */
    cargoDe: (pagoId: string): CargoConsultado => {
      const c = [...remotos.values()].find((x) => x.ordenId === pagoId);
      if (!c) throw new Error(`El falso no tiene cargo para el pago ${pagoId}`);
      return c;
    },
    /**
     * El residente pagó en el formulario de Openpay (o, spec 025, transfirió a la referencia SPEI): el cargo queda `completed` (con `cambios`
     * para simular un cargo distinto o un monto distinto).
     */
    cobrar: (pagoId: string, cambios: Partial<CargoConsultado> = {}): CargoConsultado => {
      const c = f.cargoDe(pagoId);
      Object.assign(c, { estado: 'completed', autorizacion: '801585', pagadoEn: new Date(), ...cambios });
      return c;
    },
    pasarela: {
      crearCargo: async (d: DatosCargo): Promise<Respuesta> => {
        cargos.push(d);
        await f.durante?.('crear', d.ordenId);
        const r = f.responder;
        f.responder = null;
        return r ? r(d, () => registrar(d)) : registrar(d);
      },
      consultarCargo: async (id: string): Promise<ResultadoOpenpay<CargoConsultado>> => {
        consultas.push(id);
        await f.durante?.('consultar', id);
        const c = remotos.get(id);
        return c ? { ok: true, valor: { ...c } } : { ok: false, motivo: 'http', estado: 404, codigo: 1005 };
      },
      buscarCargoPorOrden: async (ordenId: string): Promise<ResultadoOpenpay<CargoConsultado | null>> => {
        consultas.push(`orden:${ordenId}`);
        await f.durante?.('buscar', ordenId);
        const c = [...remotos.values()].find((x) => x.ordenId === ordenId);
        return { ok: true, valor: c ? { ...c } : null };
      },
      reembolsar: async (cargoId: string, descripcion: string, importeCentavos?: number): Promise<ResultadoOpenpay<ReembolsoHecho>> => {
        reembolsos.push({ cargoId, descripcion, ...(importeCentavos === undefined ? {} : { importeCentavos }) });
        await f.durante?.('reembolsar', cargoId);
        const r = f.responderReembolso;
        f.responderReembolso = null;
        if (r) return r(cargoId);
        const c = remotos.get(cargoId);
        if (importeCentavos !== undefined) {
          const previo = c?.reembolsadoCentavos ?? 0;
          if (!c || c.estado !== 'completed' || previo + importeCentavos > (c.importeCentavos ?? 0)) return { ok: false, motivo: 'http', estado: 409, codigo: 1001 };
          Object.assign(c, { reembolsado: true, reembolsadoCentavos: previo + importeCentavos });
          return { ok: true, valor: { id: `trr${cargoId}-${reembolsos.length}` } };
        }
        if (!c || c.estado !== 'completed' || c.reembolsado) return { ok: false, motivo: 'http', estado: 409, codigo: 1001 };
        c.reembolsado = true;
        return { ok: true, valor: { id: `trr${cargoId}` } };
      },
    } satisfies PasarelaPagos,
  };
  return f;
}
