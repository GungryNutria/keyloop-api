import type { PropuestaDto, PropuestaRenglonDto } from '../cobro/cobro.dto';
import { sumarMeses } from '../../core/meses';
import { borradorDelAviso, periodoQueVence } from '../recordatorios/monto';
import { seleccionar } from '../recordatorios/seleccion';
import { borradorAPagar, enAvisoDeVence } from './a-pagar';

const renglon = (tagId: string, estadoActual: string, desdeMes: string | null, meses = 1): PropuestaRenglonDto =>
  ({ tagId, numero: tagId, estadoActual, suspensionActual: null, esquema: 'mensual', desdeMes, meses, vigenteHastaSugerida: null, rango: null, anualidad: null }) as unknown as PropuestaRenglonDto;
const casa = (estadoActual: string, desdeMes = '2027-01', meses = 1): NonNullable<PropuestaDto['cuotaCasa']> => ({
  unidadId: 'u-1', clave: 'UNO-A-101', pagadoHasta: '2026-12', estadoActual, suspensionActual: null, desdeMes, meses, precioUnitarioCentavos: 30000, tagsCubiertos: [],
});
const propuesta = (renglones: PropuestaRenglonDto[], cuotaCasa?: PropuestaDto['cuotaCasa']): PropuestaDto => ({ titularId: 'tit', nombre: 'María', renglones, avisos: [], ...(cuotaCasa ? { cuotaCasa } : {}) });

/** Lo que cobra el Pagar del portal (spec 020 F2; se movió de `recordatorios/monto.ts` en la T-2): lo mismo que el aviso 1 y que la caja. */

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

describe('el Pagar cobra en línea (spec 020 F2, T-2)', () => {
  const P = '2027-01';
  it('con `en_linea` el borrador lleva ese método y los mismos renglones que con el de la caja (el aviso)', () => {
    const p = propuesta([renglon('g1', 'MOROSO', '2026-11', 2), renglon('g2', 'AVISAR', P)], casa('AVISAR', P));
    const enLinea = borradorAPagar(p, P, 'en_linea', true);
    const caja = borradorAPagar(p, P, 'efectivo', true);
    expect(enLinea?.borrador?.metodo).toBe('en_linea');
    expect({ ...enLinea, borrador: { ...enLinea?.borrador, metodo: 'efectivo' } }).toEqual(caja);
  });
});
