import { Client } from 'pg';
import { herramientas, prepararCorreccion } from './escenarios/correccion';
import { prepararDevoluciones } from './escenarios/devoluciones';
import { conCajaInicial } from './escenarios/corte';

/**
 * Spec 057, E1: corregir un corte a la vez que otra corrección, un cierre, un ajuste o dinero que entra o sale. `enFila` forma las peticiones detrás
 * del candado `cierre:` en el orden dado, así cada carrera se prueba con los dos ganadores. Datos inventados.
 */
const V = '/api/v1';
const [D1, D2, HOY] = ['2026-12-01', '2026-12-02', '2026-12-05'];
type R = { status: number; body: { codigo?: string } };
const que = (rs: R[]) => rs.map((r) => (r.status < 300 ? r.status : `${r.status} ${r.body.codigo}`));

describe('corregir cortes a la vez que otra cosa (spec 057, E1)', () => {
  let x: Awaited<ReturnType<typeof prepararCorreccion>>;
  beforeEach(async () => {
    x = await prepararCorreccion();
  });
  afterEach(() => x.cerrarTodo());

  /** El inicial de cada corte es el saldo del anterior más lo que movieron los días sin cerrar; si no, la cadena se rompió. */
  const cadena = async (netos: Record<string, number> = {}) => {
    const cs = (await x.foto()).cortes as Record<string, number>[];
    for (const [i, c] of cs.entries()) {
      if (i > 0) expect([c.fecha, c.saldo_inicial_centavos]).toEqual([c.fecha, cs[i - 1].saldo_a_continuar_centavos + (netos[c.fecha] ?? 0)]);
    }
    return cs;
  };

  it('1: dos correcciones del mismo corte con llaves distintas: un 201 y un 409, también sin formarlas', async () => {
    const uno = await x.cierra(D1, 400_000, 0, 400_000);
    await x.cierra(D2, 400_000);
    const c = await x.cuerpo(uno, -100_000);
    expect(que(await x.enFila([() => x.guarda(uno, c), () => x.guarda(uno, c)]))).toEqual([201, '409 CIFRAS_CAMBIARON']);
    const d = await x.cuerpo(uno, -100_000);
    expect(que(await Promise.all([1, 2, 3, 4].map(() => x.guarda(uno, d)))).sort()).toEqual([201, '409 CIFRAS_CAMBIARON', '409 CIFRAS_CAMBIARON', '409 CIFRAS_CAMBIARON']);
    expect((await x.foto()).correcciones).toBe(2);
    expect((await cadena())[0].saldo_a_continuar_centavos).toBe(200_000);
  });

  it('2: la misma llave dos veces a la vez: una fila y la misma respuesta', async () => {
    const uno = await x.cierra(D1, 400_000, 0, 400_000);
    const c = await x.cuerpo(uno, -100_000);
    const [a, b] = await x.enFila([() => x.guarda(uno, c, 'misma'), () => x.guarda(uno, c, 'misma')]);
    expect([a.status, b.status, b.body]).toEqual([201, 201, a.body]);
    expect(await x.foto()).toMatchObject({ correcciones: 1, bitacora: 1, cortes: [{ saldo_a_continuar_centavos: 300_000, version: 2 }] });
  });

  it.each(['corregir', 'cerrar'])('3 y 7: corregir el último corte y cerrar hoy a la vez, con un día sin cerrar en medio; gana %s y la cadena cuadra', async (gana) => {
    const uno = await x.cierra(D1, 400_000, 0, 400_000);
    await x.ticket(D2, 30_000);
    // La vista previa se pidió sin corte siguiente.
    const v = (await x.vista(uno, -100_000)).body;
    expect(v.siguienteVista).toBeNull();
    const corrige = () => x.guarda(uno, { correccionCentavos: -100_000, desglose: [{ denominacionCentavos: 100_000, cantidad: -1 }], motivo: 'x', versionVista: v.version, siguienteVista: v.siguienteVista });
    const cuerpo = await x.cuerpoCierre(HOY, 430_000);
    const cierra = () => x.cerrar(cuerpo, 'caja.norte');
    const rs = await x.enFila(gana === 'corregir' ? [corrige, cierra] : [cierra, corrige]);
    expect(que(rs)).toEqual([201, '409 CIFRAS_CAMBIARON']);
    expect(await cadena({ [HOY]: 30_000 })).toHaveLength(gana === 'corregir' ? 1 : 2);
    // Quien perdió vuelve a intentar con las cifras nuevas, y sigue cuadrando.
    if (gana === 'corregir') await x.cierra(HOY, 330_000);
    else expect((await x.corrige(uno, -100_000)).status).toBe(201);
    expect(await cadena({ [HOY]: 30_000 })).toMatchObject([{ saldo_a_continuar_centavos: 300_000 }, { saldo_inicial_centavos: 330_000 }]);
  });

  it.each([[0, 1], [1, 0]])('4: corregir un corte y el siguiente a la vez (orden %i, %i): pasa uno, el otro ve 409; reintentado, la cadena cuadra', async (...orden) => {
    const ids = [await x.cierra(D1, 400_000, 0, 400_000), await x.cierra(D2, 400_000)];
    await x.cierra(HOY, 400_000);
    const cuerpos = [await x.cuerpo(ids[0], -100_000), await x.cuerpo(ids[1], -200_000)];
    expect(que(await x.enFila(orden.map((i) => () => x.guarda(ids[i], cuerpos[i]))))).toEqual([201, '409 CIFRAS_CAMBIARON']);
    await cadena();
    expect((await x.corrige(ids[orden[1]], orden[1] === 0 ? -100_000 : -200_000)).status).toBe(201);
    expect(await cadena()).toMatchObject([
      { saldo_a_continuar_centavos: 300_000 }, { saldo_inicial_centavos: 300_000, diferencia_centavos: 100_000, saldo_a_continuar_centavos: 200_000 }, { saldo_inicial_centavos: 200_000, diferencia_centavos: 200_000 },
    ]);
  });

  it('5a: corregir y ajustar a la vez: el segundo ve 409, en los dos órdenes', async () => {
    const uno = await x.cierra(D1, 400_000, 0, 400_000);
    let c = await x.cuerpo(uno, -100_000);
    expect(que(await x.enFila([() => x.ajusta(uno, 5_000), () => x.guarda(uno, c)]))).toEqual([201, '409 CIFRAS_CAMBIARON']);
    c = await x.cuerpo(uno, -100_000);
    // El ajuste sin versión, como lo manda una pestaña de antes.
    expect(que(await x.enFila([() => x.guarda(uno, c), () => x.ajusta(uno, 10_000)]))).toEqual([201, '409 CIFRAS_CAMBIARON']);
    expect((await x.dia(D1)).cierre).toMatchObject({ ajusteSaldoCentavos: 5_000, correccionCentavos: -100_000, saldoAContinuarCentavos: 305_000 });
  });

  it('5b: corregir y pedir un ajuste a la vez: 409 en los dos órdenes', async () => {
    const uno = await x.cierra(D1, 400_000, 0, 400_000);
    const c = await x.cuerpo(uno, -100_000);
    expect(que(await x.enFila([() => x.guarda(uno, c), () => x.ajusta(uno, 5_000, 'super.norte')]))).toEqual([201, '409 CIFRAS_CAMBIARON']);
    const d = await x.cuerpo(uno, -100_000);
    expect(que(await x.enFila([() => x.ajusta(uno, 5_000, 'super.norte', { versionVista: 2 }), () => x.guarda(uno, d)]))).toEqual([201, '409 SOLICITUD_PENDIENTE']);
    expect((await x.dia(D1)).cierre.saldoAContinuarCentavos).toBe(300_000);
  });

  it('5c: corregir y autorizar un ajuste a la vez: el ajuste se autoriza y la corrección ve 409, en los dos órdenes', async () => {
    const uno = await x.cierra(D1, 400_000, 0, 400_000);
    const pide = async (versionVista: number, monto: number) => (await x.ajusta(uno, monto, 'super.norte', { versionVista })).body.ajustePendiente.solicitudId;
    const aprueba = (s: string) => x.e.api('admin.demo').post(`${V}/solicitudes/${s}/aprobar`, {});
    const s1 = await pide(1, 5_000);
    let c = await x.cuerpo(uno, -100_000);
    expect(que(await x.enFila([() => x.guarda(uno, c), () => aprueba(s1)]))).toEqual(['409 SOLICITUD_PENDIENTE', 200]);
    const s2 = await pide(2, 10_000);
    c = await x.cuerpo(uno, -100_000);
    expect(que(await x.enFila([() => aprueba(s2), () => x.guarda(uno, c)]))).toEqual([200, '409 CIFRAS_CAMBIARON']);
    expect((await x.dia(D1)).cierre).toMatchObject({ saldoAContinuarCentavos: 410_000, corregido: false });
  });

  // SCRUM-91: había $2,000; una persona metió $500 y otra $200, las dos sobre el corte recién cerrado. El segundo ajuste borraba al primero.
  it.each([['con la versión que vieron', { versionVista: 1 }], ['sin versión', {}]])('dos ajustes a la vez, %s: uno guarda, el otro ve 409 y no borra nada', async (_, y) => {
    const uno = await x.cierra(D1, 200_000, 0, 200_000);
    const solicitudes = async () => (await x.db.query("SELECT monto_centavos::int AS monto, estado FROM solicitudes WHERE tipo = 'cierre_ajuste' ORDER BY creado_en")).rows;
    expect(que(await x.enFila([() => x.ajusta(uno, 50_000, 'admin.demo', y), () => x.ajusta(uno, 20_000, 'admin.demo', y)]))).toEqual([201, '409 CIFRAS_CAMBIARON']);
    // Al supervisor que vio lo mismo, igual: no queda una solicitud que lo borre al autorizarla.
    expect(que([await x.ajusta(uno, 20_000, 'super.norte', y)])).toEqual(['409 CIFRAS_CAMBIARON']);
    expect((await x.dia(D1)).cierre).toMatchObject({ version: 2, ajusteSaldoCentavos: 50_000, saldoAContinuarCentavos: 250_000 });
    expect(await solicitudes()).toEqual([{ monto: 50_000, estado: 'aprobada' }]);

    // Con las cifras nuevas entran los dos; el supervisor lo pide y el administrador lo autoriza.
    const pide = await x.ajusta(uno, 70_000, 'super.norte', { versionVista: 2 });
    expect(pide.status).toBe(201);
    expect((await x.e.api('admin.demo').post(`${V}/solicitudes/${pide.body.ajustePendiente.solicitudId}/aprobar`, {})).status).toBe(200);
    expect((await x.dia(D1)).cierre).toMatchObject({ version: 3, ajusteSaldoCentavos: 70_000, saldoAContinuarCentavos: 270_000 });
  });

  it('ajustar sin versión: pasa con el corte recién cerrado; si ya se movió, 409 y nada cambia', async () => {
    const uno = await x.cierra(D1, 200_000, 0, 200_000);
    expect(que([await x.ajusta(uno, 50_000)])).toEqual([201]);
    const antes = await x.foto();
    expect(que([await x.ajusta(uno, 20_000), await x.ajusta(uno, 20_000, 'super.norte')])).toEqual(['409 CIFRAS_CAMBIARON', '409 CIFRAS_CAMBIARON']);
    expect(await x.foto()).toEqual(antes);
  });
});

