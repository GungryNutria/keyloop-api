import { adeudoPrevio, pagadoHastaAlReconvertir } from './conversion';
import { estadoCobranza } from './estado-cobranza';
import { compararMeses, diferenciaMeses, normalizarMes, periodoDe, rangoMeses, sumarMeses } from './meses';

describe('conversión de tipo: pagado hasta al reconvertir y adeudo previo (spec 005, R-5, R-7)', () => {
  it('AC-12: (P, S0, hoy) → P\'', () => {
    expect(pagadoHastaAlReconvertir('2026-05', '2026-09-15', '2026-12-05', 1)).toBe('2026-08');
    expect(pagadoHastaAlReconvertir('2026-10', '2026-09-15', '2026-12-05', 1)).toBe('2026-11');
    expect(pagadoHastaAlReconvertir('2027-02', '2026-09-15', '2026-12-05', 1)).toBe('2027-02');
    expect(pagadoHastaAlReconvertir('2026-08', '2026-12-01', '2026-12-20', 1)).toBe('2026-08');
    expect(pagadoHastaAlReconvertir(null, '2026-09-15', '2026-12-05', 1)).toBeNull();
    expect(pagadoHastaAlReconvertir(null, null, '2026-12-05', 1)).toBeNull();
    expect(pagadoHastaAlReconvertir('2026-05', null, '2026-12-05', 1)).toBe('2026-11');
  });

  it('AC-12: acepta la fecha completa de la base como pagado hasta', () => {
    expect(pagadoHastaAlReconvertir('2026-05-01', '2026-09-15', '2026-12-05', 1)).toBe('2026-08');
    expect(adeudoPrevio('2026-05-01', '2026-09-15', 1)).toEqual({ desde: '2026-06', hasta: '2026-08', meses: 3 });
  });

  it('AC-12: cadena especial 2026-09-15 → residente 2026-12-05 → especial 2027-02-10 → residente 2027-05-03, sin pagos', () => {
    const p0 = '2026-05';
    expect(adeudoPrevio(p0, '2026-09-15', 1)).toEqual({ desde: '2026-06', hasta: '2026-08', meses: 3 });
    const p1 = pagadoHastaAlReconvertir(p0, '2026-09-15', '2026-12-05', 1);
    expect(p1).toBe('2026-08');
    expect(adeudoPrevio(p1, '2027-02-10', 1)).toEqual({ desde: '2026-09', hasta: '2027-01', meses: 5 });
    const p2 = pagadoHastaAlReconvertir(p1, '2027-02-10', '2027-05-03', 1);
    expect(p2).toBe('2026-11');
    expect(diferenciaMeses(p2 as string, '2027-05')).toBe(6);
  });

  it('AC-12: adeudoPrevio', () => {
    expect(adeudoPrevio('2026-08', '2026-12-05', 1)).toEqual({ desde: '2026-09', hasta: '2026-11', meses: 3 });
    expect(adeudoPrevio('2026-11', '2026-12-05', 1)).toBeNull();
    expect(adeudoPrevio('2027-01', '2026-12-05', 1)).toBeNull(); // prepagado
    expect(adeudoPrevio(null, '2026-12-05', 1)).toBeNull();
    expect(adeudoPrevio('2026-08', null, 1)).toBeNull();
    expect(adeudoPrevio(null, null, 1)).toBeNull();
  });

  it('AC-1/AC-7: con el adeudo visible el TAG sin cobro está OK; al reconvertir queda en SUSPENDER con 4 meses', () => {
    const e = (pagadoHasta: string | null, sinCobro: boolean) => estadoCobranza({ pagadoHasta, sinCobro, hoy: '2026-12-05', mesesGracia: 1, diasAviso: 7, diaInicio: 1, diasParaPagar: 0, calendario: null });
    expect(e('2026-08', true)).toBe('OK');
    const reconvertido = pagadoHastaAlReconvertir('2026-05-01', '2026-09-15', '2026-12-05', 1);
    expect([reconvertido, e(reconvertido, false)]).toEqual(['2026-08', 'SUSPENDER']);
  });

  it('AC-12: propiedad en la malla: si P < mes(S0) y P\' < R ⇒ R − P\' = adeudo.meses + 1; P\' nunca baja de P', () => {
    const meses = rangoMeses('2025-01', 36);
    const dias = ['01', '15', '28'];
    let casos = 0;
    for (const p of meses) {
      for (const s of meses) {
        for (const h of meses) {
          if (compararMeses(h, s) < 0) continue; // la reconversión es posterior a la conversión
          for (const ds of dias) {
            const s0 = `${s}-${ds}`;
            const hoy = `${h}-${dias[(casos++) % dias.length]}`;
            const r = normalizarMes(hoy);
            const p2 = pagadoHastaAlReconvertir(p, s0, hoy, 1) as string;
            expect(compararMeses(p2, p)).toBeGreaterThanOrEqual(0);
            if (compararMeses(p, s) < 0 && compararMeses(p2, r) < 0) {
              const adeudo = adeudoPrevio(p, s0, 1);
              expect([p, s0, hoy, diferenciaMeses(p2, r)]).toEqual([p, s0, hoy, (adeudo?.meses ?? 0) + 1]);
            }
            // prepago que alcanza el mes de la reconversión: no se toca
            if (compararMeses(p, r) >= 0) expect(p2).toBe(p);
          }
        }
      }
    }
    expect(casos).toBeGreaterThan(20_000);
    expect(sumarMeses('2025-01', 35)).toBe(meses[35]);
  });

  it('spec 007 (O-4): con día 15, conversión el 2026-12-10 con P = 2026-08 ⇒ adeudo previo de 2026-09 a 2026-10 (2 periodos)', () => {
    expect(adeudoPrevio('2026-08', '2026-12-10', 15)).toEqual({ desde: '2026-09', hasta: '2026-10', meses: 2 });
    expect(adeudoPrevio('2026-08-01', '2026-12-10', 15)).toEqual({ desde: '2026-09', hasta: '2026-10', meses: 2 });
    // discriminante: por mes calendario serían 3 (2026-09 a 2026-11)
    expect(adeudoPrevio('2026-08', '2026-12-10', 1)).toEqual({ desde: '2026-09', hasta: '2026-11', meses: 3 });
    // reconvertir el 2027-01-20 (periodo 2027-01 con día 15) se salta el tramo especial 2026-11 a 2026-12: quedan los 2 de deuda + el en curso
    expect(pagadoHastaAlReconvertir('2026-08', '2026-12-10', '2027-01-20', 15)).toBe('2026-10');
    expect(diferenciaMeses('2026-10', periodoDe('2027-01-20', 15))).toBe(3);
    expect(pagadoHastaAlReconvertir('2026-08', '2026-12-10', '2027-01-20', 1)).toBe('2026-09');
  });

  it('spec 007: AC-12 de la 005 con día de inicio distinto de 1 (periodos de S0 y de hoy anclados a D)', () => {
    const meses = rangoMeses('2025-06', 24);
    const dias = ['01', '05', '14', '15', '20', '28'];
    for (const dia of [2, 15, 28]) {
      let casos = 0;
      let difiereDeCalendario = 0;
      for (const p of meses) {
        for (const s of meses) {
          for (const h of meses) {
            for (const ds of dias) {
              const s0 = `${s}-${ds}`;
              const hoy = `${h}-${dias[(casos++) % dias.length]}`;
              const ps = periodoDe(s0, dia);
              const r = periodoDe(hoy, dia);
              if (compararMeses(r, ps) < 0) continue; // la reconversión es posterior a la conversión
              const p2 = pagadoHastaAlReconvertir(p, s0, hoy, dia) as string;
              expect(compararMeses(p2, p)).toBeGreaterThanOrEqual(0);
              if (compararMeses(p, ps) < 0 && compararMeses(p2, r) < 0) {
                const adeudo = adeudoPrevio(p, s0, dia);
                expect([dia, p, s0, hoy, diferenciaMeses(p2, r)]).toEqual([dia, p, s0, hoy, (adeudo?.meses ?? 0) + 1]);
              }
              if (compararMeses(p, r) >= 0) expect(p2).toBe(p);
              if (p2 !== pagadoHastaAlReconvertir(p, s0, hoy, 1)) difiereDeCalendario++;
            }
          }
        }
      }
      expect(casos).toBeGreaterThan(20_000);
      expect([dia, difiereDeCalendario > 0]).toEqual([dia, true]);
    }
  });
});
