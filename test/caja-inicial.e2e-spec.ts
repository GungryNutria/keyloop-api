import type { DataSource } from 'typeorm';
import { sumarDias } from '../src/core/meses';
import { conContexto } from '../src/db/contexto';
import { crearDs } from './arnes';
import { herramientas } from './escenarios/correccion';
import { enPiezas, ponerCajaInicial, sinCongelar } from './escenarios/corte';
import { prepararDevoluciones } from './escenarios/devoluciones';

/**
 * SCRUM-82: el dinero con el que empieza la caja se cuenta en Configuración; de ahí salen lo que hay (SCRUM-79) y el primer corte. «Hoy» es el día real:
 * la fecha de la caja sale del reloj de la base. Lo que se detiene sin configurarla está en `caja-sin-negativos` y `cierres`. Datos inventados.
 */
const V = '/api/v1';
const RUTA = `${V}/configuracion/caja-inicial`;
type R = { status: number; body: any }; // eslint-disable-line @typescript-eslint/no-explicit-any
const que = (r: R) => (r.status < 300 ? 'ok' : `${r.status} ${r.body.codigo}`);

describe('dinero con el que empieza la caja (SCRUM-82)', () => {
  let x: Awaited<ReturnType<typeof prepararDevoluciones>>;
  let h: ReturnType<typeof herramientas>;
  let ds: DataSource;
  let ayer = '';
  let anteayer = '';
  let llave = 0;
  /** La bitácora no se borra: cada prueba ve lo suyo. */
  let desde: string;
  beforeAll(async () => {
    x = await prepararDevoluciones();
    h = herramientas(x.e, x.db);
    [ayer, anteayer] = [sumarDias(x.hoy, -1), sumarDias(x.hoy, -2)];
    ds = await crearDs(x.e.base.urlApp).initialize();
  });
  beforeEach(async () => {
    await x.db.query('DELETE FROM cierres_correcciones');
    await x.db.query('DELETE FROM solicitudes WHERE cierre_id IS NOT NULL');
    await x.limpiar();
    await x.db.query('DELETE FROM gastos');
    await x.db.query('DELETE FROM cajas_iniciales');
    desde = (await x.db.query('SELECT coalesce(max(id), 0) AS id FROM bitacora')).rows[0].id;
  });
  afterAll(async () => {
    await ds.destroy();
    await x.cerrar();
  });

  const lee = async (u = 'admin.demo'): Promise<R> => x.e.api(u).get(RUTA);
  const manda = (cuerpo: object, u = 'admin.demo'): PromiseLike<R> => x.e.api(u).put(RUTA, cuerpo);
  /** El cuerpo de contar `centavos` con lo que se ve ahora en la pantalla. */
  const cuerpo = async (centavos: number) => {
    const { body: c } = await lee();
    return { desglose: enPiezas(centavos), totalCentavos: centavos, versionVista: c.version, fechaVista: c.fecha, netoVistoCentavos: c.netoCentavos };
  };
  const cuenta = async (centavos: number): Promise<R> => manda(await cuerpo(centavos));
  const gasto = (centavos: number, u = 'admin.demo', key = `ci-${++llave}`): PromiseLike<R> =>
    x.e.api(u).post(`${V}/gastos`, { montoCentavos: centavos, concepto: 'Gasto de prueba' }).set('Idempotency-Key', key);
  /** Lo que hay: el máximo que da el 422 de un gasto enorme. */
  const hay = async (): Promise<number> => (await gasto(99_000_000)).body.detalles.maximoCentavos;
  const bitacora = async () => (await x.db.query("SELECT entidad, antes, despues FROM bitacora WHERE accion = 'configurar_caja_inicial' AND id > $1 ORDER BY id", [desde])).rows;

  it('AC-1: a mediodía, con $800 cobrados y $100 gastados, contar $1,200 deja el inicial en $500 y lo que hay en $1,200', async () => {
    expect((await lee()).body).toEqual({
      estado: 'sinConfigurar', fecha: x.hoy, montoCentavos: null, desglose: null, saldoInicialCentavos: null, version: 0, guardadoPor: null, guardadoEn: null, netoCentavos: 0,
    });
    await h.ticket(ayer, 70_000); // lo de días previos ya está en lo contado
    await x.cobrar(800);
    await h.gasto(x.hoy, 10_000);
    const r = await cuenta(120_000);
    expect(r).toMatchObject({ status: 200, body: {
      estado: 'configurada', fecha: x.hoy, montoCentavos: 120_000, desglose: enPiezas(120_000), saldoInicialCentavos: 50_000, version: 1, netoCentavos: 70_000,
      guardadoPor: { id: x.e.ids.usuarios['admin.demo'] }, guardadoEn: expect.any(String),
    } });
    expect((await lee()).body).toEqual(r.body);
    expect(await hay()).toBe(120_000);
    expect(await bitacora()).toEqual([{ entidad: 'configuracion', antes: null, despues: expect.objectContaining({ fecha: x.hoy, montoCentavos: 120_000, saldoInicialCentavos: 50_000 }) }]);
  });

  it('AC-1: $0, y un saldo derivado negativo (se cobraron $800 y se cuentan $500)', async () => {
    expect((await cuenta(0)).body).toMatchObject({ montoCentavos: 0, desglose: [], saldoInicialCentavos: 0, version: 1 });
    expect(await hay()).toBe(0);
    await x.cobrar(800);
    expect((await cuenta(50_000)).body).toMatchObject({ montoCentavos: 50_000, saldoInicialCentavos: -30_000, version: 2 });
    expect(await hay()).toBe(50_000);
    expect(await h.dia(x.hoy)).toMatchObject({ saldoInicial: { centavos: -30_000, origen: 'configuracion' }, esperadoCentavos: 50_000 });
    await h.cierra(x.hoy, 50_000);
  });

  it('sin cortes, pasarse de lo que hay es 422 con el texto que manda a Configuración', async () => {
    const t = await x.cobrar(500, 'tarjeta');
    await cuenta(20_000);
    const g = await gasto(20_001);
    expect([que(g), g.body.detalles]).toEqual(['422 EFECTIVO_INSUFICIENTE', { maximoCentavos: 20_000, cierreFecha: null }]);
    expect(g.body.mensaje).toContain('volver a contar la caja en Configuración › Caja');
    const d = await x.e.api('admin.demo').post(`${V}/tickets/${t.id}/solicitar-anulacion`, { motivo: 'x', devolucion: { montoCentavos: 30_000, metodo: 'efectivo' } });
    expect([que(d), d.body.mensaje]).toEqual(['422 EFECTIVO_INSUFICIENTE', expect.stringContaining('vuelva a contar la caja en Configuración › Caja')]);
    expect(que(await gasto(20_000))).toBe('ok');
  });

  it('AC-12: el gasto rechazado por no haber configurado la caja se guarda igual, con su misma llave, después de configurarla', async () => {
    const r = await gasto(5_000, 'caja.norte', 'el-mismo');
    expect([que(r), r.body.mensaje]).toEqual(['422 CAJA_SIN_CONFIGURAR', expect.stringContaining('Configuración › Caja')]);
    await cuenta(20_000);
    expect(que(await gasto(5_000, 'caja.norte', 'el-mismo'))).toBe('ok');
    expect(await hay()).toBe(15_000);
  });

  it('AC-2: el primer corte cuadra y lo hace el cajero', async () => {
    await x.cobrar(800);
    await cuenta(120_000);
    await x.cobrar(100);
    expect(await h.dia(x.hoy, 'caja.norte')).toMatchObject({
      estado: 'abierto', cajaConfigurada: true, saldoInicial: { centavos: 40_000, origen: 'configuracion', desdeCierre: null }, esperadoCentavos: 130_000,
    });
    const r = await h.cerrar(await h.cuerpoCierre(x.hoy, 130_000), 'caja.norte');
    expect([que(r), r.body.estado, r.body.saldoInicial.origen, r.body.cierre.diferenciaCentavos]).toEqual(['ok', 'cerrado', 'configuracion', 0]);
  });

  it('AC-2 y AC-3: con días sin cerrar, arrastra desde la fecha; antes de ella no se cierra; el reporte los cuenta como sin cerrar', async () => {
    const previo = sumarDias(anteayer, -1);
    await h.ticket(previo, 90_000);
    await ponerCajaInicial(x.db, x.norte, anteayer, 50_000);
    await h.ticket(anteayer, 20_000);
    await h.gasto(ayer, 5_000);
    expect(await h.dia(previo)).toMatchObject({ estado: 'fueraDeOrden', cajaConfigurada: true, saldoInicial: null, esperadoCentavos: null });
    const r = await h.cerrar({ fecha: previo, esperadoCentavos: 0, contadoCentavos: 0, contadoDesglose: [], retiroBancoCentavos: 0 });
    expect([que(r), r.body.mensaje]).toEqual(['409 CIERRE_FUERA_DE_ORDEN', 'Ese día es anterior al día en que se configuró la caja: no se cierra.']);
    expect(await h.dia(x.hoy)).toMatchObject({
      estado: 'abierto', saldoInicial: { centavos: 65_000, diasSinCerrar: [{ fecha: anteayer, netoCentavos: 20_000 }, { fecha: ayer, netoCentavos: -5_000 }] }, esperadoCentavos: 65_000,
    });
    expect(await hay()).toBe(65_000);
    const sinCerrar = async () => {
      const anios = [...new Set([previo, anteayer, ayer].map((f) => f.slice(0, 4)))];
      const rs = await Promise.all(anios.map(async (a) => (await x.e.api('admin.demo').get(`${V}/reportes/anio?anio=${a}`)).body.filas as { diasSinCerrar: number }[]));
      return rs.flat().reduce((s, f) => s + f.diasSinCerrar, 0);
    };
    expect(await sinCerrar()).toBe(2);
    await h.cierra(anteayer, 70_000);
    expect(await sinCerrar()).toBe(1);
    expect(await h.dia(x.hoy)).toMatchObject({ saldoInicial: { centavos: 65_000, origen: 'arrastre', desdeCierre: anteayer } });
  });

  it('AC-4 y AC-5: solo el administrador, también en la base; se edita hasta el primer corte y la fecha no se mueve', async () => {
    for (const u of ['super.norte', 'caja.norte']) {
      expect(que(await lee(u))).toBe('403 SIN_PERMISO');
      expect(que(await manda({ desglose: [], totalCentavos: 0, versionVista: 0, fechaVista: x.hoy, netoVistoCentavos: 0 }, u))).toBe('403 SIN_PERMISO');
    }
    const usuario = { administrador: 'admin.demo', supervisor: 'super.norte', cajero: 'caja.norte' };
    const empresaId = x.e.ids.empresas.innovaccess;
    const error = (rol: keyof typeof usuario, sql: string) =>
      conContexto(ds, { empresaId, privadas: [x.norte], rol, usuarioId: x.e.ids.usuarios[usuario[rol]] } as Parameters<typeof conContexto>[1], (m) => m.query(sql)).then(() => null, (y: { driverError: { code: string } }) => y.driverError.code);
    const alta = `INSERT INTO cajas_iniciales (empresa_id, privada_id, fecha, monto_centavos, desglose, saldo_inicial_centavos, creado_por)
      VALUES ('${empresaId}', '${x.norte}', '${anteayer}', 100, '{"100": 1}', 100, '${x.e.ids.usuarios['admin.demo']}')`;
    expect([await error('supervisor', alta), await error('cajero', alta)]).toEqual(['42501', '42501']);
    await ponerCajaInicial(x.db, x.norte, anteayer, 50_000);
    const cambia = `UPDATE cajas_iniciales SET monto_centavos = 200, desglose = '{"200": 1}' WHERE privada_id = '${x.norte}'`;
    expect([
      await error('supervisor', cambia), await error('cajero', cambia), await error('administrador', `UPDATE cajas_iniciales SET fecha = fecha + 1 WHERE privada_id = '${x.norte}'`),
      await error('administrador', 'DELETE FROM cajas_iniciales'),
    ]).toEqual(Array(4).fill('42501'));
    expect(await error('administrador', `UPDATE cajas_iniciales SET monto_centavos = 5 WHERE privada_id = '${x.norte}'`)).toBe('23514');

    // Dos días después, sin haber cerrado: se vuelve a contar y el primer día aún se puede cerrar.
    await h.ticket(anteayer, 20_000);
    expect((await cuenta(100_000)).body).toMatchObject({ fecha: anteayer, montoCentavos: 100_000, saldoInicialCentavos: 80_000, version: 2 });
    expect(await hay()).toBe(100_000);
    // El mismo conteo después de un cobro sí recalcula.
    await x.cobrar(100);
    expect((await cuenta(100_000)).body).toMatchObject({ saldoInicialCentavos: 70_000, version: 3 });
    expect((await bitacora()).map((b: { antes: { saldoInicialCentavos: number } }) => b.antes.saldoInicialCentavos)).toEqual([50_000, 80_000]);

    const antes = await cuerpo(90_000);
    await h.cierra(anteayer, 90_000);
    const r = await manda(antes);
    expect([que(r), r.body.mensaje]).toEqual(['409 CAJA_EN_USO', 'La caja ya tiene cortes. Usa «Meter o quitar dinero hoy» o corrige el corte.']);
    expect((await lee()).body).toMatchObject({ estado: 'enUso', montoCentavos: 100_000 });
    expect(await error('administrador', cambia)).toBe('42501');
  });

  it('AC-6 y AC-11: una privada con un corte de antes (origen `captura`, sin caja inicial) se ve igual, y se ajusta, se corrige y saca efectivo sin configurar nada', async () => {
    const id = await h.cierra(ayer, 50_000, 0, 50_000);
    await sinCongelar(x.db, () => x.db.query("UPDATE cierres_caja SET resumen = jsonb_set(resumen, '{saldoInicial,origen}', '\"captura\"') WHERE id = $1", [id]));
    const vistas = async () => {
      const pdf = await x.e.api('admin.demo').get(`${V}/reportes/cierre/pdf?fecha=${ayer}`);
      return [await h.dia(ayer), await x.reporte(ayer), pdf.status];
    };
    const antes = await vistas();
    expect(antes[0]).toMatchObject({ estado: 'cerrado', cajaConfigurada: true, saldoInicial: { origen: 'captura', centavos: 50_000, desdeCierre: null }, esperadoCentavos: 50_000 });
    expect(antes[2]).toBe(200);
    await x.db.query('DELETE FROM cajas_iniciales'); // las de antes nunca la tuvieron
    expect(await vistas()).toEqual(antes);
    expect((await lee()).body).toMatchObject({ estado: 'enUso', montoCentavos: null, version: 0 });
    expect(que(await cuenta(10_000))).toBe('409 CAJA_EN_USO');
    await expect(ponerCajaInicial(x.db, x.norte, ayer, 100)).rejects.toMatchObject({ code: '42501' });
    expect(que(await gasto(1_000))).toBe('ok');
    expect(que(await h.ajusta(id, 5_000))).toBe('ok');
    expect(que(await h.corrige(id, 10_000))).toBe('ok');
    expect(await hay()).toBe(64_000);
  });

  it('AC-7: un desglose que no suma o no es válido no guarda nada', async () => {
    const c = await cuerpo(50_000);
    expect(que(await manda({ ...c, totalCentavos: 50_001 }))).toBe('422 DESGLOSE_NO_COINCIDE');
    expect(que(await manda({ ...c, desglose: [...c.desglose, ...c.desglose] }))).toBe('422 DESGLOSE_INVALIDO');
    for (const mal of [{ totalCentavos: -1 }, { fechaVista: '2026-02-30' }, { netoVistoCentavos: undefined }, { desglose: [{ denominacionCentavos: 3, cantidad: 1 }] }]) expect((await manda({ ...c, ...mal })).status).toBe(400);
    expect([(await lee()).body.estado, await bitacora()]).toEqual(['sinConfigurar', []]);
  });

  it('AC-8: el reintento con la respuesta perdida no escribe otra vez; la versión, la fecha o el neto de antes son 409', async () => {
    const c = await cuerpo(50_000);
    const a = await manda(c);
    await x.cobrar(100); // aunque ya entró dinero, sigue siendo el mismo reintento
    const b = await manda(c);
    expect([que(a), que(b), b.body.version, b.body.saldoInicialCentavos, (await bitacora()).length]).toEqual(['ok', 'ok', 1, 50_000, 1]);
    const nuevo = await cuerpo(60_000);
    for (const viejo of [{ versionVista: 0 }, { fechaVista: ayer }, { netoVistoCentavos: 0 }]) {
      const r = await manda({ ...nuevo, ...viejo });
      expect([viejo, que(r), r.body.mensaje]).toEqual([viejo, '409 CIFRAS_CAMBIARON', 'Entraron movimientos mientras contabas. Revisa y guarda otra vez.']);
    }
    expect(que(await manda(nuevo))).toBe('ok');
    expect(await bitacora()).toHaveLength(2);
  });

  describe('a la vez', () => {
    it.each(['cobro', 'gasto', 'devolución'].flatMap((o) => [[o, 'contar'], [o, o]]))('volver a contar y %s; gana %s: nada se cuenta dos veces', async (otra, gana) => {
      const t = await x.cobrar(500, 'tarjeta');
      await cuenta(50_000);
      await x.cobrar(800);
      const c = await cuerpo(120_000);
      const mov: Record<string, [number, () => PromiseLike<R>]> = {
        cobro: [10_000, () => x.enviar(100)], gasto: [-10_000, () => gasto(10_000)],
        devolución: [-10_000, () => x.e.api('admin.demo').post(`${V}/tickets/${t.id}/solicitar-anulacion`, { motivo: 'x', devolucion: { montoCentavos: 10_000, metodo: 'efectivo' } })],
      };
      const [efecto, f] = mov[otra];
      const rs = (await h.enFila(gana === 'contar' ? [() => manda(c), f] : [f, () => manda(c)])).map(que);
      expect(rs).toEqual(['ok', gana === 'contar' ? 'ok' : '409 CIFRAS_CAMBIARON']);
      if (gana !== 'contar') expect(que(await cuenta(120_000 + efecto))).toBe('ok');
      expect(await hay()).toBe(120_000 + efecto);
    });

    it('un gasto que espera a que se configure la caja por primera vez pasa', async () => {
      const c = await cuerpo(50_000);
      expect((await h.enFila([() => manda(c), () => gasto(10_000)])).map(que)).toEqual(['ok', 'ok']);
      expect(await hay()).toBe(40_000);
    });

    it('dos administradores: guarda uno y el otro ve 409', async () => {
      const [a, b] = [await cuerpo(50_000), await cuerpo(60_000)];
      expect((await h.enFila([() => manda(a), () => manda(b)])).map(que)).toEqual(['ok', '409 CIFRAS_CAMBIARON']);
      expect((await lee()).body).toMatchObject({ montoCentavos: 50_000, version: 1 });
      expect(await bitacora()).toHaveLength(1);
    });

    it.each(['contar', 'corte'])('volver a contar y el primer corte; gana %s', async (gana) => {
      await cuenta(50_000);
      const [c, k] = [await cuerpo(60_000), await h.cuerpoCierre(x.hoy, 50_000)];
      const [f, g] = [() => manda(c), () => h.cerrar(k)];
      expect((await h.enFila(gana === 'contar' ? [f, g] : [g, f])).map(que)).toEqual(['ok', gana === 'contar' ? '409 CIFRAS_CAMBIARON' : '409 CAJA_EN_USO']);
    });
  });
});
