import { ErrorNegocio } from './errores';
import { decidirReembolso, motivoRetenido, pagadoPorMes, partirSugerido, repartirEnLinea, sugerirReembolso, type CargoEnLinea, type RenglonReembolsable, type TicketReembolsable } from './reembolso';

const falla = (f: () => unknown): ErrorNegocio => {
  try {
    f();
  } catch (e) {
    if (e instanceof ErrorNegocio) return e;
    throw e;
  }
  throw new Error('no falló');
};

const renglon = (r: Partial<RenglonReembolsable> & Pick<RenglonReembolsable, 'desdeMes' | 'hastaMes' | 'mesesCubiertos' | 'importeCentavos'>): RenglonReembolsable => ({
  tipo: 'mensual', tagId: 'tag1', unidadId: null, ...r,
});
const ticket = (t: Partial<TicketReembolsable> & Pick<TicketReembolsable, 'id' | 'renglones'>): TicketReembolsable => ({
  folio: null, en: '2026-10-15T17:00:00.000Z', ajusteCentavos: 0, descuentoCentavos: 0, descuento: null, ivaBp: 1600, ivaCentavos: 0, metodo: 'efectivo', ...t,
});
/** Un sugerido solo de caja (sin parte en línea). */
const caja = (centavos: number) => ({ centavos, cajaCentavos: centavos, enLineaCentavos: 0 });

