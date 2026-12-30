import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { escenarioHttp, esperarBloqueo } from '../arnes';
import { enPiezas } from './corte';

const V = '/api/v1';
const TZ = 'America/Mexico_City';
type Escenario = Awaited<ReturnType<typeof escenarioHttp>>;

/** El monto con signo en piezas del mismo signo. */
export const conSigno = (x: number) => enPiezas(Math.abs(x)).map((p) => ({ ...p, cantidad: x < 0 ? -p.cantidad : p.cantidad }));

/** Spec 057: rutas y movimientos para corregir cortes, sobre un escenario ya abierto. Datos inventados. */
export function herramientas(e: Escenario, db: Client) {
  const norte = e.ids.privadas.norte;
  let folio = 90_000;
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
  const dia = async (fecha: string, u = 'admin.demo') => (await e.api(u).get(`${V}/cierres/dia?fecha=${fecha}`)).body;
  /** Cierra el día contando `contado` y retirando `retiro`; las piezas del retiro van entre las contadas. */
  const cuerpoCierre = async (fecha: string, contado: number, retiro = 0, inicial?: number) => {
    const d = await dia(fecha);
    const [queda, sale] = [enPiezas(contado - retiro), enPiezas(retiro)];
    const contadoDesglose = [...queda, ...sale].reduce<typeof queda>((a, p) => {
      const ya = a.find((x) => x.denominacionCentavos === p.denominacionCentavos);
      return ya ? a.map((x) => (x === ya ? { ...x, cantidad: x.cantidad + p.cantidad } : x)) : [...a, p];
    }, []);
    return {
      fecha, ...(inicial === undefined ? {} : { saldoInicialCentavos: inicial }), esperadoCentavos: inicial === undefined ? d.esperadoCentavos : inicial + d.efectivoCobradoCentavos - d.gastosEfectivoCentavos - d.reembolsosEfectivoCentavos,
      contadoCentavos: contado, contadoDesglose, retiroBancoCentavos: retiro, ...(retiro > 0 ? { retiroDesglose: sale, retiroRecibe: 'Persona Prueba' } : {}), observaciones: 'Prueba',
    };
  };
  const cerrar = (cuerpo: object, u = 'admin.demo') => e.api(u).post(`${V}/cierres`, cuerpo);
  const cierra = async (fecha: string, contado: number, retiro = 0, inicial?: number): Promise<string> => {
    const r = await cerrar(await cuerpoCierre(fecha, contado, retiro, inicial));
    if (r.status !== 201) throw new Error(`cerrar ${fecha}: ${r.status} ${JSON.stringify(r.body)}`);
    return r.body.cierre.id;
  };
  const vista = (id: string, monto: number, desglose: object[] = conSigno(monto), u = 'admin.demo') => e.api(u).post(`${V}/cierres/${id}/correcciones/vista-previa`, { correccionCentavos: monto, desglose });
  /** `x` pisa el cuerpo; la llave es nueva si no se da. */
  const guarda = (id: string, cuerpo: object, llave: string = randomUUID(), u = 'admin.demo') => e.api(u).post(`${V}/cierres/${id}/correcciones`, cuerpo).set('Idempotency-Key', llave);
  /** El cuerpo con las versiones de ahora, sin pasar por la vista previa (que valida antes). */
  const cuerpo = async (id: string, monto: number, x: object = {}) => {
    const { rows: [c] } = await db.query('SELECT version, (SELECT jsonb_build_object(\'cierreId\', s.id, \'version\', s.version) FROM cierres_caja s WHERE s.privada_id = c.privada_id AND s.fecha > c.fecha ORDER BY s.fecha LIMIT 1) AS sig FROM cierres_caja c WHERE id = $1', [id]);
    return { correccionCentavos: monto, desglose: conSigno(monto), motivo: 'Motivo secreto', versionVista: c.version, siguienteVista: c.sig, ...x };
  };
  const corrige = async (id: string, monto: number, x: object = {}) => guarda(id, await cuerpo(id, monto, x));
  const ajusta = (id: string, monto: number, u = 'admin.demo', x: object = {}) => e.api(u).post(`${V}/cierres/${id}/ajuste`, { ajusteCentavos: monto, ajusteDesglose: conSigno(monto), motivo: 'Ajuste de prueba', ...x });
  /** Todo lo que una corrección puede tocar, para comprobar que nada cambió. */
  const foto = async () => (await db.query("SELECT (SELECT jsonb_agg(c ORDER BY fecha) FROM cierres_caja c) AS cortes, (SELECT count(*)::int FROM cierres_correcciones) AS correcciones, (SELECT count(*)::int FROM bitacora WHERE accion = 'corregir_cierre') AS bitacora")).rows[0];

  /**
   * Las peticiones a la vez, en ese orden: con el candado `cierre:` tomado por otra transacción, cada una se forma detrás de la anterior antes de
   * soltarlo. Si alguna no tomara el candado, `esperarBloqueo` fallaría. Con `efectivo` (SCRUM-79) se forman en ese otro candado, el de las salidas de efectivo.
   */
  const enFila = async (peticiones: (() => PromiseLike<{ status: number; body: any }>)[], candado: 'cierre' | 'efectivo' = 'cierre') => { // eslint-disable-line @typescript-eslint/no-explicit-any
    const tx = new Client({ connectionString: e.base.urlAdmin });
    await tx.connect();
    try {
      await tx.query('BEGIN');
      await tx.query("SELECT pg_advisory_xact_lock(hashtext($2 || ':' || $1::text))", [norte, candado]);
      const vuelan: Promise<{ status: number; body: any }>[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
      for (const p of peticiones) {
        vuelan.push(Promise.resolve(p()));
        await esperarBloqueo(db, vuelan.length);
      }
      await tx.query('COMMIT');
      return await Promise.all(vuelan);
    } finally {
      await tx.end();
    }
  };
  return { norte, ticket, gasto, dia, cuerpoCierre, cerrar, cierra, vista, guarda, cuerpo, corrige, ajusta, foto, enFila };
}

export async function prepararCorreccion(usuarios = ['admin.demo', 'super.norte', 'caja.norte']) {
  const e = await escenarioHttp(usuarios);
  const db = new Client({ connectionString: e.base.urlAdmin });
  await db.connect();
  await db.query('UPDATE privadas SET zona_horaria = $1 WHERE id = $2', [TZ, e.ids.privadas.norte]);
  return {
    e, db, ...herramientas(e, db),
    cerrarTodo: async () => {
      await db.end();
      await e.cerrar();
    },
  };
}
