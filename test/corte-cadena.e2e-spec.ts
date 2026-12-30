import { Client } from 'pg';
import { escenarioHttp } from './arnes';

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

  const ticket = (fecha: string, total: number) =>
    db.query(
      `INSERT INTO tickets (empresa_id, privada_id, folio, estado, titular_id, cajero_id, tarifa_id, metodo, subtotal_centavos, extras_centavos, base_iva_centavos, iva_centavos, total_centavos, idempotency_key, creado_en)
       SELECT $1, $2, $3, 'vigente', $4, $5, t.id, 'efectivo', $6, 0, $6, 0, $6, gen_random_uuid()::text, ($7::timestamp AT TIME ZONE $8) FROM tarifas t WHERE t.privada_id = $2 LIMIT 1`,
      [e.ids.empresas.innovaccess, norte, ++folio, e.ids.titulares.ana, e.ids.usuarios['caja.norte'], total, `${fecha} 09:00`, TZ],
    );
  const gasto = (fecha: string, monto: number) =>
    db.query(
      `INSERT INTO gastos (empresa_id, privada_id, folio, monto_centavos, concepto, usuario_id, idempotency_key, creado_en)
       VALUES ($1, $2, $3, $4, 'Gasto de prueba', $5, gen_random_uuid()::text, ($6::timestamp AT TIME ZONE $7))`,
      [e.ids.empresas.innovaccess, norte, ++folio, monto, e.ids.usuarios['caja.norte'], `${fecha} 10:00`, TZ],
    );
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
         (100000 + (SELECT sum(total_centavos) FROM tickets WHERE privada_id = $1 AND folio > 80000 AND (creado_en AT TIME ZONE $2)::date <= (SELECT fecha FROM u))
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
