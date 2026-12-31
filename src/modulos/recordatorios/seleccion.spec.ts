import { TELEFONO_PROVISIONAL } from '../../core/contacto';
import { destinatarioDeCasa, seleccionar, type CasaSeleccion, type ReglasRecordatorio, type TagSeleccion, type TitularSeleccion } from './seleccion';

/** D = 1, N = 0, gracia 1; hoy 30-dic-2026. Al corriente hasta dic vence el 1-ene; debiendo nov, el último día para pagar es el 1-ene. */
const R: ReglasRecordatorio = { hoy: '2026-12-30', mesesGracia: 1, diasAviso: 7, diaInicio: 1, diasParaPagar: 0, calendario: null, avisoVenceDias: 3, avisoPlazoActivo: true, avisoPlazoDias: 2, modalidad: 'por_tag' };
const titular = (id: string, extra: Partial<TitularSeleccion> = {}): TitularSeleccion => ({ id, estado: 'activo', celular: `87100000${id.slice(-2)}`, tipo: 'residente', unidadId: null, creadoEn: new Date('2026-01-01T00:00:00Z'), ...extra });
const tag = (id: string, titularId: string, pagadoHasta: string | null, extra: Partial<TagSeleccion> = {}): TagSeleccion => ({
  id, titularId, pagadoHasta, sinCobro: false, estadoAdmin: 'activo', suspendidoDesde: null, reanudadoPeriodo: null, ...extra,
});
const acepta = (...ts: TitularSeleccion[]) => new Map(ts.map((t) => [t.id, { acepta: true, celular: t.celular as string }]));

