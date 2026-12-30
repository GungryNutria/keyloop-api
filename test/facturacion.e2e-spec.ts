import ExcelJS from 'exceljs';
import { escenarioHttp, textoPdf } from './arnes';
import { prepararDevoluciones } from './escenarios/devoluciones';

/** Spec 044: datos de facturación, cobro con IVA y la bandeja de facturas. IVA 16 %; un porta TAG de $30.00 y el resto como ajuste. */
const V = '/api/v1';
const ANA = { rfc: 'PUAA900101AB1', razonSocial: 'Ana Prueba', regimenFiscal: '605', codigoPostal: '27000', usoCfdi: 'S01', correo: 'ana.factura@ejemplo.test' };
const EMPRESA = { rfc: 'DEM010101AB1', razonSocial: 'Demo Servicios', regimenFiscal: '601', codigoPostal: '27010', usoCfdi: 'G03', correo: 'facturas@ejemplo.test' };
const FOLIO = (n: number) => `AAAA1111-BB22-CC33-DD44-${String(n).padStart(12, '0')}`;

let serie = 0;
/** SCRUM-84: dentro de la privada un celular lo usa un solo titular activo. */
const cel = () => `87125${String(++serie).padStart(5, '0')}`;

describe('facturación (spec 044)', () => {
  let x: Awaited<ReturnType<typeof prepararDevoluciones>>;
  let e: Awaited<ReturnType<typeof prepararDevoluciones>>['e'];
  let llave = 0;
  beforeAll(async () => {
    x = await prepararDevoluciones();
    e = x.e;
  });
  afterAll(async () => {
    await x.cerrar();
  });

  const ana = () => e.ids.titulares.ana;
  const datos = (u: string, id: string, d: object) => e.api(u).put(`${V}/titulares/${id}/datos-fiscales`, d);
  const borrador = (pesos: number, extra: object = {}) => ({
    titularId: ana(), renglones: [], extras: { portaTag: 1 }, metodo: 'efectivo', requiereFactura: true, ...(pesos > 30 ? { ajuste: { montoCentavos: pesos * 100 - 3000, motivo: 'monto de la prueba' } } : {}), ...extra,
  });
  const previa = (pesos: number, extra: object = {}, u = 'caja.norte') => e.api(u).post(`${V}/cobro/vista-previa`, borrador(pesos, extra));
  const enviar = (pesos: number, total: number, extra: object = {}, key = `fa-${++llave}`, u = 'caja.norte') => e.api(u).post(`${V}/tickets`, { ...borrador(pesos, extra), totalEsperadoCentavos: total }).set('Idempotency-Key', key);
  const cobrar = async (pesos: number, total: number, extra: object = {}) => {
    const r = await enviar(pesos, total, extra);
    expect([r.status, r.body.codigo]).toEqual([201, undefined]);
    return r.body;
  };
  const detalle = async (id: string, u = 'admin.demo') => (await e.api(u).get(`${V}/tickets/${id}`)).body;
  const binario = (r: ReturnType<ReturnType<typeof e.api>['get']>) => r.buffer(true).parse((res, cb) => {
    const trozos: Buffer[] = [];
    res.on('data', (c: Buffer) => trozos.push(c));
    res.on('end', () => cb(null, Buffer.concat(trozos)));
  });
  const pdf = async (id: string, formato = '80mm') => textoPdf((await binario(e.api('admin.demo').get(`${V}/tickets/${id}/pdf?formato=${formato}`))).body as Buffer);
  const foto = async () => (await x.db.query('SELECT (SELECT count(*)::int FROM tickets) AS tickets, (SELECT count(*)::int FROM titulares) AS titulares, (SELECT count(*)::int FROM solicitudes_factura) AS facturas, (SELECT sum(siguiente)::int FROM series_folio) AS folios')).rows[0];
  const facturas = async (q = '') => (await e.api('super.norte').get(`${V}/facturas${q}`)).body;
  const facturaDe = async (ticketId: string) => (await facturas('?estado=todas')).items.find((f: { ticket: { id: string } }) => f.ticket.id === ticketId);
  const accion = (id: string, a: string, cuerpo: object = {}, u = 'super.norte') => e.api(u).post(`${V}/facturas/${id}/${a}`, cuerpo);
  const anular = (id: string, devolucion?: object) => e.api('admin.demo').post(`${V}/tickets/${id}/solicitar-anulacion`, { motivo: 'prueba', ...(devolucion ? { devolucion } : {}) });

  it('1. los catálogos y la captura: un juego por titular; los tres roles agregan, supervisor y administrador corrigen', async () => {
    const c = (await e.api('caja.norte').get(`${V}/catalogos/fiscales`)).body;
    expect(c.regimenes).toContainEqual({ clave: '605', nombre: 'Sueldos y Salarios e Ingresos Asimilados a Salarios', fisica: true, moral: false });
    expect(c.usos.find((u: { clave: string }) => u.clave === 'G03').regimenes).not.toContain('605');

    const mal = await datos('caja.norte', ana(), { ...ANA, usoCfdi: 'G03', correo: '' });
    expect([mal.status, mal.body.codigo, mal.body.campos]).toEqual([400, 'VALIDACION', [
      { campo: 'usoCfdi', codigo: 'incompatible', mensaje: 'No va con el régimen 605. Elige S01 · Sin efectos fiscales.' }, { campo: 'correo', codigo: 'requerido', mensaje: 'Falta el correo para la factura.' },
    ]]);
    const r = await datos('caja.norte', ana(), { ...ANA, rfc: 'puaa900101ab1' });
    expect([r.status, r.body.datosFiscales]).toEqual([200, [{ id: expect.any(String), ...ANA }]]);
    expect((await datos('caja.norte', ana(), ANA)).status).toBe(200); // el reintento de la misma captura
    const sinPermiso = await datos('caja.norte', ana(), { ...ANA, codigoPostal: '27001' });
    expect([sinPermiso.status, sinPermiso.body.codigo]).toEqual([403, 'SIN_PERMISO']);
    const corregido = await datos('super.norte', ana(), { ...ANA, codigoPostal: '27001' });
    expect(corregido.body.datosFiscales).toEqual([{ id: expect.any(String), ...ANA, codigoPostal: '27001' }]);
    expect(corregido.body.datosFiscales[0].id).not.toBe(r.body.datosFiscales[0].id); // SCRUM-85: otra versión
    await datos('super.norte', ana(), ANA);
    expect((await e.api('super.norte').get(`${V}/titulares/${ana()}/historial`)).body.items.map((m: { frase: string }) => m.frase)).toEqual(expect.arrayContaining(['Datos de facturación agregados', 'Datos de facturación corregidos']));

    for (const t of ['luis', 'visita', 'pedro']) expect((await datos('admin.demo', e.ids.titulares[t], ANA)).body.codigo).toBe('FACTURA_NO_DISPONIBLE');
    // Dos capturas a la vez dejan uno solo activo.
    const dos = await Promise.all([datos('super.norte', e.ids.titulares.jose, ANA), datos('admin.demo', e.ids.titulares.jose, { ...ANA, codigoPostal: '27002' })]);
    expect(dos.map((y) => y.status)).toEqual([200, 200]);
    expect((await x.db.query('SELECT count(*)::int AS n FROM datos_fiscales WHERE titular_id = $1 AND activo', [e.ids.titulares.jose])).rows[0].n).toBe(1);
  });

  it('2. en el alta: directa y dentro del ticket, con todo o nada', async () => {
    const titular = { tipo: 'proveedor', nombre: 'Proveedor Factura', get celular() { return cel(); }, razonSocial: 'Demo Servicios' };
    const antes = await foto();
    const mal = await e.api('caja.norte').post(`${V}/titulares`, { ...titular, datosFiscales: { ...EMPRESA, rfc: 'XAXX010101000' } });
    expect([mal.status, mal.body.campos.map((c: { campo: string }) => c.campo)]).toEqual([400, expect.arrayContaining(['datosFiscales.rfc'])]);
    expect(await foto()).toEqual(antes);
    const r = await e.api('caja.norte').post(`${V}/titulares`, { ...titular, datosFiscales: EMPRESA });
    expect([r.status, r.body.datosFiscales]).toEqual([201, [{ id: expect.any(String), ...EMPRESA }]]);
    expect((await e.api('super.norte').post(`${V}/titulares`, { tipo: 'visita_programada', nombre: 'Sin Factura', celular: '8710000602', datosFiscales: ANA })).body.codigo).toBe('FACTURA_NO_DISPONIBLE');

    const conTicket = {
      titularId: undefined, extras: { nuevoTag: 1 }, renglones: [{ tagIndiceAlta: 0, esquema: 'mensual', meses: 1 }],
      alta: { titular: { ...titular, nombre: 'Proveedor Nuevo', datosFiscales: EMPRESA }, tags: [{ numero: '10000401' }] },
    };
    const p = await previa(0, conTicket);
    expect([p.status, p.body.totalSinIvaCentavos, p.body.ivaCentavos, p.body.totalCentavos]).toEqual([200, 31_500, 5_040, 36_540]);
    const t = await enviar(0, 36_540, conTicket);
    expect([t.status, t.body.requiereFactura]).toEqual([201, true]);
    expect((await detalle(t.body.id)).factura).toMatchObject({ estado: 'pendiente', datosFiscales: EMPRESA });

    // Sin factura, su RFC también queda ligado, limpio, no como se tecleó.
    const sinFactura = await enviar(0, 31_500, {
      ...conTicket, requiereFactura: false,
      alta: { titular: { ...titular, nombre: 'Proveedor Tecleado', datosFiscales: { ...EMPRESA, rfc: ' dem010101ab1 ', razonSocial: '  Demo   Servicios ' } }, tags: [{ numero: '10000402' }] },
    });
    expect([sinFactura.status, sinFactura.body.factura]).toEqual([201, null]);
    expect((await x.db.query('SELECT v.rfc, v.razon_social, t.datos_fiscales AS copia FROM tickets t JOIN datos_fiscales v ON v.id = t.datos_fiscales_id WHERE t.id = $1', [sinFactura.body.id])).rows).toEqual([{ rfc: EMPRESA.rfc, razon_social: EMPRESA.razonSocial, copia: { rfc: EMPRESA.rfc, razonSocial: EMPRESA.razonSocial } }]);
  });

  it('3. $90.00 con factura son $104.40: ticket, solicitud y PDF en la misma operación; la misma llave no pide otra', async () => {
    const p = (await previa(90)).body;
    expect([p.totalSinIvaCentavos, p.ivaBp, p.ivaCentavos, p.totalCentavos]).toEqual([9_000, 1600, 1_440, 10_440]);
    expect((await previa(90, { requiereFactura: false })).body.totalCentavos).toBe(9_000);
    expect((await enviar(90, 9_000)).body.codigo).toBe('TOTAL_CAMBIO');
    const antes = await foto();
    const dos = await Promise.all([enviar(90, 10_440, {}, 'fa-doble'), enviar(90, 10_440, {}, 'fa-doble')]);
    // A la vez, sin un TAG de por medio, la segunda puede recibir 409 `SOLICITUD_EN_CURSO` (como siempre): reintenta y recibe el mismo ticket.
    for (const r of dos) expect([201, 'SOLICITUD_EN_CURSO']).toContain(r.status === 201 ? 201 : r.body.codigo);
    const t = (await enviar(90, 10_440, {}, 'fa-doble')).body;
    for (const r of dos.filter((y) => y.status === 201)) expect(r.body.id).toBe(t.id);
    const despues = await foto();
    expect([despues.tickets - antes.tickets, despues.facturas - antes.facturas, despues.folios - antes.folios]).toEqual([1, 1, 1]);
    expect(t).toMatchObject({
      totalSinIvaCentavos: 9_000, ivaCentavos: 1_440, totalCentavos: 10_440, requiereFactura: true, factura: { id: expect.any(String), estado: 'pendiente', datosFiscales: ANA, folioFiscal: null, motivo: null },
    });
    for (const formato of ['80mm', 'carta']) {
      const texto = await pdf(t.id, formato);
      for (const y of ['Razón social', 'Ana Prueba', 'RFC', 'PUAA900101AB1', 'Subtotal', '$90.00', 'IVA 16%', '$14.40', '$104.40', 'Factura', 'Solicitada']) expect([formato, texto.includes(y) ? y : `falta ${y}`]).toEqual([formato, y]);
      expect(texto).not.toContain('ejemplo.test');
    }
    const sin = await cobrar(90, 9_000, { requiereFactura: false });
    expect(sin).toMatchObject({ requiereFactura: false, factura: null, ivaCentavos: 0 });
    // La lista distingue uno de otro.
    const filas: { id: string; requiereFactura: boolean }[] = (await e.api('caja.norte').get(`${V}/tickets`)).body.items;
    expect([t.id, sin.id].map((id) => filas.find((f) => f.id === id)?.requiereFactura)).toEqual([true, false]);
    expect(await pdf(sin.id)).not.toMatch(/Factura|IVA|RFC/);
  });

  it('4. se rechaza sin gastar folio: sin datos, incompletos, otro tipo de persona, sin IVA configurado y en línea', async () => {
    await cobrar(30, 3_480); // que ya haya facturas
    const antes = await foto();
    const rechazo = async (codigo: string, extra: object) => {
      for (const r of [await previa(90, extra), await enviar(90, 10_440, extra)]) expect([r.status, r.body.codigo]).toEqual([422, codigo]);
      expect(await foto()).toEqual(antes);
    };
    await rechazo('DATOS_FISCALES_REQUERIDOS', { titularId: e.ids.titulares.maria });
    await rechazo('DATOS_FISCALES_REQUERIDOS', { titularId: e.ids.titulares.jardines }); // los de la semilla no tienen correo
    expect((await previa(90, { titularId: e.ids.titulares.jardines })).body.campos).toEqual([expect.objectContaining({ campo: 'correo' })]);
    await rechazo('FACTURA_NO_DISPONIBLE', { titularId: e.ids.titulares.luis });
    await x.db.query('UPDATE tarifas SET iva_bp = 0 WHERE privada_id = $1', [e.ids.privadas.norte]);
    try {
      await rechazo('IVA_SIN_CONFIGURAR', {});
      expect((await previa(90)).body.mensaje).toBe('Falta configurar el IVA. Avisa al administrador.');
      expect((await previa(90, { requiereFactura: false })).status).toBe(200);
    } finally {
      await x.db.query('UPDATE tarifas SET iva_bp = 1600 WHERE privada_id = $1', [e.ids.privadas.norte]);
    }
    expect((await previa(90, { metodo: 'en_linea' })).status).toBe(400);
  });

  it('5. corregir el RFC no cambia el ticket impreso; la factura pendiente sí pasa a los nuevos', async () => {
    const t = await cobrar(90, 10_440);
    const antes = await pdf(t.id);
    await datos('super.norte', ana(), { ...ANA, rfc: 'PUAA900101ZZ9', razonSocial: 'Ana Otra' });
    try {
      expect(await pdf(t.id)).toBe(antes);
      const nuevos = { ...ANA, rfc: 'PUAA900101ZZ9', razonSocial: 'Ana Otra' };
      expect((await detalle(t.id)).factura).toMatchObject({ datosFiscales: nuevos, cambiaronDespuesDelCobro: true });
      expect((await facturaDe(t.id)).datosFiscales).toMatchObject(nuevos);
      expect((await cobrar(90, 10_440)).factura).toMatchObject({ datosFiscales: nuevos, cambiaronDespuesDelCobro: false });
    } finally {
      await datos('super.norte', ana(), ANA);
    }
    // Un proveedor lleva su RFC en todos sus tickets: también el que no pidió factura conserva el del día.
    const jardines = e.ids.titulares.jardines;
    const p = await cobrar(30, 3_000, { titularId: jardines, requiereFactura: false });
    const suPdf = await pdf(p.id);
    expect(suPdf).toContain('JDE010101AB1');
    await datos('super.norte', jardines, { ...EMPRESA, rfc: 'JDE010101ZZ9' });
    expect(await pdf(p.id)).toBe(suPdf);
  });

  it('6. con saldo: $540.00 sin factura pasan a $626.40 y se cobran $86.40; al revés sobra $86.40; se devuelve hasta el total con IVA', async () => {
    const sin = await cobrar(540, 54_000, { requiereFactura: false });
    expect((await anular(sin.id, { montoCentavos: 0 })).status).toBe(201);
    const liga = { sustituyeTicketId: sin.id };
    expect((await previa(540, liga)).body).toMatchObject({ totalCentavos: 62_640, saldoAFavorCentavos: 54_000, saldoAplicadoCentavos: 54_000, porCobrarCentavos: 8_640, porDevolverCentavos: 0 });
    const con = await cobrar(540, 62_640, liga);
    expect(con).toMatchObject({ porCobrarCentavos: 8_640, ivaCentavos: 8_640, factura: { estado: 'pendiente' } });
    expect(await facturaDe(con.id)).toMatchObject({ subtotalCentavos: 54_000, ivaCentavos: 8_640, totalCentavos: 62_640 });

    expect((await anular(con.id, { montoCentavos: 62_641, metodo: 'efectivo' })).body).toMatchObject({ codigo: 'DEVOLUCION_EXCEDE', detalles: { maximoCentavos: 62_640 } });
    expect((await anular(con.id, { montoCentavos: 0 })).status).toBe(201);
    const otra = await cobrar(540, 54_000, { requiereFactura: false, sustituyeTicketId: con.id, devolucionMetodo: 'efectivo' });
    expect(otra).toMatchObject({ porCobrarCentavos: 0, porDevolverCentavos: 8_640, factura: null });
    const completa = await cobrar(90, 10_440);
    expect((await anular(completa.id, { montoCentavos: 10_440, metodo: 'efectivo' })).status).toBe(201);
    expect((await detalle(completa.id)).devolucion).toMatchObject({ montoCentavos: 10_440 });
  });

  it('7. anular con la factura pendiente la cancela; ya hecha, queda por cancelar ante el SAT; rechazada no cambia', async () => {
    const [a, b, c] = [await cobrar(30, 3_480), await cobrar(30, 3_480), await cobrar(30, 3_480)];
    const [fa, fb, fc] = [await facturaDe(a.id), await facturaDe(b.id), await facturaDe(c.id)];
    expect((await accion(fb.id, 'hecha', { folioFiscal: FOLIO(1).toLowerCase().replace(/-/g, ''), datosFiscalesId: fb.datosFiscales.id })).body).toMatchObject({ estado: 'hecha', folioFiscal: FOLIO(1), atendidaPor: { nombre: 'super.norte' } });
    expect((await accion(fc.id, 'rechazar', { motivo: 'RFC dado de baja' })).body).toMatchObject({ estado: 'rechazada', motivo: 'RFC dado de baja' });
    for (const t of [a, b, c]) expect((await anular(t.id, { montoCentavos: 0 })).status).toBe(201);
    expect([(await facturaDe(a.id)).estado, (await facturaDe(b.id)).estado, (await facturaDe(c.id)).estado]).toEqual(['cancelada', 'por_cancelar', 'rechazada']);
    expect((await detalle(b.id)).factura).toMatchObject({ estado: 'por_cancelar', folioFiscal: FOLIO(1) });
    const tarde = await accion(fa.id, 'hecha', { folioFiscal: FOLIO(2), datosFiscalesId: fa.datosFiscales.id });
    expect([tarde.status, tarde.body.codigo, tarde.body.detalles]).toEqual([409, 'FACTURA_YA_ATENDIDA', { estado: 'cancelada' }]);
    expect((await accion(fb.id, 'cancelada')).body).toMatchObject({ estado: 'cancelada', folioFiscal: FOLIO(1) });
    expect((await accion(fb.id, 'cancelada')).status).toBe(200); // el reintento
    // A la vez: marcarla hecha y anular el ticket nunca dejan una factura hecha de un ticket anulado.
    for (let i = 0; i < 3; i++) {
      const t = await cobrar(30, 3_480);
      const f = await facturaDe(t.id);
      const [h] = await Promise.all([accion(f.id, 'hecha', { folioFiscal: FOLIO(100 + i), datosFiscalesId: f.datosFiscales.id }), anular(t.id, { montoCentavos: 0 })]);
      expect([h.status, (await facturaDe(t.id)).estado]).toEqual(h.status === 200 ? [200, 'por_cancelar'] : [409, 'cancelada']);
    }
  });

  it('8. la bandeja: abre en lo que falta atender, más antiguas primero; filtros, folio repetido y permisos', async () => {
    const [a, b] = [await cobrar(30, 3_480), await cobrar(30, 3_480)];
    const [fa, fb] = [await facturaDe(a.id), await facturaDe(b.id)];
    const porAtender = await facturas();
    expect(porAtender.items.every((f: { estado: string }) => ['pendiente', 'por_cancelar'].includes(f.estado))).toBe(true);
    const enOrden = (l: { items: { solicitadaEn: string }[] }) => l.items.map((f) => f.solicitadaEn);
    expect(enOrden(porAtender)).toEqual([...enOrden(porAtender)].sort());
    expect([porAtender.porAtender, porAtender.total, porAtender.tamano]).toEqual([porAtender.total, porAtender.total, 25]);
    expect((await e.api('super.norte').get(`${V}/facturas/pendientes`)).body).toEqual({ porAtender: porAtender.total });
    const todas = await facturas('?estado=todas');
    expect(enOrden(todas)).toEqual([...enOrden(todas)].sort().reverse());
    expect(todas.items[0]).toEqual({
      id: fb.id, estado: 'pendiente', solicitadaEn: expect.any(String), ticket: { id: b.id, folio: b.folio, estado: 'vigente', metodo: 'efectivo' }, titular: { id: ana(), nombre: 'Ana Prueba', tipo: 'residente' },
      datosFiscales: { id: expect.any(String), ...ANA, actualizadoEn: expect.any(String) }, subtotalCentavos: 3_000, ivaCentavos: 480, totalCentavos: 3_480, folioFiscal: null, motivo: null, atendidaEn: null, atendidaPor: null,
    });
    expect((await facturas('?estado=todas&mes=2020-01')).items).toEqual([]);
    expect((await facturas(`?estado=todas&mes=${x.hoy.slice(0, 7)}`)).total).toBeGreaterThan(0);

    const corto = await accion(fa.id, 'hecha', { folioFiscal: 'ABC', datosFiscalesId: fa.datosFiscales.id });
    expect([corto.status, corto.body.campos]).toEqual([400, [{ campo: 'folioFiscal', codigo: 'invalido', mensaje: 'El folio fiscal lleva 32 letras y números.' }]]);
    expect((await accion(fa.id, 'hecha', { folioFiscal: FOLIO(50), datosFiscalesId: fa.datosFiscales.id })).status).toBe(200);
    expect((await accion(fa.id, 'hecha', { folioFiscal: FOLIO(50), datosFiscalesId: fa.datosFiscales.id })).status).toBe(200); // el reintento
    const repetido = await accion(fb.id, 'hecha', { folioFiscal: FOLIO(50), datosFiscalesId: fb.datosFiscales.id });
    expect([repetido.status, repetido.body.codigo, repetido.body.mensaje]).toEqual([409, 'FOLIO_FISCAL_REPETIDO', `Ese folio fiscal ya está en el ticket ${a.folio}.`]);
    expect((await accion(fb.id, 'rechazar', { motivo: ' ' })).body.codigo).toBe('MOTIVO_REQUERIDO');
    expect((await accion(fb.id, 'cancelada')).body.codigo).toBe('FACTURA_YA_ATENDIDA');
    expect((await accion(fb.id, 'rechazar', { motivo: 'Pidió otro RFC' })).status).toBe(200);
    expect(await detalle(b.id)).toMatchObject({ estado: 'vigente', totalCentavos: 3_480, factura: { estado: 'rechazada', motivo: 'Pidió otro RFC' } });

    for (const r of [await e.api('caja.norte').get(`${V}/facturas`), await e.api('caja.norte').get(`${V}/facturas/pendientes`), await accion(fa.id, 'cancelada', {}, 'caja.norte'), await e.api('caja.norte').post(`${V}/facturas/exportar`, {})]) expect([r.status, r.body.codigo]).toEqual([403, 'SIN_PERMISO']);
    expect((await accion('00000000-0000-4000-8000-000000000001', 'cancelada')).status).toBe(404);
  });

  it('8b. exporta a Excel lo filtrado, con todos los datos, y deja quién lo hizo', async () => {
    const esperadas = await facturas('?estado=hecha');
    const r = await binario(e.api('super.norte').post(`${V}/facturas/exportar`, { estado: 'hecha' }) as never);
    expect([r.status, r.headers['content-type'], r.headers['content-disposition']]).toEqual([200, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', expect.stringMatching(/^attachment; filename="facturas-[a-z0-9-]+\.xlsx"$/)]);
    const libro = new ExcelJS.Workbook();
    await libro.xlsx.load(r.body);
    const filas = libro.worksheets[0].getSheetValues().slice(1).map((f) => (f as unknown[]).slice(1));
    expect(filas).toHaveLength(esperadas.total + 1);
    expect(filas[0]).toEqual(['Estado', 'Ticket', 'Fecha', 'Persona', 'RFC', 'Nombre o razón social', 'Régimen fiscal', 'Código postal', 'Uso de CFDI', 'Correo', 'Forma de pago', 'Subtotal', 'IVA', 'Total', 'Folio fiscal', 'Motivo', 'Datos actualizados el']);
    expect(filas[1].slice(3, 15)).toEqual(['Ana Prueba', 'PUAA900101AB1', 'Ana Prueba', '605 Sueldos y Salarios e Ingresos Asimilados a Salarios', '27000', 'S01 Sin efectos fiscales', ANA.correo, 'Efectivo', 30, 4.8, 34.8, FOLIO(50)]);
    const quien = (await x.db.query("SELECT usuario_id, despues FROM bitacora WHERE entidad = 'factura' AND accion = 'exportar'")).rows;
    expect(quien).toEqual([{ usuario_id: e.ids.usuarios['super.norte'], despues: { estado: 'hecha', mes: null, facturas: esperadas.total } }]);
  });

  it('el reporte dice cuánto IVA va incluido, sin sumarlo; el corte cuenta el total cobrado', async () => {
    const [r0, c0] = [await x.reporte(x.hoy), await x.corte(x.hoy)];
    const t = await cobrar(90, 10_440);
    const [r1, c1] = [await x.reporte(x.hoy), await x.corte(x.hoy)];
    const d = (r: typeof r0) => r.resultados.dia;
    expect([d(r1).ivaIncluido.centavos - (d(r0).ivaIncluido?.centavos ?? 0), d(r1).granTotal - d(r0).granTotal, c1.efectivoCobradoCentavos - c0.efectivoCobradoCentavos]).toEqual([1_440, 10_440, 10_440]);
    await anular(t.id, { montoCentavos: 0 });
    expect(d(await x.reporte(x.hoy)).ivaIncluido).toEqual(d(r0).ivaIncluido);
  });
});

describe('suspender después de pagar con factura (spec 044)', () => {
  it('lo que se sugiere devolver lleva su IVA: 2 meses de $104.40', async () => {
    const e = await escenarioHttp(['admin.demo', 'caja.norte']);
    try {
      const tagId = e.ids.tags['norte:10000001'];
      const maria = e.ids.titulares.maria;
      expect((await e.api('caja.norte').put(`${V}/titulares/${maria}/datos-fiscales`, ANA)).status).toBe(200);
      const t = await e.api('caja.norte').post(`${V}/tickets`, { titularId: maria, metodo: 'efectivo', requiereFactura: true, totalEsperadoCentavos: 31_320, renglones: [{ tagId, esquema: 'mensual', meses: 3, desde: '2026-12' }] }).set('Idempotency-Key', 'fa-susp');
      expect([t.status, t.body.codigo]).toEqual([201, undefined]);
      const s = (await e.api('admin.demo').get(`${V}/tags/${tagId}/reembolso-sugerido`)).body;
      expect([s.meses, s.desglose.map((d: { porMesCentavos: number }) => d.porMesCentavos)]).toEqual([2, [10_440]]);
    } finally {
      await e.cerrar();
    }
  });
});
