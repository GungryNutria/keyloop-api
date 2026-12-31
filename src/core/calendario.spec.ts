import {
  type Calendario, corteDe, corteMuyTarde, cortesQueCambian, diasAlCorte, diaDeLaSemana, esDomingo, MAXIMO_RECORRIDO, periodosEditables, periodosEntre, primerPeriodoQueAplica, type TipoDia, ultimoDiaDePago,
} from './calendario';
import { atrasoAlCorte, diasParaPagarValidos, estadoCobranza } from './estado-cobranza';
import { corteDelPeriodo, suspendeEl } from './fechas-cobranza';
import { sumarDias, sumarMeses } from './meses';

const cal = (inhabiles: string[] = [], aplicaDesde = '2026-01'): Calendario => ({ aplicaDesde, dias: new Map(inhabiles.map((f) => [f, 'inhabil'])) });
const corte = (periodo: string, ...inhabiles: string[]) => corteDe(periodo, 15, 10, cal(inhabiles));
const estado = (pagadoHasta: string, hoy: string, calendario: Calendario | null, mesesGracia = 0, diaInicio = 15, diasParaPagar = 10) =>
  estadoCobranza({ pagadoHasta, sinCobro: false, hoy, mesesGracia, diasAviso: 7, diaInicio, diasParaPagar, calendario });