describe('reembolso sugerido (spec 019, T-0 complementario, AC-1)', () => {
  // El caso de la maqueta: pagado hasta abr 2027, H = dic 2026 ⇒ ene–abr 2027 (4 meses) a $300.00: ticket 1301 (oct) cubre hasta mar y el 1342 (dic) abr.
  const t1301 = ticket({ id: 'k1301', folio: 1301, en: '2026-10-15T17:00:00.000Z', renglones: [renglon({ desdeMes: '2026-11', hastaMes: '2027-03', mesesCubiertos: 5, importeCentavos: 150_000 })] });
  const t1342 = ticket({ id: 'k1342', folio: 1342, en: '2026-12-14T23:43:00.000Z', renglones: [renglon({ desdeMes: '2027-04-01', hastaMes: '2027-04-01', mesesCubiertos: 1, importeCentavos: 30_000 })] });

  it('meses no usados (H, P]: el mes en curso cuenta como usado; desglose por ticket y renglón, sugerido = Σ', () => {
    const s = sugerirReembolso({ tagId: 'tag1' }, '2027-04-01', '2026-12', [t1342, t1301]);
    expect(s).toEqual({
      desde: '2027-01', hasta: '2027-04', meses: 4, mesesSinTicket: 0, centavos: 120_000, ticketIds: ['k1301', 'k1342'],
      desglose: [
        { ticketId: 'k1301', folio: 1301, en: t1301.en, tipo: 'mensual', desde: '2027-01', hasta: '2027-03', meses: 3, porMesCentavos: 30_000, subtotalCentavos: 90_000 },
        { ticketId: 'k1342', folio: 1342, en: t1342.en, tipo: 'mensual', desde: '2027-04', hasta: '2027-04', meses: 1, porMesCentavos: 30_000, subtotalCentavos: 30_000 },
      ],
    });
  });

  it('sin meses no usados: P = H, P < H o sin pagado hasta ⇒ 0 y desglose vacío', () => {
    for (const p of ['2026-12', '2026-11', null]) {
      expect(sugerirReembolso({ tagId: 'tag1' }, p, '2026-12', [t1301])).toEqual({ desde: null, hasta: null, meses: 0, mesesSinTicket: 0, centavos: 0, desglose: [], ticketIds: [] });
    }
  });

  it('P3: meses sin ticket (importados) valen 0; los que sí tienen renglón se suman', () => {
    expect(sugerirReembolso({ tagId: 'tag1' }, '2027-02', '2026-12', [])).toMatchObject({ desde: '2027-01', hasta: '2027-02', meses: 2, mesesSinTicket: 2, centavos: 0, desglose: [], ticketIds: [] });
    const s = sugerirReembolso({ tagId: 'tag1' }, '2027-06', '2026-12', [t1342, t1301]);
    expect([s.meses, s.mesesSinTicket, s.centavos]).toEqual([6, 2, 120_000]);
  });

  it('solo cuenta los renglones del objetivo: otro TAG del mismo ticket, o la cuota de una casa, no', () => {
    const mixto = ticket({
      id: 'k', renglones: [
        renglon({ tagId: 'otro', desdeMes: '2027-01', hastaMes: '2027-01', mesesCubiertos: 1, importeCentavos: 99_900 }),
        renglon({ tipo: 'cuota_unidad', tagId: null, unidadId: 'u1', desdeMes: '2027-01', hastaMes: '2027-02', mesesCubiertos: 2, importeCentavos: 50_000 }),
      ],
    });
    expect(sugerirReembolso({ tagId: 'tag1' }, '2027-01', '2026-12', [mixto]).centavos).toBe(0);
    // La casa: solo su cuota (25,000 por mes), no los renglones por TAG.
    expect(sugerirReembolso({ unidadId: 'u1' }, '2027-02', '2026-12', [mixto])).toMatchObject({ centavos: 50_000, desglose: [{ tipo: 'cuota_unidad', meses: 2, porMesCentavos: 25_000 }] });
    expect(sugerirReembolso({ unidadId: 'u2' }, '2027-02', '2026-12', [mixto]).centavos).toBe(0);
  });

  it('si dos tickets vigentes cubren el mismo mes, cuenta el más reciente (y con el mismo instante, el de folio mayor)', () => {
    const viejo = ticket({ id: 'viejo', folio: 1, en: '2026-01-01T00:00:00.000Z', renglones: [renglon({ desdeMes: '2027-01', hastaMes: '2027-12', mesesCubiertos: 12, importeCentavos: 120_000 })] });
    const nuevo = ticket({ id: 'nuevo', folio: 2, en: '2026-12-01T00:00:00.000Z', renglones: [renglon({ desdeMes: '2027-01', hastaMes: '2027-01', mesesCubiertos: 1, importeCentavos: 9_000 })] });
    const s = sugerirReembolso({ tagId: 'tag1' }, '2027-02', '2026-12', [viejo, nuevo]);
    expect(s.desglose.map((x) => [x.ticketId, x.desde, x.porMesCentavos])).toEqual([['nuevo', '2027-01', 9_000], ['viejo', '2027-02', 10_000]]);
    const gemelo = { ...nuevo, id: 'gemelo', folio: 3, en: viejo.en, renglones: [renglon({ desdeMes: '2027-01', hastaMes: '2027-12', mesesCubiertos: 12, importeCentavos: 240_000 })] };
    expect(sugerirReembolso({ tagId: 'tag1' }, '2027-01', '2026-12', [viejo, gemelo]).desglose[0].ticketId).toBe('gemelo');
    expect(sugerirReembolso({ tagId: 'tag1' }, '2027-01', '2026-12', [gemelo, viejo]).desglose[0].ticketId).toBe('gemelo');
  });

  it('renglones con meses cubiertos inválidos no cuentan como pagados (datos viejos)', () => {
    const roto = ticket({ id: 'r', renglones: [renglon({ desdeMes: '2027-01', hastaMes: '2027-01', mesesCubiertos: 0, importeCentavos: 1 })] });
    expect(sugerirReembolso({ tagId: 'tag1' }, '2027-01', '2026-12', [roto])).toMatchObject({ mesesSinTicket: 1, centavos: 0 });
  });
});

