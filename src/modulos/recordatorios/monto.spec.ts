import type { PropuestaDto, PropuestaRenglonDto } from '../cobro/cobro.dto';
import { estadoCobranza } from '../../core/estado-cobranza';
import { sumarMeses } from '../../core/meses';
import { seleccionar } from './seleccion';
import { pagoDeTags } from './formato';
import { borradorAPagar, borradorDelAviso, enAvisoDeVence, montoDelAviso, periodoQueVence } from './monto';

const renglon = (tagId: string, estadoActual: string, desdeMes: string | null, meses = 1): PropuestaRenglonDto =>
  ({ tagId, numero: tagId, estadoActual, suspensionActual: null, esquema: 'mensual', desdeMes, meses, vigenteHastaSugerida: null, rango: null, anualidad: null }) as unknown as PropuestaRenglonDto;
const casa = (estadoActual: string, desdeMes = '2027-01', meses = 1): NonNullable<PropuestaDto['cuotaCasa']> => ({
  unidadId: 'u-1', clave: 'UNO-A-101', pagadoHasta: '2026-12', estadoActual, suspensionActual: null, desdeMes, meses, precioUnitarioCentavos: 30000, tagsCubiertos: [],
});
const propuesta = (renglones: PropuestaRenglonDto[], cuotaCasa?: PropuestaDto['cuotaCasa']): PropuestaDto => ({ titularId: 'tit', nombre: 'María', renglones, avisos: [], ...(cuotaCasa ? { cuotaCasa } : {}) });

/** Spec 022 (H1): el monto del aviso y el de "ver lo que debo" salen del mismo módulo. */
describe('periodoQueVence', () => {
  it('el siguiente al mes de hoy − D: el día D todavía es del periodo anterior', () => {
    expect([['2026-12-12', 15], ['2026-12-15', 15], ['2026-12-16', 15], ['2026-12-30', 1], ['2027-01-01', 1], ['2027-01-02', 1]].map(([h, d]) => periodoQueVence(h as string, d as number)))
      .toEqual(['2026-12', '2026-12', '2027-01', '2027-01', '2027-01', '2027-02']);
  });
  it('es el periodo de quien está en AVISAR (pagado hasta el anterior) para cualquier D y día', () => {
    for (const d of [1, 5, 15, 28]) {
      for (const hoy of ['2026-12-01', '2026-12-04', '2026-12-05', '2026-12-06', '2026-12-28', '2026-12-29', '2026-12-31', '2027-02-28']) {
        const periodo = periodoQueVence(hoy, d);
        const reglas = { sinCobro: false, hoy, mesesGracia: 1, diasAviso: 7, diaInicio: d, diasParaPagar: 0 };
        expect([d, hoy, estadoCobranza({ ...reglas, pagadoHasta: sumarMeses(periodo, -1) })]).toEqual([d, hoy, 'AVISAR']);
        expect([d, hoy, estadoCobranza({ ...reglas, pagadoHasta: periodo })]).toEqual([d, hoy, 'OK']);
        expect([d, hoy, estadoCobranza({ ...reglas, pagadoHasta: sumarMeses(periodo, -2) })]).toEqual([d, hoy, 'MOROSO']);
      }
    }
  });
});

