import { Client } from 'pg';
import { escenarioHttp, paginasPdf } from './arnes';
import { CONTADO, ESPERADO, ESPERADO_F1, FECHA, FOLIO_ANULADO, FOLIO_GASTO_CANCELADO, gastosF1, RETIRO, SALDO_INICIAL, ticketsF1 } from './escenarios/reporte-f1';
import { cerrarViejo, ponerCajaInicial, sinCongelar } from './escenarios/corte';

/**
 * Spec 012: reporte de cierre (AC-1 a AC-8) con las cifras F1 del diseño (frames 14 y 17 a 19, `_generar.py`) como oráculo.
 * Hoy = 2026-12-14 (KEYLOOP_HOY). Los tickets y gastos se siembran con SQL en hora local de Demo Norte (America/Mexico_City, UTC−6),
 * se cierra el día por la API (011) y después se anula el ticket 1287 y se cancela el gasto 15: el reporte los refleja (D-8) y solo
 * "Efectivo en caja" sale del snapshot. Datos sintéticos (nada del Excel). Las pruebas van en orden.
 */
describe('reporte de cierre (spec 012: AC-1 a AC-8)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  const V = '/api/v1';
  const TZ = 'America/Mexico_City';
  let norte: string;
  let empresa: string;
  const titulares: string[] = [];
  const E = ESPERADO_F1;

  const reporte = (u: string, fecha?: string) => e.api(u).get(`${V}/reportes/cierre${fecha ? `?fecha=${fecha}` : ''}`);
  const pdf = (u: string, fecha: string) => e.api(u).get(`${V}/reportes/cierre/pdf?fecha=${fecha}`).buffer(true).parse((res, cb) => {
    const trozos: Buffer[] = [];
    res.on('data', (c: Buffer) => trozos.push(c));
    res.on('end', () => cb(null, Buffer.concat(trozos)));
  });
  const ticket = (local: string, metodo: string, total: number, titular: string, folio: number) =>
    db.query(
      `INSERT INTO tickets (empresa_id, privada_id, folio, estado, titular_id, cajero_id, tarifa_id, metodo, subtotal_centavos, extras_centavos, base_iva_centavos, iva_centavos, total_centavos, idempotency_key, creado_en)
       SELECT $1, $2, $3, 'vigente', $4, $5, t.id, $6, $7, 0, $7, 0, $7, gen_random_uuid()::text, ($8::timestamp AT TIME ZONE $9)
       FROM tarifas t WHERE t.privada_id = $2 LIMIT 1`,
      [empresa, norte, folio, titular, e.ids.usuarios['caja.norte'], metodo, total, local, TZ],
    );

  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte'], { hoy: FECHA });
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
    norte = e.ids.privadas.norte;
    empresa = e.ids.empresas.innovaccess;
    await db.query('UPDATE privadas SET zona_horaria = $1 WHERE id = $2', [TZ, norte]);
    for (let i = 0; i <= 16; i++) {
      const r = await db.query(
        `INSERT INTO titulares (empresa_id, privada_id, tipo, nombre, busqueda, celular) VALUES ($1, $2, 'proveedor', $3, $4, $5) RETURNING id`,
        [empresa, norte, `Titular Reporte ${i}`, `titular reporte ${i}`, `87199000${String(i).padStart(2, '0')}`],
      );
      titulares.push(r.rows[0].id);
    }
    for (const t of ticketsF1()) await ticket(t.local, t.metodo, t.centavos, titulares[t.titular], t.folio);
    for (const g of gastosF1()) {
      const cancelado = g.estado === 'cancelado';
      await db.query(
        `INSERT INTO gastos (empresa_id, privada_id, folio, monto_centavos, concepto, autorizo, usuario_id, idempotency_key, creado_en, estado, cancelado_en, cancelado_por, cancelado_motivo, cancelado_autorizo_por)
         VALUES ($1, $2, $3, $4, $5, $6, $7, gen_random_uuid()::text, ($8::timestamp AT TIME ZONE $9), $10,
                 CASE WHEN $11 THEN ($8::timestamp AT TIME ZONE $9) + interval '10 minutes' END, CASE WHEN $11 THEN $7::uuid END, CASE WHEN $11 THEN 'prueba' END, CASE WHEN $11 THEN $12::uuid END)`,
        [empresa, norte, g.folio, g.centavos, g.concepto, g.autorizo, e.ids.usuarios[g.usuario], g.local, TZ, g.estado, cancelado, e.ids.usuarios['super.norte']],
      );
    }
    // Primer cierre (011), del administrador con el saldo inicial; sin desglose, como los que ya existen (las cifras del diseño son de esa fórmula).
    await ponerCajaInicial(db, norte, FECHA, SALDO_INICIAL);
    const c = await cerrarViejo(e.api('admin.demo'), db, {
      fecha: FECHA, esperadoCentavos: ESPERADO, contadoCentavos: CONTADO, retiroBancoCentavos: RETIRO, observaciones: 'Faltaron 50 pesos',
    });
    expect([c.status, c.body.estado]).toEqual([200, 'cerrado']);
    await sinCongelar(db, () => db.query(`UPDATE cierres_caja SET cerrado_en = ('${FECHA} 21:03'::timestamp AT TIME ZONE $1), cerrado_por = $2 WHERE privada_id = $3`, [TZ, e.ids.usuarios['super.norte'], norte]));
    // D-8: después del cierre se anula el 1287 (efectivo, 18:20) y se cancela el gasto 15.
    await db.query(
      `UPDATE tickets SET estado = 'anulado', anulado_en = ('${FECHA} 22:00'::timestamp AT TIME ZONE $1), anulado_por = $2, anulado_motivo = 'x', anulado_autorizo_por = $3 WHERE privada_id = $4 AND folio = $5`,
      [TZ, e.ids.usuarios['caja.norte'], e.ids.usuarios['super.norte'], norte, FOLIO_ANULADO],
    );
    await db.query(
      `UPDATE gastos SET estado = 'cancelado', cancelado_en = ('${FECHA} 22:10'::timestamp AT TIME ZONE $1), cancelado_por = $2, cancelado_motivo = 'x', cancelado_autorizo_por = $3 WHERE privada_id = $4 AND folio = $5`,
      [TZ, e.ids.usuarios['caja.norte'], e.ids.usuarios['super.norte'], norte, FOLIO_GASTO_CANCELADO],
    );
  });
  afterAll(async () => {
    await db.end();
    await e.cerrar();
  });

  it('AC-8 (D-9, Q4): el cajero recibe 403 en datos y PDF; supervisor y administrador ven el YTD', async () => {
    for (const r of [await reporte('caja.norte', FECHA), await e.api('caja.norte').get(`${V}/reportes/cierre/pdf?fecha=${FECHA}`)]) {
      expect([r.status, r.body.codigo]).toEqual([403, 'SIN_PERMISO']);
    }
    for (const u of ['super.norte', 'admin.demo']) {
      const r = await reporte(u, FECHA);
      expect([u, r.status, r.body.resultados.ytd.granTotal]).toEqual([u, 200, E.ytd.efectivo + E.ytd.tarjeta + E.ytd.transferencia - E.ytd.gastos]);
    }
  });

  it('AC-1: DÍA, MTD y YTD con fila y columna de total, en vivo (D-8: anulación y cancelación posteriores incluidas)', async () => {
    const r = (await reporte('super.norte', FECHA)).body;
    expect(r).toMatchObject({ fecha: FECHA, hoy: FECHA, estado: 'cerrado', empresa: 'InnovAccess', privada: { id: norte, nombre: 'Demo Norte' }, mtdDesde: '2026-12-01', ytdDesde: '2026-01-01', datosDesde: '2026-10-01' });
    expect(r.metodos).toEqual(['efectivo', 'tarjeta', 'transferencia']);
    for (const p of ['dia', 'mtd', 'ytd'] as const) {
      const x = E[p];
      const ingresos = x.efectivo + x.tarjeta + x.transferencia;
      expect([p, r.resultados[p]]).toEqual([p, {
        filas: [
          { etiqueta: 'efectivo', valores: [x.efectivo, -x.gastos], total: x.efectivo - x.gastos },
          { etiqueta: 'tarjeta', valores: [x.tarjeta, 0], total: x.tarjeta },
          { etiqueta: 'transferencia', valores: [x.transferencia, 0], total: x.transferencia },
        ],
        totalesColumna: [ingresos, -x.gastos],
        granTotal: ingresos - x.gastos,
      }]);
    }
    // Cuadre contra la base: la suma de tickets vigentes y gastos registrados del año.
    const [{ t, g }] = (await db.query(`SELECT (SELECT sum(total_centavos) FROM tickets WHERE privada_id = $1 AND estado = 'vigente')::bigint AS t, (SELECT sum(monto_centavos) FROM gastos WHERE privada_id = $1 AND estado = 'registrado')::bigint AS g`, [norte])).rows;
    expect([r.resultados.ytd.totalesColumna[0], -r.resultados.ytd.totalesColumna[1]]).toEqual([Number(t), Number(g)]);
  });

  it('AC-2: forma de pago DÍA, MTD y YTD; el gran total de cada pastel es la suma de sus segmentos', async () => {
    const r = (await reporte('super.norte', FECHA)).body;
    const casos = [['dia', E.pctDia, 1_465_000], ['mtd', E.pctMtd, 18_183_000], ['ytd', E.pctYtd, 57_600_000]] as const;
    for (const [p, pct, total] of casos) {
      const fp = r.formaDePago[p];
      expect([p, fp.granTotalCentavos, fp.segmentos.reduce((s: number, x: { centavos: number }) => s + x.centavos, 0), fp.segmentos.map((s: { porcentajeDecimas: number }) => s.porcentajeDecimas)]).toEqual([p, total, total, pct]);
    }
  });

  it('AC-3: gasto YTD por mes con "Sin datos" antes de datosDesde y % redondeados por separado', async () => {
    const r = (await reporte('super.norte', FECHA)).body;
    expect(r.gastosYtdPorMes.meses).toHaveLength(12);
    expect(r.gastosYtdPorMes.meses.slice(0, 9).every((m: { centavos: null }) => m.centavos === null)).toBe(true);
    expect(r.gastosYtdPorMes.meses.slice(9).map((m: { mes: string; centavos: number; porcentajeDecimas: number }) => [m.mes, m.centavos, m.porcentajeDecimas])).toEqual(
      Object.entries(E.gastoMes).map(([m, [c, p]]) => [m, c, p]),
    );
    expect(r.gastosYtdPorMes.totalCentavos).toBe(E.ytd.gastos);
  });

  it('AC-4: productividad por hora local (spec 037 sustituye D-11: de la primera a la última hora con cobros en caja) y clientes atendidos (D-2); un día sin tickets da ceros', async () => {
    const r = (await reporte('super.norte', FECHA)).body;
    expect(r.productividad).toMatchObject(E.productividad);
    expect(r.productividad.horas.map((h: { hora: number }) => h.hora)).toEqual([8, 9, 10, 11, 12, 13, 14, 15, 16, 17]);
    const vacio = (await reporte('super.norte', '2026-12-13')).body;
    expect(vacio.productividad).toEqual({ clientesAtendidos: 0, tickets: 0, totalCentavos: 0, horasConActividad: 0, ticketsEnCaja: 0, horasDeReloj: 0, primeraHora: null, ultimaHora: null, ticketsPorHoraDecimas: 0, ticketPromedioCentavos: 0, horas: [] });
    expect(vacio.formaDePago.dia).toEqual({ segmentos: ['efectivo', 'tarjeta', 'transferencia'].map((metodo) => ({ metodo, centavos: 0, porcentajeDecimas: null })), granTotalCentavos: 0 });
  });

  it('AC-5: recaudación diaria del 1 al 14 (incluidos los días en cero)', async () => {
    const r = (await reporte('super.norte', FECHA)).body;
    const dias = r.recaudacionDiaria.dias;
    expect(dias.map((d: { dia: number }) => d.dia)).toEqual(Array.from({ length: 14 }, (_, i) => i + 1));
    for (const n of [12, 14] as const) {
      const d = dias[n - 1];
      expect([n, d.efectivoCentavos, d.tarjetaCentavos, d.transferenciaCentavos, d.porcentajeDecimas]).toEqual([n, ...E.recaudacion[n]]);
    }
    expect(dias[5]).toMatchObject({ fecha: '2026-12-06', totalCentavos: 0, porcentajeDecimas: 0 });
    expect(r.recaudacionDiaria.total.totalCentavos).toBe(E.recaudacion.total);
  });

  it('AC-8 (D-8): Efectivo en caja sale del snapshot y los movimientos posteriores en vivo; gastos del día con el cancelado', async () => {
    const r = (await reporte('super.norte', FECHA)).body;
    const c = E.caja;
    expect(r.efectivoEnCaja).toEqual({
      cerradoPor: { id: e.ids.usuarios['super.norte'], nombre: expect.any(String) }, cerradoEn: expect.any(String), horaCierre: '21:03',
      saldoInicialCentavos: c.saldoInicial, efectivoCobradoCentavos: c.efectivo, gastosEfectivoCentavos: c.gastos, retiroBancoCentavos: c.retiro,
      saldoCalculadoCentavos: c.saldoCalculado, ajusteSaldoCentavos: 0, correccionesCentavos: 0, correcciones: 0, original: null, saldoInicialCorregido: null, saldoAContinuarCentavos: c.saldoCalculado, contadoCentavos: c.contado,
      diferenciaCentavos: c.diferencia, movimientosPosteriores: c.posteriores, efectoPosteriorCentavos: c.efecto,
    });
    expect(r.gastosDelDia.items.map((g: { folio: number; hora: string; estado: string; autorizo: string | null; registradoPor: { nombre: string } }) => [g.folio, g.hora, g.estado, g.autorizo])).toEqual([
      [13, '08:31', 'cancelado', null], [14, '09:12', 'registrado', 'Administración'], [15, '12:05', 'cancelado', null], [16, '17:40', 'registrado', 'Administración'],
    ]);
    expect(r.gastosDelDia.totalCentavos).toBe(E.dia.gastos);
    // Un día sin cierre se marca abierto ("Día sin cerrar") y no trae Efectivo en caja.
    expect((await reporte('super.norte', '2026-12-13')).body).toMatchObject({ estado: 'abierto', efectivoEnCaja: null });
  });

  it('AC-8: fechas: hoy por omisión, 422 FECHA_FUTURA y 400 con una fecha inválida', async () => {
    expect((await reporte('super.norte')).body.fecha).toBe(FECHA);
    const futura = await reporte('super.norte', '2026-12-15');
    expect([futura.status, futura.body.codigo]).toEqual([422, 'FECHA_FUTURA']);
    expect((await reporte('super.norte', '2026-02-30')).status).toBe(400);
    expect((await e.api('super.norte').get(`${V}/reportes/cierre/pdf?fecha=2026-12-15`)).status).toBe(422);
  });

  it('AC-8: aislamiento RLS: con Demo Sur activa no se ve nada de Demo Norte', async () => {
    const admin = e.api('admin.demo');
    expect((await admin.put(`${V}/sesion/privada`, { privadaId: e.ids.privadas.sur })).status).toBeLessThan(300);
    const r = (await reporte('admin.demo', FECHA)).body;
    expect(r).toMatchObject({ privada: { id: e.ids.privadas.sur }, datosDesde: null, estado: 'abierto', efectivoEnCaja: null, gastosDelDia: { items: [], totalCentavos: 0 } });
    expect([r.resultados.ytd.granTotal, r.formaDePago.ytd.granTotalCentavos, r.gastosYtdPorMes.totalCentavos]).toEqual([0, 0, 0]);
    await admin.put(`${V}/sesion/privada`, { privadaId: norte });
  });

  it('AC-7 y R-9: el PDF sale de los mismos datos, A4 apaisado, sin páginas en blanco y con "Página n de m"', async () => {
    const r = await pdf('super.norte', FECHA);
    expect(r.status).toBe(200);
    expect(r.headers['content-type']).toBe('application/pdf');
    expect(r.headers['content-disposition']).toBe(`attachment; filename="reporte-cierre-demo-norte-${FECHA}.pdf"`);
    const paginas = paginasPdf(r.body as Buffer);
    expect(paginas.length).toBeGreaterThanOrEqual(2);
    paginas.forEach((p, i) => {
      expect(p.lineas.filter((l) => !l.texto.startsWith('Reporte de cierre · ') && !l.texto.startsWith('Página ')).length).toBeGreaterThan(0);
      expect(p.texto).toContain(`Página ${i + 1} de ${paginas.length}`);
    });
    const texto = paginas.map((p) => p.texto).join('\n');
    for (const t of ['Reporte de cierre de caja', 'InnovAccess · Demo Norte · lunes 14 de diciembre de 2026', '$14,650.00', '-$1,680.00', '$576,000.00', '42.7 %', '24.6 %', '32.8 %', '1.7', '$861.76',
      'Efectivo en caja · al cierre, 21:03', '$8,689.80 · Faltan $50.00', '+$45.50', 'Total MTD', '$181,830.00', '38.9 %', 'Total del día (sin cancelados)', 'Material de limpieza', 'Cancelado']) {
      expect([t, texto.includes(t)]).toEqual([t, true]);
    }
    expect((r.body as Buffer).toString('latin1')).toContain('/MediaBox [0 0 841.89 595.28]');
  });

  it('día vacío y sin cerrar: el PDF lo marca "Día sin cerrar" y dibuja los pasteles "Sin cobros"', async () => {
    const texto = paginasPdf((await pdf('super.norte', '2026-12-13')).body as Buffer).map((p) => p.texto).join('\n');
    expect(texto).toContain('Día sin cerrar');
    expect(texto).toContain('Sin gastos registrados este día.');
    expect(texto).toContain('Sin cobros');
  });

  it('zona horaria (D-T2): un ticket a las 23:30 locales del 13 (05:30 UTC del 14) es del día 13, en su hora local', async () => {
    await ticket('2026-12-13 23:30', 'tarjeta', 12_345, titulares[0], 9_001);
    const d13 = (await reporte('super.norte', '2026-12-13')).body;
    expect([d13.resultados.dia.totalesColumna[0], d13.productividad.horas]).toEqual([12_345, [{ hora: 23, tickets: 1, totalCentavos: 12_345, ticketPromedioCentavos: 12_345, clientes: 1 }]]);
    const d14 = (await reporte('super.norte', FECHA)).body;
    expect(d14.resultados.dia.totalesColumna[0]).toBe(E.dia.efectivo + E.dia.tarjeta + E.dia.transferencia);
    expect(d14.resultados.mtd.totalesColumna[0]).toBe(E.recaudacion.total + 12_345);
    expect(d14.recaudacionDiaria.dias[12].tarjetaCentavos).toBe(12_345);
  });
});
