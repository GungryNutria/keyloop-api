import { Logger } from '@nestjs/common';
import type { Config } from '../../comun/config';
import type { DatosCargo, PasarelaPagos, ResultadoOpenpay, CargoCreado } from '../../comun/openpay';
import type { SesionResidente } from '../../comun/sesion';
import { transicion, type EventoPago } from '../../core/pago-en-linea';
import type { ContextoSolicitud } from '../../db/contexto-solicitud';
import { Privada, Titular } from '../../db/entidades';
import type { CambiosPago, NuevoPago, PagoEnLinea, PagosDb } from '../../db/pagos';
import type { PropuestaDto, PropuestaRenglonDto } from '../cobro/cobro.dto';
import type { CobroService } from '../cobro/cobro.service';
import type { ConfirmacionPagos } from './confirmacion.service';
import { PagosEnLineaService } from './pagos-en-linea.service';

const T = { id: 'tit-1', empresaId: 'emp', privadaId: 'priv', privadaNombre: 'Demo Norte', unidad: null, nombre: 'María Ejemplo' };
const sesion = (canal: 'web' | 'app' = 'web'): SesionResidente => ({ sesionId: 's', tokenSha256: 'x', cuentaId: 'cuenta-1', celular: '8710000001', canal, titulares: [T], titular: T, avisoAceptado: true });
const renglon = (tagId: string, estadoActual: string, desdeMes: string, meses = 1) =>
  ({ tagId, numero: tagId, estadoActual, suspensionActual: null, esquema: 'mensual', desdeMes, meses, vigenteHastaSugerida: null, rango: null, anualidad: null }) as unknown as PropuestaRenglonDto;
const URL_OK = 'https://sandbox-api.openpay.mx/v1/m/charges/tr1/card_capture';
const IP = '203.0.113.8';
const LLAVE = 'llave-1';

/**
 * El Pagar (spec 020 F2, T-2) con una base y una pasarela falsas: el orden de los tramos, que ninguna transacción quede abierta durante
 * el HTTP, lo que recibe la pasarela y cómo queda el pago con cada respuesta. La RLS, el trigger y las carreras están en el e2e.
 */
