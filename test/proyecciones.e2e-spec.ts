import { Client } from 'pg';
import { type CorridaGuardada, type FilaGuardada, proyeccionImprimible } from '../src/modulos/proyecciones/pdf/proyeccion-imprimible';
import { escenarioHttp } from './arnes';
import { paginasPdf } from './pdf-paginas';

/**
 * Proyección de ingresos (spec 014, T-1b): API sobre Postgres real con datos sintéticos de F1 (Demo Norte, D = 1, zona de
 * Monterrey, hoy 2026-12-05 ⇒ M = 2026-12). Los tickets se insertan como superusuario con su `creado_en` (los de la API llevarían
 * la hora real, fuera de M). Cohorte al inicio de M:
 * - 10000001 (María): pagado nov; pagó sep, oct y nov mes a mes y en M paga 3 de golpe ⇒ en X, no en Z (Z ≠ X − Y).
 * - 10000002 (María): pagado oct (1 de atraso) ⇒ en X y en Z.
 * - 10000003 (Ana): pagado nov, sin pago en M, hoy = D + 4 (D-17) ⇒ en X y en Z; su ticket anulado no cuenta.
 * - 10000004 (José): pagado jul (2+ de atraso) ⇒ excluido, pero su pago de M sí es Y (en caja).
 */
const V = '/api/v1';

/**
 * Los supuestos que imprime el PDF de la corrida, armados de sus filas guardadas como `ProyeccionesService.pdf()` (privadas por
 * nombre, filas por horizonte), sin el renglón "Fuera de la proyección" (ese lo arma la web con los conteos).
 */
async function supuestosDelPdf(db: Client, corridaId: string): Promise<string[]> {
  const { rows } = await db.query(
    `SELECT p.nombre, h.fecha_corrida::text AS "fechaCorrida", h.mes_objetivo::text AS "mesObjetivo", h.horizonte, h.x_centavos::int AS "xCentavos",
            h.y_centavos::int AS "yCentavos", h.z_centavos::int AS "zCentavos", h.probable_centavos::int AS "probableCentavos",
            h.rango_min_centavos::int AS "rangoMinCentavos", h.rango_max_centavos::int AS "rangoMaxCentavos", h.confianza_decimas AS "confianzaDecimas",
            h.conteos, h.mezcla, h.parametros, h.omitidas
       FROM proyecciones_historial h JOIN privadas p ON p.id = h.privada_id WHERE h.corrida_id = $1 ORDER BY p.nombre, h.horizonte`,
    [corridaId],
  );
  const nombres = [...new Set(rows.map((f: { nombre: string }) => f.nombre))];
  const corrida: CorridaGuardada = {
    fechaCorrida: rows[0].fechaCorrida,
    omitidas: rows[0].omitidas.map((o: { nombre: string }) => o.nombre),
    privadas: nombres.map((nombre) => ({ nombre, filas: rows.filter((f: { nombre: string }) => f.nombre === nombre) as FilaGuardada[] })),
  };
  const { supuestos } = proyeccionImprimible(corrida, { generadoEl: { fecha: '2026-12-05', hora: '08:00' }, generadoPor: 'prueba' });
  expect(supuestos.at(-1)).toMatch(/^Fuera de la proyección: /);
  return supuestos.slice(0, -1);
}

interface Renglon {
  tipo: 'mensual' | 'anual' | 'cuota_unidad';
  tagId?: string;
  unidadId?: string;
  meses: number;
  importe: number;
  anterior: string | null;
}

async function preparar() {
  const e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte']);
  const db = new Client({ connectionString: e.base.urlAdmin });
  await db.connect();
  const tag = (numero: string) => e.ids.tags[`norte:${numero}`];
  let folio = 900_000;
  /** Un ticket con sus renglones de servicio (montos sin IVA; el total lleva el IVA y resta el descuento). */
  const ticket = async (
    titular: string, creadoEn: string, renglones: Renglon[],
    o: { metodo?: string; estado?: string; descuento?: number; detalle?: object | null; iva?: number; cargoServicio?: number } = {},
  ) => {
    // En línea (spec 020 F2): sin cajero, firmado por la pasarela; spec 025: el cargo por servicio va fuera del total.
    const enLinea = o.metodo === 'en_linea';
    const bruto = renglones.reduce((s, r) => s + r.importe, 0);
    const descuento = o.descuento ?? 0;
    const base = bruto - descuento;
    const iva = o.iva ?? 0;
    const [t] = (await db.query(
      `INSERT INTO tickets (empresa_id, privada_id, folio, estado, titular_id, cajero_id, tarifa_id, metodo, descuento_centavos, descuento_motivo, descuento_detalle,
         subtotal_centavos, extras_centavos, base_iva_centavos, iva_bp, iva_centavos, total_centavos, idempotency_key, creado_en, autor_sistema, cargo_servicio_centavos)
       SELECT ti.empresa_id, ti.privada_id, $2, $3, ti.id, $4, (SELECT id FROM tarifas WHERE privada_id = ti.privada_id ORDER BY vigente_desde LIMIT 1), $5, $6, $7, $8,
         $9, 0, $9, $10, $11, $12, gen_random_uuid()::text, $13::timestamptz, $14, $15
       FROM titulares ti WHERE ti.id = $1 RETURNING id, empresa_id, privada_id`,
      [
        e.ids.titulares[titular], folio++, o.estado ?? 'vigente', enLinea ? null : e.ids.usuarios['caja.norte'], o.metodo ?? 'efectivo', descuento, descuento > 0 ? 'Prueba' : null,
        o.detalle ? JSON.stringify(o.detalle) : null, base, iva > 0 ? 1600 : 0, iva, base + iva, creadoEn, enLinea ? 'pasarela' : null, o.cargoServicio ?? 0,
      ],
    )).rows;
    for (const r of renglones) {
      await db.query(
        `INSERT INTO ticket_renglones (empresa_id, privada_id, ticket_id, tag_id, unidad_id, tipo, meses_cubiertos, meses_cobrados, cantidad, precio_unitario_centavos, importe_centavos, pagado_hasta_anterior, creado_en)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $7, 1, $8, $8, $9, $10::timestamptz)`,
        [t.empresa_id, t.privada_id, t.id, r.tagId ?? null, r.unidadId ?? null, r.tipo, r.meses, r.importe, r.anterior, creadoEn],
      );
    }
  };
  /** Lo que la proyección nunca escribe (B-1, B-2): pagados de TAGs y casas, y tickets. */
  const foto = async () => ({
    tags: (await db.query('SELECT numero, pagado_hasta::text, estado_admin, actualizado_en::text FROM tags ORDER BY privada_id, numero')).rows,
    unidades: (await db.query('SELECT clave, pagado_hasta::text FROM unidades ORDER BY clave')).rows,
    tickets: (await db.query('SELECT count(*)::int AS n FROM tickets')).rows,
  });
  return { e, db, tag, ticket, foto };
}

