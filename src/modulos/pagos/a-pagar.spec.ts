import { TARIFA_NORTE, tag } from '../../../test/f1-core';
import type { BorradorCon, PropuestaDto, PropuestaRenglonDto, VistaPreviaDto } from '../cobro/cobro.dto';
import { sumarMeses } from '../../core/meses';
import { METODOS_CAJA } from '../../core/metodos-pago';
import { proponerAnualidad } from '../../core/propuesta';
import { calcularTicket, type ContextoCobro, type RenglonCobro, type TagCobro } from '../../core/ticket';
import { borradorDelAviso, periodoQueVence } from '../recordatorios/monto';
import { seleccionar } from '../recordatorios/seleccion';
import {
  sinLoNuevoDeLoPagado,
  aPagarDeVista, bloquesDeVista, borradorAPagar, borradorDelGrupo, conAnualidad, dividirPorTope, elegiblesAnualidad, enAvisoDeVence, grupoDto, type BloquePago,
} from './a-pagar';

const renglon = (tagId: string, estadoActual: string, desdeMes: string | null, meses = 1): PropuestaRenglonDto =>
  ({ tagId, numero: tagId, estadoActual, suspensionActual: null, esquema: 'mensual', desdeMes, meses, vigenteHastaSugerida: null, rango: null, anualidad: null, reanuda: null }) as unknown as PropuestaRenglonDto;
