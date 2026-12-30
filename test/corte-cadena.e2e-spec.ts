import { Client } from 'pg';
import { escenarioHttp, esperarBloqueo } from './arnes';

/**
 * Spec 053: varios días seguidos de la misma caja, contra una caja física simulada (el oráculo). Cada peso entra una sola vez al saldo, y cerrar
 * un día atrasado cuando ya entró dinero de los días que siguen no lo cuenta dos veces. Hoy = 2026-12-05. Datos inventados.
 */
const V = '/api/v1';
const TZ = 'America/Mexico_City';
const DENOMINACIONES = [100_000, 50_000, 20_000, 10_000, 5_000, 2_000, 1_000, 500, 200, 100, 50];
type Piezas = { denominacionCentavos: number; cantidad: number }[];

/** El monto en piezas, de mayor a menor (montos múltiplos de 50 centavos). */
const enPiezas = (monto: number): Piezas => {
  const piezas = DENOMINACIONES.map((d) => {
    const cantidad = Math.floor(monto / d);
    monto -= cantidad * d;
    return { denominacionCentavos: d, cantidad };
  }).filter((x) => x.cantidad > 0);
  if (monto !== 0) throw new Error('monto sin piezas exactas');
  return piezas;
};
const suma = (x: Piezas) => x.reduce((s, y) => s + y.denominacionCentavos * y.cantidad, 0);
/** Azar repetible (mulberry32). */
const azar = (semilla: number) => () => {
  semilla = (semilla + 0x6d2b79f5) | 0;
  let t = Math.imul(semilla ^ (semilla >>> 15), 1 | semilla);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
};

