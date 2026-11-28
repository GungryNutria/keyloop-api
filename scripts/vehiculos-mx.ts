/**
 * Interpreta la columna de vehículo del Excel de INOVACCESS: separa placas, identifica la marca y el modelo.
 *
 * Reglas (Edgardo, 2026-11-27):
 * - La marca se busca en un catálogo de marcas comunes en México, con alias y errores típicos, sin distinguir mayúsculas ni acentos.
 * - Si no viene marca pero sí un modelo conocido (Tsuru, Aveo, Jetta...), la marca se infiere del modelo.
 * - Si no viene el modelo, el modelo queda igual a la marca.
 * - Las placas se detectan por el patrón de placa mexicana, van aparte y en mayúsculas.
 * - Lo que no se reconoce no se inventa: la marca queda nula y `marcaModelo` conserva el texto original sin las placas.
 */
import { normalizarTexto } from '../src/core/unidad';

/** Largo máximo de `marca_modelo` cuando la marca no se reconoce y se conserva el texto original (P-OPC-2). */
export const MAX_TEXTO_ORIGINAL = 80;

/** Marca canónica -> alias y errores de dedo típicos (ya normalizados: minúsculas, sin acentos, sin signos). */
const MARCAS: Record<string, string[]> = {
  Nissan: ['nissan', 'nisan', 'nissn', 'nisssan'],
  Chevrolet: ['chevrolet', 'opel', 'chevy', 'chevrole', 'chebrolet', 'chev'],
  Volkswagen: ['volkswagen', 'vw', 'volks', 'volks wagen', 'wolkswagen', 'volkwagen'],
  Toyota: ['toyota', 'toyoya', 'totota'],
  Honda: ['honda', 'honda'],
  Kia: ['kia', 'kya'],
  Hyundai: ['hyundai', 'hundai', 'hiundai', 'yundai', 'hyunday'],
  Mazda: ['mazda', 'masda'],
  Ford: ['ford'],
  Dodge: ['dodge'],
  RAM: ['ram'],
  Jeep: ['jeep'],
  Chrysler: ['chrysler', 'crysler', 'chrisler'],
  Seat: ['seat'],
  Renault: ['renault', 'reno', 'renol'],
  Peugeot: ['peugeot', 'peugot', 'pegeot', 'peujeot'],
  Suzuki: ['suzuki', 'suzuky', 'susuki'],
  Mitsubishi: ['mitsubishi', 'mitsubitshi', 'mitsubichi', 'mitsu'],
  BMW: ['bmw'],
  'Mercedes-Benz': ['mercedes', 'mercedes benz', 'mersedes', 'benz', 'merc'],
  Audi: ['audi'],
  MG: ['mg'],
  BYD: ['byd'],
  JAC: ['jac'],
  Chirey: ['chirey', 'chery'],
  Fiat: ['fiat'],
  Buick: ['buick'],
  GMC: ['gmc'],
  Cadillac: ['cadillac', 'cadilac'],
  Volvo: ['volvo'],
  Subaru: ['subaru'],
  Lincoln: ['lincoln'],
  Infiniti: ['infiniti', 'infinity'],
  Acura: ['acura'],
  Mini: ['mini', 'mini cooper', 'minicooper', 'cooper'],
  Cupra: ['cupra'],
  Smart: ['smart'],
  Geely: ['geely'],
  Omoda: ['omoda'],
  Skoda: ['skoda'],
  Mercury: ['mercury'],
  Ducati: ['ducati'],
  Tesla: ['tesla'],
  Yamaha: ['yamaha'],
  Kawasaki: ['kawasaki'],
  'Land Rover': ['land rover', 'landrover', 'range rover'],
  Porsche: ['porsche', 'porche'],
  Lexus: ['lexus'],
  Pontiac: ['pontiac'],
  Isuzu: ['isuzu'],
  'Motocicletas Italika': ['motocicletas italika', 'moto italika', 'italika'],
};

