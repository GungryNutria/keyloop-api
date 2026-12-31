import type { PropuestaDto, PropuestaRenglonDto, VistaPreviaDto } from '../cobro/cobro.dto';
import { proponerCobro } from '../../core/propuesta';
import { tag } from '../../../test/f1-core';
import { adeudoDeVista, borradorDeAdeudo } from './adeudo';

const renglon = (x: Partial<PropuestaRenglonDto>): PropuestaRenglonDto => ({
  tagId: 't', numero: '10000001', estadoActual: 'MOROSO', suspensionActual: null, esquema: 'mensual', desdeMes: '2026-11', meses: 2,
  vigenteHastaSugerida: null, rango: null, anualidad: { vencidas: null, desde: '2027-01', hasta: '2027-12' }, reanuda: null, ...x,
});
const propuesta = (renglones: PropuestaRenglonDto[], cuotaCasa?: PropuestaDto['cuotaCasa']): PropuestaDto => ({ titularId: 'tit', nombre: 'María', renglones, avisos: [], ...(cuotaCasa ? { cuotaCasa } : {}) });
const casa = (estadoActual: string): NonNullable<PropuestaDto['cuotaCasa']> => ({
  unidadId: 'u', clave: 'UNO-A-101', pagadoHasta: '2026-10', estadoActual, suspensionActual: null, desdeMes: '2026-11', meses: 2, precioUnitarioCentavos: 30000, tagsCubiertos: [], reanuda: null,
});

describe('borradorDeAdeudo (spec 020)', () => {
  it('spec 022 (T-1b): el TAG en AVISAR que ahora propone la caja junto al moroso no entra al adeudo del residente (GET /residente/adeudo)', () => {
    const ctx = { hoy: '2026-12-05', mesesGracia: 1, diasAviso: 7, ciclos: [], topeVigenciaEscolarMeses: 12, diaInicio: 1, diasParaPagar: 0, calendario: null };
    const items = proponerCobro([{ ...tag('1', 'm', 'residente', '2026-12'), numero: '1' }, { ...tag('2', 'm', 'residente', '2026-11'), numero: '2' }], ctx);
    expect(items.map((i) => i.estado)).toEqual(['AVISAR', 'MOROSO']); // discriminante: la caja sí trae los dos
    const p = propuesta(items.map((i) => renglon({ tagId: i.tagId, numero: i.numero, estadoActual: i.estado, desdeMes: i.desde, meses: i.meses })));
    expect(borradorDeAdeudo(p, 'efectivo')?.renglones).toEqual([{ tagId: items[1].tagId, esquema: 'mensual', desde: '2026-12', meses: 1 }]);
  });

  it('solo MOROSO, SUSPENDER y SIN_PAGO, siempre mensual (nunca anualidad), con el método que recibe', () => {
    const p = propuesta([
      renglon({ tagId: 'a', estadoActual: 'MOROSO' }),
      renglon({ tagId: 'b', estadoActual: 'SUSPENDER', desdeMes: '2026-08', meses: 5 }),
      renglon({ tagId: 'c', estadoActual: 'SIN_PAGO', desdeMes: '2026-12', meses: 1 }),
      renglon({ tagId: 'd', estadoActual: 'OK' }),
      renglon({ tagId: 'e', estadoActual: 'AVISAR' }),
    ]);
    expect(borradorDeAdeudo(p, 'transferencia')).toEqual({
      titularId: 'tit', metodo: 'transferencia',
      renglones: [
        { tagId: 'a', esquema: 'mensual', desde: '2026-11', meses: 2 },
        { tagId: 'b', esquema: 'mensual', desde: '2026-08', meses: 5 },
        { tagId: 'c', esquema: 'mensual', desde: '2026-12', meses: 1 },
      ],
    });
  });

  it('un renglón de ciclo no entra; al corriente no debe nada', () => {
    expect(borradorDeAdeudo(propuesta([renglon({ esquema: 'ciclo', desdeMes: null, meses: 0, estadoActual: 'SUSPENDER' })]), 'efectivo')).toBeNull();
    expect(borradorDeAdeudo(propuesta([renglon({ estadoActual: 'OK' }), renglon({ estadoActual: 'AVISAR' })]), 'efectivo')).toBeNull();
  });

  it('la cuota de la casa solo si la casa debe', () => {
    expect(borradorDeAdeudo(propuesta([], casa('SUSPENDER')), 'efectivo')).toEqual({ titularId: 'tit', renglones: [], cuotaCasa: { desde: '2026-11', meses: 2 }, metodo: 'efectivo' });
    expect(borradorDeAdeudo(propuesta([], casa('AVISAR')), 'efectivo')).toBeNull();
  });
});

describe('adeudoDeVista (spec 020)', () => {
  it('sin vista previa: sin conceptos y en 0', () => {
    expect(adeudoDeVista(null, () => ({ estadoCobranza: 'MOROSO', ultimoDiaPago: null }))).toEqual({ conceptos: [], subtotalCentavos: 0, ivaCentavos: 0, totalCentavos: 0 });
  });

  it('pasa los conceptos mensuales y la cuota de la casa con sus importes y los totales de la vista previa', () => {
    const base = { sinNumero: false, mesesCubiertos: 2, mesesRegalo: 0, cantidadRegalo: 0, vigenteHasta: null, cantidad: 1 };
    const v = {
      renglones: [
        { ...base, tipo: 'mensual', tagId: 'a', numero: '10000001', desdeMes: '2026-11', hastaMes: '2026-12', mesesCobrados: 2, precioUnitarioCentavos: 9000, importeCentavos: 18000 },
        { ...base, tipo: 'cuota_unidad', tagId: null, numero: null, desdeMes: '2026-11', hastaMes: '2026-12', mesesCobrados: 2, precioUnitarioCentavos: 30000, importeCentavos: 60000, unidadId: 'u', unidadClave: 'UNO-A-101', pagadoHastaAnterior: '2026-10' },
      ],
      tags: [], subtotalCentavos: 78000, ajusteCentavos: 0, descuentoCentavos: 0, extrasCentavos: 0, totalSinIvaCentavos: 78000, ivaBp: 1600, ivaCentavos: 0, totalCentavos: 78000,
    } as VistaPreviaDto;
    const estadoDe = (tagId: string | null) => (tagId === 'a' ? { estadoCobranza: 'MOROSO' as const, ultimoDiaPago: '2026-12-25' } : { estadoCobranza: 'SUSPENDER' as const, ultimoDiaPago: null });
    expect(adeudoDeVista(v, estadoDe)).toEqual({
      conceptos: [
        { tipo: 'mensual', tagId: 'a', numero: '10000001', unidad: null, desdeMes: '2026-11', hastaMes: '2026-12', meses: 2, estadoCobranza: 'MOROSO', ultimoDiaPago: '2026-12-25', precioUnitarioCentavos: 9000, importeCentavos: 18000 },
        { tipo: 'cuota_unidad', tagId: null, numero: null, unidad: 'UNO-A-101', desdeMes: '2026-11', hastaMes: '2026-12', meses: 2, estadoCobranza: 'SUSPENDER', ultimoDiaPago: null, precioUnitarioCentavos: 30000, importeCentavos: 60000 },
      ],
      subtotalCentavos: 78000, ivaCentavos: 0, totalCentavos: 78000,
    });
  });
});
