import { Inject, Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { In } from 'typeorm';
import type { Config } from '../../comun/config';
import { ErrorApi } from '../../comun/error-api';
import { bloquearCuentas, cambiarCelularPortal, cuentaDeTitular } from '../../db/acceso-residente';
import { titularesConCelular } from '../titulares/celular-en-uso';
import { hoyEnZona } from '../../comun/hoy';
import {
  avisoOtraPersona, type CampoConDetalle, CAMPOS_IMPORTADOS, camposQueCambian, type DatoConservado, domicilio, type OtroDato, valoresFinales, type ValoresTitular,
} from '../../core/cambios-titular';
import { celularVisible, esTelefonoProvisional, exigeTelefono, normalizarCelular, normalizarCorreo, TELEFONO_PROVISIONAL } from '../../core/contacto';
import { coincideEstatusExcel, estadoCobranza, estadoParaTotales, suspension } from '../../core/estado-cobranza';
import { CONSERVAR, MotivoOmision, PlanHistorial, planearHistorial, rangoHistorial, validarHistorial } from '../../core/historial-pagos';
import { compararMeses, Mes, normalizarMes, sumarMeses } from '../../core/meses';
import { sinCobroDeTipo } from '../../core/precios';
import { estadoAdminDesdeEstatus, motivoDesdeEstatus } from '../../core/precalculo-inovaccess';
import type { TipoTitular } from '../../core/tipos';
import { derivarUnidad, normalizarEdificio, normalizarInterior, normalizarTexto } from '../../core/unidad';
import { ContextoSolicitud } from '../../db/contexto-solicitud';
import { CONFIG } from '../../db/db.module';
import { Calle, Colonia, Edificio, Importacion, Privada, Tag, Titular, Unidad, Vehiculo } from '../../db/entidades';
import { type MotivoBloqueo, TEXTO_MOTIVO } from '../../core/inventario';
import { bloquearNumeros, candadoInventario, registrarImportados, type SituacionNumero, situacionDe } from '../../db/inventario';
import { BitacoraService } from '../bitacora/bitacora.service';
import { TarifasService } from '../catalogos/catalogos.service';
import { contextoEstado } from '../titulares/estado-tags';
import { bloquearUnidades, inicializarCasas, modalidadBloqueada } from '../unidades/casa';
import { candadoDomicilios } from '../domicilios/niveles';
import { coloniaPorNombre, edificioPorNombre } from '../unidades/edificios';
import { datosQueConservan } from './conserva';
import { CatalogoDomicilios, esRechazo, type Existentes, type NodoCasa, type PlanCalle, type PlanColonia, type PlanEdificio, type PlanUnidad, type Rechazo, type Textos } from './domicilios';
import { arranquePrivada, ticketsEnArranque } from './historial-pagos';
import { escribirCatalogo, type FilaCatalogo } from './listas-xlsx';
import { ESTATUS_CONOCIDOS, FilaLeida, Hoja, leerArchivo } from './plantilla';

const LOTE = 1000;
const DEVUELTO = 'Ya se devolvió en Inventario: se conserva así.';
const CANCELADO = 'Se canceló después de la vista previa.';
/** Tope de números de TAG inexistentes en la respuesta (AC-14: respuestas acotadas). */
const TOPE_INEXISTENTES = 100;
const TIPOS: string[] = ['residente', 'proveedor', 'escolar', 'visita_programada', 'personal_especial'] satisfies TipoTitular[];
const NIVELES = ['kinder', 'primaria', 'secundaria'];
const PUESTOS = ['padre de familia', 'docente'];

const placasNorm = (p: string): string => p.toLowerCase().replace(/[^a-z0-9]/g, '');
const vacio = (x: string | null | undefined): string | null => (x === undefined || x === null || x.trim() === '' ? null : x.trim());
/** El TAG que se actualiza tiene al menos un renglón en un ticket vigente (dentro del `ON CONFLICT` de `tags`). */
const CON_COBROS = "EXISTS (SELECT 1 FROM ticket_renglones r JOIN tickets t ON t.id = r.ticket_id WHERE r.tag_id = tags.id AND t.estado = 'vigente')";
const DOMICILIO_CAMBIO = () => new ErrorApi(409, 'DOMICILIO_CAMBIO', 'Un domicilio del archivo cambió después de la vista previa: no se guardó nada. Vuelve a subir el archivo.');
/** Lo que vio la vista previa ya no es lo guardado: otra importación se confirmó después. No se guarda nada. */
const DESACTUALIZADA = (otra: Importacion) =>
  new ErrorApi(409, 'IMPORTACION_DESACTUALIZADA', 'Después de esta vista previa se guardó otra importación: no se guardó nada. Vuelve a subir el archivo para ver qué cambiaría ahora.', {
    detalles: { importacionId: otra.id, archivoNombre: otra.archivoNombre, confirmadaEn: otra.confirmadaEn?.toISOString() ?? null },
  });
const SI = new Set(['si', 'sí', 'true', '1', 'con factura', 'con']);
const NO = new Set(['no', 'false', '0']);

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

interface PlanTitular {
  claveExterna: string;
  /** Titular de Keyloop al que corresponde la fila (por clave o por ancla de TAG), o nulo si es nuevo (REQ-128). */
  existenteId: string | null;
  tipo: string; nombre: string; celular: string | null; correo: string | null; tenencia: string | null;
  /** La casa: por su id si ya existe (spec 058, E2) o, si la crea este archivo, por su clave. Los planes anteriores solo traen la clave. */
  unidadId?: string | null; unidadClave: string | null;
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
}
/** Estado administrativo y motivo que escribe la confirmación (spec 017, D-7). */
const adminDe = (t: PlanTag): { estadoAdmin: 'activo' | 'cancelado'; motivoEstado: 'sacado' | null } =>
  t.estadoAdmin === 'sacado' ? { estadoAdmin: 'cancelado', motivoEstado: 'sacado' } : { estadoAdmin: t.estadoAdmin, motivoEstado: t.motivoEstado ?? null };
/** `historial`: plan compacto de la hoja Historial (spec 015, D-8); ausente en las importaciones anteriores a la 015. */
export interface Plan {
  /** Ausentes en los planes anteriores a la E2 de la spec 058. */
  colonias?: PlanColonia[]; edificios?: PlanEdificio[];
  calles: PlanCalle[]; unidades: PlanUnidad[]; titulares: PlanTitular[]; vehiculos: PlanVehiculo[]; tags: PlanTag[]; historial?: PlanHistorial | null;
}

/** Una fila de Titulares que no entra por su domicilio (spec 058, E2): de aquí sale la lista que se descarga. */
export interface NoCoincide { fila: number; clave: string; nombre: string; domicilio: string; domicilioId: string | null; motivo: string; tags: string[] }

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
  omitidas: Record<MotivoOmision | 'traslape', number>;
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
  titularId: string; fila: number; reconocidoPor: 'clave' | 'tag'; tag: string | null; tagAjeno: string | null; otraPersona: boolean; enBaja: boolean;
  campos: CampoConDetalle[]; otrosDatos: OtroDato[]; conserva: DatoConservado[]; antes: DatosTitular; despues: DatosTitular;
}
export interface ResumenDomicilios { coloniasNuevas: number; callesNuevas: number; callesActualizadas: number; edificiosNuevos: number; edificiosActualizados: number; domiciliosNuevos: number }
export interface Resumen {
  conteos: ConteosResumen;
  porHoja: Record<string, Conteos>;
  errores: ErrorFila[];
  /** Datos mal escritos que se importan vacíos, o filas que se omiten, sin bloquear la importación (REQ-127). */
  advertencias: ErrorFila[];
  unidadesNuevas: string[];
  noNormalizadas: { fila: number; direccion: string; motivo: string }[];
  /** Filas de Titulares que no entran por su domicilio (spec 058, E2); ausente en las importaciones anteriores. */
  noCoinciden: number;
  /** Solo si el archivo trae la hoja Domicilios: lo que crea o cambia en cada nivel. */
  domicilios?: ResumenDomicilios;
  /** Una fila por TAG con lo que tendrá (REQ-101, AC-55). */
  tags: { numero: string; titular: string; pagadoHasta: string | null; estadoKeyloop: string; estatusExcel: string | null; diferencia: boolean; estadoAdmin: string; accion: AccionTag }[];
  diferenciasEstatus: { porTag: number; totales: { excel: Record<string, number>; keyloop: Record<string, number> } };
  /** Titulares agrupados por clave, para que se revise (plan.md §Importación). */
  titularesNuevos: number;
  /** Spec 046: las personas que ya existen y a las que se les cambiarían los datos; ausente en las importaciones anteriores a la 046. */
  titularesQueCambian: { total: number; otraPersona: number; lista: TitularQueCambia[] };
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

/**
 * Empareja los vehículos del archivo con los que ya tiene el titular: por placas y, si no, por marca (con placas solo completa uno sin placas). Lo que no
 * sale en el resultado es nuevo.
 */
function emparejarVehiculos<T extends VehiculoLista>(lista: readonly T[], suyos: readonly Vehiculo[]): { pares: Map<T, Vehiculo>; libres: Vehiculo[] } {
  const libres = [...suyos];
  const pares = new Map<T, Vehiculo>();
  const tomar = (e: T, v: Vehiculo | undefined) => { if (v) { pares.set(e, v); libres.splice(libres.indexOf(v), 1); } };
  for (const e of lista.filter((x) => x.placas)) tomar(e, libres.find((x) => x.placasNorm !== null && x.placasNorm === placasNorm(e.placas as string)));
  for (const e of lista.filter((x) => !pares.has(x))) {
    tomar(e, libres.find((x) => normalizarTexto(x.marcaModelo ?? '') === normalizarTexto(e.marcaModelo ?? '') && (e.placas ? x.placas === null : true)));
  }
  return { pares, libres };
}
const accionVehiculo = (e: VehiculoLista, v: VehiculoLista | undefined): Accion =>
  !v ? 'nueva' : (e.marcaModelo ?? v.marcaModelo) === v.marcaModelo && (e.placas ?? v.placas) === v.placas ? 'sinCambios' : 'actualizada';

/** Importación de calles, titulares, vehículos y TAGs desde la plantilla (REQ-39 a REQ-43, REQ-45, REQ-101, REQ-127, REQ-128). */
interface CambioCelular {
  id: string;
  anterior: string | null;
  nuevo: string;
}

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

