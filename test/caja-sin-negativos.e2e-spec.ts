import { Client } from 'pg';
import { sumarDias } from '../src/core/meses';
import { conDesde } from './arnes';
import { herramientas } from './escenarios/correccion';
import { prepararDevoluciones } from './escenarios/devoluciones';

/**
 * SCRUM-79: la caja no puede quedar en negativo. Las cuatro salidas de efectivo (gasto, devolución al anular, sobrante de «Anular y cobrar de nuevo» y
 * reembolso de una suspensión) y el cierre de un día atrasado, solas y a la vez. «Hoy» es el día real: el efectivo se cuenta con el reloj de la base.
 * Datos inventados.
 */
const V = '/api/v1';
const MOTIVO = 'Motivo de prueba';
type R = { status: number; body: any }; // eslint-disable-line @typescript-eslint/no-explicit-any
const que = (r: R) => (r.status < 300 ? 'ok' : `${r.status} ${r.body.codigo}`);
const FALTA = '422 EFECTIVO_INSUFICIENTE';

describe('la caja no puede quedar en negativo (SCRUM-79)', () => {
  let x: Awaited<ReturnType<typeof prepararDevoluciones>>;
  let h: ReturnType<typeof herramientas>;
  let ayer = '';
  let anteayer = '';
  let tagAna = '';
  let llave = 0;
  beforeAll(async () => {
    x = await prepararDevoluciones();
    h = herramientas(x.e, x.db);
    [ayer, anteayer] = [sumarDias(x.hoy, -1), sumarDias(x.hoy, -2)];
    tagAna = x.e.ids.tags['norte:10000003'];
  });
  beforeEach(async () => {
    await x.db.query('DELETE FROM cierres_correcciones');
    await x.db.query('DELETE FROM reembolsos');
    await x.db.query('DELETE FROM solicitudes WHERE cierre_id IS NOT NULL');
    await x.limpiar();
    await x.db.query('DELETE FROM gastos');
    // El TAG de Ana, activo y pagado hasta el mes en curso: lo que se cobre después son meses por devolver, sea cual sea el día en que corra la prueba.
    await x.db.query("UPDATE tags SET estado_admin = 'activo', suspendido_desde = NULL, pagado_hasta = date_trunc('month', now() AT TIME ZONE 'America/Mexico_City')::date WHERE id = $1", [tagAna]);
  });
  afterAll(() => x.cerrar());

  const gasto = (centavos: number, u = 'admin.demo', key = `g-${++llave}`): PromiseLike<R> =>
    x.e.api(u).post(`${V}/gastos`, { montoCentavos: centavos, concepto: 'Gasto de prueba' }).set('Idempotency-Key', key);
  const anula = (id: string, centavos: number, metodo: string, u = 'admin.demo'): PromiseLike<R> =>
    x.e.api(u).post(`${V}/tickets/${id}/solicitar-anulacion`, { motivo: MOTIVO, devolucion: { montoCentavos: centavos, metodo } });
  /** «Anular y cobrar de nuevo»: el ticket nuevo es de `pesos` y lo que sobra se devuelve con `metodo`. */
  const recobra = (id: string, pesos: number, metodo: string, key = `r-${++llave}`, u = 'caja.norte'): PromiseLike<R> =>
    x.e.api(u).post(`${V}/tickets`, {
      titularId: x.e.ids.titulares.ana, renglones: [], extras: { portaTag: 1 }, metodo: 'efectivo', ajuste: { montoCentavos: pesos * 100 - 3000, motivo: 'monto de la prueba' },
      anulaTicketId: id, motivoAnulacion: MOTIVO, devolucionMetodo: metodo, totalEsperadoCentavos: pesos * 100,
    }).set('Idempotency-Key', key);
  /** Cuatro meses de Ana ($360) con tarjeta: la suspensión puede devolver hasta eso. */
  const pagaMeses = async () => {
    const api = x.e.api('caja.norte');
    const r = await api.post(`${V}/tickets`, await conDesde(api, { titularId: x.e.ids.titulares.ana, renglones: [{ tagId: tagAna, esquema: 'mensual', meses: 4 }], metodo: 'tarjeta', totalEsperadoCentavos: 36_000 })).set('Idempotency-Key', `m-${++llave}`);
    expect(que(r)).toBe('ok');
  };
  const suspende = (centavos: number, metodo: string): PromiseLike<R> =>
    x.e.api('admin.demo').post(`${V}/tags/${tagAna}/solicitar-suspension`, { motivo: MOTIVO, reembolso: { montoCentavos: centavos, metodo, sugeridoCentavos: 36_000 } });
  /** Lo que hay, según el corte de hoy («Esperado en caja»). */
  const hay = async (): Promise<number> => (await h.dia(x.hoy)).esperadoCentavos;
  const estado = async () =>
    (await x.db.query(
      `SELECT (SELECT count(*) FROM gastos)::int AS gastos, (SELECT count(*) FROM tickets)::int AS tickets, (SELECT count(*) FROM tickets WHERE estado = 'anulado')::int AS anulados,
              (SELECT count(*) FROM devoluciones_ticket)::int AS devoluciones, (SELECT count(*) FROM reembolsos)::int AS reembolsos, (SELECT count(*) FROM solicitudes)::int AS solicitudes,
              (SELECT count(*) FROM bitacora)::int AS bitacora, (SELECT jsonb_object_agg(serie, siguiente) FROM series_folio WHERE privada_id = $1) AS folios,
              (SELECT to_jsonb(t) FROM tags t WHERE id = $2) AS tag`, [x.norte, tagAna])).rows[0];
  /** Un corte de ayer que deja `centavos` en la caja. */
  const conCaja = (centavos: number) => h.cierra(ayer, centavos, 0, centavos);

  it('1 y 5: con $500, un gasto de $500.01 es 422 y no deja nada; el de $500 pasa y deja $0; la cifra no va al cajero', async () => {
    await conCaja(50_000);
    const antes = await estado();
    for (const u of ['admin.demo', 'super.norte', 'caja.norte']) {
      const r = await gasto(50_001, u);
      expect(que(r)).toBe(FALTA);
      expect(r.body.mensaje).toBe('No hay suficiente efectivo en la caja para este gasto. Un administrador puede meter dinero con «Meter o quitar dinero hoy».');
      expect(r.body.detalles).toEqual(u === 'caja.norte' ? undefined : { maximoCentavos: 50_000, cierreFecha: ayer });
    }
    expect(await estado()).toEqual(antes);
    expect(que(await gasto(50_000, 'caja.norte'))).toBe('ok');
    expect(await hay()).toBe(0);
    expect(que(await gasto(1))).toBe(FALTA);
  });

  it('2: devolución, sobrante y reembolso: 422 en efectivo sin tocar nada; por transferencia sí', async () => {
    const [a, b] = [await x.cobrar(500, 'tarjeta'), await x.cobrar(500, 'tarjeta')];
    await pagaMeses();
    await conCaja(20_000);
    const antes = await estado();
    const enEfectivo = [await anula(a.id, 30_000, 'efectivo'), await recobra(b.id, 200, 'efectivo', undefined, 'super.norte'), await suspende(30_000, 'efectivo')];
    expect(enEfectivo.map(que)).toEqual([FALTA, FALTA, FALTA]);
    for (const r of enEfectivo) {
      expect(r.body.mensaje).toContain('Devuélvela por transferencia');
      expect(r.body.detalles).toEqual({ maximoCentavos: 20_000, cierreFecha: ayer });
    }
    const cajero = await recobra(b.id, 200, 'efectivo');
    expect([que(cajero), cajero.body.detalles]).toEqual([FALTA, undefined]);
    expect(await estado()).toEqual(antes);
    expect([await anula(a.id, 30_000, 'transferencia'), await recobra(b.id, 200, 'transferencia'), await suspende(30_000, 'transferencia')].map(que)).toEqual(['ok', 'ok', 'ok']);
    expect(await hay()).toBe(20_000);
  });

  it('2: el sobrante al sustituir un ticket ya anulado (sin «Anular y cobrar de nuevo») sigue la misma regla', async () => {
    const t = await x.cobrar(500, 'tarjeta');
    expect(que(await anula(t.id, 0, 'efectivo'))).toBe('ok');
    await conCaja(20_000);
    expect(que(await x.enviar(200, 'efectivo', { sustituye: t.id, devolucionMetodo: 'efectivo' }))).toBe(FALTA);
    expect(que(await x.enviar(300, 'efectivo', { sustituye: t.id, devolucionMetodo: 'efectivo' }))).toBe('ok');
    expect(await hay()).toBe(0);
  });

  it('3: lo que hay es el «Esperado en caja» de hoy, con días sin cerrar, ajuste y corrección', async () => {
    const maximo = async () => (await gasto(99_000_000)).body.detalles.maximoCentavos;
    const id = await h.cierra(anteayer, 110_000, 0, 110_000);
    await h.ticket(ayer, 25_000);
    await h.gasto(ayer, 5_000);
    await x.cobrar(70);
    expect([await maximo(), await hay()]).toEqual([137_000, 137_000]);
    expect(que(await h.ajusta(id, -10_000))).toBe('ok');
    expect([await maximo(), await hay()]).toEqual([127_000, 127_000]);
    expect(que(await h.corrige(id, 50_000))).toBe('ok');
    expect([await maximo(), await hay()]).toEqual([177_000, 177_000]);
  });

  it('4 (SCRUM-82, AC-9): sin cortes ni caja inicial, nada sale en efectivo y no queda nada; cobrar y devolver por transferencia sí', async () => {
    const [a, b, c] = [await x.cobrar(500, 'tarjeta'), await x.cobrar(500, 'tarjeta'), await x.cobrar(500, 'tarjeta')];
    await pagaMeses();
    await x.db.query('DELETE FROM cajas_iniciales');
    expect(que(await anula(c.id, 100, 'efectivo', 'caja.norte'))).toBe('ok'); // solo la pide
    const antes = await estado();
    const [{ id }] = (await x.db.query("SELECT id FROM solicitudes WHERE estado = 'pendiente'")).rows;
    const aprobar = (cuerpo: object): PromiseLike<R> => x.e.api('admin.demo').post(`${V}/solicitudes/${id}/aprobar`, cuerpo);
    const rs = [await gasto(1, 'caja.norte'), await anula(a.id, 1, 'efectivo'), await recobra(b.id, 499, 'efectivo'), await suspende(1, 'efectivo'), await aprobar({})];
    expect(rs.map(que)).toEqual(Array(5).fill('422 CAJA_SIN_CONFIGURAR'));
    for (const r of rs) expect([r.body.mensaje, r.body.detalles]).toEqual([expect.stringContaining('Configuración › Caja'), undefined]);
    expect(await estado()).toEqual(antes);
    expect((await x.db.query('SELECT estado FROM solicitudes WHERE id = $1', [id])).rows).toEqual([{ estado: 'pendiente' }]);
    expect(que(await x.enviar(30))).toBe('ok');
    const porTransferencia = [await anula(a.id, 100, 'transferencia'), await recobra(b.id, 200, 'transferencia'), await suspende(100, 'transferencia'), await aprobar({ devolucion: { montoCentavos: 100, metodo: 'transferencia' } })];
    expect(porTransferencia.map(que)).toEqual(Array(4).fill('ok'));
  });

  it('4: una caja que ya está en negativo rechaza toda salida en efectivo, y sí deja cobrar, cancelar un gasto y meter dinero', async () => {
    const [a, b] = [await x.cobrar(500, 'tarjeta'), await x.cobrar(500, 'tarjeta')];
    await pagaMeses();
    const corte = await conCaja(10_000);
    const g = await gasto(5_000);
    await h.gasto(x.hoy, 20_000);
    expect(await hay()).toBe(-15_000);
    const rs = [await gasto(1), await anula(a.id, 1, 'efectivo'), await recobra(b.id, 499, 'efectivo', undefined, 'super.norte'), await suspende(1, 'efectivo')];
    expect(rs.map((r) => [que(r), r.body.detalles.maximoCentavos])).toEqual(rs.map(() => [FALTA, 0]));
    expect(que(await x.enviar(30))).toBe('ok');
    expect(que(await x.e.api('admin.demo').post(`${V}/gastos/${g.body.id}/solicitar-cancelacion`, { motivo: MOTIVO }))).toBe('ok');
    expect(que(await h.ajusta(corte, 50_000))).toBe('ok');
    expect(await hay()).toBe(43_000);
  });

  it('7: aprobar en efectivo sin dinero es 422 y la solicitud sigue pendiente; por transferencia se aprueba', async () => {
    const t = await x.cobrar(500, 'tarjeta');
    await conCaja(10_000);
    const s = await anula(t.id, 30_000, 'efectivo', 'caja.norte');
    expect(que(s)).toBe('ok');
    const antes = await estado();
    const [{ id }] = (await x.db.query("SELECT id FROM solicitudes WHERE estado = 'pendiente'")).rows;
    const aprobar = (cuerpo: object): PromiseLike<R> => x.e.api('admin.demo').post(`${V}/solicitudes/${id}/aprobar`, cuerpo);
    expect(que(await aprobar({}))).toBe(FALTA);
    expect(await estado()).toEqual(antes);
    expect((await x.db.query('SELECT estado FROM solicitudes')).rows).toEqual([{ estado: 'pendiente' }]);
    expect(que(await aprobar({ devolucion: { montoCentavos: 30_000, metodo: 'transferencia' } }))).toBe('ok');
    expect(que(await aprobar({}))).not.toContain('EFECTIVO_INSUFICIENTE');
    expect(await hay()).toBe(10_000);
  });

  it('8: un día atrasado no se cierra si dejaría la caja en negativo; con el retiro correcto, sí', async () => {
    await h.cierra(anteayer, 150_000, 0, 150_000);
    await h.gasto(x.hoy, 130_000);
    const mal = await h.cerrar(await h.cuerpoCierre(ayer, 150_000, 150_000));
    expect(que(mal)).toBe(FALTA);
    expect(mal.body.mensaje).toContain('Este corte dejaría la caja en negativo');
    expect((await x.db.query('SELECT count(*)::int AS n FROM cierres_caja')).rows[0].n).toBe(1);
    await h.cierra(ayer, 150_000, 20_000);
    expect(await hay()).toBe(0);
  });

  describe('a la vez', () => {
    it('1: $1,000 y dos gastos de $600: pasa uno y quedan $400', async () => {
      await conCaja(100_000);
      expect((await h.enFila([() => gasto(60_000), () => gasto(60_000)], 'efectivo')).map(que)).toEqual(['ok', FALTA]);
      expect(await hay()).toBe(40_000);
    });

    it('2: $1,000 y ocho salidas distintas de $300: pasan tres y quedan $100', async () => {
      const ts = [];
      for (let i = 0; i < 5; i++) ts.push(await x.cobrar(i < 3 ? 300 : 500, 'tarjeta'));
      await pagaMeses();
      await conCaja(100_000);
      const rs = await Promise.all([
        suspende(30_000, 'efectivo'), gasto(30_000), recobra(ts[3].id, 200, 'efectivo'), anula(ts[0].id, 30_000, 'efectivo'),
        gasto(30_000), anula(ts[1].id, 30_000, 'efectivo'), recobra(ts[4].id, 200, 'efectivo'), anula(ts[2].id, 30_000, 'efectivo'),
      ]);
      expect(rs.map(que).sort()).toEqual([...Array(5).fill(FALTA), 'ok', 'ok', 'ok']);
      expect(await hay()).toBe(10_000);
    });

    it.each(['gasto', 'devolución'])('3: un gasto y una devolución con dinero para uno; gana %s', async (gana) => {
      const t = await x.cobrar(500, 'tarjeta');
      await conCaja(50_000);
      const [g, d] = [() => gasto(30_000), () => anula(t.id, 30_000, 'efectivo')];
      expect((await h.enFila(gana === 'gasto' ? [g, d] : [d, g], 'efectivo')).map(que)).toEqual(['ok', FALTA]);
      expect(await hay()).toBe(20_000);
    });

    it('4 y 6: el mismo gasto dos veces, con dinero para uno: la misma respuesta y una sola fila; también si se reintenta después', async () => {
      await conCaja(50_000);
      const [a, b] = await h.enFila([() => gasto(50_000, 'caja.norte', 'misma'), () => gasto(50_000, 'caja.norte', 'misma')], 'efectivo');
      expect([que(a), que(b), b.body]).toEqual(['ok', 'ok', a.body]);
      const c = await gasto(50_000, 'caja.norte', 'misma');
      expect([que(c), c.body]).toEqual(['ok', a.body]);
      expect(await estado()).toMatchObject({ gastos: 1 });
      expect(await hay()).toBe(0);
    });

    it('4 y 6: «Anular y cobrar de nuevo» dos veces con la misma llave, con dinero para uno: el mismo ticket', async () => {
      const t = await x.cobrar(500, 'tarjeta');
      await conCaja(30_000);
      const [a, b] = await h.enFila([() => recobra(t.id, 200, 'efectivo', 'misma-r'), () => recobra(t.id, 200, 'efectivo', 'misma-r')], 'efectivo');
      expect([que(a), que(b), b.body]).toEqual(['ok', 'ok', a.body]);
      expect(await estado()).toMatchObject({ tickets: 2, anulados: 1, devoluciones: 1 });
      expect(await hay()).toBe(0);
    });

    it.each(['ajuste', 'corrección', 'cierre atrasado', 'cierre de hoy'].flatMap((o) => [[o, 'gasto'], [o, o]]))('5: un gasto y %s; gana %s: nunca en negativo', async (otra, gana) => {
      const id = await h.cierra(otra === 'cierre atrasado' ? anteayer : ayer, 160_000, 0, 160_000);
      const correccion = await h.cuerpo(id, -60_000);
      const cierre = otra.startsWith('cierre') ? await h.cuerpoCierre(otra === 'cierre de hoy' ? x.hoy : ayer, 160_000, 60_000) : {};
      const contra: Record<string, () => PromiseLike<R>> = {
        ajuste: () => h.ajusta(id, -60_000), corrección: () => h.guarda(id, correccion), 'cierre atrasado': () => h.cerrar(cierre), 'cierre de hoy': () => h.cerrar(cierre),
      };
      const [g, o] = [() => gasto(110_000), contra[otra]];
      const rs = (await h.enFila(gana === 'gasto' ? [g, o] : [o, g])).map(que);
      const pierde = otra === 'cierre de hoy' ? (gana === 'gasto' ? '409 CIFRAS_CAMBIARON' : '409 DIA_CERRADO') : FALTA;
      expect(rs).toEqual(['ok', pierde]);
      const d = await h.dia(x.hoy);
      expect(d.cierre?.saldoAContinuarCentavos ?? d.esperadoCentavos).toBe(gana === 'gasto' ? 50_000 : 100_000);
    });

    it('6: veinte cobros en efectivo con cinco gastos: todos los cobros pasan', async () => {
      await conCaja(100_000);
      const cobros = Array.from({ length: 20 }, () => x.enviar(30) as PromiseLike<R>);
      const gastos = Array.from({ length: 5 }, () => gasto(20_000));
      expect((await Promise.all(cobros)).map(que)).toEqual(Array(20).fill('ok'));
      expect((await Promise.all(gastos)).map(que)).toEqual(Array(5).fill('ok'));
      expect(await hay()).toBe(60_000);
    });

    it('8: con el candado `efectivo:` tomado por otra transacción, un cobro en efectivo, uno que sustituye sin devolver en efectivo y una devolución por transferencia terminan', async () => {
      const [a, b] = [await x.cobrar(500, 'tarjeta'), await x.cobrar(500, 'tarjeta')];
      await conCaja(100_000);
      const tx = new Client({ connectionString: x.e.base.urlAdmin });
      await tx.connect();
      try {
        await tx.query('BEGIN');
        await tx.query("SELECT pg_advisory_xact_lock(hashtext('efectivo:' || $1::text))", [x.norte]);
        expect([await x.enviar(100), await recobra(a.id, 200, 'transferencia'), await anula(b.id, 50_000, 'transferencia')].map(que)).toEqual(['ok', 'ok', 'ok']);
      } finally {
        await tx.query('ROLLBACK');
        await tx.end();
      }
    });
  });
});
