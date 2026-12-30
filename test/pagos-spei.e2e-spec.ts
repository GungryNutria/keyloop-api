import { CUERPO_PAGAR, entrar, textoPdf } from './arnes';
import { openpayFalso, referenciaSandbox } from './openpay-falso';
import { R, piezas } from './pagos-piezas';
import { BarridoPagos } from '../src/modulos/pagos/barrido';
import { conCajaInicial, contando } from './escenarios/corte';

const V = '/api/v1';

/**
 * Spec 025, T-1 (ADR 0008, puntos 1 a 5): el pago en línea por SPEI de punta a punta con el falso de Openpay. María (F1-R) debe $360.00
 * (10000001 y 10000002); hoy = 2026-12-05. El cargo por servicio de $6.00 va aparte del total del ticket: Openpay cobra $366.00, el ticket
 * dice $360.00 y lleva `cargo_servicio_centavos = 600`; el corte no lo suma y el 012 lo muestra como renglón informativo.
 */
describe('pago en línea por SPEI (spec 025, T-1)', () => {
  const f = openpayFalso();
  const p = piezas(f, 'spei');
  let panel: Awaited<ReturnType<typeof entrar>>;
  let pago1 = '';
  let ticket1 = '';
  const binario = (r: ReturnType<ReturnType<typeof p.web>['get']>) =>
    r.buffer(true).parse((res, cb) => {
      const trozos: Buffer[] = [];
      res.on('data', (c: Buffer) => trozos.push(c));
      res.on('end', () => cb(null, Buffer.concat(trozos)));
    });
  const fila = async (id: string) =>
    (await p.e.admin.query(
      `SELECT estado, medio, total_centavos::int AS total, cargo_servicio_centavos::int AS cargo, desglose, url_pago, cargo_id, spei_clabe, spei_banco, spei_referencia, spei_convenio,
              round(extract(epoch FROM expira_en - creado_en) / 3600)::int AS horas, motivo, ticket_id
         FROM pagos_en_linea WHERE id = $1`,
      [id],
    )).rows[0];

  beforeAll(async () => {
    await p.iniciar();
    panel = await entrar(p.e.app, 'admin.demo');
    if (panel.res.body.requiereElegirPrivada) await panel.api.put(`${V}/sesion/privada`, { privadaId: p.e.ids.privadas.norte });
  });
  afterAll(async () => {
    await p.e?.cerrar();
  });

  it('la vista previa muestra el cargo antes de pagar: cuotas $360.00 + cargo $6.00 = $366.00', async () => {
    const r = await p.web().get(`${R}/pagos/a-pagar`);
    expect([r.status, r.body.medio, r.body.totalCentavos, r.body.cargoServicioCentavos, r.body.importeCentavos]).toEqual([200, 'spei', 36000, 600, 36600]);
    // Spec 025 (frame 05): en la privada por TAG los renglones son de TAG y no llevan `tagsIncluidos` (solo la cuota de la casa); el campo viaja, en nulo.
    expect(r.body.renglones.length).toBeGreaterThan(0);
    expect(r.body.renglones.map((x: { tipo: string; tagsIncluidos?: number | null }) => [x.tipo, x.tagsIncluidos])).toEqual(r.body.renglones.map((x: { tipo: string }) => [x.tipo, null]));
  });

  it('el Pagar crea el cargo bank_account por $366.00 con due_date a +24 h; la respuesta trae la referencia; la fila la congela', async () => {
    const r = await p.web().post(`${R}/pagos`, CUERPO_PAGAR).set('Idempotency-Key', 's-1');
    expect(r.status).toBe(201);
    pago1 = r.body.id;
    const cargo = f.cargoDe(pago1);
    const ref = referenciaSandbox(cargo.id);
    expect(r.body).toMatchObject({
      estado: 'pendiente', medio: 'spei', totalCentavos: 36000, cargoServicioCentavos: 600, importeCentavos: 36600, url: null,
      spei: { clabe: ref.clabe, banco: 'STP', referencia: ref.referencia, venceEn: r.body.expiraEn, importeCentavos: 36600, convenio: ref.convenio },
      division: null,
    });
    expect(Math.abs(new Date(r.body.expiraEn).getTime() - Date.now() - 24 * 3_600_000)).toBeLessThan(60_000);
    const enviado = f.cargos.at(-1);
    expect(enviado).toMatchObject({ medio: 'spei', ordenId: pago1, importe: '366.00' });
    expect(Math.abs((enviado?.venceEn?.getTime() ?? 0) - new Date(r.body.expiraEn).getTime())).toBeLessThan(1000);
    expect(cargo).toMatchObject({ metodo: 'bank_account', importeCentavos: 36600, estado: 'in_progress' });
    // Spec 025, T-2: el desglose (los renglones de la vista previa) se congela en el INSERT.
    expect(await fila(pago1)).toMatchObject({
      estado: 'pendiente', medio: 'spei', total: 36000, cargo: 600, url_pago: null,
      desglose: {
        version: 1,
        renglones: [
          { tipo: 'mensual', numero: '10000001', unidad: null, desdeMes: '2026-12', hastaMes: '2026-12', meses: 1, importeCentavos: 9000 },
          { tipo: 'mensual', numero: '10000002', unidad: null, desdeMes: '2026-10', hastaMes: '2026-12', meses: 3, importeCentavos: 27000 },
        ],
        // Q-3 B: sin anualidad ni división (un solo pago).
        anual: [], division: { numero: 1, de: 1 },
      }, cargo_id: cargo.id, spei_clabe: ref.clabe, spei_banco: 'STP',
      spei_referencia: ref.referencia, spei_convenio: ref.convenio, horas: 24,
    });
    // La bitácora del intento lleva el medio y el cargo.
    expect((await p.bitacoraDe(pago1))[0].despues).toEqual({ medio: 'spei', totalCentavos: 36000, cargoServicioCentavos: 600, periodo: '2027-01', canal: 'web' });
    // Lo congelado no cambia: ni la referencia ya fijada, ni el medio, ni el cargo (trigger, también para el superusuario).
    for (const set of ["spei_clabe = '000000000000000000'", "medio = 'tarjeta'", 'cargo_servicio_centavos = 0', "desglose = '{}'::jsonb"]) {
      const error = await p.e.admin.query(`UPDATE pagos_en_linea SET ${set} WHERE id = $1`, [pago1]).then(() => null, (x: { code?: string }) => x.code);
      expect([set, error]).toEqual([set, '42501']);
    }
  });

  it('la transferencia por el importe exacto aplica: ticket en_linea de $360.00 con el cargo aparte (no es un renglón); detalle, lista y PDF', async () => {
    const cargo = f.cobrar(pago1);
    expect((await p.webhook(p.evento(cargo.id, pago1))).status).toBe(200);
    expect(await fila(pago1)).toMatchObject({ estado: 'aplicado', motivo: null });
    const [t] = await p.ticketsDe(pago1);
    ticket1 = t.id;
    expect(t).toMatchObject({ metodo: 'en_linea', cajero_id: null, autor_sistema: 'pasarela', total: 36000, referencia: cargo.id });
    expect((await p.e.admin.query('SELECT cargo_servicio_centavos::int AS c FROM tickets WHERE id = $1', [t.id])).rows[0].c).toBe(600);
    // El cargo no es un renglón: los renglones suman el total.
    const renglones = (await p.e.admin.query('SELECT tipo, importe_centavos::int AS importe FROM ticket_renglones WHERE ticket_id = $1', [t.id])).rows;
    expect(renglones.reduce((s: number, x: { importe: number }) => s + x.importe, 0)).toBe(36000);
    expect(renglones.filter((x: { importe: number }) => x.importe === 600)).toEqual([]);
    expect(await p.movidos()).toBe(2);

    const detalle = await panel.api.get(`${V}/tickets/${t.id}`);
    expect([detalle.status, detalle.body.totalCentavos, detalle.body.cargoServicioCentavos]).toEqual([200, 36000, 600]);
    const lista = await p.web().get(`${R}/tickets`);
    expect(lista.body.items.find((x: { id: string }) => x.id === t.id)).toMatchObject({ metodo: 'en_linea', totalCentavos: 36000, cargoServicioCentavos: 600, medio: 'spei' });
    // Seguimiento de la 025: los tickets de la caja del mismo titular no traen medio.
    expect(lista.body.items.filter((x: { metodo: string }) => x.metodo !== 'en_linea').map((x: { medio: unknown }) => x.medio)).toEqual(lista.body.items.filter((x: { metodo: string }) => x.metodo !== 'en_linea').map(() => null));
    // El regreso ya no da la referencia (aplicado).
    expect((await p.web().get(`${R}/pagos/${pago1}`)).body).toMatchObject({ estado: 'aplicado', spei: null, importeCentavos: 36600, recibidoEn: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/) });

    // PDF de la caja y del residente: el Total es el del ticket y el cargo va aparte, con lo que se pagó.
    for (const r of [await binario(panel.api.get(`${V}/tickets/${t.id}/pdf`)), await binario(p.web().get(`${R}/tickets/${t.id}/pdf`))]) {
      expect(r.status).toBe(200);
      const texto = textoPdf(r.body as Buffer);
      expect(texto).toContain('$360.00');
      expect(texto).toContain('Cargo por servicio en línea');
      expect(texto).toContain('$6.00');
      expect(texto).toContain('Total pagado');
      expect(texto).toContain('$366.00');
    }
  });

  it('discriminante: una transferencia por el total sin el cargo ($360.00) no se aplica: MONTO_DISTINTO con alerta y sin ticket', async () => {
    const id = await p.pagar('s-2');
    const cargo = f.cobrar(id, { importeCentavos: 36000 });
    expect((await p.webhook(p.evento(cargo.id, id))).status).toBe(200);
    expect(await fila(id)).toMatchObject({ motivo: 'MONTO_DISTINTO', ticket_id: null });
    expect(await p.ticketsDe(id)).toEqual([]);
    const [alerta] = (await p.e.admin.query("SELECT tipo, detalle FROM pagos_en_linea_alertas WHERE pago_id = $1 AND tipo = 'MONTO_DISTINTO'", [id])).rows;
    expect(alerta.detalle).toMatchObject({ medio: 'spei', totalCentavos: 36000, importeCentavos: 36600, cobradoCentavos: 36000, metodo: 'bank_account' });
  });

  it('B1 (review #100): el POST a Openpay se corta después de crear el cargo; el barrido lo adopta con su CLABE y el residente la ve', async () => {
    await p.e.admin.query("UPDATE pagos_en_linea SET estado = 'rechazado', actualizado_en = now() WHERE titular_id = $1 AND estado IN ('creando', 'pendiente')", [p.e.ids.titulares.maria]);
    await p.restaurarAdeudo();
    await p.liberarLimite();
    // Openpay creó el cargo (con su referencia), pero la respuesta nunca llegó: el Pagar responde 502 y el pago queda en `creando`.
    f.responder = (_d, normal) => (normal(), { ok: false, motivo: 'timeout', estado: null, codigo: null });
    const r = await p.web().post(`${R}/pagos`, CUERPO_PAGAR).set('Idempotency-Key', 's-corte');
    expect(r.status).toBe(502);
    const [{ id }] = (await p.e.admin.query("SELECT id FROM pagos_en_linea WHERE titular_id = $1 AND llave = 's-corte'", [p.e.ids.titulares.maria])).rows;
    expect(await fila(id)).toMatchObject({ estado: 'creando', cargo_id: null, spei_clabe: null });
    // El barrido adopta el `creando` de más de 2 minutos (lo busca por `order_id`).
    await p.sinTrigger("UPDATE pagos_en_linea SET creado_en = now() - interval '3 minutes' WHERE id = $1", [id]);
    await p.e.app.get(BarridoPagos).correr();
    const cargo = f.cargoDe(id);
    const ref = referenciaSandbox(cargo.id);
    expect(await fila(id)).toMatchObject({ estado: 'pendiente', cargo_id: cargo.id, spei_clabe: ref.clabe, spei_banco: 'STP', spei_referencia: ref.referencia, motivo: null });
    // El residente ya tiene a dónde transferir (con el código anterior, `spei: null` durante las 24 h de la referencia).
    const vista = await p.web().get(`${R}/pagos/${id}`);
    expect([vista.status, vista.body.estado, vista.body.spei]).toEqual([200, 'pendiente', { clabe: ref.clabe, banco: 'STP', referencia: ref.referencia, venceEn: vista.body.expiraEn, importeCentavos: 36600, convenio: ref.convenio }]);
  });

  it('referencia de 24 h y barrido de 96 h: vencida sin pago pasa a expirado; si llega la transferencia dentro de la ventana, se aplica', async () => {
    const id = await p.pagar('s-3');
    // 30 h después: la referencia (24 h) ya venció, pero el pago sigue en la ventana SPEI (96 h; la de la tarjeta es de 48 h).
    await p.sinTrigger("UPDATE pagos_en_linea SET creado_en = now() - interval '30 hours', expira_en = now() - interval '6 hours' WHERE id = $1", [id]);
    const barrido = p.e.app.get(BarridoPagos);
    await barrido.correr();
    expect((await fila(id)).estado).toBe('expirado');
    // A las 60 h: fuera de la ventana de la tarjeta, dentro de la de SPEI; a las 100 h, fuera de las dos (revisión manual).
    const enVentana = async (horas: number) => {
      await p.sinTrigger('UPDATE pagos_en_linea SET creado_en = now() - make_interval(hours => $2) WHERE id = $1', [id, horas]);
      return (await p.e.admin.query('SELECT pago_id FROM pagos_por_conciliar(2, 48, 96) WHERE pago_id = $1', [id])).rows.length;
    };
    expect([await enVentana(60), await enVentana(100)]).toEqual([1, 0]);
    // La transferencia llega tarde (a las 60 h): el barrido la aplica.
    await enVentana(60);
    await p.restaurarAdeudo();
    f.cobrar(id);
    await barrido.correr();
    expect((await fila(id)).estado).toBe('aplicado');
  });

  it('AC-A9 (el corte; la Y de la proyección es de la T-4): el corte no suma los $6: el cierre guarda $360.00 en línea y el 012 da el cargo como renglón informativo fuera del granTotal', async () => {
    const DIA = '2026-12-04';
    const tz = (await p.e.admin.query('SELECT zona_horaria FROM privadas WHERE id = $1', [p.e.ids.privadas.norte])).rows[0].zona_horaria;
    await p.e.admin.query('UPDATE tickets SET creado_en = ($1::timestamp AT TIME ZONE $2) WHERE id = $3', [`${DIA} 12:00`, tz, ticket1]);

    const rep = await panel.api.get(`${V}/reportes/cierre?fecha=${DIA}`);
    expect(rep.status).toBe(200);
    const dia = rep.body.resultados.dia;
    expect(dia.filas.find((x: { etiqueta: string }) => x.etiqueta === 'en_linea')).toEqual({ etiqueta: 'en_linea', valores: [36000, 0], total: 36000 });
    expect(dia.cargoServicio).toEqual({ centavos: 600 });
    expect(dia.granTotal).toBe(dia.totalesColumna.reduce((s: number, x: number) => s + x, 0) + (dia.reembolsos?.totalCentavos ?? 0));
    expect(rep.body.formaDePago.dia.segmentos.find((x: { metodo: string }) => x.metodo === 'en_linea')).toMatchObject({ centavos: 36000 });

    const cerrar = async (esperadoCentavos: number) =>
      panel.api.post(`${V}/cierres`, contando(await conCajaInicial(p.e.admin, p.e.ids.privadas.norte, { fecha: DIA, saldoInicialCentavos: 10_000, esperadoCentavos, contadoCentavos: esperadoCentavos, retiroBancoCentavos: 0 })));
    let cierre = await cerrar(10_000);
    if (cierre.status === 409 && cierre.body.codigo === 'CIFRAS_CAMBIARON') cierre = await cerrar(cierre.body.detalles.esperadoCentavos);
    expect([cierre.status, cierre.body.estado]).toEqual([201, 'cerrado']);
    const [{ en_linea: enLinea }] = (await p.e.admin.query("SELECT resumen->'porMetodo'->'en_linea' AS en_linea FROM cierres_caja WHERE privada_id = $1 AND fecha = $2", [p.e.ids.privadas.norte, DIA])).rows;
    expect(enLinea).toEqual({ tickets: 1, centavos: 36000 });
  });
});