describe('proyección de ingresos por TAG (spec 014, T-1b)', () => {
  let x: Awaited<ReturnType<typeof preparar>>;
  beforeAll(async () => {
    x = await preparar();
    const { db, tag, ticket } = x;
    await db.query("UPDATE tags SET pagado_hasta = '2026-10-01' WHERE id = $1", [tag('10000002')]);
    await db.query("UPDATE tags SET pagado_hasta = '2026-11-01' WHERE id = $1", [tag('10000003')]);
    // AC-2: TAGs residentes de Ana que no entran, uno por motivo (los no residentes de F1 no cuentan ni como excluidos). Spec 017
    // (D-8, AC-7): 10000061 era un sacado; ya es cancelado, así que solo cambia el desglose (`sacado` queda en 0), no las cifras.
    await db.query(
      `INSERT INTO tags (empresa_id, privada_id, numero, titular_id, pagado_hasta, estado_admin, sin_cobro)
       SELECT empresa_id, privada_id, v.numero, titular_id, v.pagado::date, v.estado, v.sin_cobro FROM tags,
         (VALUES ('10000061', '2026-11-01', 'cancelado', false), ('10000062', '2026-11-01', 'cancelado', false), ('10000063', NULL, 'pendiente_activar', false),
                 ('10000064', '2026-11-01', 'activo', true), ('10000065', NULL, 'activo', false)) v(numero, pagado, estado, sin_cobro)
       WHERE id = $1`,
      [tag('10000003')],
    );
    for (const [mes, anterior] of [['09', '08'], ['10', '09'], ['11', '10']]) {
      await ticket('maria', `2026-${mes}-15T12:00:00-06:00`, [{ tipo: 'mensual', tagId: tag('10000001'), meses: 1, importe: 9000, anterior: `2026-${anterior}-01` }]);
    }
    // R-10: 2026-11-30 23:30 en Monterrey es del periodo de noviembre aunque en UTC ya sea diciembre.
    await ticket('maria', '2026-12-01T05:30:00Z', [{ tipo: 'mensual', tagId: tag('10000002'), meses: 1, importe: 9000, anterior: '2026-09-01' }]);
    await ticket('maria', '2026-12-02T10:00:00-06:00', [{ tipo: 'mensual', tagId: tag('10000001'), meses: 3, importe: 27000, anterior: '2026-11-01' }]);
    await db.query("UPDATE tags SET pagado_hasta = '2027-02-01' WHERE id = $1", [tag('10000001')]);
    // Q7: con factura y $10 de descuento del total, Y suma 8,000 (sin IVA, neto de descuento).
    await ticket('jose', '2026-12-03T10:00:00-06:00', [{ tipo: 'mensual', tagId: tag('10000004'), meses: 1, importe: 9000, anterior: '2026-07-01' }], {
      metodo: 'tarjeta', descuento: 1000, detalle: { alcance: 'total' }, iva: 1280,
    });
    await db.query("UPDATE tags SET pagado_hasta = '2026-08-01' WHERE id = $1", [tag('10000004')]);
    // Anulado: ni Y ni pagado al inicio. Proveedor: no es residente, fuera de Y.
    await ticket('ana', '2026-12-03T11:00:00-06:00', [{ tipo: 'mensual', tagId: tag('10000003'), meses: 1, importe: 9000, anterior: '2026-11-01' }], { estado: 'anulado' });
    await ticket('jardines', '2026-12-04T10:00:00-06:00', [{ tipo: 'mensual', tagId: tag('10000010'), meses: 1, importe: 11500, anterior: '2026-11-01' }]);
  });
  afterAll(async () => {
    await x.db.end();
    await x.e.cerrar();
  });

  it('AC-8: el cajero no corre ni ve el histórico (403); "Todas" solo el administrador; alcance inválido 400', async () => {
    const { e } = x;
    for (const r of [await e.api('caja.norte').post(`${V}/proyecciones`, {}), await e.api('caja.norte').get(`${V}/proyecciones/historial`)]) {
      expect([r.status, r.body.codigo]).toEqual([403, 'SIN_PERMISO']);
    }
    const todas = await e.api('super.norte').post(`${V}/proyecciones`, { alcance: 'todas' });
    expect([todas.status, todas.body.codigo]).toEqual([403, 'SIN_PERMISO']);
    expect((await e.api('super.norte').post(`${V}/proyecciones`, { alcance: 'otra' })).status).toBe(400);
    expect(Number((await x.db.query('SELECT count(*) AS n FROM proyecciones_historial')).rows[0].n)).toBe(0);
  });

  it('AC-2, AC-3, D-17, D-21: cohorte al inicio de M; X, Y y Z con números; Z no es X − Y; el estimado puede pasar de X', async () => {
    const antes = await x.foto();
    const r = await x.e.api('super.norte').post(`${V}/proyecciones`, {});
    expect(r.status).toBe(201);
    expect(await x.foto()).toEqual(antes); // B-1, B-2: solo lectura de la cobranza
    expect([r.body.alcance, r.body.total, r.body.privadas.length, r.body.omitidas]).toEqual(['privada', null, 1, []]);
    // B4: los supuestos de la respuesta son los del PDF de la corrida, frase por frase.
    expect(r.body.supuestos).toEqual(await supuestosDelPdf(x.db, r.body.corridaId));
    expect(r.body.supuestos).toHaveLength(7);
    expect(r.body.supuestos[5]).toBe('Cada mes es el periodo de cobro que inicia el día 1.');
    // SCRUM-62 (modelo 4): sin la promo, la anualidad vale 12 con cualquier método.
    expect(r.body.supuestos[6]).toBe('Anualidad: vale 12 meses con cualquier método; el mes de regalo no está vigente.');
    const p = r.body.privadas[0];
    expect(p).toMatchObject({ nombre: 'Demo Norte', modalidad: 'por_tag', fechaCorrida: '2026-12-05', diaInicioPeriodo: 1, mes: '2026-12', tarifaMensualCentavos: 9000 });
    expect(p.conteos).toMatchObject({
      alCorriente: 2, atraso: 1, outliers: 0,
      excluidos: { sacado: 0, cancelado: 2, pendiente_activar: 1, sin_cobro: 1, sin_pago: 1, atraso_2_o_mas: 1, suspendido: 0 },
    });
    const [m, m1, m2] = p.meses;
    expect([m.mes, m1.mes, m2.mes]).toEqual(['2026-12', '2027-01', '2027-02']);
    // X = 3 × 9,000 (los tres vencen en M, patrón de 1 mes); Z = 10000002 + 10000003; Y = 27,000 + 8,000.
    expect([m.xCentavos, m.yCentavos, m.zCentavos]).toEqual([27000, 35000, 18000]);
    expect(m.zCentavos).not.toBe(m.xCentavos - m.yCentavos);
    expect(m.estimadoCentavos).toBe(m.yCentavos + m.probableCentavos);
    expect(m.estimadoCentavos).toBeGreaterThan(m.xCentavos); // D-21
    expect(m.probableCentavos).toBeLessThanOrEqual(m.zCentavos);
    expect(m.rangoMaxCentavos - m.yCentavos).toBeLessThanOrEqual(m.zCentavos);
    expect([m1.yCentavos, m2.yCentavos]).toEqual([null, null]);
    // AC-5: baja estricta de la confianza.
    expect(m1.confianzaDecimas).toBeLessThan(m.confianzaDecimas);
    expect(m2.confianzaDecimas).toBeLessThan(m1.confianzaDecimas);
    // AC-4: mezcla YTD por método (efectivo 74,500; tarjeta 9,280): transferencia 50 % fija, el resto en proporción, suma exacta.
    expect(p.mezcla.fuente).toBe('ytd');
    expect(m.reparto).toEqual([
      { metodo: 'efectivo', porcentajeDecimas: 445, centavos: 8003 },
      { metodo: 'tarjeta', porcentajeDecimas: 55, centavos: 997 },
      { metodo: 'transferencia', porcentajeDecimas: 500, centavos: 9000 },
      { metodo: 'sin_metodo', porcentajeDecimas: 0, centavos: 0 },
    ]);
  });

  it('AC-6: matriz con una fila por tarjeta de la cohorte (María con 2 = 2 filas) y los meses pagados por periodo, M−11..M', async () => {
    const r = await x.e.api('super.norte').post(`${V}/proyecciones`, {});
    const { columnas, filas } = r.body.matriz;
    expect([columnas.length, columnas[0], columnas[11]]).toEqual([12, '2026-01', '2026-12']);
    const cero = new Array(12).fill(0);
    expect(filas).toEqual([
      { clave: '10000001', unidad: 'UNO-A-101', grupo: 'al_corriente', pagadoInicio: '2026-11', meses: [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 3] },
      { clave: '10000002', unidad: 'UNO-A-101', grupo: 'atraso', pagadoInicio: '2026-10', meses: [...cero.slice(0, 10), 1, 0] },
      { clave: '10000003', unidad: 'UNO-B-204', grupo: 'al_corriente', pagadoInicio: '2026-11', meses: cero },
    ]);
  });

  it('AC-8, R-9: cada corrida guarda 3 filas y el histórico las lista con lo cobrado; rango inválido 422', async () => {
    const r = await x.e.api('super.norte').post(`${V}/proyecciones`, {});
    const h = await x.e.api('super.norte').get(`${V}/proyecciones/historial`);
    expect([h.status, h.body.desde, h.body.hasta]).toEqual([200, '2026-01', '2027-02']);
    const propias = h.body.filas.filter((f: { corridaId: string }) => f.corridaId === r.body.corridaId);
    expect(h.body.filas[0].corridaId).toBe(r.body.corridaId); // la más reciente primero
    expect(propias.map((f: { mesObjetivo: string; horizonte: number; realCentavos: number | null; periodoCerrado: boolean }) => [f.mesObjetivo, f.horizonte, f.realCentavos, f.periodoCerrado])).toEqual([
      ['2026-12', 1, 35000, false],
      ['2027-01', 2, null, false],
      ['2027-02', 3, null, false],
    ]);
    expect(propias[0]).toMatchObject({ fechaCorrida: '2026-12-05', xCentavos: 27000, yCentavos: 35000, zCentavos: 18000, estimadoCentavos: r.body.privadas[0].meses[0].estimadoCentavos });
    const guardadas = (await x.db.query('SELECT parametros, mezcla FROM proyecciones_historial WHERE corrida_id = $1 ORDER BY mes_objetivo', [r.body.corridaId])).rows;
    expect(guardadas).toHaveLength(3);
    expect(guardadas[0].parametros).toMatchObject({ version: 1, modelo: 4, mes: '2026-12', diaInicioPeriodo: 1, modalidad: 'por_tag', tarifaMensualCentavos: 9000 });
    expect(guardadas[0].mezcla).toMatchObject({ fuente: 'ytd', ytd: { efectivo: 74500, tarjeta: 9280 } });
    for (const q of ['?desde=2027-01&hasta=2026-12', '?desde=2023-12&hasta=2026-12']) {
      const mal = await x.e.api('super.norte').get(`${V}/proyecciones/historial${q}`);
      expect([q, mal.status, mal.body.codigo]).toEqual([q, 422, 'RANGO_INVALIDO']);
    }
    expect((await x.e.api('super.norte').get(`${V}/proyecciones/historial?desde=2026-13`)).status).toBe(400);
  });

  it('AC-8, D-9: "Todas" (admin) = cada privada por nombre + total, sin matriz; cada privada guarda sus filas', async () => {
    const r = await x.e.api('admin.demo').post(`${V}/proyecciones`, { alcance: 'todas' });
    expect(r.status).toBe(201);
    expect([r.body.alcance, r.body.matriz, r.body.privadas.map((p: { nombre: string }) => p.nombre), r.body.omitidas]).toEqual(['todas', null, ['Demo Norte', 'Demo Sur'], []]);
    expect(r.body.supuestos).toEqual(await supuestosDelPdf(x.db, r.body.corridaId));
    expect(r.body.supuestos[5]).toBe('Cada mes es el periodo de cobro de cada privada, anclado a su día de inicio.');
    const [norte, sur] = r.body.privadas;
    expect(sur.meses.map((m: { xCentavos: number }) => m.xCentavos)).toEqual([0, 0, 0]); // Demo Sur no tiene residentes
    expect(r.body.total.map((t: { horizonte: number; xCentavos: number }) => [t.horizonte, t.xCentavos])).toEqual(norte.meses.map((m: { horizonte: number; xCentavos: number }) => [m.horizonte, m.xCentavos]));
    // Confianza ponderada por X: Sur (X = 0) no pesa.
    expect(r.body.total[0].confianzaDecimas).toBe(norte.meses[0].confianzaDecimas);
    const porPrivada = (await x.db.query('SELECT privada_id, count(*)::int AS n FROM proyecciones_historial WHERE corrida_id = $1 GROUP BY privada_id', [r.body.corridaId])).rows;
    expect(porPrivada).toHaveLength(2);
    expect(porPrivada.every((f: { n: number }) => f.n === 3)).toBe(true);
    // El histórico es de la privada activa: el supervisor de Norte no ve las filas de Sur.
    const h = await x.e.api('super.norte').get(`${V}/proyecciones/historial`);
    expect(h.body.filas.filter((f: { corridaId: string }) => f.corridaId === r.body.corridaId)).toHaveLength(3);
  });

  it('DV-7: "Todas" omite y avisa la privada sin tarifa (201, persistido, aviso en el PDF); ninguna con tarifa o "privada" sin tarifa: 422', async () => {
    const { e, db } = x;
    const { norte, sur } = e.ids.privadas;
    const filas = async (corridaId: string) => (await db.query('SELECT privada_id, omitidas FROM proyecciones_historial WHERE corrida_id = $1', [corridaId])).rows;
    const cuantas = async () => Number((await db.query('SELECT count(*) AS n FROM proyecciones_historial')).rows[0].n);
    // Sin tarifa vigente = todas sus tarifas empiezan después de hoy (2026-12-05); se regresan al final.
    const sinTarifa = (ids: string[], dias: number) => db.query('UPDATE tarifas SET vigente_desde = vigente_desde + $2::int WHERE privada_id = ANY ($1)', [ids, dias]);
    await sinTarifa([sur], 36500);
    try {
      const r = await e.api('admin.demo').post(`${V}/proyecciones`, { alcance: 'todas' });
      expect(r.status).toBe(201);
      expect(r.body.privadas.map((p: { nombre: string }) => p.nombre)).toEqual(['Demo Norte']);
      expect(r.body.omitidas).toEqual([{ privadaId: sur, nombre: 'Demo Sur', motivo: 'SIN_TARIFA' }]);
      // Con una omitida se lee como "Todas" aunque quede una sola privada, igual que el PDF.
      expect(r.body.supuestos).toEqual(await supuestosDelPdf(db, r.body.corridaId));
      expect(r.body.supuestos[5]).toBe('Cada mes es el periodo de cobro de cada privada, anclado a su día de inicio.');
      // Totales sin Sur: los de Norte, campo a campo.
      const [norteDto] = r.body.privadas;
      expect(r.body.total.map((t: Record<string, unknown>) => [t.horizonte, t.xCentavos, t.yCentavos, t.zCentavos, t.estimadoCentavos, t.confianzaDecimas])).toEqual(
        norteDto.meses.map((m: Record<string, unknown>) => [m.horizonte, m.xCentavos, m.yCentavos, m.zCentavos, m.estimadoCentavos, m.confianzaDecimas]),
      );
      // Persistido: solo filas de Norte, cada una con la lista de omitidas (lo que lee el PDF).
      const guardadas = await filas(r.body.corridaId);
      expect(guardadas).toHaveLength(3);
      expect(guardadas.every((f: { privada_id: string }) => f.privada_id === norte)).toBe(true);
      for (const f of guardadas) expect(f.omitidas).toEqual([{ privadaId: sur, nombre: 'Demo Sur', motivo: 'SIN_TARIFA' }]);
      const d = await e.api('admin.demo').get(`${V}/proyecciones/${r.body.corridaId}/pdf`).buffer(true).parse((res, cb) => {
        const trozos: Buffer[] = [];
        res.on('data', (c: Buffer) => trozos.push(c));
        res.on('end', () => cb(null, Buffer.concat(trozos)));
      });
      expect([d.status, d.headers['content-disposition']]).toEqual([200, 'attachment; filename="proyeccion-todas-2026-12-05.pdf"']);
      const paginas = paginasPdf(d.body as Buffer);
      expect(paginas[0].texto).toContain('No incluidas: Demo Sur (sin tarifa vigente).');
      expect(paginas.slice(1).some((p) => p.texto.includes('No incluidas:'))).toBe(false);

      // "privada" no cambia: la activa sin tarifa es 422, sin guardar nada.
      await e.api('admin.demo').put(`${V}/sesion/privada`, { privadaId: sur });
      try {
        const antes = await cuantas();
        const sola = await e.api('admin.demo').post(`${V}/proyecciones`, { alcance: 'privada' });
        expect([sola.status, sola.body.codigo, sola.body.detalles]).toEqual([422, 'SIN_TARIFA', { privadaId: sur }]);
        expect(await cuantas()).toBe(antes);
      } finally {
        await e.api('admin.demo').put(`${V}/sesion/privada`, { privadaId: norte });
      }

      // Ninguna con tarifa: 422, sin guardar nada.
      await sinTarifa([norte], 36500);
      try {
        const antes = await cuantas();
        const ninguna = await e.api('admin.demo').post(`${V}/proyecciones`, { alcance: 'todas' });
        expect([ninguna.status, ninguna.body.codigo]).toEqual([422, 'SIN_TARIFA']);
        expect([...ninguna.body.detalles.privadaIds].sort()).toEqual([norte, sur].sort());
        expect(await cuantas()).toBe(antes);
      } finally {
        await sinTarifa([norte], -36500);
      }
    } finally {
      await sinTarifa([sur], -36500);
    }
  });

  it('AC-10, R-8: PDF ejecutivo de la corrida guardada (A4 apaisado, sin escribir); 404 ajena o inexistente, 400 id inválido, 403 cajero', async () => {
    const pdf = (u: string, id: string) => x.e.api(u).get(`${V}/proyecciones/${id}/pdf`).buffer(true).parse((res, cb) => {
      const trozos: Buffer[] = [];
      res.on('data', (c: Buffer) => trozos.push(c));
      res.on('end', () => cb(null, Buffer.concat(trozos)));
    });
    const r = await x.e.api('super.norte').post(`${V}/proyecciones`, {});
    const antes = await x.foto();
    const d = await pdf('super.norte', r.body.corridaId);
    expect(d.status).toBe(200);
    expect(d.headers['content-type']).toBe('application/pdf');
    expect(d.headers['content-disposition']).toBe('attachment; filename="proyeccion-demo-norte-2026-12-05.pdf"');
    expect(d.headers['cache-control']).toBe('private, no-store');
    const paginas = paginasPdf(d.body as Buffer);
    paginas.forEach((p, i) => expect(p.texto).toContain(`Página ${i + 1} de ${paginas.length}`));
    const texto = paginas.map((p) => p.texto).join('\n');
    // Los mismos números que la API (X = $270.00, Y = $350.00, Z = $180.00) y la cohorte de 3 TAGs.
    for (const t of ['Proyección de ingresos', 'Demo Norte · cobro por TAG', 'Corrida del 5 dic 2026', '$270.00', '$350.00', '$180.00', 'En la proyección', 'Supuestos']) {
      expect(texto).toContain(t);
    }
    expect(await x.foto()).toEqual(antes); // imprimir no escribe

    const todas = await x.e.api('admin.demo').post(`${V}/proyecciones`, { alcance: 'todas' });
    const t = await pdf('admin.demo', todas.body.corridaId);
    expect([t.status, t.headers['content-disposition']]).toEqual([200, 'attachment; filename="proyeccion-todas-2026-12-05.pdf"']);
    const textoTodas = paginasPdf(t.body as Buffer).map((p) => p.texto).join('\n');
    for (const n of ['Todas las privadas (2)', 'Demo Norte', 'Demo Sur', 'por privada']) expect(textoTodas).toContain(n);

    const caja = await pdf('caja.norte', r.body.corridaId);
    expect([caja.status, JSON.parse(caja.body.toString()).codigo]).toEqual([403, 'SIN_PERMISO']);
    const nada = await pdf('super.norte', '00000000-0000-4000-8000-000000000000');
    expect([nada.status, JSON.parse(nada.body.toString()).codigo]).toEqual([404, 'NO_ENCONTRADO']);
    expect((await pdf('super.norte', 'no-es-uuid')).status).toBe(400);

    // AC-8: una corrida ajena (de Demo Sur) no se imprime desde Norte: 404, como la inexistente; su dueño sí la imprime.
    await x.e.api('admin.demo').put(`${V}/sesion/privada`, { privadaId: x.e.ids.privadas.sur });
    try {
      const sur = await x.e.api('admin.demo').post(`${V}/proyecciones`, { alcance: 'privada' });
      expect(sur.status).toBe(201);
      expect((await pdf('admin.demo', sur.body.corridaId)).headers['content-disposition']).toBe('attachment; filename="proyeccion-demo-sur-2026-12-05.pdf"');
      const ajena = await pdf('super.norte', sur.body.corridaId);
      expect([ajena.status, JSON.parse(ajena.body.toString()).codigo]).toEqual([404, 'NO_ENCONTRADO']);
    } finally {
      await x.e.api('admin.demo').put(`${V}/sesion/privada`, { privadaId: x.e.ids.privadas.norte });
    }
  });
});