describe('borradorAPagar (Q3, anclado al periodo que vence)', () => {
  const P = '2027-01';
  const avisoTags = (p: PropuestaDto) => borradorDelAviso(p, { tipo: 'vence', periodo: P, unidadId: null }, 'efectivo');
  const avisoCasa = (p: PropuestaDto) => borradorDelAviso(p, { tipo: 'vence', periodo: P, unidadId: 'u-1' }, 'efectivo');

  it('debe: el adeudo (TAGs y casa) más lo por vencer del periodo; lo pagado más allá no', () => {
    const r = borradorAPagar(propuesta([renglon('g1', 'MOROSO', '2026-11', 2), renglon('g2', 'AVISAR', P), renglon('g3', 'OK', '2027-02')], casa('SUSPENDER', '2026-10', 3)), P, 'efectivo', true);
    expect(r).toEqual({
      variante: 'debe', siguiente: null,
      borrador: { titularId: 'tit', renglones: [{ tagId: 'g1', esquema: 'mensual', desde: '2026-11', meses: 2 }, { tagId: 'g2', esquema: 'mensual', desde: P, meses: 1 }], cuotaCasa: { desde: '2026-10', meses: 3 }, metodo: 'efectivo' },
    });
  });

  it('debe por TAG y la casa por vencer: se suman', () => {
    const r = borradorAPagar(propuesta([renglon('g1', 'MOROSO', '2026-12')], casa('AVISAR', P)), P, 'efectivo', true);
    expect(r?.borrador).toEqual({ titularId: 'tit', renglones: [{ tagId: 'g1', esquema: 'mensual', desde: '2026-12', meses: 1 }], cuotaCasa: { desde: P, meses: 1 }, metodo: 'efectivo' });
  });

  it('por vencer por TAG: el borrador ES el del aviso 1 (mismo total); un TAG de otro periodo no entra', () => {
    const p = propuesta([renglon('g1', 'AVISAR', P), renglon('g2', 'AVISAR', P), renglon('g3', 'OK', '2027-02')]);
    const r = borradorAPagar(p, P, 'efectivo', true);
    expect(r).toEqual({ variante: 'por_vencer', borrador: avisoTags(p), siguiente: null });
    expect(r?.borrador).toEqual({ titularId: 'tit', renglones: [{ tagId: 'g1', esquema: 'mensual', desde: P, meses: 1 }, { tagId: 'g2', esquema: 'mensual', desde: P, meses: 1 }], metodo: 'efectivo' });
    expect(borradorAPagar(p, '2027-02', 'efectivo', true)?.borrador?.renglones.map((x) => x.tagId)).toEqual(['g3']);
  });

  it('por vencer por casa: el borrador ES el del aviso 1 de la casa (la cuota una vez, sin TAGs)', () => {
    const p = propuesta([], casa('AVISAR', P));
    expect(borradorAPagar(p, P, 'efectivo', true)).toEqual({ variante: 'por_vencer', borrador: avisoCasa(p), siguiente: null });
    expect(avisoCasa(p)).toEqual({ titularId: 'tit', renglones: [], cuotaCasa: { desde: P, meses: 1 }, metodo: 'efectivo' });
  });

  describe('solo la cuota de la casa (renglones vacíos), en las 3 variantes', () => {
    it('debe', () => {
      expect(borradorAPagar(propuesta([], casa('MOROSO', '2026-11', 2)), P, 'tarjeta', true)).toEqual({
        variante: 'debe', siguiente: null, borrador: { titularId: 'tit', renglones: [], cuotaCasa: { desde: '2026-11', meses: 2 }, metodo: 'tarjeta' },
      });
    });
    it('por vencer', () => {
      expect(borradorAPagar(propuesta([], casa('AVISAR', P)), P, 'tarjeta', true)).toEqual({
        variante: 'por_vencer', siguiente: null, borrador: { titularId: 'tit', renglones: [], cuotaCasa: { desde: P, meses: 1 }, metodo: 'tarjeta' },
      });
    });
    it('al corriente: la mensualidad solo si empieza en el periodo que vence; si ya lo pagó, sin monto y desde cuándo le toca', () => {
      expect(borradorAPagar(propuesta([], casa('OK', P)), P, 'tarjeta', true)).toEqual({
        variante: 'al_corriente', siguiente: null, borrador: { titularId: 'tit', renglones: [], cuotaCasa: { desde: P, meses: 1 }, metodo: 'tarjeta' },
      });
      expect(borradorAPagar(propuesta([], casa('OK', '2027-02')), P, 'tarjeta', true)).toEqual({ variante: 'al_corriente', borrador: null, siguiente: '2027-02' });
    });
  });

  it('al corriente por TAG, todo pagado más allá: sin monto; el siguiente es el más próximo', () => {
    expect(borradorAPagar(propuesta([renglon('g1', 'OK', '2027-03'), renglon('g2', 'OK', '2027-02')]), P, 'efectivo', true)).toEqual({ variante: 'al_corriente', borrador: null, siguiente: '2027-02' });
  });

  it('sin nada que cobrar ni mostrar: nulo', () => {
    expect(borradorAPagar(propuesta([renglon('g1', 'OK', null)]), P, 'efectivo', true)).toBeNull();
    expect(borradorAPagar(propuesta([]), P, 'efectivo', true)).toBeNull();
  });
});

