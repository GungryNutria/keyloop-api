import { Logger } from '@nestjs/common';
import { buscarCargoPorOrden, cargoConsultado, consultarCargo, crearCargo, describirFalloOpenpay, reembolsar, HOST_OPENPAY, pasarelaOpenpay, smokeLlaves, TIMEOUT_OPENPAY_MS, verificarLlaves, type DatosCargo } from './openpay';

const LLAVE = 'sk_llave_privada_de_prueba_0123456789';
const C = { modo: 'sandbox' as const, merchantId: 'mzdtln0bmtms6o3kck8f', llavePrivada: LLAVE };
const D: DatosCargo = {
  medio: 'tarjeta', ordenId: '6f1c1a2e-0000-4000-8000-000000000001', importe: '360.00', descripcion: 'Keyloop · pago en línea', cliente: { nombre: 'María Ejemplo', correo: 'maria@example.com' },
  urlRegreso: 'https://keyloop.example/residente/pagos/6f1c1a2e-0000-4000-8000-000000000001', ipCliente: '203.0.113.8',
};
const respuesta = (status: number, cuerpo: unknown = {}) => new Response(JSON.stringify(cuerpo), { status, headers: { 'Content-Type': 'application/json' } });
const CARGO = { id: 'trgrlohq3prh5ffpj24o', status: 'charge_pending', amount: 360, payment_method: { type: 'redirect', url: 'https://sandbox-api.openpay.mx/v1/m/charges/trgrlohq3prh5ffpj24o/card_capture' }, card: { card_number: '411111XXXXXX1111', holder_name: 'María' } };