describe('calendario de cobro (SCRUM-92): el corte', () => {
  it('2027 con D = 15 y N = 10, sin días inhábiles: los 12 cortes y el último día para pagar', () => {
    const meses = Array.from({ length: 12 }, (_, i) => sumarMeses('2027-01', i));
    expect(meses.map((m) => [corte(m), ultimoDiaDePago(corte(m), cal())])).toEqual([
      ['2027-01-26', '2027-01-25'], ['2027-03-01', '2027-02-27'], ['2027-03-29', '2027-03-27'], ['2027-04-26', '2027-04-24'],
      ['2027-05-26', '2027-05-25'], ['2027-06-28', '2027-06-26'], ['2027-07-26', '2027-07-24'], ['2027-08-26', '2027-08-25'],
      ['2027-09-27', '2027-09-25'], ['2027-10-26', '2027-10-25'], ['2027-11-29', '2027-11-27'], ['2027-12-27', '2027-12-25'],
    ]);
  });

  it('AC-1: pagado hasta enero, el 26 (viernes), 27 y 28 de febrero siguen dentro; sale el lunes 1 de marzo', () => {
    expect(['2027-02-25', '2027-02-26', '2027-02-27', '2027-02-28', '2027-03-01'].map((h) => estado('2027-01', h, cal()))).toEqual(['MOROSO', 'MOROSO', 'MOROSO', 'MOROSO', 'SUSPENDER']);
    expect(estado('2027-01', '2027-02-26', null)).toBe('SUSPENDER'); // discriminante: el corte fijo
  });

  it('AC-2: enero, según los días inhábiles seguidos', () => {
    expect([
      corte('2027-01'), corte('2027-01', '2027-01-26'), corte('2027-01', '2027-01-26', '2027-01-27'), corte('2027-01', '2027-01-26', '2027-01-27', '2027-01-28'),
      corte('2027-01', '2027-01-26', '2027-01-27', '2027-01-28', '2027-02-01'),
    ]).toEqual(['2027-01-26', '2027-01-27', '2027-01-28', '2027-02-01', '2027-02-02']);
  });

  it('AC-3: mayo con 26 y 27 inhábiles: el viernes 28 sigue dentro y sale el lunes 31', () => {
    const c = cal(['2027-05-26', '2027-05-27']);
    expect(['2027-05-28', '2027-05-30', '2027-05-31'].map((h) => estado('2027-04', h, c))).toEqual(['MOROSO', 'MOROSO', 'SUSPENDER']);
  });

  it('AC-4: marzo con el lunes 29 inhábil pasa al 30; con 29 y 30, al 31', () => {
    expect([corte('2027-03', '2027-03-29'), corte('2027-03', '2027-03-29', '2027-03-30')]).toEqual(['2027-03-30', '2027-03-31']);
  });

  it('AC-5: solo se mueve el corte: quien paga febrero en la prórroga queda cubierto hasta el 15 de marzo, igual que sin calendario', () => {
    for (const h of ['2027-02-28', '2027-03-01', '2027-03-14', '2027-03-15', '2027-03-16']) expect([h, estado('2027-02', h, cal())]).toEqual([h, estado('2027-02', h, null)]);
    expect([estado('2027-02', '2027-03-15', cal()), estado('2027-02', '2027-03-16', cal())]).toEqual(['AVISAR', 'MOROSO']);
  });

  it('antes de `aplicaDesde`, y sin calendario, el corte es el fijo', () => {
    expect([corteDe('2027-02', 15, 10, null), corteDe('2027-02', 15, 10, cal([], '2027-03')), corteDe('2027-02-01', 15, 10, cal([], '2027-02'))]).toEqual(['2027-02-26', '2027-02-26', '2027-03-01']);
    expect(diasAlCorte('2027-02-27', 15, 10, null)).toBe(10);
    expect(ultimoDiaDePago('2027-04-26', null)).toBe('2027-04-25');
  });

  it('el último día para pagar brinca domingo e inhábiles; el sábado cuenta', () => {
    expect([ultimoDiaDePago('2027-03-01', cal()), ultimoDiaDePago('2027-03-01', cal(['2027-02-27'])), esDomingo('2027-02-28'), diaDeLaSemana('2027-02-27')]).toEqual(['2027-02-27', '2027-02-26', true, 6]);
  });

  it('agosto (el 25 es miércoles): posponer el jueves 26 pasa el corte al lunes 30 y se paga hasta el sábado 28; inhábil, igual', () => {
    const de = (...marcas: [string, TipoDia][]) => {
      const c: Calendario = { aplicaDesde: '2027-01', dias: new Map(marcas) };
      return [corteDe('2027-08', 15, 10, c), ultimoDiaDePago(corteDe('2027-08', 15, 10, c), c)];
    };
    expect(de()).toEqual(['2027-08-26', '2027-08-25']);
    expect(de(['2027-08-26', 'posponer'])).toEqual(['2027-08-30', '2027-08-28']);
    expect(de(['2027-08-26', 'inhabil'])).toEqual(['2027-08-30', '2027-08-28']);
    // Difieren en el sábado 28: si no abre, el último día para pagar es el viernes.
    expect(de(['2027-08-26', 'posponer'], ['2027-08-28', 'inhabil'])).toEqual(['2027-08-30', '2027-08-27']);
    // Y en el lunes 30: los dos pasan el corte al martes 31, pero solo pospuesto se paga ese lunes.
    expect([de(['2027-08-26', 'posponer'], ['2027-08-30', 'inhabil']), de(['2027-08-26', 'posponer'], ['2027-08-30', 'posponer'])]).toEqual([['2027-08-31', '2027-08-28'], ['2027-08-31', '2027-08-30']]);
  });

  // La regla contra una referencia escrita aparte, para todo D/N válido, 26 meses con un bisiesto, 0 y 1 de gracia y cinco calendarios.
  it('el estado de cada día es exactamente «hoy ≥ corteDe»; con diasAlCorte el resto de los estados no cambia', () => {
    const racha = (desde: string, n: number) => Array.from({ length: n }, (_, i) => sumarDias(desde, i));
    const cals = [
      cal(), cal([], '2027-06'), cal(['2027-01-26', '2027-01-27', '2027-01-28', '2027-02-01', '2027-03-29', '2028-02-29', '2028-03-01']),
      cal([...racha('2027-03-22', 13), ...racha('2027-12-24', 12)]), cal(racha('2028-02-24', 14)),
    ];
    const DN: [number, number][] = [[1, 0], [1, 27], [15, 10], [18, 10], [28, 0], [14, 14], [5, 3]];
    const fallas: string[] = [];
    for (const [d, n] of DN) {
      expect(diasParaPagarValidos(d, n)).toBe(true);
      for (const [i, c] of cals.entries()) {
        for (const pagado of ['2026-11', '2026-12', '2027-01', '2027-02', '2027-11', '2028-01']) {
          for (const g of [0, 1]) {
            const sale = suspendeEl(pagado, g, d, n, c);
            if (sale !== corteDe(sumarMeses(pagado, g + 1), d, n, c)) fallas.push(`suspendeEl ${pagado}`);
            for (let k = -20; k <= 20; k += 1) {
              const hoy = sumarDias(sale, k);
              const con = estado(pagado, hoy, c, g, d, n);
              const fijo = estado(pagado, hoy, null, g, d, n);
              const espera = hoy >= sale ? 'SUSPENDER' : fijo === 'SUSPENDER' ? 'MOROSO' : fijo;
              if (con !== espera) fallas.push(`${d}/${n} cal ${i} g${g} ${pagado} ${hoy}: ${con}, no ${espera}`);
            }
          }
        }
      }
    }
    expect(fallas).toEqual([]);
  });

  it('dos cortes sin pagar también se cuentan con el corte recorrido', () => {
    const e = (hoy: string) => atrasoAlCorte({ pagadoHasta: '2026-12', hoy, diaInicio: 15, diasParaPagar: 10, calendario: cal() });
    expect([e('2027-01-25'), e('2027-01-26'), e('2027-02-28'), e('2027-03-01')]).toEqual([0, 1, 1, 2]);
  });

  it('corteDelPeriodo sigue al calendario', () => {
    expect([corteDelPeriodo('2027-02-20', 15, 10, cal()), corteDelPeriodo('2027-03-01', 15, 10, cal()), corteDelPeriodo('2027-03-15', 15, 10, cal())]).toEqual(['2027-03-01', '2027-03-01', '2027-03-29']);
  });
});