describe('dinero que entra o sale mientras se corrige o se cierra (spec 057, E1)', () => {
  let d: Awaited<ReturnType<typeof prepararDevoluciones>>;
  let h: ReturnType<typeof herramientas>;
  let uno: string;
  let llave = 0;
  const gasta = (monto: number) => d.e.api('caja.norte').post(`${V}/gastos`, { montoCentavos: monto, concepto: 'Prueba' }).set('Idempotency-Key', `cc-${++llave}`);
  const anula = (id: string, monto: number) => d.e.api('admin.demo').post(`${V}/tickets/${id}/solicitar-anulacion`, { motivo: 'x', devolucion: { montoCentavos: monto, metodo: 'efectivo' } });
  const enCaja = async () => (await h.dia(d.hoy)).esperadoCentavos as number;
  let deAntes: string;

  /** Hoy es el día real: los gastos y las devoluciones de la API usan `now()`. En la caja hay 5 de $200 y 1 de $1,000. */
  beforeEach(async () => {
    d = await prepararDevoluciones();
    h = herramientas(d.e, d.db);
    deAntes = (await d.cobrar(1_000)).id;
    await d.alLunes(deAntes);
    const r = await h.cerrar(await conCajaInicial(d.db, d.norte, { fecha: d.lunes, saldoInicialCentavos: 100_000, esperadoCentavos: 200_000, contadoCentavos: 200_000, contadoDesglose: [{ denominacionCentavos: 100_000, cantidad: 1 }, { denominacionCentavos: 20_000, cantidad: 5 }], retiroBancoCentavos: 0 }));
    if (r.status !== 201) throw new Error(JSON.stringify(r.body));
    uno = r.body.cierre.id;
  });
  afterEach(() => d.cerrar());
  const quita = async (monto: number, desglose: object[]) => {
    const c = await h.cuerpo(uno, monto, { desglose });
    return () => h.guarda(uno, c);
  };
  const DOSCIENTOS = (n: number) => [{ denominacionCentavos: 20_000, cantidad: -n }];

  it('6: quitar dinero mientras entra un gasto en efectivo: la corrección lo ve y la caja no queda negativa', async () => {
    const corrige = await quita(-100_000, DOSCIENTOS(5));
    const rs = await h.enFila([() => gasta(150_000), corrige]);
    expect(que(rs)).toEqual([201, '422 EFECTIVO_INSUFICIENTE']);
    expect((rs[1].body as { detalles: object }).detalles).toEqual({ maximoCentavos: 50_000 });
    expect(await enCaja()).toBe(50_000);
    // Al revés, dentro de lo que queda, entran los dos.
    expect(que(await h.enFila([await quita(-20_000, DOSCIENTOS(1)), () => gasta(10_000)]))).toEqual([201, 201]);
    expect(await enCaja()).toBe(20_000);
  });

  it('6: quitar dinero mientras se devuelve un ticket en efectivo: la corrección lo ve y la caja no queda negativa', async () => {
    await gasta(50_000);
    const rs = await h.enFila([() => anula(deAntes, 100_000), await quita(-100_000, DOSCIENTOS(5))]);
    expect(que(rs)).toEqual([201, '422 EFECTIVO_INSUFICIENTE']);
    expect((rs[1].body as { detalles: object }).detalles).toEqual({ maximoCentavos: 50_000 });
    expect(await enCaja()).toBe(50_000);
  });

  it('el cobro en efectivo y la cancelación de un gasto esperan a quien cierra o corrige; la tarjeta no', async () => {
    const g = await Promise.all([1, 2].map(async () => (await gasta(1_000)).body.id as string));
    const cancela = (id: string, u: string) => d.e.api(u).post(`${V}/gastos/${id}/solicitar-cancelacion`, { motivo: 'x' });
    const s = (await cancela(g[1], 'caja.norte')).body.solicitudId;
    // `enFila` falla si alguna no se detiene en el candado.
    const rs = await h.enFila([() => d.enviar(100), () => cancela(g[0], 'admin.demo'), () => d.e.api('admin.demo').post(`${V}/solicitudes/${s}/aprobar`, {})]);
    expect(que(rs)).toEqual([201, 201, 200]);
    expect(await enCaja()).toBe(210_000);

    const tx = new Client({ connectionString: d.e.base.urlAdmin });
    await tx.connect();
    try {
      await tx.query('BEGIN');
      await tx.query("SELECT pg_advisory_xact_lock(hashtext('cierre:' || $1::text))", [d.norte]);
      expect((await d.enviar(100, 'tarjeta')).status).toBe(201);
    } finally {
      await tx.end();
    }
  });

  it('los cobros en efectivo no se esperan entre sí: con el candado compartido tomado por otro, cobran', async () => {
    const tx = new Client({ connectionString: d.e.base.urlAdmin });
    await tx.connect();
    try {
      await tx.query('BEGIN');
      await tx.query("SELECT pg_advisory_xact_lock_shared(hashtext('cierre:' || $1::text))", [d.norte]);
      expect(que([await d.enviar(100), await gasta(1_000)])).toEqual([201, 201]);
    } finally {
      await tx.end();
    }
  });

  it('un cobro que llega mientras se cierra el día lo espera y sale como movimiento posterior', async () => {
    const cuerpo = await h.cuerpoCierre(d.hoy, await enCaja());
    expect(que(await h.enFila([() => h.cerrar(cuerpo), () => d.enviar(100)]))).toEqual([201, 201]);
    expect(await h.dia(d.hoy)).toMatchObject({ estado: 'cerrado', efectoPosteriorCentavos: 10_000, movimientosPosteriores: [{ tipo: 'ticket_cobrado' }] });
  });

  it('muchos a la vez, sin formarlos: ningún 5xx ni 40P01 y la cadena cuadra', async () => {
    const g = await Promise.all([1, 2, 3].map(async () => (await gasta(1_000)).body.id as string));
    const c = await h.cuerpo(uno, -20_000, { desglose: DOSCIENTOS(1) });
    const rs = await Promise.all([
      ...[1, 2, 3, 4].map(() => d.enviar(100)), ...g.map((id) => d.e.api('admin.demo').post(`${V}/gastos/${id}/solicitar-cancelacion`, { motivo: 'x' })),
      gasta(2_000), anula(deAntes, 50_000), h.guarda(uno, c), h.guarda(uno, c), h.ajusta(uno, 5_000),
    ]);
    expect(rs.filter((r) => r.status >= 500).map((r) => r.body)).toEqual([]);
    expect(rs.slice(0, 9).map((r) => r.status)).toEqual(Array(9).fill(201));
    const { saldoAContinuarCentavos: saldo } = (await h.dia(d.lunes)).cierre;
    expect(await enCaja()).toBe(saldo + 40_000 - 2_000 - 50_000);
  });
});