describe('PagosEnLineaService.crear (spec 020 F2, T-2)', () => {
  let pagos: (PagoEnLinea & { llave: string; cuenta: string })[];
  let abierta: boolean;
  let llamadas: DatosCargo[];
  let respuesta: ResultadoOpenpay<CargoCreado>;
  let config: Config;
  let correo: string | null;
  let activo: boolean;
  let propuesta: PropuestaDto;
  let bitacora: unknown[];
  let candados: string[];

  const tramo = async <X>(fn: () => Promise<X>): Promise<X> => {
    if (abierta) throw new Error('tramo anidado');
    abierta = true;
    try {
      return await fn();
    } finally {
      abierta = false;
    }
  };
  const m = {
    findOneBy: async (e: unknown) => (e === Titular ? { id: T.id, nombre: T.nombre, correo, unidadId: 'u-1' } : null),
    findOneByOrFail: async (e: unknown) => (e === Privada ? { zonaHoraria: 'America/Monterrey', diaInicioPeriodo: 1, avisoVenceDias: 3 } : null),
  };
  const db = {
    comoResidente: (_s: SesionResidente, fn: (m: unknown) => Promise<unknown>) => tramo(() => fn(m)),
    comoPasarela: (_c: unknown, fn: (m: unknown) => Promise<unknown>) => tramo(() => fn(m)),
    pagarActivo: async () => activo,
    porId: async (_m: unknown, id: string) => pagos.find((p) => p.id === id) ?? null,
    porLlave: async (_m: unknown, titularId: string, llave: string) => pagos.find((p) => p.titularId === titularId && p.llave === llave) ?? null,
    abiertos: async (_m: unknown, titularId: string) => pagos.filter((p) => p.titularId === titularId && ['creando', 'pendiente'].includes(p.estado)),
    candadoCuenta: async () => void candados.push(`cuenta:${abierta}`),
    candadoPrivada: async (_m: unknown, privadaId: string) => void candados.push(`privada:${privadaId}:${abierta}`),
    montoDelDia: async (_m: unknown, privadaId: string, zona: string) => {
      candados.push(`monto:${privadaId}:${zona}:${abierta}`);
      return pagos.filter((p) => !['rechazado', 'expirado'].includes(p.estado)).reduce((n, p) => n + p.totalCentavos, 0);
    },
    intentos: async (_m: unknown, cuenta: string) => {
      const n = pagos.filter((p) => p.cuenta === cuenta).length;
      return { hora: n, dia: n };
    },
    insertar: async (_m: unknown, n: NuevoPago) => {
      const p = {
        id: `pago-${pagos.length + 1}`, empresaId: n.empresaId, privadaId: n.privadaId, titularId: n.titularId, unidadId: n.unidadId, estado: 'creando' as const, totalCentavos: n.totalCentavos,
        cargoId: null, urlPago: null, ticketId: null, expiraEn: new Date(Date.now() + n.vigenciaMin * 60_000), creadoEn: new Date(), llave: n.llave, cuenta: n.cuentaId,
      };
      pagos.push(p);
      return p;
    },
    pasar: async (_m: unknown, id: string, evento: EventoPago, c: CambiosPago = {}) => {
      const p = pagos.find((x) => x.id === id) as (typeof pagos)[number];
      Object.assign(p, { estado: transicion(p.estado, evento), ...(c.cargoId ? { cargoId: c.cargoId } : {}), ...('urlPago' in c ? { urlPago: c.urlPago } : {}) });
      return p;
    },
    bitacora: async (_m: unknown, e: unknown) => void bitacora.push(e),
  };
  const contexto = { ejecutarSistema: (_m: unknown, _c: unknown, fn: () => Promise<unknown>) => fn() };
  const cobro = { propuesta: async () => propuesta, vistaPrevia: jest.fn(async () => ({ totalCentavos: 36000 })) };
  const pasarela: PasarelaPagos = {
    crearCargo: async (d) => {
      // H6 / AC-27: nunca hay una transacción abierta durante la llamada a Openpay.
      expect(abierta).toBe(false);
      llamadas.push(d);
      return respuesta;
    },
    consultarCargo: async () => {
      throw new Error('el Pagar no consulta cargos');
    },
    buscarCargoPorOrden: async () => {
      throw new Error('el Pagar no busca cargos');
    },
    reembolsar: async () => {
      throw new Error('el Pagar no reembolsa');
    },
  };
  const servicio = () => new PagosEnLineaService(db as unknown as PagosDb, contexto as unknown as ContextoSolicitud, cobro as unknown as CobroService, pasarela, config, {} as ConfirmacionPagos);
  const crear = (s = sesion(), llave: string | undefined = LLAVE) => servicio().crear(s, llave, IP);
  const codigo = (p: Promise<unknown>) => p.then(() => 'ok', (e: { getResponse?: () => { codigo: string }; getStatus?: () => number }) => `${e.getStatus?.()} ${e.getResponse?.().codigo}`);

  beforeEach(() => {
    pagos = [];
    abierta = false;
    llamadas = [];
    bitacora = [];
    candados = [];
    correo = 'maria@example.com';
    activo = true;
    propuesta = { titularId: T.id, nombre: T.nombre, avisos: [], renglones: [renglon('g1', 'MOROSO', '2026-11', 2)] };
    respuesta = { ok: true, valor: { id: 'tr1', estado: 'charge_pending', url: URL_OK } };
    config = { appOrigen: 'https://keyloop.example', keyloopHoy: '2026-12-05', pagosEnLinea: { modo: 'sandbox', openpay: { modo: 'sandbox', merchantId: 'm', llavePrivada: 'sk_x' } } } as unknown as Config;
    cobro.vistaPrevia.mockClear();
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  });
  afterEach(() => jest.restoreAllMocks());

  it('AC-2: el cargo lleva el total de la vista previa en texto, order_id = pagoId, la URL de regreso desde APP_ORIGEN, la IP y nada personal en la descripción', async () => {
    const r = await crear();
    expect(r).toEqual({ id: 'pago-1', estado: 'pendiente', totalCentavos: 36000, url: URL_OK, expiraEn: expect.any(String), ticketId: null });
    expect(llamadas).toEqual([{
      ordenId: 'pago-1', importe: '360.00', descripcion: 'Pago de cuotas Keyloop', cliente: { nombre: 'María Ejemplo', correo: 'maria@example.com' },
      urlRegreso: 'https://keyloop.example/residente/pagos/pago-1', ipCliente: IP,
    }]);
    // El borrador congelado es el del Pagar con método en_linea (R3: la vista previa lo acepta).
    expect(cobro.vistaPrevia).toHaveBeenCalledWith({ titularId: T.id, renglones: [{ tagId: 'g1', esquema: 'mensual', desde: '2026-11', meses: 2 }], metodo: 'en_linea' });
    expect(pagos[0]).toMatchObject({ estado: 'pendiente', cargoId: 'tr1', urlPago: URL_OK });
    expect(bitacora).toEqual([{ empresaId: 'emp', privadaId: 'priv', cuentaId: 'cuenta-1', pagoId: 'pago-1', accion: 'crear', despues: { totalCentavos: 36000, periodo: '2027-01' } }]);
  });

  it('AC-3 / AC-4: la misma llave, u otra con un pago abierto vigente, devuelve el mismo pago sin otro cargo', async () => {
    const a = await crear();
    expect(await crear()).toEqual(a);
    expect(await crear(sesion(), 'otra-llave')).toEqual(a);
    expect([pagos.length, llamadas.length]).toEqual([1, 1]);
  });

  it('un pago abierto que ya venció pasa a expirado y deja pagar otra vez', async () => {
    await crear();
    pagos[0].expiraEn = new Date(Date.now() - 1000);
    const b = await crear(sesion(), 'otra-llave');
    expect([b.id, pagos[0].estado, llamadas.length]).toEqual(['pago-2', 'expirado', 2]);
    // Expirado, ya no da la URL aunque la tenga guardada.
    expect((await servicio().ver(sesion(), 'pago-1')).url).toBeNull();
  });

  it('AC-5: el 6.º intento de la cuenta (5 por hora) es 429 y no llega a Openpay', async () => {
    for (let i = 0; i < 5; i++) {
      await crear(sesion(), `k${i}`);
      pagos[i].estado = 'rechazado';
    }
    expect(await codigo(crear(sesion(), 'k5'))).toBe('429 DEMASIADOS_INTENTOS');
    expect(llamadas).toHaveLength(5);
  });

  it('S13: con el Bearer de la app es 403 y no toca la base ni Openpay', async () => {
    expect(await codigo(crear(sesion('app')))).toBe('403 PAGO_SOLO_WEB');
    expect([pagos.length, llamadas.length, cobro.vistaPrevia.mock.calls.length]).toEqual([0, 0, 0]);
  });

  it('sin Idempotency-Key, con el modo apagado, la privada apagada, sin correo o sin nada que pagar: no hay cargo', async () => {
    expect(await codigo(servicio().crear(sesion(), undefined, IP))).toBe('400 VALIDACION');
    expect(await codigo(crear(sesion(), 'x'.repeat(101)))).toBe('400 VALIDACION');
    config.pagosEnLinea = { modo: 'apagado', openpay: null, webhook: null };
    expect(await codigo(crear())).toBe('422 PAGO_EN_LINEA_NO_DISPONIBLE');
    config.pagosEnLinea = { modo: 'sandbox', openpay: { modo: 'sandbox', merchantId: 'm', llavePrivada: 'sk_x' }, webhook: { usuario: 'openpay-webhook', clavesSha256: [] } };
    activo = false;
    expect(await codigo(crear())).toBe('422 PAGO_EN_LINEA_NO_DISPONIBLE');
    activo = true;
    correo = null;
    expect(await codigo(crear())).toBe('422 CORREO_REQUERIDO');
    correo = 'maria@example.com';
    propuesta = { ...propuesta, renglones: [renglon('g1', 'OK', '2027-03')] };
    expect(await codigo(crear())).toBe('422 NADA_QUE_PAGAR');
    expect([pagos.length, llamadas.length]).toEqual([0, 0]);
  });

  it('S4: una URL de pago fuera del host de Openpay del modo no se entrega; el cargo queda registrado', async () => {
    respuesta = { ok: true, valor: { id: 'tr9', estado: 'charge_pending', url: 'https://otro.example/v1/m/charges/tr9/card_capture' } };
    expect((await crear()).url).toBeNull();
    expect(pagos[0]).toMatchObject({ estado: 'pendiente', cargoId: 'tr9', urlPago: null });
    // En producción el host de sandbox tampoco vale.
    config.pagosEnLinea = { modo: 'produccion', openpay: { modo: 'produccion', merchantId: 'm', llavePrivada: 'sk_x' }, webhook: { usuario: 'openpay-webhook', clavesSha256: [] } };
    respuesta = { ok: true, valor: { id: 'tr10', estado: 'charge_pending', url: URL_OK } };
    pagos[0].estado = 'rechazado';
    const prod = await crear(sesion(), 'k2');
    expect([prod.id, prod.url, pagos[1].cargoId]).toEqual(['pago-2', null, 'tr10']);
  });

  it('un rechazo claro de Openpay (4xx) cierra el intento; lo incierto (timeout, 5xx, 409) lo deja en creando; los dos son 502', async () => {
    respuesta = { ok: false, motivo: 'http', estado: 400, codigo: 1001 };
    expect(await codigo(crear(sesion(), 'a'))).toBe('502 PASARELA_FALLO');
    expect(pagos[0].estado).toBe('rechazado');
    for (const [i, r] of ([
      { ok: false, motivo: 'timeout', estado: null, codigo: null },
      { ok: false, motivo: 'http', estado: 503, codigo: null },
      { ok: false, motivo: 'http', estado: 409, codigo: 1006 },
    ] as ResultadoOpenpay<CargoCreado>[]).entries()) {
      respuesta = r;
      pagos.forEach((p) => (p.estado = p.estado === 'creando' ? 'expirado' : p.estado));
      expect(await codigo(crear(sesion(), `b${i}`))).toBe('502 PASARELA_FALLO');
      expect(pagos[pagos.length - 1].estado).toBe('creando');
    }
  });

  /** Un pago de otra cuenta y otro titular de la misma privada (no cuenta para los límites de María ni es su pago abierto). */
  const ajeno = (totalCentavos: number, estado: PagoEnLinea['estado'] = 'aplicado') =>
    pagos.push({
      id: `ajeno-${pagos.length}`, empresaId: 'emp', privadaId: 'priv', titularId: 'tit-2', unidadId: null, estado, totalCentavos, cargoId: 'x', urlPago: null, ticketId: null,
      expiraEn: new Date(), creadoEn: new Date(), llave: `a${pagos.length}`, cuenta: 'otra-cuenta',
    });

  it('S18 por pago: $5,000.00 justo pasa; un centavo arriba es 422 TOPE_EXCEDIDO sin fila ni cargo', async () => {
    cobro.vistaPrevia.mockResolvedValueOnce({ totalCentavos: 500000 });
    expect((await crear(sesion(), 't-1')).totalCentavos).toBe(500000);
    expect(llamadas.map((d) => d.importe)).toEqual(['5000.00']);
    pagos[0].estado = 'rechazado';
    cobro.vistaPrevia.mockResolvedValueOnce({ totalCentavos: 500001 });
    expect(await codigo(crear(sesion(), 't-2'))).toBe('422 TOPE_EXCEDIDO');
    expect([pagos.length, llamadas.length]).toEqual([1, 1]);
  });

  it('S18 al día por privada: justo en $20,000.00 pasa; un centavo arriba es 422 sin fila ni cargo; rechazados y expirados no cuentan', async () => {
    ajeno(1_000_000);
    ajeno(964_000, 'pendiente');
    ajeno(1_500_000, 'rechazado');
    ajeno(1_500_000, 'expirado');
    expect((await crear(sesion(), 'd-1')).estado).toBe('pendiente'); // 1,964,000 + 36,000 = 2,000,000
    // El candado de la privada y la suma, en el mismo tramo que inserta (abierto) y después del candado de la cuenta.
    expect(candados).toEqual(['cuenta:true', 'privada:priv:true', 'monto:priv:America/Monterrey:true']);
    pagos[pagos.length - 1].estado = 'rechazado';
    ajeno(1);
    expect(await codigo(crear(sesion(), 'd-2'))).toBe('422 TOPE_EXCEDIDO');
    expect([pagos.length, llamadas.length]).toEqual([6, 1]);
  });
});
