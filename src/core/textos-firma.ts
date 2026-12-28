/**
 * Los textos que se firman (spec 045): el aviso de privacidad y un reglamento por tipo de persona, iguales en todas las privadas salvo el nombre del
 * fraccionamiento; las casetas y la asociación se redactan en general.
 *
 * Cada versión es un archivo inmutable, `src/legal/<documento>/<version>.md`, y su renglón aquí, de la más vieja a la más nueva; la última es la
 * vigente. Los cambiamos nosotros, con una publicación: un texto nuevo es un archivo nuevo, nunca una edición (la API no arranca si la huella no
 * coincide). Los `borrador` son de ejemplo: solo se usan fuera de producción.
 * Los reglamentos `2026-12-28-2` son los primeros aprobados, copiados tal cual (con su redacción y su numeración, que salta); exigen firmar otra vez para
 * que no valga lo firmado con uno de ejemplo.
 */
export const DOCUMENTOS_FIRMA = ['aviso_privacidad', 'reglamento_residente', 'reglamento_proveedor', 'reglamento_escolar'] as const;
export type DocumentoFirma = (typeof DOCUMENTOS_FIRMA)[number];
/** Como se pide desde fuera: del reglamento, a cada persona el de su tipo. */
export const CLASES_FIRMA = ['aviso_privacidad', 'reglamento'] as const;
export type ClaseFirma = (typeof CLASES_FIRMA)[number];

export const TIPOS_QUE_FIRMAN = ['residente', 'proveedor', 'escolar'] as const;
export type TipoQueFirma = (typeof TIPOS_QUE_FIRMAN)[number];
export const firmaDocumentos = (tipo: string): tipo is TipoQueFirma => (TIPOS_QUE_FIRMAN as readonly string[]).includes(tipo);

export const documentoDe = (clase: ClaseFirma, tipo: TipoQueFirma): DocumentoFirma => (clase === 'aviso_privacidad' ? clase : `reglamento_${tipo}`);

export const TITULOS: Record<DocumentoFirma, string> = {
  aviso_privacidad: 'Aviso de privacidad', reglamento_residente: 'Reglamento de residentes', reglamento_proveedor: 'Reglamento de proveedores', reglamento_escolar: 'Reglamento escolar',
};

// --- datos de la privada ---

export const VARIABLES = ['fraccionamiento'] as const;
export type Variable = (typeof VARIABLES)[number];
/** Las que usaron versiones anteriores. Esos archivos no se editan ni se quitan, para que lo firmado siga valiendo; un texto vigente no las puede usar. */
export const VARIABLES_RETIRADAS = ['caseta_residentes', 'caseta_visitas', 'asociacion'] as const;
export type VariableRetirada = (typeof VARIABLES_RETIRADAS)[number];
/** Los campos de la configuración de la privada, completos («Fraccionamiento …»): el texto no les antepone nada. */
export interface DatosPrivada {
  fraccionamientoNombre: string | null;
}
const CAMPO: Record<Variable, keyof DatosPrivada> = { fraccionamiento: 'fraccionamientoNombre' };

