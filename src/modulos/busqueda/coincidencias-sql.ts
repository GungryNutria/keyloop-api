import { normalizarTexto } from '../../core/unidad';

/** Palabras que describen la dirección pero no están en el texto normalizado de la unidad. */
const PALABRAS_DE_DIRECCION = new Set(['torre', 'edificio', 'edif', 'depto', 'dpto', 'departamento', 'casa', 'int', 'interior']);

/** Tampoco cuenta para saber si el domicilio está completo, porque «Calle Siete» se escribe «siete»; al buscar sí se compara, porque está en el texto. */
const NO_CUENTAN = new Set([...PALABRAS_DE_DIRECCION, 'calle']);

/** Una condición con un solo parámetro: `sql` recibe su marcador (`$2`) y `valor` es lo que se le pasa. */
export interface Condicion {
  sql: (marcador: string) => string;
  valor: string | number | string[];
}

/**
 * Con qué coincide lo que se escribió en la caja: lo usan `GET /busqueda` y `GET /titulares` (spec 056), para que las dos encuentren lo mismo.
 * Los alias son fijos: `g` tags, `k` tickets, `mb` marbetes, `v` vehículos, `t` titulares y `u` unidades. Nula la que no aplica a ese texto.
 */
export interface Coincidencias {
  /** El texto normalizado. */
  texto: string;
  /** Solo letras y números. */
  compacto: string;
  digitos: string;
  /** Los 8 dígitos de un TAG. */
  tagCompleto: boolean;
  /** TAG exacto (8 dígitos) o por sus últimos dígitos (4 o más): índice de `numero_rev`. */
  tag: Condicion | null;
  /** Folio de ticket exacto. */
  folio: Condicion | null;
  marbete: Condicion;
  /** Placas, sin guiones ni espacios. */
  placas: Condicion | null;
  celular: Condicion | null;
  /** Nombre, razón social y alumno (texto normalizado con índice trigram). */
  nombre: Condicion | null;
  /** Clave o texto de la unidad. */
  unidad: Condicion | null;
  /** De las que coinciden en `unidad`, la escrita completa (spec 058): las mismas palabras de su domicilio, en cualquier orden y sin contar «calle», «torre» o «casa», o su clave. */
  completa: Condicion | null;
  /** De las completas, más alto la que va en el orden escrito («1 12» es edificio 1, casa 12) y, sobre ella, la idéntica («casa 5» es la calle Casa, no la calle «Calle»). */
  enOrden: Condicion | null;
}