describe('lo pagado por mes de un renglón (TODO del T-0: anual con bonificación y ciclo)', () => {
  it('anual con bonificación: 12 meses cubiertos y 11 cobrados ⇒ importe / 12 (el mes bonificado se reparte), hacia abajo', () => {
    const r = renglon({ tipo: 'anual', desdeMes: '2027-01', hastaMes: '2027-12', mesesCubiertos: 12, importeCentavos: 9_000 * 11 });
    expect(pagadoPorMes(ticket({ id: 'a', renglones: [r] }), r)).toBe(8_250);
    // Con IVA (16 %): 99,000 × 1.16 / 12 = 9,570
    expect(pagadoPorMes(ticket({ id: 'a', ivaCentavos: 15_840, renglones: [r] }), r)).toBe(9_570);
  });

  it('anual que arrastra mensualidades vencidas en el mismo ticket: cada renglón con su precio', () => {
    const vencidos = renglon({ desdeMes: '2026-11', hastaMes: '2026-11', mesesCubiertos: 1, importeCentavos: 9_000 });
    const anual = renglon({ tipo: 'anual', desdeMes: '2026-12', hastaMes: '2027-11', mesesCubiertos: 12, importeCentavos: 99_000 });
    const s = sugerirReembolso({ tagId: 'tag1' }, '2027-11', '2026-11', [ticket({ id: 'k', renglones: [vencidos, anual] })]);
    expect(s.desglose.map((x) => [x.tipo, x.desde, x.hasta, x.porMesCentavos])).toEqual([['anual', '2026-12', '2027-11', 8_250]]);
    expect(s.centavos).toBe(99_000);
  });

  it('ciclo: precio fijo entre los meses de su rango (cobrados = 1)', () => {
    const r = renglon({ tipo: 'ciclo', desdeMes: '2026-09', hastaMes: '2027-06', mesesCubiertos: 10, importeCentavos: 200_001 });
    expect(pagadoPorMes(ticket({ id: 'c', renglones: [r] }), r)).toBe(20_000);
  });

  it('descuento por TAG: se reparte entre los renglones de ese TAG en proporción a su importe; los de otro TAG no cambian', () => {
    const a = renglon({ desdeMes: '2027-01', hastaMes: '2027-02', mesesCubiertos: 2, importeCentavos: 20_000 });
    const otro = renglon({ tagId: 'tag2', desdeMes: '2027-01', hastaMes: '2027-01', mesesCubiertos: 1, importeCentavos: 10_000 });
    const t = ticket({ id: 'd', descuentoCentavos: 5_000, descuento: { alcance: 'tags', tags: [{ tagId: 'tag1', centavos: 5_000 }] }, renglones: [a, otro] });
    expect(pagadoPorMes(t, a)).toBe(7_500);
    expect(pagadoPorMes(t, otro)).toBe(10_000);
    // El descuento de un TAG sin renglones (no debería pasar) no divide entre cero.
    const huerfano = renglon({ tagId: 'tag9', desdeMes: '2027-01', hastaMes: '2027-01', mesesCubiertos: 1, importeCentavos: 0 });
    expect(pagadoPorMes(ticket({ id: 'h', descuento: { alcance: 'tags', tags: [{ tagId: 'tag9', centavos: 1 }] }, renglones: [huerfano] }), huerfano)).toBe(0);
  });

  it('descuento del total: se reparte entre las mensualidades y el ajuste; con IVA encima', () => {
    const a = renglon({ desdeMes: '2027-01', hastaMes: '2027-03', mesesCubiertos: 3, importeCentavos: 30_000 });
    const b = renglon({ tagId: 'tag2', desdeMes: '2027-01', hastaMes: '2027-01', mesesCubiertos: 1, importeCentavos: 10_000 });
    // base = 40,000 + 10,000 de ajuste; descuento 10,000 ⇒ queda 4/5: 30,000 × 0.8 / 3 = 8,000; con IVA 9,280.
    const t = ticket({ id: 't', ajusteCentavos: 10_000, descuentoCentavos: 10_000, descuento: { alcance: 'total' }, renglones: [a, b] });
    expect(pagadoPorMes(t, a)).toBe(8_000);
    expect(pagadoPorMes({ ...t, ivaCentavos: 1 }, a)).toBe(9_280);
    // Un descuento sin detalle (de antes de la 006) cuenta como del total.
    expect(pagadoPorMes({ ...t, descuento: null }, a)).toBe(8_000);
    // Redondeo hacia abajo: 10,000 × 2/3 = 6,666.67 ⇒ 6,666
    const c = renglon({ desdeMes: '2027-01', hastaMes: '2027-01', mesesCubiertos: 1, importeCentavos: 10_000 });
    expect(pagadoPorMes(ticket({ id: 'r', descuentoCentavos: 10_000, descuento: { alcance: 'total' }, renglones: [c, { ...c, tagId: 'x', importeCentavos: 20_000 }] }), c)).toBe(6_666);
    // Sin base (no debería pasar) no divide entre cero.
    const cero = renglon({ desdeMes: '2027-01', hastaMes: '2027-01', mesesCubiertos: 1, importeCentavos: 0 });
    expect(pagadoPorMes(ticket({ id: 'z', descuentoCentavos: 1, renglones: [cero] }), cero)).toBe(0);
  });

  it('el desglose separa los meses de un mismo ticket con distinto precio por mes', () => {
    const a = renglon({ desdeMes: '2027-01', hastaMes: '2027-01', mesesCubiertos: 1, importeCentavos: 9_000 });
    const b = renglon({ tipo: 'anual', desdeMes: '2027-02', hastaMes: '2028-01', mesesCubiertos: 12, importeCentavos: 99_000 });
    const s = sugerirReembolso({ tagId: 'tag1' }, '2027-03', '2026-12', [ticket({ id: 'k', renglones: [a, b] })]);
    expect(s.desglose.map((x) => [x.tipo, x.meses, x.subtotalCentavos])).toEqual([['mensual', 1, 9_000], ['anual', 2, 16_500]]);
    expect(s.ticketIds).toEqual(['k']);
  });

  it('datos derivados inválidos son error de programación (RangeError)', () => {
    const r = renglon({ desdeMes: '2027-01', hastaMes: '2027-01', mesesCubiertos: 1, importeCentavos: -1 });
    expect(() => pagadoPorMes(ticket({ id: 'x', renglones: [r] }), r)).toThrow(RangeError);
    const r2 = { ...r, importeCentavos: 1, mesesCubiertos: 1.5 };
    expect(() => pagadoPorMes(ticket({ id: 'x', renglones: [r2] }), r2)).toThrow(RangeError);
  });
});