/** Marca -> modelos conocidos (normalizados). Acotado a lo común en México; cada modelo pertenece a una sola marca. */
const MODELOS: Record<string, string[]> = {
  Nissan: ['tsuru', 'versa', 'sentra', 'march', 'tiida', 'kicks', 'frontier', 'np300', 'np 300', 'altima', 'platina', 'micra', 'x trail', 'xtrail', 'note', 'urvan', 'pathfinder', 'sunny', 'aprio', 'estaquitas', 'tida'],
  Chevrolet: ['aveo', 'spark', 'onix', 'beat', 'sonic', 'cruze', 'malibu', 'tracker', 'silverado', 'suburban', 'tahoe', 'equinox', 'trax', 'captiva', 'cavalier', 'matiz', 'optra', 'corsa', 'tornado', 'montana', 'colorado', 'cheyenne', 'astra', 'groove', 'monza', 'meriva', 'corvette'],
  Volkswagen: ['jetta', 'vento', 'polo', 'golf', 'bora', 'pointer', 'tiguan', 'virtus', 'taos', 'beetle', 'vocho', 'passat', 'saveiro', 'amarok', 'touareg', 'lupo', 'derby', 'gol', 'crossfox', 'fox', 'caddy', 'nivus', 't cross', 'tcross', 'transporter', 'taigun', 'bettle', 'clasico'],
  Toyota: ['corolla', 'yaris', 'hilux', 'camry', 'rav4', 'rav 4', 'tacoma', 'prius', 'avanza', 'sienna', 'highlander', 'tundra', 'hiace', 'etios', 'land cruiser', '4runner', 'sequoia', 'raize', 'corola'],
  Honda: ['civic', 'accord', 'crv', 'cr v', 'hrv', 'hr v', 'city', 'fit', 'pilot', 'odyssey', 'brv', 'br v', 'odisey', 'odysey'],
  Kia: ['rio', 'forte', 'sportage', 'sorento', 'soul', 'seltos', 'picanto', 'optima', 'sonet', 'niro'],
  Hyundai: ['accent', 'elantra', 'tucson', 'creta', 'atos', 'santa fe', 'grand i10', 'i10', 'sonata', 'venue', 'ioniq'],
  Mazda: ['cx 3', 'cx3', 'cx 30', 'cx30', 'cx 5', 'cx5', 'cx 9', 'cx9', 'cx 50', 'cx50', 'mx 5', 'mx5'],
  Ford: ['fiesta', 'focus', 'ranger', 'explorer', 'escape', 'lobo', 'f 150', 'f150', 'f 250', 'f250', 'mustang', 'ecosport', 'figo', 'fusion', 'edge', 'expedition', 'transit', 'ikon', 'territory', 'bronco', 'windstar', 'aerostar', 'mondeo', 'ka', 'ecoesport', 'scape', 'terrytory'],
  Dodge: ['attitude', 'neon', 'journey', 'charger', 'challenger', 'durango', 'caliber', 'stratus', 'avenger', 'attitud', 'nitro', 'caravan', 'verna'],
  RAM: ['promaster', 'pro master', 'robust', '1500', '2500', '3500'],
  Jeep: ['wrangler', 'cherokee', 'compass', 'renegade', 'patriot', 'liberty', 'gladiator', 'grand cherokee'],
  Chrysler: ['pt cruiser', 'voyager', 'town country', 'town and country', 'neon rt', 'aspen'],
  Seat: ['ibiza', 'leon', 'ateca', 'arona', 'cordoba', 'toledo', 'tarraco'],
  Renault: ['kwid', 'duster', 'sandero', 'logan', 'clio', 'megane', 'koleos', 'stepway', 'oroch', 'captur', 'fluence', 'kangoo', 'pulse'],
  Peugeot: ['206', '207', '301', '307', '308', '3008', '2008', 'partner', 'expert'],
  Suzuki: ['swift', 'vitara', 'ertiga', 'ignis', 'baleno', 'ciaz', 'celerio'],
  Mitsubishi: ['l200', 'outlander', 'lancer', 'asx', 'montero', 'mirage', 'eclipse'],
  Fiat: ['uno', 'palio', 'punto', 'ducato', 'mobi', 'argo', 'strada'],
  Buick: ['encore', 'enclave', 'envision'],
  GMC: ['terrain', 'acadia', 'sierra', 'yukon'],
  Chirey: ['tiggo'],
  Cupra: ['formentor', 'born'],
  Skoda: ['scala'],
  Subaru: ['forester'],
  BMW: ['x1', 'x3', 'x5', 'x6'],
  Audi: ['a1', 'a3', 'a4', 'a5', 'a6', 'q3', 'q5', 'q7'],
  Volvo: ['c40', 'xc40', 'xc60', 'xc90'],
  'Motocicletas Italika': ['ft150', 'dm150', 'ft125', 'ft 150', 'dm 150', 'ws150', 'rc150'],
};