  async vistaPrevia(datos: Buffer, nombre: string, hojaCsv?: string): Promise<{ id: string; noNormalizadas: (Resumen['noNormalizadas'][number] & { nombre?: string })[] } & Resumen> {
    const s = this.contexto.sesion();
    const filas = await leerArchivo(datos, nombre, hojaCsv);
    // Antes de leer lo guardado: si otra se confirma mientras tanto, esta ya nace vieja.
    const confirmadasAntes = await this.m.countBy(Importacion, { privadaId: this.privadaId, estado: 'confirmada' });
    const { resumen, plan, noCoinciden } = await this.analizar(filas);
    const id = (await this.m.insert(Importacion, ({
      empresaId: s.empresaId as string, privadaId: this.privadaId, archivoNombre: nombre, archivoSha256: createHash('sha256').update(datos).digest('hex'),
      estado: 'vista_previa', conteos: resumen.conteos as unknown as Record<string, unknown>, resultado: { resumen, plan, noCoinciden, confirmadasAntes } as unknown as Record<string, unknown>,
      creadaPor: s.usuarioId, creadoPor: s.usuarioId,
    }) as object)).identifiers[0].id as string;
    await this.bitacora.registrar({ entidad: 'importacion', entidadId: id, privadaId: this.privadaId, accion: 'vista_previa', despues: { archivo: nombre, ...resumen.conteos, ...(resumen.historial ? { historial: bitacoraHistorial(resumen.historial) } : {}) } });
    // El nombre va solo en esta respuesta: `ver` no deja bitácora y el resumen guardado no lo lleva.
    const nombres = new Map(noCoinciden.map((x) => [x.fila, x.nombre]));
    return { id, ...resumen, noNormalizadas: resumen.noNormalizadas.map((x) => ({ ...x, nombre: nombres.get(x.fila) })) };
  }

  async ver(id: string): Promise<{ id: string; estado: string; archivoNombre: string; creadaEn: string; confirmadaEn: string | null; conteos: ConteosResumen } & Partial<Resumen>> {
    const i = await this.m.findOneBy(Importacion, { id, privadaId: this.privadaId });
    if (!i) throw new ErrorApi(404, 'NO_ENCONTRADO', 'No se encontró lo que buscas.');
    const resumen = (i.resultado as { resumen?: Resumen } | null)?.resumen;
    return { id: i.id, estado: i.estado, archivoNombre: i.archivoNombre, creadaEn: i.creadoEn.toISOString(), confirmadaEn: i.confirmadaEn?.toISOString() ?? null, conteos: i.conteos as unknown as ConteosResumen, ...resumen };
  }

  async catalogo(): Promise<Buffer> {
    const p = await this.m.findOneByOrFail(Privada, { id: this.privadaId });
    const filas: FilaCatalogo[] = await this.m.query(
      `SELECT o.nombre AS colonia, c.nombre AS calle, e.nombre AS edificio, u.interior AS departamento, u.id AS domicilio_id, o.id AS colonia_id, c.id AS calle_id, e.id AS edificio_id
       FROM unidades u JOIN calles c ON c.id = u.calle_id LEFT JOIN colonias o ON o.id = c.colonia_id LEFT JOIN edificios e ON e.id = u.edificio_id
       WHERE u.privada_id = $1 AND u.estado = 'activa'`, [this.privadaId],
    );
    const orden = new Intl.Collator('es', { numeric: true });
    const de = (f: FilaCatalogo) => [f.colonia ?? '', f.calle, f.edificio ?? '', f.departamento];
    filas.sort((a, b) => de(a).reduce((r, x, i) => r || orden.compare(x, de(b)[i]), 0));
    return escribirCatalogo(filas, p.nombre, hoyEnZona(p.zonaHoraria, this.config.keyloopHoy));
  }