/** Nulo si el texto es muy corto para buscar (menos de 2 caracteres). */
export function coincidencias(q: string): Coincidencias | null {
  const texto = normalizarTexto(q);
  if (texto.length < 2) return null;
  const digitos = q.replace(/\D/g, '');
  const compacto = texto.replace(/[^a-z0-9]/g, '');
  const palabras = texto.split(/[^a-z0-9ñ]+/).filter(Boolean);
  const deUnidad = palabras.filter((x) => !PALABRAS_DE_DIRECCION.has(x));
  const patrones = (ps: string[]) => ps.map((x) => `(^| )${x}`);
  const soloDigitos = digitos.length === compacto.length;
  // Spec 058: en un domicilio una palabra también empieza tras un guion («31-2») y los ceros iniciales no cuentan («001» es la casa 1). Cuatro dígitos o
  // más con cero y nada más son el final de un TAG o de un celular: ahí se quedan, para que las casas no los tapen.
  const conCeros = /^0\d{3,}$/.test(texto);
  const deDomicilio = (x: string) => `(^|[^a-z0-9ñ])${conCeros || !/^\d/.test(x) ? x : `0*${x.replace(/^0+(?=\d)/, '')}`}`;
  const tagCompleto = digitos.length === 8;
  const descriptivas = [...NO_CUENTAN].join('|');
  const entre = `[^a-z0-9ñ]+((${descriptivas})[^a-z0-9ñ]+)*`;
  const cuentan = palabras.filter((x) => !NO_CUENTAN.has(x));
  const enteras = cuentan.map((x) => `${deDomicilio(x)}($|[^a-z0-9ñ])`);
  const suelta = (x: string) => deDomicilio(x).replace('(^|[^a-z0-9ñ])', '');
  const seguidas = `^((${descriptivas})[^a-z0-9ñ]+)*${cuentan.map(suelta).join(entre)}$`;
  const literal = `^${palabras.map(suelta).join('[^a-z0-9ñ]+')}$`;
  // Una casa tiene al menos calle y número: una sola palabra nunca es un domicilio completo. «Casa 5» sí lo es si la calle se llama Casa.
  const esDomicilio = palabras.length > 1 && cuentan.length > 0;
  return {
    texto, compacto, digitos, tagCompleto,
    tag: !/^\d{4,8}$/.test(digitos) || !soloDigitos ? null : tagCompleto
      ? { sql: (n) => `g.numero = ${n}`, valor: digitos }
      : { sql: (n) => `g.numero_rev LIKE ${n}`, valor: `${[...digitos].reverse().join('')}%` },
    folio: digitos.length > 0 && soloDigitos && digitos.length <= 9 && Number(digitos) > 0 ? { sql: (n) => `k.folio = ${n}`, valor: Number(digitos) } : null,
    marbete: { sql: (n) => `mb.folio = ${n}`, valor: q.trim() },
    placas: compacto.length >= 3 ? { sql: (n) => `v.placas_norm LIKE ${n}`, valor: `%${compacto}%` } : null,
    celular: digitos.length >= 4 && soloDigitos ? { sql: (n) => `t.celular <> '0000000000' AND t.celular LIKE ${n}`, valor: `%${digitos}%` } : null,
    nombre: palabras.length > 0 ? { sql: (n) => `t.busqueda ~ ALL (${n}::text[])`, valor: patrones(palabras) } : null,
    unidad: deUnidad.length > 0 ? { sql: (n) => `u.busqueda ~ ALL (${n}::text[]) AND u.estado = 'activa'`, valor: deUnidad.map(deDomicilio) } : null,
    completa: esDomicilio ? {
      sql: (n) => `(lower(u.clave) ~ (${n}::text[])[1] OR (u.busqueda ~ ALL ((${n}::text[])[2:])
        AND regexp_count(u.busqueda, '(^|[^a-z0-9ñ])(?!(${descriptivas})($|[^a-z0-9ñ]))[a-z0-9ñ]') = cardinality(${n}::text[]) - 1))`,
      valor: [literal, ...enteras],
    } : null,
    enOrden: esDomicilio ? { sql: (n) => `(u.busqueda ~ (${n}::text[])[1])::int + (u.busqueda ~ (${n}::text[])[2])::int`, valor: [seguidas, literal] } : null,
  };
}

/**
 * Los titulares activos (`t`) que encuentra la búsqueda por cualquiera de sus datos, como condición de un WHERE y sin su límite de 10.
 * `privada` es el marcador de la privada; `param` agrega un parámetro y devuelve el suyo.
 */
export function sqlTitularCoincide(c: Coincidencias, privada: string, param: (valor: Condicion['valor']) => string): string {
  const con = (x: Condicion) => x.sql(param(x.valor));
  return [
    c.nombre && `(${con(c.nombre)})`,
    c.celular && `(${con(c.celular)})`,
    c.tag && `t.id IN (SELECT g.titular_id FROM tags g WHERE g.privada_id = ${privada} AND g.asignacion_actual AND g.estado_admin <> 'cancelado' AND ${con(c.tag)})`,
    c.folio && `t.id IN (SELECT k.titular_id FROM tickets k WHERE k.privada_id = ${privada} AND ${con(c.folio)})`,
    `t.id IN (SELECT v.titular_id FROM marbetes mb JOIN vehiculos v ON v.id = mb.vehiculo_id WHERE mb.privada_id = ${privada} AND ${con(c.marbete)})`,
    c.placas && `t.id IN (SELECT v.titular_id FROM vehiculos v WHERE v.privada_id = ${privada} AND ${con(c.placas)})`,
    c.unidad && `t.unidad_id IN (SELECT u.id FROM unidades u WHERE u.privada_id = ${privada} AND ${con(c.unidad)})`,
  ].filter(Boolean).join(' OR ');
}
