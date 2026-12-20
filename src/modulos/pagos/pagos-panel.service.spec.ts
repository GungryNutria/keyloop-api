import type { Config } from '../../comun/config';
import type { ContextoSolicitud } from '../../db/contexto-solicitud';
import type { BitacoraService } from '../bitacora/bitacora.service';
import { PagosPanelService } from './pagos-panel.service';

const ACTIVO = { pagosEnLinea: { modo: 'sandbox', openpay: { modo: 'sandbox', merchantId: 'm', llavePrivada: 'sk_x' }, webhook: null, pagar: true } } as unknown as Config;
const APAGADO = { pagosEnLinea: { modo: 'apagado', openpay: null, webhook: null, pagar: false } } as unknown as Config;
const SESION = { usuarioId: 'u-super', rol: 'supervisor', empresaId: 'e', privadas: ['p1', 'p2'], privadaActivaId: 'p1' };
const AHORA = new Date('2026-12-20T12:00:00Z');

/** Un manager falso: responde por la forma del SQL y guarda cada consulta. */
function armar(config: Config, r: { latido?: Date | null; alerta?: object | null; activo?: boolean } = {}) {
  const consultas: { sql: string; params: unknown[] }[] = [];
  const query = jest.fn(async (sql: string, params: unknown[] = []) => {
    consultas.push({ sql, params });
    if (sql.startsWith('SELECT count(*)::int AS total')) return [{ total: 0 }];
    if (sql.includes('FROM pagos_en_linea_alertas WHERE privada_id')) return [{ n: 3 }];
    if (sql.includes('FROM privadas WHERE id = ANY')) return [{ id: 'p1', nombre: 'Demo Norte', activo: true }];
    if (sql.includes('FROM pagos_barrido_latido')) return r.latido === null || r.latido === undefined ? [] : [{ corrida_en: r.latido, ahora: AHORA }];
    if (sql.includes('FOR UPDATE') && sql.includes('pagos_en_linea_alertas')) return r.alerta ? [r.alerta] : [];
    if (sql.includes('FOR NO KEY UPDATE')) return [{ activo: r.activo ?? false }];
    if (sql.includes('WHERE a.id = $1')) {
      return [{ id: 'a1', pago_id: 'pg', privada_id: 'p1', tipo: 'CONTRACARGO', variante: '', detalle: {}, creada_en: AHORA, resuelta_en: AHORA, resuelta_por: 'u-super', resuelto_por_nombre: 'Super', resolucion: 'Se revisó' }];
    }
    return [];
  });
  const contexto = { sesion: () => SESION, manager: () => ({ query }), privadaActiva: () => 'p1' };
  const bitacora = { registrar: jest.fn() };
  const s = new PagosPanelService(contexto as unknown as ContextoSolicitud, bitacora as unknown as BitacoraService, config);
  return { s, consultas, bitacora, query };
}

