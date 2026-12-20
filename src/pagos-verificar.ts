/**
 * Smoke de las llaves de Openpay (spec 020 F2, S3): un GET autenticado de solo lectura contra la URL base del modo. Se corre después de cada
 * deploy con el pago en línea encendido (y en producción, antes de encender una privada):
 *
 *   node dist/pagos-verificar.js
 *
 * Sale con 0 si las llaves responden, 1 si no (p. ej. una llave de sandbox contra producción da 401) y 2 con PAGOS_EN_LINEA_MODO=apagado.
 * Nunca escribe la llave: solo el modo, el host y el código del fallo. No toca la base.
 */
import { cargarConfig } from './comun/config';
import { smokeLlaves } from './comun/openpay';

async function correr(): Promise<number> {
  const r = await smokeLlaves(cargarConfig(process.env).pagosEnLinea.openpay);
  (r.codigo === 0 ? console.log : console.error)(r.mensaje);
  return r.codigo;
}

correr().then(
  (codigo) => process.exit(codigo),
  (e: unknown) => {
    // La configuración inválida explica qué variable falta sin su valor (`cargarConfig`).
    console.error(e instanceof Error ? e.message : 'No se pudo verificar las llaves de Openpay.');
    process.exit(1);
  },
);
