import type { EntityManager } from 'typeorm';
import { conContextoSistema } from './contexto';

/** Un manager falso que guarda las consultas y regresa el contexto "anterior" del residente. */
function managerFalso(fallaAlRestaurar = false) {
  const consultas: { sql: string; params?: unknown[] }[] = [];
  let fijados = 0;
  const m = {
    query: async (sql: string, params?: unknown[]) => {
      consultas.push({ sql, params });
      if (sql.startsWith('SELECT current_setting')) return [{ e: 'emp', ps: '{priv}', p: 'priv', r: 'residente', t: 'tit', c: 'cta' }];
      if (sql.startsWith('SELECT set_config')) {
        fijados += 1;
        if (fallaAlRestaurar && fijados > 1) throw new Error('current transaction is aborted');
      }
      return [];
    },
  } as unknown as EntityManager;
  return { m, consultas };
}

describe('conContextoSistema (spec 020)', () => {
  const ctx = { empresaId: 'emp', privadaId: 'priv' };

  it('deja la transacción READ ONLY antes de poner el rol sistema, sin titular ni cuenta, y luego regresa el contexto del residente', async () => {
    const { m, consultas } = managerFalso();
    const dentro: string[] = [];
    const r = await conContextoSistema(m, ctx, async () => {
      dentro.push(...consultas.map((c) => c.sql));
      return 42;
    });
    expect(r).toBe(42);
    expect(consultas.map((c) => c.sql.slice(0, 22))).toEqual(['SELECT current_setting', 'SET TRANSACTION READ O', 'SELECT set_config(\'app', 'SELECT set_config(\'app']);
    expect(dentro).toHaveLength(3); // el SET TRANSACTION y el rol sistema van antes de `fn`
    expect(consultas[2].params).toEqual(['emp', '{priv}', 'priv', 'sistema', '', '']);
    expect(consultas[3].params).toEqual(['emp', '{priv}', 'priv', 'residente', 'tit', 'cta']);
  });

  it('si `fn` falla, intenta regresar el contexto y propaga el error original aunque restaurar también falle', async () => {
    const { m, consultas } = managerFalso(true);
    await expect(conContextoSistema(m, ctx, async () => {
      throw new Error('original');
    })).rejects.toThrow('original');
    expect(consultas.filter((c) => c.sql.startsWith('SELECT set_config'))).toHaveLength(2);
  });
});
