import type { Client } from 'pg';
import { DENOMINACIONES } from '../../src/core/denominaciones';
import type { cliente } from '../arnes';

export type Piezas = { denominacionCentavos: number; cantidad: number }[];
/** Lo que manda `POST /cierres`, sin las piezas. */
export interface CuerpoCierre {
  fecha: string;
  esperadoCentavos: number;
  contadoCentavos: number;
  retiroBancoCentavos: number;
  observaciones?: string;
}

/** Cambia un corte cerrado a mano, sin el trigger que lo congela (spec 057). Los CHECK siguen puestos. Con la conexión de superusuario. */
export async function sinCongelar<T>(db: Client, f: () => Promise<T>): Promise<T> {
  await db.query('SET session_replication_role = replica');
  try {
    return await f();
  } finally {
    await db.query('RESET session_replication_role');
  }
}

/** El monto en billetes y monedas, de mayor a menor. Solo múltiplos de 50 centavos: lo demás no se puede contar. */
export const enPiezas = (monto: number): Piezas => {
  let resto = monto;
  const piezas = [...DENOMINACIONES].sort((a, b) => b - a).map((d) => {
    const cantidad = Math.floor(resto / d);
    resto -= cantidad * d;
    return { denominacionCentavos: d, cantidad };
  }).filter((x) => x.cantidad > 0);
  if (resto !== 0) throw new Error(`${monto} centavos no se pueden contar en billetes y monedas`);
  return piezas;
};

/** El mismo cierre, contado por billetes y monedas (spec 053: es obligatorio); las piezas del retiro van entre las contadas. */
export function contando<T extends Pick<CuerpoCierre, 'contadoCentavos' | 'retiroBancoCentavos'>>(cuerpo: T) {
  const retiro = enPiezas(cuerpo.retiroBancoCentavos);
  const queda = enPiezas(cuerpo.contadoCentavos - cuerpo.retiroBancoCentavos);
  const contadoDesglose = DENOMINACIONES.map((d) => ({
    denominacionCentavos: d as number, cantidad: [...retiro, ...queda].reduce((s, x) => s + (x.denominacionCentavos === d ? x.cantidad : 0), 0),
  })).filter((x) => x.cantidad > 0);
  return { ...cuerpo, contadoDesglose, ...(retiro.length > 0 ? { retiroDesglose: retiro, retiroRecibe: 'Persona Prueba' } : {}) };
}

/**
 * Un cierre como los de antes de contar por denominación, que la API ya no deja crear: lo cierra contado y le quita las piezas en la base, con
 * la fórmula de entonces (saldo = esperado − retiro). Lo contado puede no ser múltiplo de 50 centavos. Responde lo que ve quien cerró.
 */
export async function cerrarViejo(api: ReturnType<typeof cliente>, db: Client, cuerpo: CuerpoCierre) {
  const { contadoCentavos: contado, retiroBancoCentavos: retiro, observaciones } = cuerpo;
  const r = await api.post('/api/v1/cierres', contando({ ...cuerpo, contadoCentavos: contado - (contado % 50), observaciones: observaciones ?? 'x' }));
  if (r.status !== 201) return r;
  await sinCongelar(db, () => db.query(
    `UPDATE cierres_caja SET contado_desglose = NULL, retiro_desglose = NULL, retiro_recibe = NULL, observaciones = $2, contado_centavos = $3::bigint,
       diferencia_centavos = $3::bigint - esperado_centavos, saldo_calculado_centavos = esperado_centavos - $4::bigint, saldo_a_continuar_centavos = esperado_centavos - $4::bigint,
       resumen = jsonb_set(resumen, '{cifras}', (resumen -> 'cifras') - 'desglose' || jsonb_build_object('contado', $3::bigint, 'diferencia', $3::bigint - esperado_centavos,
         'saldoCalculado', esperado_centavos - $4::bigint, 'saldoAContinuar', esperado_centavos - $4::bigint, 'observaciones', $2::text))
     WHERE id = $1`,
    [r.body.cierre.id, observaciones?.trim() || null, contado, retiro],
  ));
  return api.get(`/api/v1/cierres/dia?fecha=${cuerpo.fecha}`);
}

/**
 * SCRUM-82: la privada (sin cortes) empieza `fecha` con `centavos` en la caja, como si se hubiera configurado a primera hora de ese día; reemplaza la
 * de la semilla (`CAJA_F1`). Con la conexión de superusuario. Las piezas son las que caben: el saldo es exacto aunque no sea múltiplo de 50 centavos.
 */
export async function ponerCajaInicial(db: Client, privadaId: string, fecha: string, centavos: number): Promise<void> {
  const monto = Math.max(0, centavos - (centavos % 50));
  const desglose = Object.fromEntries(enPiezas(monto).map((p) => [String(p.denominacionCentavos), p.cantidad]));
  await db.query('DELETE FROM cajas_iniciales WHERE privada_id = $1', [privadaId]);
  await db.query(
    `INSERT INTO cajas_iniciales (empresa_id, privada_id, fecha, monto_centavos, desglose, saldo_inicial_centavos, creado_por)
     SELECT p.empresa_id, p.id, $2, $3, $4, $5, (SELECT id FROM usuarios u WHERE u.empresa_id = p.empresa_id AND u.usuario = 'admin.demo') FROM privadas p WHERE p.id = $1`,
    [privadaId, fecha, monto, desglose, centavos],
  );
}

/** El primer corte de una privada: la caja empieza `cuerpo.fecha` con `saldoInicialCentavos`; el cuerpo que se manda ya no lo lleva. */
export async function conCajaInicial<T extends { fecha: string; saldoInicialCentavos: number }>(db: Client, privadaId: string, cuerpo: T): Promise<Omit<T, 'saldoInicialCentavos'>> {
  const { saldoInicialCentavos, ...resto } = cuerpo;
  await ponerCajaInicial(db, privadaId, cuerpo.fecha, saldoInicialCentavos);
  return resto;
}
