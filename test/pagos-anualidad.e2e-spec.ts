import { CONTRASENA_F1R, CUERPO_PAGAR, clienteResidenteWeb, cookieResidente, entrar } from './arnes';
import { CELULARES_F1R } from '../src/db/semillas-f1r';
import { openpayFalso } from './openpay-falso';
import { R, piezas } from './pagos-piezas';
import { BarridoPagos } from '../src/modulos/pagos/barrido';
import type { Config } from '../src/comun/config';
import { CONFIG } from '../src/db/db.module';

const V = '/api/v1';

/**
 * Spec 025, T-2 (T-0 delta §1.1-1.3, Q1-A, Q2-A, Q3-A; AC-A2..A8, AC-A11, AC-A12): la anualidad en el Pagar por SPEI, la división por tope
 * y cancelar la referencia, de punta a punta con el falso de Openpay. María (F1-R, privada por TAG): 10000001 pagado hasta nov-26 (caso A,
 * debe dic) y 10000002 hasta sep-26 (caso B, debe oct-dic); tarifa $90.00; hoy = 2026-12-05 (periodo dic, el que vence es ene).
 */
describe('anualidad, división y cancelar en el Pagar (spec 025, T-2)', () => {
  const f = openpayFalso();
  const p = piezas(f, 'spei');
  let panel: Awaited<ReturnType<typeof entrar>>;
  const t1 = () => p.e.ids.tags['norte:10000001'];
  const t2 = () => p.e.ids.tags['norte:10000002'];
  const maria = () => p.e.ids.titulares.maria;
  const norte = () => p.e.ids.privadas.norte;
  const fila = async (id: string) =>
    (await p.e.admin.query('SELECT estado, motivo, total_centavos::int AS total, cargo_servicio_centavos::int AS cargo, borrador, desglose, ticket_id FROM pagos_en_linea WHERE id = $1', [id])).rows[0];
  const tarifa = (centavos: number) => p.e.admin.query('UPDATE tarifas SET mensual_residente = $2 WHERE privada_id = $1', [norte(), centavos]);
  const pagadoHasta = async (id: string) => (await p.e.admin.query('SELECT pagado_hasta::text AS h FROM tags WHERE id = $1', [id])).rows[0].h;
  const aPagar = (anual: string[] = []) => p.web().get(`${R}/pagos/a-pagar${anual.length ? `?anual=${anual.join(',')}` : ''}`);
  /** El POST del Pagar con su selección (sin pagos abiertos ni el límite por hora de pruebas anteriores). */
  const pagar = async (llave: string, anual?: string[]) => {
    await p.liberarLimite();
    return p.web().post(`${R}/pagos`, { ...CUERPO_PAGAR, ...(anual ? { anual } : {}) }).set('Idempotency-Key', llave);
  };
  const cerrarAbiertos = () => p.e.admin.query("UPDATE pagos_en_linea SET estado = 'rechazado', actualizado_en = now() WHERE titular_id = $1 AND estado IN ('creando', 'pendiente')", [maria()]);
  /** Openpay cobra el cargo del pago y avisa por webhook. */
  const transferir = async (id: string) => {
    const cargo = f.cobrar(id);
    await p.soltarFreno(id);
    expect((await p.webhook(p.evento(cargo.id, id))).status).toBe(200);
    return cargo;
  };
  const renglones = async (ticketId: string) =>
    (await p.e.admin.query(
      'SELECT tipo, tag_id, desde_mes::text AS desde, hasta_mes::text AS hasta, meses_cubiertos AS cubiertos, meses_cobrados AS cobrados, importe_centavos::int AS importe FROM ticket_renglones WHERE ticket_id = $1 ORDER BY tag_id, desde_mes',
      [ticketId],
    )).rows;

  beforeAll(async () => {
    await p.iniciar();
    panel = await entrar(p.e.app, 'admin.demo');
    if (panel.res.body.requiereElegirPrivada) await panel.api.put(`${V}/sesion/privada`, { privadaId: norte() });
  });
  afterAll(async () => {
    await p.e?.cerrar();
  });
  afterEach(async () => {
    await cerrarAbiertos();
    await p.restaurarAdeudo();
    await tarifa(9000);
  });

  it('AC-A2, AC-A3, AC-A8, AC-A11, AC-A12: 10000001 mensual y 10000002 anual con la promo vigente; un ticket, 12 meses cobrados en línea y 11 en la caja', async () => {
    expect((await panel.api.put(`${V}/promos/mes_regalo`, { activa: true })).status).toBe(200);
    try {
      const adeudoAntes = (await p.web().get(`${R}/adeudo`)).body;

      // AC-A3: la caja, el mismo día y con la promo, cobra la anualidad en 11 (lo vencido + 11 de 12 = 13 × $90.00).
      const caja = await panel.api.post(`${V}/cobro/vista-previa`, {
        titularId: maria(), metodo: 'efectivo', renglones: [{ tagId: t2(), esquema: 'mensual', desde: '2026-10', meses: 2 }, { tagId: t2(), esquema: 'anual' }],
      });
      expect([caja.status, caja.body.totalCentavos]).toEqual([200, 13 * 9000]);

      // La vista previa: la opción en los dos TAGs (Q3-A) y la selección con 10000002 anual.
      const v = await aPagar([t2()]);
      expect(v.status).toBe(200);
      expect(v.body.renglones.map((r: { tagId: string; tipo: string; desdeMes: string; hastaMes: string; meses: number; importeCentavos: number; pago: number }) =>
        [r.tagId, r.tipo, r.desdeMes, r.hastaMes, r.meses, r.importeCentavos, r.pago])).toEqual([
        [t1(), 'mensual', '2026-12', '2026-12', 1, 9000, 1],
        [t2(), 'mensual', '2026-10', '2026-11', 2, 18000, 1],
        [t2(), 'anual', '2026-12', '2027-11', 12, 108000, 1],
      ]);
      expect(v.body.renglones.map((r: { opcionAnual: unknown }) => r.opcionAnual)).toEqual([
        { elegida: false, vencidas: null, desde: '2026-12', hasta: '2027-11', importeCentavos: 12 * 9000, vencidasCentavos: 0 },
        null,
        { elegida: true, vencidas: { desde: '2026-10', meses: 2 }, desde: '2026-12', hasta: '2027-11', importeCentavos: 14 * 9000, vencidasCentavos: 2 * 9000 },
      ]);
      expect([v.body.totalCentavos, v.body.cargoServicioCentavos, v.body.importeCentavos]).toEqual([15 * 9000, 600, 15 * 9000 + 600]);
      expect(v.body.division).toEqual([{ numero: 1, tagIds: [t1(), t2()], anual: [t2()], cuotaCasa: false, totalCentavos: 15 * 9000, cargoServicioCentavos: 600, importeCentavos: 15 * 9000 + 600 }]);

      const r = await pagar('an-1', [t2()]);
      expect([r.status, r.body.totalCentavos, r.body.importeCentavos, f.cargos.at(-1)?.importe]).toEqual([201, 135000, 135600, '1356.00']);
      // AC-A11: en `pendiente`, el regreso muestra la anualidad desde el desglose congelado en el INSERT.
      expect((await fila(r.body.id)).desglose.renglones.map((x: { tipo: string }) => x.tipo)).toEqual(['mensual', 'mensual', 'anual']);
      const regreso = await p.web().get(`${R}/pagos/${r.body.id}`);
      expect([regreso.status, regreso.body.estado, regreso.body.division]).toEqual([200, 'pendiente', null]);
      expect(regreso.body.conceptos).toEqual([
        { tipo: 'mensual', tagId: t1(), numero: '10000001', unidad: null, desdeMes: '2026-12', hastaMes: '2026-12', meses: 1 },
        { tipo: 'mensual', tagId: t2(), numero: '10000002', unidad: null, desdeMes: '2026-10', hastaMes: '2026-11', meses: 2 },
        { tipo: 'anual', tagId: t2(), numero: '10000002', unidad: null, desdeMes: '2026-12', hastaMes: '2027-11', meses: 12 },
      ]);

      // AC-A2 / AC-A8: el ticket lleva los dos TAGs, 10000002 con 2 vencidas + anualidad de 12 cobrados (14 × tarifa) y el cargo aparte.
      await transferir(r.body.id);
      const pago = await fila(r.body.id);
      expect([pago.estado, pago.total, pago.cargo]).toEqual(['aplicado', 135000, 600]);
      const [ticket] = await p.ticketsDe(r.body.id);
      expect([ticket.metodo, ticket.total]).toEqual(['en_linea', 135000]);
      expect((await p.e.admin.query('SELECT cargo_servicio_centavos::int AS c FROM tickets WHERE id = $1', [ticket.id])).rows[0].c).toBe(600);
      const lineas = await renglones(ticket.id);
      expect(lineas.filter((x: { tag_id: string }) => x.tag_id === t2()).map((x: { tipo: string; desde: string; hasta: string; cubiertos: number; cobrados: number; importe: number }) =>
        [x.tipo, x.desde, x.hasta, x.cubiertos, x.cobrados, x.importe])).toEqual([
        ['mensual', '2026-10-01', '2026-11-01', 2, 2, 18000],
        ['anual', '2026-12-01', '2027-11-01', 12, 12, 108000],
      ]);
      expect(lineas.reduce((n: number, x: { importe: number }) => n + x.importe, 0)).toBe(135000);
      expect([await pagadoHasta(t1()), await pagadoHasta(t2())]).toEqual(['2026-12-01', '2027-11-01']);

      // AC-A12: `GET /residente/adeudo` no cambia con la anualidad (antes: solo mensualidades, $360.00).
      expect([adeudoAntes.totalCentavos, adeudoAntes.conceptos.map((c: { tipo: string }) => c.tipo)]).toEqual([36000, ['mensual', 'mensual']]);
      await p.restaurarAdeudo();
      expect((await p.web().get(`${R}/adeudo`)).body).toEqual(adeudoAntes);
    } finally {
      await panel.api.put(`${V}/promos/mes_regalo`, { activa: false });
    }
  });

  it('follow-up de la T-2 (casos A y B): la transferencia llega después del día de inicio del periodo y la anualidad se aplica con el `desde` congelado, no ADEUDO_PENDIENTE', async () => {
    // Caso A: 10000001 (pagado hasta nov) sin vencidas al crear: anual dic-26..nov-27. Caso B: 10000002 (hasta sep) con vencidas oct-nov y anual dic-26..nov-27.
    const r = await pagar('cruza-1', [t1(), t2()]);
    expect([r.status, r.body.total ?? r.body.totalCentavos]).toEqual([201, 108000 + 18000 + 108000]);
    const config = p.e.app.get<Config>(CONFIG);
    const hoy = config.keyloopHoy;
    // Cruza el día de inicio: hoy ya es enero (el periodo en curso pasa de dic a ene) y `cobrarTag` contaba ahí una vencida más.
    (config as { keyloopHoy?: string }).keyloopHoy = '2027-01-02';
    try {
      await transferir(r.body.id);
    } finally {
      (config as { keyloopHoy?: string }).keyloopHoy = hoy;
    }
    const pago = await fila(r.body.id);
    expect([pago.estado, pago.motivo]).toEqual(['aplicado', null]);
    const [ticket] = await p.ticketsDe(r.body.id);
    // `renglones` ordena por el uuid del TAG (aleatorio): se ordena por caso y por inicio.
    const lineas = (await renglones(ticket.id)).map((x: { tag_id: string; tipo: string; desde: string; hasta: string; importe: number }) => [x.tag_id === t1() ? 'A' : 'B', x.tipo, x.desde, x.hasta, x.importe] as const);
    expect([...lineas].sort((x, y) => x[0].localeCompare(y[0]) || x[2].localeCompare(y[2]))).toEqual([
      ['A', 'anual', '2026-12-01', '2027-11-01', 108000],
      ['B', 'mensual', '2026-10-01', '2026-11-01', 18000],
      ['B', 'anual', '2026-12-01', '2027-11-01', 108000],
    ]);
    expect([await pagadoHasta(t1()), await pagadoHasta(t2())]).toEqual(['2027-11-01', '2027-11-01']);
    // Sin alerta de devolución: nada quedó por reembolsar.
    expect((await p.e.admin.query('SELECT count(*)::int AS n FROM pagos_en_linea_alertas WHERE pago_id = $1', [r.body.id])).rows[0].n).toBe(0);
  });

  it('Q3-A (caso C): al corriente (Adelantar ene), la anualidad se ofrece igual y cubre ene-27..dic-27', async () => {
    await p.e.admin.query("UPDATE tags SET pagado_hasta = '2026-12-01', actualizado_en = now() WHERE id = ANY($1::uuid[])", [[t1(), t2()]]);
    const v = await aPagar([t1()]);
    expect([v.status, v.body.variante]).toEqual([200, 'al_corriente']);
    expect(v.body.renglones.map((r: { tagId: string; tipo: string; desdeMes: string; hastaMes: string }) => [r.tagId, r.tipo, r.desdeMes, r.hastaMes])).toEqual([
      [t1(), 'anual', '2027-01', '2027-12'], [t2(), 'mensual', '2027-01', '2027-01'],
    ]);
    expect(v.body.totalCentavos).toBe(13 * 9000);
  });

  it('AC-A6 (Q1-A, Q-3 B): dos anualidades de $24,000.00 y $28,000.00 pasan del tope ($30,000.00): 2 pagos con su cargo; el POST crea el 1 y, aplicado, sin parámetros se ofrece el 2 de 2', async () => {
    await tarifa(200_000);
    const seleccion = [t1(), t2()];
    const v = await aPagar(seleccion);
    expect(v.status).toBe(200);
    expect(v.body.division).toEqual([
      { numero: 1, tagIds: [t1()], anual: [t1()], cuotaCasa: false, totalCentavos: 2_400_000, cargoServicioCentavos: 600, importeCentavos: 2_400_600 },
      { numero: 2, tagIds: [t2()], anual: [t2()], cuotaCasa: false, totalCentavos: 2_800_000, cargoServicioCentavos: 600, importeCentavos: 2_800_600 },
    ]);
    expect([v.body.totalCentavos, v.body.importeCentavos]).toEqual([2_400_000, 2_400_600]);
    expect(v.body.renglones.map((r: { tagId: string; tipo: string; pago: number }) => [r.tagId, r.tipo, r.pago])).toEqual([[t1(), 'anual', 1], [t2(), 'mensual', 2], [t2(), 'anual', 2]]);

    const uno = await pagar('div-1', seleccion);
    expect([uno.status, uno.body.totalCentavos, uno.body.importeCentavos, uno.body.division, f.cargos.at(-1)?.importe]).toEqual([201, 2_400_000, 2_400_600, { numero: 1, de: 2 }, '24006.00']);
    const congelado = await fila(uno.body.id);
    expect(congelado.borrador.renglones).toEqual([{ tagId: t1(), esquema: 'anual', desde: '2026-12' }]);
    // Q-3 B: el desglose guarda la selección completa y el lugar del pago.
    expect([congelado.desglose.anual, congelado.desglose.division]).toEqual([[...seleccion].sort(), { numero: 1, de: 2 }]);
    // Un pago abierto por titular: mientras el 1 espera, la vista previa da ese pago y otro POST lo devuelve.
    expect((await aPagar(seleccion)).body.pagoEnCurso.id).toBe(uno.body.id);
    expect((await pagar('div-1b', seleccion)).body.id).toBe(uno.body.id);

    await transferir(uno.body.id);
    expect((await fila(uno.body.id)).estado).toBe('aplicado');
    // Q-3 B: sin `?anual` (el residente volvió horas después), el servidor sigue con la elección guardada: el pago 2 de 2, 10000002.
    const v2 = await aPagar();
    expect(v2.body.division).toEqual([{ numero: 2, tagIds: [t2()], anual: [t2()], cuotaCasa: false, totalCentavos: 2_800_000, cargoServicioCentavos: 600, importeCentavos: 2_800_600 }]);
    expect(v2.body.renglones.map((r: { tipo: string; pago: number; opcionAnual: { elegida: boolean } | null }) => [r.tipo, r.pago, r.opcionAnual?.elegida ?? null])).toEqual([['mensual', 2, null], ['anual', 2, true]]);
    // Con `?anual` explícito gana la web: vacío, sin anualidad (solo lo vencido de 10000002) y la numeración empieza de nuevo.
    const sinAnual = await p.web().get(`${R}/pagos/a-pagar?anual=`);
    expect([sinAnual.status, sinAnual.body.division?.map((g: { numero: number; anual: string[] }) => [g.numero, g.anual])]).toEqual([200, [[1, []]]]);
    // Review #102 (M1): `?sinAnual=true` es lo mismo, para clientes que no mandan un arreglo vacío; con `anual` a la vez, 400.
    const ninguna = await p.web().get(`${R}/pagos/a-pagar?sinAnual=true`);
    expect([ninguna.status, ninguna.body.division?.map((g: { numero: number; anual: string[] }) => [g.numero, g.anual])]).toEqual([200, [[1, []]]]);
    expect((await p.web().get(`${R}/pagos/a-pagar?sinAnual=true&anual=${t2()}`)).status).toBe(400);
    const dos = await pagar('div-2');
    expect([dos.status, dos.body.totalCentavos, dos.body.division, f.cargos.at(-1)?.importe]).toEqual([201, 2_800_000, { numero: 2, de: 2 }, '28006.00']);
    await transferir(dos.body.id);
    expect([await pagadoHasta(t1()), await pagadoHasta(t2())]).toEqual(['2027-11-01', '2027-11-01']);
    // Terminada la división, ya no hay selección pendiente.
    expect((await aPagar()).body.codigo).toBe('NADA_QUE_PAGAR');
  });

  it('AC-A7: un TAG que solo pasa del tope se parte: sus vencidas en el pago 1 (con el otro TAG) y su anualidad en el 2', async () => {
    await tarifa(240_000);
    const v = await aPagar([t2()]);
    expect(v.status).toBe(200);
    expect(v.body.division).toEqual([
      { numero: 1, tagIds: [t1(), t2()], anual: [], cuotaCasa: false, totalCentavos: 720_000, cargoServicioCentavos: 600, importeCentavos: 720_600 },
      { numero: 2, tagIds: [t2()], anual: [t2()], cuotaCasa: false, totalCentavos: 2_880_000, cargoServicioCentavos: 600, importeCentavos: 2_880_600 },
    ]);
    const uno = await pagar('parte-1', [t2()]);
    expect([uno.status, uno.body.totalCentavos, uno.body.division]).toEqual([201, 720_000, { numero: 1, de: 2 }]);
    expect((await fila(uno.body.id)).borrador.renglones).toEqual([
      { tagId: t1(), esquema: 'mensual', desde: '2026-12', meses: 1 }, { tagId: t2(), esquema: 'mensual', desde: '2026-10', meses: 2 },
    ]);
    await transferir(uno.body.id);
    expect(await pagadoHasta(t2())).toBe('2026-11-01');
    // Pagadas las vencidas, sigue la anualidad (dic-26..nov-27) como pago 2; la mensualidad de ene de 10000001 (por vencer junto al que
    // debe) ya no cabe con ella y va en el 3. La misma selección explícita sigue la numeración.
    const v2 = await aPagar([t2()]);
    expect(v2.body.division).toEqual([
      { numero: 2, tagIds: [t2()], anual: [t2()], cuotaCasa: false, totalCentavos: 2_880_000, cargoServicioCentavos: 600, importeCentavos: 2_880_600 },
      { numero: 3, tagIds: [t1()], anual: [], cuotaCasa: false, totalCentavos: 240_000, cargoServicioCentavos: 600, importeCentavos: 240_600 },
    ]);
    expect(v2.body.renglones.map((r: { tagId: string; tipo: string; desdeMes: string; hastaMes: string; pago: number }) => [r.tagId, r.tipo, r.desdeMes, r.hastaMes, r.pago])).toEqual([
      [t1(), 'mensual', '2027-01', '2027-01', 3], [t2(), 'anual', '2026-12', '2027-11', 2],
    ]);
    // Para las pruebas siguientes (mismo titular y periodo): un pago sin anualidad (`anual: []`, 1 de 1) aplicado cierra la división.
    const cierre = await pagar('parte-cierre', []);
    expect([cierre.status, cierre.body.division]).toEqual([201, null]);
    await transferir(cierre.body.id);
    expect((await fila(cierre.body.id)).desglose).toMatchObject({ anual: [], division: { numero: 1, de: 1 } });
  });

  it('TOPE_EXCEDIDO solo si no se puede dividir: las vencidas solas pasan del tope', async () => {
    // Tarifa de $15,000.00: las 2 vencidas de 10000002 suman $30,000.00, que con el cargo de $6.00 ya no caben en ningún pago.
    await tarifa(1_500_000);
    const r = await aPagar([t2()]);
    expect([r.status, r.body.codigo]).toEqual([422, 'TOPE_EXCEDIDO']);
    const n = f.cargos.length;
    expect((await pagar('tope-1', [t2()])).body.codigo).toBe('TOPE_EXCEDIDO');
    expect(f.cargos.length).toBe(n);
  });

  describe('AC-A4 y AC-A5: la anualidad no se ofrece', () => {
    it('AC-A5: un titular que no es residente no llega al Pagar (el portal solo admite residentes: 401 SIN_TITULARES) y no hay cargo', async () => {
      // El 422 ANUALIDAD_NO_DISPONIBLE de un TAG sin anualidad (`conAnualidad`) queda como defensa; lo prueban las unitarias.
      await p.e.admin.query("UPDATE titulares SET tipo = 'proveedor' WHERE id = $1", [maria()]);
      try {
        const n = f.cargos.length;
        const v = await aPagar([t1()]);
        expect([v.status, v.body.codigo]).toEqual([401, 'SIN_TITULARES']);
        expect(f.cargos.length).toBe(n);
      } finally {
        await p.e.admin.query("UPDATE titulares SET tipo = 'residente' WHERE id = $1", [maria()]);
        await p.reentrar();
      }
      expect((await aPagar()).status).toBe(200);
    });

    it('AC-A4 (discriminante): privada por casa con un TAG de residente sin casa (no lo cubre la casa y sí trae anualidad): 422 y 0 cargos', async () => {
      const unidad = (await p.e.admin.query('SELECT unidad_id FROM titulares WHERE id = $1', [maria()])).rows[0].unidad_id;
      // Hoy la base no admite un residente sin casa (`titulares_residente_ck`); el caso lo pide el T-0 delta (§1.2), así que se fuerza aquí.
      await p.e.admin.query('ALTER TABLE titulares DROP CONSTRAINT titulares_residente_ck');
      await p.e.admin.query("UPDATE privadas SET modalidad_cobro = 'por_unidad' WHERE id = $1", [norte()]);
      await p.e.admin.query('UPDATE titulares SET unidad_id = NULL WHERE id = $1', [maria()]);
      try {
        // Sin casa, sus TAGs se cobran por TAG (la vista previa sin anualidad sigue), pero no se ofrece la anualidad.
        const sin = await aPagar();
        expect([sin.status, sin.body.renglones.map((r: { tagId: string; opcionAnual: unknown }) => [r.tagId, r.opcionAnual])]).toEqual([200, [[t1(), null], [t2(), null]]]);
        const n = f.cargos.length;
        const v = await aPagar([t1()]);
        expect([v.status, v.body.codigo]).toEqual([422, 'ANUALIDAD_NO_DISPONIBLE']);
        const r = await pagar('casa-1', [t1()]);
        expect([r.status, r.body.codigo]).toEqual([422, 'ANUALIDAD_NO_DISPONIBLE']);
        expect(f.cargos.length).toBe(n);
        expect((await p.e.admin.query("SELECT count(*)::int AS n FROM pagos_en_linea WHERE titular_id = $1 AND llave = 'casa-1'", [maria()])).rows[0].n).toBe(0);
      } finally {
        await p.e.admin.query('UPDATE titulares SET unidad_id = $2 WHERE id = $1', [maria(), unidad]);
        await p.e.admin.query("UPDATE privadas SET modalidad_cobro = 'por_tag' WHERE id = $1", [norte()]);
        await p.e.admin.query("ALTER TABLE titulares ADD CONSTRAINT titulares_residente_ck CHECK (tipo <> 'residente' OR unidad_id IS NOT NULL)");
      }
    });
  });

  describe('cancelar la referencia (Q2-A)', () => {
    it('el titular cancela su referencia pendiente: expirado con motivo CANCELADO, sin CLABE, fuera del tope del día; puede pagar otra cosa', async () => {
      const r = await pagar('c-1');
      expect([r.status, r.body.estado]).toEqual([201, 'pendiente']);
      const c = await p.web().post(`${R}/pagos/${r.body.id}/cancelar`);
      expect([c.status, c.body.estado, c.body.motivo, c.body.spei]).toEqual([200, 'expirado', 'CANCELADO', null]);
      expect(await fila(r.body.id)).toMatchObject({ estado: 'expirado', motivo: 'CANCELADO' });
      expect((await p.bitacoraDe(r.body.id)).map((b: { accion: string }) => b.accion)).toEqual(['crear', 'cancelar']);
      expect((await p.web().post(`${R}/pagos/${r.body.id}/cancelar`)).body.codigo).toBe('PAGO_NO_CANCELABLE');
      // Ya no está en curso: la anualidad se pide con otra referencia.
      const otro = await pagar('c-2', [t2()]);
      expect([otro.status, otro.body.id !== r.body.id, otro.body.totalCentavos]).toEqual([201, true, 15 * 9000]);
    });

    it('spec 055 (AC-9): con la sesión de la app crea la referencia, repite la llave, cancela y vuelve a pagar; el límite por hora sigue y la bitácora guarda el canal', async () => {
      await p.liberarLimite();
      const { token } = (await p.e.api(undefined, '198.51.100.62').post(`${R}/sesion`, { celular: CELULARES_F1R.maria, contrasena: CONTRASENA_F1R })).body;
      const app = p.e.api(token, '198.51.100.62');
      const crear = (llave: string) => app.post(`${R}/pagos`, CUERPO_PAGAR).set('Idempotency-Key', llave);
      const cargos = f.cargos.length;
      const r = await crear('app-1');
      expect([r.status, r.body.estado, r.body.medio, r.body.spei?.clabe]).toEqual([201, 'pendiente', 'spei', expect.stringMatching(/^\d{18}$/)]);
      expect((await crear('app-1')).body.id).toBe(r.body.id);
      expect(f.cargos.length).toBe(cargos + 1);
      // La evidencia de los términos va con el pago, igual que en la web.
      expect((await p.e.admin.query('SELECT version FROM pagos_terminos_aceptaciones WHERE pago_id = $1', [r.body.id])).rows).toEqual([{ version: CUERPO_PAGAR.terminos.version }]);
      const c = await app.post(`${R}/pagos/${r.body.id}/cancelar`);
      expect([c.status, c.body.estado, c.body.motivo]).toEqual([200, 'expirado', 'CANCELADO']);
      expect((await p.bitacoraDe(r.body.id)).map((b) => [b.accion, b.despues.canal])).toEqual([['crear', 'app'], ['cancelar', 'app']]);
      // El límite por hora de la cuenta (5) también corta a la app.
      for (let i = 2; i <= 5; i++) {
        const x = await crear(`app-${i}`);
        expect(x.status).toBe(201);
        expect((await app.post(`${R}/pagos/${x.body.id}/cancelar`)).status).toBe(200);
      }
      const limite = await crear('app-6');
      expect([limite.status, limite.body.codigo]).toEqual([429, 'DEMASIADOS_INTENTOS']);
    });

    it('un pago inexistente o de otro titular: 404', async () => {
      const r = await p.web().post(`${R}/pagos/00000000-0000-4000-8000-000000000000/cancelar`);
      expect([r.status, r.body.codigo]).toEqual([404, 'NO_ENCONTRADO']);
    });

    it('review #102 (M8): Ana, con su sesión, no cancela la referencia de María: 404 y el pago sigue pendiente', async () => {
      const r = await pagar('c-ajeno');
      expect(r.status).toBe(201);
      await p.e.activar(CELULARES_F1R.ana);
      const ip = '198.51.100.61';
      const ana = cookieResidente(await clienteResidenteWeb(p.e.app, undefined, ip).post(`${R}/sesion`, { celular: CELULARES_F1R.ana, contrasena: 'clave-nueva-123' })) as string;
      expect(ana).toBeTruthy();
      const c = await p.e.web(ana, ip).post(`${R}/pagos/${r.body.id}/cancelar`);
      expect([c.status, c.body.codigo]).toEqual([404, 'NO_ENCONTRADO']);
      expect((await fila(r.body.id)).estado).toBe('pendiente');
    });

    it('la transferencia llega después de cancelar y todavía procede: se aplica', async () => {
      const r = await pagar('c-3');
      expect((await p.web().post(`${R}/pagos/${r.body.id}/cancelar`)).status).toBe(200);
      await transferir(r.body.id);
      const pago = await fila(r.body.id);
      expect([pago.estado, pago.total]).toEqual(['aplicado', 36000]);
      expect(await p.ticketsDe(r.body.id)).toHaveLength(1);
    });

    it('la transferencia llega después de cancelar y ya no procede (la caja cobró): por_reembolsar con alerta de devolución manual, sin /refund', async () => {
      const r = await pagar('c-4');
      expect((await p.web().post(`${R}/pagos/${r.body.id}/cancelar`)).status).toBe(200);
      // Mientras tanto la caja cobró esos meses.
      await p.e.admin.query("UPDATE tags SET pagado_hasta = '2026-12-01', actualizado_en = now() WHERE id = ANY($1::uuid[])", [[t1(), t2()]]);
      const reembolsos = f.reembolsos.length;
      await transferir(r.body.id);
      expect(await fila(r.body.id)).toMatchObject({ estado: 'por_reembolsar', motivo: 'PAGO_YA_NO_APLICA:MES_YA_PAGADO', ticket_id: null });
      const alertas = (await p.e.admin.query('SELECT tipo, variante, detalle FROM pagos_en_linea_alertas WHERE pago_id = $1', [r.body.id])).rows;
      // T-3: DEVOLUCION_MANUAL (ya no REEMBOLSO_FALLIDO/spei_manual), por el total más los $6 (la causa no es del residente).
      expect(alertas).toEqual([{
        tipo: 'DEVOLUCION_MANUAL', variante: '',
        detalle: expect.objectContaining({ motivo: 'PAGO_YA_NO_APLICA:MES_YA_PAGADO', importeCentavos: 36600, recibidoCentavos: 36600, aDevolverCentavos: 36600 }),
      }]);
      // El barrido tampoco manda /refund (Openpay no devuelve SPEI): lo devuelve la oficina (T-3).
      await p.e.admin.query("UPDATE pagos_en_linea SET actualizado_en = now() - interval '1 day' WHERE id = $1", [r.body.id]);
      await p.e.app.get(BarridoPagos).correr();
      expect([f.reembolsos.length, (await fila(r.body.id)).estado]).toEqual([reembolsos, 'por_reembolsar']);
      expect((await p.web().get(`${R}/pagos/${r.body.id}`)).body.motivo).toBe('MES_YA_PAGADO');
    });
  });

  /**
   * Review #102 (B1, de dinero): una transferencia tardía a una referencia de anualidad que ya no procede (cancelada o vencida, y la
   * anualidad la pagó otro pago) no se aplica como la anualidad del año siguiente: el borrador congela el inicio de la anualidad y el
   * cobro da MES_YA_PAGADO → `por_reembolsar` sin /refund, con alerta de devolución manual. Para discriminar, 10000002 sin vencidas
   * (pagado hasta nov-26, caso A) y 10000001 pagado a futuro (fuera del Pagar): el pago tardío solo lleva la anualidad.
   */
  describe('B1: una transferencia tardía no compra la anualidad del año siguiente', () => {
    const soloAnualT2 = () => p.e.admin.query("UPDATE tags SET pagado_hasta = CASE WHEN id = $1 THEN '2027-06-01'::date ELSE '2026-11-01'::date END, actualizado_en = now() WHERE id = ANY($2::uuid[])", [t1(), [t1(), t2()]]);
    const anualT2 = async (llave: string) => {
      const r = await pagar(llave, [t2()]);
      expect([r.status, (await fila(r.body.id)).borrador.renglones]).toEqual([201, [{ tagId: t2(), esquema: 'anual', desde: '2026-12' }]]);
      return r.body.id as string;
    };
    /** Llega lo de `id` cuando ya no procede: por_reembolsar, alerta DEVOLUCION_MANUAL, sin /refund (ni del barrido) y sin mover pagado_hasta. */
    const llegaYNoAplica = async (id: string, importeCentavos: number, pagadoEsperado: string) => {
      const reembolsos = f.reembolsos.length;
      await transferir(id);
      expect(await fila(id)).toMatchObject({ estado: 'por_reembolsar', motivo: 'PAGO_YA_NO_APLICA:MES_YA_PAGADO', ticket_id: null });
      const alertas = (await p.e.admin.query('SELECT tipo, variante, detalle FROM pagos_en_linea_alertas WHERE pago_id = $1', [id])).rows;
      expect(alertas).toEqual([{ tipo: 'DEVOLUCION_MANUAL', variante: '', detalle: expect.objectContaining({ importeCentavos, aDevolverCentavos: importeCentavos }) }]);
      await p.e.app.get(BarridoPagos).correr();
      expect([f.reembolsos.length, (await fila(id)).estado, await pagadoHasta(t2())]).toEqual([reembolsos, 'por_reembolsar', pagadoEsperado]);
    };

    it('cancelo la anualidad A, pago la misma anualidad con B y luego llega A: por_reembolsar y pagado hasta nov-27', async () => {
      await soloAnualT2();
      const a = await anualT2('b1-a');
      expect((await p.web().post(`${R}/pagos/${a}/cancelar`)).status).toBe(200);
      const b = await anualT2('b1-b');
      await transferir(b);
      expect([(await fila(b)).estado, await pagadoHasta(t2())]).toEqual(['aplicado', '2027-11-01']);
      await llegaYNoAplica(a, 12 * 9000 + 600, '2027-11-01');
    });

    it('anualidad → mensualidad: cancelo la anualidad, pago dic por mensualidad y llega la anualidad: no compra ene-27..dic-27', async () => {
      await soloAnualT2();
      const a = await anualT2('b1-c');
      expect((await p.web().post(`${R}/pagos/${a}/cancelar`)).status).toBe(200);
      const b = await pagar('b1-d', []);
      expect(b.body.totalCentavos).toBe(9000);
      await transferir(b.body.id);
      expect(await pagadoHasta(t2())).toBe('2026-12-01');
      await llegaYNoAplica(a, 12 * 9000 + 600, '2026-12-01');
    });

    it('mensualidad → anualidad: cancelo la mensualidad, pago la anualidad y llega la mensualidad: por_reembolsar', async () => {
      await soloAnualT2();
      const a = await pagar('b1-e', []);
      expect((await p.web().post(`${R}/pagos/${a.body.id}/cancelar`)).status).toBe(200);
      await transferir(await anualT2('b1-f'));
      await llegaYNoAplica(a.body.id, 9000 + 600, '2027-11-01');
    });

    it('la referencia de anualidad venció (24 h), se pagó con otra y llega la vieja: por_reembolsar', async () => {
      await soloAnualT2();
      const a = await anualT2('b1-g');
      await p.sinTrigger("UPDATE pagos_en_linea SET creado_en = now() - interval '30 hours', expira_en = now() - interval '6 hours' WHERE id = $1", [a]);
      await p.e.app.get(BarridoPagos).correr();
      expect((await fila(a)).estado).toBe('expirado');
      await transferir(await anualT2('b1-h'));
      await llegaYNoAplica(a, 12 * 9000 + 600, '2027-11-01');
    });

    it('el pago 2 de 2: cancelo su referencia, lo pago con otra y llega la cancelada: por_reembolsar', async () => {
      await tarifa(200_000);
      await p.e.admin.query("UPDATE tags SET pagado_hasta = '2026-11-01', actualizado_en = now() WHERE id = ANY($1::uuid[])", [[t1(), t2()]]);
      const uno = await pagar('b1-1', [t1(), t2()]);
      expect(uno.body.division).toEqual({ numero: 1, de: 2 });
      await transferir(uno.body.id);
      const a = await pagar('b1-2a');
      expect([a.body.division, (await fila(a.body.id)).borrador.renglones]).toEqual([{ numero: 2, de: 2 }, [{ tagId: t2(), esquema: 'anual', desde: '2026-12' }]]);
      expect((await p.web().post(`${R}/pagos/${a.body.id}/cancelar`)).status).toBe(200);
      const b = await pagar('b1-2b');
      expect(b.body.division).toEqual({ numero: 2, de: 2 });
      await transferir(b.body.id);
      await llegaYNoAplica(a.body.id, 2_400_600, '2027-11-01');
    });
  });
});