describe('«Por vencer» solo en los días de aviso (spec 022, N-b; V6/V7)', () => {
  const P = '2027-01';
  const avisar = propuesta([renglon('g1', 'AVISAR', P), renglon('g2', 'AVISAR', P)]);

  it('enAvisoDeVence: de venceEl − avisoVenceDias a venceEl, inclusive (bordes justo dentro y justo fuera)', () => {
    // D = 1: ene 2027 vence el vie 1 ene; con 3 días la ventana es 29-dic..1-ene. El 2-ene ya vence feb (1-feb).
    expect(['2026-12-28', '2026-12-29', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-28', '2027-01-29'].map((h) => [h, enAvisoDeVence(h, 1, 3)])).toEqual([
      ['2026-12-28', false], ['2026-12-29', true], ['2026-12-31', true], ['2027-01-01', true], ['2027-01-02', false], ['2027-01-28', false], ['2027-01-29', true],
    ]);
    // D = 15 y 10 días (producción): dic vence el 15-dic; ventana 5-dic..15-dic. Con 0 días, solo el día que vence.
    expect(['2026-12-04', '2026-12-05', '2026-12-15', '2026-12-16'].map((h) => enAvisoDeVence(h, 15, 10))).toEqual([false, true, true, false]);
    expect(['2026-12-14', '2026-12-15', '2026-12-16'].map((h) => enAvisoDeVence(h, 15, 0))).toEqual([false, true, false]);
  });

  it('es la misma ventana del aviso 1 de la 021 (`seleccionar`), para cualquier D, días de aviso y día', () => {
    const titular = { id: 't', estado: 'activo', celular: '8710000001', tipo: 'residente', unidadId: null, creadoEn: new Date(0) };
    const consentimientos = new Map([['t', { acepta: true, celular: '8710000001' }]]);
    for (const d of [1, 5, 15, 28]) {
      for (const dias of [0, 3, 10, 15]) {
        for (let i = 0; i < 62; i++) {
          const hoy = new Date(Date.UTC(2026, 11, 1 + i)).toISOString().slice(0, 10);
          const tag = { id: 'g', titularId: 't', pagadoHasta: `${sumarMeses(periodoQueVence(hoy, d), -1)}-01`, sinCobro: false, estadoAdmin: 'activo', suspendidoDesde: null, reanudadoPeriodo: null };
          const reglas = { hoy, mesesGracia: 1, diasAviso: 7, diaInicio: d, diasParaPagar: 0, avisoVenceDias: dias, avisoPlazoActivo: false, avisoPlazoDias: 2, modalidad: 'por_tag' as const };
          const aviso1 = seleccionar([titular], [tag], consentimientos, reglas).candidatos.some((c) => c.tipo === 'vence' && c.periodo === periodoQueVence(hoy, d));
          expect([d, dias, hoy, enAvisoDeVence(hoy, d, dias)]).toEqual([d, dias, hoy, aviso1]);
        }
      }
    }
  });

  it('fuera de los días de aviso: al corriente con el mismo borrador (Adelantar), por TAG y por casa', () => {
    const dentro = borradorAPagar(avisar, P, 'efectivo', true);
    expect(dentro?.variante).toBe('por_vencer');
    expect(borradorAPagar(avisar, P, 'efectivo', false)).toEqual({ ...dentro, variante: 'al_corriente' });
    expect(borradorAPagar(propuesta([], casa('AVISAR', P)), P, 'efectivo', false)?.variante).toBe('al_corriente');
  });

  it('V6: un renglón AVISAR de otro periodo con uno OK del periodo no es «Por vencer»', () => {
    const r = borradorAPagar(propuesta([renglon('g1', 'AVISAR', '2027-02'), renglon('g2', 'OK', P)]), P, 'efectivo', true);
    expect(r).toEqual({ variante: 'al_corriente', siguiente: null, borrador: { titularId: 'tit', renglones: [{ tagId: 'g2', esquema: 'mensual', desde: P, meses: 1 }], metodo: 'efectivo' } });
  });

  it('V7: solo un renglón OK del periodo (o la casa OK) es al corriente con [Adelantar], aun dentro de los días de aviso', () => {
    expect(borradorAPagar(propuesta([renglon('g1', 'OK', P)]), P, 'efectivo', true)?.variante).toBe('al_corriente');
    expect(borradorAPagar(propuesta([], casa('OK', P)), P, 'efectivo', true)?.variante).toBe('al_corriente');
  });

  it('el que debe sigue en «debe» fuera de los días de aviso', () => {
    expect(borradorAPagar(propuesta([renglon('g1', 'MOROSO', '2026-12'), renglon('g2', 'AVISAR', P)]), P, 'efectivo', false)?.variante).toBe('debe');
  });
});

