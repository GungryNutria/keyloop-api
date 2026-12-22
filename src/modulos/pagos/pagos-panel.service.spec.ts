import type { Config } from '../../comun/config';
import type { ContextoSolicitud } from '../../db/contexto-solicitud';
import type { DevolucionAMano, PagoADevolverAMano, PagosDb } from '../../db/pagos';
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
  const s = new PagosPanelService(contexto as unknown as ContextoSolicitud, bitacora as unknown as BitacoraService, config, {} as PagosDb);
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

describe('devolución manual de SPEI (spec 025, T-3)', () => {
  const PAGO = 'pg-1';
  const EN = new Date('2026-12-21T18:00:00Z');
  const spei: PagoADevolverAMano = {
    id: PAGO, privadaId: 'p2', estado: 'por_reembolsar', medio: 'spei', motivo: 'PAGO_YA_NO_APLICA:MES_YA_PAGADO', totalCentavos: 36_000, cargoServicioCentavos: 600, recibidoCentavos: 36_600,
    claveRastreo: null, devueltoPor: null, reembolsadoEn: null,
  };
  const armarDev = (pago: PagoADevolverAMano | null, dev: DevolucionAMano | null = null, privada: string | null = 'p2') => {
    const eventos: string[] = [];
    const query = jest.fn(async (sql: string, _params: unknown[] = []) => {
      if (sql.startsWith('SELECT privada_id FROM pagos_en_linea')) return privada ? [{ privada_id: privada }] : [];
      if (sql.startsWith('SELECT reembolsado_en')) return [{ en: EN }];
      return [];
    });
    const ctxs: object[] = [];
    const contexto = {
      sesion: () => SESION, manager: () => ({ query }),
      ejecutarAutorSistema: jest.fn(async (_m: unknown, c: object, fn: () => Promise<unknown>) => {
        ctxs.push(c);
        eventos.push('pasarela');
        try {
          return await fn();
        } finally {
          eventos.push('panel');
        }
      }),
    };
    const pagos = {
      paraDevolucionManual: jest.fn(async () => (eventos.push('pago FOR UPDATE'), pago)),
      devolucionAMano: jest.fn(async () => (eventos.push('devolucion FOR UPDATE'), dev)),
      devolucionManualHecha: jest.fn(async () => (eventos.push('devolucion hecha'), EN)),
      pasar: jest.fn(async () => void eventos.push('pasar')),
      resolverDevolucionManual: jest.fn(async () => (eventos.push('resolver'), ['al-1'])),
      alertasDeDevolucionManual: jest.fn(async () => (eventos.push('alertas registradas'), ['al-1', 'al-2'])),
    };
    const bitacora = { registrar: jest.fn(async () => void eventos.push('bitacora')) };
    const s = new PagosPanelService(contexto as unknown as ContextoSolicitud, bitacora as unknown as BitacoraService, ACTIVO, pagos as unknown as PagosDb);
    return { s, pagos, bitacora, eventos, ctxs, query };
  };

  it('el pago entero: por_reembolsar → reembolsado con la clave y quién; cierra su alerta; total + $6; bitácora firmada por el usuario', async () => {
    const t = armarDev(spei);
    const r = await t.s.devolucionManual(PAGO, { claveRastreo: 'MBAN01002612210012345678' });
    expect(r).toEqual({
      pagoId: PAGO, devolucionId: null, montoCentavos: 36_600, claveRastreo: 'MBAN01002612210012345678', registradaEn: EN.toISOString(), usuarioId: 'u-super', alertasResueltas: ['al-1'],
    });
    // La privada del pago (de la sesión) abre el rol de la pasarela; el pago FOR UPDATE es el primer candado.
    expect(t.query.mock.calls[0][1]).toEqual([PAGO, ['p1', 'p2']]);
    expect(t.ctxs).toEqual([{ empresaId: 'e', privadaId: 'p2', autor: 'pasarela' }]);
    expect(t.eventos).toEqual(['pasarela', 'pago FOR UPDATE', 'pasar', 'resolver', 'panel', 'bitacora']);
    expect(t.pagos.pasar.mock.calls[0]).toEqual([expect.anything(), PAGO, 'reembolsado', { reembolsoId: null, devolucionManual: { claveRastreo: 'MBAN01002612210012345678', usuarioId: 'u-super' } }]);
    expect(t.pagos.resolverDevolucionManual.mock.calls[0]).toEqual([expect.anything(), PAGO, '', 'u-super', 'Devolución manual registrada (clave de rastreo MBAN01002612210012345678).']);
    expect(t.bitacora.registrar.mock.calls[0]).toEqual([{
      entidad: 'pago', entidadId: PAGO, privadaId: 'p2', accion: 'devolucion_manual', antes: { estado: 'por_reembolsar' },
      despues: { estado: 'reembolsado', devolucionId: null, montoCentavos: 36_600, claveRastreo: 'MBAN01002612210012345678', registradaEn: EN.toISOString(), alertas: ['al-1'] },
    }]);
  });

  it('MONTO_DISTINTO: lo que llegó (no el importe)', async () => {
    const t = armarDev({ ...spei, motivo: 'MONTO_DISTINTO', recibidoCentavos: 50_000 });
    expect((await t.s.devolucionManual(PAGO, { claveRastreo: 'A1' })).montoCentavos).toBe(50_000);
  });

  it('404 si el pago no es de una privada de la sesión (sin tocar nada); 409 si no es SPEI o no está por_reembolsar', async () => {
    const t = armarDev(spei, null, null);
    await expect(t.s.devolucionManual(PAGO, { claveRastreo: 'A1' })).rejects.toMatchObject({ status: 404 });
    expect([t.ctxs.length, t.pagos.pasar.mock.calls.length]).toEqual([0, 0]);
    for (const [pago, codigo] of [[{ ...spei, medio: 'tarjeta', cargoServicioCentavos: 0 }, 'PAGO_NO_SPEI'], [{ ...spei, estado: 'reembolsado' }, 'PAGO_NO_POR_REEMBOLSAR'], [{ ...spei, estado: 'aplicado' }, 'PAGO_NO_POR_REEMBOLSAR']] as const) {
      const u = armarDev(pago as PagoADevolverAMano);
      const e = await u.s.devolucionManual(PAGO, { claveRastreo: 'A1' }).catch((x: { getStatus: () => number; getResponse: () => { codigo: string } }) => [x.getStatus(), x.getResponse().codigo]);
      expect([codigo, e, u.pagos.pasar.mock.calls.length, u.pagos.resolverDevolucionManual.mock.calls.length, u.bitacora.registrar.mock.calls.length]).toEqual([codigo, [409, codigo], 0, 0, 0]);
    }
  });

  it('M7: una devolución por suspensión manual queda hecha con su clave (lo aprobado, sin los $6) y cierra la alerta devolucion:<id>', async () => {
    const dev: DevolucionAMano = { id: 'dev-1', pagoId: PAGO, forma: 'manual', estado: 'pendiente', montoCentavos: 9_000, claveRastreo: null, registradaPor: null, hechaEn: null };
    const t = armarDev({ ...spei, estado: 'aplicado', motivo: null }, dev);
    const r = await t.s.devolucionManual(PAGO, { claveRastreo: 'CR123', devolucionId: 'dev-1' });
    expect([r.devolucionId, r.montoCentavos, r.registradaEn]).toEqual(['dev-1', 9_000, EN.toISOString()]);
    expect(t.eventos).toEqual(['pasarela', 'pago FOR UPDATE', 'devolucion FOR UPDATE', 'devolucion hecha', 'resolver', 'panel', 'bitacora']);
    expect(t.pagos.pasar).not.toHaveBeenCalled();
    expect(t.pagos.devolucionManualHecha.mock.calls[0]).toEqual([expect.anything(), 'dev-1', 'CR123', 'u-super']);
    expect(t.pagos.resolverDevolucionManual.mock.calls[0].slice(1, 3)).toEqual([PAGO, 'devolucion:dev-1']);
    for (const [d, codigo, estado] of [[null, 'NO_ENCONTRADO', 404], [{ ...dev, forma: 'openpay' }, 'DEVOLUCION_NO_MANUAL', 409], [{ ...dev, estado: 'hecha' }, 'DEVOLUCION_NO_PENDIENTE', 409]] as const) {
      const u = armarDev({ ...spei, estado: 'aplicado', motivo: null }, d as DevolucionAMano | null);
      const e = await u.s.devolucionManual(PAGO, { claveRastreo: 'CR123', devolucionId: 'dev-1' }).catch((x: { getStatus: () => number; getResponse: () => { codigo: string } }) => [x.getStatus(), x.getResponse().codigo]);
      expect([codigo, e, u.pagos.devolucionManualHecha.mock.calls.length]).toEqual([codigo, [estado, codigo], 0]);
    }
  });

  it('M4 (discriminante): repetir el POST con la misma clave ya registrada es 200 con lo registrado, sin escribir ni bitácora; otra clave 409', async () => {
    const EN0 = new Date('2026-12-20T10:00:00Z');
    const ya = { ...spei, estado: 'reembolsado' as const, claveRastreo: 'CR1', devueltoPor: 'u-otro', reembolsadoEn: EN0 };
    const t = armarDev(ya);
    expect(await t.s.devolucionManual(PAGO, { claveRastreo: 'CR1' })).toEqual({
      pagoId: PAGO, devolucionId: null, montoCentavos: 36_600, claveRastreo: 'CR1', registradaEn: EN0.toISOString(), usuarioId: 'u-otro', alertasResueltas: ['al-1', 'al-2'],
    });
    expect(t.pagos.alertasDeDevolucionManual.mock.calls[0].slice(1)).toEqual([PAGO, 'u-otro', 'Devolución manual registrada (clave de rastreo CR1).']);
    expect([t.pagos.pasar.mock.calls.length, t.pagos.resolverDevolucionManual.mock.calls.length, t.bitacora.registrar.mock.calls.length]).toEqual([0, 0, 0]);
    const otra = await armarDev(ya).s.devolucionManual(PAGO, { claveRastreo: 'CR2' }).catch((x: { getResponse: () => { codigo: string } }) => x.getResponse().codigo);
    expect(otra).toBe('PAGO_NO_POR_REEMBOLSAR');

    const hecha: DevolucionAMano = { id: 'dev-1', pagoId: PAGO, forma: 'manual', estado: 'hecha', montoCentavos: 9_000, claveRastreo: 'CR1', registradaPor: 'u-otro', hechaEn: EN0 };
    const u = armarDev({ ...spei, estado: 'aplicado', motivo: null }, hecha);
    const r = await u.s.devolucionManual(PAGO, { claveRastreo: 'CR1', devolucionId: 'dev-1' });
    expect([r.devolucionId, r.montoCentavos, r.usuarioId, r.registradaEn]).toEqual(['dev-1', 9_000, 'u-otro', EN0.toISOString()]);
    expect([u.pagos.devolucionManualHecha.mock.calls.length, u.bitacora.registrar.mock.calls.length]).toEqual([0, 0]);
    const otraDev = await armarDev({ ...spei, estado: 'aplicado', motivo: null }, hecha).s.devolucionManual(PAGO, { claveRastreo: 'CR2', devolucionId: 'dev-1' })
      .catch((x: { getResponse: () => { codigo: string } }) => x.getResponse().codigo);
    expect(otraDev).toBe('DEVOLUCION_NO_PENDIENTE');
  });

  it('B2 (discriminante): resolver a mano una alerta DEVOLUCION_MANUAL es 409 USAR_DEVOLUCION_MANUAL y no la toca', async () => {
    const t = armarDev(spei);
    t.query.mockImplementationOnce(async () => [{ id: 'al-1', pago_id: PAGO, privada_id: 'p2', tipo: 'DEVOLUCION_MANUAL', variante: 'devolucion:dev-1', resuelta_en: null }]);
    const e = await t.s.resolver('al-1', 'Ya se pagó').catch((x: { getStatus: () => number; getResponse: () => { codigo: string; detalles: unknown } }) => [x.getStatus(), x.getResponse().codigo, x.getResponse().detalles]);
    expect(e).toEqual([409, 'USAR_DEVOLUCION_MANUAL', { pagoId: PAGO, devolucionId: 'dev-1' }]);
    expect([t.query.mock.calls.length, t.bitacora.registrar.mock.calls.length]).toEqual([1, 0]);
  });
});