describe('proyección de ingresos por casa (spec 014, T-1b, AC-7)', () => {
  let x: Awaited<ReturnType<typeof preparar>>;
  const CUOTA = 20000;
  beforeAll(async () => {
    x = await preparar();
    const { e, db, ticket } = x;
    const tarifa = await e.api('admin.demo').post(`${V}/tarifas`, {
      mensualResidente: 9000, mensualProveedor: 11500, mensualPersonalEspecial: 0, cicloEscolar: 20000, nuevoTag: 20000, reposicion: 15000, portaTag: 3000,
      ivaBp: 1600, mensualUnidad: CUOTA,
    });
    expect(tarifa.status).toBe(201);
    expect((await e.api('admin.demo').patch(`${V}/configuracion`, { modalidadCobro: 'por_unidad' })).status).toBe(200);
    // UNO-B-204 (Ana 10000003 y José 10000004) con 1 periodo de atraso; UNO-A-101 (María, 2 TAGs) paga su cuota mes a mes.
    const casa = async (clave: string): Promise<string> => (await db.query('SELECT id FROM unidades WHERE clave = $1', [clave])).rows[0].id;
    const a = await casa('UNO-A-101');
    const b = await casa('UNO-B-204');
    await db.query("UPDATE unidades SET pagado_hasta = '2026-10-01' WHERE id = $1", [b]);
    await db.query("UPDATE tags SET pagado_hasta = '2026-10-01' WHERE id = ANY ($1)", [[x.tag('10000003'), x.tag('10000004')]]);
    await ticket('maria', '2026-10-10T12:00:00-06:00', [{ tipo: 'cuota_unidad', unidadId: a, meses: 1, importe: CUOTA, anterior: '2026-09-01' }]);
    await ticket('maria', '2026-11-10T12:00:00-06:00', [{ tipo: 'cuota_unidad', unidadId: a, meses: 1, importe: CUOTA, anterior: '2026-10-01' }]);
    await ticket('maria', '2026-12-02T12:00:00-06:00', [{ tipo: 'cuota_unidad', unidadId: a, meses: 2, importe: 2 * CUOTA, anterior: '2026-11-01' }]);
    await db.query("UPDATE unidades SET pagado_hasta = '2027-01-01' WHERE id = $1", [a]);
    await db.query("UPDATE tags SET pagado_hasta = '2027-01-01' WHERE id = ANY ($1)", [[x.tag('10000001'), x.tag('10000002')]]);
  });
  afterAll(async () => {
    await x.db.end();
    await x.e.cerrar();
  });

  it('una fila por casa con `mensual_unidad` (4 TAGs = 2 casas) y la serie de `cuota_unidad` (D-8, D-27)', async () => {
    const antes = await x.foto();
    const r = await x.e.api('super.norte').post(`${V}/proyecciones`, {});
    expect(r.status).toBe(201);
    expect(await x.foto()).toEqual(antes);
    const p = r.body.privadas[0];
    expect([p.modalidad, p.tarifaMensualCentavos]).toEqual(['por_unidad', CUOTA]);
    expect(r.body.supuestos).toEqual(await supuestosDelPdf(x.db, r.body.corridaId));
    expect(r.body.supuestos[0]).toContain('Solo residentes. Entran las casas al corriente');
    expect([p.conteos.alCorriente, p.conteos.atraso]).toEqual([1, 1]);
    // X = 2 casas × 1 cuota (patrón de UNO-A-101 = oct y nov, 1 mes); Y = 2 cuotas en caja; Z = solo UNO-B-204.
    expect([p.meses[0].xCentavos, p.meses[0].yCentavos, p.meses[0].zCentavos]).toEqual([2 * CUOTA, 2 * CUOTA, CUOTA]);
    const cero = new Array(12).fill(0);
    expect(r.body.matriz.filas).toEqual([
      { clave: 'UNO-A-101', unidad: 'UNO-A-101', grupo: 'al_corriente', pagadoInicio: '2026-11', meses: [...cero.slice(0, 9), 1, 1, 2] },
      { clave: 'UNO-B-204', unidad: 'UNO-B-204', grupo: 'atraso', pagadoInicio: '2026-10', meses: cero },
    ]);
  });
});