describe('cliente de Openpay (spec 020 F2, T-2)', () => {
  it('crea el cargo con redirección: Basic con la llave, X-Forwarded-For, confirm y send_email en false, y el importe en texto', async () => {
    const pedir = jest.fn().mockResolvedValue(respuesta(200, CARGO));
    expect(await crearCargo(C, D, pedir)).toEqual({ ok: true, valor: { id: CARGO.id, estado: 'charge_pending', url: CARGO.payment_method.url, spei: null } });
    const [url, init] = pedir.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://sandbox-api.openpay.mx/v1/mzdtln0bmtms6o3kck8f/charges');
    expect(init).toMatchObject({
      method: 'POST',
      headers: { Authorization: `Basic ${Buffer.from(`${LLAVE}:`).toString('base64')}`, 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.8' },
    });
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(JSON.parse(String(init.body))).toEqual({
      method: 'card', amount: '360.00', currency: 'MXN', description: 'Keyloop · pago en línea', order_id: D.ordenId, confirm: false, send_email: false,
      redirect_url: D.urlRegreso, customer: { name: 'María Ejemplo', email: 'maria@example.com' },
    });
    expect(TIMEOUT_OPENPAY_MS).toBe(10_000);
  });

  it('producción va a api.openpay.mx; no hay otro host posible (S2)', async () => {
    const pedir = jest.fn().mockResolvedValue(respuesta(200, CARGO));
    await crearCargo({ ...C, modo: 'produccion' }, D, pedir);
    expect(pedir.mock.calls[0][0]).toBe('https://api.openpay.mx/v1/mzdtln0bmtms6o3kck8f/charges');
    expect(HOST_OPENPAY).toEqual({ sandbox: 'sandbox-api.openpay.mx', produccion: 'api.openpay.mx' });
  });

  it('sin URL en la respuesta, url nula; un 2xx sin id es fallo', async () => {
    expect(await crearCargo(C, D, jest.fn().mockResolvedValue(respuesta(200, { id: 'tr1', status: 'charge_pending' })))).toEqual({ ok: true, valor: { id: 'tr1', estado: 'charge_pending', url: null, spei: null } });
    expect(await crearCargo(C, D, jest.fn().mockResolvedValue(respuesta(200, {})))).toEqual({ ok: false, motivo: 'http', estado: null, codigo: null });
    expect(await crearCargo(C, D, jest.fn().mockResolvedValue(new Response('', { status: 200 })))).toEqual({ ok: false, motivo: 'http', estado: null, codigo: null });
  });

  it('un no 2xx es http con el error_code de Openpay; el timeout y la red no lanzan', async () => {
    expect(await crearCargo(C, D, jest.fn().mockResolvedValue(respuesta(409, { error_code: 1006, http_code: 409 })))).toEqual({ ok: false, motivo: 'http', estado: 409, codigo: 1006 });
    expect(await crearCargo(C, D, jest.fn().mockResolvedValue(new Response('no json', { status: 502 })))).toEqual({ ok: false, motivo: 'http', estado: 502, codigo: null });
    const timeout = Object.assign(new Error('aborted'), { name: 'TimeoutError' });
    expect(await crearCargo(C, D, jest.fn().mockRejectedValue(timeout))).toEqual({ ok: false, motivo: 'timeout', estado: null, codigo: null });
    expect(await crearCargo(C, D, jest.fn().mockRejectedValue(new TypeError('fetch failed')))).toEqual({ ok: false, motivo: 'red', estado: null, codigo: null });
  });

  describe('SPEI (spec 025)', () => {
    const VENCE = new Date('2026-12-22T18:00:00.000Z');
    const DS: DatosCargo = { ...D, medio: 'spei', importe: '366.00', venceEn: VENCE };
    const SPEI = {
      id: 'trspei000000000000001', status: 'in_progress', method: 'bank_account', amount: 366,
      payment_method: { type: 'bank_transfer', bank: 'STP', clabe: '646180109400423323', agreement: '1234567', name: '12345678901234567890' },
    };

    it('crea el cargo bank_account con due_date y send_email en false, sin redirect_url ni confirm; devuelve la referencia', async () => {
      const pedir = jest.fn().mockResolvedValue(respuesta(200, SPEI));
      expect(await crearCargo(C, DS, pedir)).toEqual({
        ok: true, valor: { id: SPEI.id, estado: 'in_progress', url: null, spei: { clabe: '646180109400423323', banco: 'STP', referencia: '12345678901234567890', convenio: '1234567' } },
      });
      expect(JSON.parse(String((pedir.mock.calls[0] as [string, RequestInit])[1].body))).toEqual({
        method: 'bank_account', amount: '366.00', currency: 'MXN', description: 'Keyloop · pago en línea', order_id: D.ordenId, send_email: false,
        due_date: '2026-12-22T18:00:00.000Z', customer: { name: 'María Ejemplo', email: 'maria@example.com' },
      });
    });

    it('sin CLABE válida en la respuesta es un fallo (no hay a dónde transferir); sin vencimiento no sale a la red', async () => {
      for (const pm of [{}, { clabe: '123' }, { clabe: 6461801094 }]) {
        expect(await crearCargo(C, DS, jest.fn().mockResolvedValue(respuesta(200, { ...SPEI, payment_method: pm })))).toEqual({ ok: false, motivo: 'http', estado: null, codigo: null });
      }
      const pedir = jest.fn();
      await expect(crearCargo(C, { ...DS, venceEn: undefined }, pedir)).rejects.toThrow('due_date');
      expect(pedir).not.toHaveBeenCalled();
    });
  });

  it('S3: el smoke de llaves es un GET de solo lectura; 200 pasa y 401 no', async () => {
    const pedir = jest.fn().mockResolvedValue(respuesta(200, []));
    expect(await verificarLlaves(C, pedir)).toEqual({ ok: true, valor: null });
    expect(pedir.mock.calls[0][0]).toBe('https://sandbox-api.openpay.mx/v1/mzdtln0bmtms6o3kck8f/charges?limit=1');
    expect((pedir.mock.calls[0][1] as RequestInit).method).toBe('GET');
    expect((pedir.mock.calls[0][1] as RequestInit).body).toBeUndefined();
    expect(await verificarLlaves(C, jest.fn().mockResolvedValue(respuesta(401, { error_code: 1002 })))).toEqual({ ok: false, motivo: 'http', estado: 401, codigo: 1002 });
  });

  it('S3: el CLI pagos-verificar sale con 0 si las llaves responden, 1 con 401 o sin red y 2 con el modo apagado; nunca con la llave', async () => {
    const ok = await smokeLlaves(C, jest.fn().mockResolvedValue(respuesta(200, [])));
    expect(ok).toEqual({ codigo: 0, mensaje: 'Llaves de Openpay válidas para el modo sandbox (sandbox-api.openpay.mx).' });
    const mal = await smokeLlaves({ ...C, modo: 'produccion' }, jest.fn().mockResolvedValue(respuesta(401, { error_code: 1002 })));
    expect(mal).toEqual({ codigo: 1, mensaje: 'Las llaves de Openpay no responden en el modo produccion (api.openpay.mx): 401 (openpay 1002).' });
    expect((await smokeLlaves(C, jest.fn().mockRejectedValue(new TypeError('fetch failed')))).codigo).toBe(1);
    expect(await smokeLlaves(null)).toEqual({ codigo: 2, mensaje: 'PAGOS_EN_LINEA_MODO=apagado: no hay llaves que verificar.' });
    expect(JSON.stringify([ok, mal])).not.toContain(LLAVE);
  });

  it('describirFalloOpenpay: el texto del log, sin datos', () => {
    expect(describirFalloOpenpay({ ok: false, motivo: 'http', estado: 409, codigo: 1006 })).toBe('409 (openpay 1006)');
    expect(describirFalloOpenpay({ ok: false, motivo: 'http', estado: 401, codigo: null })).toBe('401');
    expect(describirFalloOpenpay({ ok: false, motivo: 'http', estado: null, codigo: null })).toBe('sin id');
    expect(describirFalloOpenpay({ ok: false, motivo: 'timeout', estado: null, codigo: null })).toBe('timeout');
  });

  it('con el modo apagado no hay pasarela: llamarla es un error de programación', () => {
    const p = pasarelaOpenpay(null);
    expect(() => p.crearCargo(D)).toThrow('PAGOS_EN_LINEA_MODO');
    expect(() => p.consultarCargo('tr1')).toThrow('PAGOS_EN_LINEA_MODO');
    expect(() => p.buscarCargoPorOrden(D.ordenId)).toThrow('PAGOS_EN_LINEA_MODO');
    expect(() => p.reembolsar('tr1', 'x')).toThrow('PAGOS_EN_LINEA_MODO');
  });
});

/** Una transacción cobrada como la devuelve Openpay (referencia de la API: «Obtener un cargo»), con la tarjeta enmascarada. */
const COBRADO = {
  id: 'trzjaozcik8msyqshka4', authorization: '801585', operation_type: 'in', method: 'card', transaction_type: 'charge', status: 'completed', conciliated: true,
  creation_date: '2026-12-19T12:00:00-06:00', operation_date: '2026-12-19T12:01:05-06:00', description: 'Pago de cuotas Keyloop', error_message: null,
  order_id: D.ordenId, amount: 360.0, currency: 'MXN',
  card: { type: 'debit', brand: 'visa', card_number: '411111XXXXXX1111', holder_name: 'María Ejemplo', expiration_year: '29', expiration_month: '12', bank_name: 'Banamex' },
  customer: { name: 'María Ejemplo', email: 'maria@example.com' },
};

describe('cliente de Openpay: confirmación y reembolso (spec 020 F2, T-3)', () => {
  it('consultarCargo: GET /charges/:id y solo los campos que usa keyloop (S16: nada de la tarjeta ni del cliente)', async () => {
    const pedir = jest.fn().mockResolvedValue(respuesta(200, COBRADO));
    const r = await consultarCargo(C, COBRADO.id, pedir);
    expect(r).toEqual({
      ok: true,
      valor: {
        id: COBRADO.id, estado: 'completed', importeCentavos: 36000, moneda: 'MXN', ordenId: D.ordenId, metodo: 'card', reembolsado: false,
        autorizacion: '801585', pagadoEn: new Date('2026-12-19T18:01:05Z'), url: null, spei: null,
      },
    });
    expect(pedir.mock.calls[0][0]).toBe(`https://sandbox-api.openpay.mx/v1/mzdtln0bmtms6o3kck8f/charges/${COBRADO.id}`);
    expect((pedir.mock.calls[0][1] as RequestInit).method).toBe('GET');
    expect(JSON.stringify(r)).not.toMatch(/card_number|holder_name|411111|maria@example|Banamex/);
  });

  it('consultarCargo: un id raro no sale a la red; una respuesta sin id es fallo; el 404 llega como http', async () => {
    const pedir = jest.fn();
    for (const malo of ['', '../webhooks', 'tr 1', 'a'.repeat(101)]) expect(await consultarCargo(C, malo, pedir)).toEqual({ ok: false, motivo: 'http', estado: null, codigo: null });
    expect(pedir).not.toHaveBeenCalled();
    expect(await consultarCargo(C, 'tr1', jest.fn().mockResolvedValue(respuesta(200, { status: 'completed' })))).toEqual({ ok: false, motivo: 'http', estado: null, codigo: null });
    expect(await consultarCargo(C, 'tr1', jest.fn().mockResolvedValue(respuesta(404, { error_code: 1005 })))).toEqual({ ok: false, motivo: 'http', estado: 404, codigo: 1005 });
  });

  it('cargoConsultado: estados y monedas normalizados; reembolsado por status o por refund completado; importe inválido es nulo', () => {
    expect(cargoConsultado({ ...COBRADO, status: 'COMPLETED', currency: 'mxn' })).toMatchObject({ estado: 'completed', moneda: 'MXN' });
    expect(cargoConsultado({ ...COBRADO, status: 'refunded' })?.reembolsado).toBe(true);
    expect(cargoConsultado({ ...COBRADO, refund: { id: 'trr1', status: 'completed', amount: 360 } })?.reembolsado).toBe(true);
    expect(cargoConsultado({ ...COBRADO, refund: { status: 'in_progress' } })?.reembolsado).toBe(false);
    // R5: el monto del reembolso completado (un parcial desde el dashboard); sin él, o sin reembolso completado, no viene.
    expect(cargoConsultado({ ...COBRADO, refund: { status: 'completed', amount: 100.5 } })).toMatchObject({ reembolsado: true, reembolsadoCentavos: 10050 });
    expect(cargoConsultado({ ...COBRADO, status: 'refunded' })).not.toHaveProperty('reembolsadoCentavos');
    expect(cargoConsultado({ ...COBRADO, refund: { status: 'in_progress', amount: 100 } })).not.toHaveProperty('reembolsadoCentavos');
    expect(cargoConsultado({ ...COBRADO, refund: { status: 'completed', amount: 'x' } })).not.toHaveProperty('reembolsadoCentavos');
    expect(cargoConsultado({ ...COBRADO, amount: '360.001', operation_date: 'no', payment_method: { url: 'https://x' } })).toMatchObject({ importeCentavos: null, pagadoEn: null, url: 'https://x' });
    for (const malo of [null, 'x', 42, {}, { id: '' }]) expect(cargoConsultado(malo)).toBeNull();
  });

  it('cargoConsultado (spec 025): la referencia SPEI solo de un bank_account con CLABE de 18 dígitos; con tarjeta, nula', () => {
    const pm = { type: 'bank_transfer', clabe: '646180109400423323', bank: 'STP', name: 'REF1', agreement: '1411217' };
    expect(cargoConsultado({ ...COBRADO, method: 'bank_account', payment_method: pm })?.spei).toEqual({ clabe: '646180109400423323', banco: 'STP', referencia: 'REF1', convenio: '1411217' });
    expect(cargoConsultado({ ...COBRADO, method: 'bank_account', payment_method: { ...pm, clabe: '123' } })?.spei).toBeNull();
    expect(cargoConsultado({ ...COBRADO, method: 'card', payment_method: pm })?.spei).toBeNull();
  });

  it('buscarCargoPorOrden: GET con order_id codificado; el de esa orden o nulo; una respuesta que no es lista es fallo', async () => {
    const pedir = jest.fn().mockResolvedValue(respuesta(200, [{ ...COBRADO, order_id: 'otra' }, COBRADO]));
    expect(await buscarCargoPorOrden(C, D.ordenId, pedir)).toMatchObject({ ok: true, valor: { id: COBRADO.id, ordenId: D.ordenId } });
    expect(pedir.mock.calls[0][0]).toBe(`https://sandbox-api.openpay.mx/v1/mzdtln0bmtms6o3kck8f/charges?order_id=${D.ordenId}`);
    expect(await buscarCargoPorOrden(C, 'a&b', jest.fn().mockResolvedValue(respuesta(200, [])))).toEqual({ ok: true, valor: null });
    expect(await buscarCargoPorOrden(C, D.ordenId, jest.fn().mockResolvedValue(respuesta(200, { id: 'x' })))).toEqual({ ok: false, motivo: 'http', estado: null, codigo: null });
    expect(await buscarCargoPorOrden(C, D.ordenId, jest.fn().mockRejectedValue(new TypeError('fetch failed')))).toEqual({ ok: false, motivo: 'red', estado: null, codigo: null });
  });

  it('reembolsar: POST /charges/:id/refund sin amount (el total del cargo) y con su descripción; 4001 llega como http', async () => {
    const pedir = jest.fn().mockResolvedValue(respuesta(200, { id: 'trr0001', status: 'completed' }));
    expect(await reembolsar(C, COBRADO.id, 'Reembolso keyloop', pedir)).toEqual({ ok: true, valor: { id: 'trr0001' } });
    const [url, init] = pedir.mock.calls[0] as [string, RequestInit];
    expect([url, init.method, JSON.parse(String(init.body))]).toEqual([`https://sandbox-api.openpay.mx/v1/mzdtln0bmtms6o3kck8f/charges/${COBRADO.id}/refund`, 'POST', { description: 'Reembolso keyloop' }]);
    expect(await reembolsar(C, COBRADO.id, 'x', jest.fn().mockResolvedValue(respuesta(409, { error_code: 4001 })))).toEqual({ ok: false, motivo: 'http', estado: 409, codigo: 4001 });
    const sinRed = jest.fn();
    expect(await reembolsar(C, '../x', 'x', sinRed)).toEqual({ ok: false, motivo: 'http', estado: null, codigo: null });
    expect(sinRed).not.toHaveBeenCalled();
  });

  it('T-0 019: reembolsar parcial lleva `amount` como texto exacto (sin flotantes), igual que el cargo', async () => {
    const pedir = jest.fn().mockResolvedValue(respuesta(200, { id: 'trr0002', status: 'completed' }));
    expect(await reembolsar(C, COBRADO.id, 'Devolucion', pedir, 9_005)).toEqual({ ok: true, valor: { id: 'trr0002' } });
    const [, init] = pedir.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({ description: 'Devolucion', amount: '90.05' });
  });

  it('la pasarela real usa las credenciales del modo en las tres llamadas', async () => {
    const pedir = jest.fn().mockResolvedValue(respuesta(200, COBRADO));
    const p = pasarelaOpenpay(C, pedir);
    await p.consultarCargo('tr1');
    await p.buscarCargoPorOrden(D.ordenId);
    await p.reembolsar('tr1', 'x');
    expect(pedir.mock.calls.map((c) => (c[1] as RequestInit).headers)).toEqual(Array(3).fill(expect.objectContaining({ Authorization: `Basic ${Buffer.from(`${LLAVE}:`).toString('base64')}` })));
  });
});

describe('el cliente de Openpay no filtra la llave ni datos (AC-18, S15, S16)', () => {
  const METODOS_CONSOLA = ['log', 'info', 'warn', 'error', 'debug'] as const;
  const METODOS_LOGGER = ['log', 'warn', 'error', 'debug', 'verbose', 'fatal'] as const;
  let espias: jest.SpyInstance[] = [];
  beforeEach(() => {
    espias = [
      ...METODOS_CONSOLA.map((k) => jest.spyOn(console, k).mockImplementation()),
      ...METODOS_LOGGER.map((k) => jest.spyOn(Logger.prototype, k).mockImplementation()),
    ];
  });
  afterEach(() => espias.forEach((s) => s.mockRestore()));

  it('ni en el log, ni en el resultado (éxito o fallo), ni en su descripción: llave, Authorization, correo, IP o tarjeta', async () => {
    const prohibidos = [LLAVE, Buffer.from(`${LLAVE}:`).toString('base64'), 'Authorization', 'maria@example.com', '203.0.113.8', 'card_number', '411111', 'holder_name'];
    const resultados = [
      await crearCargo(C, D, jest.fn().mockResolvedValue(respuesta(200, CARGO))),
      await crearCargo(C, D, jest.fn().mockResolvedValue(respuesta(400, { error_code: 1001, description: `bad ${LLAVE}` }))),
      await crearCargo(C, D, jest.fn().mockRejectedValue(new TypeError(`fetch failed ${LLAVE}`))),
      await verificarLlaves(C, jest.fn().mockResolvedValue(respuesta(401, { error_code: 1002 }))),
      await consultarCargo(C, COBRADO.id, jest.fn().mockResolvedValue(respuesta(200, COBRADO))),
      await buscarCargoPorOrden(C, D.ordenId, jest.fn().mockResolvedValue(respuesta(200, [COBRADO]))),
      await reembolsar(C, COBRADO.id, 'x', jest.fn().mockRejectedValue(new TypeError(`fetch failed ${LLAVE}`))),
    ];
    const textos = [
      ...resultados.map((r) => JSON.stringify(r)),
      ...resultados.flatMap((r) => (r.ok ? [] : [describirFalloOpenpay(r)])),
      ...espias.flatMap((s) => s.mock.calls.map((c) => JSON.stringify(c))),
    ].join('\n');
    for (const p of prohibidos) expect([p, textos.includes(p)]).toEqual([p, false]);
  });
});
