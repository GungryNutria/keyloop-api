import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';

/**
 * Spec 027 (AC-9): la invariante de `scripts/conteo-sin-pagos.sql` (el script tal cual, de solo lectura): nada cobrable queda sin
 * ningún pago y sin suspender (TAGs y casas), y nada de eso está en la última carga. Devuelve la suma de pendientes de todas las
 * privadas (debe dar 0) con una conexión propia del administrador de la base.
 */
const CONTEO = readFileSync(join(__dirname, '..', 'scripts', 'conteo-sin-pagos.sql'), 'utf8');

export async function pendientesSinPagos(urlAdmin: string): Promise<number> {
  const db = new Client({ connectionString: urlAdmin });
  await db.connect();
  try {
    const resultados = (await db.query(CONTEO)) as unknown as { fields?: { name: string }[]; rows: { tags_sin_pagos: number; casas_sin_pagos: number; en_ultima_carga: number }[] }[];
    const filas = resultados.find((r) => r.fields?.some((f) => f.name === 'tags_sin_pagos'))?.rows ?? [];
    return filas.reduce((a, f) => a + f.tags_sin_pagos + f.casas_sin_pagos + f.en_ultima_carga, 0);
  } finally {
    await db.end();
  }
}
