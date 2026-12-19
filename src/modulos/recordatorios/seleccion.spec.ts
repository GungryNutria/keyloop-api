import { TELEFONO_PROVISIONAL } from '../../core/contacto';
import { seleccionar, type ReglasRecordatorio, type TagSeleccion, type TitularSeleccion } from './seleccion';

/** D = 1, N = 0, gracia 1; hoy 30-dic-2026. Al corriente hasta dic vence el 1-ene; debiendo nov, el último día para pagar es el 1-ene. */
const R: ReglasRecordatorio = { hoy: '2026-12-30', mesesGracia: 1, diasAviso: 7, diaInicio: 1, diasParaPagar: 0, avisoVenceDias: 3, avisoPlazoActivo: true, avisoPlazoDias: 2 };
const titular = (id: string, extra: Partial<TitularSeleccion> = {}): TitularSeleccion => ({ id, estado: 'activo', celular: `87100000${id.slice(-2)}`, ...extra });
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
        { titularId: 't-01', celular: '8710000001', tipo: 'vence', periodo: '2027-01', venceEl: '2027-01-01', ultimoDia: '2027-02-01', tagIds: ['g1'] },
        { titularId: 't-02', celular: '8710000002', tipo: 'plazo', periodo: '2026-12', venceEl: '2026-12-01', ultimoDia: '2027-01-01', tagIds: ['g2'] },
      ],
      sinCelular: 0,
      noAceptan: 0,
    });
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
});
