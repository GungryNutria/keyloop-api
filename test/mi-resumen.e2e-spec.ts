import { cliente, entrar } from './arnes';
import { prepararDevoluciones } from './escenarios/devoluciones';

/**
 * Spec 056, E3: `GET /tickets/mi-resumen`, «Mis tickets» y «Mi ritmo». Hoy 2026-12-05 en America/Mexico_City (UTC-6): los 30 días anteriores van del
 * 5 de noviembre al 4 de diciembre. Los tickets nacen con el reloj real y se pasan a su día con `fechar`. Todos los datos son inventados.
 */
const HOY = '2026-12-05';
const TZ = 'America/Mexico_City';
type Bloque = { tickets: number; entroCentavos: number; metodos: { metodo: string; tickets: number; entroCentavos: number }[]; sinCobro: number };
type Resumen = { hoy: Bloque; mes: Bloque; ritmo: { hoy: number; dias: { fecha: string; atenciones: number }[]; promedio: number | null; diasDelPromedio: number } };
type Fila = { metodo: string; estado: string; totalCentavos: number; entroCentavos: number };
const VACIO: Bloque = { tickets: 0, entroCentavos: 0, metodos: [], sinCobro: 0 };

describe('mi resumen (spec 056, AC-6 y AC-7)', () => {
  let x: Awaited<ReturnType<typeof prepararDevoluciones>>;
  let llave = 0;
  beforeAll(async () => {
    x = await prepararDevoluciones(HOY);
    await x.db.query("UPDATE privadas SET metodos_pago_activos = '{efectivo,tarjeta,transferencia}' WHERE id = $1", [x.norte]);
  });
  beforeEach(async () => {
    // El TAG de una entrega apunta a su ticket.
    await x.db.query('UPDATE tags SET creado_por_ticket_id = NULL');
    await x.limpiar();
  });
  afterAll(() => x.cerrar());

  const fechar = (id: string, local: string) => x.db.query('UPDATE tickets SET creado_en = ($2::timestamp AT TIME ZONE $3) WHERE id = $1', [id, local, TZ]);
  /** Un cobro a Ana en ese momento local. */
  const cobrar = async (local: string, pesos = 100, metodo = 'efectivo', quien = 'caja.norte') => {
    const { id } = await x.cobrar(pesos, metodo, {}, quien);
    await fechar(id, local);
    return id;
  };
  /** «Anular y cobrar de nuevo»; el plazo es con el reloj real, así que va antes de fechar el original. */
  const cobrarDeNuevo = async (anula: string, pesos: number, local: string, metodo = 'efectivo', quien = 'caja.norte', devolver = true) => {
    const r = await x.e.api(quien).post(`${x.V}/tickets`, {
      titularId: x.e.ids.titulares.ana, renglones: [], extras: { portaTag: 1 }, metodo, ajuste: { montoCentavos: pesos * 100 - 3000, motivo: 'monto de la prueba' },
      anulaTicketId: anula, motivoAnulacion: 'Se cobró mal', ...(devolver ? { devolucionMetodo: 'efectivo' } : {}), totalEsperadoCentavos: pesos * 100,
    }).set('Idempotency-Key', `mr-${++llave}`);
    expect([r.status, r.body.codigo]).toEqual([201, undefined]);
    await fechar(r.body.id, local);
    return r.body.id as string;
  };
  const resumen = async (quien = 'caja.norte', consulta = ''): Promise<Resumen> => {
    const r = await x.e.api(quien).get(`${x.V}/tickets/mi-resumen${consulta}`);
    expect([r.status, r.body.codigo]).toEqual([200, undefined]);
    return r.body as Resumen;
  };
  /** El bloque contra la lista de tickets del cajero en esas fechas, fila por fila. */
  const comoLaLista = async (b: Bloque, desde: string, hasta: string) => {
    const l = (await x.e.api('caja.norte').get(`${x.V}/tickets?desde=${desde}&hasta=${hasta}&tamano=200`)).body as { items: Fila[]; cantidad: number; totalCentavos: number };
    expect([b.tickets, b.entroCentavos]).toEqual([l.cantidad, l.totalCentavos]);
    expect(b.metodos.reduce((a, m) => a + m.tickets, b.sinCobro)).toBe(b.tickets);
    for (const m of b.metodos) expect([m.metodo, m.entroCentavos]).toEqual([m.metodo, l.items.filter((f) => f.metodo === m.metodo).reduce((a, f) => a + f.entroCentavos, 0)]);
  };

  it('sin tickets: ceros, sin promedio', async () => {
    expect(await resumen()).toEqual({ hoy: VACIO, mes: VACIO, ritmo: { hoy: 0, dias: [], promedio: null, diasDelPromedio: 0 } });
  });

  it('AC-6: 500→200 y 500→700 suman 2 tickets y 1 atención cada uno; con entregas en $0 y anulados, igual que `GET /tickets`', async () => {
    const a = (await x.cobrar(500)).id;
    await cobrarDeNuevo(a, 200, `${HOY} 10:05`);
    await fechar(a, `${HOY} 10:00`);
    // Entraron 500; los 300 devueltos no se restan y el nuevo no suma otra vez.
    expect(await resumen()).toMatchObject({ hoy: { tickets: 2, entroCentavos: 50_000, metodos: [{ metodo: 'efectivo', tickets: 2, entroCentavos: 50_000 }], sinCobro: 0 }, ritmo: { hoy: 1 } });

    const b = (await x.cobrar(500)).id;
    await cobrarDeNuevo(b, 700, `${HOY} 11:05`, 'tarjeta', 'caja.norte', false);
    await fechar(b, `${HOY} 11:00`);
    expect(await resumen()).toMatchObject({
      hoy: { tickets: 4, entroCentavos: 120_000, metodos: [{ metodo: 'efectivo', tickets: 3, entroCentavos: 100_000 }, { metodo: 'tarjeta', tickets: 1, entroCentavos: 20_000 }] }, ritmo: { hoy: 2 },
    });

    // Una entrega en $0: ticket sin cobro y sí una atención.
    const visita = await x.e.api('caja.norte').post(`${x.V}/titulares`, { tipo: 'visita_programada', nombre: 'Visita Inventada', celular: '8710000299', tags: [{ numero: '10000203' }] });
    expect(visita.status).toBe(201);
    await fechar(visita.body.ultimosTickets[0].id, `${HOY} 12:00`);
    // Un anulado de antes de la 043: no cuenta como dinero ni como atención, pero la lista lo trae. Uno anulado que conserva su cobro sí es dinero.
    const viejo = await cobrar(`${HOY} 13:00`);
    const anulado = await cobrar(`${HOY} 13:30`, 80, 'transferencia');
    const anular = (id: string, conserva: boolean) =>
      x.db.query("UPDATE tickets SET estado = 'anulado', anulado_en = creado_en, anulado_por = cajero_id, anulado_autorizo_por = cajero_id, anulado_motivo = 'prueba', conserva_cobro = $2 WHERE id = $1", [id, conserva]);
    await anular(viejo, false);
    await anular(anulado, true);
    await cobrar('2026-12-01 09:00', 60, 'transferencia');
    await cobrar('2026-11-30 09:00', 70); // otro mes

    const r = await resumen();
    expect(r.hoy).toEqual({
      tickets: 7, entroCentavos: 128_000, sinCobro: 2,
      metodos: [{ metodo: 'efectivo', tickets: 3, entroCentavos: 100_000 }, { metodo: 'tarjeta', tickets: 1, entroCentavos: 20_000 }, { metodo: 'transferencia', tickets: 1, entroCentavos: 8000 }],
    });
    expect(r.mes).toMatchObject({ tickets: 8, entroCentavos: 134_000, sinCobro: 2 });
    expect(r.ritmo).toMatchObject({ hoy: 3, dias: [{ fecha: '2026-11-30', atenciones: 1 }, { fecha: '2026-12-01', atenciones: 1 }] });
    await comoLaLista(r.hoy, HOY, HOY);
    await comoLaLista(r.mes, '2026-12-01', '2026-12-31');
  });

  it('AC-6: la atención es del día y de quien cobró primero, aunque se cobre de nuevo otro día, dos veces o en otra caja', async () => {
    const a = (await x.cobrar(500)).id;
    const b = await cobrarDeNuevo(a, 200, `${HOY} 09:00`);
    await x.db.query('UPDATE tickets SET creado_en = now() WHERE id = $1', [b]);
    await cobrarDeNuevo(b, 300, `${HOY} 09:30`, 'efectivo', 'caja2.norte', false);
    await fechar(a, '2026-12-04 18:00');
    await fechar(b, `${HOY} 09:00`);
    expect((await resumen()).ritmo).toEqual({ hoy: 0, dias: [{ fecha: '2026-12-04', atenciones: 1 }], promedio: null, diasDelPromedio: 1 });
    expect(await resumen('caja2.norte')).toMatchObject({ hoy: { tickets: 1 }, ritmo: { hoy: 0, dias: [] } });
  });

  it('AC-7: siempre lo de quien consulta y de la privada activa, también supervisor y administrador; `?cajeroId=` no cambia nada', async () => {
    await cobrar(`${HOY} 10:00`);
    for (let i = 0; i < 2; i++) await cobrar(`${HOY} 10:00`, 100, 'efectivo', 'caja2.norte');
    const ids = (await x.db.query("SELECT usuario, id FROM usuarios WHERE usuario IN ('caja2.norte', 'caja.ambas')")).rows as { usuario: string; id: string }[];
    const de = (u: string) => ids.find((y) => y.usuario === u)?.id as string;
    const mio = await resumen();
    expect(mio.hoy.tickets).toBe(1);
    expect(await resumen('caja.norte', `?cajeroId=${de('caja2.norte')}&privada=todas&desde=2020-01-01`)).toEqual(mio);
    expect((await resumen('caja2.norte')).hoy.tickets).toBe(2);
    for (const u of ['super.norte', 'admin.demo']) expect(await resumen(u, `?cajeroId=${de('caja2.norte')}`)).toMatchObject({ hoy: VACIO, mes: VACIO, ritmo: { hoy: 0 } });
    expect((await x.db.query('SELECT 1 FROM tickets')).rowCount).toBe(3);

    // Un cajero de dos privadas ve solo lo de la activa.
    const ambas = (await entrar(x.e.app, 'caja.ambas')).api;
    const enSur = async (privadaId: string, titularId: string, veces: number) => {
      await ambas.put(`${x.V}/sesion/privada`, { privadaId });
      for (let i = 0; i < veces; i++) {
        const r = await ambas.post(`${x.V}/tickets`, { titularId, renglones: [], extras: { portaTag: 1 }, metodo: 'efectivo', totalEsperadoCentavos: 3000 }).set('Idempotency-Key', `mr-${++llave}`);
        expect([r.status, r.body.codigo]).toEqual([201, undefined]);
        await fechar(r.body.id, `${HOY} 12:00`);
      }
      return (await ambas.get(`${x.V}/tickets/mi-resumen`)).body.hoy.tickets as number;
    };
    expect(await enSur(x.norte, x.e.ids.titulares.ana, 1)).toBe(1);
    expect(await enSur(x.e.ids.privadas.sur, x.e.ids.titulares.sur, 2)).toBe(2);
    expect(await enSur(x.norte, x.e.ids.titulares.ana, 0)).toBe(1);
  });

  it('AC-7: con 4 días de actividad no hay promedio y con 5 sí, redondeado; cuentan del día 30 anterior a ayer, y no hoy', async () => {
    await cobrar('2026-11-04 23:59'); // hace 31 días
    await cobrar('2026-11-05 00:00'); // hace 30
    await cobrar('2026-11-20 12:00');
    await cobrar('2026-12-01 12:00');
    await cobrar('2026-12-04 23:59');
    for (let i = 0; i < 4; i++) await cobrar(`${HOY} 10:00`);
    const dias = ['2026-11-05', '2026-11-20', '2026-12-01', '2026-12-04'].map((fecha) => ({ fecha, atenciones: 1 }));
    expect((await resumen()).ritmo).toEqual({ hoy: 4, dias, promedio: null, diasDelPromedio: 4 });
    // Un día con solo un anulado no es de actividad.
    const anulado = await cobrar('2026-12-02 12:00');
    await x.db.query("UPDATE tickets SET estado = 'anulado', anulado_en = creado_en, anulado_por = cajero_id, anulado_autorizo_por = cajero_id, anulado_motivo = 'prueba', conserva_cobro = true WHERE id = $1", [anulado]);
    expect((await resumen()).ritmo).toMatchObject({ promedio: null, diasDelPromedio: 4 });
    for (let i = 0; i < 4; i++) await cobrar('2026-12-03 12:00');
    // 8 atenciones en 5 días: 1.6.
    expect((await resumen()).ritmo).toMatchObject({ hoy: 4, promedio: 2, diasDelPromedio: 5 });
  });

  it('AC-7: un ticket de las 23:59 cae en su día y en su mes de la privada, no en los de UTC; si la privada está en otra zona, cambian los límites', async () => {
    await cobrar('2026-11-30 23:59');
    await cobrar('2026-12-01 00:00');
    await cobrar('2026-12-04 23:59');
    await cobrar(`${HOY} 00:00`);
    await cobrar(`${HOY} 23:59`);
    await cobrar('2026-12-06 00:00');
    await cobrar('2026-12-31 23:59');
    await cobrar('2027-01-01 00:00');
    const r = await resumen();
    expect([r.hoy.tickets, r.mes.tickets, r.ritmo.hoy, r.ritmo.dias.map((d) => d.fecha)]).toEqual([2, 6, 2, ['2026-11-30', '2026-12-01', '2026-12-04']]);
    await comoLaLista(r.hoy, HOY, HOY);
    await comoLaLista(r.mes, '2026-12-01', '2026-12-31');
    // Tijuana va dos horas atrás: las 00:00 de aquí todavía son el día anterior allá.
    await x.db.query("UPDATE privadas SET zona_horaria = 'America/Tijuana' WHERE id = $1", [x.norte]);
    try {
      const t = await resumen();
      expect([t.hoy.tickets, t.mes.tickets, t.ritmo.hoy, t.ritmo.dias]).toEqual([2, 6, 2, [{ fecha: '2026-11-30', atenciones: 2 }, { fecha: '2026-12-04', atenciones: 2 }]]);
      await comoLaLista(t.hoy, HOY, HOY);
      await comoLaLista(t.mes, '2026-12-01', '2026-12-31');
    } finally {
      await x.db.query('UPDATE privadas SET zona_horaria = $2 WHERE id = $1', [x.norte, TZ]);
    }
  });

  it('pide sesión y no le quita su ruta al detalle', async () => {
    expect((await cliente(x.e.app).get(`${x.V}/tickets/mi-resumen`)).status).toBe(401);
    const { id } = await x.cobrar(100);
    expect((await x.e.api('caja.norte').get(`${x.V}/tickets/${id}`)).body.id).toBe(id);
    expect((await x.e.api('caja.norte').get(`${x.V}/tickets/otra-cosa`)).status).toBe(400);
  });
});