describe('calendario de cobro (SCRUM-92): los cambios', () => {
  it('activar aplica al primer periodo cuyo corte fijo es posterior a hoy: el estado de hoy no cambia', () => {
    expect(['2027-02-25', '2027-02-26', '2027-02-27', '2027-03-25', '2027-03-26'].map((h) => primerPeriodoQueAplica(h, 15, 10))).toEqual(['2027-02', '2027-03', '2027-03', '2027-03', '2027-04']);
    for (let hoy = '2027-01-01'; hoy < '2028-04-01'; hoy = sumarDias(hoy, 1)) {
      const c = cal([sumarDias(hoy, 1), sumarDias(hoy, 2)], primerPeriodoQueAplica(hoy, 15, 10));
      expect([hoy, diasAlCorte(hoy, 15, 10, c)]).toEqual([hoy, 10]);
    }
  });

  it('AC-8 y AC-9: agregar o quitar días posteriores a hoy nunca cambia el estado de hoy', () => {
    for (let hoy = '2027-01-01'; hoy < '2028-04-01'; hoy = sumarDias(hoy, 1)) {
      const futuros = [1, 2, 3, 4, 5].map((k) => sumarDias(hoy, k));
      for (const p of [-2, -1, 0]) {
        const pagado = sumarMeses(hoy.slice(0, 7), p);
        expect([hoy, pagado, estado(pagado, hoy, cal(futuros))]).toEqual([hoy, pagado, estado(pagado, hoy, cal())]);
      }
    }
    expect(corteDe('2027-02', 15, 10, cal(['2027-03-01']))).toBe('2027-03-02');
  });

  it('cortesQueCambian: solo los periodos que se mueven, desde el que puede ir recorriéndose', () => {
    expect(cortesQueCambian('2027-02-27', 15, 10, cal(), cal(['2027-03-01', '2027-04-27']))).toEqual([{ periodo: '2027-02', corteAntes: '2027-03-01', corte: '2027-03-02', ultimoDiaPagoAntes: '2027-02-27', ultimoDiaPago: '2027-02-27' }]);
    expect(cortesQueCambian('2027-02-27', 15, 10, null, null)).toEqual([]);
    expect(cortesQueCambian('2027-02-27', 15, 10, null, cal([], '2027-03')).slice(0, 2)).toEqual([
      { periodo: '2027-03', corteAntes: '2027-03-26', corte: '2027-03-29', ultimoDiaPagoAntes: '2027-03-25', ultimoDiaPago: '2027-03-27' },
      // El lunes 26 no se mueve, pero el domingo 25 la oficina no abre.
      { periodo: '2027-04', corteAntes: '2027-04-26', corte: '2027-04-26', ultimoDiaPagoAntes: '2027-04-25', ultimoDiaPago: '2027-04-24' },
    ]);
    // Un corte que ya llegó no cambia, tampoco al activar.
    expect(cortesQueCambian('2027-04-27', 15, 10, null, cal([], '2027-05'))[0].periodo).toBe('2027-06');
    const p = periodosEditables('2027-02-27', 15, 10);
    expect([p[0], p[p.length - 1], periodosEntre('2027-12', '2028-01'), periodosEditables('2027-02-25', 15, 10)[0]]).toEqual(['2027-02', '2029-02', ['2027-12', '2028-01'], '2027-01']);
  });

  it(`un corte se recorre a lo más ${MAXIMO_RECORRIDO} días, también antes de activar`, () => {
    const racha = (n: number) => new Map(Array.from({ length: n }, (_, i) => [sumarDias('2027-05-26', i), i % 2 ? 'posponer' : 'inhabil'] as [string, TipoDia]));
    // 26-may (miércoles) + 14 = 9-jun (miércoles)
    expect([corteMuyTarde('2027-02-27', 15, 10, racha(14), '2027-01'), corteMuyTarde('2027-02-27', 15, 10, racha(14), null)]).toEqual([null, null]);
    const tarde = { periodo: '2027-05', corteBase: '2027-05-26', corte: '2027-06-10' };
    expect([corteMuyTarde('2027-02-27', 15, 10, racha(15), '2027-01'), corteMuyTarde('2027-02-27', 15, 10, racha(15), null)]).toEqual([tarde, tarde]);
  });
});