const casa = (estadoActual: string, desdeMes = '2027-01', meses = 1): NonNullable<PropuestaDto['cuotaCasa']> => ({
  unidadId: 'u-1', clave: 'UNO-A-101', pagadoHasta: '2026-12', estadoActual, suspensionActual: null, desdeMes, meses, precioUnitarioCentavos: 30000, tagsCubiertos: [], reanuda: null,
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
          const reglas = { hoy, mesesGracia: 1, diasAviso: 7, diaInicio: d, diasParaPagar: 0, calendario: null, avisoVenceDias: dias, avisoPlazoActivo: false, avisoPlazoDias: 2, modalidad: 'por_tag' as const };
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

/**
 * Spec 025, T-2 (§1.1 del T-0 delta): la anualidad en el Pagar. Hoy en el periodo dic-2026 (D = 1, `hoy` = 2026-12-21). La propuesta
 * sale de `proponerAnualidad` y el precio de `calcularTicket` (los del cobro, sin cambios).
 */
describe('AC-A1: conAnualidad (spec 025, T-2)', () => {
  const HOY = '2026-12-21';
  const ctx: ContextoCobro = {
    tarifa: TARIFA_NORTE, hoy: HOY, mesesGracia: 1, diasAviso: 7, metodosActivos: ['en_linea', 'efectivo'], topeVigenciaEscolarMeses: 12, diaInicio: 1, diasParaPagar: 0, calendario: null,
    // La promo del mes de regalo vigente: en línea igual cobra 12 (spec 024).
    mesRegalo: METODOS_CAJA,
    // Spec 033: el Pagar no lleva extras, así que la promo del porta TAG vigente tampoco le toca nada (el total es el mismo).
    portaTagGratis: METODOS_CAJA,
  };
  /** El renglón de la propuesta de un TAG de residente, con su anualidad como la arma el cobro (`cobro.service.ts#propuesta`). */
  const conPropuesta = (t: TagCobro, estado: string, desde: string, meses: number): PropuestaRenglonDto => {
    const a = proponerAnualidad(t, HOY, 1);
    return { ...renglon(t.tagId, estado, desde, meses), anualidad: { vencidas: a.vencidas, desde: a.anual.desde, hasta: a.anual.hasta } } as PropuestaRenglonDto;
  };
  /** El borrador del Pagar (DTO) a la forma del núcleo, con los TAGs de la prueba. */
  const ticket = (b: BorradorCon<'en_linea'>, tags: TagCobro[]) =>
    calcularTicket({
      metodo: b.metodo,
      renglones: b.renglones.map((r): RenglonCobro => {
        const t = tags.find((x) => x.tagId === r.tagId) as TagCobro;
        return r.esquema === 'anual' ? { esquema: 'anual', tag: t, desde: r.desde as string } : { esquema: 'mensual', tag: t, desde: r.desde as string, meses: r.meses as number };
      }),
    }, ctx);
  const a = tag('gA', 'tit', 'residente', '2026-11');
  const b = tag('gB', 'tit', 'residente', '2026-09');
  const c = tag('gC', 'tit', 'residente', '2026-12');
  const P = '2027-01';
  const prop = propuesta([conPropuesta(a, 'MOROSO', '2026-12', 1), conPropuesta(b, 'MOROSO', '2026-10', 3), conPropuesta(c, 'AVISAR', P, 1)]);
  const base = borradorAPagar(prop, P, 'en_linea', true)?.borrador as BorradorCon<'en_linea'>;

  it('el borrador del Pagar de partida: A dic, B oct-dic, C ene (Q3-A: también el que está al corriente)', () => {
    expect(base.renglones).toEqual([
      { tagId: 'gA', esquema: 'mensual', desde: '2026-12', meses: 1 },
      { tagId: 'gB', esquema: 'mensual', desde: '2026-10', meses: 3 },
      { tagId: 'gC', esquema: 'mensual', desde: P, meses: 1 },
    ]);
  });

  it('caso A (pagado hasta nov-26): anualidad dic-26..nov-27; 12 meses cobrados aunque haya promo', () => {
    const r = ticket(conAnualidad(base, prop, ['gA']), [a, b, c]);
    expect(r.renglones.filter((x) => x.tagId === 'gA').map((x) => [x.tipo, x.desdeMes, x.hastaMes, x.mesesCubiertos, x.mesesCobrados, x.importeCentavos])).toEqual([
      ['anual', '2026-12', '2027-11', 12, 12, 12 * 9000],
    ]);
  });

  it('caso B (pagado hasta sep-26): las vencidas oct-nov como mensualidad + la anualidad dic-26..nov-27; 14 × tarifa', () => {
    const borrador = conAnualidad(base, prop, ['gB']);
    expect(borrador.renglones.filter((x) => x.tagId === 'gB')).toEqual([{ tagId: 'gB', esquema: 'mensual', desde: '2026-10', meses: 2 }, { tagId: 'gB', esquema: 'anual', desde: '2026-12' }]);
    const r = ticket(borrador, [a, b, c]);
    expect(r.renglones.filter((x) => x.tagId === 'gB').map((x) => [x.tipo, x.desdeMes, x.hastaMes, x.mesesCobrados])).toEqual([['mensual', '2026-10', '2026-11', 2], ['anual', '2026-12', '2027-11', 12]]);
    expect(r.tags.find((x) => x.tagId === 'gB')?.pagadoHastaNuevo).toBe('2027-11');
    expect(r.renglones.filter((x) => x.tagId === 'gB').reduce((n, x) => n + x.importeCentavos, 0)).toBe(14 * 9000);
  });

  it('caso C (pagado hasta dic-26, por vencer ene): anualidad ene-27..dic-27', () => {
    const r = ticket(conAnualidad(base, prop, ['gC']), [a, b, c]);
    expect(r.renglones.filter((x) => x.tagId === 'gC').map((x) => [x.tipo, x.desdeMes, x.hastaMes, x.mesesCobrados])).toEqual([['anual', P, '2027-12', 12]]);
  });

  it('un TAG anual y otro mensual en el mismo borrador; el orden y lo demás se quedan', () => {
    const conCasa = { ...base, cuotaCasa: { desde: P, meses: 1 } };
    expect(conAnualidad(conCasa, prop, ['gA', 'gC'])).toEqual({
      ...conCasa,
      renglones: [{ tagId: 'gA', esquema: 'anual', desde: '2026-12' }, { tagId: 'gB', esquema: 'mensual', desde: '2026-10', meses: 3 }, { tagId: 'gC', esquema: 'anual', desde: '2027-01' }],
    });
  });

  it('un id sin mensualidad en el borrador (ya pagó, o no es suyo) se ignora; sin ids no cambia nada', () => {
    expect(conAnualidad(base, prop, ['otro-tag'])).toEqual(base);
    expect(conAnualidad(base, prop, [])).toEqual(base);
  });

  it('un TAG sin anualidad en la propuesta (titular que no es residente) es 422 ANUALIDAD_NO_DISPONIBLE', () => {
    const p = propuesta([renglon('gP', 'MOROSO', '2026-12', 1)]);
    const b2 = borradorAPagar(p, P, 'en_linea', true)?.borrador as BorradorCon<'en_linea'>;
    expect(() => conAnualidad(b2, p, ['gP'])).toThrow(expect.objectContaining({ response: expect.objectContaining({ codigo: 'ANUALIDAD_NO_DISPONIBLE' }) }));
  });

  it('elegiblesAnualidad: los TAGs con mensualidad en el borrador y anualidad en la propuesta; ninguno en una privada por casa', () => {
    const p = propuesta([...prop.renglones, renglon('gP', 'MOROSO', '2026-12', 1)]);
    const b2 = borradorAPagar(p, P, 'en_linea', true)?.borrador as BorradorCon<'en_linea'>;
    expect(elegiblesAnualidad(b2, p, false)).toEqual(['gA', 'gB', 'gC']);
    expect(elegiblesAnualidad(b2, p, true)).toEqual([]);
  });
});

/** Spec 025, T-2 (Q1-A): la división de un pago que pasa del tope por pago (aquí uno de $15,000.00; `dividirPorTope` lo recibe), cada pago con su cargo de $6.00. */
describe('dividirPorTope (spec 025, T-2)', () => {
  const TOPE = 1_500_000;
  const CARGO = 600;
  const bloque = (tagId: string | null, debe: boolean, mensualCentavos: number, anualCentavos = 0): BloquePago => ({ tagId, numero: tagId ?? '', debe, mensualCentavos, anualCentavos });
  const piezas = (gs: ReturnType<typeof dividirPorTope>) => gs.map((g) => [g.piezas.map((p) => `${p.tagId ?? 'casa'}:${p.parte}`), g.totalCentavos]);
  const tope = (f: () => unknown) => expect(f).toThrow(expect.objectContaining({ response: expect.objectContaining({ codigo: 'TOPE_EXCEDIDO' }) }));

  it('lo que cabe va en un solo pago; justo en el tope con el cargo ($14,994.00 + $6.00) todavía cabe', () => {
    expect(piezas(dividirPorTope([bloque('2', false, 1_000_000), bloque('1', false, 499_400)], TOPE, CARGO))).toEqual([[['1:todo', '2:todo'], 1_499_400]]);
    expect(piezas(dividirPorTope([bloque('2', false, 1_000_000), bloque('1', false, 499_401)], TOPE, CARGO))).toEqual([[['1:todo'], 499_401], [['2:todo'], 1_000_000]]);
  });

  it('bloques por TAG completo: primero los que deben (la casa antes) y luego por número; cada pago ≤ tope con su cargo', () => {
    const gs = dividirPorTope([bloque('3', false, 1_200_000), bloque('2', true, 108_000, 1_296_000), bloque('1', false, 9000, 108_000), bloque(null, true, 30_000)], TOPE, CARGO);
    expect(piezas(gs)).toEqual([[['casa:todo', '2:todo'], 1_434_000], [['1:todo', '3:todo'], 1_317_000]]);
    expect(gs.every((g) => g.totalCentavos + CARGO <= TOPE)).toBe(true);
  });

  it('un TAG que solo pasa del tope se parte: sus vencidas en el pago k y su anualidad en el k+1', () => {
    // El TAG 2 cabe junto a las vencidas del 1 en el primer pago: 2 pagos (2 cargos), no 3.
    expect(piezas(dividirPorTope([bloque('1', true, 240_000, 1_440_000), bloque('2', false, 120_000)], TOPE, CARGO))).toEqual([
      [['1:mensual', '2:todo'], 360_000], [['1:anual'], 1_440_000],
    ]);
    // Lo que viene después sí llena el primer pago, pero la anualidad siempre va en un pago posterior al de sus vencidas.
    expect(piezas(dividirPorTope([bloque('1', true, 100_000, 1_440_000), bloque('2', true, 1_300_000)], TOPE, CARGO))).toEqual([
      [['1:mensual', '2:todo'], 1_400_000], [['1:anual'], 1_440_000],
    ]);
  });

  it('tester #102 (M9): un solo bloque de justo tope − cargo cabe entero; un centavo más se parte o es TOPE_EXCEDIDO', () => {
    expect(piezas(dividirPorTope([bloque('1', true, 1_499_400)], TOPE, CARGO))).toEqual([[['1:todo'], 1_499_400]]);
    expect(piezas(dividirPorTope([bloque('1', true, 499_400, 1_000_000)], TOPE, CARGO))).toEqual([[['1:todo'], 1_499_400]]);
    expect(piezas(dividirPorTope([bloque('1', true, 499_401, 1_000_000)], TOPE, CARGO))).toEqual([[['1:mensual'], 499_401], [['1:anual'], 1_000_000]]);
    tope(() => dividirPorTope([bloque('1', true, 1_499_401)], TOPE, CARGO));
  });

  it('si las vencidas solas (o un TAG sin anualidad, o la anualidad sola) no caben: TOPE_EXCEDIDO', () => {
    tope(() => dividirPorTope([bloque('1', true, 1_499_401, 1_080_000)], TOPE, CARGO));
    tope(() => dividirPorTope([bloque('1', true, 1_499_401)], TOPE, CARGO));
    tope(() => dividirPorTope([bloque('1', true, 10_000, 1_499_401)], TOPE, CARGO));
  });

  it('borradorDelGrupo y grupoDto: el grupo lleva solo sus piezas (la parte de cada TAG y la casa si va en él)', () => {
    const b: BorradorCon<'en_linea'> = {
      titularId: 'tit', metodo: 'en_linea', cuotaCasa: { desde: '2026-12', meses: 1 },
      renglones: [{ tagId: '1', esquema: 'mensual', desde: '2026-10', meses: 2 }, { tagId: '1', esquema: 'anual' }, { tagId: '2', esquema: 'mensual', desde: '2027-01', meses: 1 }],
    };
    const bloques = [bloque('1', true, 240_000, 1_440_000), bloque('2', false, 120_000), bloque(null, true, 30_000)];
    const [g1, g2] = dividirPorTope(bloques, TOPE, CARGO);
    expect(borradorDelGrupo(b, g1)).toEqual({
      titularId: 'tit', metodo: 'en_linea', cuotaCasa: { desde: '2026-12', meses: 1 },
      renglones: [{ tagId: '1', esquema: 'mensual', desde: '2026-10', meses: 2 }, { tagId: '2', esquema: 'mensual', desde: '2027-01', meses: 1 }],
    });
    expect(borradorDelGrupo(b, g2)).toEqual({ titularId: 'tit', metodo: 'en_linea', renglones: [{ tagId: '1', esquema: 'anual' }] });
    expect(grupoDto(g1, bloques, CARGO, 1)).toEqual({ numero: 1, tagIds: ['1', '2'], anual: [], cuotaCasa: true, totalCentavos: 390_000, cargoServicioCentavos: 600, importeCentavos: 390_600 });
    expect(grupoDto(g2, bloques, CARGO, 2)).toEqual({ numero: 2, tagIds: ['1'], anual: ['1'], cuotaCasa: false, totalCentavos: 1_440_000, cargoServicioCentavos: 600, importeCentavos: 1_440_600 });
  });

  it('bloquesDeVista: por TAG (mensual y anual aparte) y la casa; nulo si los renglones no suman el total', () => {
    const v = {
      totalCentavos: 1_710_000,
      renglones: [
        { tipo: 'cuota_unidad', tagId: null, numero: null, importeCentavos: 30_000 },
        { tipo: 'mensual', tagId: '1', numero: '10000001', importeCentavos: 240_000 }, { tipo: 'anual', tagId: '1', numero: '10000001', importeCentavos: 1_440_000 },
      ],
    } as unknown as VistaPreviaDto;
    const p = propuesta([renglon('1', 'MOROSO', '2026-10', 3)], casa('AVISAR', '2026-12'));
    expect(bloquesDeVista(v, p)).toEqual([bloque(null, false, 30_000), { ...bloque('1', true, 240_000, 1_440_000), numero: '10000001' }]);
    expect(bloquesDeVista({ ...v, totalCentavos: 1_710_001 }, p)).toBeNull();
  });
});

describe('aPagarDeVista con anualidad (spec 025, T-2; H5)', () => {
  it('el renglón anual sale (antes se descartaba), con su pago y la opción en el último renglón del TAG', () => {
    const v = {
      subtotalCentavos: 126_000, ivaCentavos: 0, totalCentavos: 126_000,
      renglones: [
        { tipo: 'mensual', tagId: 'g', numero: '1', desdeMes: '2026-10', hastaMes: '2026-11', mesesCobrados: 2, precioUnitarioCentavos: 9000, importeCentavos: 18_000 },
        { tipo: 'anual', tagId: 'g', numero: '1', desdeMes: '2026-12', hastaMes: '2027-11', mesesCobrados: 12, precioUnitarioCentavos: 9000, importeCentavos: 108_000 },
      ],
    } as unknown as VistaPreviaDto;
    const opcion = { elegida: true, vencidas: { desde: '2026-10', meses: 2 }, desde: '2026-12', hasta: '2027-11', importeCentavos: 126_000, vencidasCentavos: 18_000 };
    const r = aPagarDeVista('debe', '2027-01', v, '2027-01-01', () => ({ estadoCobranza: 'MOROSO', ultimoDiaPago: '2026-12-11' }), {
      grupos: [{ piezas: [{ tagId: 'g', parte: 'mensual' }], totalCentavos: 18_000 }, { piezas: [{ tagId: 'g', parte: 'anual' }], totalCentavos: 108_000 }], opciones: new Map([['g', opcion]]),
    });
    expect(r.renglones.map((x) => [x.tipo, x.desdeMes, x.hastaMes, x.meses, x.importeCentavos, x.pago, x.opcionAnual])).toEqual([
      ['mensual', '2026-10', '2026-11', 2, 18_000, 1, null], ['anual', '2026-12', '2027-11', 12, 108_000, 2, opcion],
    ]);
  });
});

describe('aPagarDeVista: tagsIncluidos del renglón cuota_unidad (spec 025, frame 05)', () => {
  const casaDe = (n: number) => ({ tagsCubiertos: Array.from({ length: n }, (_, i) => ({ tagId: `t${i}` })) });
  const vista = (casa?: unknown) => ({
    subtotalCentavos: 27_000, ivaCentavos: 0, totalCentavos: 27_000, casa,
    renglones: [
      { tipo: 'cuota_unidad', tagId: null, numero: null, unidadClave: 'UNO-B-204', desdeMes: '2026-12', hastaMes: '2026-12', mesesCobrados: 1, precioUnitarioCentavos: 18_000, importeCentavos: 18_000 },
      { tipo: 'mensual', tagId: 'g', numero: '1', desdeMes: '2026-12', hastaMes: '2026-12', mesesCobrados: 1, precioUnitarioCentavos: 9000, importeCentavos: 9000 },
    ],
  }) as unknown as VistaPreviaDto;
  const estado = () => ({ estadoCobranza: 'OK' as const, ultimoDiaPago: null });

  it('la casa con 3 TAGs cubiertos da 3 en su renglón y nulo en el de un TAG', () => {
    const r = aPagarDeVista('al_corriente', '2027-01', vista(casaDe(3)), '2027-01-01', estado);
    expect(r.renglones.map((x) => [x.tipo, x.tagsIncluidos])).toEqual([['cuota_unidad', 3], ['mensual', null]]);
  });

  it('sin casa en la vista, el renglón de la casa va nulo (no 0) y la casa sin TAGs va en 0', () => {
    expect(aPagarDeVista('al_corriente', '2027-01', vista(undefined), '2027-01-01', estado).renglones[0].tagsIncluidos).toBeNull();
    expect(aPagarDeVista('al_corriente', '2027-01', vista(casaDe(0)), '2027-01-01', estado).renglones[0].tagsIncluidos).toBe(0);
  });
});

describe('sinLoNuevoDeLoPagado (spec 025, al seguir una división)', () => {
  const renglon = (tagId: string, desde: string) => ({ tagId, esquema: 'mensual' as const, desde, meses: 1 });
  const borrador: BorradorCon<'en_linea'> = { titularId: 't', metodo: 'en_linea', renglones: [renglon('a', '2027-01'), renglon('b', '2027-01')] };
  const propuesta = (estadoActual: string) => ({ titularId: 't', renglones: ['a', 'b'].map((tagId) => ({ tagId, esquema: 'mensual', desdeMes: '2027-01', meses: 1, estadoActual })) }) as unknown as PropuestaDto;
  const quedan = (pagado: Record<string, string>, anual: string[] = [], estado = 'AVISAR') => sinLoNuevoDeLoPagado(borrador, propuesta(estado), pagado, anual).renglones.map((r) => r.tagId);

  it('quita solo la mensualidad nueva de un TAG que ya cubrió un pago anterior', () => {
    expect(quedan({ a: '2026-12' })).toEqual(['b']);
    expect(quedan({})).toEqual(['a', 'b']);
  });

  it('la deja si se debe, si el TAG lleva anualidad o si ese mes ya estaba cubierto y volvió a faltar', () => {
    expect(quedan({ a: '2026-12' }, [], 'MOROSO')).toEqual(['a', 'b']);
    expect(quedan({ a: '2026-12' }, ['a'])).toEqual(['a', 'b']);
    expect(quedan({ a: '2027-01' })).toEqual(['a', 'b']);
  });
});