  /** Las filas que no entraron por su domicilio, para descargarlas. Tiene nombres: queda en la bitácora quién la bajó. */
  async noCoinciden(id: string): Promise<NoCoincide[]> {
    const i = await this.m.findOneBy(Importacion, { id, privadaId: this.privadaId });
    const lista = (i?.resultado as { noCoinciden?: NoCoincide[] } | null | undefined)?.noCoinciden;
    if (!lista) throw new ErrorApi(404, 'NO_ENCONTRADO', 'No se encontró lo que buscas.');
    await this.bitacora.registrar({ entidad: 'importacion', entidadId: id, privadaId: this.privadaId, accion: 'exportar', despues: { lista: 'no_coinciden', filas: lista.length } });
    return lista;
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

  private async analizar(filas: FilaLeida[]): Promise<{ resumen: Resumen; plan: Plan; noCoinciden: NoCoincide[] }> {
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

    const [colonias, calles, edificios, unidades, titulares, tags, vehiculos, conCobros] = await Promise.all([
      this.m.find(Colonia, { where: { privadaId: this.privadaId } }),
      this.m.find(Calle, { where: { privadaId: this.privadaId } }), // las calles en baja no se reutilizan (spec 004, R-1): `CatalogoDomicilios`
      this.m.find(Edificio, { where: { privadaId: this.privadaId } }),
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
    const catalogo = new CatalogoDomicilios({ colonias, calles, edificios, unidades });
    const unidadesDb = new Map(unidades.filter((u) => u.estado === 'activa').map((u) => [u.clave, u])); // la clave solo es única entre las activas
    const edificiosDb = new Map(edificios.map((e) => [e.id, e.nombre]));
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

    const plan: Plan = { calles: [], unidades: [], titulares: [], vehiculos: [], tags: [] };

    // Calles y domicilios (spec 058, E2): el catálogo del archivo. Lo que ya existe conserva su id; lo que falte en el archivo no se toca.
    const filasDomicilios = por('Domicilios');
    catalogo.anotarColonias(por('Calles'), 'nombre');
    catalogo.anotarColonias(filasDomicilios, 'calle');
    const vistasCalle = new Set<string>();
    for (const f of por('Calles')) {
      const nombre = vacio(f.v.nombre);
      const clave = vacio(f.v.clave_corta);
      if (!nombre) { contar(f.hoja, 'conError'); falla(f, 'nombre', 'El nombre es obligatorio.'); continue; }
      if (!clave || !/^[A-Za-z0-9]{1,10}$/.test(clave)) { contar(f.hoja, 'conError'); falla(f, 'clave_corta', 'La clave corta son de 1 a 10 letras o números.'); continue; }
      const k = `${normalizarTexto(f.v.colonia ?? '')}|${normalizarTexto(nombre)}`;
      if (vistasCalle.has(k)) { contar(f.hoja, 'conError'); falla(f, 'nombre', 'La calle está repetida en el archivo.'); continue; }
      vistasCalle.add(k);
      const r = catalogo.calleDeHoja(nombre, clave.toUpperCase(), f.v.colonia ?? '');
      if (typeof r !== 'string') { contar(f.hoja, 'conError'); falla(f, r.columna === 'calle' ? 'nombre' : r.columna, r.motivo); continue; }
      cuenta(f, r);
    }
    this.domiciliosDelArchivo(filasDomicilios, catalogo, { falla, avisa, contar, cuenta });
    plan.calles = catalogo.planCalles;
    const claveDeCalle = (norm: string): string | undefined => catalogo.calleUnica(norm)?.clave;

    // Titulares. La identidad (REQ-128): por clave y, si no existe, por el ancla de sus TAGs.
    const numerosPorClave = new Map<string, string[]>();
    const tagsPorClave = new Map<string, string[]>(); // los que trae el archivo, existan o no
    for (const f of por('Tags')) {
      const clave = vacio(f.v.titular);
      const numero = vacio(f.v.numero);
      if (clave && numero) tagsPorClave.set(clave, [...(tagsPorClave.get(clave) ?? []), numero]);
      if (clave && numero && tagsDb.has(numero)) numerosPorClave.set(clave, [...(numerosPorClave.get(clave) ?? []), numero]);
    }
    const noNormalizadas: Resumen['noNormalizadas'] = [];
    const clavesVistas = new Set<string>();
    const titularesUsados = new Set<string>();
    const queCambian: TitularQueCambia[] = [];
    const conservan = await datosQueConservan(this.m, this.privadaId);
    const enElArchivo = new Map<string, number>();
    for (const f of por('Titulares')) {
      const c = celularVisible(normalizarCelular(f.v.celular));
      if (c) enElArchivo.set(c, (enElArchivo.get(c) ?? 0) + 1);
    }
    const unidadPorId = new Map(unidades.map((u) => [u.id, u]));
    const nombreCalle = new Map([...calles.filter((c) => c.estado === 'activa').map((c) => [c.nombreNorm, c.nombre] as const), ...plan.calles.map((c) => [c.nombreNorm, c.nombre] as const)]);
    const callePorId = new Map(calles.map((c) => [c.id, c.nombreNorm]));
    /** La dirección de una casa, del sistema o del archivo; sin su calle a la mano, su clave. */
    const direccionDe = (clave: string | null): string | null => {
      if (clave === null) return null;
      const u = unidadesDb.get(clave);
      const nueva = unidadesNuevas.get(clave);
      const calle = nombreCalle.get((u ? callePorId.get(u.calleId) : nueva?.calleNorm) ?? '');
      return calle ? domicilio(calle, (u ? u.edificioId && edificiosDb.get(u.edificioId) : nueva?.edificio) || null, (u ?? nueva)?.interior ?? '') : clave;
    };
    const unidadesNuevas = catalogo.planUnidades;
    const noCoinciden: NoCoincide[] = [];
    /** Claves cuya fila no entró por su domicilio: tampoco entran sus vehículos ni sus TAGs, aunque la persona ya exista. */
    const rechazadas = new Set<string>();
    const titularesValidos = new Map<string, { tipo: string; existenteId: string | null }>(); // claveExterna -> tipo que tendrá y titular de Keyloop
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
      let unidadId: string | null = null;
      const direccion = [v.colonia, v.calle, v.edificio, v.interior].filter((x) => vacio(x)).join(' / ');
      const sinDomicilio = noNormalizadas.length;
      const rechaza = (columna: Rechazo['columna'], motivo: string, enLista = motivo) => {
        noNormalizadas.push({ fila: f.fila, direccion, motivo: enLista });
        falla(f, columna, motivo);
      };
      // Solo el residente exige su domicilio (REQ-52, REQ-112). En los demás tipos la unidad es opcional: sin calle e interior se importa sin domicilio.
      const domicilioCompleto = vacio(v.calle) && normalizarInterior(v.interior ?? '') !== '';
      const domicilioId = vacio(v.domicilio_id);
      // Spec 058 (E2): con id, o en una privada con colonias, el domicilio debe estar en el catálogo. Sin colonias, lo de siempre: crea la casa que falta.
      const estricto = domicilioId !== null || vacio(v.colonia) !== null || catalogo.conColonias;
      const tomar = (casa: NodoCasa | Rechazo) => {
        if (esRechazo(casa)) return rechaza(casa.columna, casa.motivo);
        unidadClave = casa.clave;
        unidadId = casa.id;
      };
      if (domicilioId !== null) tomar(catalogo.porDomicilioId(domicilioId, v as unknown as Textos));
      else {
        if (tipo !== 'residente' && !domicilioCompleto && (vacio(v.calle) || vacio(v.interior))) {
          avisa(f, vacio(v.calle) ? 'interior' : 'calle', "Sin calle y depto o casa completos: se importa sin domicilio.");
        }
        if (tipo === 'residente' || domicilioCompleto) {
          const claveCalle = vacio(v.calle) ? claveDeCalle(normalizarTexto(v.calle)) : undefined;
          if (!vacio(v.calle)) rechaza('calle', 'Un residente necesita su calle.', 'Falta la calle.');
          else if (!estricto && !claveCalle) rechaza('calle', 'La calle no está en el catálogo.');
          else if (normalizarInterior(v.interior ?? '') === '') rechaza('interior', 'El depto o casa es obligatorio.', 'Falta el depto o casa.');
          else if (estricto) tomar(catalogo.porTextos(v as unknown as Textos));
          else {
            const { clave, busqueda } = derivarUnidad({ nombre: v.calle, claveCorta: claveCalle as string }, v.edificio, v.interior);
            unidadClave = clave;
            unidadId = unidadesDb.get(clave)?.id ?? null;
            if (unidadId === null && !unidadesNuevas.has(clave)) {
              catalogo.crearComoAntes({ clave, calleNorm: normalizarTexto(v.calle), edificio: vacio(v.edificio), interior: v.interior.trim(), busqueda });
            }
          }
        }
      }
      if (noNormalizadas.length > sinDomicilio) {
        noCoinciden.push({ fila: f.fila, clave: claveExterna, nombre: v.nombre.trim(), domicilio: direccion, domicilioId, motivo: noNormalizadas[sinDomicilio].motivo, tags: tagsPorClave.get(claveExterna) ?? [] });
        if (estricto && !titularesValidos.has(claveExterna)) rechazadas.add(claveExterna);
      }
      // Identidad: clave, y si no existe en Keyloop, el titular dueño de sus TAGs.
      let previo = titularesDb.get(claveExterna);
      let porTag: string | null = null; // el TAG por el que se le reconoció
      if (!previo && errores.length === antes) {
        const duenos = new Set((numerosPorClave.get(claveExterna) ?? []).map((n) => (tagsDb.get(n) as Tag).titularId));
        if (duenos.size > 1) falla(f, 'clave_externa', 'Sus TAGs están en varios titulares del sistema: revisa la agrupación.');
        else if (duenos.size === 1) {
          previo = titularPorId.get([...duenos][0]);
          porTag = (numerosPorClave.get(claveExterna) as string[])[0];
        }
      }
      if (previo && errores.length === antes && titularesUsados.has(previo.id)) falla(f, 'clave_externa', `Otra fila del archivo ya corresponde a ${previo.nombre}, que ya está en el sistema.`);
      const casaPrevia = previo?.unidadId ? unidadPorId.get(previo.unidadId) : undefined;
      // Otra casa activa puede tener la misma clave que la suya en baja: son distintas.
      const unidadPrevia = casaPrevia ? (casaPrevia.estado === 'activa' ? casaPrevia.clave : `${casaPrevia.clave} (dada de baja)`) : null;
      const enBaja = previo?.estado === 'baja';
      const conserva = (previo && conservan.get(previo.id)) ?? [];
      const tagAjeno = previo && !porTag ? (numerosPorClave.get(claveExterna) ?? []).find((n) => (tagsDb.get(n) as Tag).titularId !== previo?.id) ?? null : null;
      // Spec 046: hoy solo avisa y la fila se importa. Si se decide no dejarla importar, basta cambiar `avisa` por `falla`.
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

      // SCRUM-84: importar no puede preguntar si es la misma persona: quien ya usa el portal conserva su número.
      const anterior = previo?.tipo === 'residente' && previo.estado === 'activo' ? celularVisible(previo.celular) : null;
      if (previo && celular !== null && anterior !== null && celular !== anterior && (await cuentaDeTitular(this.m, previo.id)) !== null) {
        celular = null;
        avisa(f, 'celular', 'Ya usa el portal: cambia su teléfono en su ficha.');
      }
      // SCRUM-84: un número en uso no detiene la importación; solo avisa, y no le abre a nadie la cuenta del portal de otro.
      const suyo = celularVisible(previo?.celular);
      if (celular !== null && celular !== suyo && !enBaja) {
        const otros = await titularesConCelular(this.m, this.privadaId, [celular], previo?.id);
        if (otros.length > 0 && suyo !== null) {
          avisa(f, 'celular', 'Ese número ya está en uso: conserva el que ya tiene.');
          celular = null;
        } else if (await this.usaElPortal(otros)) {
          avisa(f, 'celular', `El número ${celular} ya está en uso: se importa ${exige ? 'con teléfono provisional' : 'sin teléfono'}. Captúralo en su ficha cuando esté libre.`);
          celular = null;
        } else if (otros.length > 0) {
          avisa(f, 'celular', 'Ese número ya está en uso: los dos titulares lo van a compartir.');
        }
      }
      if (celular !== null && (enElArchivo.get(celular) ?? 0) > 1) avisa(f, 'celular', 'El número se repite en el archivo.');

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
        ...delArchivo, unidadId, unidadClave: casa, conFactura: final.conFactura, existenteId: previo?.id ?? null, tipo, busqueda: normalizarTexto(`${final.nombre} ${final.razonSocial ?? ''} ${final.alumno ?? ''} ${final.celular ?? ''}`), accion: 'nueva',
      } as PlanTitular;
      if (previo) {
        const { campos, otrosDatos } = camposQueCambian(actual, final);
        const cambia = campos.length + otrosDatos.length > 0;
        fila.accion = cambia ? 'actualizada' : 'sinCambios';
        const ver = (x: ValoresTitular) =>
          Object.fromEntries(CAMPOS_IMPORTADOS.filter((c) => c.detalle).map(({ campo }) => [campo, campo === 'casa' ? direccionDe(x.casa as string | null) : x[campo]])) as DatosTitular;
        if (cambia) queCambian.push({ titularId: previo.id, fila: f.fila, reconocidoPor: porTag ? 'tag' : 'clave', tag: porTag, tagAjeno, otraPersona: aviso !== null, enBaja, campos, otrosDatos, conserva, antes: ver(actual), despues: ver(final) });
      }
      cuenta(f, fila.accion);
      titularesValidos.set(claveExterna, { tipo: previo?.tipo ?? tipo, existenteId: previo?.id ?? null });
      plan.titulares.push(fila);
    }
    Object.assign(plan, catalogo.plan());
    const existeTitular = (clave: string): boolean => titularesValidos.has(clave) || (titularesDb.has(clave) && !rechazadas.has(clave));
    const sinTitular = (clave: string): string => (rechazadas.has(clave) ? 'Su titular no entró: revisa su domicilio.' : 'El titular no está en el archivo ni en el sistema.');
    const tipoTitular = (clave: string): string => titularesValidos.get(clave)?.tipo ?? titularesDb.get(clave)?.tipo ?? 'residente';
    /** El titular de Keyloop de una clave del archivo (nulo si es nuevo). */
    const idDeClave = (clave: string): string | null => (titularesValidos.has(clave) ? titularesValidos.get(clave)?.existenteId ?? null : titularesDb.get(clave)?.id ?? null);

    // Vehículos: primero se validan, después se emparejan por titular (placas y, si no hay, titular, marca y orden; REQ-128).
    const vistos = new Set<string>();
    const entradas = new Map<string, { f: FilaLeida; marcaModelo: string | null; placas: string | null }[]>();
    for (const f of por('Vehiculos')) {
      const titular = vacio(f.v.titular) as string;
      if (!existeTitular(titular)) { contar(f.hoja, 'conError'); falla(f, 'titular', sinTitular(titular)); continue; }
      const marca = vacio(f.v.marca_modelo);
      const placas = vacio(f.v.placas);
      if (!marca && !placas) { avisa(f, 'marca_modelo', 'El vehículo no trae marca ni placas: no se importa.'); continue; }
      if (placas) {
        const k = `${titular}|${placasNorm(placas)}`;
        if (vistos.has(k)) { contar(f.hoja, 'conError'); falla(f, 'placas', 'El vehículo está repetido en el archivo.'); continue; }
        vistos.add(k);
      }
      entradas.set(titular, [...(entradas.get(titular) ?? []), { f, marcaModelo: marca, placas }]);
    }
    const finales = new Map<string, (VehiculoLista & { id: string | null })[]>(); // los vehículos que tendrá cada titular del archivo
    for (const [titular, lista] of entradas) {
      const { pares, libres } = emparejarVehiculos(lista, vehiculosDeTitular.get(idDeClave(titular) ?? '') ?? []);
      const resultado: (VehiculoLista & { id: string | null })[] = [];
      for (const e of lista) {
        const v = pares.get(e);
        const accion = accionVehiculo(e, v);
        cuenta(e.f, accion);
        plan.vehiculos.push({ titular, marcaModelo: e.marcaModelo, placas: e.placas, existenteId: v?.id ?? null, accion });
        resultado.push({ id: v?.id ?? null, marcaModelo: e.marcaModelo ?? v?.marcaModelo ?? null, placas: e.placas ?? v?.placas ?? null });
      }
      finales.set(titular, [...resultado, ...libres.map((v) => ({ id: v.id, marcaModelo: v.marcaModelo, placas: v.placas }))]);
    }
    const vehiculosFinales = (titular: string): (VehiculoLista & { id: string | null })[] =>
      finales.get(titular) ?? (vehiculosDeTitular.get(idDeClave(titular) ?? '') ?? []).map((v) => ({ id: v.id, marcaModelo: v.marcaModelo, placas: v.placas }));

    // TAGs
    const numerosVistos = new Set<string>();
    const resumenTags: Resumen['tags'] = [];
    const totalesExcel: Record<string, number> = {};
    const totalesKeyloop: Record<string, number> = {};
    const especialesConCobro: FilaLeida[] = [];
    for (const f of por('Tags')) {
      const numero = vacio(f.v.numero) as string;
      const titular = vacio(f.v.titular) as string;
      const antes = errores.length;
      if (!/^\d{8}$/.test(numero)) falla(f, 'numero', 'El TAG debe tener exactamente 8 dígitos.');
      else if (numerosVistos.has(numero)) falla(f, 'numero', 'El TAG está repetido en el archivo.');
      numerosVistos.add(numero);
      if (!existeTitular(titular)) falla(f, 'titular', sinTitular(titular));
      let pagadoHasta: string | null = null;
      if (vacio(f.v.pagado_hasta)) {
        const crudo = f.v.pagado_hasta.trim();
        if (/^\d{4}-(0[1-9]|1[0-2])(-\d{2})?$/.test(crudo)) pagadoHasta = normalizarMes(crudo);
        else falla(f, 'pagado_hasta', 'El pagado hasta debe ser AAAA-MM.');
      }
      const estatus = vacio(f.v.estatus)?.toUpperCase() ?? null;
      if (estatus && !ESTATUS_CONOCIDOS.includes(estatus)) falla(f, 'estatus', `El estatus debe ser ${ESTATUS_CONOCIDOS.join(', ')}.`);
      // Spec 041: un número bloqueado no se entrega, tampoco por importación: primero se quita el bloqueo.
      if (bloqueados.has(numero)) falla(f, 'numero', `Está bloqueado (${TEXTO_MOTIVO[bloqueados.get(numero) as MotivoBloqueo]}). Quita el bloqueo en Inventario.`);
      // Un TAG de esta misma persona que ya se devolvió no se le vuelve a dar por reimportar: se conserva. Con otra persona, manda el archivo.
      const suelto = existeTitular(titular) && sueltosDb.get(numero)?.titularId === idDeClave(titular) ? sueltosDb.get(numero) : undefined;
      const previo = tagsDb.get(numero) ?? suelto;
      if (previo && existeTitular(titular) && idDeClave(titular) !== previo.titularId && errores.length === antes) {
        falla(f, 'numero', `El TAG ya pertenece a ${titularPorId.get(previo.titularId)?.nombre ?? 'otro titular'}.`);
      }
      const placas = vacio(f.v.placas);
      const marca = vacio(f.v.marca_modelo);
      const vehiculosDelTitular = existeTitular(titular) ? vehiculosFinales(titular) : [];
      if (placas && errores.length === antes && !elegirVehiculo(vehiculosDelTitular, placas, null)) {
        falla(f, 'placas', 'Las placas no corresponden a un vehículo del titular.');
      }
      if (errores.length > antes) { contar(f.hoja, 'conError'); continue; }
      const vehiculoLiga = elegirVehiculo(vehiculosDelTitular, placas, marca) !== undefined;
      if (!placas && marca && !vehiculoLiga) avisa(f, 'marca_modelo', `La marca ${marca} no identifica un solo vehículo sin placas del titular: el TAG se importa sin vehículo.`);

      const estadoAdminArchivo = estatus ? estadoAdminDesdeEstatus(estatus) : (previo?.estadoAdmin as 'activo' | 'cancelado' | undefined) ?? 'activo';
      const previoPagado = previo?.pagadoHasta?.slice(0, 7) ?? null;
      const cambiaCobro = previo !== undefined && (previoPagado !== pagadoHasta || previo.estadoAdmin !== estadoAdminArchivo);
      const conCobros = previo !== undefined && tagsConCobros.has(previo.id);
      // Un TAG existente solo puede pasar a sin cobro (mismas condiciones que `marcarSinCobro`); nunca vuelve a cobrarse por importar.
      const tipoSinCobro = tiposSinCobro.has(tipoTitular(titular));
      const pasaASinCobro = previo !== undefined && !previo.sinCobro && tipoSinCobro && !conCobros && estadoAdminArchivo !== 'cancelado';
      const otrosCambios = previo !== undefined && ((previo.estatusExcel ?? null) !== estatus || (previo.vehiculoId === null && vehiculoLiga));
      let accion: AccionTag;
      if (!previo) accion = 'nueva';
      else if (suelto) accion = 'conservado';
      else if (cambiaCobro && conCobros) accion = 'conservado'; // tiene cobros en Keyloop: manda Keyloop (P-OPC-7)
      else accion = !cambiaCobro && !pasaASinCobro && !otrosCambios ? 'sinCambios' : 'actualizada';
      if (suelto) avisa(f, 'numero', `El TAG ${numero} ya se devolvió en Inventario: se conserva así.`);
      if (accion === 'nueva' && sueltosDb.has(numero)) {
        avisa(f, 'numero', `El TAG ${numero} lo tuvo ${titularPorId.get((sueltosDb.get(numero) as Tag).titularId)?.nombre ?? 'otra persona'} y se devolvió: al importarlo queda asignado a esta persona.`);
      }
      const conservado = accion === 'conservado';
      const estadoAdmin = conservado ? (previo?.estadoAdmin as 'activo' | 'cancelado') : estadoAdminArchivo;
      // Spec 046: un TAG cancelado puede estar perdido o ser robado. Solo avisa: el archivo sigue mandando.
      if (previo?.estadoAdmin === 'cancelado' && estadoAdmin === 'activo') {
        avisa(f, 'estatus', `El TAG ${numero} de ${titularPorId.get(previo.titularId)?.nombre ?? 'otro titular'} está cancelado${previo.motivoEstado ? ` (${previo.motivoEstado})` : ''}. Al importar, vuelve a servir.`);
      }
      const pagadoFinal = conservado ? previoPagado : pagadoHasta;
      cuenta(f, accion);
      plan.tags.push({ numero, titular, placas, marcaModelo: marca, pagadoHasta, estatus, estadoAdmin: estadoAdminArchivo, motivoEstado: estatus ? motivoDesdeEstatus(estatus) : null, accion, ...(suelto ? { yaDevuelto: true } : {}), ...(previo?.estadoAdmin === 'cancelado' && estadoAdmin === 'activo' ? { reactiva: true } : {}), ...(pasaASinCobro && !cambiaCobro && !otrosCambios ? { soloSinCobro: true } : {}) });
      // REQ-101: el estado que calcula Keyloop junto al capturado; SACAR y CANCELAR son estados administrativos, no de cobranza.
      const entradaEstado = { pagadoHasta: pagadoFinal, sinCobro: previo ? previo.sinCobro || pasaASinCobro : tipoSinCobro, hoy, mesesGracia: p.mesesGracia, diasAviso: p.diasAviso, diaInicio: p.diaInicioPeriodo, diasParaPagar: p.diasParaPagar };
      if (tipoTitular(titular) === 'personal_especial' && !tipoSinCobro && !entradaEstado.sinCobro && estadoAdmin !== 'cancelado') especialesConCobro.push(f);
      const estadoKeyloop = estadoCobranza(entradaEstado);
      const comparable = estatus !== null && ['OK', 'AVISAR', 'MOROSO', 'SUSPENDER'].includes(estatus);
      const etiqueta = suspension(entradaEstado);
      if (estatus) totalesExcel[estatus] = (totalesExcel[estatus] ?? 0) + 1;
      const columna = estadoParaTotales(estatus, estadoKeyloop, etiqueta);
      totalesKeyloop[columna] = (totalesKeyloop[columna] ?? 0) + 1;
      resumenTags.push({ numero, titular, pagadoHasta: pagadoFinal, estadoKeyloop, estatusExcel: estatus, diferencia: comparable && !coincideEstatusExcel(estatus, estadoKeyloop, etiqueta), estadoAdmin, accion: suelto ? 'sinCambios' : accion });
    }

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
      // A quien no entró por su domicilio tampoco se le cambia el historial de sus TAGs.
      const idsRechazados = new Set([...rechazadas].map((c) => titularesDb.get(c)?.id));
      const fuera = new Set([...[...rechazadas].flatMap((c) => tagsPorClave.get(c) ?? []).filter((n) => !tagsDelArchivo.has(n)), ...tags.filter((t) => idsRechazados.has(t.titularId)).map((t) => t.numero)]);
      const v = validarHistorial(filasHistorial.map((f) => ({ fila: f.fila, tag: f.v.tag, mes: f.v.mes, meses: f.v.meses_pagados })), (n) => !fuera.has(n) && (tagsDb.has(n) || tagsDelArchivo.has(n)));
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
        omitidas: { traslape: ch.traslape, ...v.omitidas },
        tagsInexistentes: [...v.inexistentes.keys()].slice(0, TOPE_INEXISTENTES), tagsInexistentesTotal: v.inexistentes.size,
      };
    }