describe('cadena de cortes (spec 053)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  let norte: string;
  let folio = 80_000;

  const ticket = (fecha: string, total: number, metodo = 'efectivo') =>
    db.query(
      `INSERT INTO tickets (empresa_id, privada_id, folio, estado, titular_id, cajero_id, tarifa_id, metodo, subtotal_centavos, extras_centavos, base_iva_centavos, iva_centavos, total_centavos, idempotency_key, creado_en)
       SELECT $1, $2, $3, 'vigente', $4, $5, t.id, $9, $6, 0, $6, 0, $6, gen_random_uuid()::text, ($7::timestamp AT TIME ZONE $8) FROM tarifas t WHERE t.privada_id = $2 LIMIT 1`,
      [e.ids.empresas.innovaccess, norte, ++folio, e.ids.titulares.ana, e.ids.usuarios['caja.norte'], total, `${fecha} 09:00`, TZ, metodo],
    );
  const gasto = (fecha: string, monto: number, con: Client = db) =>
    con.query(
      `INSERT INTO gastos (empresa_id, privada_id, folio, monto_centavos, concepto, usuario_id, idempotency_key, creado_en)
       VALUES ($1, $2, $3, $4, 'Gasto de prueba', $5, gen_random_uuid()::text, ($6::timestamp AT TIME ZONE $7))`,
      [e.ids.empresas.innovaccess, norte, ++folio, monto, e.ids.usuarios['caja.norte'], `${fecha} 10:00`, TZ],
    );
  /** Un reembolso por suspensión y una devolución de ticket, los dos por ese método. */
  const salidas = async (fecha: string, metodo: string, reembolso: number, devolucion: number) => {
    const { rows: [t] } = await db.query("SELECT id FROM tickets WHERE privada_id = $1 AND metodo = $2 AND (creado_en AT TIME ZONE $3)::date = $4", [norte, metodo, TZ, fecha]);
    const { rows: [tag] } = await db.query('SELECT id FROM tags WHERE privada_id = $1 LIMIT 1', [norte]);
    const [empresa, caja, admin] = [e.ids.empresas.innovaccess, e.ids.usuarios['caja.norte'], e.ids.usuarios['admin.demo']];
    const { rows: [sol] } = await db.query(
      "INSERT INTO solicitudes (empresa_id, privada_id, tipo, estado, motivo, solicitada_por, resuelta_por, resuelta_en, tag_id) VALUES ($1, $2, 'suspension', 'aprobada', 'x', $3, $4, now(), $5) RETURNING id",
      [empresa, norte, caja, admin, tag.id],
    );
    await db.query(
      `INSERT INTO reembolsos (empresa_id, privada_id, solicitud_id, tag_id, monto_centavos, sugerido_centavos, metodo, ticket_ids, desde_mes, hasta_mes, meses, solicitado_por, autorizo_por, creado_en)
       VALUES ($1, $2, $3, $4, $5, $5, $6, ARRAY[$7]::uuid[], '2027-01-01', '2027-01-01', 1, $8, $9, ($10::timestamp AT TIME ZONE $11))`,
      [empresa, norte, sol.id, tag.id, reembolso, metodo, t.id, caja, admin, `${fecha} 11:00`, TZ],
    );
    await db.query(
      `INSERT INTO devoluciones_ticket (empresa_id, privada_id, ticket_id, tipo, ticket_nuevo_id, monto_centavos, metodo, solicitado_por, autorizo_por, creado_en)
       VALUES ($1, $2, $3, 'sobrante', $3, $4, $5, $6, $6, ($7::timestamp AT TIME ZONE $8))`,
      [empresa, norte, t.id, devolucion, metodo, caja, `${fecha} 12:00`, TZ],
    );
  };
  const dia = async (fecha: string) => (await e.api('super.norte').get(`${V}/cierres/dia?fecha=${fecha}`)).body;
  const cerrar = (cuerpo: object) => e.api('admin.demo').post(`${V}/cierres`, cuerpo);

  beforeEach(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte']);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
    norte = e.ids.privadas.norte;
    await db.query('UPDATE privadas SET zona_horaria = $1 WHERE id = $2', [TZ, norte]);
  });
  afterEach(async () => {
    await db.end();
    await e.cerrar();
  });

  it.each([53, 2026, 77])('semilla %i: con y sin desglose, días saltados y ajustes, cada peso entra una sola vez', async (semilla) => {
    const r = azar(semilla);
    const entre = (max: number) => Math.floor(r() * (max / 50 + 1)) * 50;
    let fisica = 100_000; // lo que de verdad hay en la caja
    let libro = 100_000; // la suma de cada movimiento, una vez
    let perdido = 0; // lo que faltó (−) o sobró (+) y ningún corte con desglose ha reconocido
    const vistos = { con: 0, sin: 0, saltados: 0, ajustes: 0 };
    const inicio = Date.parse('2026-11-02T00:00:00Z');
    for (let i = 0; i < 26; i++) {
      const fecha = new Date(inicio + i * 86_400_000).toISOString().slice(0, 10);
      const entra = 50 + entre(300_000);
      const sale = 50 + entre(Math.min(fisica, libro) / 4);
      await ticket(fecha, entra);
      await gasto(fecha, sale);
      const error = r() < 0.4 ? entre(20_000) - 10_000 : 0;
      const real = Math.max(error, -fisica);
      fisica += entra - sale + real;
      libro += entra - sale;
      perdido += real;
      if (i > 0 && r() < 0.25) {
        vistos.saltados++;
        // Lo que no es efectivo no entra a la caja: el arrastre de un día sin cerrar tampoco lo cuenta.
        await ticket(fecha, 11_100, 'tarjeta');
        await ticket(fecha, 22_200, 'transferencia');
        continue;
      }

      const d = await dia(fecha);
      expect([fecha, i === 0 ? null : d.esperadoCentavos]).toEqual([fecha, i === 0 ? null : libro]);
      const con = r() < 0.6;
      const contado = enPiezas(fisica);
      const retiro = con ? contado.map((x) => ({ ...x, cantidad: Math.floor(r() * (x.cantidad + 1)) })).filter((x) => x.cantidad > 0) : [];
      const retirado = con ? suma(retiro) : entre(Math.min(fisica, libro) / 2);
      const cierre = await cerrar({
        fecha, ...(i === 0 ? { saldoInicialCentavos: 100_000 } : {}), esperadoCentavos: libro, contadoCentavos: fisica, retiroBancoCentavos: retirado, observaciones: 'Prueba',
        ...(con ? { contadoDesglose: contado, ...(retirado > 0 ? { retiroDesglose: retiro, retiroRecibe: 'Persona Prueba' } : {}) } : {}),
      });
      expect([fecha, cierre.status, cierre.body.cierre?.diferenciaCentavos]).toEqual([fecha, 201, perdido]);
      fisica -= retirado;
      libro -= retirado;
      if (con) {
        // El corte ya reconoció la diferencia: el saldo es lo que hay y no vuelve a salir.
        libro += perdido;
        perdido = 0;
        expect([fecha, libro]).toEqual([fecha, fisica]);
      }
      vistos[con ? 'con' : 'sin']++;

      let saldo = cierre.body.cierre.saldoAContinuarCentavos;
      if (r() < 0.4) {
        const ajuste = 50 + entre(5_000); // dinero que se mete a la caja
        const a = await e.api('admin.demo').post(`${V}/cierres/${cierre.body.cierre.id}/ajuste`, { ajusteCentavos: ajuste, motivo: 'Prueba', ...(con ? { ajusteDesglose: enPiezas(ajuste) } : {}) });
        expect(a.status).toBe(201);
        fisica += ajuste;
        libro += ajuste;
        saldo = a.body.cierre.saldoAContinuarCentavos;
        vistos.ajustes++;
      }
      expect([fecha, saldo]).toEqual([fecha, libro]);
    }
    // La semilla recorrió todos los casos.
    expect(Object.values(vistos).every((n) => n >= 2)).toBe(true);

    // Y la misma cuenta de una sola vez, desde las tablas.
    const [t] = (await db.query(
      `WITH c AS (SELECT * FROM cierres_caja WHERE privada_id = $1), u AS (SELECT * FROM c ORDER BY fecha DESC LIMIT 1)
       SELECT (SELECT saldo_a_continuar_centavos FROM u)::int AS saldo,
         (100000 + (SELECT sum(total_centavos) FROM tickets WHERE privada_id = $1 AND folio > 80000 AND metodo = 'efectivo' AND (creado_en AT TIME ZONE $2)::date <= (SELECT fecha FROM u))
          - (SELECT sum(monto_centavos) FROM gastos WHERE privada_id = $1 AND (creado_en AT TIME ZONE $2)::date <= (SELECT fecha FROM u))
          + (SELECT sum(ajuste_saldo_centavos - retiro_banco_centavos + CASE WHEN contado_desglose IS NULL THEN 0 ELSE diferencia_centavos END) FROM c))::int AS cuenta`,
      [norte, TZ],
    )).rows;
    expect(t.saldo).toBe(t.cuenta);
  });

  it('N1: al cerrar un día atrasado avisa del efectivo de los días que siguen; contando sin él, el siguiente cuadra', async () => {
    await cerrar({ fecha: '2026-11-19', saldoInicialCentavos: 100_000, esperadoCentavos: 100_000, contadoCentavos: 100_000, contadoDesglose: enPiezas(100_000), retiroBancoCentavos: 0 });
    await ticket('2026-11-20', 30_000);
    await ticket('2026-11-21', 50_000);
    const d20 = await dia('2026-11-20');
    expect([d20.esperadoCentavos, d20.efectivoPosteriorCentavos]).toEqual([130_000, 50_000]);
    // En la caja hay 1,800: al contar el 20 se apartan los 500 del 21.
    const r = await cerrar({ fecha: '2026-11-20', esperadoCentavos: 130_000, contadoCentavos: 130_000, contadoDesglose: enPiezas(180_000 - d20.efectivoPosteriorCentavos), retiroBancoCentavos: 0 });
    expect([r.status, r.body.cierre?.diferenciaCentavos, r.body.efectivoPosteriorCentavos]).toEqual([201, 0, null]);
    const d21 = await dia('2026-11-21');
    expect([d21.esperadoCentavos, d21.efectivoPosteriorCentavos]).toEqual([180_000, 0]);
    const s = await cerrar({ fecha: '2026-11-21', esperadoCentavos: 180_000, contadoCentavos: 180_000, contadoDesglose: enPiezas(180_000), retiroBancoCentavos: 0 });
    expect([s.status, s.body.cierre?.diferenciaCentavos]).toEqual([201, 0]);

    // Es un neto (los gastos restan), no incluye el propio día y sí el de hoy; en 0 si es hoy, y nulo si ese día ya no se puede cerrar.
    await ticket('2026-11-22', 7_000);
    await gasto('2026-11-23', 2_000);
    await ticket('2026-12-05', 1_000);
    const posterior = async (f: string) => (await dia(f)).efectivoPosteriorCentavos;
    expect([await posterior('2026-11-22'), await posterior('2026-11-23'), await posterior('2026-12-05'), await posterior('2026-11-18'), await posterior('2026-11-20')]).toEqual([-1_000, 1_000, 0, null, null]);
    expect((await e.api('caja.norte').get(`${V}/cierres/dia`)).body.efectivoPosteriorCentavos).toBeNull();
  });

  it('un día saltado con tarjeta y transferencia solo arrastra su efectivo, y tampoco cuentan como efectivo posterior', async () => {
    await cerrar({ fecha: '2026-11-19', saldoInicialCentavos: 100_000, esperadoCentavos: 100_000, contadoCentavos: 100_000, contadoDesglose: enPiezas(100_000), retiroBancoCentavos: 0 });
    await ticket('2026-11-20', 30_000);
    await ticket('2026-11-20', 11_100, 'tarjeta');
    await ticket('2026-11-20', 22_200, 'transferencia');
    // Igual con lo que sale: solo restan el reembolso y la devolución en efectivo.
    await salidas('2026-11-20', 'efectivo', 1_000, 500);
    await salidas('2026-11-20', 'transferencia', 7_700, 8_800);
    const d21 = await dia('2026-11-21');
    expect([d21.saldoInicial.centavos, d21.saldoInicial.diasSinCerrar]).toMatchObject([128_500, [{ fecha: '2026-11-20', efectivoCentavos: 30_000, reembolsosCentavos: 1_500, netoCentavos: 28_500 }]]);
    expect((await dia('2026-11-19')).cierre.saldoAContinuarCentavos).toBe(100_000);
    await db.query('DELETE FROM cierres_caja');
    expect((await dia('2026-11-19')).efectivoPosteriorCentavos).toBe(28_500);
  });

  /**
   * Con el candado del cierre tomado en COMPARTIDO por otra transacción (como el alta de un gasto), lanza `peticion`, espera a que se detenga,
   * corre `mientras` y confirma. Sin candado, o si la petición lo tomara compartido, no se detendría.
   */
  const mientrasEspera = async <T>(peticion: () => PromiseLike<T>, mientras: (tx: Client) => Promise<unknown>): Promise<T> => {
    const tx = new Client({ connectionString: e.base.urlAdmin });
    await tx.connect();
    try {
      await tx.query('BEGIN');
      await tx.query("SELECT pg_advisory_xact_lock_shared(hashtext('cierre:' || $1::text))", [norte]);
      const pendiente = Promise.resolve(peticion());
      await esperarBloqueo(db);
      await mientras(tx);
      await tx.query('COMMIT');
      return await pendiente;
    } finally {
      await tx.end();
    }
  };

  it('D-7: cerrar espera al gasto en curso y ya lo ve: 409 CIFRAS_CAMBIARON, sin cierre', async () => {
    const cuerpo = { fecha: '2026-11-10', saldoInicialCentavos: 100_000, esperadoCentavos: 100_000, contadoCentavos: 100_000, contadoDesglose: enPiezas(100_000), retiroBancoCentavos: 0 };
    const r = await mientrasEspera(() => cerrar(cuerpo), (tx) => gasto('2026-11-10', 5_000, tx));
    expect([r.status, r.body.codigo, r.body.detalles]).toEqual([409, 'CIFRAS_CAMBIARON', { esperadoCentavos: 95_000, declaradoCentavos: 100_000 }]);
    expect((await db.query('SELECT count(*)::int AS n FROM cierres_caja')).rows[0].n).toBe(0);
  });

  it.each(['admin.demo', 'super.norte'])('D-7: ajustar (%s) espera al cierre en curso y ya lo ve: 409 NO_ES_ULTIMO_CIERRE, sin ajuste', async (usuario) => {
    const c = await cerrar({ fecha: '2026-11-10', saldoInicialCentavos: 100_000, esperadoCentavos: 100_000, contadoCentavos: 100_000, contadoDesglose: enPiezas(100_000), retiroBancoCentavos: 0 });
    const r = await mientrasEspera(
      () => e.api(usuario).post(`${V}/cierres/${c.body.cierre.id}/ajuste`, { ajusteCentavos: 5_000, ajusteDesglose: enPiezas(5_000), motivo: 'Prueba' }),
      // El cierre del 11, copia del 10.
      (tx) => tx.query(`INSERT INTO cierres_caja SELECT (jsonb_populate_record(c, jsonb_build_object('id', gen_random_uuid(), 'fecha', '2026-11-11'))).* FROM cierres_caja c WHERE id = $1`, [c.body.cierre.id]),
    );
    expect([r.status, r.body.codigo, r.body.detalles]).toEqual([409, 'NO_ES_ULTIMO_CIERRE', { ultimoCierreFecha: '2026-11-11' }]);
    const filas = await db.query("SELECT (SELECT sum(ajuste_saldo_centavos)::int FROM cierres_caja) AS ajuste, (SELECT count(*)::int FROM solicitudes WHERE tipo = 'cierre_ajuste') AS solicitudes");
    expect(filas.rows[0]).toEqual({ ajuste: 0, solicitudes: 0 });
  });

  it('N2: con desglose, un gasto cancelado después del cierre no sugiere otro saldo; sin desglose, como siempre', async () => {
    const cancelar = (fecha: string) =>
      db.query(
        `UPDATE gastos SET estado = 'cancelado', cancelado_en = now(), cancelado_por = $3, cancelado_motivo = 'x', cancelado_autorizo_por = $4
         WHERE privada_id = $1 AND (creado_en AT TIME ZONE $5)::date = $2`,
        [norte, fecha, e.ids.usuarios['super.norte'], e.ids.usuarios['admin.demo'], TZ],
      );
    for (const f of ['2026-11-10', '2026-11-11']) {
      await ticket(f, 10_000);
      await gasto(f, 10_000);
    }
    const base = { esperadoCentavos: 100_000, contadoCentavos: 100_000, retiroBancoCentavos: 0 };
    expect((await cerrar({ ...base, fecha: '2026-11-10', saldoInicialCentavos: 100_000 })).status).toBe(201);
    const con = await cerrar({ ...base, fecha: '2026-11-11', contadoDesglose: enPiezas(100_000) });
    expect(con.status).toBe(201);
    await cancelar('2026-11-10');
    await cancelar('2026-11-11');
    const cifras = async (f: string) => { const d = await dia(f); return [d.movimientosPosteriores.length, d.efectoPosteriorCentavos, d.saldoConMovimientosCentavos]; };
    expect(await cifras('2026-11-10')).toEqual([1, 10_000, 110_000]);
    expect(await cifras('2026-11-11')).toEqual([1, 10_000, 100_000]);
    // Con un ajuste, el saldo que quedó: tampoco invita a deshacerlo.
    await e.api('admin.demo').post(`${V}/cierres/${con.body.cierre.id}/ajuste`, { ajusteCentavos: 5_000, ajusteDesglose: enPiezas(5_000), motivo: 'Prueba' });
    expect(await cifras('2026-11-11')).toEqual([1, 10_000, 105_000]);
  });
});
