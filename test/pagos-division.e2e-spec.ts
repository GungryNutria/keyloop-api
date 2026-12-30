import { CUERPO_PAGAR } from './arnes';
import { openpayFalso } from './openpay-falso';
import { R, piezas } from './pagos-piezas';
import type { Config } from '../src/comun/config';
import { CONFIG } from '../src/db/db.module';

/**
 * Spec 025 (Q1-A, Q-3 B): el pago 2 de una división cobra lo que se anunció. Lo que el pago 1 dejó al corriente no le agrega renglones.
 * María (F1-R): 10000001 pagado hasta nov-26 y 10000002 hasta sep-26. Con la mensualidad de $2,000.00 y 10000002 en anualidad, el Pagar pasa
 * del tope de $30,000.00: pago 1, diciembre de 10000001 ($2,000.00); pago 2, oct-nov y la anualidad de 10000002 ($28,000.00).
 */
describe('el pago 2 de una división cobra lo anunciado (spec 025)', () => {
  const f = openpayFalso();
  const p = piezas(f, 'spei');
  const TARIFA = 200_000;
  const t1 = () => p.e.ids.tags['norte:10000001'];
  const t2 = () => p.e.ids.tags['norte:10000002'];
  const maria = () => p.e.ids.titulares.maria;
  const norte = () => p.e.ids.privadas.norte;
  const tarifa = (centavos: number) => p.e.admin.query('UPDATE tarifas SET mensual_residente = $2 WHERE privada_id = $1', [norte(), centavos]);
  const pagadoHasta = (id: string, mes: string) => p.e.admin.query('UPDATE tags SET pagado_hasta = $2, actualizado_en = now() WHERE id = $1', [id, `${mes}-01`]);
  const hoy = (fecha: string) => ((p.e.app.get<Config>(CONFIG) as { keyloopHoy?: string }).keyloopHoy = fecha);
  const aPagar = async (query = '') => (await p.web().get(`${R}/pagos/a-pagar${query}`)).body;
  const pagar = async (llave: string, anual?: string[]) => {
    await p.liberarLimite();
    return p.web().post(`${R}/pagos`, { ...CUERPO_PAGAR, ...(anual ? { anual } : {}) }).set('Idempotency-Key', llave);
  };
  const transferir = async (id: string) => {
    const cargo = f.cobrar(id);
    await p.soltarFreno(id);
    expect((await p.webhook(p.evento(cargo.id, id))).status).toBe(200);
  };
  type Renglon = { tagId: string; tipo: string; desdeMes: string; hastaMes: string; importeCentavos: number; pago: number };
  const renglones = (a: { renglones: Renglon[] }) => a.renglones.map((r) => [r.tagId, r.tipo, r.desdeMes, r.hastaMes, r.importeCentavos]);
  const PAGO_2 = () => [[t2(), 'mensual', '2026-10', '2026-11', 2 * TARIFA], [t2(), 'anual', '2026-12', '2027-11', 12 * TARIFA]];
  const ENERO_DE_T1 = () => [t1(), 'mensual', '2027-01', '2027-01', TARIFA];
  /** Anuncia la división y aplica su pago 1; devuelve lo anunciado para el 2. */
  const pagarElPrimero = async (llave: string) => {
    const antes = await aPagar(`?anual=${t2()}`);
    expect(antes.division.map((g: { numero: number; totalCentavos: number }) => [g.numero, g.totalCentavos])).toEqual([[1, TARIFA], [2, 14 * TARIFA]]);
    const uno = await pagar(llave, [t2()]);
    expect([uno.status, uno.body.totalCentavos]).toEqual([201, TARIFA]);
    await transferir(uno.body.id);
    return antes.division[1];
  };

  beforeAll(async () => {
    await p.iniciar();
  });
  afterAll(async () => {
    await p.e?.cerrar();
  });
  beforeEach(async () => {
    await tarifa(TARIFA);
    hoy('2026-12-05');
  });
  afterEach(async () => {
    await p.e.admin.query("UPDATE pagos_en_linea SET estado = 'rechazado', actualizado_en = now() WHERE titular_id = $1 AND estado IN ('creando', 'pendiente')", [maria()]);
    // Saca del periodo los pagos aplicados: si no, la división de una prueba seguiría pendiente en la siguiente.
    await p.sinTrigger("UPDATE pagos_en_linea SET periodo = '2020-01-01' WHERE titular_id = $1", [maria()]);
    await p.restaurarAdeudo();
  });

  it.each([
    ['a principio de mes', '2026-12-05'],
    ['a fin de mes, dentro de los días de aviso', '2026-12-30'],
  ])('%s: el pago 2 es el anunciado, y enero de 10000001 se ofrece después como pago aparte', async (_, fecha) => {
    hoy(fecha);
    const anunciado = await pagarElPrimero(`lo-anunciado-${fecha}`);
    // Sin parámetros y repitiendo la selección, como hace la web.
    for (const query of ['', `?anual=${t2()}`]) {
      const v = await aPagar(query);
      expect(v.division).toEqual([anunciado]);
      expect(renglones(v)).toEqual(PAGO_2());
      expect(v.totalCentavos).toBe(14 * TARIFA);
    }
    const dos = await pagar(`lo-anunciado-2-${fecha}`);
    expect([dos.status, dos.body.totalCentavos, dos.body.division, f.cargos.at(-1)?.importe]).toEqual([201, 14 * TARIFA, { numero: 2, de: 2 }, '28006.00']);
    // Lo que cubrió el pago 1 queda escrito en el 2: con un tercer pago tampoco volvería a entrar.
    expect((await p.e.admin.query('SELECT desglose FROM pagos_en_linea WHERE id = $1', [dos.body.id])).rows[0].desglose.antes).toEqual({ [t1()]: '2026-12' });
    await transferir(dos.body.id);
    const despues = await aPagar();
    expect(renglones(despues)).toEqual([ENERO_DE_T1()]);
    expect(despues.division.map((g: { numero: number }) => g.numero)).toEqual([1]);
  });

  it('retomado días después en el mismo periodo, sigue igual', async () => {
    const anunciado = await pagarElPrimero('dias-despues');
    hoy('2026-12-30');
    expect((await aPagar()).division).toEqual([anunciado]);
  });

  it('retomado ya en otro periodo, manda la cuenta real y empieza de nuevo', async () => {
    hoy('2026-12-30');
    await pagarElPrimero('otro-mes');
    hoy('2027-01-02');
    const v = await aPagar();
    expect(v.division[0].numero).toBe(1);
    expect(v.renglones.map((r: Renglon) => r.tagId)).toContain(t1());
  });

  it('si cambió la cuota, el pago 2 sale con la de hoy, sin renglones de más', async () => {
    await pagarElPrimero('otra-cuota');
    await tarifa(TARIFA - 10_000);
    const v = await aPagar();
    expect(v.renglones.map((r: Renglon) => r.tagId)).toEqual([t2(), t2()]);
    expect(v.totalCentavos).toBe(14 * (TARIFA - 10_000));
  });

  it('si lo anunciado ya se pagó en la caja, se ofrece lo que quede como pago nuevo', async () => {
    await pagarElPrimero('en-caja');
    await pagadoHasta(t2(), '2027-11');
    const v = await aPagar();
    expect(renglones(v)).toEqual([ENERO_DE_T1()]);
    expect(v.division.map((g: { numero: number }) => g.numero)).toEqual([1]);
  });

  it('sin anualidad: pagado en la caja todo lo que faltaba, lo que quede se ofrece en vez de "nada que pagar"', async () => {
    await tarifa(900_000);
    const uno = await pagar('sin-anual', []);
    expect([uno.status, uno.body.division]).toEqual([201, { numero: 1, de: 2 }]);
    await transferir(uno.body.id);
    // El pago 1 fue la mensualidad de 10000001; lo anunciado para el 2 (10000002) se paga en la caja, adelantado.
    await pagadoHasta(t2(), '2027-11');
    const v = await aPagar();
    expect(renglones(v)).toEqual([[t1(), 'mensual', '2027-01', '2027-01', 900_000]]);
    expect(v.division.map((g: { numero: number }) => g.numero)).toEqual([1]);
  });

  it('si lo del pago 1 volvió a deberse, entra en el pago 2: la cuenta real gana', async () => {
    await pagarElPrimero('vuelve-a-deber');
    await pagadoHasta(t1(), '2026-11');
    expect((await aPagar()).renglones.map((r: Renglon) => [r.tagId, r.desdeMes])).toContainEqual([t1(), '2026-12']);
  });

  it('privada por casa: la cuota vencida se anuncia sola y la del periodo que vence va aparte después', async () => {
    const unidad = (await p.e.admin.query('SELECT unidad_id FROM titulares WHERE id = $1', [maria()])).rows[0].unidad_id;
    try {
      // La casa (y sus TAGs, su espejo) pagada hasta noviembre: debe diciembre.
      await p.e.admin.query("UPDATE privadas SET modalidad_cobro = 'por_unidad' WHERE id = $1", [norte()]);
      await p.e.admin.query('UPDATE tarifas SET mensual_unidad = 50000 WHERE privada_id = $1', [norte()]);
      await p.e.admin.query("UPDATE unidades SET pagado_hasta = '2026-11-01' WHERE id = $1", [unidad]);
      await pagadoHasta(t1(), '2026-11');
      await pagadoHasta(t2(), '2026-11');
      const v = await aPagar();
      expect(v.division.map((g: { numero: number; cuotaCasa: boolean; totalCentavos: number }) => [g.numero, g.cuotaCasa, g.totalCentavos])).toEqual([[1, true, 50000]]);
      const uno = await pagar('casa-1');
      expect([uno.status, uno.body.division]).toEqual([201, null]);
      await transferir(uno.body.id);
      const despues = await aPagar();
      expect(despues.division.map((g: { numero: number; totalCentavos: number }) => [g.numero, g.totalCentavos])).toEqual([[1, 50000]]);
      expect(despues.renglones.map((r: Renglon) => r.desdeMes)).toEqual(['2027-01']);
    } finally {
      await p.e.admin.query('UPDATE unidades SET pagado_hasta = NULL WHERE id = $1', [unidad]);
      await p.e.admin.query("UPDATE privadas SET modalidad_cobro = 'por_tag' WHERE id = $1", [norte()]);
    }
  });

  it('el 429 de generar dice cuántos segundos esperar, por hora y por día', async () => {
    const generar = (llave: string) => p.web().post(`${R}/pagos`, CUERPO_PAGAR).set('Idempotency-Key', llave);
    const cerrar = () => p.e.admin.query("UPDATE pagos_en_linea SET estado = 'rechazado', actualizado_en = now() WHERE titular_id = $1 AND estado IN ('creando', 'pendiente')", [maria()]);
    const envejecer = (cuanto: string) => p.sinTrigger(`UPDATE pagos_en_linea SET creado_en = creado_en - interval '${cuanto}' WHERE titular_id = $1 AND creado_en > now() - interval '1 day'`, [maria()]);
    await tarifa(9000);
    await p.liberarLimite();
    for (const i of [1, 2, 3, 4, 5]) {
      expect((await generar(`hora-${i}`)).status).toBe(201);
      await cerrar();
      await envejecer('1 minute');
    }
    const porHora = (await generar('hora-6')).body;
    expect(porHora.codigo).toBe('DEMASIADOS_INTENTOS');
    // El más viejo de los 5 lleva 5 minutos: faltan 55.
    expect(porHora.detalles.reintentarEnSegundos).toBeGreaterThan(3200);
    expect(porHora.detalles.reintentarEnSegundos).toBeLessThanOrEqual(3300);
    await envejecer('2 hours');
    for (const i of [1, 2, 3, 4, 5]) {
      expect((await generar(`dia-${i}`)).status).toBe(201);
      await cerrar();
    }
    const porDia = (await generar('dia-11')).body;
    // Con los dos topes pasados manda el más largo: el del día.
    expect(porDia.detalles.reintentarEnSegundos).toBeGreaterThan(3600 * 21);
    expect(porDia.detalles.reintentarEnSegundos).toBeLessThanOrEqual(3600 * 22);
  });
});
