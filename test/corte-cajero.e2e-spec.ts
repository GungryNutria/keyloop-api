import { Client } from 'pg';
import type { Config } from '../src/comun/config';
import { CONFIG } from '../src/db/db.module';
import { BitacoraService } from '../src/modulos/bitacora/bitacora.service';
import { escenarioHttp } from './arnes';
import { ponerCajaInicial, sinCongelar } from './escenarios/corte';
import { prepararDevoluciones } from './escenarios/devoluciones';

/**
 * Spec 053, AC-5 (D6, D7, D9): el cajero cuenta y cierra solo el día de hoy, ve su corte sin nombres de titulares ni de quien autorizó, y no
 * ajusta ni ve el reporte de cierre. Datos inventados.
 */
const V = '/api/v1';
const p = (pesos: number, cantidad: number) => ({ denominacionCentavos: pesos * 100, cantidad });
const masDias = (f: string, n: number) => new Date(Date.parse(`${f}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

describe('corte del cajero (spec 053, AC-5)', () => {
  let x: Awaited<ReturnType<typeof prepararDevoluciones>>;
  const corte = (u: string, fecha?: string) => x.e.api(u).get(`${V}/cierres/dia${fecha ? `?fecha=${fecha}` : ''}`);
  /** No `x.lunes` (hace 47 horas): de las 23:00 a las 24:00 eso ya es ayer. */
  const anteayer = () => masDias(x.hoy, -2);
  const cerrar = (u: string, cuerpo: object) => x.e.api(u).post(`${V}/cierres`, cuerpo);
  beforeAll(async () => {
    x = await prepararDevoluciones();
  });
  afterAll(() => x.cerrar());

  it('sin la caja configurada no hay primer cierre (SCRUM-82)', async () => {
    await x.db.query('DELETE FROM cajas_iniciales');
    const r = await cerrar('caja.norte', { fecha: x.hoy, esperadoCentavos: 0, contadoCentavos: 0, contadoDesglose: [], retiroBancoCentavos: 0 });
    expect([r.status, r.body.codigo]).toEqual([422, 'CAJA_SIN_CONFIGURAR']);
    await ponerCajaInicial(x.db, x.norte, anteayer(), 100_000);
    expect((await cerrar('admin.demo', { fecha: anteayer(), esperadoCentavos: 100_000, contadoCentavos: 100_000, contadoDesglose: [p(1000, 1)], retiroBancoCentavos: 0 })).status).toBe(201);
  });

  it('D9: otro día da 403 SOLO_DIA_DE_HOY al consultar y al cerrar, esté cerrado, atrasado o por venir; no se guarda nada', async () => {
    for (const fecha of [anteayer(), masDias(x.hoy, -1), masDias(x.hoy, 1)]) {
      const esperado = [403, 'SOLO_DIA_DE_HOY', { fecha, hoy: x.hoy }];
      const ve = await corte('caja.norte', fecha);
      const cierra = await cerrar('caja.norte', { fecha, esperadoCentavos: 100_000, contadoCentavos: 100_000, contadoDesglose: [p(1000, 1)], retiroBancoCentavos: 0 });
      expect([ve, cierra].map((r) => [r.status, r.body.codigo, r.body.detalles])).toEqual([esperado, esperado]);
    }
    expect((await x.db.query('SELECT count(*)::int AS n FROM cierres_caja')).rows[0].n).toBe(1);
    // El supervisor sí ve un día atrasado.
    expect((await corte('super.norte', masDias(x.hoy, -1))).status).toBe(200);
  });

  it('D7 y D9: ve las cifras de hoy y la sección sin autorización; sin nombres de titulares ni de quien autorizó ni dinero retenido', async () => {
    const devuelto = await x.cobrar(540);
    await x.anular(devuelto.id, 40, 'efectivo');
    await x.cobrar(500, 'efectivo', { sustituye: devuelto.id });
    const viejo = await x.cobrar(540);
    const nuevo = await x.e.api('caja2.norte').post(`${V}/tickets`, {
      titularId: x.e.ids.titulares.ana, renglones: [], extras: { portaTag: 1 }, metodo: 'efectivo', ajuste: { montoCentavos: 57_000, motivo: 'monto de la prueba' },
      anulaTicketId: viejo.id, motivoAnulacion: 'Se cobró de menos', totalEsperadoCentavos: 60_000,
    }).set('Idempotency-Key', 'corte-cajero-052');
    expect(nuevo.status).toBe(201);

    const [suyo, completo] = [(await corte('caja.norte')).body, (await corte('admin.demo')).body];
    // El completo trae lo que se oculta: si no, la prueba no distinguiría nada.
    expect(completo.dineroRetenido.length).toBeGreaterThan(0);
    expect(completo.reembolsos.map((r: { titularNombre: string; autorizoPor: { nombre: string } }) => [r.titularNombre, r.autorizoPor.nombre])).toEqual([['Ana Prueba', 'admin.demo']]);
    expect(completo.anuladosSinAutorizacion.filas).toHaveLength(1);
    // Todo lo demás es idéntico, incluida la sección de D7.
    expect(suyo).toEqual({
      ...completo, dineroRetenido: [], efectivoPosteriorCentavos: null, reembolsos: completo.reembolsos.map((r: object) => ({ ...r, titularNombre: null, autorizoPor: null })), original: undefined,
    });
  });

  it('AC-5: cierra hoy por denominación (a la vez que el supervisor: solo uno gana); no ajusta ni ve el reporte', async () => {
    // 100,000 + 540 − 40 + 0 (los $500 del saldo) + 540 + 60 pesos.
    const { esperadoCentavos } = (await corte('caja.norte')).body;
    expect(esperadoCentavos).toBe(210_000);
    // N1: visto desde ayer, el neto de hoy ya resta la devolución de $40; al cajero no se le manda.
    expect([(await corte('super.norte', masDias(x.hoy, -1))).body.efectivoPosteriorCentavos, (await corte('caja.norte')).body.efectivoPosteriorCentavos]).toEqual([110_000, null]);
    const cuerpo = { fecha: x.hoy, esperadoCentavos, contadoCentavos: 210_000, contadoDesglose: [p(1000, 2), p(100, 1)], retiroBancoCentavos: 100_000, retiroDesglose: [p(1000, 1)], retiroRecibe: 'Persona Prueba' };
    const cierra = await cerrar('caja.norte', cuerpo);
    expect([cierra.status, cierra.body.cierre?.saldoDesglose, cierra.body.cierre?.cerradoPor.id]).toEqual([201, [p(1000, 1), p(100, 1)], x.e.ids.usuarios['caja.norte']]);
    await x.db.query('DELETE FROM cierres_caja WHERE fecha = $1', [x.hoy]);
    const rs = await Promise.all(['caja.norte', 'super.norte', 'caja2.norte'].map((u) => cerrar(u, cuerpo)));
    expect(rs.map((r) => [r.status, r.body.codigo ?? null]).sort()).toEqual([[201, null], [409, 'DIA_CERRADO'], [409, 'DIA_CERRADO']]);

    const id = (await corte('caja.norte')).body.cierre.id;
    const ajuste = { ajusteCentavos: 5_000, ajusteDesglose: [p(50, 1)], motivo: 'Motivo del ajuste' };
    expect((await x.e.api('caja.norte').post(`${V}/cierres/${id}/ajuste`, ajuste)).status).toBe(403);
    for (const ruta of ['cierre', 'cierre/pdf']) expect((await x.e.api('caja.norte').get(`${V}/reportes/${ruta}?fecha=${x.hoy}`)).status).toBe(403);
  });

  it('D6 (B1): POST /cierres le responde filtrado, igual que GET', async () => {
    await x.db.query('DELETE FROM cierres_caja WHERE fecha = $1', [x.hoy]);
    const { esperadoCentavos } = (await corte('caja.norte')).body;
    const r = await cerrar('caja.norte', { fecha: x.hoy, esperadoCentavos, contadoCentavos: 210_000, contadoDesglose: [p(1000, 2), p(100, 1)], retiroBancoCentavos: 0 });
    const completo = (await corte('admin.demo')).body;
    expect(r.status).toBe(201);
    expect([completo.dineroRetenido.length > 0, completo.reembolsos[0].titularNombre, completo.cierre.ajusteSaldoCentavos]).toEqual([true, 'Ana Prueba', 0]);
    expect([r.body.dineroRetenido, r.body.reembolsos[0].titularNombre, r.body.reembolsos[0].autorizoPor, r.body.cierre.ajusteSaldoCentavos]).toEqual([[], null, null, null]);
    expect(r.body).toEqual((await corte('caja.norte')).body);
  });

  it('D6 (B1): con un ajuste pendiente o aplicado solo recibe la fecha que lo bloquea y el saldo real', async () => {
    const suyo = async () => (await corte('caja.norte')).body;
    const id = (await suyo()).cierre.id;
    const ajuste = { ajusteCentavos: 5_000, ajusteDesglose: [p(50, 1)], motivo: 'Motivo del ajuste' };
    const sinAjuste = { ajusteSaldoCentavos: null, ajuste: null, ajusteDesglose: null };
    const pide = await x.e.api('super.norte').post(`${V}/cierres/${id}/ajuste`, ajuste);
    const solicitudId = pide.body.ajustePendiente.solicitudId;
    expect(pide.body.ajustePendiente).toEqual({ solicitudId, cierreId: id, cierreFecha: x.hoy, ajusteCentavos: 5_000, ajusteDesglose: [p(50, 1)], movimientoCentavos: 5_000, movimientoDesglose: [p(50, 1)] });
    const pendiente = await suyo();
    expect(pendiente.ajustePendiente).toEqual({ cierreFecha: x.hoy });
    expect(pendiente.cierre).toMatchObject({ ...sinAjuste, saldoAContinuarCentavos: 210_000 });

    expect((await x.e.api('admin.demo').post(`${V}/solicitudes/${solicitudId}/aprobar`, {})).status).toBe(200);
    expect((await corte('super.norte')).body.cierre).toMatchObject({ ajusteSaldoCentavos: 5_000, ajuste: { motivo: 'Motivo del ajuste' }, ajusteDesglose: [p(50, 1)] });
    const aplicado = await suyo();
    expect(aplicado.ajustePendiente).toBeNull();
    expect(aplicado.cierre).toMatchObject({ ...sinAjuste, saldoAContinuarCentavos: 215_000, saldoDesglose: [p(1000, 2), p(100, 1), p(50, 1)] });
    expect(JSON.stringify(aplicado)).not.toContain('Motivo del ajuste');

    // Con el día abierto y el último cierre por autorizar, sabe por qué no puede cerrar y nada más.
    await sinCongelar(x.db, () => x.db.query('UPDATE cierres_caja SET fecha = fecha - 1 WHERE id = $1', [id]));
    await x.e.api('super.norte').post(`${V}/cierres/${id}/ajuste`, { ...ajuste, ajusteCentavos: 10_000, ajusteDesglose: [p(50, 2)], versionVista: 2 });
    expect(await suyo()).toMatchObject({ estado: 'abierto', cierre: null });
    expect((await suyo()).ajustePendiente).toEqual({ cierreFecha: masDias(x.hoy, -1) });
  });
});

describe('corte del cajero a medianoche (spec 053, D9)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  const corte = (fecha?: string) => e.api('caja.norte').get(`${V}/cierres/dia${fecha ? `?fecha=${fecha}` : ''}`);
  const cerrar = (u: string, fecha: string, x: object = {}) => e.api(u).post(`${V}/cierres`, { fecha, esperadoCentavos: 0, contadoCentavos: 0, contadoDesglose: [], retiroBancoCentavos: 0, ...x });
  /** La medianoche local de Demo Norte (America/Mexico_City, UTC−6) entre el 5 y el 6 de diciembre de 2026. */
  const MEDIANOCHE = Date.parse('2026-12-06T06:00:00Z');

  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte']);
    e.app.get<Config>(CONFIG).keyloopHoy = undefined; // manda el reloj, como en producción
    // Solo se finge `Date`: los temporizadores de pg y de HTTP siguen siendo los reales, y las sesiones usan el reloj de la base.
    jest.useFakeTimers({
      now: MEDIANOCHE - 1_000,
      doNotFake: ['hrtime', 'nextTick', 'performance', 'queueMicrotask', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'],
    });
    const db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
    await ponerCajaInicial(db, e.ids.privadas.norte, '2026-12-04', 0);
    await db.end();
    expect((await cerrar('admin.demo', '2026-12-04')).status).toBe(201);
  });
  afterAll(async () => {
    jest.useRealTimers();
    await e.cerrar();
  });

  it('un segundo antes, hoy es el 5 (en UTC ya es 6); a las 00:00 es el 6 y el 5 ya no lo cierra el cajero', async () => {
    const r = await corte();
    expect([r.status, r.body.fecha, r.body.hoy]).toEqual([200, '2026-12-05', '2026-12-05']);
    expect((await cerrar('caja.norte', '2026-12-06')).body.codigo).toBe('SOLO_DIA_DE_HOY');

    jest.setSystemTime(MEDIANOCHE);
    expect((await corte()).body.fecha).toBe('2026-12-06');
    expect((await corte('2026-12-05')).body.codigo).toBe('SOLO_DIA_DE_HOY');
    expect((await cerrar('caja.norte', '2026-12-05')).body.codigo).toBe('SOLO_DIA_DE_HOY');
    expect((await cerrar('super.norte', '2026-12-05')).status).toBe(201);
  });

  it('si la medianoche pasa a medio cierre, el cierre se guarda y responde el corte de ese día', async () => {
    jest.setSystemTime(MEDIANOCHE + 86_400_000 - 1_000);
    const registrar = BitacoraService.prototype.registrar;
    const espia = jest.spyOn(BitacoraService.prototype, 'registrar').mockImplementation(function (this: BitacoraService, ...a) {
      jest.setSystemTime(MEDIANOCHE + 86_400_000);
      return registrar.apply(this, a);
    });
    const r = await cerrar('caja.norte', '2026-12-06');
    espia.mockRestore();
    expect([r.status, r.body.fecha, r.body.estado]).toEqual([201, '2026-12-06', 'cerrado']);
    expect((await corte('2026-12-06')).body.codigo).toBe('SOLO_DIA_DE_HOY');
  });
});