/** Letras, números y signos comunes, empezando con letra: así un dato nunca cambia el formato del texto donde se pone. */
export const DATO_PRIVADA = /^\p{L}[\p{L}\p{N} .,;:'’°ºª()/&"“”-]{0,119}$/u;

// --- versiones ---

export interface VersionTexto {
  /** `AAAA-MM-DD`, con `-n` si sale más de una el mismo día. */
  version: string;
  /** Del archivo, tal cual está en git (LF). */
  sha256: string;
  borrador: boolean;
  /** Si quienes firmaron una anterior tienen que firmar esta. */
  exigeFirmarOtraVez: boolean;
  /** Los datos de la privada que usa: exactamente esos. */
  variables: readonly (Variable | VariableRetirada)[];
}

export const MANIFIESTO: Record<DocumentoFirma, readonly VersionTexto[]> = {
  // Copia idéntica del aviso del portal: `AVISO_PRIVACIDAD_VIGENTE` y keyloop-web llevan la misma huella.
  aviso_privacidad: [{ version: '2026-12-20', sha256: '8b05a679e9c484a43130d79422af9e58e3f42bc2a24d808f9836e7070b9d6e55', borrador: false, exigeFirmarOtraVez: false, variables: [] }],
  reglamento_residente: [
    { version: '2026-12-27', sha256: '268980300b29f8cec438ff263b6d4ee9b2c177a118e5ac4f7548d328129bd92c', borrador: true, exigeFirmarOtraVez: false, variables: ['fraccionamiento', 'caseta_residentes', 'caseta_visitas', 'asociacion'] },
    { version: '2026-12-28', sha256: 'fc5eae9b79bb3fee3608cdcf2b09ddd3f42670aeab619d930b8f124aaf0b3071', borrador: true, exigeFirmarOtraVez: false, variables: ['fraccionamiento'] },
    { version: '2026-12-28-2', sha256: 'b12ff79d3cf995ddbbf7f22953071f80fef22fde407485e26d87797fd5b2c147', borrador: false, exigeFirmarOtraVez: true, variables: ['fraccionamiento'] },
  ],
  reglamento_proveedor: [
    { version: '2026-12-27', sha256: '1e5bafcbf789010695a4718c79fdd9f801149c2beb1de9b084f9a2284ef824a1', borrador: true, exigeFirmarOtraVez: false, variables: ['fraccionamiento', 'caseta_visitas'] },
    { version: '2026-12-28', sha256: 'e15127ddd6c911a64c60b3f69436f1193e15a7214919e12f57200a09a4bac1f6', borrador: true, exigeFirmarOtraVez: false, variables: ['fraccionamiento'] },
    { version: '2026-12-28-2', sha256: '8137cec8d7007b8785c0b1b6432d000dc76e93434d20f5ee98932e1420f9eb16', borrador: false, exigeFirmarOtraVez: true, variables: ['fraccionamiento'] },
  ],
  reglamento_escolar: [
    { version: '2026-12-27', sha256: 'c8e78f6f4c26675bb839fa380d492e18b3c5e00832c850c045ab1bd9f69b5aeb', borrador: true, exigeFirmarOtraVez: false, variables: ['fraccionamiento', 'caseta_visitas'] },
    { version: '2026-12-28', sha256: 'effc1dac8d7641d6980d7577d79965baf7a4160431a43d96685f53448ea148d6', borrador: true, exigeFirmarOtraVez: false, variables: ['fraccionamiento'] },
    { version: '2026-12-28-2', sha256: '606260aec315e1388511569a5ab3e6e5bd12733b3100ee306923d650220e1929', borrador: false, exigeFirmarOtraVez: true, variables: ['fraccionamiento'] },
  ],
};

const USO = /\{\{\s*([^{}]*?)\s*\}\}/g;

/** Lo que está mal en un texto respecto a su renglón; vacío si nada. `anterior`: ya hay una versión más nueva, así que puede llevar las retiradas. */
export function revisarVariables(texto: string, declaradas: VersionTexto['variables'], anterior = false): string[] {
  const existen: VersionTexto['variables'] = anterior ? [...VARIABLES, ...VARIABLES_RETIRADAS] : VARIABLES;
  const usadas = new Set([...texto.matchAll(USO)].map((m) => m[1]));
  return [
    ...[...usadas].filter((v) => !(existen as readonly string[]).includes(v)).map((v) => `usa {{${v}}}, que no existe`),
    ...existen.filter((v) => usadas.has(v) && !declaradas.includes(v)).map((v) => `usa {{${v}}} sin declararla`),
    ...declaradas.filter((v) => !usadas.has(v)).map((v) => `declara {{${v}}} y no la usa`),
    ...(/\{\{|\}\}/.test(texto.replace(USO, '')) ? ['tiene llaves sin cerrar'] : []),
  ];
}

/** Los campos de la configuración que el texto usa y la privada no tiene. */
export const faltanDatos = (variables: VersionTexto['variables'], d: DatosPrivada): (keyof DatosPrivada)[] => VARIABLES.filter((v) => variables.includes(v) && !d[CAMPO[v]]?.trim()).map((v) => CAMPO[v]);

/** El texto con los datos de la privada; antes se comprueba `faltanDatos`. */
export const resolverTexto = (texto: string, d: DatosPrivada): string => texto.replace(USO, (_, v: Variable) => d[CAMPO[v]] as string);

/** Solo los datos que el texto usa: lo que se guarda en la evidencia. */
export const datosUsados = (variables: VersionTexto['variables'], d: DatosPrivada): Partial<DatosPrivada> => Object.fromEntries(VARIABLES.filter((v) => variables.includes(v)).map((v) => [CAMPO[v], d[CAMPO[v]]]));

type Orden = readonly Pick<VersionTexto, 'version' | 'exigeFirmarOtraVez'>[];

/** ¿Esta versión todavía vale? Mientras ninguna posterior exija firmar otra vez. Una que ya no está en la lista no vale. */
export function sigueValiendo(version: string, versiones: Orden): boolean {
  const i = versiones.findIndex((v) => v.version === version);
  return i >= 0 && !versiones.slice(i + 1).some((v) => v.exigeFirmarOtraVez);
}
export const estaFirmado = (firmadas: readonly string[], versiones: Orden): boolean => firmadas.some((v) => sigueValiendo(v, versiones));