const aliasMarca = new Map<string, string>();
for (const [marca, alias] of Object.entries(MARCAS)) for (const a of alias) aliasMarca.set(a, marca);
const modeloMarca = new Map<string, string>();
for (const [marca, modelos] of Object.entries(MODELOS)) for (const m of modelos) if (!modeloMarca.has(m)) modeloMarca.set(m, marca);

/** Placa de varias palabras ya sin separadores ("ABC 123 A"): patrones de placa mexicana. */
const PLACA = /^(?:[A-Z]{3}\d{3,4}[A-Z]?|[A-Z]{3}\d{2}|[A-Z]\d{2}[A-Z]{3}|\d{3}[A-Z]{3}|\d{2}[A-Z]{3,4}|[A-Z]{2}\d{4,5})$/;
const ANIO = /^(19[89]\d|20[0-3]\d)$/;

export type Origen = 'marca' | 'inferida' | 'sinIdentificar';

export interface VehiculoInterpretado {
  /** Placas en mayúsculas, tal como vienen (con sus guiones); cadena vacía si no se detectó ninguna. */
  placas: string;
  /** Marca canónica, o `null` si no se reconoció. */
  marca: string | null;
  /** Modelo; igual a la marca cuando no viene modelo; `null` si no hay marca. */
  modelo: string | null;
  origen: Origen;
  /** Valor para la columna `marca_modelo` de la plantilla: "Marca Modelo", "Marca" si modelo = marca o, si no se reconoció, el texto original sin las placas (hasta 80 caracteres; vacío si no queda texto). */
  marcaModelo: string;
  /** Texto original sin las placas (para avisar de lo no identificado). */
  texto: string;
}

const claveTexto = (x: string): string => normalizarTexto(x).replace(/[^a-z0-9]+/g, ' ').trim();

function bonito(token: string): string {
  const t = token.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
  if (!t) return '';
  if (/\d/.test(t) || t.replace(/[^\p{L}]/gu, '').length <= 2) return t.toUpperCase();
  return t.charAt(0).toUpperCase() + t.slice(1).toLowerCase();
}

/** Modelos con número sin espacios ("cx5", "3008", "c40"): no son placas. */
const MODELOS_CON_NUMERO = new Set([...modeloMarca.keys()].map((m) => m.replace(/ /g, '')).filter((m) => /\d/.test(m)));

/** Palabra pegada marca + número ("MAZDA3", "BMW320"): no es placa. */
function esMarcaPegada(compacto: string): boolean {
  const m = /^([a-z]+?)(\d{1,4})$/.exec(compacto);
  return !!m && (aliasMarca.has(m[1]) || modeloMarca.has(m[1]));
}

/** Una palabra suelta es placa si tiene de 4 a 8 caracteres alfanuméricos con al menos un dígito y no es un año ni un modelo con número. */
function esPlaca(token: string): boolean {
  if (!/^[A-Za-z0-9-]+$/.test(token)) return false;
  const compacto = token.replace(/-/g, '').toLowerCase();
  if (compacto.length < 4 || compacto.length > 8 || !/\d/.test(compacto)) return false;
  if (ANIO.test(compacto) || MODELOS_CON_NUMERO.has(compacto)) return false;
  return token.includes('-') || !esMarcaPegada(compacto);
}

/** Placas por patrón en hasta 3 palabras ("ABC 123 A"); si no, la última palabra que parezca placa. */
function separarPlacas(tokens: string[]): { placas: string; resto: string[] } {
  for (let fin = tokens.length; fin >= 2; fin--) {
    for (let tam = 3; tam >= 2; tam--) {
      const ini = fin - tam;
      if (ini < 0) continue;
      const ventana = tokens.slice(ini, fin);
      if (ventana.every((t) => /^[A-Za-z0-9-]+$/.test(t)) && PLACA.test(ventana.join('').toUpperCase().replace(/-/g, '')) && !ventana.some((t) => ANIO.test(t) || aliasMarca.has(claveTexto(t)) || modeloMarca.has(claveTexto(t)))) {
        return { placas: ventana.join('-').toUpperCase(), resto: [...tokens.slice(0, ini), ...tokens.slice(fin)] };
      }
    }
  }
  for (let i = tokens.length - 1; i >= 0; i--) {
    if (esPlaca(tokens[i])) return { placas: tokens[i].toUpperCase(), resto: [...tokens.slice(0, i), ...tokens.slice(i + 1)] };
  }
  return { placas: '', resto: tokens };
}

