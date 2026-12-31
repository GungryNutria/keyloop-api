import { Logger } from '@nestjs/common';
import type { Config } from '../../comun/config';
import type { DatosCargo, PasarelaPagos, ResultadoOpenpay, CargoCreado } from '../../comun/openpay';
import type { SesionResidente } from '../../comun/sesion';
import { MEDIOS_PAGAR, transicion, type EventoPago, type MedioPago } from '../../core/pago-en-linea';
import { TERMINOS_VIGENTES } from '../../core/terminos';
import type { ContextoSolicitud } from '../../db/contexto-solicitud';
import { Privada, Tag, Titular } from '../../db/entidades';
import type { CambiosPago, DetallePago, NuevoPago, PagoEnLinea, PagosDb } from '../../db/pagos';
import type { PropuestaDto, PropuestaRenglonDto } from '../cobro/cobro.dto';
import type { CobroService } from '../cobro/cobro.service';
import { ErrorNegocio } from '../../core/errores';
import type { ConfirmacionPagos } from './confirmacion.service';
import { divisionPendiente, PagosEnLineaService, vistaDePago } from './pagos-en-linea.service';

/** SCRUM-92: sin calendario de cobro (el corte fijo). */
jest.mock('../calendario/calendario', () => ({ calendarioDe: async () => null }));

/**
 * Spec 025 (ADR 0008 §2): el portal solo ofrece SPEI, pero el código de la tarjeta sigue vivo y estas pruebas también. `MEDIOS_PAGAR` se
 * sustituye por un arreglo que cada suite fija (`usarMedio`): el servicio lo lee en cada pago.
 */
jest.mock('../../core/pago-en-linea', () => ({ ...jest.requireActual('../../core/pago-en-linea'), MEDIOS_PAGAR: ['tarjeta'] }));
const usarMedio = (medio: MedioPago) => ((MEDIOS_PAGAR as MedioPago[])[0] = medio);