describe('TAG por vencer junto al moroso (spec 022, decisión del Chief)', () => {
  const P = '2027-01';
  it('aviso 1 por TAG: lo que vence MÁS lo que deben sus otros TAGs, en el orden de la propuesta; el mismo borrador que "Ver lo que debo"', () => {
    const p = propuesta([renglon('g1', 'AVISAR', P), renglon('g2', 'MOROSO', '2026-11', 2), renglon('g3', 'OK', '2027-02')]);
    const aviso = borradorDelAviso(p, { tipo: 'vence', periodo: P, unidadId: null }, 'efectivo');
    expect(aviso).toEqual({ titularId: 'tit', renglones: [{ tagId: 'g1', esquema: 'mensual', desde: P, meses: 1 }, { tagId: 'g2', esquema: 'mensual', desde: '2026-11', meses: 2 }], metodo: 'efectivo' });
    expect(borradorAPagar(p, P, 'efectivo', true)).toEqual({ variante: 'debe', siguiente: null, borrador: aviso });
  });
  it('sin ningún TAG que venza en el periodo no hay aviso 1 (lo que debe va en el aviso 2)', () => {
    expect(borradorDelAviso(propuesta([renglon('g1', 'MOROSO', '2026-12'), renglon('g2', 'OK', '2027-02')]), { tipo: 'vence', periodo: P, unidadId: null }, 'efectivo')).toBeNull();
  });
});

