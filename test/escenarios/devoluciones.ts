import { Client } from 'pg';
import { CAJA_F1 } from '../../src/db/semillas-f1';
import { escenarioHttp } from '../arnes';
import { ponerCajaInicial } from './corte';

const V = '/api/v1';
const TZ = 'America/Mexico_City';
/** `AAAA-MM-DD` de hoy en la zona de la prueba: aquí el reloj de la base y el de la app son el mismo día (los plazos y el corte usan `now()`). */
const hoyReal = () => new Date().toLocaleDateString('en-CA', { timeZone: TZ });

export interface Cifras {
  /** Corte (011): lo que entró en efectivo, lo que salió en efectivo y su diferencia. */
  efectivo: number;
  devueltoEfectivo: number;
  caja: number;
  /** Reporte (012), columna del día: ingresos por método, devoluciones por método y el Total. */
  ingresos: Record<string, number>;
  devoluciones: Record<string, number>;
  granTotal: number;
  ingresosDelDia: number;
}

/**
 * Spec 043: cobros de cualquier monto exacto a Ana (un porta TAG de $30 y el resto como ajuste, sin mover ningún TAG), pasados a un día
 * anterior dentro del plazo («lunes», hace 47 horas), y las cifras del corte y del reporte de un día. Montos en pesos. `hoy`: otro día para la
 * app, si la prueba mueve sus movimientos a mano.
 */
export async function prepararDevoluciones(hoy = hoyReal()) {
  const e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte', 'caja2.norte'], { hoy });
  const db = new Client({ connectionString: e.base.urlAdmin });
  await db.connect();
  const norte = e.ids.privadas.norte;
  await db.query('UPDATE privadas SET zona_horaria = $1 WHERE id = $2', [TZ, norte]);
  const lunes = (await db.query("SELECT (((now() - interval '47 hours') AT TIME ZONE $1)::date)::text AS d", [TZ])).rows[0].d as string;
  let llave = 0;
  type Nuevo = { sustituye?: string; devolucionMetodo?: string; titularId?: string };
  const cuerpo = (pesos: number, metodo: string, x: Nuevo = {}) => ({
    titularId: x.titularId ?? e.ids.titulares.ana, renglones: [], extras: { portaTag: 1 }, metodo, ...(pesos > 30 ? { ajuste: { montoCentavos: pesos * 100 - 3000, motivo: 'monto de la prueba' } } : {}),
    ...(x.sustituye ? { sustituyeTicketId: x.sustituye } : {}), ...(x.devolucionMetodo ? { devolucionMetodo: x.devolucionMetodo } : {}),
  });
  const previa = (pesos: number, metodo = 'efectivo', x: Nuevo = {}) => e.api('caja.norte').post(`${V}/cobro/vista-previa`, cuerpo(pesos, metodo, x));
  const enviar = (pesos: number, metodo = 'efectivo', x: Nuevo = {}, key = `dv-${++llave}`, quien = 'caja.norte') =>
    e.api(quien).post(`${V}/tickets`, { ...cuerpo(pesos, metodo, x), totalEsperadoCentavos: pesos * 100 }).set('Idempotency-Key', key);
  const cobrar = async (pesos: number, metodo = 'efectivo', x: Nuevo = {}, quien = 'caja.norte'): Promise<{ id: string; folio: number }> => {
    const r = await enviar(pesos, metodo, x, undefined, quien);
    if (r.status !== 201) throw new Error(`cobrar ${pesos}: ${r.status} ${JSON.stringify(r.body)}`);
    return r.body;
  };
  const alLunes = (id: string) => db.query("UPDATE tickets SET creado_en = now() - interval '47 hours' WHERE id = $1", [id]);
  const anular = async (id: string, pesos: number, metodo?: string) => {
    const r = await e.api('admin.demo').post(`${V}/tickets/${id}/solicitar-anulacion`, { motivo: 'se cobró mal', devolucion: { montoCentavos: pesos * 100, ...(metodo ? { metodo } : {}) } });
    if (r.status !== 201) throw new Error(`anular: ${r.status} ${JSON.stringify(r.body)}`);
  };
  const corte = async (fecha: string) => (await e.api('admin.demo').get(`${V}/cierres/dia?fecha=${fecha}`)).body;
  const reporte = async (fecha: string) => (await e.api('admin.demo').get(`${V}/reportes/cierre?fecha=${fecha}`)).body;
  const cifras = async (fecha: string): Promise<Cifras> => {
    const [c, r] = [await corte(fecha), await reporte(fecha)];
    const d = r.resultados.dia;
    const porMetodo = (filas: [string, number][]) => Object.fromEntries(filas.filter(([, v]) => v !== 0).map(([m, v]) => [m, v / 100]));
    return {
      efectivo: c.efectivoCobradoCentavos / 100, devueltoEfectivo: c.reembolsosEfectivoCentavos / 100, caja: (c.efectivoCobradoCentavos - c.gastosEfectivoCentavos - c.reembolsosEfectivoCentavos) / 100,
      ingresos: porMetodo(d.filas.map((f: { etiqueta: string; valores: number[] }) => [f.etiqueta, f.valores[0]])),
      devoluciones: porMetodo((d.reembolsos?.porMetodo ?? []).map((x: { metodo: string; centavos: number }) => [x.metodo, x.centavos])),
      granTotal: d.granTotal / 100, ingresosDelDia: r.ingresosDelDia.totalCentavos / 100,
    };
  };
  /** Vigentes + retenido + a favor, y lo que entró menos lo devuelto (todos los tickets y devoluciones de la prueba). */
  const invariante = async (): Promise<{ entroMenosDevuelto: number; vigentes: number; sinDevolver: number }> => {
    const f = (await db.query(
      `SELECT (SELECT coalesce(sum(total_centavos - saldo_aplicado_centavos), 0) FROM tickets WHERE estado = 'vigente' OR conserva_cobro)::int
              - (SELECT coalesce(sum(monto_centavos), 0) FROM devoluciones_ticket)::int AS neto,
              (SELECT coalesce(sum(total_centavos), 0) FROM tickets WHERE estado = 'vigente')::int AS vigentes,
              (SELECT coalesce(sum(k.total_centavos - coalesce((SELECT sum(d.monto_centavos) FROM devoluciones_ticket d WHERE d.ticket_id = k.id), 0)), 0) FROM tickets k
                WHERE k.conserva_cobro AND NOT EXISTS (SELECT 1 FROM tickets n WHERE n.sustituye_ticket_id = k.id))::int AS sin_devolver`)).rows[0];
    return { entroMenosDevuelto: f.neto / 100, vigentes: f.vigentes / 100, sinDevolver: f.sin_devolver / 100 };
  };
  const limpiar = async () => {
    await db.query('DELETE FROM cierres_caja');
    await db.query('DELETE FROM devoluciones_ticket');
    await db.query('DELETE FROM solicitudes');
    await db.query('DELETE FROM ticket_renglones');
    await db.query('DELETE FROM tickets');
    await ponerCajaInicial(db, norte, CAJA_F1.fecha, CAJA_F1.centavos);
  };
  return {
    e, db, V, norte, hoy, lunes, previa, enviar, cobrar, alLunes, anular, corte, reporte, cifras, invariante, limpiar,
    cerrar: async () => {
      await db.end();
      await e.cerrar();
    },
  };
}