const T = { id: 'tit-1', empresaId: 'emp', privadaId: 'priv', privadaNombre: 'Demo Norte', unidad: null, nombre: 'María Ejemplo' };
const sesion = (canal: 'web' | 'app' = 'web'): SesionResidente => ({ sesionId: 's', tokenSha256: 'x', cuentaId: 'cuenta-1', celular: '8710000001', canal, titulares: [T], titular: T, avisoAceptado: true, terminosAceptados: true });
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
  beforeAll(() => usarMedio('tarjeta'));
  let pagos: (PagoEnLinea & { llave: string; cuenta: string; borrador?: unknown; desglose?: unknown })[];
  let terminos: unknown[];
  let abierta: boolean;
  let llamadas: DatosCargo[];
  let respuesta: ResultadoOpenpay<CargoCreado>;
  let config: Config;
  let correo: string | null;
  let activo: boolean;
  let propuesta: PropuestaDto;
  let bitacora: unknown[];
  let candados: string[];
  let suspendidos = false;
  let modalidad: string;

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
    findOneByOrFail: async (e: unknown) => (e === Privada ? { zonaHoraria: 'America/Monterrey', diaInicioPeriodo: 1, avisoVenceDias: 3, mesesGracia: 0, diasAviso: 5, diasParaPagar: 10, modalidadCobro: modalidad } : null),
    find: async (e: unknown) => (e === Tag ? [{ id: 'g1', pagadoHasta: '2026-11-01', sinCobro: false, reanudadoPeriodo: null }] : []),
  };
  const db = {
    comoResidente: (_s: SesionResidente, fn: (m: unknown) => Promise<unknown>) => tramo(() => fn(m)),
    comoPasarela: (_c: unknown, fn: (m: unknown) => Promise<unknown>) => tramo(() => fn(m)),
    pagarActivo: async () => activo,
    porId: async (_m: unknown, id: string) => pagos.find((p) => p.id === id) ?? null,
    paraConfirmar: async (_m: unknown, id: string) => pagos.find((p) => p.id === id) ?? null,
    porLlave: async (_m: unknown, titularId: string, llave: string) => pagos.find((p) => p.titularId === titularId && p.llave === llave) ?? null,
    abiertos: async (_m: unknown, titularId: string) => pagos.filter((p) => p.titularId === titularId && ['creando', 'pendiente'].includes(p.estado)),
    // Q-3 B: el desglose del último aplicado del titular en el periodo (el mock no filtra por periodo).
    desgloseUltimoAplicado: jest.fn(async (_m: unknown, titularId: string) => [...pagos].reverse().find((p) => p.titularId === titularId && p.estado === 'aplicado')?.desglose ?? null),
    candadoCuenta: async () => void candados.push(`cuenta:${abierta}`),
    candadoPrivada: async (_m: unknown, privadaId: string) => void candados.push(`privada:${privadaId}:${abierta}`),
    suspendidosEnBorrador: jest.fn(async (_m: unknown, _tags: readonly string[], _unidad: string | null) => suspendidos),
    montoDelDia: async (_m: unknown, privadaId: string, zona: string, medio: MedioPago) => {
      candados.push(`monto:${privadaId}:${zona}:${abierta}`);
      return pagos.filter((p) => p.medio === medio && !['rechazado', 'expirado'].includes(p.estado)).reduce((n, p) => n + p.totalCentavos + p.cargoServicioCentavos, 0);
    },
    intentos: async (_m: unknown, cuenta: string) => {
      const n = pagos.filter((p) => p.cuenta === cuenta).length;
      return { hora: n, dia: n };
    },
    insertar: async (_m: unknown, n: NuevoPago) => {
      const p = {
        id: `pago-${pagos.length + 1}`, empresaId: n.empresaId, privadaId: n.privadaId, titularId: n.titularId, unidadId: n.unidadId, estado: 'creando' as const, medio: n.medio,
        totalCentavos: n.totalCentavos, cargoServicioCentavos: n.cargoServicioCentavos, cargoId: null, urlPago: null, spei: null, ticketId: null, expiraEn: new Date(Date.now() + n.vigenciaMin * 60_000), creadoEn: new Date(), llave: n.llave, cuenta: n.cuentaId, borrador: n.borrador, desglose: n.desglose,
      };
      pagos.push(p);
      return p;
    },
    pasar: async (_m: unknown, id: string, evento: EventoPago, c: CambiosPago = {}) => {
      const p = pagos.find((x) => x.id === id) as (typeof pagos)[number];
      Object.assign(p, {
        estado: transicion(p.estado, evento), ...(c.cargoId ? { cargoId: c.cargoId } : {}), ...('urlPago' in c ? { urlPago: c.urlPago } : {}), ...(c.spei ? { spei: c.spei } : {}),
        ...('motivo' in c ? { motivo: c.motivo } : {}),
      });
      return p;
    },
    bitacora: async (_m: unknown, e: unknown) => void bitacora.push(e),
    aceptarTerminos: async (_m: unknown, a: unknown) => {
      // La evidencia va en el mismo tramo que inserta el pago.
      expect(abierta).toBe(true);
      terminos.push(a);
    },
    detalle: async (_m: unknown, p: PagoEnLinea): Promise<DetallePago> => ({
      periodo: '2027-01', borrador: pagos.find((x) => x.id === p.id)?.borrador ?? {}, desglose: pagos.find((x) => x.id === p.id)?.desglose ?? null,
      motivo: (pagos.find((x) => x.id === p.id) as { motivo?: string | null } | undefined)?.motivo ?? null, reembolsadoEn: null, folio: null, aplicadoEn: null, numeros: new Map([['g1', '10000001']]), unidadClave: null,
    }),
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
  const VIGENTES = { version: TERMINOS_VIGENTES.version };
  const crear = (s = sesion(), llave: string | undefined = LLAVE, t = VIGENTES) => servicio().crear(s, llave, IP, t);
  const codigo = (p: Promise<unknown>) => p.then(() => 'ok', (e: { getResponse?: () => { codigo: string }; getStatus?: () => number }) => `${e.getStatus?.()} ${e.getResponse?.().codigo}`);

  beforeEach(() => {
    pagos = [];
    abierta = false;
    llamadas = [];
    bitacora = [];
    terminos = [];
    candados = [];
    suspendidos = false;
    modalidad = 'por_tag';
    correo = 'maria@example.com';
    activo = true;
    propuesta = { titularId: T.id, nombre: T.nombre, avisos: [], renglones: [renglon('g1', 'MOROSO', '2026-11', 2)] };
    respuesta = { ok: true, valor: { id: 'tr1', estado: 'charge_pending', url: URL_OK, spei: null } };
    config = { appOrigen: 'https://keyloop.example', keyloopHoy: '2026-12-05', pagosEnLinea: { modo: 'sandbox', openpay: { modo: 'sandbox', merchantId: 'm', llavePrivada: 'sk_x' }, pagar: true } } as unknown as Config;
    cobro.vistaPrevia.mockClear();
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  });
  afterEach(() => jest.restoreAllMocks());

  it('AC-2: el cargo lleva el total de la vista previa en texto, order_id = pagoId, la URL de regreso desde APP_ORIGEN, la IP y nada personal en la descripción', async () => {
    const r = await crear();
    expect(r).toEqual({
      id: 'pago-1', estado: 'pendiente', medio: 'tarjeta', totalCentavos: 36000, cargoServicioCentavos: 0, importeCentavos: 36000, url: URL_OK, spei: null, expiraEn: expect.any(String),
      ticketId: null, folio: null, periodo: '2027-01',
      conceptos: [{ tipo: 'mensual', tagId: 'g1', numero: '10000001', unidad: null, desdeMes: '2026-11', hastaMes: '2026-12', meses: 2 }], division: null, motivo: null, creadoEn: expect.any(String),
      aplicadoEn: null, reembolsadoEn: null, recibidoCentavos: null, recibidoEn: null, aDevolverCentavos: null, claveRastreo: null,
    });
    expect(llamadas).toEqual([{
      medio: 'tarjeta', ordenId: 'pago-1', importe: '360.00', descripcion: 'Pago de cuotas Keyloop', cliente: { nombre: 'María Ejemplo', correo: 'maria@example.com' },
      urlRegreso: 'https://keyloop.example/residente/pagos/pago-1', ipCliente: IP,
    }]);
    // El borrador congelado es el del Pagar con método en_linea (R3: la vista previa lo acepta).
    expect(cobro.vistaPrevia).toHaveBeenCalledWith({ titularId: T.id, renglones: [{ tagId: 'g1', esquema: 'mensual', desde: '2026-11', meses: 2 }], metodo: 'en_linea' });
    expect(pagos[0]).toMatchObject({ estado: 'pendiente', cargoId: 'tr1', urlPago: URL_OK });
    expect(bitacora).toEqual([{ empresaId: 'emp', privadaId: 'priv', cuentaId: 'cuenta-1', pagoId: 'pago-1', accion: 'crear', despues: { medio: 'tarjeta', totalCentavos: 36000, cargoServicioCentavos: 0, periodo: '2027-01', canal: 'web' } }]);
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

  it('spec 055 (AC-9): con la sesión de la app se paga igual que en la web: idempotente, con los mismos límites y el canal en la bitácora', async () => {
    const a = await crear(sesion('app'));
    expect([a.estado, a.totalCentavos, bitacora]).toEqual(['pendiente', 36000, [expect.objectContaining({ accion: 'crear', despues: expect.objectContaining({ canal: 'app' }) })]]);
    // La misma llave, u otra desde la web, devuelve el mismo pago: hay uno solo abierto por titular, sin importar el canal.
    expect(await crear(sesion('app'))).toEqual(a);
    expect(await crear(sesion('web'), 'otra-llave')).toEqual(a);
    expect([pagos.length, llamadas.length, bitacora.length]).toEqual([1, 1, 1]);
    // El límite por hora es de la cuenta: suma los intentos de los dos canales.
    pagos[0].estado = 'rechazado';
    for (let i = 1; i < 5; i++) {
      await crear(sesion(i % 2 ? 'web' : 'app'), `k${i}`);
      pagos[i].estado = 'rechazado';
    }
    expect(await codigo(crear(sesion('app'), 'k5'))).toBe('429 DEMASIADOS_INTENTOS');
    expect(llamadas).toHaveLength(5);
  });

  it('sin Idempotency-Key, con el modo apagado, la privada apagada, sin correo o sin nada que pagar: no hay cargo', async () => {
    expect(await codigo(servicio().crear(sesion(), undefined, IP, VIGENTES))).toBe('400 VALIDACION');
    expect(await codigo(crear(sesion(), 'x'.repeat(101)))).toBe('400 VALIDACION');
    config.pagosEnLinea = { modo: 'apagado', openpay: null, webhook: null, pagar: false };
    expect(await codigo(crear())).toBe('422 PAGO_EN_LINEA_NO_DISPONIBLE');
    config.pagosEnLinea = { modo: 'sandbox', openpay: { modo: 'sandbox', merchantId: 'm', llavePrivada: 'sk_x' }, webhook: { usuario: 'openpay-webhook', clavesSha256: [] }, pagar: true };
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
    respuesta = { ok: true, valor: { id: 'tr9', estado: 'charge_pending', url: 'https://otro.example/v1/m/charges/tr9/card_capture', spei: null } };
    expect((await crear()).url).toBeNull();
    expect(pagos[0]).toMatchObject({ estado: 'pendiente', cargoId: 'tr9', urlPago: null });
    // En producción el host de sandbox tampoco vale.
    config.pagosEnLinea = { modo: 'produccion', openpay: { modo: 'produccion', merchantId: 'm', llavePrivada: 'sk_x' }, webhook: { usuario: 'openpay-webhook', clavesSha256: [] }, pagar: true };
    respuesta = { ok: true, valor: { id: 'tr10', estado: 'charge_pending', url: URL_OK, spei: null } };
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
      id: `ajeno-${pagos.length}`, empresaId: 'emp', privadaId: 'priv', titularId: 'tit-2', unidadId: null, estado, medio: MEDIOS_PAGAR[0], totalCentavos, cargoServicioCentavos: 0, cargoId: 'x',
      urlPago: null, spei: null, ticketId: null,
      expiraEn: new Date(), creadoEn: new Date(), llave: `a${pagos.length}`, cuenta: 'otra-cuenta',
    });

  it('spec 025: una suspensión aprobada entre el cálculo y el INSERT (ya bajo el candado de la privada) es 409 PAGO_DESACTUALIZADO, sin fila ni cargo', async () => {
    suspendidos = true;
    expect(await codigo(crear(sesion(), 'susp-1'))).toBe('409 PAGO_DESACTUALIZADO');
    expect([pagos.length, llamadas.length]).toEqual([0, 0]);
    expect(candados.some((c) => c.startsWith('privada:'))).toBe(true);
    expect(db.suspendidosEnBorrador).toHaveBeenCalledWith(expect.anything(), ['g1'], null);
    suspendidos = false;
    expect((await crear(sesion(), 'susp-2')).estado).toBe('pendiente');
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

  it('T-2b: con una versión de términos que no es la vigente es 409 TERMINOS_DESACTUALIZADOS, sin calcular, sin fila, sin evidencia ni cargo', async () => {
    expect(await codigo(crear(sesion(), LLAVE, { version: '2026-01-01' }))).toBe('409 TERMINOS_DESACTUALIZADOS');
    // Seguimiento de la 025: la versión del texto de pago de antes (2026-12-19) ya no es la vigente; manda la de los T&C del portal.
    expect(await codigo(crear(sesion(), LLAVE, { version: '2026-12-19' }))).toBe('409 TERMINOS_DESACTUALIZADOS');
    expect([pagos.length, terminos.length, llamadas.length, cobro.vistaPrevia.mock.calls.length]).toEqual([0, 0, 0, 0]);
  });

  it('T-2b: la evidencia de los términos va con el pago (versión y hash de la constante, cuenta, pago e IP); repetir la llave no agrega otra', async () => {
    const r = await crear();
    expect(terminos).toEqual([{ empresaId: 'emp', privadaId: 'priv', pagoId: r.id, cuentaId: 'cuenta-1', version: TERMINOS_VIGENTES.version, sha256: TERMINOS_VIGENTES.sha256, ip: IP }]);
    await crear();
    await crear(sesion(), 'otra-llave');
    expect(terminos).toHaveLength(1);
    // Si no se crea el pago (tope), tampoco hay evidencia.
    pagos[0].estado = 'rechazado';
    cobro.vistaPrevia.mockResolvedValueOnce({ totalCentavos: 500001 });
    expect(await codigo(crear(sesion(), 'k-tope'))).toBe('422 TOPE_EXCEDIDO');
    expect(terminos).toHaveLength(1);
  });

  describe('aPagar (T-2b): la vista previa es la misma cuenta que el POST', () => {
    /** Una vista previa que depende del borrador (9000 por mes y casa): si el POST y la vista previa armaran borradores distintos, difieren. */
    const vistaDe = async (b: { renglones: { tagId: string; desde: string; meses: number }[]; cuotaCasa?: { desde: string; meses: number } }) => {
      const renglones = [
        ...b.renglones.map((r) => ({ tipo: 'mensual', tagId: r.tagId, numero: r.tagId.toUpperCase(), desdeMes: r.desde, hastaMes: r.desde, mesesCobrados: r.meses, precioUnitarioCentavos: 9000, importeCentavos: 9000 * r.meses })),
        ...(b.cuotaCasa ? [{ tipo: 'cuota_unidad', tagId: null, numero: null, unidadClave: 'UNO-A-101', desdeMes: b.cuotaCasa.desde, hastaMes: b.cuotaCasa.desde, mesesCobrados: b.cuotaCasa.meses, precioUnitarioCentavos: 9000, importeCentavos: 9000 * b.cuotaCasa.meses }] : []),
      ];
      const total = renglones.reduce((n, r) => n + r.importeCentavos, 0);
      return { renglones, subtotalCentavos: total, ivaCentavos: 0, totalCentavos: total };
    };
    beforeEach(() => cobro.vistaPrevia.mockImplementation(vistaDe as never));
    afterEach(() => cobro.vistaPrevia.mockImplementation(async () => ({ totalCentavos: 36000 })));

    it('mismo borrador y mismo total que congela el POST; renglones «debe» y «por vencer» con su fecha límite', async () => {
      propuesta = { ...propuesta, renglones: [renglon('g1', 'MOROSO', '2026-12', 2), renglon('g2', 'AVISAR', '2027-01')] };
      const previa = await servicio().aPagar(sesion());
      const pago = await crear();
      expect(cobro.vistaPrevia.mock.calls[0]).toEqual(cobro.vistaPrevia.mock.calls[1]);
      expect([previa.totalCentavos, pago.totalCentavos]).toEqual([27000, 27000]);
      expect(previa).toEqual({
        variante: 'debe', periodo: '2027-01', subtotalCentavos: 27000, ivaCentavos: 0, totalCentavos: 27000, medio: 'tarjeta', cargoServicioCentavos: 0, importeCentavos: 27000, pagoEnCurso: null,
        renglones: [
          // g1 pagado hasta 2026-11 con D = 1 y N = 10: MOROSO; su último día para pagar es el anterior al corte (día D + N + 1 = 12).
          { tipo: 'mensual', tagId: 'g1', numero: 'G1', unidad: null, desdeMes: '2026-12', hastaMes: '2026-12', meses: 2, precioUnitarioCentavos: 9000, importeCentavos: 18000, situacion: 'debe', estadoCobranza: 'MOROSO', fechaLimite: '2026-12-11', tagsIncluidos: null, pago: 1, opcionAnual: null },
          // Lo que vence: el último día que cubre lo pagado hasta 2026-12 (el día D del mes siguiente, inclusive).
          { tipo: 'mensual', tagId: 'g2', numero: 'G2', unidad: null, desdeMes: '2027-01', hastaMes: '2027-01', meses: 1, precioUnitarioCentavos: 9000, importeCentavos: 9000, situacion: 'por_vencer', estadoCobranza: 'AVISAR', fechaLimite: '2027-01-01', tagsIncluidos: null, pago: 1, opcionAnual: null },
        ],
        division: [{ numero: 1, tagIds: ['g1', 'g2'], anual: [], cuotaCasa: false, totalCentavos: 27000, cargoServicioCentavos: 0, importeCentavos: 27000 }],
      });
    });

    it('la cuota de la casa sale como renglón de la casa; con el Bearer de la app también responde (no escribe)', async () => {
      propuesta = { ...propuesta, renglones: [], cuotaCasa: { unidadId: 'u-1', clave: 'UNO-A-101', pagadoHasta: '2026-11-01', estadoActual: 'SUSPENDER', desdeMes: '2026-11', meses: 2 } as never };
      const previa = await servicio().aPagar(sesion('app'));
      expect(previa.renglones).toEqual([expect.objectContaining({ tipo: 'cuota_unidad', tagId: null, unidad: 'UNO-A-101', situacion: 'debe', estadoCobranza: 'SUSPENDER', fechaLimite: null })]);
      expect(previa.totalCentavos).toBe(18000);
    });

    it('R1 (review #93): con un pago abierto vigente, la vista previa da ese pago (el que devuelve el POST) con su total congelado, sin calcular', async () => {
      propuesta = { ...propuesta, renglones: [renglon('g1', 'MOROSO', '2026-12', 1)] };
      const pago = await crear();
      expect(pago.totalCentavos).toBe(9000);
      // La caja cobra después: ya no habría nada que pagar, pero el POST con otra llave devuelve el mismo pago con su total viejo.
      propuesta = { ...propuesta, renglones: [renglon('g1', 'OK', '2027-03')] };
      activo = false;
      const llamadas = cobro.vistaPrevia.mock.calls.length;
      const previa = await servicio().aPagar(sesion());
      expect(previa).toEqual({
        variante: null, periodo: '2027-01', renglones: [], subtotalCentavos: 0, ivaCentavos: 0, totalCentavos: 0, medio: null, cargoServicioCentavos: 0, importeCentavos: 0, division: [],
        pagoEnCurso: { id: pago.id, medio: 'tarjeta', totalCentavos: 9000, cargoServicioCentavos: 0, importeCentavos: 9000, expiraEn: pago.expiraEn },
      });
      const otraLlave = await crear(sesion(), 'otra-llave');
      expect([otraLlave.id, otraLlave.totalCentavos]).toEqual([previa.pagoEnCurso?.id, previa.pagoEnCurso?.totalCentavos]);
      expect(cobro.vistaPrevia.mock.calls.length).toBe(llamadas);
      // Vencido, ya no está en curso: se calcula otra vez (y aquí la privada está apagada).
      pagos[0].expiraEn = new Date(Date.now() - 1000);
      expect(await codigo(servicio().aPagar(sesion()))).toBe('422 PAGO_EN_LINEA_NO_DISPONIBLE');
    });

    it('decisión del review #93 (discriminante): con el modo activo pero `pagar = false` (términos en borrador en producción), POST y vista previa son 422 sin cargo', async () => {
      config.pagosEnLinea = { modo: 'produccion', openpay: { modo: 'produccion', merchantId: 'm', llavePrivada: 'sk_x' }, webhook: { usuario: 'openpay-webhook', clavesSha256: [] }, pagar: false };
      expect(await codigo(crear())).toBe('422 PAGO_EN_LINEA_NO_DISPONIBLE');
      expect(await codigo(servicio().aPagar(sesion()))).toBe('422 PAGO_EN_LINEA_NO_DISPONIBLE');
      expect([pagos.length, llamadas.length, cobro.vistaPrevia.mock.calls.length]).toEqual([0, 0, 0]);
    });

    it('los mismos errores que el POST antes de crear: NADA_QUE_PAGAR, TOPE_EXCEDIDO y PAGO_EN_LINEA_NO_DISPONIBLE (modo o privada)', async () => {
      propuesta = { ...propuesta, renglones: [renglon('g1', 'OK', '2027-03')] };
      expect(await codigo(servicio().aPagar(sesion()))).toBe('422 NADA_QUE_PAGAR');
      propuesta = { ...propuesta, renglones: [renglon('g1', 'SUSPENDER', '2021-01', 56)] };
      expect(await codigo(servicio().aPagar(sesion()))).toBe('422 TOPE_EXCEDIDO');
      expect(await codigo(crear())).toBe('422 TOPE_EXCEDIDO');
      activo = false;
      expect(await codigo(servicio().aPagar(sesion()))).toBe('422 PAGO_EN_LINEA_NO_DISPONIBLE');
      activo = true;
      config.pagosEnLinea = { modo: 'apagado', openpay: null, webhook: null, pagar: false };
      expect(await codigo(servicio().aPagar(sesion()))).toBe('422 PAGO_EN_LINEA_NO_DISPONIBLE');
      expect([pagos.length, llamadas.length]).toEqual([0, 0]);
    });
  });

  /**
   * Spec 025, T-2: la anualidad, la división por tope y cancelar la referencia, con SPEI. La vista previa falsa cobra $2,000.00 por mes
   * (12 meses la anualidad, que en esta falsa arranca en 2026-12): con dos anualidades la selección pasa del tope SPEI ($30,000.00).
   */
  describe('spec 025, T-2: anualidad, división y cancelar', () => {
    const MES = 200_000;
    const conAnual = (tagId: string, desde: string, meses: number, vencidas: { desde: string; meses: number } | null) =>
      ({ ...renglon(tagId, 'MOROSO', desde, meses), anualidad: { vencidas, desde: '2026-12', hasta: '2027-11' } }) as PropuestaRenglonDto;
    const vistaDe = async (b: { renglones: { tagId: string; esquema: string; desde?: string; meses?: number }[] }) => {
      const renglones = b.renglones.map((r) =>
        r.esquema === 'anual'
          ? { tipo: 'anual', tagId: r.tagId, numero: r.tagId.toUpperCase(), desdeMes: '2026-12', hastaMes: '2027-11', mesesCobrados: 12, precioUnitarioCentavos: MES, importeCentavos: 12 * MES }
          : { tipo: 'mensual', tagId: r.tagId, numero: r.tagId.toUpperCase(), desdeMes: r.desde, hastaMes: r.desde, mesesCobrados: r.meses, precioUnitarioCentavos: MES, importeCentavos: MES * (r.meses ?? 0) });
      const total = renglones.reduce((n, r) => n + r.importeCentavos, 0);
      return { renglones, subtotalCentavos: total, ivaCentavos: 0, totalCentavos: total };
    };
    beforeAll(() => usarMedio('spei'));
    afterAll(() => usarMedio('tarjeta'));
    beforeEach(() => {
      cobro.vistaPrevia.mockImplementation(vistaDe as never);
      respuesta = { ok: true, valor: { id: 'trs1', estado: 'in_progress', url: null, spei: { clabe: '646180109400423323', banco: 'STP', referencia: '1', convenio: null } } };
      // g1 debe dic (caso A); g2 debe oct-dic (caso B).
      propuesta = { ...propuesta, renglones: [conAnual('g1', '2026-12', 1, null), conAnual('g2', '2026-10', 3, { desde: '2026-10', meses: 2 })] };
    });
    afterEach(() => cobro.vistaPrevia.mockImplementation(async () => ({ totalCentavos: 36000 })));

    it('privada por casa: 422 ANUALIDAD_NO_DISPONIBLE en la vista previa y en el POST, sin calcular, sin fila ni cargo', async () => {
      modalidad = 'por_unidad';
      expect(await codigo(servicio().aPagar(sesion(), ['g1']))).toBe('422 ANUALIDAD_NO_DISPONIBLE');
      expect(await codigo(servicio().crear(sesion(), LLAVE, IP, VIGENTES, ['g1']))).toBe('422 ANUALIDAD_NO_DISPONIBLE');
      expect([pagos.length, llamadas.length, cobro.vistaPrevia.mock.calls.length]).toEqual([0, 0, 0]);
      // Sin anualidad, la misma privada paga igual; y no ofrece la opción.
      expect((await servicio().aPagar(sesion())).renglones.map((r) => r.opcionAnual)).toEqual([null, null]);
    });

    it('la vista previa ofrece la anualidad de cada TAG elegible con lo que pagaría; sin elegir, nada cambia', async () => {
      const v = await servicio().aPagar(sesion());
      expect(v.renglones.map((r) => [r.tagId, r.tipo, r.opcionAnual])).toEqual([
        ['g1', 'mensual', { elegida: false, vencidas: null, desde: '2026-12', hasta: '2027-11', importeCentavos: 12 * MES, vencidasCentavos: 0 }],
        // Para la web (T-8): lo vencido aparte de la anualidad.
        ['g2', 'mensual', { elegida: false, vencidas: { desde: '2026-10', meses: 2 }, desde: '2026-12', hasta: '2027-11', importeCentavos: 14 * MES, vencidasCentavos: 2 * MES }],
      ]);
      expect([v.totalCentavos, v.division]).toEqual([4 * MES, [{ numero: 1, tagIds: ['g1', 'g2'], anual: [], cuotaCasa: false, totalCentavos: 4 * MES, cargoServicioCentavos: 600, importeCentavos: 4 * MES + 600 }]]);
    });

    it('Q1-A: dos anualidades pasan de $30,000.00: la vista previa da 2 pagos y el POST congela solo el primero (con su desglose)', async () => {
      const v = await servicio().aPagar(sesion(), ['g1', 'g2']);
      expect(v.division).toEqual([
        { numero: 1, tagIds: ['g1'], anual: ['g1'], cuotaCasa: false, totalCentavos: 12 * MES, cargoServicioCentavos: 600, importeCentavos: 12 * MES + 600 },
        { numero: 2, tagIds: ['g2'], anual: ['g2'], cuotaCasa: false, totalCentavos: 14 * MES, cargoServicioCentavos: 600, importeCentavos: 14 * MES + 600 },
      ]);
      expect(v.renglones.map((r) => [r.tagId, r.tipo, r.pago, r.opcionAnual?.elegida ?? null])).toEqual([['g1', 'anual', 1, true], ['g2', 'mensual', 2, null], ['g2', 'anual', 2, true]]);
      // Los totales de arriba son los del pago 1 (lo que crea el POST).
      expect([v.totalCentavos, v.cargoServicioCentavos, v.importeCentavos]).toEqual([12 * MES, 600, 12 * MES + 600]);
      const r = await servicio().crear(sesion(), LLAVE, IP, VIGENTES, ['g1', 'g2']);
      expect([r.totalCentavos, r.importeCentavos, llamadas.map((d) => d.importe)]).toEqual([12 * MES, 12 * MES + 600, ['24006.00']]);
      expect(pagos[0].borrador).toEqual({ titularId: T.id, metodo: 'en_linea', renglones: [{ tagId: 'g1', esquema: 'anual', desde: '2026-12' }] });
      // Q-3 B: el desglose congela además la selección completa y el lugar del pago en la división.
      expect(pagos[0].desglose).toEqual({
        version: 1, renglones: [{ tipo: 'anual', tagId: 'g1', numero: 'G1', unidad: null, desdeMes: '2026-12', hastaMes: '2027-11', meses: 12, importeCentavos: 12 * MES }],
        anual: ['g1', 'g2'], division: { numero: 1, de: 2 },
      });
      expect([r.conceptos, r.division]).toEqual([[{ tipo: 'anual', tagId: 'g1', numero: '10000001', unidad: null, desdeMes: '2026-12', hastaMes: '2027-11', meses: 12 }], { numero: 1, de: 2 }]);
    });

    it('Q-3 B: aplicado el pago 1, sin `anual` se sigue con la selección guardada (pago 2 de 2); con `anual` distinto gana la web', async () => {
      await servicio().crear(sesion(), LLAVE, IP, VIGENTES, ['g2', 'g1']);
      pagos[0].estado = 'aplicado';
      // g1 ya pagó su anualidad: solo queda g2 (lo vencido + su anualidad).
      propuesta = { ...propuesta, renglones: [propuesta.renglones[1]] };
      const v = await servicio().aPagar(sesion());
      expect(v.division).toEqual([{ numero: 2, tagIds: ['g2'], anual: ['g2'], cuotaCasa: false, totalCentavos: 14 * MES, cargoServicioCentavos: 600, importeCentavos: 14 * MES + 600 }]);
      expect(v.renglones.map((r) => [r.tagId, r.tipo, r.pago, r.opcionAnual?.elegida ?? null])).toEqual([['g2', 'mensual', 2, null], ['g2', 'anual', 2, true]]);
      // La misma selección explícita también sigue la numeración; otra empieza de nuevo.
      expect((await servicio().aPagar(sesion(), ['g1', 'g2'])).division.map((g) => g.numero)).toEqual([2]);
      const otra = await servicio().aPagar(sesion(), []);
      expect([otra.division.map((g) => [g.numero, g.anual]), otra.totalCentavos]).toEqual([[[1, []]], 3 * MES]);
      const r = await servicio().crear(sesion(), 'llave-2', IP, VIGENTES);
      expect([r.totalCentavos, r.division, pagos[1].desglose]).toEqual([14 * MES, { numero: 2, de: 2 }, expect.objectContaining({ anual: ['g1', 'g2'], division: { numero: 2, de: 2 } })]);
      // Aplicado el 2 de 2, ya no hay división pendiente.
      pagos[1].estado = 'aplicado';
      expect((await servicio().aPagar(sesion())).division.map((g) => [g.numero, g.anual])).toEqual([[1, []]]);
    });

    it('Q-3 B: en una privada por casa no se sigue una selección guardada (ni da 422)', async () => {
      await servicio().crear(sesion(), LLAVE, IP, VIGENTES, ['g1', 'g2']);
      pagos[0].estado = 'aplicado';
      modalidad = 'por_unidad';
      expect((await servicio().aPagar(sesion())).division.map((g) => [g.numero, g.anual])).toEqual([[1, []]]);
    });

    it('cancelar: solo un pago propio abierto; queda expirado con motivo CANCELADO y bitácora; deja pagar otra vez', async () => {
      const r = await crear();
      expect(await codigo(servicio().cancelar(sesion(), 'no-existe'))).toBe('404 NO_ENCONTRADO');
      const c = await servicio().cancelar(sesion(), r.id);
      expect([c.estado, c.motivo, c.spei, pagos[0].estado]).toEqual(['expirado', 'CANCELADO', null, 'expirado']);
      expect(bitacora.at(-1)).toEqual({ empresaId: 'emp', privadaId: 'priv', cuentaId: 'cuenta-1', pagoId: r.id, accion: 'cancelar', despues: { estadoAnterior: 'pendiente', estado: 'expirado', motivo: 'CANCELADO', canal: 'web' } });
      expect(await codigo(servicio().cancelar(sesion(), r.id))).toBe('409 PAGO_NO_CANCELABLE');
      // Ya no está en curso: otra llave crea otro pago.
      expect((await crear(sesion(), 'otra')).id).not.toBe(r.id);
    });

    it('spec 055 (AC-9): cancelar con la sesión de la app funciona, también un pago creado en la web; la bitácora guarda el canal', async () => {
      const r = await crear(sesion('web'));
      const c = await servicio().cancelar(sesion('app'), r.id);
      expect([c.estado, c.motivo]).toEqual(['expirado', 'CANCELADO']);
      expect(bitacora.at(-1)).toMatchObject({ pagoId: r.id, accion: 'cancelar', despues: { motivo: 'CANCELADO', canal: 'app' } });
    });

    it('cancelar (tester #102, M5): un pago aplicado, rechazado, por_reembolsar, reembolsado o expirado no se cancela: 409 sin tocarlo ni bitácora', async () => {
      const r = await crear();
      for (const estado of ['aplicado', 'rechazado', 'por_reembolsar', 'reembolsado', 'expirado'] as const) {
        pagos[0].estado = estado;
        const n = bitacora.length;
        expect([estado, await codigo(servicio().cancelar(sesion(), r.id))]).toEqual([estado, '409 PAGO_NO_CANCELABLE']);
        expect([pagos[0].estado, bitacora.length]).toEqual([estado, n]);
      }
    });

    it('review #102 (M2): con la división pendiente, la selección explícita que cubre lo que falta sigue la numeración', async () => {
      await servicio().crear(sesion(), LLAVE, IP, VIGENTES, ['g1', 'g2']);
      pagos[0].estado = 'aplicado';
      propuesta = { ...propuesta, renglones: [propuesta.renglones[1]] };
      expect((await servicio().aPagar(sesion(), ['g2'])).division.map((g) => g.numero)).toEqual([2]);
    });

    it('review #102 (M4): si la caja no puede calcular la anualidad, el Pagar no se cae: no la ofrece', async () => {
      cobro.vistaPrevia.mockImplementation((async (b: { renglones: { esquema: string }[] }) => {
        if (b.renglones.some((r) => r.esquema === 'anual')) throw new ErrorNegocio('ESQUEMA_INVALIDO', 'no');
        return vistaDe(b as never);
      }) as never);
      const v = await servicio().aPagar(sesion());
      expect([v.totalCentavos, v.renglones.map((r) => r.opcionAnual)]).toEqual([4 * MES, [null, null]]);
      // Otro error sí sube.
      cobro.vistaPrevia.mockImplementation((async (b: { renglones: { esquema: string }[] }) => {
        if (b.renglones.some((r) => r.esquema === 'anual')) throw new Error('boom');
        return vistaDe(b as never);
      }) as never);
      await expect(servicio().aPagar(sesion())).rejects.toThrow('boom');
    });

    it('review #102 (M5): si el pago 1 recalculado ya no cabe en el tope, TOPE_EXCEDIDO sin fila ni cargo', async () => {
      cobro.vistaPrevia.mockImplementation((async (b: { renglones: { tagId: string; esquema: string }[] }) => {
        const v = await vistaDe(b as never);
        // El pago 1 (solo la anualidad de g1) sale, recalculado, un centavo arriba del tope.
        return b.renglones.length === 1 ? { ...v, totalCentavos: 3_000_000 - 600 + 1 } : v;
      }) as never);
      expect(await codigo(servicio().aPagar(sesion(), ['g1', 'g2']))).toBe('422 TOPE_EXCEDIDO');
      expect(await codigo(servicio().crear(sesion(), LLAVE, IP, VIGENTES, ['g1', 'g2']))).toBe('422 TOPE_EXCEDIDO');
      expect([pagos.length, llamadas.length]).toEqual([0, 0]);
    });
  });
});

/**
 * Spec 025, T-1 (ADR 0008): el mismo Pagar con SPEI, el único medio del portal. Base y pasarela falsas, como arriba; lo que cambia: el
 * cargo `bank_account` con el importe = total + $6.00 y `due_date` a +24 h, la referencia en la respuesta, y los topes sobre el importe.
 */
describe('PagosEnLineaService con SPEI (spec 025, T-1)', () => {
  beforeAll(() => usarMedio('spei'));
  afterAll(() => usarMedio('tarjeta'));
  let pagos: PagoEnLinea[];
  let llamadas: DatosCargo[];
  let total: number;
  const REF = { clabe: '646180109400423323', banco: 'STP', referencia: '12345678901234567890', convenio: '1234567' };
  const m = {
    findOneBy: async (e: unknown) => (e === Titular ? { id: T.id, nombre: T.nombre, correo: 'maria@example.com', unidadId: null } : null),
    findOneByOrFail: async () => ({ zonaHoraria: 'America/Monterrey', diaInicioPeriodo: 1, avisoVenceDias: 3, mesesGracia: 0, diasAviso: 5, diasParaPagar: 10 }),
    find: async () => [{ id: 'g1', pagadoHasta: '2026-11-01', sinCobro: false, reanudadoPeriodo: null }],
  };
  const db = {
    comoResidente: (_s: unknown, fn: (m: unknown) => Promise<unknown>) => fn(m),
    comoPasarela: (_c: unknown, fn: (m: unknown) => Promise<unknown>) => fn(m),
    pagarActivo: async () => true,
    porLlave: async (_m: unknown, _t: string, llave: string) => pagos.find((p) => (p as PagoEnLinea & { llave: string }).llave === llave) ?? null,
    abiertos: async () => pagos.filter((p) => ['creando', 'pendiente'].includes(p.estado)),
    desgloseUltimoAplicado: async () => null,
    candadoCuenta: async () => undefined,
    candadoPrivada: async () => undefined,
    suspendidosEnBorrador: async () => false,
    montoDelDia: jest.fn(async (_m: unknown, _p: string, _z: string, medio: MedioPago) =>
      pagos.filter((p) => p.medio === medio && !['rechazado', 'expirado'].includes(p.estado)).reduce((n, p) => n + p.totalCentavos + p.cargoServicioCentavos, 0)),
    intentos: async () => ({ hora: 0, dia: 0 }),
    insertar: jest.fn(async (_m: unknown, n: NuevoPago) => {
      const p = {
        id: `pago-${pagos.length + 1}`, empresaId: n.empresaId, privadaId: n.privadaId, titularId: n.titularId, unidadId: n.unidadId, estado: 'creando' as const, medio: n.medio,
        totalCentavos: n.totalCentavos, cargoServicioCentavos: n.cargoServicioCentavos, cargoId: null, urlPago: null, spei: null, ticketId: null,
        expiraEn: new Date(Date.now() + n.vigenciaMin * 60_000), creadoEn: new Date(), llave: n.llave,
      };
      pagos.push(p);
      return p;
    }),
    pasar: async (_m: unknown, id: string, evento: EventoPago, c: CambiosPago = {}) => {
      const p = pagos.find((x) => x.id === id) as PagoEnLinea;
      Object.assign(p, { estado: transicion(p.estado, evento), ...(c.cargoId ? { cargoId: c.cargoId } : {}), ...('urlPago' in c ? { urlPago: c.urlPago } : {}), ...(c.spei ? { spei: c.spei } : {}) });
      return p;
    },
    bitacora: async () => undefined,
    aceptarTerminos: async () => undefined,
    detalle: async (): Promise<DetallePago> => ({ periodo: '2027-01', borrador: {}, desglose: null, motivo: null, reembolsadoEn: null, folio: null, aplicadoEn: null, numeros: new Map(), unidadClave: null }),
  };
  const cobro = {
    propuesta: async () => ({ titularId: T.id, nombre: T.nombre, avisos: [], renglones: [renglon('g1', 'MOROSO', '2026-11', 2)] }),
    vistaPrevia: async () => ({ renglones: [], subtotalCentavos: total, ivaCentavos: 0, totalCentavos: total }),
  };
  const pasarela = {
    crearCargo: async (d: DatosCargo): Promise<ResultadoOpenpay<CargoCreado>> => {
      llamadas.push(d);
      return { ok: true, valor: { id: `trspei${llamadas.length}`, estado: 'in_progress', url: null, spei: REF } };
    },
  } as unknown as PasarelaPagos;
  const config = { appOrigen: 'https://keyloop.example', keyloopHoy: '2026-12-05', pagosEnLinea: { modo: 'sandbox', openpay: {}, pagar: true } } as unknown as Config;
  const servicio = () =>
    new PagosEnLineaService(db as unknown as PagosDb, { ejecutarSistema: (_m: unknown, _c: unknown, fn: () => Promise<unknown>) => fn() } as unknown as ContextoSolicitud, cobro as unknown as CobroService, pasarela, config, {} as ConfirmacionPagos);
  const crear = (llave = 'k1') => servicio().crear(sesion(), llave, IP, { version: TERMINOS_VIGENTES.version });
  const codigo = (p: Promise<unknown>) => p.then(() => 'ok', (e: { getResponse?: () => { codigo: string }; getStatus?: () => number }) => `${e.getStatus?.()} ${e.getResponse?.().codigo}`);

  beforeEach(() => {
    pagos = [];
    llamadas = [];
    total = 36000;
    db.insertar.mockClear();
  });

  it('crea el pago SPEI con el cargo de $6.00 aparte del total, 24 h de vigencia, y la referencia de Openpay en la respuesta', async () => {
    const antes = Date.now();
    const r = await crear();
    expect(db.insertar.mock.calls[0][1]).toMatchObject({ medio: 'spei', totalCentavos: 36000, cargoServicioCentavos: 600, vigenciaMin: 1440 });
    expect(llamadas).toHaveLength(1);
    const [d] = llamadas;
    expect(d).toMatchObject({ medio: 'spei', ordenId: 'pago-1', importe: '366.00' });
    // La referencia vence cuando vence el pago: +24 h.
    expect(d.venceEn?.getTime()).toBe(pagos[0].expiraEn.getTime());
    expect((d.venceEn as Date).getTime() - antes).toBeGreaterThanOrEqual(24 * 3_600_000 - 1000);
    expect(r).toMatchObject({
      estado: 'pendiente', medio: 'spei', totalCentavos: 36000, cargoServicioCentavos: 600, importeCentavos: 36600, url: null,
      spei: { clabe: REF.clabe, banco: 'STP', referencia: REF.referencia, venceEn: pagos[0].expiraEn.toISOString(), importeCentavos: 36600, convenio: REF.convenio },
    });
    expect(pagos[0]).toMatchObject({ cargoId: 'trspei1', urlPago: null, spei: REF });
  });

  it('la vista previa muestra el cargo antes de pagar (LFPC art. 7 Bis): total de cuotas, cargo e importe', async () => {
    expect(await servicio().aPagar(sesion())).toMatchObject({ medio: 'spei', totalCentavos: 36000, cargoServicioCentavos: 600, importeCentavos: 36600, pagoEnCurso: null });
  });

  it('H6: el tope por pago es sobre el importe: $29,994.00 de cuotas + $6.00 pasa; $29,994.01 es 422 sin fila ni cargo', async () => {
    total = 2_999_400;
    expect((await crear('t1')).importeCentavos).toBe(3_000_000);
    pagos[0].estado = 'rechazado';
    total = 2_999_401;
    expect(await codigo(crear('t2'))).toBe('422 TOPE_EXCEDIDO');
    expect(await codigo(servicio().aPagar(sesion()))).toBe('422 TOPE_EXCEDIDO');
    expect([pagos.length, llamadas.length]).toEqual([1, 1]);
  });

  it('H6: el tope del día ($120,000.00) suma el importe con el cargo de cada pago SPEI; la tarjeta no cuenta para el de SPEI', async () => {
    const otro = (medio: MedioPago, totalCentavos: number, cargoServicioCentavos: number) =>
      pagos.push({ id: `o${pagos.length}`, empresaId: 'emp', privadaId: 'priv', titularId: 'tit-2', unidadId: null, estado: 'aplicado', medio, totalCentavos, cargoServicioCentavos, cargoId: 'x', urlPago: null, spei: null, ticketId: null, expiraEn: new Date(), creadoEn: new Date() });
    // Ya van $110,006.00 de importe en el día (cuotas $109,982.00 + 4 cargos de $6.00).
    const dia = () => {
      pagos.length = 0;
      for (let i = 0; i < 3; i++) otro('spei', 2_999_400, 600);
      otro('spei', 2_000_000, 600);
    };
    dia();
    total = 998_800; // + $6.00 = $9,994.00: justo $120,000.00
    expect((await crear('d1')).estado).toBe('pendiente');
    dia();
    total = 998_801; // un centavo arriba; sin los cargos de los pagos del día (como antes de H6) habría pasado
    expect(await codigo(crear('d2'))).toBe('422 TOPE_EXCEDIDO');
    // Un pago con tarjeta del día no cuenta para el tope SPEI.
    pagos.length = 0;
    otro('tarjeta', 1_900_000, 0);
    total = 36000;
    expect((await crear('d4')).estado).toBe('pendiente');
    expect(db.montoDelDia).toHaveBeenLastCalledWith(expect.anything(), 'priv', 'America/Monterrey', 'spei');
  });
});

describe('vistaDePago (T-2b)', () => {
  const pago = (estado: PagoEnLinea['estado'], ticketId: string | null = null): PagoEnLinea => ({
    id: 'p1', empresaId: 'e', privadaId: 'pr', titularId: 't', unidadId: 'u-1', estado, medio: 'tarjeta', totalCentavos: 27000, cargoServicioCentavos: 0, cargoId: 'tr1', urlPago: 'https://x',
    spei: null, ticketId,
    expiraEn: new Date('2026-12-05T10:30:00Z'), creadoEn: new Date('2026-12-05T10:00:00Z'),
  });
  const detalle = (d: Partial<DetallePago> = {}): DetallePago => ({
    periodo: '2027-01', desglose: null, borrador: { titularId: 't', metodo: 'en_linea', renglones: [{ tagId: 'g1', esquema: 'mensual', desde: '2026-11', meses: 2 }, { tagId: 'g9', esquema: 'mensual', desde: '2027-01', meses: 1 }], cuotaCasa: { desde: '2026-12', meses: 2 } },
    motivo: null, reembolsadoEn: null, folio: null, aplicadoEn: null, numeros: new Map([['g1', '10000001']]), unidadClave: 'UNO-A-101', ...d,
  });

  it('aplicado: folio, fecha de aplicación, conceptos (TAG sin número si ya no es suyo, y la casa) y sin motivo ni URL', () => {
    const v = vistaDePago(pago('aplicado', 'tk1'), detalle({ folio: 501, aplicadoEn: new Date('2026-12-05T10:05:00Z'), motivo: 'URL_PAGO_INVALIDA' }));
    expect(v).toEqual({
      id: 'p1', estado: 'aplicado', medio: 'tarjeta', totalCentavos: 27000, cargoServicioCentavos: 0, importeCentavos: 27000, url: null, spei: null, expiraEn: '2026-12-05T10:30:00.000Z',
      ticketId: 'tk1', folio: 501, periodo: '2027-01',
      conceptos: [
        { tipo: 'mensual', tagId: 'g1', numero: '10000001', unidad: null, desdeMes: '2026-11', hastaMes: '2026-12', meses: 2 },
        { tipo: 'mensual', tagId: 'g9', numero: null, unidad: null, desdeMes: '2027-01', hastaMes: '2027-01', meses: 1 },
        { tipo: 'cuota_unidad', tagId: null, numero: null, unidad: 'UNO-A-101', desdeMes: '2026-12', hastaMes: '2027-01', meses: 2 },
      ],
      division: null, motivo: null, creadoEn: '2026-12-05T10:00:00.000Z', aplicadoEn: '2026-12-05T10:05:00.000Z', reembolsadoEn: null, recibidoCentavos: null, recibidoEn: null, aDevolverCentavos: null, claveRastreo: null,
    });
    // Nada de la tarjeta ni del cargo.
    expect(Object.keys(v)).not.toEqual(expect.arrayContaining(['cargoId']));
    // El medio (`tarjeta`, spec 025) es lo único que la nombra; ningún dato de ella.
    expect(JSON.stringify({ ...v, medio: undefined })).not.toMatch(/tr1|card|tarjeta|autorizacion/i);
  });

  it('reembolsado por conflicto: el código del cobro y la fecha del reembolso; sin ticket no hay folio', () => {
    const v = vistaDePago(pago('reembolsado'), detalle({ motivo: 'PAGO_YA_NO_APLICA:MES_YA_PAGADO', reembolsadoEn: new Date('2026-12-05T11:00:00Z'), folio: 7 }));
    expect([v.motivo, v.reembolsadoEn, v.folio, v.aplicadoEn]).toEqual(['MES_YA_PAGADO', '2026-12-05T11:00:00.000Z', null, null]);
  });
  it('spec 025, T-3 (frame 14): un SPEI que no se aplicó dice lo que llegó y lo que se le devuelve a mano (con los $6 si no es por el monto)', () => {
    const spei = (estado: PagoEnLinea['estado'], recibido: number): PagoEnLinea => ({ ...pago(estado), medio: 'spei', cargoServicioCentavos: 600, urlPago: null, recibidoCentavos: recibido });
    const ya = vistaDePago(spei('por_reembolsar', 27_600), detalle({ motivo: 'PAGO_YA_NO_APLICA:MES_YA_PAGADO' }));
    expect([ya.motivo, ya.recibidoCentavos, ya.aDevolverCentavos]).toEqual(['MES_YA_PAGADO', 27_600, 27_600]);
    const distinto = vistaDePago(spei('por_reembolsar', 10_000), detalle({ motivo: 'MONTO_DISTINTO' }));
    expect([distinto.recibidoCentavos, distinto.aDevolverCentavos]).toEqual([10_000, 10_000]);
    // Aplicado: nada que devolver.
    expect(vistaDePago(spei('aplicado', 27_600), detalle()).aDevolverCentavos).toBeNull();
  });
  it('spec 025 (frame 14): recibidoEn es pagado_en en ISO solo con SPEI; nulo con tarjeta, sin fecha o en los SPEI de antes que no la guardaban', () => {
    const llego = new Date('2026-12-05T10:20:30Z');
    const spei = (estado: PagoEnLinea['estado']): PagoEnLinea => ({ ...pago(estado), medio: 'spei', cargoServicioCentavos: 600, urlPago: null, recibidoCentavos: 27_600 });
    expect(vistaDePago(spei('por_reembolsar'), detalle({ pagadoEn: llego, motivo: 'MONTO_DISTINTO' })).recibidoEn).toBe('2026-12-05T10:20:30.000Z');
    expect(vistaDePago(spei('aplicado'), detalle({ pagadoEn: llego })).recibidoEn).toBe('2026-12-05T10:20:30.000Z');
    expect(vistaDePago(pago('aplicado'), detalle({ pagadoEn: llego })).recibidoEn).toBeNull();
    expect(vistaDePago(spei('por_reembolsar'), detalle({ pagadoEn: null })).recibidoEn).toBeNull();
    expect(vistaDePago(spei('por_reembolsar'), detalle()).recibidoEn).toBeNull();
  });
});

describe('divisionPendiente (spec 025, Q-3 B)', () => {
  const r = (tagId: string | null, hastaMes: string) => ({ tagId, hastaMes });

  it('lo cubierto junta lo de los pagos anteriores con lo de este, con el mes más lejano de cada TAG', () => {
    const desglose = { version: 1, anual: [], division: { numero: 2, de: 3 }, antes: { a: '2026-12', b: '2027-05' }, renglones: [r('b', '2027-01'), r('c', '2026-11'), r('c', '2027-11'), r(null, '2027-01')] };
    expect(divisionPendiente(desglose)).toEqual({ anual: [], numero: 2, pagado: { a: '2026-12', b: '2027-05', c: '2027-11' } });
  });

  it('terminada la división no hay nada pendiente', () => {
    expect(divisionPendiente({ version: 1, anual: [], division: { numero: 2, de: 2 }, renglones: [] })).toBeNull();
  });
});
