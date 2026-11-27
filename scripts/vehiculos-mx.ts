/**
 * Interpreta la columna de vehículo del Excel de INOVACCESS: separa placas, identifica la marca y el modelo.
 *
 * Reglas (Edgardo, 2026-11-27):
 * - La marca se busca en un catálogo de marcas comunes en México, con alias y errores típicos, sin distinguir mayúsculas ni acentos.
 * - Si no viene marca pero sí un modelo conocido (Tsuru, Aveo, Jetta...), la marca se infiere del modelo.
 * - Si no viene el modelo, el modelo queda igual a la marca.
 * - Las placas se detectan por el patrón de placa mexicana, van aparte y en mayúsculas.
 * - Lo que no se reconoce no se inventa: la marca queda nula.
 */
import { normalizarTexto } from '../src/core/unidad';

export const SIN_IDENTIFICAR = 'SIN IDENTIFICAR';

/** Marca canónica -> alias y errores de dedo típicos (ya normalizados: minúsculas, sin acentos, sin signos). */
const MARCAS: Record<string, string[]> = {
  Nissan: ['nissan', 'nisan', 'nissn', 'nisssan'],
  Chevrolet: ['chevrolet', 'chevy', 'chevrole', 'chebrolet', 'chev'],
  Volkswagen: ['volkswagen', 'vw', 'volks', 'volks wagen', 'wolkswagen', 'volkwagen'],
  Toyota: ['toyota', 'toyoya', 'totota'],
  Honda: ['honda', 'honda'],
  Kia: ['kia', 'kya'],
  Hyundai: ['hyundai', 'hundai', 'hiundai', 'yundai'],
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
  Mini: ['mini', 'mini cooper'],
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
  Nissan: ['tsuru', 'versa', 'sentra', 'march', 'tiida', 'kicks', 'frontier', 'np300', 'np 300', 'altima', 'platina', 'micra', 'x trail', 'xtrail', 'note', 'urvan', 'pathfinder', 'sunny', 'aprio', 'estaquitas'],
  Chevrolet: ['aveo', 'spark', 'onix', 'beat', 'sonic', 'cruze', 'malibu', 'tracker', 'silverado', 'suburban', 'tahoe', 'equinox', 'trax', 'captiva', 'cavalier', 'matiz', 'optra', 'corsa', 'tornado', 'montana', 'colorado', 'cheyenne'],
  Volkswagen: ['jetta', 'vento', 'polo', 'golf', 'bora', 'pointer', 'tiguan', 'virtus', 'taos', 'beetle', 'vocho', 'passat', 'saveiro', 'amarok', 'touareg', 'lupo', 'derby', 'gol', 'crossfox', 'fox', 'caddy', 'nivus', 't cross'],
  Toyota: ['corolla', 'yaris', 'hilux', 'camry', 'rav4', 'rav 4', 'tacoma', 'prius', 'avanza', 'sienna', 'highlander', 'tundra', 'hiace', 'etios', 'land cruiser', '4runner', 'sequoia', 'raize'],
  Honda: ['civic', 'accord', 'crv', 'cr v', 'hrv', 'hr v', 'city', 'fit', 'pilot', 'odyssey', 'brv', 'br v'],
  Kia: ['rio', 'forte', 'sportage', 'sorento', 'soul', 'seltos', 'picanto', 'optima', 'sonet', 'niro'],
  Hyundai: ['accent', 'elantra', 'tucson', 'creta', 'atos', 'santa fe', 'grand i10', 'i10', 'sonata', 'venue', 'ioniq'],
  Mazda: ['cx 3', 'cx3', 'cx 30', 'cx30', 'cx 5', 'cx5', 'cx 9', 'cx9', 'cx 50', 'cx50', 'mx 5', 'mx5'],
  Ford: ['fiesta', 'focus', 'ranger', 'explorer', 'escape', 'lobo', 'f 150', 'f150', 'f 250', 'f250', 'mustang', 'ecosport', 'figo', 'fusion', 'edge', 'expedition', 'transit', 'ikon', 'territory', 'bronco'],
  Dodge: ['attitude', 'neon', 'journey', 'charger', 'challenger', 'durango', 'caliber', 'stratus'],
  RAM: ['promaster', 'pro master'],
  Jeep: ['wrangler', 'cherokee', 'compass', 'renegade', 'patriot', 'liberty', 'gladiator', 'grand cherokee'],
  Chrysler: ['pt cruiser', 'voyager', 'town country', 'neon rt', 'aspen'],
  Seat: ['ibiza', 'leon', 'ateca', 'arona', 'cordoba', 'toledo'],
  Renault: ['kwid', 'duster', 'sandero', 'logan', 'clio', 'megane', 'koleos', 'stepway', 'oroch', 'captur'],
  Peugeot: ['206', '207', '301', '307', '308', '3008', '2008', 'partner', 'expert'],
  Suzuki: ['swift', 'vitara', 'ertiga', 'ignis', 'baleno', 'ciaz', 'celerio'],
  Mitsubishi: ['l200', 'outlander', 'lancer', 'asx', 'montero', 'mirage', 'eclipse'],
  Fiat: ['uno', 'palio', 'punto', 'ducato', 'mobi', 'argo', 'strada'],
  Buick: ['encore', 'enclave', 'envision'],
  'Motocicletas Italika': ['ft150', 'dm150', 'ft125', 'ft 150', 'dm 150', 'ws150', 'rc150'],
};

const aliasMarca = new Map<string, string>();
for (const [marca, alias] of Object.entries(MARCAS)) for (const a of alias) aliasMarca.set(a, marca);
const modeloMarca = new Map<string, string>();
for (const [marca, modelos] of Object.entries(MODELOS)) for (const m of modelos) if (!modeloMarca.has(m)) modeloMarca.set(m, marca);

/** Placa mexicana ya sin separadores: ABC123A, ABC1234, ABC12, A12BCD, 123ABC, 12ABC(D), AB1234(5). */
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
  /** Valor para la columna `marca_modelo` de la plantilla (obligatoria): "Marca Modelo", "Marca" si modelo = marca o SIN IDENTIFICAR. */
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

/** Busca las placas empezando por el final y probando ventanas de 1 a 3 palabras ("ABC 123 A"). */
function separarPlacas(tokens: string[]): { placas: string; resto: string[] } {
  for (let fin = tokens.length; fin >= 1; fin--) {
    for (let tam = 3; tam >= 1; tam--) {
      const ini = fin - tam;
      if (ini < 0) continue;
      const ventana = tokens.slice(ini, fin).join('');
      if (PLACA.test(ventana.toUpperCase().replace(/[-\s]/g, '')) && /^[A-Za-z0-9-]+$/.test(ventana)) {
        return { placas: tokens.slice(ini, fin).join('-').toUpperCase(), resto: [...tokens.slice(0, ini), ...tokens.slice(fin)] };
      }
    }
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

export function interpretarVehiculo(entrada: string): VehiculoInterpretado {
  const palabras = entrada.split(/\s+/).filter(Boolean);
  const { placas, resto } = separarPlacas(palabras);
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
    const modelo = buscar(claves.map((c, i) => (sinAnio(i) ? c : '')), modeloMarca);
    if (modelo) {
      marca = modelo.valor;
      origen = 'inferida';
      modeloTokens = resto.filter((_, i) => sinAnio(i));
    }
  }

  if (!marca) return { placas, marca: null, modelo: null, origen, marcaModelo: SIN_IDENTIFICAR, texto };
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
