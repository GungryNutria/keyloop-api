import { corteBase, corteDe } from '../../../core/calendario';
import { inicioPeriodo, sumarMeses } from '../../../core/meses';
import type { MesCalendarioDto } from '../calendario.dto';
import { marcasDelAnio } from './marcas';

const cal = { aplicaDesde: '2026-01', dias: new Map() };
const mes = (periodo: string, d: number, n: number) => ({ periodo, inicio: inicioPeriodo(periodo, d), corteBase: corteBase(periodo, d, n), corte: corteDe(periodo, d, n, cal) }) as MesCalendarioDto;
const anio = (d: number, n: number) => marcasDelAnio({ mesAnterior: mes('2026-12', d, n), meses: Array.from({ length: 12 }, (_, i) => mes(sumarMeses('2027-01', i), d, n)) });

describe('marcasDelAnio (SCRUM-92)', () => {
  it('del vencimiento al día anterior al corte se puede pagar, aunque pase al mes siguiente', () => {
    const m = anio(15, 10);
    expect(['2027-02-14', '2027-02-15', '2027-02-16', '2027-02-28', '2027-03-01', '2027-03-02'].map((d) => m.get(d))).toEqual([undefined, 'vence', 'pagar', 'pagar', 'corte', undefined]);
  });

  it('el corte de diciembre anterior puede caer en enero', () => {
    const m = anio(28, 0); // fijo el 29-dic (martes)
    expect([m.get('2026-12-29'), anio(18, 10).get('2026-12-29'), anio(28, 0).get('2027-01-28')]).toEqual(['corte', 'corte', 'vence']);
    const tarde = marcasDelAnio({ mesAnterior: { ...mes('2026-12', 28, 0), corte: '2027-01-04' }, meses: [mes('2027-01', 28, 0)] });
    expect([tarde.get('2027-01-01'), tarde.get('2027-01-04')]).toEqual(['pagar', 'corte']);
  });

  it('con D = 1 y N = 27 el corte recorrido puede caer en el vencimiento siguiente: se ve el corte; si lo pasa, los dos', () => {
    const m = anio(1, 27); // enero: fijo el 29 (viernes), recorrido al lunes 1 de febrero
    expect([m.get('2027-01-29'), m.get('2027-02-01'), m.get('2027-02-02')]).toEqual(['pagar', 'corte', 'pagar']);
  });
});