/** Busca el n-grama (de 3 a 1 palabras) más largo que aparezca en `tabla`; devuelve su posición y valor. */
function buscar(claves: string[], tabla: Map<string, string>): { ini: number; largo: number; valor: string } | null {
  for (let largo = 3; largo >= 1; largo--) {
    for (let ini = 0; ini + largo <= claves.length; ini++) {
      const valor = tabla.get(claves.slice(ini, ini + largo).join(' '));
      if (valor) return { ini, largo, valor };
    }
  }
  return null;
}

const MODELOS_LARGOS = [...modeloMarca.keys()].filter((m) => m.length >= 6 && !m.includes(' '));

/** ¿Difieren en a lo más una letra (cambiada, sobrante o faltante)? */
function aUnaLetra(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  if (a.length === b.length) return a.slice(i + 1) === b.slice(i + 1);
  return a.length > b.length ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);
}

/** Modelo con un error de dedo (solo palabras de 6 o más letras); vale solo si todas las coincidencias son de la misma marca. */
function modeloAproximado(claves: string[]): { ini: number; largo: number; valor: string } | null {
  for (let ini = 0; ini < claves.length; ini++) {
    if (claves[ini].length < 6) continue;
    const marcas = new Set(MODELOS_LARGOS.filter((m) => aUnaLetra(claves[ini], m)).map((m) => modeloMarca.get(m) as string));
    if (marcas.size === 1) return { ini, largo: 1, valor: [...marcas][0] };
  }
  return null;
}

/** "Mazda3" -> "Mazda 3": separa marca y número pegados. */
function separarMarcaPegada(palabras: string[]): string[] {
  return palabras.flatMap((p) => {
    const m = /^([A-Za-z]+)(\d{1,2})$/.exec(p);
    return m && aliasMarca.has(claveTexto(m[1])) ? [m[1], m[2]] : [p];
  });
}

export function interpretarVehiculo(entrada: string): VehiculoInterpretado {
  const palabras = entrada.split(/\s+/).filter(Boolean);
  const { placas, resto: sinPlacas } = separarPlacas(palabras);
  const resto = separarMarcaPegada(sinPlacas);
  const texto = resto.join(' ');
  // Una palabra puede traer varias claves ("CX-5" -> "cx 5"); se trabaja por palabras para poder quitar la marca.
  const claves = resto.map(claveTexto);
  const sinAnio = (i: number) => !ANIO.test(claves[i]);

  const hallada = buscar(claves.map((c, i) => (sinAnio(i) ? c : '')), aliasMarca);
  let marca: string | null = null;
  let origen: Origen = 'sinIdentificar';
  let modeloTokens: string[] = [];
  if (hallada) {
    marca = hallada.valor;
    origen = 'marca';
    modeloTokens = resto.filter((_, i) => (i < hallada.ini || i >= hallada.ini + hallada.largo) && sinAnio(i));
  } else {
    const limpias = claves.map((c, i) => (sinAnio(i) ? c : ''));
    const modelo = buscar(limpias, modeloMarca) ?? modeloAproximado(limpias);
    if (modelo) {
      marca = modelo.valor;
      origen = 'inferida';
      modeloTokens = resto.filter((_, i) => sinAnio(i));
    }
  }

  if (!marca) return { placas, marca: null, modelo: null, origen, marcaModelo: texto.slice(0, MAX_TEXTO_ORIGINAL).trim(), texto };
  const modelo = modeloTokens.map(bonito).filter(Boolean).join(' ') || marca;
  return { placas, marca, modelo, origen, marcaModelo: modelo === marca ? marca : `${marca} ${modelo}`, texto };
}

/** `Nissan Versa ABC-123-A; Moto Demo MOT-1` -> un vehículo por cada fragmento separado por ; o /. */
export function interpretarVehiculos(celda: string): VehiculoInterpretado[] {
  return celda
    .split(/[;/]/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map(interpretarVehiculo);
}
