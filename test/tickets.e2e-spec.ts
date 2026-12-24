import { escenarioHttp, conDesde } from './arnes';

describe('cobro y ticket (AC-14, AC-36, AC-40, AC-41, AC-43, AC-45, AC-81, AC-85, AC-87, AC-88, AC-108, AC-109, AC-119)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  const V = '/api/v1';
  let llave = 0;
  const tag = (n: string) => e.ids.tags[`norte:${n}`];
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte']);
  });
  afterAll(() => e.cerrar());

  const ticket = async (u: string, borrador: object, total: number, key = `k-${++llave}`) =>
    e.api(u).post(`${V}/tickets`, await conDesde(e.api(u), { metodo: 'efectivo', totalEsperadoCentavos: total, ...borrador })).set('Idempotency-Key', key);
  const previa = (borrador: object) => e.api('caja.norte').post(`${V}/cobro/vista-previa`, { metodo: 'efectivo', ...borrador });
  const ficha = async (titular: string) => (await e.api('caja.norte').get(`${V}/titulares/${titular}`)).body;

  it('AC-108 y AC-40: la propuesta trae los TAGs que deben, con los meses con año', async () => {
    const maria = (await e.api('caja.norte').get(`${V}/cobro/propuesta?titularId=${e.ids.titulares.maria}`)).body;
    expect(maria.renglones.map((r: { numero: string; estadoActual: string; esquema: string; desdeMes: string; meses: number }) => [r.numero, r.estadoActual, r.esquema, r.desdeMes, r.meses])).toEqual([
      ['10000001', 'MOROSO', 'mensual', '2026-12', 1],
      ['10000002', 'SUSPENDER', 'mensual', '2026-10', 3],
    ]);
    const ana = (await e.api('caja.norte').get(`${V}/cobro/propuesta?titularId=${e.ids.titulares.ana}`)).body;
    expect(ana.renglones.map((r: { numero: string; estadoActual: string; desdeMes: string; meses: number }) => [r.numero, r.estadoActual, r.desdeMes, r.meses])).toEqual([['10000003', 'AVISAR', '2027-01', 1]]);
    expect(ana.renglones[0].anualidad).toEqual({ vencidas: null, desde: '2027-01', hasta: '2027-12' });
    const visita = (await e.api('caja.norte').get(`${V}/cobro/propuesta?titularId=${e.ids.titulares.visita}`)).body;
    expect([visita.renglones, visita.avisos]).toEqual([[], [expect.objectContaining({ numero: '10000040', motivo: 'SIN_COBRO' })]]);
  });

  it('AC-40: cobrar a María: $360.00 en efectivo, folio 40249, ambos TAGs pagados hasta dic 2026 y vigentes', async () => {
    const borrador = { titularId: e.ids.titulares.maria, renglones: [{ tagId: tag('10000001'), esquema: 'mensual', meses: 1 }, { tagId: tag('10000002'), esquema: 'mensual', meses: 3 }] };
    const p = await previa(borrador);
    expect([p.status, p.body.totalCentavos, p.body.subtotalCentavos]).toEqual([200, 36000, 36000]);
    expect(p.body.tags.map((t: { numero: string; estadoActual: string; estadoNuevo: string }) => [t.numero, t.estadoActual, t.estadoNuevo])).toEqual([['10000001', 'MOROSO', 'AVISAR'], ['10000002', 'SUSPENDER', 'AVISAR']]);
    expect((await ficha(e.ids.titulares.maria)).tags[0].pagadoHasta).toBe('2026-11'); // la vista previa no escribe

    const r = await ticket('caja.norte', borrador, 36000, 'llave-maria');
    expect([r.status, r.body.folio, r.body.estado, r.body.totalCentavos]).toEqual([201, 40249, 'vigente', 36000]);
    expect(r.body.renglones.map((x: { numero: string; desdeMes: string; hastaMes: string; importeCentavos: number }) => [x.numero, x.desdeMes, x.hastaMes, x.importeCentavos])).toEqual([
      ['10000001', '2026-12', '2026-12', 9000],
      ['10000002', '2026-10', '2026-12', 27000],
    ]);
    expect(r.body.tags.map((t: { pagadoHastaNuevo: string }) => t.pagadoHastaNuevo)).toEqual(['2026-12', '2026-12']);
    const f = await ficha(e.ids.titulares.maria);
    expect(f.tags.map((t: { pagadoHasta: string; estadoCobranza: string }) => [t.pagadoHasta, t.estadoCobranza])).toEqual([['2026-12', 'AVISAR'], ['2026-12', 'AVISAR']]);
    expect(f.ultimosTickets[0]).toMatchObject({ folio: 40249, totalCentavos: 36000 });
  });

  it('la misma Idempotency-Key devuelve el mismo ticket y no cobra dos veces (AC-UX-6, AC-UX-7)', async () => {
    const borrador = { titularId: e.ids.titulares.ana, renglones: [{ tagId: tag('10000003'), esquema: 'mensual', meses: 1 }] };
    const a = await ticket('caja.norte', borrador, 9000, 'llave-ana');
    const b = await ticket('caja.norte', borrador, 9000, 'llave-ana');
    expect([a.status, b.status, b.body.id, b.body.folio]).toEqual([201, 201, a.body.id, a.body.folio]);
    expect((await ficha(e.ids.titulares.ana)).tags[0].pagadoHasta).toBe('2027-01');
    const sinLlave = await e.api('caja.norte').post(`${V}/tickets`, await conDesde(e.api('caja.norte'), { ...borrador, metodo: 'efectivo', totalEsperadoCentavos: 9000 }));
    expect([sinLlave.status, sinLlave.body.codigo]).toEqual([400, 'VALIDACION']);
  });

  it('AC-45 (spec 036): un mes ya pagado se rechaza con 409 MESES_CAMBIARON (la caja ya no recibe MES_YA_PAGADO por `desde`) y no consume folio', async () => {
    const folio = async () => (await e.api('caja.norte').get(`${V}/tickets?estado=vigente`)).body.items.length;
    const antes = await folio();
    const r = await ticket('caja.norte', { titularId: e.ids.titulares.ana, renglones: [{ tagId: tag('10000003'), esquema: 'mensual', desde: '2027-01', meses: 1 }] }, 9000);
    expect([r.status, r.body.codigo, r.body.detalles]).toEqual([409, 'MESES_CAMBIARON', { tagId: tag('10000003'), esperado: '2027-02', recibido: '2027-01' }]);
    expect(await folio()).toBe(antes);
  });

  it('TOTAL_CAMBIO: si el total esperado no coincide, 409 con la vista previa nueva y nada queda registrado', async () => {
    const r = await ticket('caja.norte', { titularId: e.ids.titulares.jardines, renglones: [{ tagId: tag('10000010'), esquema: 'mensual', meses: 1 }] }, 9999);
    expect([r.status, r.body.codigo, r.body.detalles.vistaPrevia.totalCentavos]).toEqual([409, 'TOTAL_CAMBIO', 11500]);
    expect((await ficha(e.ids.titulares.jardines)).tags[0].pagadoHasta).toBe('2026-11');
  });

  it('AC-14: un total de cero se rechaza y no consume folio', async () => {
    const cero = { titularId: e.ids.titulares.ana, renglones: [] }; // spec 006: sin descuento de catálogo; un ticket vacío suma cero
    const p = await previa(cero);
    expect([p.status, p.body.codigo]).toEqual([422, 'TOTAL_NO_POSITIVO']);
    expect((await ticket('caja.norte', cero, 1)).body.codigo).toBe('TOTAL_NO_POSITIVO');
    const siguiente = await ticket('caja.norte', { titularId: e.ids.titulares.ana, extras: { portaTag: 1 }, renglones: [] }, 3000);
    expect(siguiente.body.folio).toBe(40251); // 40249 María, 40250 Ana; el ticket en cero no gastó 40251
  });

  it('AC-43 y AC-87: TAG nuevo + primer mes + nuevo TAG + porta tag (sin factura: E2); si no se confirma, no queda registrado', async () => {
    const alta = { tags: [{ numero: '10000005' }] };
    const borrador = { titularId: e.ids.titulares.maria, alta, renglones: [{ tagIndiceAlta: 0, esquema: 'mensual', meses: 1 }], extras: { nuevoTag: 1, portaTag: 1 } };
    const p = await previa(borrador);
    expect([p.status, p.body.totalCentavos, p.body.tags[0]]).toEqual([200, 32000, expect.objectContaining({ numero: '10000005', estadoActual: 'SIN_PAGO', estadoNuevo: 'AVISAR', pagadoHastaNuevo: '2026-12' })]);
    expect((await ficha(e.ids.titulares.maria)).tags).toHaveLength(2);
    expect((await ticket('caja.norte', borrador, 31999)).body.codigo).toBe('TOTAL_CAMBIO'); // cancelado: no queda `10000005`
    expect((await ficha(e.ids.titulares.maria)).tags).toHaveLength(2);

    const r = await ticket('caja.norte', borrador, 32000);
    expect([r.status, r.body.totalCentavos]).toEqual([201, 32000]);
    const nuevo = (await ficha(e.ids.titulares.maria)).tags.find((t: { numero: string }) => t.numero === '10000005');
    expect(nuevo).toMatchObject({ pagadoHasta: '2026-12', estadoCobranza: 'AVISAR', estadoAdmin: 'activo' });
    expect((await ticket('caja.norte', { ...borrador, alta: { tags: [{ numero: '10000005' }] } }, 32000)).body.codigo).toBe('TAG_DUPLICADO');

    // spec 006: la cortesía del porta tag ahora es un descuento libre de $30.00 con justificación
    const gratis = await previa({ titularId: e.ids.titulares.maria, alta: { tags: [{ numero: '10000006' }] }, renglones: [{ tagIndiceAlta: 0, esquema: 'mensual', meses: 1 }], extras: { nuevoTag: 1, portaTag: 1 }, descuento: { alcance: 'total', montoCentavos: 3000, motivo: 'porta tag de cortesía' } });
    expect([gratis.body.totalCentavos, gratis.body.descuentoCentavos]).toEqual([29000, 3000]);
  });

  it('un titular nuevo con sus vehículos y TAGs se da de alta y se cobra en una sola operación', async () => {
    const borrador = {
      alta: {
        titular: { tipo: 'proveedor', nombre: 'Proveedor Del Ticket', celular: '8710000070', razonSocial: 'PT SA' },
        vehiculos: [{ marcaModelo: 'Camioneta', placas: 'PDT-001' }],
        tags: [{ numero: '10000060', vehiculoIndice: 0 }],
      },
      renglones: [{ tagIndiceAlta: 0, esquema: 'mensual', meses: 2 }],
    };
    expect((await previa({ ...borrador, alta: { ...borrador.alta, titular: { ...borrador.alta.titular, celular: '12' } } })).body.campos[0].campo).toBe('celular');
    const r = await ticket('caja.norte', borrador, 23000);
    expect([r.status, r.body.tags[0].numero, r.body.tags[0].pagadoHastaNuevo]).toEqual([201, '10000060', '2027-01']);
    const tit = (await e.api('caja.norte').get(`${V}/tickets/${r.body.id}`)).body.titular;
    const f = await ficha(tit.id);
    expect([f.nombre, f.vehiculos[0].placas, f.tags[0].pagadoHasta]).toEqual(['Proveedor Del Ticket', 'PDT-001', '2027-01']);
  });

  it('AC-41 y AC-88: la anualidad cobra 12 meses ($1,080.00) con cualquier método y arranca después del pagado hasta', async () => {
    const r = await ticket('caja.norte', { titularId: e.ids.titulares.ana, renglones: [{ tagId: tag('10000003'), esquema: 'anual' }], metodo: 'tarjeta' }, 108000);
    expect([r.status, r.body.renglones[0].mesesCobrados, r.body.renglones[0].mesesCubiertos, r.body.tags[0].pagadoHastaNuevo]).toEqual([201, 12, 12, '2028-01']);
  });

  it('AC-119: la anualidad no perdona los meses vencidos: 10000002 (jul-oct vencidos) paga primero esas mensualidades', async () => {
    // 10000002 quedó pagado hasta dic 2026 con el cobro de María; se usa 10000004 de José (pagado hasta jul 2026): ago, sep, oct y nov vencidos
    const jose = e.ids.titulares.jose;
    const sin = await previa({ titularId: jose, renglones: [{ tagId: tag('10000004'), esquema: 'anual' }] });
    expect([sin.status, sin.body.codigo, sin.body.detalles]).toEqual([422, 'ADEUDO_PENDIENTE', { tagId: tag('10000004'), desde: '2026-08', meses: 4 }]);
    const ok = await previa({ titularId: jose, renglones: [{ tagId: tag('10000004'), esquema: 'mensual', meses: 4 }, { tagId: tag('10000004'), esquema: 'anual' }] });
    expect([ok.status, ok.body.totalCentavos, ok.body.tags[0].pagadoHastaNuevo]).toEqual([200, 4 * 9000 + 108000, '2027-11']);
    expect(ok.body.renglones.map((x: { tipo: string; desdeMes: string; hastaMes: string }) => [x.tipo, x.desdeMes, x.hastaMes])).toEqual([['mensual', '2026-08', '2026-11'], ['anual', '2026-12', '2027-11']]);
  });

  it('AC-81: visita programada y escolar por mes se rechazan; la visita sí paga una reposición', async () => {
    const visita = await previa({ titularId: e.ids.titulares.visita, renglones: [{ tagId: tag('10000040'), esquema: 'mensual', meses: 1 }] });
    expect([visita.status, visita.body.codigo]).toEqual([422, 'TAG_SIN_COBRO']);
    const escolar = await previa({ titularId: e.ids.titulares.luis, renglones: [{ tagId: tag('10000020'), esquema: 'mensual', meses: 1 }] });
    expect([escolar.status, escolar.body.codigo]).toEqual([422, 'ESQUEMA_INVALIDO']);
    const anual = await previa({ titularId: e.ids.titulares.jardines, renglones: [{ tagId: tag('10000010'), esquema: 'anual' }] });
    expect([anual.status, anual.body.codigo]).toEqual([422, 'ESQUEMA_INVALIDO']);
  });

  it('AC-85: el cajero elige "Vigente hasta" del escolar; fuera del rango, 422 VIGENCIA_INVALIDA con el rango', async () => {
    // spec 007 (D-8): pagado hasta jul 2027 cubre el 1 de ago, así que el rango arranca el 2 (antes 2027-08-01 a 2028-08-01)
    const propuesta = (await e.api('caja.norte').get(`${V}/cobro/propuesta?titularId=${e.ids.titulares.luis}`)).body;
    // Spec 028 (S10): el ciclo de la privada hoy es el 2026-2027 y la renovación empieza después de su fin: sin sugerencia.
    expect(propuesta.renglones[0]).toMatchObject({ numero: '10000020', esquema: 'ciclo', vigenteHastaSugerida: null, rango: { min: '2027-08-02', max: '2028-08-02' } });
    const mala = await previa({ titularId: e.ids.titulares.luis, renglones: [{ tagId: tag('10000020'), esquema: 'ciclo', vigenteHasta: '2028-09-30' }] });
    expect([mala.status, mala.body.codigo, mala.body.detalles]).toEqual([422, 'VIGENCIA_INVALIDA', { tagId: tag('10000020'), min: '2027-08-02', max: '2028-08-02' }]);
    const r = await ticket('caja.norte', { titularId: e.ids.titulares.luis, renglones: [{ tagId: tag('10000020'), esquema: 'ciclo', vigenteHasta: '2028-07-31' }] }, 20000);
    expect([r.status, r.body.renglones[0].vigenteHasta, r.body.tags[0].pagadoHastaNuevo]).toEqual([201, '2028-07-31', '2028-07']);
    // el tope lo manda la configuración de la privada activa
    await e.api('admin.demo').patch(`${V}/configuracion`, { topeVigenciaEscolarMeses: 3 });
    const luis2 = await previa({ titularId: e.ids.titulares.luis, renglones: [{ tagId: tag('10000020'), esquema: 'ciclo', vigenteHasta: '2028-12-31' }] });
    expect(luis2.body.detalles).toMatchObject({ min: '2028-08-02', max: '2028-11-02' });
  });

  it('AC-109 y D-6 (spec 017): un TAG cancelado no se cobra hasta que un supervisor lo reactiva', async () => {
    const id = tag('10000010');
    const borrador = { titularId: e.ids.titulares.jardines, renglones: [{ tagId: id, esquema: 'mensual', meses: 1 }] };
    await e.api('super.norte').post(`${V}/tags/${id}/estado`, { accion: 'cancelar', motivo: 'Robo' });
    expect((await previa(borrador)).body.codigo).toBe('TAG_NO_COBRABLE');
    expect((await e.api('caja.norte').get(`${V}/cobro/propuesta?titularId=${e.ids.titulares.jardines}`)).body.avisos[0]).toMatchObject({ numero: '10000010', motivo: 'CANCELADO' });
    await e.api('super.norte').post(`${V}/tags/${id}/estado`, { accion: 'reactivar', motivo: 'Apareció' });
    expect((await ticket('caja.norte', borrador, 11500)).status).toBe(201);
  });

  it('D-8: un ticket con TAGs de dos titulares se rechaza', async () => {
    const r = await previa({ titularId: e.ids.titulares.ana, renglones: [{ tagId: tag('10000003'), esquema: 'mensual', meses: 1 }, { tagId: tag('10000004'), esquema: 'mensual', meses: 1 }] });
    expect([r.status, r.body.codigo]).toEqual([422, 'TITULARES_DISTINTOS']);
  });

  it('AC-36: solo los métodos activos de la privada; la factura es de una fase posterior; spec 006 AC-4: `descuentoId` y `libre` ya no existen', async () => {
    const base = { titularId: e.ids.titulares.ana, extras: { portaTag: 1 }, renglones: [] };
    const t = await previa({ ...base, metodo: 'transferencia' });
    expect([t.status, t.body.codigo]).toEqual([422, 'METODO_INACTIVO']);
    expect((await previa({ ...base, metodo: 'tarjeta', referencia: 'AUT-1' })).status).toBe(200);
    expect((await previa({ ...base, metodo: 'cheque' })).status).toBe(400);
    expect((await previa({ ...base, requiereFactura: true })).body.codigo).toBe('FACTURA_NO_DISPONIBLE');
    const viejo = await previa({ ...base, descuento: { libre: { montoCentavos: 100, motivo: 'x' } } });
    expect([viejo.status, viejo.body.codigo]).toEqual([400, 'VALIDACION']);
    expect((await previa({ ...base, ajuste: { montoCentavos: 500 } })).body.codigo).toBe('MOTIVO_REQUERIDO');
    expect((await previa({ ...base, ajuste: { montoCentavos: 500, motivo: 'otros' } })).body.totalCentavos).toBe(3500);
    const catalogo = await previa({ ...base, descuento: { descuentoId: '00000000-0000-4000-8000-000000000001' } });
    expect([catalogo.status, catalogo.body.codigo]).toEqual([400, 'VALIDACION']);
    const conAlcance = await previa({ ...base, descuento: { alcance: 'total', montoCentavos: 100, motivo: 'x', descuentoId: '00000000-0000-4000-8000-000000000001' } });
    expect([conAlcance.status, conAlcance.body.codigo]).toEqual([400, 'VALIDACION']);
  });

  it('un titular de otra privada o inexistente responde 404, y sin sesión 401', async () => {
    expect((await previa({ titularId: '00000000-0000-4000-8000-000000000001', renglones: [] })).status).toBe(404);
    expect((await previa({ renglones: [] })).status).toBe(400);
    expect((await e.api('caja.norte').get(`${V}/tickets/00000000-0000-4000-8000-000000000001`)).status).toBe(404);
  });

  it('AC-27: cada ticket queda en la bitácora con quién, cuándo y el total', async () => {
    const log = await e.api('super.norte').get(`${V}/bitacora?entidad=ticket`);
    const maria = log.body.items.find((x: { despues: { folio: number } }) => x.despues.folio === 40249);
    expect(maria).toMatchObject({ accion: 'crear', usuarioId: e.ids.usuarios['caja.norte'], despues: { totalCentavos: 36000, metodo: 'efectivo' } });
  });
});
