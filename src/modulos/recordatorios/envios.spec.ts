import type { EntityManager } from 'typeorm';
import { reservarEnvio } from './envios';
import type { Candidato } from './seleccion';

const CTX = { empresaId: 'emp-1', privadaId: 'priv-1' };
const C: Candidato = { titularId: 't-1', celular: '8710000001', tipo: 'vence', periodo: '2027-01', venceEl: '2027-01-01', ultimoDia: '2027-02-01', tagIds: ['g-1', 'g-2'], unidadId: null };

/** Spec 021 (M3): justo antes de reservar se relee si ya pagó; si todos sus TAGs ya cubren el periodo, no se reserva ni se llama a Meta. */
describe('reservarEnvio: relectura del pago', () => {
  const manager = (pagados: (string | null)[]) => {
    const query = jest.fn(async (sql: string, _p?: unknown[]): Promise<unknown> => {
      if (sql.includes('FROM tags') || sql.includes('FROM unidades')) return pagados.map((pagado_hasta) => ({ pagado_hasta }));
      if (sql.startsWith('INSERT')) return [{ id: 'env-1', intentos: 1 }];
      return [[], 0];
    });
    return { m: { query } as unknown as EntityManager, query };
  };

  it('si ya pagó el periodo en todos sus TAGs (entre la selección y el envío): null y no inserta', async () => {
    const { m, query } = manager(['2027-01-01', '2027-03-01']);
    expect(await reservarEnvio(m, CTX, 'cor-1', C)).toBeNull();
    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0][0]).toContain('pagado_hasta::text');
  });

  it('si un TAG sigue sin cubrir el periodo (o nunca pagó), reserva', async () => {
    for (const pagados of [['2027-01-01', '2026-12-01'], [null]]) {
      const { m, query } = manager(pagados);
      expect(await reservarEnvio(m, CTX, 'cor-1', C)).toEqual({ id: 'env-1', intentos: 1 });
      expect(query.mock.calls[1][0]).toMatch(/^INSERT INTO recordatorios_envios/);
    }
  });

  it('aviso de casa (T-3b): relee el pagado de la casa y reserva con la llave de la casa', async () => {
    const casa = { ...C, tagIds: [], unidadId: 'u-1' };
    const pagada = manager(['2027-01-01']);
    expect(await reservarEnvio(pagada.m, CTX, 'cor-1', casa)).toBeNull();
    expect(pagada.query.mock.calls[0]).toEqual([expect.stringContaining('FROM unidades'), ['u-1']]);
    const debe = manager(['2026-12-01']);
    expect(await reservarEnvio(debe.m, CTX, 'cor-1', casa)).toEqual({ id: 'env-1', intentos: 1 });
    expect(debe.query.mock.calls[1][0]).toContain('ON CONFLICT (unidad_id, periodo, tipo) WHERE unidad_id IS NOT NULL');
    expect(debe.query.mock.calls[1][1]).toEqual(['emp-1', 'priv-1', 't-1', 'u-1', 'cor-1', 'vence', '2027-01-01', '8710000001']);
  });

  it('reintento de casa: misma fila (llave de la casa), aunque cambie el destinatario', async () => {
    const query = jest.fn(async (sql: string, _p?: unknown[]): Promise<unknown> => {
      if (sql.includes('FROM unidades')) return [{ pagado_hasta: '2026-12-01' }];
      if (sql.startsWith('INSERT')) return [];
      return [[{ id: 'env-1', intentos: 2 }], 1];
    });
    const r = await reservarEnvio({ query } as unknown as EntityManager, CTX, 'cor-2', { ...C, titularId: 't-2', tagIds: [], unidadId: 'u-1' });
    expect(r).toEqual({ id: 'env-1', intentos: 2 });
    expect(query.mock.calls[2][0]).toContain('WHERE unidad_id = $1 AND periodo');
    expect(query.mock.calls[2][1]).toEqual(['u-1', '2027-01-01', 'vence', 'cor-2', '8710000001', 3, 't-2']);
  });
});

