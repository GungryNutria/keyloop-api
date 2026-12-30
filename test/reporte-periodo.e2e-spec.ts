import { entrar, esperarBloqueo } from './arnes';
import { prepararDevoluciones } from './escenarios/devoluciones';
import { paginasPdf } from './pdf-paginas';
import { contando, ponerCajaInicial } from './escenarios/corte';

/**
 * Spec 054: reportes de Mes y Año contra el de Día, que es el oráculo (MTD, YTD y el efecto posterior de cada corte). Hoy = 2026-12-14
 * (KEYLOOP_HOY). La anulación con devolución (043) y «anular y cobrar de nuevo» (052) se hacen por la API y después se mueven de fecha; lo demás
 * se siembra con SQL en hora local de Demo Norte (America/Mexico_City, UTC−6) y los días se cierran por la API. Datos inventados. Las pruebas
 * van en orden.
 */
const HOY = '2026-12-14';
const TZ = 'America/Mexico_City';
const V = '/api/v1';

type Fila = { clave: string; cobradoCentavos: number; gastosCentavos: number; devolucionesCentavos: number; netoCentavos: number; tickets: number; cortes: number; diasSinCerrar: number };

describe('reportes de Mes y Año (spec 054)', () => {
  let x: Awaited<ReturnType<typeof prepararDevoluciones>>;
  let folio = 9_000;
  const ver = async (ruta: string, u = 'super.norte') => (await x.e.api(u).get(`${V}/reportes/${ruta}`)).body;
  const mes = (m: string) => ver(`mes?mes=${m}`);
  const anio = (a: string) => ver(`anio?anio=${a}`);
  const dia = (f: string) => ver(`cierre?fecha=${f}`);
  const suma = (filas: Fila[], k: Exclude<keyof Fila, 'clave'>) => filas.reduce((s, f) => s + f[k], 0);
  const fila = (r: { filas: Fila[] }, clave: string) => r.filas.find((f) => f.clave === clave);

  const ticket = async (local: string, metodo: string, centavos: number): Promise<string> => {
    const enLinea = metodo === 'en_linea';
    const r = await x.db.query(
      `INSERT INTO tickets (empresa_id, privada_id, folio, estado, titular_id, cajero_id, autor_sistema, tarifa_id, metodo, subtotal_centavos, extras_centavos, base_iva_centavos, iva_centavos, total_centavos, idempotency_key, creado_en)
       SELECT $1, $2, $3, 'vigente', $4, $5, $6, t.id, $7, $8, 0, $8, 0, $8, gen_random_uuid()::text, ($9::timestamp AT TIME ZONE $10)
       FROM tarifas t WHERE t.privada_id = $2 LIMIT 1 RETURNING id`,
      [x.e.ids.empresas.innovaccess, x.norte, ++folio, x.e.ids.titulares.ana, enLinea ? null : x.e.ids.usuarios['caja.norte'], enLinea ? 'pasarela' : null, metodo, centavos, local, TZ],
    );
    return r.rows[0].id;
  };
  const gasto = async (local: string, centavos: number): Promise<string> => (await x.db.query(
    `INSERT INTO gastos (empresa_id, privada_id, folio, monto_centavos, concepto, usuario_id, idempotency_key, creado_en, estado)
     VALUES ($1, $2, $3, $4, 'Gasto de prueba', $5, gen_random_uuid()::text, ($6::timestamp AT TIME ZONE $7), 'registrado') RETURNING id`,
    [x.e.ids.empresas.innovaccess, x.norte, ++folio, centavos, x.e.ids.usuarios['caja.norte'], local, TZ],
  )).rows[0].id;
  const mover = (id: string, local: string) => x.db.query('UPDATE tickets SET creado_en = ($2::timestamp AT TIME ZONE $3) WHERE id = $1', [id, local, TZ]);
  /** Cierra el día por la API con lo contado a `diferencia` del esperado. */
  const cerrar = async (fecha: string, diferencia: number, retiro: number, saldoInicialCentavos?: number) => {
    if (saldoInicialCentavos !== undefined) await ponerCajaInicial(x.db, x.norte, fecha, saldoInicialCentavos);
    const { esperadoCentavos } = await x.corte(fecha);
    const r = await x.e.api('admin.demo').post(`${V}/cierres`, contando({
      fecha, esperadoCentavos, contadoCentavos: esperadoCentavos + diferencia, retiroBancoCentavos: retiro, ...(diferencia ? { observaciones: 'prueba' } : {}),
    }));
    expect([fecha, r.status, r.body.codigo]).toEqual([fecha, 201, undefined]);
  };
  /** Spec 052 por la API: anula `id` y cobra `pesos` en la misma operación. */
  const anularYCobrar = async (id: string, pesos: number): Promise<string> => {
    const r = await x.e.api('caja.norte').post(`${V}/tickets`, {
      titularId: x.e.ids.titulares.ana, renglones: [], extras: { portaTag: 1 }, metodo: 'efectivo', ajuste: { montoCentavos: pesos * 100 - 3_000, motivo: 'monto de la prueba' },
      anulaTicketId: id, motivoAnulacion: 'Se cobró mal', totalEsperadoCentavos: pesos * 100,
    }).set('Idempotency-Key', `per-${id}`);
    expect([r.status, r.body.codigo]).toEqual([201, undefined]);
    return r.body.id;
  };

  beforeAll(async () => {
    x = await prepararDevoluciones(HOY);
    // 043: cobrado el 5 de noviembre, anulado y devuelto en parte el 2 de diciembre.
    const devuelto = await x.cobrar(500);
    await x.anular(devuelto.id, 300, 'efectivo');
    await mover(devuelto.id, '2026-11-05 10:00');
    await x.db.query('UPDATE tickets SET anulado_en = ($2::timestamp AT TIME ZONE $3) WHERE id = $1', [devuelto.id, '2026-12-02 09:00', TZ]);
    await x.db.query('UPDATE devoluciones_ticket SET creado_en = ($2::timestamp AT TIME ZONE $3) WHERE ticket_id = $1', [devuelto.id, '2026-12-02 09:00', TZ]);
    // 043 dentro de días que se cierran: cobrado el 5 y devuelto en efectivo el 10 de noviembre.
    const enCorte = await x.cobrar(100);
    await x.anular(enCorte.id, 60, 'efectivo');
    await mover(enCorte.id, '2026-11-05 12:00');
    await x.db.query('UPDATE tickets SET anulado_en = ($2::timestamp AT TIME ZONE $3) WHERE id = $1', [enCorte.id, '2026-11-10 09:00', TZ]);
    await x.db.query('UPDATE devoluciones_ticket SET creado_en = ($2::timestamp AT TIME ZONE $3) WHERE ticket_id = $1', [enCorte.id, '2026-11-10 09:00', TZ]);
    await gasto('2026-11-05 13:00', 2_000); // sigue vigente después de cerrar
    // 052 entre meses: uno del mismo monto (no entra nada) y otro que cobra $150 más.
    for (const [pesos, nuevo, cuando] of [[400, 400, '2026-12-04 12:00'], [200, 350, '2026-12-03 12:00']] as const) {
      const t = await x.cobrar(pesos);
      const n = await anularYCobrar(t.id, nuevo);
      await mover(t.id, '2026-11-20 10:00');
      await mover(n, cuando);
      await x.db.query('UPDATE tickets SET anulado_en = ($2::timestamp AT TIME ZONE $3) WHERE id = $1', [t.id, cuando, TZ]);
    }
    await ticket('2025-12-31 23:30', 'efectivo', 6_000); // 2026 en UTC
    await ticket('2026-10-20 10:00', 'efectivo', 3_000); // antes del primer cierre (5 de noviembre): no es un día sin cerrar
    await ticket('2026-11-10 10:00', 'efectivo', 80_000);
    const cancelado = await gasto('2026-11-10 11:00', 10_000);
    await ticket('2026-11-12 10:00', 'efectivo', 30_000); // el 12 se salta: el 20 se cierra y ya no se puede cerrar
    await gasto('2026-11-12 11:00', 4_000);
    await ticket('2026-11-15 10:00', 'tarjeta', 25_000);
    const enLinea = await ticket('2026-11-20 11:00', 'en_linea', 40_000);
    await ticket('2026-11-30 23:30', 'transferencia', 12_000); // 1 de diciembre en UTC
    await ticket('2026-12-01 00:10', 'efectivo', 7_000);
    await ticket(`${HOY} 09:00`, 'efectivo', 9_000);

    await cerrar('2026-11-05', -1_000, 20_000, 0);
    await cerrar('2026-11-10', 1_000, 30_000);
    await cerrar('2026-11-20', 0, 0);
    expect((await mes('2026-11')).resultados.filas.at(-1)).toMatchObject({ etiqueta: 'en_linea', total: 40_000 });

    // Después de cerrar: se cancela el gasto del 10, entra un cobro del 20 y se anula el pago en línea del 20.
    await x.db.query("UPDATE gastos SET estado = 'cancelado', cancelado_en = now(), cancelado_por = $2, cancelado_motivo = 'x', cancelado_autorizo_por = $3 WHERE id = $1", [cancelado, x.e.ids.usuarios['caja.norte'], x.e.ids.usuarios['super.norte']]);
    await ticket('2026-11-20 18:00', 'efectivo', 5_000);
    await x.db.query("UPDATE tickets SET estado = 'anulado', anulado_en = now(), anulado_por = $2, anulado_motivo = 'x', anulado_autorizo_por = $2 WHERE id = $1", [enLinea, x.e.ids.usuarios['super.norte']]);
  });
  afterAll(() => x.cerrar());

  it('mes pasado: cifras vivas, el pago en línea anulado desaparece, 23:30 del último día en su mes y cortes aparte', async () => {
    const r = await mes('2026-11');
    expect(r).toMatchObject({
      tipo: 'mes', periodo: '2026-11', desde: '2026-11-01', hasta: '2026-11-30', hoy: HOY, enCurso: false, privada: { id: x.norte }, empresa: 'InnovAccess', zonaHoraria: TZ, datosDesde: '2025-12-31',
      metodos: ['efectivo', 'tarjeta', 'transferencia'], tickets: 9,
      resultados: { totalesColumna: [272_000, -6_000], reembolsos: { totalCentavos: -6_000 }, granTotal: 260_000 },
      formaDePago: { granTotalCentavos: 272_000 },
    });
    // Faltó $10 el 5 y sobró $10 el 10: no se cancelan. El 12 se saltó; el 15 solo tuvo tarjeta. Cambios: +$100 el 10 y +$50 el 20.
    expect(r.cortes).toEqual({ diasCerrados: 3, diasSinCerrar: 1, retiroCentavos: 50_000, faltantesCentavos: 1_000, sobrantesCentavos: 1_000, diasConCambios: 2, efectoPosteriorCentavos: 15_000, cortesCorregidos: 0, faltantesAlCerrarCentavos: 1_000, sobrantesAlCerrarCentavos: 1_000, cambioDesdeAntes: false });
    expect(r.filas).toHaveLength(30);
    expect(fila(r, '2026-11-30')).toEqual({
      clave: '2026-11-30', efectivoCentavos: 0, tarjetaCentavos: 0, transferenciaCentavos: 12_000, enLineaCentavos: 0, cobradoCentavos: 12_000, gastosCentavos: 0, devolucionesCentavos: 0, netoCentavos: 12_000, tickets: 1, cortes: 0, diasSinCerrar: 0,
    });
    expect(fila(r, '2026-11-20')).toMatchObject({ enLineaCentavos: 0, efectivoCentavos: 65_000, tickets: 3, cortes: 1 });
    // Anulado y devuelto en diciembre: noviembre conserva el cobro completo y no lleva la devolución.
    expect(fila(r, '2026-11-05')).toMatchObject({ cobradoCentavos: 60_000, gastosCentavos: 2_000, devolucionesCentavos: 0, tickets: 2 });
    expect(fila(r, '2026-11-10')).toMatchObject({ gastosCentavos: 0, devolucionesCentavos: 6_000, cortes: 1, diasSinCerrar: 0 });
    expect(fila(r, '2026-11-12')).toMatchObject({ cortes: 0, diasSinCerrar: 1 });
  });

  it('mes en curso (por omisión): llega hasta hoy, la devolución y el cobro del 052 van en diciembre, y sin cortes los datos del corte son nulos', async () => {
    const r = await ver('mes');
    expect(r).toMatchObject({ periodo: '2026-12', hasta: HOY, enCurso: true, tickets: 4, resultados: { totalesColumna: [31_000, 0], reembolsos: { totalCentavos: -30_000 }, granTotal: 1_000 } });
    expect(r.filas).toHaveLength(14);
    expect(fila(r, '2026-12-01')).toMatchObject({ cobradoCentavos: 7_000, tickets: 1 });
    expect(fila(r, '2026-12-02')).toMatchObject({ cobradoCentavos: 0, devolucionesCentavos: 30_000, netoCentavos: -30_000 });
    // Los dos sustitutos cuentan como ticket, aunque el del 4 no cobró nada; del otro solo entran los $150 de diferencia.
    expect(fila(r, '2026-12-03')).toMatchObject({ cobradoCentavos: 15_000, tickets: 1 });
    expect(fila(r, '2026-12-04')).toMatchObject({ cobradoCentavos: 0, tickets: 1, diasSinCerrar: 1 });
    // Sin cerrar: 1, 2 (solo devolución), 3 y 4 (solo un ticket cubierto con saldo); hoy está en curso.
    expect(r.cortes).toEqual({ diasCerrados: 0, diasSinCerrar: 4, retiroCentavos: null, faltantesCentavos: null, sobrantesCentavos: null, diasConCambios: 0, efectoPosteriorCentavos: 0, cortesCorregidos: 0, faltantesAlCerrarCentavos: null, sobrantesAlCerrarCentavos: null, cambioDesdeAntes: false });
  });

  it('año (por omisión, el en curso): una fila por mes; el 31 de diciembre a las 23:30 es del año anterior', async () => {
    const r = await ver('anio');
    expect(r).toMatchObject({ tipo: 'anio', periodo: '2026', desde: '2026-01-01', hasta: HOY, enCurso: true, tickets: 14, resultados: { totalesColumna: [306_000, -6_000], granTotal: 264_000 } });
    expect(r.filas.map((f: Fila) => f.clave)).toEqual(Array.from({ length: 12 }, (_, i) => `2026-${String(i + 1).padStart(2, '0')}`));
    expect([fila(r, '2026-11')?.cortes, fila(r, '2026-12')?.cortes]).toEqual([3, 0]);
    expect(r.cortes).toMatchObject({ diasCerrados: 3, diasSinCerrar: 5, faltantesCentavos: 1_000, sobrantesCentavos: 1_000 });
    // La privada empezó a cerrar el 5 de noviembre: octubre y 2025 no tienen días sin cerrar.
    expect(['2026-10', '2026-11', '2026-12'].map((m) => fila(r, m)?.diasSinCerrar)).toEqual([0, 1, 4]);
    const anterior = await anio('2025');
    expect(anterior).toMatchObject({ desde: '2025-01-01', hasta: '2025-12-31', enCurso: false, tickets: 1, resultados: { granTotal: 6_000 }, cortes: { diasSinCerrar: 0 } });
    expect(fila(anterior, '2025-12')).toMatchObject({ efectivoCentavos: 6_000, tickets: 1 });
  });

  it('cuadre 1: la suma de las filas es el total del periodo', async () => {
    for (const r of [await mes('2026-11'), await mes('2026-12'), await anio('2026'), await anio('2025')]) {
      expect([r.periodo, suma(r.filas, 'cobradoCentavos'), 0 - suma(r.filas, 'gastosCentavos')]).toEqual([r.periodo, ...r.resultados.totalesColumna]);
      expect(0 - suma(r.filas, 'devolucionesCentavos')).toBe(r.resultados.reembolsos?.totalCentavos ?? 0);
      expect([suma(r.filas, 'netoCentavos'), suma(r.filas, 'tickets'), suma(r.filas, 'cortes'), suma(r.filas, 'diasSinCerrar')]).toEqual([r.resultados.granTotal, r.tickets, r.cortes.diasCerrados, r.cortes.diasSinCerrar]);
      expect(r.formaDePago.granTotalCentavos).toBe(r.resultados.totalesColumna[0]);
    }
  });

  it('cuadres 2 y 4: mes = suma de sus días = MTD de Día; el efecto posterior es el de los cortes de Día', async () => {
    for (const [m, ultimo] of [['2026-11', '2026-11-30'], ['2026-12', HOY]]) {
      const r = await mes(m);
      let [efecto, cerrados] = [0, 0];
      for (const f of r.filas as Fila[]) {
        const d = await dia(f.clave);
        expect([f.clave, f.cobradoCentavos, 0 - f.gastosCentavos, f.netoCentavos, f.tickets, f.cortes]).toEqual([
          f.clave, ...d.resultados.dia.totalesColumna, d.resultados.dia.granTotal, d.productividad.tickets, d.estado === 'cerrado' ? 1 : 0,
        ]);
        efecto += d.efectivoEnCaja?.efectoPosteriorCentavos ?? 0;
        cerrados += d.estado === 'cerrado' ? 1 : 0;
      }
      const { mtd } = (await dia(ultimo)).resultados;
      expect([m, r.resultados.totalesColumna, r.resultados.granTotal]).toEqual([m, mtd.totalesColumna, mtd.granTotal]);
      expect([m, r.cortes.efectoPosteriorCentavos, r.cortes.diasCerrados]).toEqual([m, efecto, cerrados]);
    }
  });

  it('cuadre 3: año = suma de sus meses = YTD de Día', async () => {
    const r = await anio('2026');
    const d = await dia(HOY);
    expect([r.resultados, r.formaDePago]).toEqual([d.resultados.ytd, d.formaDePago.ytd]);
    for (const f of r.filas as Fila[]) {
      const m = await mes(f.clave);
      expect([f.clave, f.cobradoCentavos, f.gastosCentavos, f.devolucionesCentavos, f.netoCentavos, f.tickets, f.cortes, f.diasSinCerrar]).toEqual([
        f.clave, ...(['cobradoCentavos', 'gastosCentavos', 'devolucionesCentavos', 'netoCentavos', 'tickets', 'cortes', 'diasSinCerrar'] as const).map((k) => suma(m.filas, k)),
      ]);
    }
  });

  it('los días sin cerrar son los mismos que arrastra Corte', async () => {
    const sinCerrar = async (m: string) => ((await mes(m)).filas as Fila[]).filter((f) => f.diasSinCerrar === 1).map((f) => f.clave);
    const arrastra = async (f: string) => (await x.corte(f)).saldoInicial.diasSinCerrar.map((d: { fecha: string }) => d.fecha);
    expect(await sinCerrar('2026-11')).toEqual(await arrastra('2026-11-20'));
    expect(await sinCerrar('2026-12')).toEqual(await arrastra(HOY));
    expect(await arrastra(HOY)).toEqual(['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04']);
  });

  it('periodo vacío: 200 con todas sus filas en cero', async () => {
    const r = await mes('2024-02');
    expect(r).toMatchObject({ hasta: '2024-02-29', enCurso: false, tickets: 0, resultados: { granTotal: 0 }, cortes: { diasCerrados: 0, diasSinCerrar: 0, retiroCentavos: null } });
    expect([r.filas.length, suma(r.filas, 'cobradoCentavos')]).toEqual([29, 0]);
  });

  it('400 VALIDACION, 403 SIN_PERMISO, 409 ELEGIR_PRIVADA y 422 FECHA_FUTURA', async () => {
    const pedir = async (ruta: string, api = x.e.api('super.norte')) => {
      const r = await api.get(`${V}/reportes/${ruta}`);
      return [ruta, r.status, r.body.codigo];
    };
    for (const ruta of ['mes?mes=2026-13', 'mes?mes=2026-1', 'mes?mes=2026-11-05', 'mes?mes=0000-01', 'mes?mes=', 'anio?anio=26', 'anio?anio=0000', 'anio?anio=2026-11', 'mes/pdf?mes=2026-13', 'anio/pdf?anio=26']) {
      expect(await pedir(ruta)).toEqual([ruta, 400, 'VALIDACION']);
    }
    for (const ruta of ['mes?mes=2027-01', 'anio?anio=2027', 'mes/pdf?mes=2027-01', 'anio/pdf?anio=2027']) expect(await pedir(ruta)).toEqual([ruta, 422, 'FECHA_FUTURA']);
    const sinElegir = (await entrar(x.e.app, 'admin.demo')).api;
    for (const ruta of ['mes', 'anio', 'mes/pdf', 'anio/pdf']) {
      expect(await pedir(ruta, x.e.api('caja.norte'))).toEqual([ruta, 403, 'SIN_PERMISO']);
      expect(await pedir(ruta, sinElegir)).toEqual([ruta, 409, 'ELEGIR_PRIVADA']);
      expect((await pedir(ruta, x.e.api('admin.demo')))[1]).toBe(200);
    }
  });

  it('otra privada no ve nada de Demo Norte', async () => {
    const { api } = await entrar(x.e.app, 'admin.demo');
    expect((await api.put(`${V}/sesion/privada`, { privadaId: x.e.ids.privadas.sur })).status).toBeLessThan(300);
    for (const ruta of ['mes?mes=2026-11', 'anio?anio=2026']) {
      const r = (await api.get(`${V}/reportes/${ruta}`)).body;
      expect(r).toMatchObject({ privada: { id: x.e.ids.privadas.sur }, datosDesde: null, tickets: 0, resultados: { granTotal: 0 }, cortes: { diasCerrados: 0, diasSinCerrar: 0, retiroCentavos: null, efectoPosteriorCentavos: 0 } });
      expect(suma(r.filas, 'cobradoCentavos')).toBe(0);
    }
  });

  it('el primer cierre es el de la privada activa: los de Demo Norte no marcan días sin cerrar en Demo Sur', async () => {
    await x.db.query(
      `INSERT INTO tickets (empresa_id, privada_id, folio, estado, titular_id, cajero_id, tarifa_id, metodo, subtotal_centavos, extras_centavos, base_iva_centavos, iva_centavos, total_centavos, idempotency_key, creado_en)
       SELECT $1, $2, 9999, 'vigente', $3, $4, t.id, 'efectivo', 5000, 0, 5000, 0, 5000, gen_random_uuid()::text, '2026-11-12T18:00:00Z' FROM tarifas t WHERE t.privada_id = $2 LIMIT 1`,
      [x.e.ids.empresas.innovaccess, x.e.ids.privadas.sur, x.e.ids.titulares.sur, x.e.ids.usuarios['caja.sur']],
    );
    // El administrador tiene las dos privadas: RLS le deja leer los cierres de Demo Norte y solo el filtro de la consulta los separa.
    const { api } = await entrar(x.e.app, 'admin.demo');
    expect((await api.put(`${V}/sesion/privada`, { privadaId: x.e.ids.privadas.sur })).status).toBeLessThan(300);
    await x.db.query('DELETE FROM cajas_iniciales WHERE privada_id = $1', [x.e.ids.privadas.sur]); // la de la semilla: con ella sí contaría
    const r = (await api.get(`${V}/reportes/mes?mes=2026-11`)).body;
    expect([r.privada.id, r.tickets, r.cortes.diasSinCerrar, suma(r.filas, 'diasSinCerrar')]).toEqual([x.e.ids.privadas.sur, 1, 0, 0]);
  });

  it('PDF: los mismos totales que los datos, en carta, con su nombre de archivo y la hora de generación', async () => {
    const dinero = (c: number) => `${c < 0 ? '–' : ''}$${(Math.abs(c) / 100).toLocaleString('en-US', { minimumFractionDigits: 2 })}`;
    for (const [ruta, archivo, hojas] of [['mes?mes=2026-11', 'reporte-mes-demo-norte-2026-11', 2], ['mes?mes=2024-02', 'reporte-mes-demo-norte-2024-02', 1], ['anio?anio=2026', 'reporte-anio-demo-norte-2026', 1]] as const) {
      const pdf = await x.e.api('super.norte').get(`${V}/reportes/${ruta.replace('?', '/pdf?')}`).buffer(true).parse((res, cb) => {
        const trozos: Buffer[] = [];
        res.on('data', (c: Buffer) => trozos.push(c));
        res.on('end', () => cb(null, Buffer.concat(trozos)));
      });
      expect([pdf.status, pdf.headers['content-type'], pdf.headers['cache-control'], pdf.headers['content-disposition']]).toEqual([200, 'application/pdf', 'private, no-store', `attachment; filename="${archivo}.pdf"`]);
      const paginas = paginasPdf(pdf.body);
      expect([ruta, paginas.length]).toEqual([ruta, hojas]);
      const r = await ver(ruta);
      const [cobrado, gastos] = r.resultados.totalesColumna;
      const total = paginas[hojas - 1].lineas.map((l) => l.texto);
      const fin = r.tipo === 'mes' ? `${r.cortes.diasCerrados} cerrados` : String(r.cortes.diasCerrados);
      const devoluciones = r.resultados.reembolsos ? [dinero(r.resultados.reembolsos.totalCentavos)] : [];
      const esperado = ['Total', ...r.resultados.filas.map((f: { valores: number[] }) => dinero(f.valores[0])), dinero(cobrado), dinero(gastos), ...devoluciones, dinero(r.resultados.granTotal), String(r.tickets), fin];
      expect(total.slice(total.lastIndexOf('Total')).slice(0, esperado.length)).toEqual(esperado);
      expect(paginas[0].texto).toMatch(/Generado el\n\d{1,2} [a-z]{3} \d{4}, \d{2}:\d{2}\n/);
    }
  });

  it('lee los cortes antes que los tickets: lo que cambie en los cortes a media lectura no se mezcla con el dinero', async () => {
    await x.db.query('BEGIN');
    let enCurso: Promise<{ body: { cortes: { diasCerrados: number } } }> | undefined;
    try {
      await x.db.query('LOCK TABLE tickets IN ACCESS EXCLUSIVE MODE');
      enCurso = Promise.resolve(x.e.api('super.norte').get(`${V}/reportes/mes?mes=2026-11`));
      await esperarBloqueo(x.db);
      await x.db.query("DELETE FROM cierres_caja WHERE fecha = '2026-11-20'");
    } finally {
      await x.db.query('COMMIT');
    }
    // Con el orden contrario, la petición vería ya el corte borrado (2).
    expect((await enCurso).body.cortes.diasCerrados).toBe(3);
    expect((await mes('2026-11')).cortes.diasCerrados).toBe(2);
  });

  it('una privada que nunca ha cerrado ni configurado su caja no tiene días sin cerrar', async () => {
    await x.db.query('DELETE FROM cierres_caja');
    await x.db.query('DELETE FROM cajas_iniciales');
    const r = await anio('2026');
    expect([r.tickets, r.cortes.diasCerrados, r.cortes.diasSinCerrar]).toEqual([14, 0, 0]);
  });
});
