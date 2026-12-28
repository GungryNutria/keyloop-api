import { Inject, Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { In } from 'typeorm';
import type { Config } from '../../comun/config';
import { ErrorApi } from '../../comun/error-api';
import { hoyEnZona } from '../../comun/hoy';
import {
  avisoOtraPersona, type CampoConDetalle, CAMPOS_IMPORTADOS, camposQueCambian, type DatoConservado, domicilio, esOtroNombre, type OtroDato, valoresFinales, type ValoresTitular,
} from '../../core/cambios-titular';
import { celularVisible, esTelefonoProvisional, exigeTelefono, normalizarCelular, normalizarCorreo, TELEFONO_PROVISIONAL } from '../../core/contacto';
import { coincideEstatusExcel, estadoCobranza, estadoParaTotales, suspension } from '../../core/estado-cobranza';
import { CONSERVAR, MotivoOmision, PlanHistorial, planearHistorial, rangoHistorial, validarHistorial } from '../../core/historial-pagos';
import { compararMeses, Mes, normalizarMes, sumarMeses } from '../../core/meses';
import { esMismoTitular, podriaSerLaMisma } from '../../core/mismo-titular';
import { sinCobroDeTipo } from '../../core/precios';
import { estadoAdminDesdeEstatus, motivoDesdeEstatus } from '../../core/precalculo-inovaccess';
import type { TipoTitular } from '../../core/tipos';
import { claveUnidad, normalizarEdificio, normalizarInterior, normalizarTexto } from '../../core/unidad';
import { ContextoSolicitud } from '../../db/contexto-solicitud';
import { CONFIG } from '../../db/db.module';
import { Calle, Importacion, Privada, Tag, Titular, Unidad, Vehiculo } from '../../db/entidades';
import { type MotivoBloqueo, TEXTO_MOTIVO } from '../../core/inventario';
import { bloquearNumeros, candadoInventario, registrarImportados, type SituacionNumero, situacionDe, soltarParaMover } from '../../db/inventario';
import { BitacoraService } from '../bitacora/bitacora.service';
import { TarifasService } from '../catalogos/catalogos.service';
import { contextoEstado } from '../titulares/estado-tags';
import { bloquearUnidades, inicializarCasas, modalidadBloqueada } from '../unidades/casa';
import { datosQueConservan } from './conserva';
import { arranquePrivada, ticketsEnArranque } from './historial-pagos';
import { enTramite, movidosAntes, noReactivables, type SinVuelta, textoNoReactivable, textoTramite } from './mover-tags';
import { ESTATUS_CONOCIDOS, FilaLeida, Hoja, leerArchivo } from './plantilla';

const LOTE = 1000;
const DEVUELTO = 'Ya se devolvió en Inventario: se conserva así.';
const CANCELADO = 'Se canceló después de la vista previa.';
const CAMBIO = 'Cambió después de la vista previa: vuelve a subir el archivo.';
/** Tope de números de TAG inexistentes en la respuesta (AC-14: respuestas acotadas). */
const TOPE_INEXISTENTES = 100;
/** Tope de cada lista de la spec 047; el total va aparte. */
const TOPE_MOVIDOS = 500;
const TIPOS: string[] = ['residente', 'proveedor', 'escolar', 'visita_programada', 'personal_especial'] satisfies TipoTitular[];
const NIVELES = ['kinder', 'primaria', 'secundaria'];
const PUESTOS = ['padre de familia', 'docente'];

const placasNorm = (p: string): string => p.toLowerCase().replace(/[^a-z0-9]/g, '');
const vacio = (x: string | null | undefined): string | null => (x === undefined || x === null || x.trim() === '' ? null : x.trim());
/** El TAG que se actualiza tiene al menos un renglón en un ticket vigente (dentro del `ON CONFLICT` de `tags`). */
const CON_COBROS = "EXISTS (SELECT 1 FROM ticket_renglones r JOIN tickets t ON t.id = r.ticket_id WHERE r.tag_id = tags.id AND t.estado = 'vigente')";
const SI = new Set(['si', 'sí', 'true', '1', 'con factura', 'con']);

/** Cómo guarda la confirmación cada campo de una persona que ya existe (`CAMPOS_IMPORTADOS`), en el `ON CONFLICT` de `titulares`. */
const ASIGNAR: Record<(typeof CAMPOS_IMPORTADOS)[number]['guarda'], (columna: string) => string[]> = {
  siempre: (c) => [`${c} = EXCLUDED.${c}`],
  siViene: (c) => [`${c} = COALESCE(EXCLUDED.${c}, titulares.${c})`],
  celular: (c) => [`${c} = COALESCE(NULLIF(EXCLUDED.${c}, '${TELEFONO_PROVISIONAL}'), titulares.${c}, CASE WHEN titulares.tipo IN ('residente', 'proveedor', 'escolar') THEN '${TELEFONO_PROVISIONAL}' END)`],
  clave: () => [], // es la llave del conflicto; a quien se reconoció por el TAG se le escribe antes
};

type Accion = 'nueva' | 'actualizada' | 'sinCambios';
type AccionTag = Accion | 'conservado';

export interface ErrorFila {
  hoja: Hoja;
  fila: number;
  columna: string;
  motivo: string;
}

interface PlanCalle { nombre: string; nombreNorm: string; claveCorta: string; accion: Accion }
interface PlanUnidad { clave: string; calleNorm: string; edificio: string | null; interior: string; busqueda: string }
interface PlanTitular {
  claveExterna: string;
  /** Titular de Keyloop al que corresponde la fila (por clave, por ancla de TAG o por nombre), o nulo si es nuevo (REQ-128). */
  existenteId: string | null;
  tipo: string; nombre: string; celular: string | null; correo: string | null; unidadClave: string | null; tenencia: string | null;
  razonSocial: string | null; conFactura: boolean; escuela: string | null; puesto: string | null; alumno: string | null; nivel: string | null;
  dependenciaMotivo: string | null; comentarios: string | null; busqueda: string; accion: Accion;
}
/** Lo del archivo; `existenteId` es el vehículo de Keyloop con el que se emparejó (se completa, no se duplica). */
interface PlanVehiculo { titular: string; marcaModelo: string | null; placas: string | null; existenteId: string | null; accion: Accion }
/**
 * `estadoAdmin` `sacado` solo llega en planes de vista previa anteriores a la spec 017; al confirmar se escribe como `cancelado`
 * con motivo `sacado` (`adminDe`). `motivoEstado` (D-7): `sacado` con SACAR; nulo en lo demás (ausente en planes anteriores).
 */
interface PlanTag {
  numero: string; titular: string; placas: string | null; marcaModelo: string | null; pagadoHasta: string | null; estatus: string | null;
  estadoAdmin: 'activo' | 'cancelado' | 'sacado'; motivoEstado?: 'sacado' | null; accion: AccionTag;
  /** Lo único que cambia es que deja de cobrarse: si al confirmar ya no aplica (otra tarifa, un cobro), cuenta como sin cambios. */
  soloSinCobro?: boolean;
  /** Spec 041: ya estaba devuelto en la vista previa, que lo avisó. Ausente en los planes de antes. */
  yaDevuelto?: boolean;
  /** Estaba cancelado en la vista previa, que avisó que vuelve a servir (spec 046). Ausente también en los planes de antes: ante la duda, no se reactiva. */
  reactiva?: boolean;
  /** Spec 047: hoy es de otra persona. Cómo estaba esa asignación en la vista previa: si al confirmar es otra o cambió, no se mueve. */
  mueve?: { tagId: string; pagadoHasta: Mes | null; cancelado: boolean };
}
/** Estado administrativo y motivo que escribe la confirmación (spec 017, D-7). */
const adminDe = (t: PlanTag): { estadoAdmin: 'activo' | 'cancelado'; motivoEstado: 'sacado' | null } =>
  t.estadoAdmin === 'sacado' ? { estadoAdmin: 'cancelado', motivoEstado: 'sacado' } : { estadoAdmin: t.estadoAdmin, motivoEstado: t.motivoEstado ?? null };
/**
 * `historial`: plan compacto de la hoja Historial (spec 015, D-8); ausente en las importaciones anteriores a la 015. `mueveTags`: hecho con las reglas de
 * la 047; sin él, una fila de otra persona le cambiaría el nombre a quien tiene el TAG y no se confirma.
 */
export interface Plan { mueveTags?: true; calles: PlanCalle[]; unidades: PlanUnidad[]; titulares: PlanTitular[]; vehiculos: PlanVehiculo[]; tags: PlanTag[]; historial?: PlanHistorial | null }

/** Agregados de la hoja Historial (spec 015, D-8): por celda TAG × mes, nunca filas; no se suman en `conteos`. */
export interface ResumenHistorial {
  rango: { desde: Mes; hasta: Mes } | null;
  arranque: { mes: Mes; tickets: number } | null;
  hastaGuardado: Mes | null;
  diaInicio: number;
  zonaHoraria: string;
  nuevas: number;
  actualizadas: number;
  aCero: number;
  sinCambios: number;
  /** `tagMovido` (spec 047): solo si hubo. */
  omitidas: Record<MotivoOmision | 'traslape', number> & { tagMovido?: number };
  tagsInexistentes: string[];
  tagsInexistentesTotal: number;
}

/** Lo que escribió la confirmación en el historial (bitácora, AC-10). */
export interface HistorialConfirmado {
  arranque: Mes | null; desde: Mes; hasta: Mes; nuevas: number; actualizadas: number; aCero: number;
  /** Las de la vista previa, con el traslape recalculado al confirmar. */
  omitidas: ResumenHistorial['omitidas'];
  tagsSinAlta: number;
}

export interface Conteos { nuevas: number; actualizadas: number; sinCambios: number; conError: number }
export interface ConteosResumen extends Conteos {
  /** Filas válidas con al menos una advertencia (REQ-127). */
  conAdvertencia: number;
  /** TAGs con cobros en Keyloop que no cambian su pagado hasta ni su estado (REQ-128); también cuentan en `sinCambios`. */
  conservados: number;
}
/** Un TAG del archivo que no se escribió al confirmar porque cambió después de la vista previa (spec 041). */
export interface TagOmitido {
  numero: string;
  motivo: string;
}
/** Lo que se ve antes y después; `casa` es la dirección. */
export type DatosTitular = { nombre: string } & Record<Exclude<CampoConDetalle, 'nombre'>, string | null>;
/** Una persona que ya existe y cambiaría al confirmar (spec 046). `otraPersona`: lleva la advertencia de `avisoOtraPersona`. */
export interface TitularQueCambia {
  titularId: string; fila: number; reconocidoPor: 'clave' | 'tag' | 'nombre'; tag: string | null; tagAjeno: string | null; otraPersona: boolean; enBaja: boolean;
  campos: CampoConDetalle[]; otrosDatos: OtroDato[]; conserva: DatoConservado[]; antes: DatosTitular; despues: DatosTitular;
}
/** Spec 047: un TAG del archivo que pasa de una persona a otra. */
export interface TagQueCambia {
  /** De la hoja Tags. */
  fila: number; numero: string; loTiene: string;
  /** Los que le quedan sirviendo a quien lo tiene hoy, con todo el archivo aplicado. */
  leQuedan: number;
  pasaA: string;
  /** `aparte`: se crea, pero podría ser la misma persona que `parecidaA`. */
  ficha: 'nueva' | 'existente' | 'aparte'; parecidaA: string | null;
  pagadoAntes: Mes | null; pagadoDespues: Mes | null;
}
export type MotivoNoMueve = 'BLOQUEADO' | 'REPUESTO' | 'VENTA_ANULADA' | 'SOLICITUD_PENDIENTE' | 'PAGO_EN_LINEA';
/** Spec 047: una fila de la hoja Tags que no entra por cómo está su TAG hoy. No se repite en `errores`. */
export interface TagQueNoSeMueve {
  fila: number; numero: string;
  /** Quién lo tiene hoy y, si nadie, quién lo tuvo al final. */
  loTiene: string | null; loTuvo: string | null;
  enElArchivo: string; motivo: MotivoNoMueve; bloqueo: MotivoBloqueo | null; repuestoPor: string | null;
}
export interface Resumen {
  conteos: ConteosResumen;
  porHoja: Record<string, Conteos>;
  errores: ErrorFila[];
  /** Datos mal escritos que se importan vacíos, o filas que se omiten, sin bloquear la importación (REQ-127). */
  advertencias: ErrorFila[];
  unidadesNuevas: string[];
  noNormalizadas: { fila: number; direccion: string; motivo: string }[];
  /** Una fila por TAG con lo que tendrá (REQ-101, AC-55). */
  tags: { numero: string; titular: string; pagadoHasta: string | null; estadoKeyloop: string; estatusExcel: string | null; diferencia: boolean; estadoAdmin: string; accion: AccionTag }[];
  diferenciasEstatus: { porTag: number; totales: { excel: Record<string, number>; keyloop: Record<string, number> } };
  /** Titulares agrupados por clave, para que se revise (plan.md §Importación). */
  titularesNuevos: number;
  /** Spec 046: las personas que ya existen y a las que se les cambiarían los datos; ausente en las importaciones anteriores a la 046. */
  titularesQueCambian: { total: number; otraPersona: number; lista: TitularQueCambia[] };
  /** Spec 047; ausentes en las importaciones anteriores a la 047. */
  tagsQueCambianDePersona: { total: number; personasSinTag: number; tagsDelArchivo: number; resaltar: boolean; lista: TagQueCambia[] };
  tagsQueNoSeMueven: { total: number; lista: TagQueNoSeMueve[] };
  /** Solo si el archivo trae la hoja Historial (spec 015). */
  historial?: ResumenHistorial;
}

interface VehiculoLista { marcaModelo: string | null; placas: string | null }

/** El vehículo de una lista al que apunta un TAG: por placas, o por marca entre los que no tienen placas si hay uno solo. */
function elegirVehiculo<T extends VehiculoLista>(lista: T[], placas: string | null, marca: string | null): T | undefined {
  if (placas) return lista.find((v) => v.placas !== null && placasNorm(v.placas) === placasNorm(placas));
  if (!marca) return undefined;
  const candidatos = lista.filter((v) => v.placas === null && normalizarTexto(v.marcaModelo ?? '') === normalizarTexto(marca));
  return candidatos.length === 1 ? candidatos[0] : undefined;
}

/** Importación de calles, titulares, vehículos y TAGs desde la plantilla (REQ-39 a REQ-43, REQ-45, REQ-101, REQ-127, REQ-128). */
@Injectable()
export class ImportacionService {
  /** Solo para pruebas: provoca una falla al guardar el lote indicado (1 = el primero). */
  fallaSimuladaEnLote: number | null = null;

  constructor(
    private readonly contexto: ContextoSolicitud,
    private readonly bitacora: BitacoraService,
    @Inject(CONFIG) private readonly config: Config,
    private readonly tarifas: TarifasService,
  ) {}

  private get m() {
    return this.contexto.manager();
  }
  private get privadaId(): string {
    return this.contexto.sesion().privadaActivaId as string;
  }

  async vistaPrevia(datos: Buffer, nombre: string, hojaCsv?: string): Promise<{ id: string } & Resumen> {
    const s = this.contexto.sesion();
    const filas = await leerArchivo(datos, nombre, hojaCsv);
    const { resumen, plan } = await this.analizar(filas);
    const id = (await this.m.insert(Importacion, ({
      empresaId: s.empresaId as string, privadaId: this.privadaId, archivoNombre: nombre, archivoSha256: createHash('sha256').update(datos).digest('hex'),
      estado: 'vista_previa', conteos: resumen.conteos as unknown as Record<string, unknown>, resultado: { resumen, plan } as unknown as Record<string, unknown>,
      creadaPor: s.usuarioId, creadoPor: s.usuarioId,
    }) as object)).identifiers[0].id as string;
    await this.bitacora.registrar({ entidad: 'importacion', entidadId: id, privadaId: this.privadaId, accion: 'vista_previa', despues: { archivo: nombre, ...resumen.conteos, ...(resumen.historial ? { historial: bitacoraHistorial(resumen.historial) } : {}) } });
    return { id, ...resumen };
  }

  async ver(id: string): Promise<{ id: string; estado: string; archivoNombre: string; creadaEn: string; confirmadaEn: string | null; conteos: ConteosResumen } & Partial<Resumen>> {
    const i = await this.m.findOneBy(Importacion, { id, privadaId: this.privadaId });
    if (!i) throw new ErrorApi(404, 'NO_ENCONTRADO', 'No se encontró lo que buscas.');
    const resumen = (i.resultado as { resumen?: Resumen } | null)?.resumen;
    return { id: i.id, estado: i.estado, archivoNombre: i.archivoNombre, creadaEn: i.creadoEn.toISOString(), confirmadaEn: i.confirmadaEn?.toISOString() ?? null, conteos: i.conteos as unknown as ConteosResumen, ...resumen };
  }

  async listar(): Promise<{ id: string; estado: string; archivoNombre: string; creadaEn: string; creadaPor: string; conteos: ConteosResumen }[]> {
    const filas = await this.m.find(Importacion, { where: { privadaId: this.privadaId }, order: { creadoEn: 'DESC' }, select: { id: true, estado: true, archivoNombre: true, creadoEn: true, creadaPor: true, conteos: true } });
    return filas.map((i) => ({ id: i.id, estado: i.estado, archivoNombre: i.archivoNombre, creadaEn: i.creadoEn.toISOString(), creadaPor: i.creadaPor, conteos: i.conteos as unknown as ConteosResumen }));
  }

  /**
   * Tipos cuyos TAGs quedan sin cobro con la tarifa vigente: la misma regla del alta en caja (`sinCobroDeTipo`). Sin tarifa vigente
   * la importación no se detiene: el personal especial entra con cobro, como si tuviera precio.
   */
  private async tiposSinCobro(): Promise<{ tipos: Set<string>; hayTarifa: boolean }> {
    const tarifa = await this.tarifas.vigente().catch((e: unknown) => {
      if (e instanceof ErrorApi) return null;
      throw e;
    });
    return { tipos: new Set(TIPOS.filter((t) => sinCobroDeTipo(t as TipoTitular, tarifa))), hayTarifa: tarifa !== null };
  }

  // --- análisis (no escribe nada) ---

  private async analizar(filas: FilaLeida[]): Promise<{ resumen: Resumen; plan: Plan }> {
    const p = await this.m.findOneByOrFail(Privada, { id: this.privadaId });
    const hoy = hoyEnZona(p.zonaHoraria, this.config.keyloopHoy);
    const { tipos: tiposSinCobro, hayTarifa } = await this.tiposSinCobro();
    const errores: ErrorFila[] = [];
    const advertencias: ErrorFila[] = [];
    const porHoja: Record<string, Conteos> = {};
    const contar = (hoja: Hoja, c: keyof Conteos) => {
      porHoja[hoja] ??= { nuevas: 0, actualizadas: 0, sinCambios: 0, conError: 0 };
      porHoja[hoja][c]++;
    };
    const falla = (f: FilaLeida, columna: string, motivo: string) => {
      errores.push({ hoja: f.hoja, fila: f.fila, columna, motivo });
      return false;
    };
    const avisa = (f: FilaLeida, columna: string, motivo: string) => {
      advertencias.push({ hoja: f.hoja, fila: f.fila, columna, motivo });
    };
    const cuenta = (f: FilaLeida, a: AccionTag) => contar(f.hoja, a === 'nueva' ? 'nuevas' : a === 'actualizada' ? 'actualizadas' : 'sinCambios');

    const [calles, unidades, titulares, tags, vehiculos, conCobros] = await Promise.all([
      this.m.find(Calle, { where: { privadaId: this.privadaId, estado: 'activa' } }), // las calles en baja no se reutilizan (spec 004, R-1)
      this.m.find(Unidad, { where: { privadaId: this.privadaId } }),
      this.m.find(Titular, { where: { privadaId: this.privadaId } }),
      this.m.find(Tag, { where: { privadaId: this.privadaId, asignacionActual: true } }), // spec 041: un número, su asignación actual
      this.m.find(Vehiculo, { where: { privadaId: this.privadaId }, order: { creadoEn: 'ASC', id: 'ASC' } }),
      this.m.query(
        `SELECT DISTINCT r.tag_id AS id FROM ticket_renglones r JOIN tickets t ON t.id = r.ticket_id
         WHERE t.privada_id = $1 AND t.estado = 'vigente' AND r.tag_id IS NOT NULL`,
        [this.privadaId],
      ) as Promise<{ id: string }[]>,
    ]);
    const callesDb = new Map(calles.map((c) => [c.nombreNorm, c]));
    const unidadesDb = new Map(unidades.map((u) => [u.clave, u]));
    const titularesDb = new Map(titulares.filter((t) => t.claveExterna).map((t) => [t.claveExterna as string, t]));
    const tagsDb = new Map(tags.map((t) => [t.numero, t]));
    // Spec 041: los números que ya no tiene nadie (devueltos o bloqueados), con quien los tuvo al final.
    const numerosTags = [...new Set(filas.filter((f) => f.hoja === 'Tags').map((f) => vacio(f.v.numero)).filter((n): n is string => n !== null && /^\d{8}$/.test(n)))];
    const sueltosDb = new Map((await this.sueltos(numerosTags)).map((t) => [t.numero, t]));
    const bloqueados = new Map((await situacionDe(this.m, this.privadaId, numerosTags)).filter((x) => x.inventario === 'bloqueado').map((x) => [x.numero, x.motivoBloqueo as MotivoBloqueo]));
    const titularPorId = new Map(titulares.map((t) => [t.id, t]));
    const tagsConCobros = new Set(conCobros.map((x) => x.id));
    const vehiculosDeTitular = new Map<string, Vehiculo[]>();
    for (const v of vehiculos) vehiculosDeTitular.set(v.titularId, [...(vehiculosDeTitular.get(v.titularId) ?? []), v]);
    const por = (hoja: Hoja) => filas.filter((f) => f.hoja === hoja);

    const plan: Plan = { mueveTags: true, calles: [], unidades: [], titulares: [], vehiculos: [], tags: [] };

    // Calles
    const callesArchivo = new Map<string, string>(); // nombreNorm -> claveCorta
    const vistasCalle = new Set<string>();
    for (const f of por('Calles')) {
      const nombre = vacio(f.v.nombre);
      const clave = vacio(f.v.clave_corta);
      if (!nombre) { contar(f.hoja, 'conError'); falla(f, 'nombre', 'El nombre es obligatorio.'); continue; }
      if (!clave || !/^[A-Za-z0-9]{1,10}$/.test(clave)) { contar(f.hoja, 'conError'); falla(f, 'clave_corta', 'La clave corta son de 1 a 10 letras o números.'); continue; }
      const norm = normalizarTexto(nombre);
      if (vistasCalle.has(norm)) { contar(f.hoja, 'conError'); falla(f, 'nombre', 'La calle está repetida en el archivo.'); continue; }
      vistasCalle.add(norm);
      const previa = callesDb.get(norm);
      const accion: Accion = !previa ? 'nueva' : previa.claveCorta === clave.toUpperCase() ? 'sinCambios' : 'actualizada';
      cuenta(f, accion);
      callesArchivo.set(norm, clave.toUpperCase());
      plan.calles.push({ nombre, nombreNorm: norm, claveCorta: clave.toUpperCase(), accion });
    }
    const claveDeCalle = (norm: string): string | undefined => callesArchivo.get(norm) ?? callesDb.get(norm)?.claveCorta;

    // Titulares. La identidad (REQ-128): por clave y, si no existe, por el ancla de sus TAGs, si quien los tiene parece la misma persona (spec 047). Si es
    // otra, por su nombre y además su teléfono o su casa; y si no está, entra como nueva. Lo único que cambia de manos es el TAG.
    const porNombre = new Map<string, Titular[]>();
    for (const t of titulares) porNombre.set(normalizarTexto(t.nombre), [...(porNombre.get(normalizarTexto(t.nombre)) ?? []), t]);
    const numerosPorClave = new Map<string, string[]>();
    for (const f of por('Tags')) {
      const clave = vacio(f.v.titular);
      const numero = vacio(f.v.numero);
      if (clave && numero && tagsDb.has(numero)) numerosPorClave.set(clave, [...(numerosPorClave.get(clave) ?? []), numero]);
    }
    /** ¿El archivo le da a otra clave un TAG que hoy es de esta persona? */
    const clavesConSuTag = new Map<string, Set<string>>();
    for (const [clave, numeros] of numerosPorClave) for (const n of numeros) {
      const id = (tagsDb.get(n) as Tag).titularId;
      clavesConSuTag.set(id, (clavesConSuTag.get(id) ?? new Set()).add(clave));
    }
    const pierdeUno = (id: string, clave: string): boolean => [...(clavesConSuTag.get(id) ?? [])].some((c) => c !== clave);
    const noNormalizadas: Resumen['noNormalizadas'] = [];
    const clavesVistas = new Set<string>();
    /** Clave → la ficha que podría ser de la misma persona (spec 047): entra aparte y se avisa con su TAG o, si ninguno cambia, en su fila. */
    const dudas = new Map<string, { f: FilaLeida; parecidaA: string; aviso: string }>();
    const titularesUsados = new Set<string>();
    const queCambian: TitularQueCambia[] = [];
    const conservan = await datosQueConservan(this.m, this.privadaId);
    const unidadPorId = new Map(unidades.map((u) => [u.id, u]));
    const nombreCalle = new Map([...calles.map((c) => [c.nombreNorm, c.nombre] as const), ...plan.calles.map((c) => [c.nombreNorm, c.nombre] as const)]);
    const callePorId = new Map(calles.map((c) => [c.id, c.nombreNorm]));
    /** La dirección de una casa, del sistema o del archivo; sin su calle a la mano, su clave. */
    const direccionDe = (clave: string | null): string | null => {
      if (clave === null) return null;
      const u = unidadesDb.get(clave);
      const nueva = unidadesNuevas.get(clave);
      const calle = nombreCalle.get((u ? callePorId.get(u.calleId) : nueva?.calleNorm) ?? '');
      return calle ? domicilio(calle, (u ?? nueva)?.edificio ?? null, (u ?? nueva)?.interior ?? '') : clave;
    };
    const unidadesNuevas = new Map<string, PlanUnidad>();
    const titularesValidos = new Map<string, { tipo: string; existenteId: string | null; nombre: string }>(); // claveExterna -> tipo y nombre que tendrá y titular de Keyloop
    for (const f of por('Titulares')) {
      const v = f.v;
      const claveExterna = vacio(v.clave_externa) as string;
      const tipo = normalizarTexto(v.tipo);
      const antes = errores.length;
      if (clavesVistas.has(claveExterna)) falla(f, 'clave_externa', 'La clave está repetida en el archivo.');
      clavesVistas.add(claveExterna);
      if (!TIPOS.includes(tipo)) falla(f, 'tipo', `El tipo debe ser ${TIPOS.join(', ')}.`);
      if (!vacio(v.nombre)) falla(f, 'nombre', 'El nombre es obligatorio.');
      // Opcionales: vacíos se importan vacíos; un celular o correo mal escritos entran vacíos con advertencia (REQ-127).
      // Residente, proveedor y escolar exigen teléfono (003/REQ-15): sin uno real entran con el provisional y una advertencia.
      const exige = exigeTelefono(tipo);
      let celular: string | null = null;
      let malCelular: string | null = null;
      if (vacio(v.celular)) {
        celular = normalizarCelular(v.celular);
        // El provisional no se repite en la advertencia: la respuesta nunca debe llevar 0000000000 (003/REQ-13).
        if (celular !== null && esTelefonoProvisional(celular)) {
          celular = null;
          malCelular = 'el provisional no se captura';
        } else if (celular === null) malCelular = `${v.celular.trim()} no tiene 10 dígitos`;
      }
      if (malCelular !== null && !exige) avisa(f, 'celular', `El celular: ${malCelular}; se importa vacío.`);
      let correo: string | null = null;
      if (vacio(v.correo)) {
        correo = normalizarCorreo(v.correo);
        if (correo === null) avisa(f, 'correo', `El correo ${v.correo.trim()} no tiene un formato válido: se importa vacío.`);
      }
      const tenenciaTexto = normalizarTexto(v.tenencia);
      if (tipo === 'residente' && tenenciaTexto !== '' && !['propietario', 'inquilino'].includes(tenenciaTexto)) falla(f, 'tenencia', 'La tenencia es propietario o inquilino.');
      if (vacio(v.nivel) && !NIVELES.includes(normalizarTexto(v.nivel))) falla(f, 'nivel', 'El nivel es kinder, primaria o secundaria.');
      if (vacio(v.puesto) && !PUESTOS.includes(normalizarTexto(v.puesto))) falla(f, 'puesto', 'El puesto es padre de familia o docente.');
      // Unidad: la dirección se normaliza y se relaciona con el catálogo de calles (REQ-111).
      let unidadClave: string | null = null;
      const direccion = [v.calle, v.edificio, v.interior].filter((x) => vacio(x)).join(' / ');
      // Solo el residente exige su domicilio (REQ-52, REQ-112). En los demás tipos la unidad es opcional: sin calle e interior se importa sin domicilio.
      const domicilioCompleto = vacio(v.calle) && normalizarInterior(v.interior ?? '') !== '';
      if (tipo !== 'residente' && !domicilioCompleto && (vacio(v.calle) || vacio(v.interior))) {
        avisa(f, vacio(v.calle) ? 'interior' : 'calle', "Sin calle y depto o casa completos: se importa sin domicilio.");
      }
      if (tipo === 'residente' || domicilioCompleto) {
        const claveCalle = vacio(v.calle) ? claveDeCalle(normalizarTexto(v.calle)) : undefined;
        if (!vacio(v.calle)) {
          noNormalizadas.push({ fila: f.fila, direccion, motivo: 'Falta la calle.' });
          falla(f, 'calle', 'Un residente necesita su calle.');
        } else if (!claveCalle) {
          noNormalizadas.push({ fila: f.fila, direccion, motivo: 'La calle no está en el catálogo.' });
          falla(f, 'calle', 'La calle no está en el catálogo.');
        } else if (normalizarInterior(v.interior ?? '') === '') {
          noNormalizadas.push({ fila: f.fila, direccion, motivo: 'Falta el depto o casa.' });
          falla(f, 'interior', 'El depto o casa es obligatorio.');
        } else {
          const edificioNorm = normalizarEdificio(v.edificio ?? '');
          const interiorNorm = normalizarInterior(v.interior);
          unidadClave = claveUnidad(claveCalle, edificioNorm, interiorNorm);
          if (!unidadesDb.has(unidadClave) && !unidadesNuevas.has(unidadClave)) {
            unidadesNuevas.set(unidadClave, { clave: unidadClave, calleNorm: normalizarTexto(v.calle), edificio: vacio(v.edificio), interior: v.interior.trim(), busqueda: normalizarTexto(`${v.calle} ${edificioNorm} ${interiorNorm}`) });
          }
        }
      }
      // Identidad: clave, y si no existe en Keyloop, quien tiene sus TAGs (si parece la misma persona) o su propia ficha.
      let previo = titularesDb.get(claveExterna);
      let porTag: string | null = null; // el TAG por el que se le reconoció
      if (!previo && errores.length === antes) {
        const numeros = numerosPorClave.get(claveExterna) ?? [];
        const duenos = [...new Set(numeros.map((n) => (tagsDb.get(n) as Tag).titularId))].map((id) => titularPorId.get(id) as Titular);
        const persona = { nombre: v.nombre, tipo, celular };
        const de = (t: Titular) => ({ nombre: t.nombre, tipo: t.tipo, celular: celularVisible(t.celular) });
        const mismos = duenos.filter((t) => esMismoTitular(persona, de(t)));
        if (mismos.length > 1) falla(f, 'clave_externa', 'Sus TAGs están en varios titulares del sistema: revisa la agrupación.');
        else if (mismos.length === 1) {
          previo = mismos[0];
          porTag = numeros.find((n) => (tagsDb.get(n) as Tag).titularId === mismos[0].id) as string;
        } else {
          // Si trae el TAG de alguien, o si a ella le quitan el suyo en este archivo y recibe uno nuevo: no se le hace otra ficha.
          const tocayos = porNombre.get(normalizarTexto(v.nombre)) ?? [];
          const mismaCasa = (t: Titular) => unidadClave !== null && t.unidadId !== null && unidadPorId.get(t.unidadId)?.clave === unidadClave;
          const suyas = tocayos.filter((t) => t.estado === 'activo' && t.tipo === tipo && !titularesUsados.has(t.id) && (duenos.length > 0 || pierdeUno(t.id, claveExterna)) && ((celular !== null && celularVisible(t.celular) === celular) || mismaCasa(t)));
          const parecido = duenos.find((t) => podriaSerLaMisma(persona, de(t)));
          if (suyas.length === 1) previo = suyas[0];
          else if (duenos.length > 0 && tocayos.length > 0) dudas.set(claveExterna, { f, parecidaA: tocayos[0].nombre, aviso: `Ya hay otra ficha a nombre de ${tocayos[0].nombre}: esta entra aparte. Si es la misma persona, corrige su tipo, teléfono o casa en el archivo y vuelve a subirlo.` });
          else if (parecido) dudas.set(claveExterna, { f, parecidaA: parecido.nombre, aviso: `${v.nombre.trim()} entra en su propia ficha, aparte de ${parecido.nombre}. Si es la misma persona, corrige el nombre en su ficha y vuelve a subir el archivo.` });
        }
      }
      if (previo && errores.length === antes && titularesUsados.has(previo.id)) falla(f, 'clave_externa', `Otra fila del archivo ya corresponde a ${previo.nombre}, que ya está en el sistema.`);
      const unidadPrevia = previo?.unidadId ? unidadPorId.get(previo.unidadId)?.clave ?? null : null;
      const enBaja = previo?.estado === 'baja';
      const conserva = (previo && conservan.get(previo.id)) ?? [];
      const tagAjeno = previo && !porTag ? (numerosPorClave.get(claveExterna) ?? []).find((n) => (tagsDb.get(n) as Tag).titularId !== previo?.id) ?? null : null;
      // Spec 046: solo avisa y la fila se importa.
      const aviso = previo && errores.length === antes
        ? avisoOtraPersona({
          actual: previo.nombre, enBaja, nuevo: v.nombre.trim(), casaNueva: unidadClave !== null && unidadClave !== unidadPrevia ? direccionDe(unidadClave) : null, clave: claveExterna, tag: porTag,
          tagAjeno: tagAjeno ? { numero: tagAjeno, dueno: titularPorId.get((tagsDb.get(tagAjeno) as Tag).titularId)?.nombre ?? 'otra persona' } : null, conserva,
        })
        : null;
      if (aviso) avisa(f, 'nombre', aviso);
      if (errores.length > antes) { contar(f.hoja, 'conError'); continue; }
      if (previo) titularesUsados.add(previo.id);
      // El tipo de un titular que ya existe no cambia al importar: la conversión (spec 005) lleva motivo y se hace en su ficha.
      if (previo && previo.tipo !== tipo) avisa(f, 'tipo', `El archivo dice ${tipo} y en el sistema es ${previo.tipo}: importar no cambia su tipo ni si sus TAGs se cobran. Si el archivo es correcto, cambia el tipo en su ficha.`);
      if (exige && celular === null) {
        const yaTiene = celularVisible(previo?.celular) !== null;
        if (!yaTiene) avisa(f, 'celular', `Teléfono: ${malCelular ?? 'vacío'}. Se importa con teléfono provisional.`);
        else if (malCelular !== null) avisa(f, 'celular', `Teléfono: ${malCelular}. Se conserva el que ya tiene.`);
      }

      // Sin borrar (REQ-128): cada columna toma el valor del archivo solo si viene lleno; si no, conserva el de Keyloop.
      const archivo: ValoresTitular = {
        nombre: v.nombre.trim(), claveExterna, celular, correo, casa: unidadClave, tenencia: tipo === 'residente' ? vacio(tenenciaTexto) : null, razonSocial: vacio(v.razon_social),
        conFactura: vacio(v.con_factura) ? SI.has(normalizarTexto(v.con_factura)) : null, escuela: vacio(v.escuela), puesto: vacio(v.puesto) ? normalizarTexto(v.puesto) : null, alumno: vacio(v.alumno),
        nivel: vacio(v.nivel) ? normalizarTexto(v.nivel) : null, dependenciaMotivo: vacio(v.dependencia_motivo), comentarios: vacio(v.comentarios),
      };
      const actual: ValoresTitular = {
        nombre: previo?.nombre ?? null, claveExterna: previo?.claveExterna ?? null, celular: celularVisible(previo?.celular), correo: previo?.correo ?? null, casa: unidadPrevia, tenencia: previo?.tenencia ?? null,
        razonSocial: previo?.razonSocial ?? null, conFactura: previo?.conFactura ?? false, escuela: previo?.escuela ?? null, puesto: previo?.puesto ?? null, alumno: previo?.alumno ?? null, nivel: previo?.nivel ?? null,
        dependenciaMotivo: previo?.dependenciaMotivo ?? null, comentarios: previo?.comentarios ?? null,
      };
      const final = valoresFinales(archivo, actual);
      const { casa, ...delArchivo } = archivo;
      const fila = {
        ...delArchivo, unidadClave: casa, conFactura: final.conFactura, existenteId: previo?.id ?? null, tipo, busqueda: normalizarTexto(`${final.nombre} ${final.razonSocial ?? ''} ${final.alumno ?? ''} ${final.celular ?? ''}`), accion: 'nueva',
      } as PlanTitular;
      if (previo) {
        const { campos, otrosDatos } = camposQueCambian(actual, final);
        const cambia = campos.length + otrosDatos.length > 0;
        fila.accion = cambia ? 'actualizada' : 'sinCambios';
        const ver = (x: ValoresTitular) =>
          Object.fromEntries(CAMPOS_IMPORTADOS.filter((c) => c.detalle).map(({ campo }) => [campo, campo === 'casa' ? direccionDe(x.casa as string | null) : x[campo]])) as DatosTitular;
        if (cambia) queCambian.push({ titularId: previo.id, fila: f.fila, reconocidoPor: porTag ? 'tag' : titularesDb.has(claveExterna) ? 'clave' : 'nombre', tag: porTag, tagAjeno, otraPersona: aviso !== null && porTag === null, enBaja, campos, otrosDatos, conserva, antes: ver(actual), despues: ver(final) });
      }
      cuenta(f, fila.accion);
      titularesValidos.set(claveExterna, { tipo: previo?.tipo ?? tipo, existenteId: previo?.id ?? null, nombre: v.nombre.trim() });
      plan.titulares.push(fila);
    }
    plan.unidades = [...unidadesNuevas.values()];
    const existeTitular = (clave: string): boolean => titularesValidos.has(clave) || titularesDb.has(clave);
    const tipoTitular = (clave: string): string => titularesValidos.get(clave)?.tipo ?? titularesDb.get(clave)?.tipo ?? 'residente';
    /** El titular de Keyloop de una clave del archivo (nulo si es nuevo). */
    const idDeClave = (clave: string): string | null => (titularesValidos.has(clave) ? titularesValidos.get(clave)?.existenteId ?? null : titularesDb.get(clave)?.id ?? null);

    // Vehículos: primero se validan, después se emparejan por titular (placas y, si no hay, titular, marca y orden; REQ-128).
    const vistos = new Set<string>();
    const entradas = new Map<string, { f: FilaLeida; marca: string | null; placas: string | null }[]>();
    for (const f of por('Vehiculos')) {
      const titular = vacio(f.v.titular) as string;
      if (!existeTitular(titular)) { contar(f.hoja, 'conError'); falla(f, 'titular', 'El titular no está en el archivo ni en el sistema.'); continue; }
      const marca = vacio(f.v.marca_modelo);
      const placas = vacio(f.v.placas);
      if (!marca && !placas) { avisa(f, 'marca_modelo', 'El vehículo no trae marca ni placas: no se importa.'); continue; }
      if (placas) {
        const k = `${titular}|${placasNorm(placas)}`;
        if (vistos.has(k)) { contar(f.hoja, 'conError'); falla(f, 'placas', 'El vehículo está repetido en el archivo.'); continue; }
        vistos.add(k);
      }
      entradas.set(titular, [...(entradas.get(titular) ?? []), { f, marca, placas }]);
    }
    const finales = new Map<string, (VehiculoLista & { id: string | null })[]>(); // los vehículos que tendrá cada titular del archivo
    for (const [titular, lista] of entradas) {
      const libres = [...(vehiculosDeTitular.get(idDeClave(titular) ?? '') ?? [])];
      const pares = new Map<(typeof lista)[number], Vehiculo>();
      const tomar = (e: (typeof lista)[number], v: Vehiculo) => { pares.set(e, v); libres.splice(libres.indexOf(v), 1); };
      for (const e of lista.filter((x) => x.placas)) {
        const v = libres.find((x) => x.placasNorm !== null && x.placasNorm === placasNorm(e.placas as string));
        if (v) tomar(e, v);
      }
      for (const e of lista.filter((x) => !pares.has(x))) {
        // Con placas solo completa un vehículo sin placas; sin placas se reconoce por su marca.
        const v = libres.find((x) => normalizarTexto(x.marcaModelo ?? '') === normalizarTexto(e.marca ?? '') && (e.placas ? x.placas === null : true));
        if (v) tomar(e, v);
      }
      const resultado: (VehiculoLista & { id: string | null })[] = [];
      for (const e of lista) {
        const v = pares.get(e);
        const accion: Accion = !v ? 'nueva' : (e.marca ?? v.marcaModelo) === v.marcaModelo && (e.placas ?? v.placas) === v.placas ? 'sinCambios' : 'actualizada';
        cuenta(e.f, accion);
        plan.vehiculos.push({ titular, marcaModelo: e.marca, placas: e.placas, existenteId: v?.id ?? null, accion });
        resultado.push({ id: v?.id ?? null, marcaModelo: e.marca ?? v?.marcaModelo ?? null, placas: e.placas ?? v?.placas ?? null });
      }
      finales.set(titular, [...resultado, ...libres.map((v) => ({ id: v.id, marcaModelo: v.marcaModelo, placas: v.placas }))]);
    }
    const vehiculosFinales = (titular: string): (VehiculoLista & { id: string | null })[] =>
      finales.get(titular) ?? (vehiculosDeTitular.get(idDeClave(titular) ?? '') ?? []).map((v) => ({ id: v.id, marcaModelo: v.marcaModelo, placas: v.placas }));

    // TAGs. De los que ya existen, los que no se pueden reactivar y los que se moverían pero tienen un trámite (spec 047), en una consulta para todos.
    const nombreDe = (clave: string): string => titularesValidos.get(clave)?.nombre ?? titularesDb.get(clave)?.nombre ?? 'otra persona';
    const deOtro: string[] = [];
    const cancelados: string[] = [];
    for (const f of por('Tags')) {
      const g = tagsDb.get(vacio(f.v.numero) ?? '');
      const clave = vacio(f.v.titular);
      if (!g || !clave || !existeTitular(clave)) continue;
      if (idDeClave(clave) !== g.titularId) deOtro.push(g.id);
      if (g.estadoAdmin === 'cancelado') cancelados.push(g.id);
    }
    const tramites = await enTramite(this.m, this.privadaId, deOtro);
    const sinVuelta = await noReactivables(this.m, this.privadaId, cancelados);
    const numerosVistos = new Set<string>();
    const resumenTags: Resumen['tags'] = [];
    const totalesExcel: Record<string, number> = {};
    const totalesKeyloop: Record<string, number> = {};
    const especialesConCobro: FilaLeida[] = [];
    // Con todo el archivo aplicado: de quién es cada número que sirve. Alguien nuevo va por su clave.
    const deQuien = new Map(tags.filter((t) => t.estadoAdmin !== 'cancelado').map((t) => [t.numero, t.titularId]));
    const cambian: (Omit<TagQueCambia, 'leQuedan'> & { titularId: string })[] = [];
    const noSeMueven: TagQueNoSeMueve[] = [];
    for (const f of por('Tags')) {
      const numero = vacio(f.v.numero) as string;
      const titular = vacio(f.v.titular) as string;
      const antes = errores.length;
      if (!/^\d{8}$/.test(numero)) falla(f, 'numero', 'El TAG debe tener exactamente 8 dígitos.');
      else if (numerosVistos.has(numero)) falla(f, 'numero', 'El TAG está repetido en el archivo.');
      numerosVistos.add(numero);
      if (!existeTitular(titular)) falla(f, 'titular', 'El titular no está en el archivo ni en el sistema.');
      let pagadoHasta: string | null = null;
      if (vacio(f.v.pagado_hasta)) {
        const crudo = f.v.pagado_hasta.trim();
        if (/^\d{4}-(0[1-9]|1[0-2])(-\d{2})?$/.test(crudo)) pagadoHasta = normalizarMes(crudo);
        else falla(f, 'pagado_hasta', 'El pagado hasta debe ser AAAA-MM.');
      }
      const estatus = vacio(f.v.estatus)?.toUpperCase() ?? null;
      if (estatus && !ESTATUS_CONOCIDOS.includes(estatus)) falla(f, 'estatus', `El estatus debe ser ${ESTATUS_CONOCIDOS.join(', ')}.`);
      // Spec 041: un número bloqueado no se entrega, tampoco por importación: primero se quita el bloqueo.
      const bloqueo = bloqueados.get(numero) ?? null;
      // Un TAG de esta misma persona que ya se devolvió no se le vuelve a dar por reimportar: se conserva. Con otra persona, manda el archivo.
      const suelto = existeTitular(titular) && sueltosDb.get(numero)?.titularId === idDeClave(titular) ? sueltosDb.get(numero) : undefined;
      const previo = tagsDb.get(numero) ?? suelto;
      // Spec 047: si es de otra persona se mueve solo el TAG. Para quien lo recibe es nuevo: lo pagado, la suspensión y los cobros se quedan con quien lo tenía.
      const mueve = previo && existeTitular(titular) && idDeClave(titular) !== previo.titularId ? previo : undefined;
      const propio = mueve ? undefined : previo;
      const nombreTitular = (id: string | undefined): string | null => (id ? titularPorId.get(id)?.nombre ?? 'otra persona' : null);
      const dueno = nombreTitular(tagsDb.get(numero)?.titularId);
      const placas = vacio(f.v.placas);
      const marca = vacio(f.v.marca_modelo);
      const vehiculosDelTitular = existeTitular(titular) ? vehiculosFinales(titular) : [];
      if (placas && errores.length === antes && !elegirVehiculo(vehiculosDelTitular, placas, null)) {
        falla(f, 'placas', 'Las placas no corresponden a un vehículo del titular.');
      }
      // Lo que impide usar ese TAG hoy. Si es lo único malo de la fila va en su lista (spec 047); con otros errores, va con ellos y no en las dos.
      const vuelta = previo ? sinVuelta.get(previo.id) : undefined;
      const tramite = mueve ? tramites.get(mueve.id) : undefined;
      const activaria = !tagsConCobros.has(previo?.id ?? '') && (estatus ? estadoAdminDesdeEstatus(estatus) : 'cancelado') === 'activo';
      let impide: { motivo: MotivoNoMueve; texto: string } | null = null;
      if (bloqueo) impide = { motivo: 'BLOQUEADO', texto: `Está bloqueado (${TEXTO_MOTIVO[bloqueo]}). Quita el bloqueo en Inventario.` };
      else if (vuelta && (mueve || activaria)) impide = { motivo: vuelta.porque === 'ANULADO' ? 'VENTA_ANULADA' : 'REPUESTO', texto: textoNoReactivable(numero, vuelta.porque) };
      else if (tramite) impide = { motivo: tramite === 'pago' ? 'PAGO_EN_LINEA' : 'SOLICITUD_PENDIENTE', texto: textoTramite(numero, dueno as string, tramite) };
      if (impide && errores.length > antes) falla(f, 'numero', impide.texto);
      else if (impide) {
        noSeMueven.push({
          fila: f.fila, numero, loTiene: dueno, loTuvo: dueno ? null : nombreTitular(sueltosDb.get(numero)?.titularId), enElArchivo: nombreDe(titular), motivo: impide.motivo, bloqueo,
          repuestoPor: impide.motivo === 'REPUESTO' ? vuelta?.repuestoPor ?? null : null,
        });
      }
      if (impide || errores.length > antes) { contar(f.hoja, 'conError'); continue; }
      const vehiculoLiga = elegirVehiculo(vehiculosDelTitular, placas, marca) !== undefined;
      if (!placas && marca && !vehiculoLiga) avisa(f, 'marca_modelo', `La marca ${marca} no identifica un solo vehículo sin placas del titular: el TAG se importa sin vehículo.`);

      const estadoAdminArchivo = estatus ? estadoAdminDesdeEstatus(estatus) : (propio?.estadoAdmin as 'activo' | 'cancelado' | undefined) ?? 'activo';
      const previoPagado = propio?.pagadoHasta?.slice(0, 7) ?? null;
      const cambiaCobro = propio !== undefined && (previoPagado !== pagadoHasta || propio.estadoAdmin !== estadoAdminArchivo);
      const conCobros = propio !== undefined && tagsConCobros.has(propio.id);
      // Un TAG existente solo puede pasar a sin cobro (mismas condiciones que `marcarSinCobro`); nunca vuelve a cobrarse por importar.
      const tipoSinCobro = tiposSinCobro.has(tipoTitular(titular));
      const pasaASinCobro = propio !== undefined && !propio.sinCobro && tipoSinCobro && !conCobros && estadoAdminArchivo !== 'cancelado';
      const otrosCambios = propio !== undefined && ((propio.estatusExcel ?? null) !== estatus || (propio.vehiculoId === null && vehiculoLiga));
      let accion: AccionTag;
      if (!previo) accion = 'nueva';
      else if (mueve) accion = 'actualizada';
      else if (suelto) accion = 'conservado';
      else if (cambiaCobro && conCobros) accion = 'conservado'; // tiene cobros en Keyloop: manda Keyloop (P-OPC-7)
      else accion = !cambiaCobro && !pasaASinCobro && !otrosCambios ? 'sinCambios' : 'actualizada';
      if (suelto) avisa(f, 'numero', `El TAG ${numero} ya se devolvió en Inventario: se conserva así.`);
      if (accion === 'nueva' && sueltosDb.has(numero)) {
        avisa(f, 'numero', `El TAG ${numero} lo tuvo ${titularPorId.get((sueltosDb.get(numero) as Tag).titularId)?.nombre ?? 'otra persona'} y se devolvió: al importarlo queda asignado a esta persona.`);
      }
      const conservado = accion === 'conservado';
      const estadoAdmin = conservado ? (propio?.estadoAdmin as 'activo' | 'cancelado') : estadoAdminArchivo;
      const pagadoAntes = mueve?.pagadoHasta ? normalizarMes(mueve.pagadoHasta) : null;
      if (mueve) {
        const duda = dudas.get(titular);
        cambian.push({
          fila: f.fila, numero, titularId: mueve.titularId, loTiene: dueno as string, pasaA: nombreDe(titular), ficha: idDeClave(titular) !== null ? 'existente' : duda ? 'aparte' : 'nueva',
          parecidaA: duda?.parecidaA ?? null, pagadoAntes, pagadoDespues: pagadoHasta,
        });
      }
      if (estadoAdmin === 'cancelado') deQuien.delete(numero);
      else deQuien.set(numero, idDeClave(titular) ?? `clave ${titular}`);
      // Spec 046: un TAG cancelado puede estar perdido o ser robado. Solo avisa: el archivo sigue mandando.
      if (previo?.estadoAdmin === 'cancelado' && estadoAdmin === 'activo') {
        avisa(f, 'estatus', `El TAG ${numero} de ${titularPorId.get(previo.titularId)?.nombre ?? 'otro titular'} está cancelado${previo.motivoEstado ? ` (${previo.motivoEstado})` : ''}. Al importar, vuelve a servir.`);
      }
      const pagadoFinal = conservado ? previoPagado : pagadoHasta;
      cuenta(f, accion);
      plan.tags.push({ numero, titular, placas, marcaModelo: marca, pagadoHasta, estatus, estadoAdmin: estadoAdminArchivo, motivoEstado: estatus ? motivoDesdeEstatus(estatus) : null, accion, ...(suelto ? { yaDevuelto: true } : {}), ...(propio?.estadoAdmin === 'cancelado' && estadoAdmin === 'activo' ? { reactiva: true } : {}), ...(mueve ? { mueve: { tagId: mueve.id, pagadoHasta: pagadoAntes, cancelado: mueve.estadoAdmin === 'cancelado' } } : {}), ...(pasaASinCobro && !cambiaCobro && !otrosCambios ? { soloSinCobro: true } : {}) });
      // REQ-101: el estado que calcula Keyloop junto al capturado; SACAR y CANCELAR son estados administrativos, no de cobranza.
      const entradaEstado = { pagadoHasta: pagadoFinal, sinCobro: propio ? propio.sinCobro || pasaASinCobro : tipoSinCobro, hoy, mesesGracia: p.mesesGracia, diasAviso: p.diasAviso, diaInicio: p.diaInicioPeriodo, diasParaPagar: p.diasParaPagar };
      if (tipoTitular(titular) === 'personal_especial' && !tipoSinCobro && !entradaEstado.sinCobro && estadoAdmin !== 'cancelado') especialesConCobro.push(f);
      const estadoKeyloop = estadoCobranza(entradaEstado);
      const comparable = estatus !== null && ['OK', 'AVISAR', 'MOROSO', 'SUSPENDER'].includes(estatus);
      const etiqueta = suspension(entradaEstado);
      if (estatus) totalesExcel[estatus] = (totalesExcel[estatus] ?? 0) + 1;
      const columna = estadoParaTotales(estatus, estadoKeyloop, etiqueta);
      totalesKeyloop[columna] = (totalesKeyloop[columna] ?? 0) + 1;
      resumenTags.push({ numero, titular, pagadoHasta: pagadoFinal, estadoKeyloop, estatusExcel: estatus, diferencia: comparable && !coincideEstatusExcel(estatus, estadoKeyloop, etiqueta), estadoAdmin, accion });
    }

    // Quien quedó aparte por duda se ve junto a su TAG; si ninguno cambia (no se movió), se avisa en su fila.
    const conTag = new Set(plan.tags.flatMap((t) => (t.mueve ? [t.titular] : [])));
    for (const [clave, d] of dudas) if (!conTag.has(clave)) avisa(d.f, 'nombre', d.aviso);
    const quedan = new Map<string, number>();
    for (const id of deQuien.values()) quedan.set(id, (quedan.get(id) ?? 0) + 1);
    // Primero quien se queda sin TAG, luego las dudas y luego el resto; el archivo ya viene por fila. Así, si la lista se corta, queda lo que hay que revisar.
    const orden = (x: TagQueCambia) => (x.leQuedan === 0 ? 0 : x.ficha === 'aparte' ? 1 : 2);
    const cambiosDePersona = cambian.map(({ titularId, ...x }): TagQueCambia => ({ ...x, leQuedan: quedan.get(titularId) ?? 0 })).sort((a, b) => orden(a) - orden(b) || a.fila - b.fila);
    const personasSinTag = new Set(cambian.filter((x) => !quedan.has(x.titularId)).map((x) => x.titularId)).size;

    // Un solo aviso, en la primera fila: la causa es de la privada, no de cada TAG.
    if (especialesConCobro.length > 0) {
      const n = especialesConCobro.length;
      avisa(especialesConCobro[0], 'titular', `${n === 1 ? '1 TAG de personal especial quedará' : `${n} TAGs de personal especial quedarán`} con cobro: ${hayTarifa ? 'su precio mensual vigente no es $0' : 'la privada no tiene tarifa vigente'}.`);
    }

    // Historial (spec 015): solo conteos por TAG y mes; el TAG existe en la privada o entra con la hoja Tags de este archivo.
    const filasHistorial = por('Historial');
    let historial: ResumenHistorial | undefined;
    if (filasHistorial.length > 0) {
      const tagsDelArchivo = new Set(plan.tags.map((t) => t.numero));
      const v = validarHistorial(filasHistorial.map((f) => ({ fila: f.fila, tag: f.v.tag, mes: f.v.mes, meses: f.v.meses_pagados })), (n) => tagsDb.has(n) || tagsDelArchivo.has(n));
      // El Historial va por número y no dice de quién era: el de un TAG que cambia de persona, ahora o en una importación anterior, no se escribe (spec 047).
      // Lo que ya estaba guardado sigue con quien lo tenía, y el ingreso de cada mes no se cuenta dos veces.
      const movidos = await movidosAntes(this.m, this.privadaId, [...new Set(v.celdas.map((c) => c.numero))]);
      for (const t of plan.tags) if (t.mueve) movidos.add(t.numero);
      const leidas = v.celdas.length;
      v.celdas = v.celdas.filter((c) => !movidos.has(c.numero));
      const tagMovido = leidas - v.celdas.length;
      const a = await arranquePrivada(this.m, this.privadaId);
      const rango = rangoHistorial(v.celdas);
      const guardado = new Map<string, Map<Mes, number>>();
      if (rango) {
        const numeros = [...new Set(v.celdas.map((c) => c.numero))].filter((n) => tagsDb.has(n));
        const filas: { numero: string; mes: string; meses: number }[] = numeros.length
          ? await this.m.query(
            `SELECT g.numero, to_char(h.mes, 'YYYY-MM') AS mes, h.meses_pagados AS meses FROM historial_pagos_importado h JOIN tags g ON g.id = h.tag_id
             WHERE h.privada_id = $1 AND g.privada_id = $1 AND g.numero = ANY ($2) AND g.asignacion_actual AND h.mes BETWEEN $3 AND $4 AND h.meses_pagados > 0`,
            [this.privadaId, numeros, `${rango.desde}-01`, `${rango.hasta}-01`],
          )
          : [];
        for (const f of filas) {
          if (!guardado.has(f.numero)) guardado.set(f.numero, new Map());
          (guardado.get(f.numero) as Map<Mes, number>).set(f.mes, Number(f.meses));
        }
      }
      const vacio = new Map<Mes, number>();
      const { plan: ph, conteos: ch } = planearHistorial(v.celdas, a.arranque, (n) => guardado.get(n) ?? vacio);
      plan.historial = ph;
      historial = {
        rango, arranque: a.arranque ? { mes: a.arranque, tickets: await ticketsEnArranque(this.m, this.privadaId, a) } : null,
        hastaGuardado: ph?.hasta ?? null, diaInicio: a.diaInicio, zonaHoraria: a.zonaHoraria,
        nuevas: ch.nuevas, actualizadas: ch.actualizadas, aCero: ch.aCero, sinCambios: ch.sinCambios,
        omitidas: { traslape: ch.traslape, ...v.omitidas, ...(tagMovido > 0 ? { tagMovido } : {}) },
        tagsInexistentes: [...v.inexistentes.keys()].slice(0, TOPE_INEXISTENTES), tagsInexistentesTotal: v.inexistentes.size,
      };
    }

    const conteos: ConteosResumen = { nuevas: 0, actualizadas: 0, sinCambios: 0, conError: 0, conAdvertencia: 0, conservados: resumenTags.filter((t) => t.accion === 'conservado').length };
    for (const c of Object.values(porHoja)) (['nuevas', 'actualizadas', 'sinCambios', 'conError'] as const).forEach((k) => (conteos[k] += c[k]));
    // Las advertencias de una fila con error no cuentan: esa fila no se importa.
    const llave = (x: ErrorFila) => `${x.hoja}|${x.fila}`;
    const conError = new Set(errores.map(llave));
    const advertenciasValidas = advertencias.filter((x) => !conError.has(llave(x)));
    conteos.conAdvertencia = new Set(advertenciasValidas.map(llave)).size;
    const resumen: Resumen = {
      conteos, porHoja, errores, advertencias: advertenciasValidas, unidadesNuevas: plan.unidades.map((u) => u.clave), noNormalizadas, tags: resumenTags,
      diferenciasEstatus: { porTag: resumenTags.filter((t) => t.diferencia).length, totales: { excel: totalesExcel, keyloop: totalesKeyloop } },
      titularesNuevos: plan.titulares.filter((t) => t.accion === 'nueva').length,
      titularesQueCambian: { total: queCambian.length, otraPersona: queCambian.filter((t) => t.otraPersona).length, lista: queCambian },
      tagsQueCambianDePersona: {
        total: cambian.length, personasSinTag, tagsDelArchivo: numerosVistos.size, resaltar: cambian.length > 10 || cambian.length * 50 > numerosVistos.size, lista: cambiosDePersona.slice(0, TOPE_MOVIDOS),
      },
      tagsQueNoSeMueven: { total: noSeMueven.length, lista: noSeMueven.slice(0, TOPE_MOVIDOS) },
      ...(historial ? { historial } : {}),
    };
    return { resumen, plan };
  }

  // --- confirmar: una sola transacción (la de la petición), por lotes ---

  async confirmar(id: string): Promise<{ id: string; estado: string; conteos: ConteosResumen; omitidos: TagOmitido[]; tagsQueCambiaronDePersona: number }> {
    const s = this.contexto.sesion();
    // Spec 008 (R-7): la privada FOR SHARE es el primer bloqueo (orden global privada → titular → unidad → TAGs); la modalidad no
    // cambia hasta que termine la importación.
    const modalidad = await modalidadBloqueada(this.m, this.privadaId);
    const imp = await this.m.createQueryBuilder(Importacion, 'i').setLock('pessimistic_write').where('i.id = :id AND i.privadaId = :p', { id, p: this.privadaId }).getOne();
    if (!imp) throw new ErrorApi(404, 'NO_ENCONTRADO', 'No se encontró lo que buscas.');
    if (imp.estado !== 'vista_previa') throw new ErrorApi(409, 'IMPORTACION_RESUELTA', 'Esta importación ya se confirmó.', { detalles: { estado: imp.estado } });
    const { plan } = imp.resultado as unknown as { plan: Plan };
    if (!plan.mueveTags) await this.exigirSinOtraPersona(plan, (imp.resultado as unknown as { resumen: Partial<Resumen> }).resumen);
    const base = { empresaId: s.empresaId as string, privadaId: this.privadaId };
    let lote = 0;
    const lotes = async <T>(items: T[], escribir: (parte: T[]) => Promise<void>) => {
      for (let i = 0; i < items.length; i += LOTE) {
        if (this.fallaSimuladaEnLote !== null && ++lote === this.fallaSimuladaEnLote) throw new Error('Falla simulada al guardar un lote de la importación');
        await escribir(items.slice(i, i + LOTE));
      }
    };
    // `indexPredicate`: el único de calles es parcial (solo activas, spec 004) y ON CONFLICT debe nombrar su predicado.
    const crear = <T extends object>(clase: new () => T, valores: object[], actualizar: string[], conflicto: string[], indexPredicate?: string) =>
      this.m.createQueryBuilder().insert().into(clase).values(valores as never[]).orUpdate(actualizar, conflicto, { indexPredicate }).execute();
    /** INSERT ... ON CONFLICT con expresiones en el SET (COALESCE: un vacío del archivo no borra lo que ya hay). */
    const upsert = async (tabla: string, columnas: string[], filas: unknown[][], conflicto: string, cambios: string[], predicado?: string) => {
      const params: unknown[] = [];
      const valores = filas.map((fila) => `(${fila.map((x) => { params.push(x); return `$${params.length}`; }).join(', ')})`).join(', ');
      await this.m.query(`INSERT INTO ${tabla} (${columnas.join(', ')}) VALUES ${valores} ON CONFLICT (${conflicto})${predicado ? ` WHERE ${predicado}` : ''} DO UPDATE SET ${cambios.join(', ')}`, params);
    };

    // 1. Calles
    await lotes(plan.calles.filter((c) => c.accion !== 'sinCambios'), (parte) =>
      crear(Calle, parte.map((c) => ({ ...base, nombre: c.nombre, nombreNorm: c.nombreNorm, claveCorta: c.claveCorta, creadoPor: s.usuarioId })), ['clave_corta', 'nombre'], ['privada_id', 'nombre_norm'], "estado = 'activa'").then(() => undefined),
    );
    const idsCalle = new Map((await this.m.find(Calle, { where: { privadaId: this.privadaId, estado: 'activa' } })).map((c) => [c.nombreNorm, c.id]));
    // 2. Unidades
    await lotes(plan.unidades, (parte) =>
      this.m.createQueryBuilder().insert().into(Unidad).values(parte.map((u) => ({ ...base, calleId: idsCalle.get(u.calleNorm) as string, edificio: u.edificio, interior: u.interior, clave: u.clave, busqueda: u.busqueda, creadoPor: s.usuarioId }))).orIgnore().execute().then(() => undefined),
    );
    const idsUnidad = new Map((await this.m.find(Unidad, { where: { privadaId: this.privadaId } })).map((u) => [u.clave, u.id]));
    // 3. Titulares: un titular reconocido por el ancla de sus TAGs toma la clave del archivo y después se actualiza por esa clave.
    for (const t of plan.titulares.filter((x) => x.existenteId)) {
      await this.m.query('UPDATE titulares SET clave_externa = $1 WHERE id = $2 AND clave_externa IS DISTINCT FROM $1', [t.claveExterna, t.existenteId]);
    }
    await lotes(plan.titulares.filter((t) => t.accion !== 'sinCambios'), (parte) =>
      upsert(
        'titulares',
        ['empresa_id', 'privada_id', 'tipo', 'busqueda', 'creado_por', 'importacion_id', ...CAMPOS_IMPORTADOS.map((c) => c.columna)],
        parte.map((t) => {
          const valor: Partial<Record<(typeof CAMPOS_IMPORTADOS)[number]['campo'], unknown>> = {
            ...t, celular: t.celular ?? (exigeTelefono(t.tipo) ? TELEFONO_PROVISIONAL : null), casa: t.unidadClave ? idsUnidad.get(t.unidadClave) ?? null : null,
          };
          return [base.empresaId, base.privadaId, t.tipo, t.busqueda, s.usuarioId, id, ...CAMPOS_IMPORTADOS.map((c) => valor[c.campo] ?? null)];
        }),
        'privada_id, clave_externa',
        ['busqueda = EXCLUDED.busqueda', 'actualizado_en = now()', 'actualizado_por = EXCLUDED.creado_por', ...CAMPOS_IMPORTADOS.flatMap(({ columna, guarda }) => ASIGNAR[guarda](columna))],
      ),
    );
    // FOR SHARE (como el alta de TAGs) antes de leerlos: su tipo real decide `sin_cobro` y qué casas se bloquean, y una conversión en curso no se cuela.
    // También a quienes pierden un TAG (spec 047): su casa y su tipo no cambian mientras tanto.
    const anteriores = await this.titularesDe(plan.tags.flatMap((t) => (t.mueve ? [t.mueve.tagId] : [])));
    const delArchivo = new Set([...plan.titulares.map((t) => t.claveExterna), ...plan.tags.map((t) => t.titular)]);
    await this.m.query('SELECT id FROM titulares WHERE privada_id = $1 AND (clave_externa = ANY ($2) OR id = ANY ($3::uuid[])) ORDER BY id FOR SHARE', [this.privadaId, [...delArchivo], [...new Set(anteriores.values())]]);
    const titularesPrivada = await this.m.find(Titular, { where: { privadaId: this.privadaId } });
    const idsTitular = new Map(titularesPrivada.filter((t) => t.claveExterna).map((t) => [t.claveExterna as string, t.id]));
    const { tipos: tiposSinCobro } = await this.tiposSinCobro();
    const tipoDe = new Map(titularesPrivada.map((t) => [t.id, t.tipo]));
    // Spec 008 (P-14, R-7): en una privada por casa, las casas de los titulares del archivo se bloquean (por id) después de los
    // titulares y antes que los TAGs; al final arrancan con el pagado más reciente de sus TAGs, como al activar el cobro por casa.
    // Las de quienes pierden un TAG (spec 047) también se bloquean; si no están en el archivo, no se tocan.
    const casaDe = new Map(titularesPrivada.filter((t) => t.tipo === 'residente' && t.unidadId).map((t) => [t.id, t.unidadId as string]));
    const casasDe = (ids: Iterable<string>) => new Set([...ids].flatMap((x) => casaDe.get(x) ?? []));
    const casasDelArchivo = casasDe(titularesPrivada.filter((t) => t.claveExterna && delArchivo.has(t.claveExterna)).map((t) => t.id));
    const casas = modalidad === 'por_unidad'
      ? (await bloquearUnidades(this.m, this.privadaId, [...new Set([...casasDelArchivo, ...casasDe(anteriores.values())])])).filter((u) => casasDelArchivo.has(u))
      : [];
    // 4. Vehículos: los emparejados se completan (sin borrar), los demás son nuevos
    const nuevos = plan.vehiculos.filter((v) => v.accion === 'nueva');
    // Orden explícito: cada vehículo nuevo lleva un `creado_en` creciente (en el orden del archivo), así el "orden dentro del titular" no depende del UUID.
    const inicio = Date.now();
    const ordenDe = new Map(nuevos.map((v, i) => [v, new Date(inicio + i)]));
    await lotes(nuevos, (parte) =>
      this.m.insert(Vehiculo, parte.map((v) => ({ ...base, titularId: idsTitular.get(v.titular) as string, marcaModelo: v.marcaModelo, placas: v.placas, placasNorm: v.placas ? placasNorm(v.placas) : null, creadoPor: s.usuarioId, creadoEn: ordenDe.get(v) as Date }))).then(() => undefined),
    );
    for (const v of plan.vehiculos.filter((x) => x.accion === 'actualizada')) {
      await this.m.query(
        `UPDATE vehiculos SET marca_modelo = COALESCE($1, marca_modelo), placas = COALESCE($2, placas), placas_norm = COALESCE($3, placas_norm), actualizado_en = now(), actualizado_por = $4 WHERE id = $5`,
        [v.marcaModelo, v.placas, v.placas ? placasNorm(v.placas) : null, s.usuarioId, v.existenteId],
      );
    }
    const vehiculosPorTitular = new Map<string, Vehiculo[]>();
    for (const v of await this.m.find(Vehiculo, { where: { privadaId: this.privadaId, titularId: In([...idsTitular.values()]) } })) vehiculosPorTitular.set(v.titularId, [...(vehiculosPorTitular.get(v.titularId) ?? []), v]);
    // 5. TAGs (llave natural: el número); un ESTATUS de SACAR o CANCELAR fija el estado administrativo (spec 017, D-7: los dos
    // `cancelado`; SACAR con motivo `sacado`). Con el mismo estado, el TAG conserva su motivo (p. ej. 'reposición') y solo toma el del archivo si no tenía.
    // El vehículo solo se llena si estaba vacío; un TAG con cobros en Keyloop conserva su pagado hasta y su estado.
    const vehiculoDe = (t: PlanTag, titularId: string): string | null =>
      elegirVehiculo(vehiculosPorTitular.get(titularId) ?? [], t.placas, t.marcaModelo)?.id ?? null;
    // Spec 041: todos los TAGs que ya existen, después el inventario y al final los nuevos. Con los candados se vuelve a ver de quién es cada número:
    // una caja que estaba vendiendo uno ya terminó, y su TAG no se toca.
    const numerosDelArchivo = plan.tags.map((t) => t.numero);
    const bloqueadas: { id: string }[] = await this.m.query('SELECT id FROM tags WHERE privada_id = $1 AND numero = ANY ($2) AND asignacion_actual ORDER BY id FOR UPDATE', [this.privadaId, numerosDelArchivo]);
    await candadoInventario(this.m, this.privadaId);
    await bloquearNumeros(this.m, this.privadaId, numerosDelArchivo);
    const omitidos = await this.omitirAlConfirmar(plan.tags, idsTitular, id, new Set(bloqueadas.map((t) => t.id)));
    const seOmite = new Set(omitidos.map((x) => x.numero));
    // Lo que la vista previa ya avisó tampoco se escribe, pero no cambió después de ella: no se repite en la respuesta.
    const yaAvisados = new Set(plan.tags.filter((t) => t.yaDevuelto).map((t) => t.numero));
    const cambiaronDespues = omitidos.filter((x) => !(x.motivo === DEVUELTO && yaAvisados.has(x.numero)));
    const omitidosDe = (accion: AccionTag) => plan.tags.filter((t) => t.accion === accion && seOmite.has(t.numero)).length;
    const numerosQueEscribe = numerosDelArchivo.filter((n) => !seOmite.has(n));
    // Spec 047: primero se sueltan todos los que cambian de persona y después se crean sus asignaciones nuevas.
    const movidos = plan.tags.flatMap((t) => (t.mueve && !seOmite.has(t.numero) ? [t.mueve.tagId] : []));
    for (const g of await soltarParaMover(this.m, this.privadaId, movidos, s.usuarioId)) {
      await this.bitacora.registrar({
        entidad: 'tag', entidadId: g.id, privadaId: this.privadaId, accion: 'soltar_numero',
        antes: { estadoAdmin: g.estadoAdmin, motivoEstado: g.motivoEstado, pagadoHasta: g.pagadoHasta }, despues: { numero: g.numero, causa: 'importacion', importacionId: id },
      });
    }
    await registrarImportados(this.m, { ...base, usuarioId: s.usuarioId }, numerosQueEscribe);
    const conCobroAntes = await this.bloquearConCobro(numerosQueEscribe, tiposSinCobro);
    // Un TAG que la vista previa daba por actualizado y se cobró desde entonces queda conservado: la confirmación lo cuenta como tal.
    const aActualizar = plan.tags.filter((t) => t.accion === 'actualizada' && !t.mueve && !seOmite.has(t.numero));
    const cobrados: { numero: string; pagado_hasta: string | null; estado_admin: string }[] = aActualizar.length
      ? await this.m.query(`SELECT numero, pagado_hasta::text AS pagado_hasta, estado_admin FROM tags WHERE privada_id = $1 AND numero = ANY ($2) AND asignacion_actual AND ${CON_COBROS}`, [this.privadaId, aActualizar.map((t) => t.numero)])
      : [];
    const porNumero = new Map(aActualizar.map((t) => [t.numero, t]));
    const conservadosAhora = new Set(cobrados.filter((c) => {
      const t = porNumero.get(c.numero) as PlanTag;
      return (c.pagado_hasta?.slice(0, 7) ?? null) !== t.pagadoHasta || c.estado_admin !== adminDe(t).estadoAdmin;
    }).map((c) => c.numero));
    const nuevosConservados = conservadosAhora.size + omitidosDe('actualizada');
    const nuevasOmitidas = omitidosDe('nueva');
    await lotes(plan.tags.filter((t) => (t.accion === 'nueva' || t.accion === 'actualizada') && !seOmite.has(t.numero)), (parte) =>
      upsert(
        'tags',
        ['empresa_id', 'privada_id', 'numero', 'titular_id', 'vehiculo_id', 'pagado_hasta', 'pagado_hasta_importado', 'estado_admin', 'motivo_estado', 'estatus_excel', 'sin_cobro', 'creado_por'],
        parte.map((t) => {
          const titularId = idsTitular.get(t.titular) as string;
          const a = adminDe(t);
          return [base.empresaId, base.privadaId, t.numero, titularId, vehiculoDe(t, titularId), t.pagadoHasta ? `${t.pagadoHasta}-01` : null, t.pagadoHasta ? `${t.pagadoHasta}-01` : null, a.estadoAdmin, a.motivoEstado, t.estatus, tiposSinCobro.has(tipoDe.get(titularId) as string), s.usuarioId];
        }),
        'privada_id, numero',
        // Se vuelve a mirar al confirmar: si el TAG ya tiene un ticket vigente (aunque la vista previa fuera anterior al cobro), no cambia su pagado hasta ni su estado (P-OPC-7).
        [
          ...['pagado_hasta', 'pagado_hasta_importado', 'estado_admin'].map((c) => `${c} = CASE WHEN ${CON_COBROS} THEN tags.${c} ELSE EXCLUDED.${c} END`),
          `motivo_estado = CASE WHEN ${CON_COBROS} THEN tags.motivo_estado WHEN EXCLUDED.estado_admin = tags.estado_admin THEN COALESCE(tags.motivo_estado, EXCLUDED.motivo_estado) ELSE EXCLUDED.motivo_estado END`,
          'estatus_excel = EXCLUDED.estatus_excel', 'vehiculo_id = COALESCE(tags.vehiculo_id, EXCLUDED.vehiculo_id)',
        ],
        'asignacion_actual', // `tags_numero_uq` es parcial (spec 041)
      ),
    );
    for (const t of plan.tags.filter((x) => x.accion === 'conservado' && !seOmite.has(x.numero))) {
      await this.m.query('UPDATE tags SET estatus_excel = $1, vehiculo_id = COALESCE(vehiculo_id, $2) WHERE privada_id = $3 AND numero = $4 AND asignacion_actual', [t.estatus, vehiculoDe(t, idsTitular.get(t.titular) as string), this.privadaId, t.numero]);
    }

    const marcados = await this.marcarSinCobro(conCobroAntes);
    // La tarifa que vale es la de este momento: si cambió desde la vista previa, los conteos se ajustan a lo que pasó.
    const yaNoCambian = plan.tags.filter((t) => t.soloSinCobro && !marcados.has(t.numero) && !conservadosAhora.has(t.numero) && !seOmite.has(t.numero)).length;
    const cambianAhora = plan.tags.filter((t) => t.accion === 'sinCambios' && marcados.has(t.numero)).length;

    if (casas.length > 0) await inicializarCasas(this.m, this.privadaId, casas, s.usuarioId, true, casasDe(movidos.map((x) => anteriores.get(x) as string)));

    // El de uno que se canceló sí se guarda: la asignación es la misma. Los demás omitidos son de otra persona o están bloqueados.
    // 6. Historial (spec 015): al final, ordenado por tag_id y mes, sin tomar `tags` para escritura (D-4, Q-7).
    const omitidasPrevia = (imp.resultado as unknown as { resumen: Resumen }).resumen.historial?.omitidas;
    const historial = plan.historial && omitidasPrevia ? await this.escribirHistorial(plan.historial, omitidasPrevia, id, base, s.usuarioId, lotes, new Set(omitidos.filter((x) => x.motivo !== CANCELADO).map((x) => x.numero))) : null;

    const previos = (imp.resultado as unknown as { resumen: Resumen }).resumen.conteos;
    const conteos: ConteosResumen = {
      ...previos, nuevas: previos.nuevas - nuevasOmitidas, actualizadas: previos.actualizadas - nuevosConservados - yaNoCambian + cambianAhora,
      sinCambios: previos.sinCambios + nuevosConservados + nuevasOmitidas + yaNoCambian - cambianAhora, conservados: previos.conservados + nuevosConservados + nuevasOmitidas,
    };
    await this.m.update(Importacion, { id }, { estado: 'confirmada', conteos: conteos as never, confirmadaEn: new Date(), actualizadoEn: new Date(), actualizadoPor: s.usuarioId });
    await this.bitacora.registrar({ entidad: 'importacion', entidadId: id, privadaId: this.privadaId, accion: 'confirmar', despues: { archivo: imp.archivoNombre, ...conteos, ...(historial ? { historial } : {}), ...(cambiaronDespues.length > 0 ? { omitidos: cambiaronDespues } : {}), ...(movidos.length > 0 ? { tagsQueCambiaronDePersona: movidos.length } : {}) } });
    return { id, estado: 'confirmada', conteos, omitidos: cambiaronDespues, tagsQueCambiaronDePersona: movidos.length };
  }

  /** De quién es cada TAG (id → titular). */
  private async titularesDe(tagIds: string[]): Promise<Map<string, string>> {
    const filas: { id: string; titular: string }[] = tagIds.length ? await this.m.query('SELECT id, titular_id AS titular FROM tags WHERE privada_id = $1 AND id = ANY ($2::uuid[])', [this.privadaId, tagIds]) : [];
    return new Map(filas.map((g) => [g.id, g.titular]));
  }

  /**
   * Una vista previa de antes de la 047 guardó el plan de renombrar a quien tiene el TAG: con filas de otra persona no se confirma. Las de antes de la 046
   * tampoco las contaron, así que se vuelven a mirar: alguien reconocido por su TAG (su clave cambiaría) y con otro nombre.
   */
  private async exigirSinOtraPersona(plan: Plan, resumen: Partial<Resumen>): Promise<void> {
    const existentes = plan.titulares.filter((t) => t.existenteId);
    const actuales = resumen.titularesQueCambian || existentes.length === 0 ? [] : await this.m.find(Titular, { where: { privadaId: this.privadaId }, select: { id: true, nombre: true, claveExterna: true } });
    const porId = new Map(actuales.map((t) => [t.id, t]));
    const hay = (resumen.titularesQueCambian?.otraPersona ?? 0) > 0 || existentes.some((t) => {
      const x = porId.get(t.existenteId as string);
      return x !== undefined && x.claveExterna !== t.claveExterna && esOtroNombre(x.nombre, t.nombre);
    });
    if (hay) throw new ErrorApi(409, 'VISTA_PREVIA_ANTERIOR', 'Esta vista previa es de antes de un cambio en la importación y trae filas de otra persona. Vuelve a subir el archivo.');
  }

  /**
   * Spec 041: los TAGs del archivo que cambiaron después de la vista previa y no se escriben, con los números ya bloqueados: se bloquearon en
   * Inventario, iban a cambiar de persona y ya no están como en la vista previa (spec 047), los tiene otra persona, se los llevó la misma persona en la caja, ella los devolvió, o se cancelaron y el plan los
   * reactivaría sin haberlo avisado. Una asignación es de después si su TAG nació luego de la vista previa, si el plan decía `nueva`, o si no estaba entre las `yaBloqueadas` por esta transacción (una
   * venta que terminó mientras esperaba el inventario).
   */
  private async omitirAlConfirmar(tags: readonly PlanTag[], idsTitular: ReadonlyMap<string, string>, importacionId: string, yaBloqueadas: ReadonlySet<string>): Promise<TagOmitido[]> {
    const numeros = tags.map((t) => t.numero);
    const situacion = new Map((await situacionDe(this.m, this.privadaId, numeros)).map((x) => [x.numero, x]));
    const devueltos = new Map((await this.sueltos(numeros)).map((t) => [t.numero, t.titularId]));
    const recientes: { id: string }[] = await this.m.query(
      'SELECT id FROM tags WHERE privada_id = $1 AND numero = ANY ($2) AND asignacion_actual AND creado_en > (SELECT creado_en FROM importaciones WHERE id = $3)', [this.privadaId, numeros, importacionId],
    );
    const deDespues = new Set(recientes.map((t) => t.id));
    const queMueven = tags.flatMap((t) => (t.mueve ? [t.mueve.tagId] : []));
    const tramites = await enTramite(this.m, this.privadaId, queMueven);
    const sinVuelta = await noReactivables(this.m, this.privadaId, [...situacion.values()].flatMap((x) => (x.tagId && x.asignacion === 'cancelado' ? [x.tagId] : [])));
    const pagados = new Map<string, string | null>(
      queMueven.length ? ((await this.m.query("SELECT id, to_char(pagado_hasta, 'YYYY-MM') AS p FROM tags WHERE privada_id = $1 AND id = ANY ($2::uuid[])", [this.privadaId, queMueven])) as { id: string; p: string | null }[]).map((g) => [g.id, g.p]) : [],
    );
    /** Uno que va a cambiar de persona: solo si sigue siendo la misma asignación, sin trámites, sin cancelar y con lo mismo pagado que decía el aviso. */
    const noSeMueve = (numero: string, m: NonNullable<PlanTag['mueve']>, x: SituacionNumero): string | null => {
      const de = x.titular ?? 'otra persona';
      if (!x.tagId) return CAMBIO;
      if (x.tagId !== m.tagId) return `La caja lo entregó a ${de} después de la vista previa.`;
      const [vuelta, tramite] = [sinVuelta.get(m.tagId), tramites.get(m.tagId)];
      if (vuelta) return textoNoReactivable(numero, vuelta.porque);
      if (tramite) return textoTramite(numero, de, tramite);
      if (x.asignacion === 'cancelado' && !m.cancelado) return CANCELADO;
      return pagados.get(m.tagId) !== m.pagadoHasta ? CAMBIO : null;
    };
    return tags.flatMap((t): TagOmitido[] => {
      const x = situacion.get(t.numero) as SituacionNumero;
      const titularId = idsTitular.get(t.titular);
      const porque = x.inventario === 'bloqueado' ? `Está bloqueado (${TEXTO_MOTIVO[x.motivoBloqueo as MotivoBloqueo]}). Quita el bloqueo en Inventario.`
        : t.mueve ? noSeMueve(t.numero, t.mueve, x)
        : x.tagId && (x.titularId !== titularId || t.accion === 'nueva' || deDespues.has(x.tagId) || !yaBloqueadas.has(x.tagId)) ? `La caja lo entregó a ${x.titular ?? 'otra persona'} después de la vista previa.`
          : !x.tagId && devueltos.has(t.numero) && devueltos.get(t.numero) === titularId ? DEVUELTO
            : x.asignacion === 'cancelado' && t.accion !== 'conservado' && !t.reactiva && adminDe(t).estadoAdmin === 'activo' ? CANCELADO
              : x.tagId && t.reactiva && sinVuelta.has(x.tagId) ? textoNoReactivable(t.numero, (sinVuelta.get(x.tagId) as SinVuelta).porque) : null;
      return porque ? [{ numero: t.numero, motivo: porque }] : [];
    });
  }

  /** De esos números, los que no tienen asignación actual pero sí una anterior: la más reciente. */
  private async sueltos(numeros: string[]): Promise<Tag[]> {
    const ids: { id: string }[] = numeros.length
      ? await this.m.query(
        `SELECT DISTINCT ON (g.numero) g.id FROM tags g WHERE g.privada_id = $1 AND g.numero = ANY ($2) AND NOT g.asignacion_actual
           AND NOT EXISTS (SELECT 1 FROM tags a WHERE a.privada_id = $1 AND a.numero = g.numero AND a.asignacion_actual) ORDER BY g.numero, g.creado_en DESC`,
        [this.privadaId, numeros],
      )
      : [];
    return ids.length ? this.m.find(Tag, { where: { id: In(ids.map((x) => x.id)) } }) : [];
  }

  /**
   * Los TAGs del archivo que ya existían con cobro y cuyo titular es de un tipo sin cobro, con lo pagado antes de importar. Se
   * bloquean por id (orden global de candados) antes de escribir cualquier TAG.
   */
  private async bloquearConCobro(numeros: string[], tipos: Set<string>): Promise<Map<string, string | null>> {
    const filas: { id: string; pagado: string | null }[] = await this.m.query(
      `SELECT g.id, to_char(g.pagado_hasta, 'YYYY-MM') AS pagado FROM tags g JOIN titulares ti ON ti.id = g.titular_id
       WHERE g.privada_id = $1 AND g.numero = ANY ($2) AND g.asignacion_actual AND ti.tipo = ANY ($3) AND NOT g.sin_cobro ORDER BY g.id FOR UPDATE OF g`,
      [this.privadaId, numeros, [...tipos]],
    );
    return new Map(filas.map((f) => [f.id, f.pagado]));
  }

  /**
   * De los TAGs de `bloquearConCobro` (id → lo pagado antes), los que dejan de cobrarse, con `sin_cobro_desde` hoy como en la
   * conversión de tipo (spec 005). Lo pagado queda como lo dejó el archivo; la bitácora guarda el valor de antes y el de después.
   * Los cancelados y los que ya tienen cobros en Keyloop no cambian. Devuelve sus números.
   */
  private async marcarSinCobro(antes: Map<string, string | null>): Promise<Set<string>> {
    if (antes.size === 0) return new Set();
    const s = this.contexto.sesion();
    const { hoy } = await contextoEstado(this.m, this.privadaId, this.config);
    const [cambiados]: [{ id: string; numero: string; pagado: string | null }[], number] = await this.m.query(
      `UPDATE tags SET sin_cobro = true, sin_cobro_desde = $2, actualizado_en = now(), actualizado_por = $3
       WHERE id = ANY ($1::uuid[]) AND estado_admin <> 'cancelado' AND NOT ${CON_COBROS}
       RETURNING id, numero, to_char(pagado_hasta, 'YYYY-MM') AS pagado`,
      [[...antes.keys()], hoy, s.usuarioId],
    );
    for (const t of cambiados) {
      await this.bitacora.registrar({
        entidad: 'tag', entidadId: t.id, privadaId: this.privadaId, accion: 'importar_sin_cobro',
        antes: { sinCobro: false, sinCobroDesde: null, pagadoHasta: antes.get(t.id) }, despues: { numero: t.numero, sinCobro: true, sinCobroDesde: hoy, pagadoHasta: t.pagado },
      });
    }
    return new Set(cambiados.map((t) => t.numero));
  }

  /**
   * Reemplazo por TAG del archivo × rango de meses (D-2, sin DELETE): upsert de las celdas > 0 y lo guardado que el archivo ya no
   * trae pasa a 0; una celda con valor inválido conserva lo guardado. El corte se recalcula aquí (D-5, D-7): si hubo cobros
   * después de la vista previa, lo del nuevo arranque en adelante se descarta.
   */
  private async escribirHistorial(
    ph: PlanHistorial, omitidas: ResumenHistorial['omitidas'], importacionId: string, base: { empresaId: string; privadaId: string }, usuarioId: string,
    lotes: <T>(items: T[], escribir: (parte: T[]) => Promise<void>) => Promise<void>, omitidos: ReadonlySet<string>,
  ): Promise<HistorialConfirmado> {
    const { arranque } = await arranquePrivada(this.m, this.privadaId);
    const hasta = arranque !== null && compararMeses(ph.hasta, sumarMeses(arranque, -1)) > 0 ? sumarMeses(arranque, -1) : ph.hasta;
    const ids = new Map<string, string>(
      ((await this.m.query('SELECT id, numero FROM tags WHERE privada_id = $1 AND numero = ANY ($2) AND asignacion_actual', [this.privadaId, ph.numeros])) as { id: string; numero: string }[]).filter((t) => !omitidos.has(t.numero)).map((t) => [t.numero, t.id]),
    );
    const resultado: HistorialConfirmado = { arranque, desde: ph.desde, hasta, nuevas: 0, actualizadas: 0, aCero: 0, omitidas: { ...omitidas }, tagsSinAlta: ph.numeros.filter((n) => !ids.has(n)).length };
    const escribir: { tagId: string; mes: string; meses: number }[] = [];
    const presentes: { tagId: string; mes: string }[] = [];
    for (let i = 0; i < ph.celdas.length; i += 3) {
      const tagId = ids.get(ph.numeros[ph.celdas[i]]);
      const mes = sumarMeses(ph.desde, ph.celdas[i + 1]);
      if (!tagId) continue;
      if (compararMeses(mes, hasta) > 0) {
        // Arranque adelantado desde la vista previa; una celda inválida solo cuenta como `valorInvalido` (un motivo por celda).
        if (ph.celdas[i + 2] !== CONSERVAR) resultado.omitidas.traslape++;
        continue;
      }
      presentes.push({ tagId, mes: `${mes}-01` });
      if (ph.celdas[i + 2] !== CONSERVAR) escribir.push({ tagId, mes: `${mes}-01`, meses: ph.celdas[i + 2] });
    }
    if (compararMeses(hasta, ph.desde) < 0) return resultado;
    escribir.sort((a, b) => (a.tagId < b.tagId ? -1 : a.tagId > b.tagId ? 1 : a.mes < b.mes ? -1 : a.mes > b.mes ? 1 : 0));
    await lotes(escribir, async (parte) => {
      const filas: { nueva: boolean }[] = await this.m.query(
        `INSERT INTO historial_pagos_importado (empresa_id, privada_id, tag_id, mes, meses_pagados, importacion_id, creado_por, actualizado_por)
         SELECT $1, $2, x.t, x.m, x.v, $3, $4, $4 FROM unnest($5::uuid[], $6::date[], $7::smallint[]) AS x(t, m, v)
         ON CONFLICT (privada_id, tag_id, mes) DO UPDATE SET meses_pagados = EXCLUDED.meses_pagados, importacion_id = EXCLUDED.importacion_id,
           actualizado_en = now(), actualizado_por = EXCLUDED.actualizado_por
         WHERE historial_pagos_importado.meses_pagados IS DISTINCT FROM EXCLUDED.meses_pagados
         RETURNING (xmax = 0) AS nueva`,
        [base.empresaId, base.privadaId, importacionId, usuarioId, parte.map((c) => c.tagId), parte.map((c) => c.mes), parte.map((c) => c.meses)],
      );
      for (const f of filas) {
        if (f.nueva) resultado.nuevas++;
        else resultado.actualizadas++;
      }
    });
    const tagIds = [...new Set(ph.numeros.map((n) => ids.get(n)).filter((x): x is string => x !== undefined))];
    if (tagIds.length > 0) {
      const [, n]: [unknown, number] = await this.m.query(
        `UPDATE historial_pagos_importado h SET meses_pagados = 0, importacion_id = $3, actualizado_en = now(), actualizado_por = $4
         WHERE h.privada_id = $1 AND h.tag_id = ANY ($2::uuid[]) AND h.mes BETWEEN $5 AND $6 AND h.meses_pagados > 0
           AND NOT EXISTS (SELECT 1 FROM unnest($7::uuid[], $8::date[]) AS x(t, m) WHERE x.t = h.tag_id AND x.m = h.mes)`,
        [this.privadaId, tagIds, importacionId, usuarioId, `${ph.desde}-01`, `${hasta}-01`, presentes.map((c) => c.tagId), presentes.map((c) => c.mes)],
      );
      resultado.aCero = n;
    }
    return resultado;
  }
}

/** El historial en la bitácora: solo conteos, sin la lista de TAGs (AC-8, AC-10). */
function bitacoraHistorial(h: ResumenHistorial): Omit<ResumenHistorial, 'tagsInexistentes'> {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- se descarta a propósito (`argsIgnorePattern` solo cubre argumentos)
  const { tagsInexistentes: _, ...resto } = h;
  return resto;
}