    // Los TAGs que de verdad quedaron fuera.
    const entran = new Set(plan.tags.map((t) => t.numero));
    for (const x of noCoinciden) x.tags = x.tags.filter((n) => !entran.has(n));

    const conteos: ConteosResumen = { nuevas: 0, actualizadas: 0, sinCambios: 0, conError: 0, conAdvertencia: 0, conservados: resumenTags.filter((t) => t.accion === 'conservado').length };
    for (const c of Object.values(porHoja)) (['nuevas', 'actualizadas', 'sinCambios', 'conError'] as const).forEach((k) => (conteos[k] += c[k]));
    // Las advertencias de una fila con error no cuentan: esa fila no se importa.
    const llave = (x: ErrorFila) => `${x.hoja}|${x.fila}`;
    const conError = new Set(errores.map(llave));
    const advertenciasValidas = advertencias.filter((x) => !conError.has(llave(x)));
    conteos.conAdvertencia = new Set(advertenciasValidas.map(llave)).size;
    const resumen: Resumen = {
      conteos, porHoja, errores, advertencias: advertenciasValidas, unidadesNuevas: plan.unidades.map((u) => u.clave), noNormalizadas, noCoinciden: noCoinciden.length,
      ...(filasDomicilios.length > 0 ? { domicilios: catalogo.resumen() } : {}), tags: resumenTags,
      diferenciasEstatus: { porTag: resumenTags.filter((t) => t.diferencia).length, totales: { excel: totalesExcel, keyloop: totalesKeyloop } },
      titularesNuevos: plan.titulares.filter((t) => t.accion === 'nueva').length,
      titularesQueCambian: { total: queCambian.length, otraPersona: queCambian.filter((t) => t.otraPersona).length, lista: queCambian },
      ...(historial ? { historial } : {}),
    };
    return { resumen, plan, noCoinciden };
  }

  /** La hoja Domicilios (spec 058, E2): colonia, calle, edificio y casa, sin adivinar ni reactivar. */
  private domiciliosDelArchivo(
    filas: readonly FilaLeida[], catalogo: CatalogoDomicilios,
    x: { falla: (f: FilaLeida, c: string, m: string) => boolean; avisa: (f: FilaLeida, c: string, m: string) => void; contar: (h: Hoja, c: keyof Conteos) => void; cuenta: (f: FilaLeida, a: Accion) => void },
  ): void {
    const usaColonias = catalogo.conColonias || filas.some((f) => vacio(f.v.colonia));
    const edificioDe = (v: Record<string, string>) => `${normalizarTexto(v.colonia)}|${normalizarTexto(v.calle)}|${normalizarEdificio(v.edificio)}`;
    const dentroDe = (v: Record<string, string>): boolean | null | undefined => {
      const t = normalizarTexto(v.dentro_fraccionamiento);
      return t === '' ? null : SI.has(t) ? true : NO.has(t) ? false : undefined;
    };
    // «Dentro del fraccionamiento» es del edificio: si el archivo dice las dos cosas, no se elige una.
    const dichos = new Map<string, Set<boolean>>();
    for (const { v } of filas) {
      const d = dentroDe(v);
      if (typeof d === 'boolean') dichos.set(edificioDe(v), (dichos.get(edificioDe(v)) ?? new Set()).add(d));
    }
    const vistas = new Set<string>();
    let avisoDentro = false;
    const avisadas = new Set<string>();
    for (const f of filas) {
      const { v } = f;
      const rechazo = ((): Rechazo | null => {
        if (!vacio(v.calle)) return { columna: 'calle', motivo: 'La calle es obligatoria.' };
        if (normalizarInterior(v.interior) === '') return { columna: 'interior', motivo: 'El depto o casa es obligatorio.' };
        const k = `${edificioDe(v)}|${normalizarInterior(v.interior)}`;
        if (vistas.has(k)) return { columna: 'interior', motivo: 'El domicilio está repetido en el archivo.' };
        vistas.add(k);
        if (dentroDe(v) === undefined) return { columna: 'dentro_fraccionamiento', motivo: 'Dentro del fraccionamiento es Sí o No.' };
        const conEdificio = normalizarEdificio(v.edificio) !== '';
        if (conEdificio && (dichos.get(edificioDe(v))?.size ?? 0) > 1) return { columna: 'dentro_fraccionamiento', motivo: 'El archivo trae Sí y No para el mismo edificio.' };
        const r = catalogo.domicilioDeHoja(v as unknown as Textos, dentroDe(v) as boolean | null, usaColonias);
        if (esRechazo(r)) return r;
        x.cuenta(f, r.accion);
        if (!conEdificio && dentroDe(v) !== null && !avisoDentro) {
          avisoDentro = true;
          x.avisa(f, 'dentro_fraccionamiento', 'Dentro del fraccionamiento se guarda en el edificio: en las casas sin edificio no se guarda.');
        }
        if (r.calleEnBaja && !avisadas.has(normalizarTexto(v.calle))) {
          avisadas.add(normalizarTexto(v.calle));
          x.avisa(f, 'calle', 'Hay una calle con ese nombre dada de baja: no se reactiva, se crea otra.');
        }
        return null;
      })();
      if (!rechazo) continue;
      x.contar(f.hoja, 'conError');
      x.falla(f, rechazo.columna, rechazo.motivo);
    }
  }

  // --- confirmar: una sola transacción (la de la petición), por lotes ---

  /** SCRUM-84: los residentes activos a los que la vista previa les cambia el celular, con el que tienen hoy (lectura sin bloquear). */
  private async cambiosDeCelular(importacionId: string): Promise<CambioCelular[]> {
    const imp = await this.m.findOneBy(Importacion, { id: importacionId, privadaId: this.privadaId });
    if (!imp || imp.estado !== 'vista_previa') return []; // `confirmar` responde el error
    const { plan } = imp.resultado as unknown as { plan: Plan };
    const nuevos = new Map(plan.titulares.flatMap((t) => (t.existenteId && t.celular && t.accion !== 'sinCambios' ? [[t.existenteId, t.celular] as const] : [])));
    if (nuevos.size === 0) return [];
    const actuales = await this.m.find(Titular, { where: { id: In([...nuevos.keys()]), privadaId: this.privadaId, tipo: 'residente', estado: 'activo' } });
    return actuales.flatMap((t) => {
      const anterior = celularVisible(t.celular);
      const nuevo = nuevos.get(t.id) as string;
      return anterior === nuevo ? [] : [{ id: t.id, anterior, nuevo }];
    });
  }

  /**
   * SCRUM-84: bloquea (FOR UPDATE, por id) a quienes cambian de celular. Si alguno activó el portal después de la vista previa, conserva su número.
   * Devuelve a los que sí cambian.
   */
  private async tomarCelulares(plan: Plan, cambios: readonly CambioCelular[]): Promise<CambioCelular[]> {
    if (cambios.length === 0) return [];
    const filas = await this.m.createQueryBuilder(Titular, 't').setLock('pessimistic_write').where('t.id IN (:...ids) AND t.privadaId = :p', { ids: cambios.map((c) => c.id), p: this.privadaId }).orderBy('t.id').getMany();
    const porId = new Map(filas.map((t) => [t.id, t]));
    const mueven: CambioCelular[] = [];
    for (const c of cambios) {
      const actual = porId.get(c.id) as Titular;
      if (celularVisible(actual.celular) !== c.anterior) throw new ErrorApi(409, 'TITULAR_CAMBIO', 'Un titular cambió mientras se importaba. Vuelve a confirmar.');
      if ((await cuentaDeTitular(this.m, c.id)) === null) {
        mueven.push(c);
        continue;
      }
      for (const t of plan.titulares.filter((x) => x.existenteId === c.id)) {
        t.celular = null;
        t.busqueda = normalizarTexto(`${t.nombre} ${t.razonSocial ?? actual.razonSocial ?? ''} ${t.alumno ?? actual.alumno ?? ''} ${c.anterior}`);
      }
    }
    return mueven;
  }

  private async usaElPortal(titulares: readonly Titular[]): Promise<boolean> {
    for (const t of titulares) if ((await cuentaDeTitular(this.m, t.id)) !== null) return true;
    return false;
  }

  /**
   * SCRUM-84: entre la vista previa y la confirmación alguien pudo tomar un número. Se aplica la misma regla: quien ya tenía teléfono lo conserva;
   * el nuevo o sin teléfono entra sin él solo si quien lo tiene usa el portal. No toma candados por los números del archivo: son miles.
   */
  private async soltarEnUso(plan: Plan): Promise<void> {
    const escriben = plan.titulares.filter((t) => t.accion !== 'sinCambios' && t.celular);
    if (escriben.length === 0) return;
    const todos = await titularesConCelular(this.m, this.privadaId, [...new Set(escriben.map((t) => t.celular as string))]);
    const porCelular = new Map<string, Titular[]>();
    for (const t of todos) porCelular.set(t.celular as string, [...(porCelular.get(t.celular as string) ?? []), t]);
    const ids = escriben.flatMap((t) => (t.existenteId ? [t.existenteId] : []));
    const previos = new Map((ids.length ? await this.m.find(Titular, { where: { id: In(ids), privadaId: this.privadaId } }) : []).map((t) => [t.id, t]));
    for (const t of escriben) {
      const previo = t.existenteId ? previos.get(t.existenteId) : undefined;
      const suyo = celularVisible(previo?.celular);
      if (t.celular === suyo || previo?.estado === 'baja') continue;
      const otros = (porCelular.get(t.celular as string) ?? []).filter((x) => x.id !== t.existenteId);
      if (otros.length === 0 || (suyo === null && !(await this.usaElPortal(otros)))) continue;
      t.celular = null;
      t.busqueda = normalizarTexto(`${t.nombre} ${t.razonSocial ?? previo?.razonSocial ?? ''} ${t.alumno ?? previo?.alumno ?? ''} ${suyo ?? ''}`);
    }
  }

  /** Con el candado del catálogo tomado: ninguna otra importación se confirmó desde que se leyó lo guardado para esta vista previa. */
  private async exigirVigente(imp: Importacion, confirmadasAntes?: number): Promise<void> {
    const confirmadas = { privadaId: this.privadaId, estado: 'confirmada' };
    const ultima = await this.m.findOne(Importacion, { where: confirmadas, order: { confirmadaEn: 'DESC' }, select: { id: true, archivoNombre: true, confirmadaEn: true } });
    if (!ultima) return;
    // Las vistas previas de antes de este cambio no guardaron el conteo: valen las fechas.
    const vieja = confirmadasAntes === undefined ? (ultima.confirmadaEn as Date) > imp.creadoEn : (await this.m.countBy(Importacion, confirmadas)) !== confirmadasAntes;
    if (vieja) throw DESACTUALIZADA(ultima);
  }

  /**
   * Un vehículo que la vista previa daba por nuevo y la caja registró mientras tanto se empareja con la misma regla, en vez de duplicarse. Los que la
   * vista previa ya había emparejado no se vuelven a usar.
   */
  private async emparejarAlConfirmar(plan: Plan, idsTitular: ReadonlyMap<string, string>): Promise<{ total: number; actualizados: number }> {
    const res = { total: 0, actualizados: 0 };
    const porTitular = new Map<string, PlanVehiculo[]>();
    for (const v of plan.vehiculos.filter((x) => x.accion === 'nueva')) {
      const id = idsTitular.get(v.titular);
      if (id) porTitular.set(id, [...(porTitular.get(id) ?? []), v]);
    }
    if (porTitular.size === 0) return res;
    const usados = new Set(plan.vehiculos.flatMap((v) => v.existenteId ?? []));
    const suyos = new Map<string, Vehiculo[]>();
    for (const v of await this.m.find(Vehiculo, { where: { privadaId: this.privadaId, titularId: In([...porTitular.keys()]) }, order: { creadoEn: 'ASC', id: 'ASC' } })) {
      if (!usados.has(v.id)) suyos.set(v.titularId, [...(suyos.get(v.titularId) ?? []), v]);
    }
    for (const [id, existentes] of suyos) {
      for (const [v, existente] of emparejarVehiculos(porTitular.get(id) as PlanVehiculo[], existentes).pares) {
        Object.assign(v, { existenteId: existente.id, accion: accionVehiculo(v, existente) });
        res.total++;
        if (v.accion === 'actualizada') res.actualizados++;
      }
    }
    return res;
  }

  async confirmar(id: string): Promise<{ id: string; estado: string; conteos: ConteosResumen; omitidos: TagOmitido[] }> {
    const s = this.contexto.sesion();
    // Spec 008 (R-7): la privada FOR SHARE es el primer bloqueo (orden global privada → titular → unidad → TAGs); la modalidad no
    // cambia hasta que termine la importación.
    // SCRUM-84: los candados `cuenta:` de los celulares que cambian van antes que cualquier otro.
    const celulares = await this.cambiosDeCelular(id);
    await bloquearCuentas(this.m, celulares.flatMap((c) => [c.anterior, c.nuevo]));
    // Spec 058: el mismo candado que el alta de domicilios en la caja, también antes que cualquier fila.
    await candadoDomicilios(this.m, this.privadaId);
    const modalidad = await modalidadBloqueada(this.m, this.privadaId);
    const imp = await this.m.createQueryBuilder(Importacion, 'i').setLock('pessimistic_write').where('i.id = :id AND i.privadaId = :p', { id, p: this.privadaId }).getOne();
    if (!imp) throw new ErrorApi(404, 'NO_ENCONTRADO', 'No se encontró lo que buscas.');
    if (imp.estado !== 'vista_previa') throw new ErrorApi(409, 'IMPORTACION_RESUELTA', 'Esta importación ya se confirmó.', { detalles: { estado: imp.estado } });
    const { plan, confirmadasAntes } = imp.resultado as unknown as { plan: Plan; confirmadasAntes?: number };
    await this.exigirVigente(imp, confirmadasAntes);
    const base = { empresaId: s.empresaId as string, privadaId: this.privadaId };
    let lote = 0;
    const lotes = async <T>(items: T[], escribir: (parte: T[]) => Promise<void>) => {
      for (let i = 0; i < items.length; i += LOTE) {
        if (this.fallaSimuladaEnLote !== null && ++lote === this.fallaSimuladaEnLote) throw new Error('Falla simulada al guardar un lote de la importación');
        await escribir(items.slice(i, i + LOTE));
      }
    };
    /** INSERT ... ON CONFLICT con expresiones en el SET (COALESCE: un vacío del archivo no borra lo que ya hay). */
    const upsert = async (tabla: string, columnas: string[], filas: unknown[][], conflicto: string, cambios: string[], predicado?: string) => {
      const params: unknown[] = [];
      const valores = filas.map((fila) => `(${fila.map((x) => { params.push(x); return `$${params.length}`; }).join(', ')})`).join(', ');
      await this.m.query(`INSERT INTO ${tabla} (${columnas.join(', ')}) VALUES ${valores} ON CONFLICT (${conflicto})${predicado ? ` WHERE ${predicado}` : ''} DO UPDATE SET ${cambios.join(', ')}`, params);
    };

    // 1 y 2. Colonias, calles, edificios y casas
    const casaDe = await this.escribirDomicilios(plan, { ...base, usuarioId: s.usuarioId }, lotes);
    const tomados = await this.tomarCelulares(plan, celulares);
    await this.soltarEnUso(plan);
    const mueven = tomados.filter((c) => plan.titulares.some((t) => t.existenteId === c.id && t.celular !== null));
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
            ...t, celular: t.celular ?? (exigeTelefono(t.tipo) ? TELEFONO_PROVISIONAL : null), casa: casaDe(t),
          };
          return [base.empresaId, base.privadaId, t.tipo, t.busqueda, s.usuarioId, id, ...CAMPOS_IMPORTADOS.map((c) => valor[c.campo] ?? null)];
        }),
        'privada_id, clave_externa',
        ['busqueda = EXCLUDED.busqueda', 'actualizado_en = now()', 'actualizado_por = EXCLUDED.creado_por', ...CAMPOS_IMPORTADOS.flatMap(({ columna, guarda }) => ASIGNAR[guarda](columna))],
      ),
    );
    // SCRUM-84: ninguno tiene cuenta en su número anterior; falta limpiar una cuenta huérfana del nuevo, o unirse a la que ya hay.
    for (const c of mueven) {
      const r = await cambiarCelularPortal(this.m, c.id, c.anterior, c.nuevo, false);
      if (r.resultado !== 'sin_cuenta') {
        await this.bitacora.registrar({ entidad: 'titular', entidadId: c.id, privadaId: this.privadaId, accion: 'cambiar_celular_portal', despues: { decision: null, resultado: r.resultado, cuentaId: r.cuentaId, cuentaAnteriorId: r.cuentaAnteriorId, sesionesCerradas: r.sesiones } });
      }
    }
    // FOR SHARE (como el alta de TAGs) antes de leerlos: su tipo real decide `sin_cobro` y qué casas se bloquean, y una conversión en curso no se cuela.
    const delArchivo = new Set([...plan.titulares.map((t) => t.claveExterna), ...plan.tags.map((t) => t.titular)]);
    await this.m.query('SELECT id FROM titulares WHERE privada_id = $1 AND clave_externa = ANY ($2) ORDER BY id FOR SHARE', [this.privadaId, [...delArchivo]]);
    const titularesPrivada = await this.m.find(Titular, { where: { privadaId: this.privadaId } });
    const idsTitular = new Map(titularesPrivada.filter((t) => t.claveExterna).map((t) => [t.claveExterna as string, t.id]));
    const { tipos: tiposSinCobro } = await this.tiposSinCobro();
    const tipoDe = new Map(titularesPrivada.map((t) => [t.id, t.tipo]));
    // Spec 008 (P-14, R-7): en una privada por casa, las casas de los titulares del archivo se bloquean (por id) después de los
    // titulares y antes que los TAGs; al final arrancan con el pagado más reciente de sus TAGs, como al activar el cobro por casa.
    const casas = modalidad === 'por_unidad'
      ? await bloquearUnidades(this.m, this.privadaId, [...new Set(titularesPrivada.filter((t) => t.claveExterna && delArchivo.has(t.claveExterna) && tipoDe.get(t.id) === 'residente' && t.unidadId).map((t) => t.unidadId as string))])
      : [];
    // Spec 058 (E2): las casas de todas las filas siguen activas. Después de los titulares, como en todo el sistema.
    const destino = [...new Set(plan.titulares.map(casaDe).filter((x): x is string => x !== null))];
    const vivas: { estado: string }[] = destino.length ? await this.m.query('SELECT estado FROM unidades WHERE privada_id = $1 AND id = ANY ($2::uuid[]) ORDER BY id FOR SHARE', [this.privadaId, destino]) : [];
    if (vivas.length < destino.length || vivas.some((u) => u.estado !== 'activa')) throw DOMICILIO_CAMBIO();
    // 4. Vehículos: los emparejados se completan (sin borrar), los demás son nuevos
    const yaEstaban = await this.emparejarAlConfirmar(plan, idsTitular);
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
    await registrarImportados(this.m, { ...base, usuarioId: s.usuarioId }, numerosQueEscribe);
    const conCobroAntes = await this.bloquearConCobro(numerosQueEscribe, tiposSinCobro);
    // Un TAG que la vista previa daba por actualizado y se cobró desde entonces queda conservado: la confirmación lo cuenta como tal.
    const aActualizar = plan.tags.filter((t) => t.accion === 'actualizada' && !seOmite.has(t.numero));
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

    if (casas.length > 0) await inicializarCasas(this.m, this.privadaId, casas, s.usuarioId, true);

    // El de uno que se canceló sí se guarda: la asignación es la misma. Los demás omitidos son de otra persona o están bloqueados.
    // 6. Historial (spec 015): al final, ordenado por tag_id y mes, sin tomar `tags` para escritura (D-4, Q-7).
    const omitidasPrevia = (imp.resultado as unknown as { resumen: Resumen }).resumen.historial?.omitidas;
    const historial = plan.historial && omitidasPrevia ? await this.escribirHistorial(plan.historial, omitidasPrevia, id, base, s.usuarioId, lotes, new Set(omitidos.filter((x) => x.motivo !== CANCELADO).map((x) => x.numero))) : null;

    // «Se conservaron porque tienen cobros»: solo los que los tienen. Los omitidos cuentan en `sinCambios` y salen con su motivo.
    const conservados = plan.tags.filter((t) => t.accion === 'conservado' && !seOmite.has(t.numero)).map((t) => t.numero);
    const [{ n: siguenConCobro }]: { n: number }[] = await this.m.query(`SELECT count(*)::int AS n FROM tags WHERE privada_id = $1 AND numero = ANY ($2) AND asignacion_actual AND ${CON_COBROS}`, [this.privadaId, conservados]);
    const previos = (imp.resultado as unknown as { resumen: Resumen }).resumen.conteos;
    const conteos: ConteosResumen = {
      ...previos, nuevas: previos.nuevas - nuevasOmitidas - yaEstaban.total, actualizadas: previos.actualizadas - nuevosConservados - yaNoCambian + cambianAhora + yaEstaban.actualizados,
      sinCambios: previos.sinCambios + nuevosConservados + nuevasOmitidas + yaNoCambian - cambianAhora + yaEstaban.total - yaEstaban.actualizados, conservados: conservadosAhora.size + siguenConCobro,
    };
    await this.m.update(Importacion, { id }, { estado: 'confirmada', conteos: conteos as never, confirmadaEn: new Date(), actualizadoEn: new Date(), actualizadoPor: s.usuarioId });
    await this.bitacora.registrar({ entidad: 'importacion', entidadId: id, privadaId: this.privadaId, accion: 'confirmar', despues: { archivo: imp.archivoNombre, ...conteos, ...(historial ? { historial } : {}), ...(cambiaronDespues.length > 0 ? { omitidos: cambiaronDespues } : {}) } });
    return { id, estado: 'confirmada', conteos, omitidos: cambiaronDespues };
  }

  /**
   * Escribe el catálogo del plan (spec 058) y devuelve la casa de cada titular. Lo que ya existe se busca otra vez y conserva su id; lo que otra persona
   * agregó igual mientras tanto se usa. Si algo del plan ya no está (renombrado, movido o en baja) es 409 y no se guarda nada.
   */
  private async escribirDomicilios(
    plan: Plan, quien: { empresaId: string; privadaId: string; usuarioId: string }, lotes: <T>(items: T[], escribir: (parte: T[]) => Promise<void>) => Promise<void>,
  ): Promise<(t: PlanTitular) => string | null> {
    const { empresaId, privadaId, usuarioId } = quien;
    const base = { empresaId, privadaId };
    const colonias = new Map((await this.m.find(Colonia, { where: { privadaId, estado: 'activa' } })).map((c) => [c.nombreNorm, c.id]));
    for (const c of plan.colonias ?? []) if (!colonias.has(c.nombreNorm)) colonias.set(c.nombreNorm, (await coloniaPorNombre(this.m, this.bitacora, { ...quien, nombre: c.nombre })).id);
    const normDe = new Map([...colonias].map(([norm, id]) => [id, norm]));
    const llave = (colonia: string | null, norm: string) => `${colonia ?? ''}|${norm}`;
    const activas = () => this.m.find(Calle, { where: { privadaId, estado: 'activa' } });
    const previas = await activas();
    // Un plan anterior a la E2 no dice la colonia: vale la única calle con ese nombre, y si ya hay dos se vuelve a subir.
    const coloniaDe = (x: { colonia?: string | null }, norm: string): string | null => {
      if (x.colonia !== undefined) return x.colonia;
      const iguales = previas.filter((c) => c.nombreNorm === norm);
      if (iguales.length > 1) throw DOMICILIO_CAMBIO();
      return iguales[0]?.coloniaId ? normDe.get(iguales[0].coloniaId) ?? null : null;
    };
    const idColonia = (norm: string | null): string | null => {
      if (norm === null) return null;
      const id = colonias.get(norm);
      if (!id) throw DOMICILIO_CAMBIO();
      return id;
    };
    // La colonia que ya existía es la misma: no otra que tomó su nombre.
    if (plan.calles.some((c) => c.accion !== 'sinCambios' && c.coloniaId && idColonia(c.colonia ?? null) !== c.coloniaId)) throw DOMICILIO_CAMBIO();
    const porId = new Map(previas.map((c) => [c.id, c]));
    // La vista previa ya rechaza cambiar la clave corta de una calle con casas; aquí, las que se agregaron después de ella.
    const otraClave = plan.calles.filter((c) => c.accion !== 'sinCambios' && !c.generada).flatMap((c) => {
      const coloniaId = idColonia(coloniaDe(c, c.nombreNorm));
      const actual = c.id ? porId.get(c.id) : previas.find((x) => x.nombreNorm === c.nombreNorm && x.coloniaId === coloniaId);
      return actual && actual.claveCorta !== c.claveCorta ? [actual.id] : [];
    });
    if (otraClave.length > 0 && (await this.m.existsBy(Unidad, { privadaId, calleId: In(otraClave), estado: 'activa' }))) throw DOMICILIO_CAMBIO();
    for (const c of plan.calles.filter((x) => x.id && x.accion !== 'sinCambios').sort((a, b) => ((a.id as string) < (b.id as string) ? -1 : 1))) {
      const coloniaId = idColonia(c.colonia ?? null);
      const choca = previas.some((x) => x.id !== c.id && x.nombreNorm === c.nombreNorm && x.coloniaId === coloniaId);
      const [, n]: [unknown, number] = choca || !porId.has(c.id as string) ? [null, 0] : await this.m.query(
        `UPDATE calles SET colonia_id = $3, clave_corta = $4, nombre = $5, actualizado_en = now(), actualizado_por = $6
         WHERE id = $1 AND privada_id = $2 AND estado = 'activa' AND nombre_norm = $7 AND (colonia_id IS NOT DISTINCT FROM $3 OR ($8 AND colonia_id IS NULL))`,
        [c.id, privadaId, coloniaId, c.claveCorta, c.nombre, usuarioId, c.nombreNorm, c.asignar === true],
      );
      if (n === 0) throw DOMICILIO_CAMBIO();
      if (c.asignar) await this.bitacora.registrar({ entidad: 'calle', entidadId: c.id as string, privadaId, accion: 'editar', antes: { coloniaId: null }, despues: { coloniaId } });
    }
    // Las de la hoja Calles, como siempre: si alguien la creó mientras tanto, toma la clave del archivo. Las de Domicilios usan la que ya esté.
    for (const generada of [false, true]) {
      await lotes(plan.calles.filter((c) => !c.id && c.accion !== 'sinCambios' && !!c.generada === generada), async (parte) => {
        const q = this.m.createQueryBuilder().insert().into(Calle).values(parte.map((c) => ({ ...base, coloniaId: idColonia(coloniaDe(c, c.nombreNorm)), nombre: c.nombre, nombreNorm: c.nombreNorm, claveCorta: c.claveCorta, creadoPor: usuarioId })));
        // El único de calles es parcial (solo activas, spec 004) y ON CONFLICT debe nombrar su predicado.
        await (generada ? q.orIgnore() : q.orUpdate(['clave_corta', 'nombre'], ['privada_id', 'colonia_id', 'nombre_norm'], { indexPredicate: "estado = 'activa'" })).execute();
      });
    }
    const calles = new Map<string, Calle>();
    if (plan.unidades.length + (plan.edificios?.length ?? 0) > 0) {
      const usadas = new Set([...plan.unidades, ...(plan.edificios ?? [])].map((x) => llave(coloniaDe(x, x.calleNorm), x.calleNorm)));
      const llaveDe = (c: Calle) => llave(c.coloniaId ? normDe.get(c.coloniaId) ?? '?' : null, c.nombreNorm);
      const ids = (await activas()).filter((c) => usadas.has(llaveDe(c))).map((c) => c.id);
      // FOR SHARE, como el alta en la caja: una baja o un traslado en curso termina antes.
      for (const c of await this.m.createQueryBuilder(Calle, 'c').setLock('pessimistic_read').where("c.id = ANY (:ids) AND c.estado = 'activa'", { ids }).orderBy('c.id').getMany()) calles.set(llaveDe(c), c);
      if ([...usadas].some((k) => !calles.has(k))) throw DOMICILIO_CAMBIO();
    }
    const calleDe = (x: Existentes & { colonia?: string | null; calleNorm: string }): Calle => {
      const calle = calles.get(llave(coloniaDe(x, x.calleNorm), x.calleNorm)) as Calle;
      if (x.calleId && x.calleId !== calle.id) throw DOMICILIO_CAMBIO(); // otra calle tomó su nombre
      return calle;
    };
    const conocidos = [...new Set([...(plan.edificios ?? []), ...plan.unidades].flatMap((x) => x.edificioId ?? []))];
    const existentes = new Map((conocidos.length === 0 ? [] : await this.m.createQueryBuilder(Edificio, 'e').setLock('pessimistic_read')
      .where("e.id = ANY (:conocidos) AND e.privada_id = :privadaId AND e.estado = 'activa'", { conocidos, privadaId }).orderBy('e.id').getMany()).map((e) => [e.id, e]));
    const edificios = new Map<string, Edificio>();
    // Solo se crea el que tampoco existía en la vista previa: el que se movió, se renombró, se juntó o se dio de baja no reaparece en su lugar anterior.
    const edificioDe = async (calle: Calle, nombre: string, edificioId: string | null | undefined, dentroFraccionamiento: boolean | null = null): Promise<Edificio> => {
      if (edificioId) {
        const e = existentes.get(edificioId);
        if (!e || e.calleId !== calle.id || e.nombreNorm !== normalizarEdificio(nombre)) throw DOMICILIO_CAMBIO();
        return e;
      }
      const k = `${calle.id}|${normalizarEdificio(nombre)}`;
      const e = edificios.get(k) ?? (await edificioPorNombre(this.m, this.bitacora, { ...quien, calleId: calle.id, nombre, dentroFraccionamiento }));
      edificios.set(k, e);
      return e;
    };
    for (const p of plan.edificios ?? []) {
      const e = await edificioDe(calleDe(p), p.nombre, p.edificioId, p.dentro);
      if (p.dentro === null || e.dentroFraccionamiento === p.dentro) continue;
      await this.m.update(Edificio, { id: e.id }, { dentroFraccionamiento: p.dentro, actualizadoEn: new Date(), actualizadoPor: usuarioId });
      await this.bitacora.registrar({ entidad: 'edificio', entidadId: e.id, privadaId, accion: 'editar', antes: { dentroFraccionamiento: e.dentroFraccionamiento }, despues: { dentroFraccionamiento: p.dentro } });
    }
    const nuevas: { clave: string; valores: { calleId: string; edificioId: string | null; edificio: string | null; interior: string; clave: string; busqueda: string } }[] = [];
    for (const u of plan.unidades) {
      const calle = calleDe(u);
      const edificio = normalizarEdificio(u.edificio ?? '') ? await edificioDe(calle, u.edificio as string, u.edificioId) : null;
      // Se deriva de lo que hay ahora: si la calle tiene otra clave corta que en la vista previa, manda la suya.
      nuevas.push({ clave: u.clave, valores: { calleId: calle.id, edificioId: edificio?.id ?? null, edificio: edificio?.nombre ?? null, interior: u.interior, ...derivarUnidad(calle, edificio?.nombre, u.interior) } });
    }
    await lotes(nuevas, (parte) => this.m.createQueryBuilder().insert().into(Unidad).values(parte.map((u) => ({ ...base, ...u.valores, creadoPor: usuarioId }))).orIgnore().updateEntity(false).execute().then(() => undefined));
    const casas = await this.m.find(Unidad, { where: { privadaId, estado: 'activa' }, select: { id: true, clave: true, calleId: true, edificioId: true, interior: true } });
    const porClave = new Map(casas.map((u) => [u.clave, u]));
    const idsNuevas = new Map<string, string>();
    for (const { clave, valores } of nuevas) {
      const u = porClave.get(valores.clave);
      if (!u || u.calleId !== valores.calleId || u.edificioId !== valores.edificioId) throw DOMICILIO_CAMBIO(); // la clave ya es de otro domicilio
      idsNuevas.set(clave, u.id);
    }
    return (t) => {
      if (t.unidadId) return t.unidadId;
      if (!t.unidadClave) return null;
      const id = idsNuevas.get(t.unidadClave) ?? porClave.get(t.unidadClave)?.id;
      if (!id) throw DOMICILIO_CAMBIO();
      return id;
    };
  }

  /**
   * Spec 041: los TAGs del archivo que cambiaron después de la vista previa y no se escriben, con los números ya bloqueados: se bloquearon en
   * Inventario, los tiene otra persona, se los llevó la misma persona en la caja, ella los devolvió, o se cancelaron y el plan los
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
    return tags.flatMap((t): TagOmitido[] => {
      const x = situacion.get(t.numero) as SituacionNumero;
      const titularId = idsTitular.get(t.titular);
      const porque = x.inventario === 'bloqueado' ? `Está bloqueado (${TEXTO_MOTIVO[x.motivoBloqueo as MotivoBloqueo]}). Quita el bloqueo en Inventario.`
        : x.tagId && (x.titularId !== titularId || t.accion === 'nueva' || deDespues.has(x.tagId) || !yaBloqueadas.has(x.tagId)) ? `La caja lo entregó a ${x.titular ?? 'otra persona'} después de la vista previa.`
          : !x.tagId && devueltos.has(t.numero) && devueltos.get(t.numero) === titularId ? DEVUELTO
            : x.asignacion === 'cancelado' && t.accion !== 'conservado' && !t.reactiva && adminDe(t).estadoAdmin === 'activo' ? CANCELADO : null;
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