describe('lista «Pagos en línea» del panel (T-4)', () => {
  it('una privada fuera de la sesión es 403 sin consultar nada; sin filtro, todas las de la sesión', async () => {
    const t = armar(ACTIVO);
    await expect(t.s.listar({ privadaId: 'otra' })).rejects.toMatchObject({ status: 403 });
    expect(t.consultas).toHaveLength(0);
    await t.s.listar({});
    expect(t.consultas[0].params[0]).toEqual(['p1', 'p2']);
    const u = armar(ACTIVO);
    await u.s.listar({ privadaId: 'p2' });
    expect(u.consultas.every((c) => JSON.stringify(c.params[0]) === '["p2"]' || !c.sql.includes('ANY'))).toBe(true);
    // Mutante 3 del tester: el conteo y la lista filtran por la privada como condición obligatoria (unida con AND, sin un OR que la anule).
    for (const sql of [u.consultas[0].sql, u.consultas[1].sql]) {
      const donde = sql.slice(sql.indexOf('WHERE'));
      expect(donde.startsWith('WHERE p.privada_id = ANY($1::uuid[])')).toBe(true);
      expect(/\bOR\b/i.test(donde)).toBe(false);
    }
  });

  it('filtros: estado, días con la zona de cada privada y «con alerta» (abiertas) o sin ellas', async () => {
    const t = armar(ACTIVO);
    await t.s.listar({ estado: 'aplicado', desde: '2026-12-01', hasta: '2026-12-20', conAlerta: true });
    const { sql, params } = t.consultas[0];
    expect(params).toEqual([['p1', 'p2'], 'aplicado', '2026-12-01', '2026-12-20']);
    expect(sql).toContain('p.estado = $2');
    expect(sql).toContain('p.creado_en >= ($3::date::timestamp AT TIME ZONE pr.zona_horaria)');
    expect(sql).toContain('p.creado_en < (($4::date + 1)::timestamp AT TIME ZONE pr.zona_horaria)');
    expect(sql).toContain('AND EXISTS (SELECT 1 FROM pagos_en_linea_alertas a WHERE a.pago_id = p.id AND a.resuelta_en IS NULL)');
    const u = armar(ACTIVO);
    await u.s.listar({ conAlerta: false });
    expect(u.consultas[0].sql).toContain('NOT EXISTS (SELECT 1 FROM pagos_en_linea_alertas a WHERE a.pago_id = p.id AND a.resuelta_en IS NULL)');
  });

  it('S19: barrido atrasado sin latido o con el último hace más de 45 min (hora de la base); con el modo apagado nunca', async () => {
    expect((await armar(ACTIVO).s.listar({})).barrido).toEqual({ ultimaCorridaEn: null, atrasado: true, umbralMin: 45 });
    expect((await armar(ACTIVO, { latido: new Date(AHORA.getTime() - 46 * 60_000) }).s.listar({})).barrido.atrasado).toBe(true);
    const reciente = await armar(ACTIVO, { latido: new Date(AHORA.getTime() - 10 * 60_000) }).s.listar({});
    expect(reciente.barrido).toEqual({ ultimaCorridaEn: '2026-12-20T11:50:00.000Z', atrasado: false, umbralMin: 45 });
    expect((await armar(APAGADO).s.listar({})).barrido.atrasado).toBe(false);
    const lista = await armar(ACTIVO).s.listar({});
    expect([lista.alertasAbiertas, lista.privadas, lista.pagarDisponible, lista.pagina, lista.tamano]).toEqual([3, [{ privadaId: 'p1', nombre: 'Demo Norte', activo: true }], true, 1, 50]);
  });

  it('resolver: 404 si no existe (o es de otra privada), 409 si ya se resolvió; si no, la cierra a nombre del usuario y deja bitácora', async () => {
    await expect(armar(ACTIVO).s.resolver('a1', 'Se revisó')).rejects.toMatchObject({ status: 404 });
    await expect(armar(ACTIVO, { alerta: { id: 'a1', pago_id: 'pg', privada_id: 'p1', tipo: 'CONTRACARGO', variante: '', resuelta_en: AHORA } }).s.resolver('a1', 'x')).rejects.toMatchObject({ status: 409 });
    const t = armar(ACTIVO, { alerta: { id: 'a1', pago_id: 'pg', privada_id: 'p1', tipo: 'CONTRACARGO', variante: 'chargeback_pending', resuelta_en: null } });
    const r = await t.s.resolver('a1', 'Se revisó');
    // R3: la alerta se busca solo entre las privadas de la sesión (además de la RLS).
    const buscar = t.consultas.find((c) => c.sql.includes('FOR UPDATE'));
    expect([buscar?.sql.includes('privada_id = ANY($2::uuid[])'), buscar?.params]).toEqual([true, ['a1', ['p1', 'p2']]]);
    expect(t.consultas.find((c) => c.sql.startsWith('UPDATE pagos_en_linea_alertas'))?.params).toEqual(['a1', 'u-super', 'Se revisó']);
    expect(t.bitacora.registrar).toHaveBeenCalledWith({
      entidad: 'pago', entidadId: 'pg', privadaId: 'p1', accion: 'resolver_alerta', despues: { alertaId: 'a1', tipo: 'CONTRACARGO', variante: 'chargeback_pending' }, motivo: 'Se revisó',
    });
    expect(r.resolucion).toEqual({ en: AHORA.toISOString(), usuarioId: 'u-super', usuarioNombre: 'Super', motivo: 'Se revisó' });
  });

  it('activación: cambia la privada activa con bitácora; sin cambio, ni UPDATE ni bitácora', async () => {
    const t = armar(ACTIVO, { activo: false });
    expect(await t.s.activar({ activo: true, motivo: ' Piloto ' })).toEqual({ privadaId: 'p1', activo: true, pagarDisponible: true });
    expect(t.consultas.find((c) => c.sql.startsWith('UPDATE privadas'))?.params).toEqual(['p1', true, 'u-super']);
    expect(t.bitacora.registrar).toHaveBeenCalledWith({ entidad: 'privada', entidadId: 'p1', privadaId: 'p1', accion: 'pagos_en_linea', antes: { activo: false }, despues: { activo: true }, motivo: 'Piloto' });
    const u = armar(APAGADO, { activo: true });
    expect(await u.s.activar({ activo: true })).toEqual({ privadaId: 'p1', activo: true, pagarDisponible: false });
    expect([u.consultas.some((c) => c.sql.startsWith('UPDATE')), u.bitacora.registrar.mock.calls.length]).toEqual([false, 0]);
  });
});