describe('decisión de quien aprueba (REEMBOLSO_REQUERIDO, SUGERIDO_CAMBIO, REEMBOLSO_EXCEDE)', () => {
  it('sin decisión: con sugerido 0 se aprueba sin reembolso; con sugerido > 0 es 422 REEMBOLSO_REQUERIDO', () => {
    expect(decidirReembolso(caja(0), undefined)).toBeNull();
    expect(decidirReembolso(caja(0), null)).toBeNull();
    const e = falla(() => decidirReembolso(caja(120_000), undefined));
    expect([e.codigo, e.detalles]).toEqual(['REEMBOLSO_REQUERIDO', { sugeridoCentavos: 120_000, cajaCentavos: 120_000, enLineaCentavos: 0 }]);
  });

  it('monto 0 = negar el reembolso (sin método); monto ≤ sugerido con método', () => {
    expect(decidirReembolso(caja(120_000), { montoCentavos: 0, sugeridoCentavos: 120_000 })).toBeNull();
    expect(decidirReembolso(caja(120_000), { montoCentavos: 120_000, metodo: 'efectivo', sugeridoCentavos: 120_000 })).toEqual({ caja: { montoCentavos: 120_000, metodo: 'efectivo' }, enLineaCentavos: 0 });
    expect(decidirReembolso(caja(120_000), { montoCentavos: 50_000, metodo: 'transferencia', sugeridoCentavos: 120_000 })).toEqual({ caja: { montoCentavos: 50_000, metodo: 'transferencia' }, enLineaCentavos: 0 });
  });

  it('el sugerido cambió: 409 SUGERIDO_CAMBIO (antes que el tope); más que el sugerido: REEMBOLSO_EXCEDE', () => {
    const cambio = falla(() => decidirReembolso(caja(90_000), { montoCentavos: 120_000, metodo: 'efectivo', sugeridoCentavos: 120_000 }));
    expect([cambio.codigo, cambio.detalles]).toEqual(['SUGERIDO_CAMBIO', { sugeridoCentavos: 90_000, declaradoCentavos: 120_000 }]);
    const excede = falla(() => decidirReembolso(caja(120_000), { montoCentavos: 120_001, metodo: 'efectivo', sugeridoCentavos: 120_000 }));
    expect([excede.codigo, excede.detalles]).toEqual(['REEMBOLSO_EXCEDE', { maximoCentavos: 120_000 }]);
    // Con sugerido 0 cualquier monto > 0 excede.
    expect(falla(() => decidirReembolso(caja(0), { montoCentavos: 1, metodo: 'efectivo', sugeridoCentavos: 0 })).codigo).toBe('REEMBOLSO_EXCEDE');
  });

  it('monto > 0 sin método válido: METODO_REQUERIDO; montos no enteros o negativos: MONTO_INVALIDO', () => {
    expect(falla(() => decidirReembolso(caja(100), { montoCentavos: 100, sugeridoCentavos: 100 })).codigo).toBe('METODO_REQUERIDO');
    expect(falla(() => decidirReembolso(caja(100), { montoCentavos: 100, metodo: 'tarjeta' as never, sugeridoCentavos: 100 })).codigo).toBe('METODO_REQUERIDO');
    expect(falla(() => decidirReembolso(caja(100), { montoCentavos: -1, sugeridoCentavos: 100 })).codigo).toBe('MONTO_INVALIDO');
    expect(falla(() => decidirReembolso(caja(100), { montoCentavos: 1.5, sugeridoCentavos: 100 })).codigo).toBe('MONTO_INVALIDO');
    expect(falla(() => decidirReembolso(caja(100), { montoCentavos: 1, sugeridoCentavos: -1 })).codigo).toBe('MONTO_INVALIDO');
  });
});

