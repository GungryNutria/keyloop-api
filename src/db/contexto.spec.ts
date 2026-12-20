import type { EntityManager } from 'typeorm';
import { conContextoAutorSistema, conContextoSistema } from './contexto';
import { ContextoSolicitud } from './contexto-solicitud';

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

describe('conContextoAutorSistema y ContextoSolicitud.autor() (spec 020 F2)', () => {
  const ctx = { empresaId: 'emp', privadaId: 'priv', autor: 'pasarela' as const };

  it('pone el rol pasarela de la privada en lectura y escritura (sin READ ONLY) y luego regresa el contexto anterior', async () => {
    const { m, consultas } = managerFalso();
    expect(await conContextoAutorSistema(m, ctx, async () => 7)).toBe(7);
    expect(consultas.some((c) => c.sql.includes('READ ONLY'))).toBe(false);
    expect(consultas.map((c) => c.params)).toEqual([undefined, ['emp', '{priv}', 'priv', 'pasarela', '', ''], ['emp', '{priv}', 'priv', 'residente', 'tit', 'cta']]);
  });

  it('autor(): el usuario de la sesión del panel o el sistema; nunca los dos, y sin sesión ni escritura del sistema truena', async () => {
    const contexto = new ContextoSolicitud();
    const { m } = managerFalso();
    const sesion = { usuarioId: 'u1', empresaId: 'emp', privadaActivaId: 'priv' } as Parameters<ContextoSolicitud['ejecutar']>[1];
    expect(await contexto.ejecutar(m, sesion, async () => contexto.autor())).toEqual({ usuarioId: 'u1', autorSistema: null });
    const enPasarela = await contexto.ejecutarAutorSistema(m, ctx, async () => ({
      autor: contexto.autor(), privada: contexto.privadaActiva(), empresa: contexto.empresaActiva(), soloLectura: contexto.esSistema(), sesion: contexto.sesionOpcional(),
    }));
    // Discriminante: no es el contexto de solo lectura (`esSistema()` falso: `CobroService` sí bloquea filas) y no hay sesión del panel.
    expect(enPasarela).toEqual({ autor: { usuarioId: null, autorSistema: 'pasarela' }, privada: 'priv', empresa: 'emp', soloLectura: false, sesion: undefined });
    await expect(contexto.ejecutarSistema(m, ctx, async () => contexto.autor())).rejects.toThrow(/escritura del sistema/);
    expect(() => contexto.autor()).toThrow(/escritura del sistema/);
  });
});