describe('seleccionar (spec 021, T-3)', () => {
  it('aviso 1 a N días del vencimiento y aviso 2 a N días del último día para pagar, con sus fechas y su periodo', () => {
    const a = titular('t-01');
    const b = titular('t-02');
    const s = seleccionar([a, b], [tag('g1', 't-01', '2026-12-01'), tag('g2', 't-02', '2026-11-01')], acepta(a, b), R);
    expect(s).toEqual({
      candidatos: [
        { titularId: 't-01', celular: '8710000001', tipo: 'vence', periodo: '2027-01', venceEl: '2027-01-01', ultimoDia: '2027-02-01', tagIds: ['g1'], unidadId: null },
        { titularId: 't-02', celular: '8710000002', tipo: 'plazo', periodo: '2026-12', venceEl: '2026-12-01', ultimoDia: '2027-01-01', tagIds: ['g2'], unidadId: null },
      ],
      sinCelular: 0,
      noAceptan: 0,
    });
  });

  it('SCRUM-92: con el calendario, los dos avisos dicen el último día con la oficina abierta antes del corte recorrido', () => {
    const a = titular('t-01');
    const de = (hoy: string, pagado: string) => {
      const r = { ...R, hoy, mesesGracia: 0, diaInicio: 15, diasParaPagar: 10, calendario: { aplicaDesde: '2027-01', dias: new Map([['2027-02-27', 'inhabil' as const]]) } };
      return seleccionar([a], [tag('g1', 't-01', pagado)], acepta(a), r).candidatos.map((c) => [c.tipo, c.ultimoDia]);
    };
    // El corte fijo es el viernes 26; recorrido, el lunes 1 de marzo. El sábado 27 está cerrado.
    expect([de('2027-02-12', '2027-01-01'), de('2027-02-24', '2027-01-01'), de('2027-02-27', '2027-01-01')]).toEqual([[['vence', '2027-02-26']], [['plazo', '2027-02-26']], []]);
  });

  it('fuera de la ventana no hay aviso: un día antes de que abra, y ya pasado el límite', () => {
    const a = titular('t-01');
    expect(seleccionar([a], [tag('g1', 't-01', '2026-12-01')], acepta(a), { ...R, hoy: '2026-12-28' }).candidatos).toEqual([]);
    expect(seleccionar([a], [tag('g1', 't-01', '2026-12-01')], acepta(a), { ...R, avisoVenceDias: 1 }).candidatos).toEqual([]);
    expect(seleccionar([a], [tag('g1', 't-01', '2026-12-01')], acepta(a), { ...R, avisoVenceDias: 0, hoy: '2027-01-01' }).candidatos).toHaveLength(1);
  });

  it('el aviso 2 solo con aviso_plazo_activo y solo en MOROSO (no SUSPENDER ni al corriente)', () => {
    const a = titular('t-01');
    expect(seleccionar([a], [tag('g1', 't-01', '2026-11-01')], acepta(a), { ...R, avisoPlazoActivo: false }).candidatos).toEqual([]);
    expect(seleccionar([a], [tag('g1', 't-01', '2026-09-01')], acepta(a), R).candidatos).toEqual([]);
  });

  it('excluye titulares en baja, TAGs cancelados, por activar, sin cobro, nunca pagados y con suspensión vigente', () => {
    const a = titular('t-01');
    const b = titular('t-02', { estado: 'baja' });
    const tags = [
      tag('g1', 't-01', '2026-12-01', { estadoAdmin: 'cancelado' }),
      tag('g2', 't-01', '2026-12-01', { estadoAdmin: 'pendiente_activar' }),
      tag('g3', 't-01', '2026-12-01', { sinCobro: true }),
      tag('g4', 't-01', null),
      tag('g5', 't-01', '2026-12-01', { suspendidoDesde: '2026-12-01' }),
      tag('g6', 't-02', '2026-12-01'),
    ];
    expect(seleccionar([a, b], tags, acepta(a, b), R)).toEqual({ candidatos: [], sinCelular: 0, noAceptan: 0 });
  });

  it('un aviso por titular y tipo: los TAGs del mismo periodo van juntos y manda el periodo más antiguo', () => {
    const a = titular('t-01');
    const s = seleccionar([a], [tag('g1', 't-01', '2026-11-01'), tag('g2', 't-01', '2026-11-01'), tag('g3', 't-01', '2026-12-01')], acepta(a), R);
    expect(s.candidatos.map((c) => [c.tipo, c.periodo, c.tagIds])).toEqual([['plazo', '2026-12', ['g1', 'g2']], ['vence', '2027-01', ['g3']]]);
  });

  it('sin celular real o sin consentimiento vigente (otro celular) no se avisa: solo se cuentan, una vez por titular', () => {
    const sin = titular('t-01', { celular: TELEFONO_PROVISIONAL });
    const otro = titular('t-02');
    const nunca = titular('t-03');
    const consentimientos = new Map([[otro.id, { acepta: true, celular: '8719999999' }]]);
    const tags = [tag('g1', 't-01', '2026-12-01'), tag('g2', 't-01', '2026-11-01'), tag('g3', 't-02', '2026-12-01'), tag('g4', 't-03', '2026-12-01')];
    expect(seleccionar([sin, otro, nunca], tags, consentimientos, R)).toEqual({ candidatos: [], sinCelular: 1, noAceptan: 2 });
  });

  it('un TAG reanudado en su periodo cuenta como MOROSO (capa de reanudación) y recibe el aviso 2', () => {
    const a = titular('t-01');
    // Pagado hasta nov y reanudado en dic: sin la capa sería SUSPENDER al pasar el corte.
    const s = seleccionar([a], [tag('g1', 't-01', '2026-11-01', { reanudadoPeriodo: '2026-12-01' })], acepta(a), { ...R, mesesGracia: 0, hoy: '2026-12-30' });
    expect(s.candidatos.map((c) => [c.tipo, c.ultimoDia])).toEqual([['plazo', '2026-12-31']]);
  });

  describe('cobro por casa (T-3b): un solo aviso por casa, periodo y tipo', () => {
    const POR_CASA: ReglasRecordatorio = { ...R, modalidad: 'por_unidad' };
    const casa = (id: string, pagadoHasta: string | null, extra: Partial<CasaSeleccion> = {}): CasaSeleccion => ({ id, estado: 'activa', pagadoHasta, suspendidaDesde: null, reanudadaPeriodo: null, ...extra });
    const en = (id: string, unidadId: string, creado: string, extra: Partial<TitularSeleccion> = {}) => titular(id, { unidadId, creadoEn: new Date(creado), ...extra });

    it('una casa sin TAGs recibe su aviso con la regla de la casa (aviso 1 y aviso 2), con la llave de la casa', () => {
      const a = en('t-01', 'u-1', '2026-01-01');
      const b = en('t-02', 'u-2', '2026-01-01');
      const s = seleccionar([a, b], [], acepta(a, b), POR_CASA, [casa('u-1', '2026-12-01'), casa('u-2', '2026-11-01')]);
      expect(s.candidatos).toEqual([
        { titularId: 't-01', celular: '8710000001', tipo: 'vence', periodo: '2027-01', venceEl: '2027-01-01', ultimoDia: '2027-02-01', tagIds: [], unidadId: 'u-1' },
        { titularId: 't-02', celular: '8710000002', tipo: 'plazo', periodo: '2026-12', venceEl: '2026-12-01', ultimoDia: '2027-01-01', tagIds: [], unidadId: 'u-2' },
      ]);
    });

    it('2 titulares en la casa: un solo aviso, al más antiguo que califica; sus TAGs cubiertos no se avisan por TAG', () => {
      const nuevo = en('t-01', 'u-1', '2026-06-01');
      const viejo = en('t-02', 'u-1', '2025-01-01');
      const tags = [tag('g1', 't-01', '2026-12-01'), tag('g2', 't-02', '2026-12-01')];
      const s = seleccionar([nuevo, viejo], tags, acepta(nuevo, viejo), POR_CASA, [casa('u-1', '2026-12-01')]);
      expect(s.candidatos.map((c) => [c.titularId, c.unidadId, c.tipo])).toEqual([['t-02', 'u-1', 'vence']]);
      // Si el más antiguo no acepta, va al siguiente.
      expect(seleccionar([nuevo, viejo], tags, acepta(nuevo), POR_CASA, [casa('u-1', '2026-12-01')]).candidatos.map((c) => c.titularId)).toEqual(['t-01']);
    });

    it('desempate determinista por id si se dieron de alta al mismo tiempo', () => {
      const x = en('t-09', 'u-1', '2026-01-01');
      const y = en('t-03', 'u-1', '2026-01-01');
      expect(destinatarioDeCasa([x, y], acepta(x, y))?.id).toBe('t-03');
    });

    it('nadie califica: la casa cuenta UNA vez en noAceptan (alguno tiene celular) o en sinCelular (nadie)', () => {
      const a = en('t-01', 'u-1', '2026-01-01');
      const b = en('t-02', 'u-1', '2026-02-01', { celular: TELEFONO_PROVISIONAL });
      const c = en('t-03', 'u-2', '2026-01-01', { celular: TELEFONO_PROVISIONAL });
      const s = seleccionar([a, b, c], [], new Map(), { ...POR_CASA, hoy: '2026-12-30' }, [casa('u-1', '2026-12-01'), casa('u-2', '2026-11-01')]);
      expect(s).toEqual({ candidatos: [], sinCelular: 1, noAceptan: 1 });
    });

    it('la casa que ya pagó el periodo, suspendida, en baja, nunca pagada o sin residentes activos no se avisa', () => {
      const a = en('t-01', 'u-1', '2026-01-01');
      const baja = en('t-02', 'u-6', '2026-01-01', { estado: 'baja' });
      const casas = [
        casa('u-1', '2027-01-01'),
        casa('u-2', '2026-12-01', { suspendidaDesde: '2026-12-01' }),
        casa('u-3', '2026-12-01', { estado: 'baja' }),
        casa('u-4', null),
        casa('u-5', '2026-12-01'),
        casa('u-6', '2026-12-01'),
      ];
      const otros = ['u-2', 'u-3', 'u-4'].map((u, i) => en(`t-1${i}`, u, '2026-01-01'));
      expect(seleccionar([a, baja, ...otros], [], acepta(a, baja, ...otros), POR_CASA, casas)).toEqual({ candidatos: [], sinCelular: 0, noAceptan: 0 });
    });

    it('en una privada por casa los TAGs no cubiertos (proveedor, residente sin casa) siguen por TAG; las privadas por TAG ignoran las casas', () => {
      const prov = titular('t-01', { tipo: 'proveedor' });
      const sinCasa = titular('t-02');
      const enCasa = en('t-03', 'u-1', '2026-01-01');
      const tags = [tag('g1', 't-01', '2026-12-01'), tag('g2', 't-02', '2026-12-01'), tag('g3', 't-03', '2026-12-01')];
      const s = seleccionar([prov, sinCasa, enCasa], tags, acepta(prov, sinCasa, enCasa), POR_CASA, [casa('u-1', '2026-12-01')]);
      expect(s.candidatos.map((c) => [c.titularId, c.unidadId])).toEqual([['t-01', null], ['t-02', null], ['t-03', 'u-1']]);
      const porTag = seleccionar([prov, sinCasa, enCasa], tags, acepta(prov, sinCasa, enCasa), R, [casa('u-1', '2026-12-01')]);
      expect(porTag.candidatos.map((c) => [c.titularId, c.unidadId])).toEqual([['t-01', null], ['t-02', null], ['t-03', null]]);
    });

    it('casa reanudada en su periodo cuenta como MOROSO (aviso 2)', () => {
      const a = en('t-01', 'u-1', '2026-01-01');
      const s = seleccionar([a], [], acepta(a), { ...POR_CASA, mesesGracia: 0 }, [casa('u-1', '2026-11-01', { reanudadaPeriodo: '2026-12-01' })]);
      expect(s.candidatos.map((c) => [c.tipo, c.unidadId, c.ultimoDia])).toEqual([['plazo', 'u-1', '2026-12-31']]);
    });
  });
});
