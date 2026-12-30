import type { EntityManager } from 'typeorm';
import { mezclaMetodos } from '../src/modulos/proyecciones/consultas';
import { esperarBloqueo, textoPdf } from './arnes';
import { type Cifras, prepararDevoluciones } from './escenarios/devoluciones';
import { conCajaInicial, contando } from './escenarios/corte';

/**
 * Spec 043, D3: lo que no se devolvió de un ticket anulado se usa en el que lo sustituye; se cobra la diferencia o se devuelve lo que sobra.
 * Montos en pesos; «lunes» es hace 47 horas y «miércoles», hoy.
 */
const dia = (x: Partial<Cifras>): Cifras => ({ efectivo: 0, devueltoEfectivo: 0, caja: 0, ingresos: {}, devoluciones: {}, granTotal: 0, ingresosDelDia: 0, ...x });

describe('saldo del anulado en el ticket nuevo (spec 043, D3)', () => {
  let x: Awaited<ReturnType<typeof prepararDevoluciones>>;
  beforeAll(async () => {
    x = await prepararDevoluciones();
  });
  beforeEach(() => x.limpiar());
  afterAll(() => x.cerrar());

  const detalle = async (id: string) => (await x.e.api('admin.demo').get(`${x.V}/tickets/${id}`)).body;
  const pdf = async (id: string, formato = '80mm') => textoPdf((await x.e.api('admin.demo').get(`${x.V}/tickets/${id}/pdf?formato=${formato}`).buffer(true).parse((res, cb) => {
    const trozos: Buffer[] = [];
    res.on('data', (c: Buffer) => trozos.push(c));
    res.on('end', () => cb(null, Buffer.concat(trozos)));
  })).body as Buffer);
  /** Un ticket de $540 cobrado el lunes y anulado hoy devolviendo `pesos`. */
  const anulado = async (pesos: number, metodo?: string, total = 540): Promise<{ id: string; folio: number }> => {
    const t = await x.cobrar(total);
    await x.alLunes(t.id);
    await x.anular(t.id, pesos, metodo);
    return t;
  };

  const lunes = dia({ efectivo: 540, caja: 540, ingresos: { efectivo: 540 }, granTotal: 540, ingresosDelDia: 540 });
  it.each<[string, number, number, string, string | undefined, object, Cifras, number]>([
    ['devuelve $40, nuevo de $500 (ejemplo del Chief)', 40, 500, 'efectivo', undefined, { saldoAFavorCentavos: 50_000, saldoAplicadoCentavos: 50_000, porCobrarCentavos: 0, porDevolverCentavos: 0 },
      dia({ devueltoEfectivo: 40, caja: -40, devoluciones: { efectivo: -40 }, granTotal: -40 }), 500],
    ['devuelve 0, nuevo de $600', 0, 600, 'efectivo', undefined, { saldoAFavorCentavos: 54_000, saldoAplicadoCentavos: 54_000, porCobrarCentavos: 6_000, porDevolverCentavos: 0 },
      dia({ efectivo: 60, caja: 60, ingresos: { efectivo: 60 }, granTotal: 60, ingresosDelDia: 60 }), 600],
    ['devuelve 0, nuevo de $600 con tarjeta', 0, 600, 'tarjeta', undefined, { porCobrarCentavos: 6_000 }, dia({ ingresos: { tarjeta: 60 }, granTotal: 60, ingresosDelDia: 60 }), 600],
    ['devuelve 0, nuevo de $300', 0, 300, 'efectivo', 'efectivo', { saldoAFavorCentavos: 54_000, saldoAplicadoCentavos: 30_000, porCobrarCentavos: 0, porDevolverCentavos: 24_000 },
      dia({ devueltoEfectivo: 240, caja: -240, devoluciones: { efectivo: -240 }, granTotal: -240 }), 300],
    ['devuelve 0, nuevo de $300, sobrante por transferencia', 0, 300, 'efectivo', 'transferencia', { porDevolverCentavos: 24_000 }, dia({ devoluciones: { transferencia: -240 }, granTotal: -240 }), 300],
    ['devuelve todo, nuevo de $300: se cobra completo', 540, 300, 'efectivo', undefined, { saldoAFavorCentavos: 0, saldoAplicadoCentavos: 0, porCobrarCentavos: 30_000, porDevolverCentavos: 0 },
      dia({ efectivo: 300, devueltoEfectivo: 540, caja: -240, ingresos: { efectivo: 300 }, devoluciones: { efectivo: -540 }, granTotal: -240, ingresosDelDia: 300 }), 300],
  ])('%s', async (nombre, devuelve, nuevo, metodo, devolucionMetodo, previa, esperadoHoy, queda) => {
    const t = await anulado(devuelve, devuelve ? 'efectivo' : undefined);
    const p = await x.previa(nuevo, metodo, { sustituye: t.id });
    expect([p.status, p.body]).toEqual([200, expect.objectContaining({ totalCentavos: nuevo * 100, saldoVenceEn: expect.any(String), ...previa })]);
    const n = await x.cobrar(nuevo, metodo, { sustituye: t.id, devolucionMetodo });
    const [l, h, i] = [await x.cifras(x.lunes), await x.cifras(x.hoy), await x.invariante()];
    console.log(JSON.stringify({ caso: nombre, lunes: l, hoy: h, invariante: i }));
    expect([l, h]).toEqual([lunes, esperadoHoy]);
    expect(i).toEqual({ entroMenosDevuelto: queda, vigentes: queda, sinDevolver: 0 });
    expect(await detalle(n.id)).toMatchObject({ totalCentavos: nuevo * 100, sustituyeA: { folio: t.folio }, ...previa });
  });

  it('cadena 120 ($540) → 121 ($600, +$60) → anulado devolviendo $100 → 122 ($500): entra 540 + 60, sale 100 y quedan 500', async () => {
    const t120 = await anulado(0);
    const t121 = await x.cobrar(600, 'efectivo', { sustituye: t120.id });
    expect(await x.invariante()).toEqual({ entroMenosDevuelto: 600, vigentes: 600, sinDevolver: 0 });
    await x.anular(t121.id, 100, 'efectivo');
    expect(await x.invariante()).toEqual({ entroMenosDevuelto: 500, vigentes: 0, sinDevolver: 500 });
    expect((await detalle(t121.id)).saldoSinDevolver).toMatchObject({ centavos: 50_000, estado: 'disponible' });
    const t122 = await x.cobrar(500, 'efectivo', { sustituye: t121.id });
    const [l, h, i] = [await x.cifras(x.lunes), await x.cifras(x.hoy), await x.invariante()];
    console.log(JSON.stringify({ caso: 'cadena 120-121-122', lunes: l, hoy: h, invariante: i }));
    expect(l).toEqual(lunes);
    expect(h).toEqual(dia({ efectivo: 60, devueltoEfectivo: 100, caja: -40, ingresos: { efectivo: 60 }, devoluciones: { efectivo: -100 }, granTotal: -40, ingresosDelDia: 60 }));
    expect(i).toEqual({ entroMenosDevuelto: 500, vigentes: 500, sinDevolver: 0 });
    // El corte dice qué tickets cuentan solo lo que entró y qué se quedó de cada anulado.
    const c = await x.corte(x.hoy);
    expect(c.ticketsConSaldo).toEqual([
      { folio: t121.folio, metodo: 'efectivo', entroCentavos: 6_000, totalCentavos: 60_000, saldoCentavos: 54_000, sustituyeFolio: t120.folio },
      { folio: t122.folio, metodo: 'efectivo', entroCentavos: 0, totalCentavos: 50_000, saldoCentavos: 50_000, sustituyeFolio: t121.folio },
    ]);
    expect(c.ticketsEfectivo).toBe(1); // el 122 no cobró nada
    expect(c.dineroRetenido).toEqual([
      { folio: t120.folio, cobradoEl: x.lunes, cobradoCentavos: 54_000, devueltoCentavos: 0, quedoCentavos: 54_000, destino: 'usado', folioNuevo: t121.folio },
      { folio: t121.folio, cobradoEl: x.hoy, cobradoCentavos: 60_000, devueltoCentavos: 10_000, quedoCentavos: 50_000, destino: 'usado', folioNuevo: t122.folio },
    ]);
    const r = await x.reporte(x.hoy);
    expect(r.ingresosDelDia.tickets.map((t: Record<string, unknown>) => [t.folio, t.totalCentavos, t.ticketCentavos, t.saldoAplicadoCentavos, t.sustituyeFolio, t.anulado])).toEqual([
      [t121.folio, 6_000, 60_000, 54_000, t120.folio, true], [t122.folio, 0, 50_000, 50_000, t121.folio, false],
    ]);
  });

  it('otro turno: cualquier cajero abre el anulado ajeno que todavía se puede cobrar de nuevo; vigente, vencido o ya sustituido siguen en 404', async () => {
    const otra = (id: string) => x.e.api('caja2.norte').get(`${x.V}/tickets/${id}`);
    const t = await x.cobrar(540); // de caja.norte
    expect((await otra(t.id)).status).toBe(404); // vigente
    await x.anular(t.id, 0);
    const r = await otra(t.id);
    expect([r.status, r.body.saldoSinDevolver]).toEqual([200, expect.objectContaining({ centavos: 54_000, estado: 'disponible' })]);
    const vence = (horas: string) => x.db.query('UPDATE tickets SET anulado_en = now() - $2::interval WHERE id = $1', [t.id, horas]);
    await vence('24 hours 1 minute');
    expect((await otra(t.id)).status).toBe(404);
    await vence('23 hours 59 minutes');
    expect((await otra(t.id)).status).toBe(200);
    const n = await x.cobrar(540, 'efectivo', { sustituye: t.id }, 'caja2.norte');
    expect((await otra(t.id)).status).toBe(404); // ya sustituido
    expect((await otra(n.id)).body.sustituyeA).toMatchObject({ folio: t.folio, puedeVerlo: false });
    const enlace = async () => (await x.e.api('caja.norte').get(`${x.V}/tickets/${t.id}`)).body.sustituidoPor;
    expect(await enlace()).toMatchObject({ folio: n.folio, puedeVerlo: false });
    await x.anular(n.id, 0); // el que lo sustituyó ahora también se puede cobrar de nuevo
    expect(await enlace()).toMatchObject({ folio: n.folio, puedeVerlo: true });
    expect((await x.e.api('caja.norte').get(`${x.V}/tickets/${n.id}`)).status).toBe(200);
    // La lista sigue siendo solo la propia.
    expect((await x.e.api('caja2.norte').get(`${x.V}/tickets`)).body.items.map((f: { folio: number }) => f.folio)).toEqual([n.folio]);
  });

  it('la lista de tickets suma lo mismo que el corte y el reporte del día: 120 de $540 el lunes, 121 de $500 el miércoles; las filas suman el total', async () => {
    const t120 = await anulado(40, 'efectivo');
    const t121 = await x.cobrar(500, 'efectivo', { sustituye: t120.id });
    // Uno de las 23:30 del lunes (hora de la privada) es del lunes, no del día siguiente del servidor.
    const noche = await x.cobrar(100);
    await x.db.query("UPDATE tickets SET creado_en = ($2::date + time '23:30') AT TIME ZONE 'America/Mexico_City' WHERE id = $1", [noche.id, x.lunes]);
    const lista = async (q: string) => (await x.e.api('admin.demo').get(`${x.V}/tickets?${q}`)).body;
    for (const [d, pesos, filas] of [
      [x.lunes, 640, [[t120.folio, 'anulado', 54_000, 54_000], [noche.folio, 'vigente', 10_000, 10_000]]],
      [x.hoy, 0, [[t121.folio, 'vigente', 50_000, 0]]],
    ] as [string, number, unknown[][]][]) {
      const l = await lista(`desde=${d}&hasta=${d}`);
      const c = await x.cifras(d);
      expect([d, l.totalCentavos / 100, c.efectivo, c.ingresosDelDia]).toEqual([d, pesos, pesos, pesos]);
      const vistas = l.items.map((f: Record<string, unknown>) => [f.folio, f.estado, f.totalCentavos, f.entroCentavos]).sort((p: number[], q: number[]) => p[0] - q[0]);
      expect(vistas).toEqual(filas);
      expect(l.items.reduce((s: number, f: { entroCentavos: number }) => s + f.entroCentavos, 0)).toBe(l.totalCentavos);
    }
    const todas = await lista(`privada=todas&desde=${x.lunes}&hasta=${x.hoy}`);
    expect([todas.totalCentavos, todas.totalesPorPrivada.find((p: { privadaId: string }) => p.privadaId === x.norte)]).toEqual([64_000, expect.objectContaining({ tickets: 3, totalCentavos: 64_000 })]);
    expect(todas.totalesPorPrivada.reduce((n: number, p: { tickets: number }) => n + p.tickets, 0)).toBe(todas.cantidad);
    // Un anulado de antes de la 043 no cuenta, como en el corte.
    await x.db.query('UPDATE tickets SET conserva_cobro = false WHERE id = $1', [t120.id]);
    expect(await lista(`desde=${x.lunes}&hasta=${x.lunes}`)).toMatchObject({ totalCentavos: 10_000, items: expect.arrayContaining([expect.objectContaining({ folio: t120.folio, entroCentavos: 0 })]) });
  });

  it('la mezcla por método de la proyección no cuenta lo devuelto: se descuenta del método con que se cobró, también por la cadena', async () => {
    const mezcla = async () => {
      const m = { query: async (sql: string, params: unknown[]) => (await x.db.query(sql, params)).rows } as unknown as EntityManager;
      const r = await mezclaMetodos(m, x.norte, 'America/Mexico_City', x.hoy);
      const suma: Record<string, number> = {};
      for (const y of [r.ytd, r.anioAnterior]) for (const [k, v] of Object.entries(y)) suma[k] = (suma[k] ?? 0) + (v as number) / 100; // el lunes puede ser del año anterior
      return Object.fromEntries(Object.entries(suma).filter(([, v]) => v !== 0));
    };
    const t120 = await x.cobrar(540, 'tarjeta');
    await x.alLunes(t120.id);
    expect(await mezcla()).toEqual({ tarjeta: 540 });
    await x.anular(t120.id, 40, 'transferencia');
    expect(await mezcla()).toEqual({ tarjeta: 500 });
    // 121 de $600: entran $100 en efectivo. Al anularlo devolviendo $150 salen esos $100 y $50 de los que venían de la tarjeta.
    const t121 = await x.cobrar(600, 'efectivo', { sustituye: t120.id });
    expect(await mezcla()).toEqual({ tarjeta: 500, efectivo: 100 });
    await x.anular(t121.id, 150, 'efectivo');
    expect(await mezcla()).toEqual({ tarjeta: 450 });
    // 122 de $300: el sobrante de $150 también sale de la tarjeta.
    await x.cobrar(300, 'efectivo', { sustituye: t121.id, devolucionMetodo: 'efectivo' });
    expect(await mezcla()).toEqual({ tarjeta: 300 });
  });

  it('cerrar el día con un sobrante: el snapshot cuadra y el corte dice de dónde salió', async () => {
    const t = await anulado(0);
    const n = await x.cobrar(300, 'efectivo', { sustituye: t.id, devolucionMetodo: 'efectivo' });
    const previo = (await x.corte(x.hoy));
    expect(previo.reembolsos).toEqual([expect.objectContaining({ tipo: 'sobrante', concepto: `Sobrante del ticket ${t.folio}, al cobrar el ${n.folio}`, montoCentavos: 24_000, ticketFolios: [t.folio], ticketFecha: x.lunes, autorizoPor: expect.objectContaining({ nombre: 'caja.norte' }) })]); // quién lo entregó
    expect((await x.reporte(x.hoy)).reembolsosDelDia).toEqual(previo.reembolsos);
    const reporte = await x.e.api('admin.demo').get(`${x.V}/reportes/cierre/pdf?fecha=${x.hoy}`).buffer(true).parse((res, cb) => {
      const trozos: Buffer[] = [];
      res.on('data', (c: Buffer) => trozos.push(c));
      res.on('end', () => cb(null, Buffer.concat(trozos)));
    });
    expect(textoPdf(reporte.body as Buffer)).toContain('Entregó caja.norte');
    const r = await x.e.api('admin.demo').post(`${x.V}/cierres`, contando(await conCajaInicial(x.db, x.norte, { fecha: x.hoy, saldoInicialCentavos: 100_000, esperadoCentavos: 76_000, contadoCentavos: 76_000, retiroBancoCentavos: 0 })));
    expect([r.status, r.body.efectivoCobradoCentavos, r.body.reembolsosEfectivoCentavos, r.body.esperadoCentavos, r.body.ticketsEfectivo]).toEqual([201, 0, 24_000, 76_000, 0]);
  });

  it('un sobrante sin método o con la caja de hoy cerrada (en efectivo o por transferencia) se rechaza y no queda nada; el saldo sigue disponible', async () => {
    const t = await anulado(0);
    const foto = async () => (await x.db.query('SELECT (SELECT count(*)::int FROM tickets) AS t, (SELECT count(*)::int FROM devoluciones_ticket) AS d, (SELECT sum(siguiente)::int FROM series_folio) AS f, (SELECT count(*)::int FROM bitacora) AS b')).rows[0];
    let antes = await foto();
    const sin = await x.enviar(300, 'efectivo', { sustituye: t.id });
    expect([sin.status, sin.body.codigo]).toEqual([422, 'METODO_REQUERIDO']);
    expect(await foto()).toEqual(antes);
    expect((await x.e.api('admin.demo').post(`${x.V}/cierres`, contando(await conCajaInicial(x.db, x.norte, { fecha: x.hoy, saldoInicialCentavos: 0, esperadoCentavos: 0, contadoCentavos: 0, retiroBancoCentavos: 0 })))).status).toBe(201);
    antes = await foto();
    for (const metodo of ['efectivo', 'transferencia']) {
      const r = await x.enviar(300, 'efectivo', { sustituye: t.id, devolucionMetodo: metodo });
      expect([metodo, r.status, r.body.codigo]).toEqual([metodo, 409, 'DIA_CERRADO']);
    }
    expect(await foto()).toEqual(antes);
    expect((await detalle(t.id)).saldoSinDevolver).toMatchObject({ centavos: 54_000, estado: 'disponible' });
    // Si no sobra nada, sí se cobra: entra como movimiento posterior lo que se pagó.
    const n = await x.cobrar(600, 'efectivo', { sustituye: t.id });
    expect((await x.corte(x.hoy)).movimientosPosteriores.map((m: Record<string, unknown>) => [m.tipo, m.folio, m.montoCentavos, m.efectoCentavos])).toEqual([['ticket_cobrado', n.folio, 6_000, 6_000]]);
  });

  it('dos cajas a la vez con el mismo saldo: una lo usa y la otra recibe 409; el sobrante sale una sola vez, y la misma llave no lo repite', async () => {
    const t = await anulado(0);
    await x.db.query('BEGIN');
    let enCurso: Promise<{ status: number; body: { codigo?: string; id: string } }>[] = [];
    try {
      await x.db.query("SELECT 1 FROM series_folio WHERE privada_id = $1 AND serie = 'ticket' FOR UPDATE", [x.norte]);
      enCurso = ['par-a', 'par-b'].map((k) => Promise.resolve(x.enviar(300, 'efectivo', { sustituye: t.id, devolucionMetodo: 'efectivo' }, k)));
      await esperarBloqueo(x.db, 2);
    } finally {
      await x.db.query('COMMIT');
    }
    const r = await Promise.all(enCurso);
    expect(r.map((y) => [y.status, y.body.codigo]).sort()).toEqual([[201, undefined], [409, 'TICKET_YA_SUSTITUIDO']]);
    const gano = r[0].status === 201 ? 'par-a' : 'par-b';
    const otra = await x.enviar(300, 'efectivo', { sustituye: t.id, devolucionMetodo: 'efectivo' }, gano);
    expect([otra.status, otra.body.id]).toEqual([201, r.find((y) => y.status === 201)?.body.id]);
    expect((await x.cifras(x.hoy)).devueltoEfectivo).toBe(240);
    expect(await x.invariante()).toEqual({ entroMenosDevuelto: 300, vigentes: 300, sinDevolver: 0 });
  });

  it('si quien aprueba corrige el monto, el saldo es el suyo', async () => {
    const t = await x.cobrar(540);
    const s = await x.e.api('caja.norte').post(`${x.V}/tickets/${t.id}/solicitar-anulacion`, { motivo: 'x', devolucion: { montoCentavos: 54_000, metodo: 'efectivo' } });
    expect((await x.e.api('super.norte').post(`${x.V}/solicitudes/${s.body.solicitudId}/aprobar`, { devolucion: { montoCentavos: 4_000, metodo: 'efectivo' } })).status).toBe(200);
    expect((await x.previa(500, 'efectivo', { sustituye: t.id })).body).toMatchObject({ saldoAFavorCentavos: 50_000, porCobrarCentavos: 0 });
  });

  it('el saldo vencido no se usa ni se devuelve; sin la liga nunca aparece; un anulado de antes de la 043 o en línea no tiene', async () => {
    const t = await anulado(40, 'efectivo');
    const normal = (await x.previa(500)).body;
    for (const c of ['saldoAFavorCentavos', 'saldoAplicadoCentavos', 'porCobrarCentavos', 'porDevolverCentavos', 'saldoVenceEn']) expect([c, c in normal]).toEqual([c, false]);
    expect(await x.cobrar(500)).toBeDefined(); // cobro normal: paga completo
    expect((await x.cifras(x.hoy)).efectivo).toBe(500);
    await x.db.query("UPDATE tickets SET anulado_en = now() - interval '48 hours 1 minute' WHERE id = $1", [t.id]);
    expect((await x.previa(500, 'efectivo', { sustituye: t.id })).body.codigo).toBe('SUSTITUCION_FUERA_DE_PLAZO');
    expect((await detalle(t.id)).saldoSinDevolver).toMatchObject({ centavos: 50_000, estado: 'perdido' });

    const viejo = await x.cobrar(540);
    await x.db.query("UPDATE tickets SET estado = 'anulado', anulado_en = now(), anulado_por = cajero_id, anulado_autorizo_por = cajero_id, anulado_motivo = 'viejo' WHERE id = $1", [viejo.id]);
    const linea = await x.cobrar(540);
    // El autor de un ticket es fijo (trigger): el pago en línea anulado se arma sin él.
    await x.db.query('SET session_replication_role = replica');
    await x.db.query("UPDATE tickets SET metodo = 'en_linea', autor_sistema = 'pasarela', cajero_id = NULL, estado = 'anulado', anulado_en = now() - interval '30 days', anulado_por = $2, anulado_autorizo_por = $2, anulado_motivo = 'x' WHERE id = $1", [linea.id, x.e.ids.usuarios['admin.demo']]);
    await x.db.query('SET session_replication_role = DEFAULT');
    for (const [id, vence] of [[viejo.id, expect.any(String)], [linea.id, null]]) {
      expect((await x.previa(300, 'efectivo', { sustituye: id as string })).body).toMatchObject({ saldoAFavorCentavos: 0, porCobrarCentavos: 30_000, porDevolverCentavos: 0, saldoVenceEn: vence });
      expect((await detalle(id as string)).saldoSinDevolver).toBeNull();
    }
  });

  it('impresos (80 mm y carta), detalle e historial del ticket nuevo y del anulado', async () => {
    const [a, b, c] = [await anulado(40, 'efectivo'), await anulado(40, 'efectivo'), await anulado(540, 'transferencia')];
    expect(await pdf(a.id)).toContain('Total$540.00Devuelto en efectivo$40.00');
    expect(await pdf(a.id)).not.toMatch(/Pasó al ticket|Sustituido por|a favor/);
    const pago = await x.cobrar(600, 'efectivo', { sustituye: a.id });
    const devuelto = await x.cobrar(300, 'efectivo', { sustituye: b.id, devolucionMetodo: 'efectivo' });
    const completo = await x.cobrar(300, 'tarjeta', { sustituye: c.id });
    for (const f of ['80mm', 'carta']) {
      const [pa, pb, pc] = [await pdf(pago.id, f), await pdf(devuelto.id, f), await pdf(completo.id, f)];
      expect(pa).toContain(`Folio${pago.folio}Sustituye al ticket${a.folio}`);
      expect(pa).toContain(`Total$600.00Saldo del ticket ${a.folio}-$500.00Pagado$100.00`);
      expect(pa).toContain('Método de pagoEfectivo');
      expect(pb).toContain('Método de pagoSaldo a favor');
      expect(pb).toContain(`Total$300.00Saldo del ticket ${b.folio}-$500.00Devuelto en efectivo$200.00`);
      expect(pc).toContain('Método de pagoTarjeta'); // se devolvió todo: un cobro normal con la liga
      expect(pc).not.toContain('Saldo del ticket');
      const viejo = await pdf(a.id, f);
      expect(viejo).toContain(`Folio${a.folio}Sustituido por el ticket${pago.folio}`);
      expect(viejo).toContain(`Total$540.00Devuelto en efectivo$40.00Pasó al ticket ${pago.folio}$500.00`);
      expect(await pdf(c.id, f)).toContain('Devuelto por transferencia$540.00');
    }
    expect(await detalle(devuelto.id)).toMatchObject({ saldoAFavorCentavos: 50_000, saldoAplicadoCentavos: 30_000, porCobrarCentavos: 0, porDevolverCentavos: 20_000, devolucionSobrante: { montoCentavos: 20_000, metodo: 'efectivo', en: expect.any(String) } });
    expect(await detalle(b.id)).toMatchObject({ devolucion: { montoCentavos: 4_000, metodo: 'efectivo' }, saldoSinDevolver: { centavos: 50_000, estado: 'usado' }, sustituidoPor: { folio: devuelto.folio }, plazoCobrarDeNuevo: null });
    const frases = (await x.e.api('admin.demo').get(`${x.V}/titulares/${x.e.ids.titulares.ana}/historial?tipo=tickets&tamano=200`)).body.items.map((m: { frase: string }) => m.frase);
    expect(frases).toEqual(expect.arrayContaining([
      `Ticket ${pago.folio} emitido, sustituye al ticket ${a.folio} y usa $500.00 de él`,
      `Ticket ${devuelto.folio} emitido, sustituye al ticket ${b.folio} y usa $300.00 de él; se devolvieron $200.00 en efectivo`,
      `Ticket ${completo.folio} emitido, sustituye al ticket ${c.folio}`, `Ticket ${c.folio} anulado, se devolvieron $540.00 por transferencia`,
    ]));
  });
});
