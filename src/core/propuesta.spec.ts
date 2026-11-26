import { CICLOS_NORTE, HOY, tag } from '../../test/f1-core';
import { proponerCobro, TagParaPropuesta } from './propuesta';

const ctx = { hoy: HOY, mesesGracia: 1, diasAviso: 7, ciclos: CICLOS_NORTE };
const t = (numero: string, ...args: Parameters<typeof tag> extends [string, ...infer R] ? R : never): TagParaPropuesta => ({
  ...tag(numero, ...args),
  numero,
});

describe('propuesta de cobro', () => {
  it('AC-40 y AC-108: María trae sus TAGs MOROSO y SUSPENDER con los meses propuestos', () => {
    const items = proponerCobro([t('10000002', 'maria', 'residente', '2026-09'), t('10000001', 'maria', 'residente', '2026-11')], ctx);
    expect(items.map((i) => [i.numero, i.estado, i.desde, i.meses])).toEqual([
      ['10000001', 'MOROSO', '2026-12', 1],
      ['10000002', 'SUSPENDER', '2026-10', 3],
    ]);
  });

  it('AC-108 y AC-45: Ana al corriente trae su TAG con el mes siguiente (ene 2027)', () => {
    const [i] = proponerCobro([t('10000003', 'ana', 'residente', '2026-12')], ctx);
    expect([i.estado, i.desde, i.meses]).toEqual(['AVISAR', '2027-01', 1]);
  });

  it('un TAG sin pago propone el mes en curso', () => {
    const [i] = proponerCobro([t('10000005', 'maria', 'residente', null)], ctx);
    expect([i.estado, i.desde, i.meses]).toEqual(['SIN_PAGO', '2026-12', 1]);
  });

  it('si algunos deben, los que están al corriente no entran (D-2)', () => {
    const items = proponerCobro([t('1', 'm', 'residente', '2026-12'), t('2', 'm', 'residente', '2026-11')], ctx);
    expect(items.map((i) => i.numero)).toEqual(['2']);
  });

  it('excluye sin cobro, sacados, cancelados, pendientes y visitas (REQ-115, REQ-93)', () => {
    const items = proponerCobro(
      [
        t('1', 'm', 'residente', '2026-11', { estadoAdmin: 'sacado' }),
        t('2', 'm', 'residente', '2026-11', { estadoAdmin: 'cancelado' }),
        t('3', 'm', 'residente', null, { estadoAdmin: 'pendiente_activar' }),
        t('4', 'm', 'personal_especial', null, { sinCobro: true }),
        t('5', 'm', 'visita_programada', null),
      ],
      ctx,
    );
    expect(items).toEqual([]);
  });

  it('AC-85: un escolar propone el ciclo en curso o, si ya está pagado, el siguiente', () => {
    const sinPago = proponerCobro([t('21', 'o', 'escolar', null)], ctx)[0];
    expect([sinPago.esquema, sinPago.ciclo?.nombre]).toEqual(['ciclo', '2026-2027']);
    const pagado = proponerCobro([t('20', 'l', 'escolar', '2027-07')], { ...ctx, hoy: '2027-06-10' })[0];
    expect(pagado.ciclo?.nombre).toBe('2027-2028');
  });

  it('sin ciclo configurado, el ciclo propuesto es null', () => {
    expect(proponerCobro([t('21', 'o', 'escolar', null)], { ...ctx, ciclos: [] })[0].ciclo).toBeNull();
  });

  it('un TAG pagado a futuro propone solo el mes siguiente', () => {
    const [i] = proponerCobro([t('1', 'm', 'residente', '2027-03')], ctx);
    expect([i.desde, i.meses]).toEqual(['2027-04', 1]);
  });
});