describe('montoDelAviso: la plantilla del aviso 1 (spec 022, T-1b)', () => {
  const P = '2027-01';
  const aviso1 = { tipo: 'vence' as const, periodo: P, unidadId: null };
  it('titular mixto: lo pendiente son solo los TAGs que deben (MOROSO, SUSPENDER o SIN_PAGO) y los números que vencen, en el orden de la propuesta', () => {
    const p = propuesta([renglon('g1', 'AVISAR', P), renglon('g2', 'MOROSO', '2026-11', 2), renglon('g3', 'SUSPENDER', '2026-09', 4), renglon('g4', 'AVISAR', P), renglon('g5', 'SIN_PAGO', '2026-12')]);
    const m = montoDelAviso(p, aviso1, 'efectivo');
    expect(m?.borrador).toEqual(borradorDelAviso(p, aviso1, 'efectivo'));
    expect(m?.pendiente).toEqual({
      titularId: 'tit', metodo: 'efectivo',
      renglones: [{ tagId: 'g2', esquema: 'mensual', desde: '2026-11', meses: 2 }, { tagId: 'g3', esquema: 'mensual', desde: '2026-09', meses: 4 }, { tagId: 'g5', esquema: 'mensual', desde: '2026-12', meses: 1 }],
    });
    expect(m?.numerosQueVencen).toEqual(['g1', 'g4']);
  });
  it('sin adeudo (o aviso de casa, o aviso 2): sin pendiente, la plantilla de siempre', () => {
    expect(montoDelAviso(propuesta([renglon('g1', 'AVISAR', P), renglon('g2', 'OK', '2027-02')]), aviso1, 'efectivo')?.pendiente).toBeNull();
    expect(montoDelAviso(propuesta([renglon('g1', 'MOROSO', '2026-12')], casa('AVISAR', P)), { ...aviso1, unidadId: 'u-1' }, 'efectivo')?.pendiente).toBeNull();
    expect(montoDelAviso(propuesta([renglon('g1', 'MOROSO', '2026-12'), renglon('g2', 'AVISAR', P)]), { tipo: 'plazo', periodo: '2026-12', unidadId: null }, 'efectivo')?.pendiente).toBeNull();
    expect(montoDelAviso(propuesta([renglon('g1', 'MOROSO', '2026-12')]), aviso1, 'efectivo')).toBeNull();
  });
  it('pagoDeTags: la variable {{2}} en singular y en plural', () => {
    expect([pagoDeTags(['20000003']), pagoDeTags(['1', '2']), pagoDeTags(['1', '2', '3'])]).toEqual(['del TAG 20000003', 'de los TAGs 1 y 2', 'de los TAGs 1, 2 y 3']);
  });
  it('r8: un renglón no mensual (ciclo escolar) con `desdeMes` del periodo no entra a lo que vence (la propuesta nunca lo arma: el ciclo trae desde null)', () => {
    const ciclo = { ...renglon('e1', 'AVISAR', P), esquema: 'ciclo' } as PropuestaRenglonDto;
    const p = propuesta([renglon('g1', 'AVISAR', P), ciclo]);
    expect(borradorDelAviso(p, aviso1, 'efectivo')?.renglones.map((r) => r.tagId)).toEqual(['g1']);
    expect(borradorAPagar(p, P, 'efectivo', true)?.borrador?.renglones.map((r) => r.tagId)).toEqual(['g1']);
    expect(borradorDelAviso(propuesta([ciclo]), aviso1, 'efectivo')).toBeNull();
  });
});

describe('borradorDelAviso (el de la 021)', () => {
  it('aviso 1 de casa: la mensualidad del periodo que vence; aviso 2 de casa: lo que debe', () => {
    expect(borradorDelAviso(propuesta([], casa('AVISAR')), { tipo: 'vence', periodo: '2027-01', unidadId: 'u-1' }, 'efectivo')).toEqual({ titularId: 'tit', renglones: [], cuotaCasa: { desde: '2027-01', meses: 1 }, metodo: 'efectivo' });
    expect(borradorDelAviso(propuesta([], casa('MOROSO', '2026-12', 1)), { tipo: 'plazo', periodo: '2026-12', unidadId: 'u-1' }, 'efectivo')).toMatchObject({ cuotaCasa: { desde: '2026-12', meses: 1 } });
    expect(borradorDelAviso(propuesta([], casa('OK')), { tipo: 'vence', periodo: '2027-01', unidadId: 'otra' }, 'efectivo')).toBeNull();
  });
  it('aviso por TAG: aviso 1 los TAGs de ese periodo y los que deben (no los de otro periodo ni la casa); aviso 2 sin la casa', () => {
    const p = propuesta([renglon('g1', 'AVISAR', '2027-01'), renglon('g2', 'OK', '2027-02'), renglon('g3', 'MOROSO', '2026-12')], casa('MOROSO'));
    expect(borradorDelAviso(p, { tipo: 'vence', periodo: '2027-01', unidadId: null }, 'efectivo')).toEqual({
      titularId: 'tit', renglones: [{ tagId: 'g1', esquema: 'mensual', desde: '2027-01', meses: 1 }, { tagId: 'g3', esquema: 'mensual', desde: '2026-12', meses: 1 }], metodo: 'efectivo',
    });
    expect(borradorDelAviso(p, { tipo: 'plazo', periodo: '2026-12', unidadId: null }, 'efectivo')).toEqual({ titularId: 'tit', renglones: [{ tagId: 'g3', esquema: 'mensual', desde: '2026-12', meses: 1 }], metodo: 'efectivo' });
  });
});