describe('devoluciones en línea: sugerido partido, tope por cargo y reparto LIFO (T-0 019)', () => {
  // TAG con P = may 2027 y H = dic 2026 ⇒ ene–may 2027. Ene–feb pagados en línea (pago A, ticket kA), mar en efectivo (kE) y abr–may en
  // línea (pago B, ticket kB), todo a $90.00.
  const kA = ticket({ id: 'kA', folio: 1, en: '2026-10-01T10:00:00.000Z', metodo: 'en_linea', renglones: [renglon({ desdeMes: '2027-01', hastaMes: '2027-02', mesesCubiertos: 2, importeCentavos: 18_000 })] });
  const kE = ticket({ id: 'kE', folio: 2, en: '2026-10-02T10:00:00.000Z', metodo: 'efectivo', renglones: [renglon({ desdeMes: '2027-03', hastaMes: '2027-03', mesesCubiertos: 1, importeCentavos: 9_000 })] });
  const kB = ticket({ id: 'kB', folio: 3, en: '2026-10-03T10:00:00.000Z', metodo: 'en_linea', renglones: [renglon({ desdeMes: '2027-04', hastaMes: '2027-05', mesesCubiertos: 2, importeCentavos: 18_000 })] });
  const tickets = [kA, kE, kB];
  const cargo = (c: Partial<CargoEnLinea> & Pick<CargoEnLinea, 'ticketId' | 'pagoId'>): CargoEnLinea => ({ totalCentavos: 18_000, devueltoCentavos: 0, retenido: false, ...c });
  const pA = cargo({ ticketId: 'kA', pagoId: 'pA' });
  const pB = cargo({ ticketId: 'kB', pagoId: 'pB' });
  const base = () => sugerirReembolso({ tagId: 'tag1' }, '2027-05', '2026-12', tickets);

  it('parte el sugerido: caja (efectivo) y en línea; centavos = caja + en línea; el desglose lleva método y retenido', () => {
    const p = partirSugerido(base(), tickets, [pA, pB]);
    expect([p.centavos, p.cajaCentavos, p.enLineaCentavos, p.ticketIdsCaja]).toEqual([45_000, 9_000, 36_000, ['kE']]);
    expect(p.desglose.map((d) => [d.ticketId, d.metodo, d.retenido, d.subtotalCentavos])).toEqual([['kA', 'en_linea', false, 18_000], ['kE', 'efectivo', false, 9_000], ['kB', 'en_linea', false, 18_000]]);
    expect(p.porCargo).toEqual([{ pagoId: 'pA', ticketId: 'kA', sugeridoCentavos: 18_000 }, { pagoId: 'pB', ticketId: 'kB', sugeridoCentavos: 18_000 }]);
  });

  it('tope por cargo: min(desglose, total del pago − lo ya devuelto); nunca negativo (mutante: quitar el tope)', () => {
    const p = partirSugerido(base(), tickets, [cargo({ ticketId: 'kA', pagoId: 'pA', devueltoCentavos: 12_000 }), cargo({ ticketId: 'kB', pagoId: 'pB', totalCentavos: 10_000, devueltoCentavos: 20_000 })]);
    expect([p.enLineaCentavos, p.centavos, p.porCargo]).toEqual([6_000, 15_000, [{ pagoId: 'pA', ticketId: 'kA', sugeridoCentavos: 6_000 }]]);
  });

  it('Q3/Q4: un cargo retenido (o sin pago) vale 0 y se marca en el desglose; la caja no cambia', () => {
    const p = partirSugerido(base(), tickets, [cargo({ ticketId: 'kA', pagoId: 'pA', retenido: true })]);
    expect([p.cajaCentavos, p.enLineaCentavos, p.centavos]).toEqual([9_000, 0, 9_000]);
    expect(p.desglose.map((d) => [d.ticketId, d.retenido])).toEqual([['kA', true], ['kE', false], ['kB', true]]);
    expect(() => partirSugerido(base(), [kA, kE], [])).toThrow(RangeError);
  });

  it('motivoRetenido(banderas): prioridad contracargo > reembolsado_fuera > devolucion_retenida > pago_no_aplicado; aplicado sin nada, null', () => {
    const f = (contracargo: boolean, fuera: boolean, retenida: boolean, estado = 'aplicado') => ({ contracargo, fuera, retenida, estado });
    const casos: [ReturnType<typeof f>, ReturnType<typeof motivoRetenido>][] = [
      [f(false, false, false), null],
      [f(true, false, false), 'contracargo'],
      [f(false, true, false), 'reembolsado_fuera'],
      [f(false, false, true), 'devolucion_retenida'],
      [f(false, false, false, 'por_reembolsar'), 'pago_no_aplicado'],
      [f(false, false, false, 'reembolsado'), 'pago_no_aplicado'],
      [f(true, true, false), 'contracargo'],
      [f(true, false, true), 'contracargo'],
      [f(true, true, true, 'reembolsado'), 'contracargo'],
      [f(false, true, true), 'reembolsado_fuera'],
      [f(false, true, false, 'por_reembolsar'), 'reembolsado_fuera'],
      [f(false, false, true, 'por_reembolsar'), 'devolucion_retenida'],
    ];
    for (const [banderas, esperado] of casos) expect([banderas, motivoRetenido(banderas)]).toEqual([banderas, esperado]);
  });

  it('motivoRetenido: el del cargo; sin cargo o sin motivo, pago_no_aplicado; nulo si no está retenido (y en caja)', () => {
    const p = partirSugerido(base(), tickets, [cargo({ ticketId: 'kA', pagoId: 'pA', retenido: true, motivoRetenido: 'contracargo' })]);
    expect(p.desglose.map((d) => [d.ticketId, d.retenido, d.motivoRetenido])).toEqual([['kA', true, 'contracargo'], ['kE', false, null], ['kB', true, 'pago_no_aplicado']]);
    const q = partirSugerido(base(), tickets, [cargo({ ticketId: 'kA', pagoId: 'pA', retenido: true }), pB]);
    expect(q.desglose.map((d) => d.motivoRetenido)).toEqual(['pago_no_aplicado', null, null]);
  });

  it('reparto LIFO por mes: primero el último mes (pago B), luego hacia atrás; cada cargo hasta su tope', () => {
    const p = partirSugerido(base(), tickets, [pA, pB]);
    expect(repartirEnLinea(p, 36_000).map((d) => [d.pagoId, d.montoCentavos, d.sugeridoCentavos])).toEqual([['pA', 18_000, 18_000], ['pB', 18_000, 18_000]]);
    expect(repartirEnLinea(p, 20_000).map((d) => [d.pagoId, d.montoCentavos])).toEqual([['pA', 2_000], ['pB', 18_000]]);
    expect(repartirEnLinea(p, 5_000).map((d) => [d.pagoId, d.montoCentavos])).toEqual([['pB', 5_000]]);
    expect(repartirEnLinea(p, 0)).toEqual([]);
    expect(() => repartirEnLinea(p, 36_001)).toThrow(RangeError);
    const topado = partirSugerido(base(), tickets, [pA, cargo({ ticketId: 'kB', pagoId: 'pB', devueltoCentavos: 13_000 })]);
    expect(repartirEnLinea(topado, 10_000).map((d) => [d.pagoId, d.montoCentavos])).toEqual([['pA', 5_000], ['pB', 5_000]]);
  });

  describe('un cargo con meses partidos por otro ticket (review #96: T2 y L3)', () => {
    // kL (pago L, $450.00) cubre ene–may 2027; kM (más nuevo, pago M) cubre solo abr ⇒ desglose kL ene–mar, kM abr, kL may.
    const kL = ticket({ id: 'kL', folio: 10, en: '2026-10-01T10:00:00.000Z', metodo: 'en_linea', renglones: [renglon({ desdeMes: '2027-01', hastaMes: '2027-05', mesesCubiertos: 5, importeCentavos: 45_000 })] });
    const kM = ticket({ id: 'kM', folio: 11, en: '2026-10-05T10:00:00.000Z', metodo: 'en_linea', renglones: [renglon({ desdeMes: '2027-04', hastaMes: '2027-04', mesesCubiertos: 1, importeCentavos: 9_000 })] });
    const partido = () => partirSugerido(sugerirReembolso({ tagId: 'tag1' }, '2027-05', '2026-12', [kL, kM]), [kL, kM], [
      cargo({ ticketId: 'kL', pagoId: 'pL', totalCentavos: 45_000 }), cargo({ ticketId: 'kM', pagoId: 'pM', totalCentavos: 9_000 }),
    ]);

    it('T2: el tope es min(desglose del ticket, total − devuelto): con el pago mayor que sus meses no usados, manda el desglose', () => {
      const p = partido();
      expect(p.desglose.map((d) => [d.ticketId, d.desde, d.hasta])).toEqual([['kL', '2027-01', '2027-03'], ['kM', '2027-04', '2027-04'], ['kL', '2027-05', '2027-05']]);
      expect([p.enLineaCentavos, p.porCargo]).toEqual([45_000, [{ pagoId: 'pL', ticketId: 'kL', sugeridoCentavos: 36_000 }, { pagoId: 'pM', ticketId: 'kM', sugeridoCentavos: 9_000 }]]);
    });

    it('L3: LIFO por renglón, no por cargo: may (kL), luego abr (kM), y cada renglón hasta su subtotal', () => {
      expect(repartirEnLinea(partido(), 15_000).map((d) => [d.pagoId, d.montoCentavos])).toEqual([['pL', 9_000], ['pM', 6_000]]);
      expect(repartirEnLinea(partido(), 9_000).map((d) => [d.pagoId, d.montoCentavos])).toEqual([['pL', 9_000]]);
      expect(repartirEnLinea(partido(), 20_000).map((d) => [d.pagoId, d.montoCentavos])).toEqual([['pL', 11_000], ['pM', 9_000]]);
    });
  });

  it('R6 (review #96): sugerido solo en línea sin decisión ⇒ REEMBOLSO_REQUERIDO con las partes; sin la parte en línea, también', () => {
    const partes = { centavos: 9_000, cajaCentavos: 0, enLineaCentavos: 9_000 };
    for (const d of [null, undefined]) {
      const e = falla(() => decidirReembolso(partes, d));
      expect([e.codigo, e.detalles]).toEqual(['REEMBOLSO_REQUERIDO', { sugeridoCentavos: 9_000, cajaCentavos: 0, enLineaCentavos: 9_000 }]);
    }
    expect(falla(() => decidirReembolso(partes, { montoCentavos: 0, sugeridoCentavos: 9_000 })).codigo).toBe('REEMBOLSO_REQUERIDO');
    expect(decidirReembolso(partes, { montoCentavos: 0, sugeridoCentavos: 9_000, enLineaCentavos: 9_000 })).toEqual({ caja: null, enLineaCentavos: 9_000 });
  });

  it('la decisión: parte en línea obligatoria si hay; topes por parte; solo en línea no pide método', () => {
    const partes = { centavos: 45_000, cajaCentavos: 9_000, enLineaCentavos: 36_000 };
    const requerido = falla(() => decidirReembolso(partes, { montoCentavos: 9_000, metodo: 'efectivo', sugeridoCentavos: 45_000 }));
    expect([requerido.codigo, requerido.detalles]).toEqual(['REEMBOLSO_REQUERIDO', { sugeridoCentavos: 45_000, cajaCentavos: 9_000, enLineaCentavos: 36_000 }]);
    const excede = falla(() => decidirReembolso(partes, { montoCentavos: 0, sugeridoCentavos: 45_000, enLineaCentavos: 36_001 }));
    expect([excede.codigo, excede.detalles]).toEqual(['REEMBOLSO_EXCEDE', { parte: 'en_linea', maximoCentavos: 36_000 }]);
    const cajaExcede = falla(() => decidirReembolso(partes, { montoCentavos: 9_001, metodo: 'efectivo', sugeridoCentavos: 45_000, enLineaCentavos: 0 }));
    expect([cajaExcede.codigo, cajaExcede.detalles]).toEqual(['REEMBOLSO_EXCEDE', { maximoCentavos: 9_000 }]);
    expect(decidirReembolso(partes, { montoCentavos: 0, sugeridoCentavos: 45_000, enLineaCentavos: 20_000 })).toEqual({ caja: null, enLineaCentavos: 20_000 });
    expect(decidirReembolso(partes, { montoCentavos: 9_000, metodo: 'transferencia', sugeridoCentavos: 45_000, enLineaCentavos: 36_000 })).toEqual({ caja: { montoCentavos: 9_000, metodo: 'transferencia' }, enLineaCentavos: 36_000 });
    expect(decidirReembolso(partes, { montoCentavos: 0, sugeridoCentavos: 45_000, enLineaCentavos: 0 })).toBeNull();
    expect(falla(() => decidirReembolso(partes, { montoCentavos: 0, sugeridoCentavos: 45_000, enLineaCentavos: 1.5 })).codigo).toBe('MONTO_INVALIDO');
    // Sin parte en línea, `enLineaCentavos` puede faltar (el contrato de antes sigue igual).
    expect(decidirReembolso(caja(9_000), { montoCentavos: 9_000, metodo: 'efectivo', sugeridoCentavos: 9_000 })).toEqual({ caja: { montoCentavos: 9_000, metodo: 'efectivo' }, enLineaCentavos: 0 });
  });
});