describe('proyección v4: anualidades sin mes de regalo (SCRUM-62; en línea, spec 025, T-4, AC-A9 y AC-A10)', () => {
  /*
   * Demo Norte con la promo del mes de regalo (amc = 11) con sus métodos por omisión, efectivo y transferencia. Ventana de la muestra: periodos 2026-01 a 2026-12 (D = 1).
   * - 10000001 (María): su única anualidad, en caja el 2025-12-10 (fuera de la ventana); pagado nov ⇒ vence en M con patrón de 12.
   * - 10000002 (María): anualidad en caja el 2026-06-10 ⇒ pagado hasta 2027-05, no vence en M..M+2.
   * - 10000003 (Ana): anualidad en línea el 2026-03-05 (con sus $6) ⇒ pagado hasta 2027-02, no vence en M..M+2. Otra en línea el
   *   2026-04-05, anulada: no cuenta (mata el mutante sin `t.estado = 'vigente'`).
   * - 10000004 (José): 2+ de atraso (fuera de la cohorte); anualidad por transferencia en caja el 2026-02-10 (cuenta en el total, no en
   *   línea: mata `metodo <> 'efectivo'`); en M paga 1 mes por SPEI con $6 de cargo ⇒ Y = $90.00, no $96.00.
   * Ventana: 3 anualidades vigentes, 1 en línea ⇒ p = 1/3.
   */
  let x: Awaited<ReturnType<typeof preparar>>;
  const anual = (tagId: string, anterior: string): Renglon[] => [{ tipo: 'anual', tagId, meses: 12, importe: 99000, anterior }];
  beforeAll(async () => {
    x = await preparar();
    const { db, tag, ticket } = x;
    expect((await x.e.api('admin.demo').put(`${V}/promos/mes_regalo`, { activa: true })).status).toBe(200);
    await ticket('maria', '2025-12-10T12:00:00-06:00', anual(tag('10000001'), '2025-11-01'));
    await ticket('maria', '2026-06-10T12:00:00-06:00', anual(tag('10000002'), '2026-05-01'));
    await ticket('ana', '2026-03-05T12:00:00-06:00', anual(tag('10000003'), '2026-02-01'), { metodo: 'en_linea', cargoServicio: 600 });
    await ticket('ana', '2026-04-05T12:00:00-06:00', anual(tag('10000003'), '2027-02-01'), { metodo: 'en_linea', cargoServicio: 600, estado: 'anulado' });
    await ticket('jose', '2026-02-10T12:00:00-06:00', anual(tag('10000004'), '2026-01-01'), { metodo: 'transferencia' });
    await ticket('jose', '2026-12-03T10:00:00-06:00', [{ tipo: 'mensual', tagId: tag('10000004'), meses: 1, importe: 9000, anterior: '2026-07-01' }], { metodo: 'en_linea', cargoServicio: 600 });
    await db.query(
      "UPDATE tags SET pagado_hasta = v.hasta::date FROM (VALUES ($1::uuid, '2026-11-01'), ($2::uuid, '2027-05-01'), ($3::uuid, '2027-02-01'), ($4::uuid, '2026-08-01')) v(id, hasta) WHERE tags.id = v.id",
      [tag('10000001'), tag('10000002'), tag('10000003'), tag('10000004')],
    );
  });
  afterAll(async () => {
    await x.db.end();
    await x.e.cerrar();
  });

  const correr = async () => {
    const r = await x.e.api('super.norte').post(`${V}/proyecciones`, {});
    expect(r.status).toBe(201);
    return r.body;
  };

  it('AC-A10: con 1 de 3 en línea, amc + (12 − amc)·⅓; con la de Ana anulada, p = 0 (= modelo 2); los supuestos lo dicen', async () => {
    const r = await correr();
    const [p] = r.privadas;
    expect(p.version).toBe(4);
    expect(p.parametros).toMatchObject({
      anualidadMesesCobrados: 11, metodosMesRegalo: ['efectivo', 'transferencia'], pAnualEnLineaDecimas: 333, pAnualSinPromoDecimas: 333, anualidades: { enLinea: 1, sinPromo: 1, total: 3 },
    });
    // 10000001 vence en M con patrón de 12: (11 + 1 × ⅓) tarifas de $90.00.
    expect(p.meses[0].xCentavos).toBe(102_000);
    expect(r.supuestos[6]).toBe('Anualidad: por el mes de regalo vale 11 meses con efectivo o transferencia y 12 con tarjeta o en línea. Se supone que el 33.3 % paga 12 (1 de 3 en los últimos 12 periodos).');
    expect(r.supuestos).toEqual(await supuestosDelPdf(x.db, r.corridaId));
    const guardada = (await x.db.query('SELECT parametros FROM proyecciones_historial WHERE corrida_id = $1 AND horizonte = 1', [r.corridaId])).rows[0].parametros;
    expect(guardada).toMatchObject({ version: 1, modelo: 4, anualidadMesesCobrados: 11, metodosMesRegalo: ['efectivo', 'transferencia'], pAnualSinPromoDecimas: 333, anualidades: { enLinea: 1, sinPromo: 1, total: 3 } });

    // p = 0 con anualidades en la ventana: la anualidad vale amc, como en el modelo 2. Se restaura en el mismo `it`.
    const vigente = "SELECT t.id FROM tickets t JOIN ticket_renglones r ON r.ticket_id = t.id WHERE r.tag_id = $1 AND r.tipo = 'anual' AND t.metodo = 'en_linea' AND t.estado = 'vigente'";
    const [{ id }] = (await x.db.query(vigente, [x.tag('10000003')])).rows;
    await x.db.query("UPDATE tickets SET estado = 'anulado' WHERE id = $1", [id]);
    try {
      const sinEnLinea = await correr();
      const [p0] = sinEnLinea.privadas;
      expect([p0.parametros.pAnualSinPromoDecimas, p0.parametros.anualidades]).toEqual([0, { enLinea: 0, sinPromo: 0, total: 2 }]);
      expect(p0.meses[0].xCentavos).toBe(11 * 9000);
      expect(sinEnLinea.supuestos[6]).toBe('Anualidad: por el mes de regalo vale 11 meses con efectivo o transferencia y 12 con tarjeta o en línea. Se supone que el 0.0 % paga 12 (0 de 2 en los últimos 12 periodos).');
    } finally {
      await x.db.query("UPDATE tickets SET estado = 'vigente' WHERE id = $1", [id]);
    }
  });

  it('SCRUM-62: la anualidad con tarjeta cobra 12 si la promo no la acepta y 11 si la acepta; con la promo apagada, siempre 12', async () => {
    const promo = (cuerpo: object) => x.e.api('admin.demo').put(`${V}/promos/mes_regalo`, cuerpo);
    const jose = "UPDATE tickets SET metodo = $2 WHERE id IN (SELECT ticket_id FROM ticket_renglones WHERE tag_id = $1 AND tipo = 'anual')";
    const medir = async () => {
      const r = await correr();
      const [p] = r.privadas;
      return { x: p.meses[0].xCentavos, p: p.parametros.pAnualSinPromoDecimas, anualidades: p.parametros.anualidades, amc: p.parametros.anualidadMesesCobrados, texto: r.supuestos[6] };
    };
    await x.db.query(jose, [x.tag('10000004'), 'tarjeta']);
    try {
      // María en efectivo (11), José con tarjeta y Ana en línea (12): (11 + ⅔) tarifas de $90.00.
      expect(await medir()).toMatchObject({ x: 105_000, p: 667, amc: 11, anualidades: { enLinea: 1, sinPromo: 2, total: 3 } });
      expect((await promo({ activa: true, metodos: ['efectivo', 'tarjeta', 'transferencia'] })).status).toBe(200);
      expect(await medir()).toMatchObject({ x: 102_000, p: 333, anualidades: { enLinea: 1, sinPromo: 1, total: 3 } });
      expect((await promo({ activa: false })).status).toBe(200);
      expect(await medir()).toMatchObject({ x: 12 * 9000, amc: 12, texto: 'Anualidad: vale 12 meses con cualquier método; el mes de regalo no está vigente.' });
    } finally {
      await x.db.query(jose, [x.tag('10000004'), 'transferencia']);
      expect((await promo({ activa: true, metodos: ['efectivo', 'transferencia'] })).status).toBe(200);
    }
  });

  it('AC-A9: la Y y lo cobrado del histórico no traen los $6 del SPEI', async () => {
    const r = await correr();
    expect(r.privadas[0].meses[0].yCentavos).toBe(9000);
    const h = await x.e.api('super.norte').get(`${V}/proyecciones/historial`);
    const fila = h.body.filas.find((f: { corridaId: string; horizonte: number }) => f.corridaId === r.corridaId && f.horizonte === 1);
    expect([fila.yCentavos, fila.realCentavos]).toEqual([9000, 9000]);
    expect(r.supuestos[1]).toContain('Y es lo cobrado en caja y en línea en el periodo, sin IVA, sin el cargo por servicio y neto de descuentos.');
  });

  it('una corrida del modelo 3 guardada conserva su frase de la anualidad en línea', async () => {
    const r = await correr();
    await x.db.query(
      `UPDATE proyecciones_historial SET parametros = (parametros - 'pAnualSinPromoDecimas' - 'metodosMesRegalo') || '{"modelo": 3, "anualidades": {"enLinea": 1, "total": 3}}' WHERE corrida_id = $1`,
      [r.corridaId],
    );
    expect((await supuestosDelPdf(x.db, r.corridaId))[6]).toBe(
      'Anualidad: en caja vale 11 meses y en línea siempre 12, sin promo. Se supone que el 33.3 % se paga en línea (1 de 3 en los últimos 12 periodos).',
    );
  });

  it('una corrida del modelo 2 guardada se sigue leyendo con sus supuestos de entonces (sin la anualidad en línea) y se imprime', async () => {
    const r = await correr();
    await x.db.query(
      `UPDATE proyecciones_historial SET parametros = (parametros - 'pAnualEnLineaDecimas' - 'pAnualSinPromoDecimas' - 'metodosMesRegalo' - 'anualidades') || '{"modelo": 2}' WHERE corrida_id = $1`,
      [r.corridaId],
    );
    const supuestos = await supuestosDelPdf(x.db, r.corridaId);
    expect(supuestos).toHaveLength(6);
    expect(supuestos.slice(2)).toEqual(r.supuestos.slice(2, 6));
    expect(supuestos[1]).toContain('Y es lo cobrado en caja en el periodo, sin IVA y neto de descuentos.');
    const d = await x.e.api('super.norte').get(`${V}/proyecciones/${r.corridaId}/pdf`).buffer(true).parse((res, cb) => {
      const trozos: Buffer[] = [];
      res.on('data', (c: Buffer) => trozos.push(c));
      res.on('end', () => cb(null, Buffer.concat(trozos)));
    });
    expect(d.status).toBe(200);
    expect(paginasPdf(d.body as Buffer).map((pg) => pg.texto).join('\n')).not.toContain('Anualidad:');
  });
});
