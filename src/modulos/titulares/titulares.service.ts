import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { In, IsNull, QueryFailedError } from 'typeorm';
import type { Config } from '../../comun/config';
import { ErrorApi } from '../../comun/error-api';
import { disponibilidad, mensajeNoDisponible } from '../../core/inventario';
import { puede } from '../../core/matriz';
import { celularVisible, esTelefonoProvisional, exigeTelefono, normalizarCelular, normalizarCorreo, TELEFONO_PROVISIONAL } from '../../core/contacto';
import { aceptaFactura, type DatosFiscalesCompletos, normalizarFiscales } from '../../core/datos-fiscales';
import { type DatoObligatorio, obligatoriosDeAlta, PLACAS_MAX, placasDentroDelTope } from '../../core/obligatorios-alta';
import { cubiertoPorCasa } from '../../core/casa';
import { pagadoHastaAlReconvertir } from '../../core/conversion';
import { pagadoAlReanudar } from '../../core/suspendido';
import { rechazoReactivar } from '../../core/reactivar';
import { normalizarMes, periodoDe } from '../../core/meses';
import { sinCobroDeTipo } from '../../core/precios';
import { normalizarTexto } from '../../core/unidad';
import { ContextoSolicitud } from '../../db/contexto-solicitud';
import { CONFIG } from '../../db/db.module';
import { Bitacora, DatosFiscales, Importacion, Marbete, Solicitud, Tag, Ticket, Titular, Unidad, Usuario, Vehiculo } from '../../db/entidades';
import { autorBitacora, BitacoraService } from '../bitacora/bitacora.service';
import { AltasEnEsperaService } from '../altas-en-espera/altas-en-espera.service';
import { TarifasService } from '../catalogos/catalogos.service';
import { admiteFiscalesSinFacturar, corregirFiscales, exigirVisto, versionVigente } from './fiscales';
import { espejarCasa, modalidadBloqueada, modalidadCobro, vistaCasa } from '../unidades/casa';
import { bloquearNumeros, entregarNumero, situacionDe } from '../../db/inventario';
import { bloquearCuentas, cambiarCelularPortal, type CambioPortal, cuentaDeTitular, restablecerCuenta } from '../../db/acceso-residente';
import { guardarAviso, leerAviso, vistaAviso } from './avisos-whatsapp';
import { titularesConCelular } from './celular-en-uso';
import { accesoPadresSuspendido, altasAnuladas, contextoEstado, ultimaAsignacion, vistaTag } from './estado-tags';
import { bloquearSuspensionTag, casaParaEspejo } from './suspension';
import type {
  AvisosWhatsappVistaDto, BajaDto, CambiarEstadoTagDto, ReanudarDto, CompletarTitularDto, CompletarVehiculoDto, ConvertirTipoDto, CrearTagDto, CrearTitularDto, DatosFiscalesDto, GuardarDatosFiscalesDto, CrearVehiculoDto, EditarTagDto, EditarTitularDto, EditarVehiculoDto,
  HistorialTagDto, NotaTitularDto, PortalVistaDto, TagNuevoDto, TagVistaDto, TitularFichaDto, TitularSinTelefonoDto, TipoTitularDto, VehiculoNuevoDto,
} from './titulares.dto';

type Campo = { campo: string; codigo: string; mensaje: string };

/**
 * Spec 042: un alta directa entrega un TAG sin mensualidad, así que lleva ticket. Sale antes de escribir nada y con el tipo del titular ya
 * bloqueado; `AltasService` la atrapa y la hace como ticket.
 */
export class EntregaConTicket extends Error {}

/** Quien completa desde la app de residentes (spec 002): sin usuario del panel; la bitácora lleva la cuenta como autor. */
export interface AutorResidente {
  cuentaResidenteId: string;
  empresaId: string;
  privadaId: string;
  titularId: string;
}

/** Datos que se pueden completar y a qué tipos de titular aplican (REQ-126; el correo, a todos). */
const COMPLETABLES: Record<keyof CompletarTitularDto, TipoTitularDto[] | null> = {
  celular: null, correo: null, tenencia: ['residente'], razonSocial: ['proveedor'], escuela: ['escolar'], puesto: ['escolar'], alumno: ['escolar'], nivel: ['escolar'],
  dependenciaMotivo: ['personal_especial'],
};

const TELEFONO_DE_10 = 'Escriba un teléfono de 10 dígitos';
const TELEFONO_REAL = 'Escriba el teléfono real del titular';
/** Spec 040: el aviso junto a cada dato obligatorio que falta. */
const FALTA: Record<DatoObligatorio, string> = {
  celular: TELEFONO_DE_10, puesto: 'Elige el puesto: padre de familia o docente.', alumno: 'Escribe el nombre del alumno.',
  nivel: 'Elige el nivel: kinder, primaria o secundaria.', escuela: 'Escribe la escuela.', dependenciaMotivo: 'Escribe la dependencia o el motivo.',
};
const PLACAS_LARGAS = `Las placas llevan máximo ${PLACAS_MAX} letras o números.`;
const FACTURA_NO_DISPONIBLE = () => new ErrorApi(422, 'FACTURA_NO_DISPONIBLE', 'Solo se factura a residentes y proveedores.');
const NO_ENCONTRADO = () => new ErrorApi(404, 'NO_ENCONTRADO', 'No se encontró lo que buscas.');
const TITULAR_CAMBIO = () => new ErrorApi(409, 'TITULAR_CAMBIO', 'El titular cambió mientras se guardaba. Recarga y vuelve a intentarlo.');
const NUMERO_TAG = /^\d{8}$/;
const INDICE_LLAVE = 'titulares_idempotencia_uq';
const esDuplicadoDeLlave = (e: unknown): boolean => e instanceof QueryFailedError && (e.driverError as { code?: string; constraint?: string }).code === '23505' && (e.driverError as { constraint?: string }).constraint === INDICE_LLAVE;
/** `Idempotency-Key` opcional: ausente es null; vacía o de más de 100 caracteres es 400. */
function llaveValida(llave: string | undefined): string | null {
  if (llave === undefined) return null;
  if (llave.trim() === '' || llave.length > 100) {
    throw new ErrorApi(400, 'VALIDACION', 'Hay datos inválidos en la solicitud.', { campos: [{ campo: 'Idempotency-Key', codigo: 'invalido', mensaje: 'La cabecera Idempotency-Key debe tener de 1 a 100 caracteres.' }] });
  }
  return llave;
}
const TENENCIAS = ['propietario', 'inquilino'];
const NIVELES = ['kinder', 'primaria', 'secundaria'];
const PUESTOS = ['padre de familia', 'docente'];

const placasNorm = (p: string): string => p.toLowerCase().replace(/[^a-z0-9]/g, '');
const lleno = (x: string | undefined | null): x is string => typeof x === 'string' && x.trim() !== '';
/** El texto recortado, o `null` si viene vacío (los opcionales vacíos se guardan `NULL`). */
const textoONulo = (x: string | undefined | null): string | null => (lleno(x) ? x.trim() : null);
// `@MaxLength` no cuenta los selectores de variación (U+FE0F) y el CHECK (`char_length`) sí: se cuenta por código, como Postgres.
const notaLarga = (x: string | undefined | null): boolean => { const n = textoONulo(x); return n !== null && [...n].length > 300; };
/** Marca y placas de un vehículo tal como se guardan: lo vacío es `NULL` (REQ-52, P-OPC-5). */
const datosVehiculo = (v: { marcaModelo?: string | null; placas?: string | null }) => ({
  marcaModelo: textoONulo(v.marcaModelo),
  placas: textoONulo(v.placas),
  placasNorm: lleno(v.placas) ? placasNorm(v.placas) : null,
});

/** Titulares, vehículos y TAGs (REQ-26 a REQ-33, REQ-52 a REQ-55, REQ-109). El cobro y el alta cobrable son de T-8. */
@Injectable()
export class TitularesService {
  constructor(
    private readonly contexto: ContextoSolicitud,
    private readonly bitacora: BitacoraService,
    private readonly tarifas: TarifasService,
    @Inject(CONFIG) private readonly config: Config,
    private readonly altasEnEspera: AltasEnEsperaService,
  ) {}

  private get m() {
    return this.contexto.manager();
  }
  private get privadaId(): string {
    return this.contexto.sesion().privadaActivaId as string;
  }

  // --- validación ---

  /**
   * En el alta son obligatorios el nombre, lo que diga `obligatoriosDeAlta` (spec 040) y la unidad del residente (que valida quien llama); lo
   * demás se valida si viene lleno (REQ-52).
   */
  private validar(d: CrearTitularDto | EditarTitularDto, alta: boolean, tipo: string, exigirPresencia = true): Campo[] {
    const errores: Campo[] = [];
    const mal = (campo: string, mensaje: string) => errores.push({ campo, codigo: 'invalido', mensaje });
    if ((alta || d.nombre !== undefined) && !lleno(d.nombre)) mal('nombre', 'El nombre es obligatorio.');
    if (alta || d.celular !== undefined) errores.push(...this.validarCelular(d.celular, alta || exigeTelefono(tipo), exigirPresencia));
    if (lleno(d.correo) && normalizarCorreo(d.correo) === null) mal('correo', 'El correo no tiene un formato válido.');
    if (lleno(d.tenencia) && !TENENCIAS.includes(d.tenencia)) mal('tenencia', 'La tenencia es propietario o inquilino.');
    if (lleno(d.nivel) && !NIVELES.includes(d.nivel)) mal('nivel', 'El nivel es kinder, primaria o secundaria.');
    if (lleno(d.puesto) && !PUESTOS.includes(d.puesto)) mal('puesto', 'El puesto es padre de familia o docente.');
    if ('nota' in d && notaLarga(d.nota)) mal('nota', 'La nota admite hasta 300 caracteres.');
    if (alta) {
      // El celular ya lo revisó `validarCelular`.
      for (const k of obligatoriosDeAlta(tipo, d.puesto)) if (k !== 'celular' && !lleno(d[k])) errores.push({ campo: k, codigo: 'requerido', mensaje: FALTA[k] });
    }
    return errores;
  }

  /** Spec 051: las reglas del alta para los datos de un pre-registro. */
  camposDeAlta(tipo: string, d: { [K in keyof CrearTitularDto]?: CrearTitularDto[K] | null }): Campo[] {
    return this.validar(d as CrearTitularDto, true, tipo);
  }

  /**
   * Teléfono de 10 dígitos (003/REQ-10, REQ-11). `exige`: en el alta, siempre (spec 040); en lo demás, según `exigeTelefono`.
   * `0000000000` solo lo pone el sistema: nadie lo captura, en ningún tipo.
   */
  private validarCelular(celular: string | null | undefined, exige: boolean, exigirPresencia: boolean): Campo[] {
    if (!lleno(celular)) return exige && exigirPresencia ? [{ campo: 'celular', codigo: 'requerido', mensaje: TELEFONO_DE_10 }] : [];
    const n = normalizarCelular(celular);
    if (n === null) return [{ campo: 'celular', codigo: 'invalido', mensaje: exige ? TELEFONO_DE_10 : 'El celular debe tener exactamente 10 dígitos.' }];
    if (esTelefonoProvisional(n)) return [{ campo: 'celular', codigo: 'provisional', mensaje: TELEFONO_REAL }];
    return [];
  }

  /** Cada vehículo necesita marca o placas (P-OPC-5), y las placas llevan a lo más `PLACAS_MAX` letras o números (spec 040). */
  validarVehiculos(vs: { marcaModelo?: string | null; placas?: string | null }[], prefijo = 'vehiculos'): Campo[] {
    return vs.flatMap((v, i) => {
      if (!lleno(v.marcaModelo) && !lleno(v.placas)) return [{ campo: `${prefijo}.${i}`, codigo: 'invalido', mensaje: 'Escribe la marca o las placas, o quita el vehículo.' }];
      return placasDentroDelTope(v.placas ?? '') ? [] : [{ campo: `${prefijo}.${i}.placas`, codigo: 'invalido', mensaje: PLACAS_LARGAS }];
    });
  }

  /** `conTitular`: los TAGs se agregan a un titular que ya existe, así que puede indicarse uno de sus vehículos por `vehiculoId`. */
  private validarTags(tags: TagNuevoDto[], vehiculos: number, prefijo = 'tags', conTitular = false, exigirNumero = true): Campo[] {
    const vistos = new Set<string>();
    return tags.flatMap((t, i) => {
      const errores: Campo[] = [];
      if (!NUMERO_TAG.test(t.numero ?? '')) {
        if (exigirNumero) errores.push({ campo: `${prefijo}.${i}.numero`, codigo: 'invalido', mensaje: 'El TAG debe tener exactamente 8 dígitos.' });
      } else if (vistos.has(t.numero)) errores.push({ campo: `${prefijo}.${i}.numero`, codigo: 'duplicado', mensaje: 'El número está repetido en la solicitud.' });
      vistos.add(t.numero);
      if (t.vehiculoIndice !== undefined && !(Number.isInteger(t.vehiculoIndice) && t.vehiculoIndice >= 0 && t.vehiculoIndice < vehiculos)) {
        errores.push({ campo: `${prefijo}.${i}.vehiculoIndice`, codigo: 'invalido', mensaje: 'El vehículo no existe en la solicitud.' });
      }
      if (t.vehiculoId !== undefined && (!conTitular || t.vehiculoIndice !== undefined)) {
        errores.push({ campo: `${prefijo}.${i}.vehiculoId`, codigo: 'invalido', mensaje: conTitular ? 'Indica el vehículo por su posición o por su id, no los dos.' : 'Un titular nuevo aún no tiene vehículos registrados.' });
      }
      return errores;
    });
  }

  /** Cada `vehiculoId` de los TAGs debe ser un vehículo del titular (REQ-25: el vehículo es opcional). */
  private async validarVehiculoIds(titularId: string, tags: TagNuevoDto[], prefijo = 'tags'): Promise<Campo[]> {
    const ids = [...new Set(tags.flatMap((t) => (t.vehiculoId ? [t.vehiculoId] : [])))];
    if (ids.length === 0) return [];
    const propios = new Set((await this.m.find(Vehiculo, { where: { id: In(ids), titularId, privadaId: this.privadaId } })).map((v) => v.id));
    return tags.flatMap((t, i) => (t.vehiculoId && !propios.has(t.vehiculoId) ? [{ campo: `${prefijo}.${i}.vehiculoId`, codigo: 'invalido', mensaje: 'El vehículo no es de este titular.' }] : []));
  }

  private lanzar(campos: Campo[]): void {
    if (campos.length > 0) throw new ErrorApi(400, 'VALIDACION', 'Hay datos inválidos en la solicitud.', { campos });
  }

  /** Spec 044: los datos fiscales limpios, o el error de cada campo con su prefijo. */
  private fiscales(tipo: string, d: DatosFiscalesDto, prefijo = ''): { datos: DatosFiscalesCompletos | null; campos: Campo[] } {
    if (!aceptaFactura(tipo)) throw FACTURA_NO_DISPONIBLE();
    const r = normalizarFiscales(d);
    return r.valido ? { datos: r.datos, campos: [] } : { datos: null, campos: r.campos.map((c) => ({ ...c, campo: `${prefijo}${c.campo}` })) };
  }

  /** El juego activo del titular con los nombres del contrato; puede estar incompleto (los de antes de la spec 044 no tienen correo). */
  async fiscalesDe(titularId: string): Promise<(Omit<DatosFiscalesCompletos, 'correo'> & { id: string; correo: string | null }) | null> {
    const f = await this.m.findOneBy(DatosFiscales, { titularId, activo: true });
    return f && { id: f.id, rfc: f.rfc, razonSocial: f.razonSocial, regimenFiscal: f.regimen, codigoPostal: f.cp, usoCfdi: f.usoCfdi, correo: f.correo };
  }

  /** Spec 044: agrega el juego de datos del titular, o corrige el que tiene. Con el titular bloqueado: un cobro con factura, o quien la marca hecha, usa una versión u otra, completa. */
  async guardarFiscales(id: string, d: GuardarDatosFiscalesDto): Promise<TitularFichaDto> {
    const t = await this.m.createQueryBuilder(Titular, 't').setLock('pessimistic_write').where('t.id = :id AND t.privadaId = :p', { id, p: this.privadaId }).getOne();
    if (!t) throw NO_ENCONTRADO();
    const factura = t.estado !== 'baja' && aceptaFactura(t.tipo);
    const admite = factura || (await admiteFiscalesSinFacturar(this.m, id));
    if (t.estado === 'baja' && !admite) throw new ErrorApi(409, 'TITULAR_EN_BAJA', 'El titular está dado de baja: no se pueden cambiar sus datos de facturación.');
    if (!admite) throw FACTURA_NO_DISPONIBLE();
    const r = normalizarFiscales(d);
    this.lanzar(r.valido ? [] : r.campos);
    const { datos } = r as { datos: DatosFiscalesCompletos };
    const vigente = await versionVigente(this.m, id);
    if (vigente) await corregirFiscales(this.m, this.bitacora, this.contexto.sesion(), vigente, datos, d.visto);
    else {
      exigirVisto(null, datos, d.visto);
      await this.agregarFiscales(id, datos);
    }
    return this.ficha(id);
  }

  /** Los primeros datos del titular; corregirlos es de `corregirFiscales`. */
  private async agregarFiscales(titularId: string, datos: DatosFiscalesCompletos): Promise<void> {
    const s = this.contexto.sesion();
    await this.m.insert(DatosFiscales, {
      titularId, empresaId: s.empresaId as string, privadaId: this.privadaId, creadoPor: s.usuarioId,
      rfc: datos.rfc, razonSocial: datos.razonSocial, regimen: datos.regimenFiscal, cp: datos.codigoPostal, usoCfdi: datos.usoCfdi, correo: datos.correo,
    });
    await this.bitacora.registrar({ entidad: 'titular', entidadId: titularId, privadaId: this.privadaId, accion: 'agregar_fiscales', despues: datos });
  }

  /**
   * La casa que se le asigna a alguien: activa y FOR SHARE, para que una baja en curso termine antes (spec 058, E4). `actual`: la que ya tiene, que no se
   * revisa (la web la manda en toda edición).
   */
  private async unidadDePrivada(id: string, actual?: string | null): Promise<Unidad> {
    const u = id === actual
      ? await this.m.findOneBy(Unidad, { id, privadaId: this.privadaId })
      : await this.m.findOne(Unidad, { where: { id, privadaId: this.privadaId, estado: 'activa' }, lock: { mode: 'pessimistic_read' } });
    if (!u) throw NO_ENCONTRADO();
    return u;
  }

  /** Reglas de alta de un TAG sin cobro (REQ-54, REQ-109): decide si queda sin cobro o en SIN PAGO, o si requiere cobro. */
  private async reglaAlta(tipo: TipoTitularDto): Promise<{ sinCobro: boolean; cobrable: boolean }> {
    const sinCobro = sinCobroDeTipo(tipo, await this.tarifaSiEspecial(tipo));
    // La visita la da de alta cualquiera; el personal especial a $0, solo quien tiene `titular.altaSinCobro`.
    if (sinCobro && tipo === 'personal_especial' && !puede('titular.altaSinCobro', this.contexto.sesion().rol)) this.sinPermiso();
    return { sinCobro, cobrable: !sinCobro };
  }

  /** Spec 042: el ticket de entrega guarda la tarifa: sin una vigente, 422 `SIN_TARIFA`. */
  async exigirTarifa(): Promise<void> {
    await this.tarifas.vigente().catch((e: unknown) => {
      if (e instanceof ErrorApi) throw new ErrorApi(422, 'SIN_TARIFA', 'La privada no tiene precios vigentes: captúralos antes de entregar un TAG.');
      throw e;
    });
  }

  /** 403 si quien está en la caja no puede dar de alta ese tipo sin cobro (personal especial: supervisor y administrador). */
  async verificarPuedeDarDeAlta(tipo: TipoTitularDto): Promise<void> {
    await this.reglaAlta(tipo);
  }

  /** Solo el personal especial depende del precio: a los demás tipos no se les exige tarifa vigente. */
  private async tarifaSiEspecial(tipo: TipoTitularDto): Promise<{ mensualPersonalEspecial: number } | null> {
    return tipo === 'personal_especial' ? this.tarifas.vigente() : null;
  }

  private sinPermiso(): never {
    throw new ErrorApi(403, 'SIN_PERMISO', 'No tienes permiso para esta acción.', { detalles: { accion: 'titular.altaSinCobro', rolRequerido: ['supervisor', 'administrador'] } });
  }

  /** Un TAG cobrable se da de alta con su primer cobro, salvo el personal especial con precio, que solo da de alta S y A (SIN PAGO). */
  private exigirAltaSinCobro(tipo: TipoTitularDto, regla: { cobrable: boolean }): void {
    if (!regla.cobrable) return;
    const rol = this.contexto.sesion().rol;
    if (tipo === 'personal_especial' && puede('titular.altaSinCobro', rol)) return;
    throw new ErrorApi(422, 'ALTA_REQUIERE_COBRO', 'Un TAG que se cobra se da de alta junto con su primer cobro (ticket).');
  }

  /**
   * Spec 041: la caja solo entrega números Libres del inventario. 409 `TAG_DUPLICADO` si alguien lo tiene; 409 `TAG_NO_DISPONIBLE`
   * (`detalles.estado`: `NO_REGISTRADO`, `NO_DEVUELTO` o `BLOQUEADO`) en los demás. `salvo`: TAGs cancelados que el cobro va a usar otra vez.
   * Sin candado solo sirve para la vista previa; para escribir, `tomarNumeros`.
   */
  async verificarNumeros(numeros: string[], salvo: ReadonlySet<string> = new Set()): Promise<void> {
    for (const x of await situacionDe(this.m, this.privadaId, numeros)) {
      const estado = disponibilidad(x);
      if (estado === 'LIBRE' || (x.tagId && salvo.has(x.tagId))) continue;
      const gestiona = puede('inventario.gestionar', this.contexto.sesion().rol);
      const mensaje = mensajeNoDisponible(estado, { numero: x.numero, titular: x.titular, motivoBloqueo: x.motivoBloqueo, gestiona }) as string;
      const persona = { titularId: x.titularId, titular: x.titular };
      if (estado === 'EN_USO') throw new ErrorApi(409, 'TAG_DUPLICADO', mensaje, { detalles: { numero: x.numero, ...persona } });
      throw new ErrorApi(409, 'TAG_NO_DISPONIBLE', mensaje, {
        detalles: { numero: x.numero, estado, ...(estado === 'NO_DEVUELTO' ? persona : {}), ...(x.motivoBloqueo ? { motivoBloqueo: x.motivoBloqueo } : {}) },
      });
    }
  }

  /**
   * Bloquea los números en el inventario y revisa que estén Libres: dos cajas con el mismo se forman aquí y la segunda ya ve de quién es. El
   * inventario va siempre al final, después de los TAGs. En un ticket, `CobroService` ya bloqueó juntos todos sus números. Cada uno se marca
   * entregado al insertar su TAG (`entregarNumero`).
   */
  private async tomarNumeros(numeros: string[]): Promise<void> {
    await bloquearNumeros(this.m, this.privadaId, numeros);
    await this.verificarNumeros(numeros);
  }

  // --- altas ---

  /**
   * Spec 038: con `Idempotency-Key` la llave se busca ANTES de validar el cuerpo: si ya hay un titular con ella en la privada se devuelve su
   * ficha (aunque ya tenga TAG, sin `TAG_DUPLICADO`) y no se da de alta otro. Sin llave, como siempre.
   */
  async crear(d: CrearTitularDto, llave?: string): Promise<TitularFichaDto> {
    const k = llaveValida(llave);
    if (k) {
      const previo = await this.m.findOneBy(Titular, { privadaId: this.privadaId, idempotencyKey: k });
      if (previo) return this.ficha(previo.id);
    }
    // SCRUM-84: el candado `cuenta:` va antes de cualquier fila; en el ticket lo toma `CobroService.crear`.
    await bloquearCuentas(this.m, [normalizarCelular(d.celular)]);
    return this.ficha((await this.crearInterno(d, false, k)).id);
  }

  /**
   * SCRUM-84: un celular real lo usa un solo titular activo. Quien escribe toma antes `bloquearCuentas` del número, para que dos cajas a la vez no
   * pasen las dos. Va aparte de `validar` y `camposDeAlta`: esas las usa el registro público, y le dirían a cualquiera qué números existen.
   */
  async exigirCelularLibre(celular: string | null | undefined, excepto?: string, privadaId = this.privadaId): Promise<void> {
    const real = celularVisible(normalizarCelular(celular));
    if (real === null) return;
    const [otro] = await titularesConCelular(this.m, privadaId, [real], excepto);
    if (!otro) return;
    const mensaje = 'Ese número ya está en uso.';
    throw new ErrorApi(409, 'CELULAR_EN_USO', mensaje, { campos: [{ campo: 'celular', codigo: 'en_uso', mensaje }], detalles: { titularId: otro.id, titular: otro.nombre } });
  }

  /**
   * Alta de un titular (con vehículos y TAGs). Con `permitirCobrables`, la usa el ticket (REQ-54) y devuelve los TAGs en orden.
   * Quien llama ya tiene `bloquearCuentas` de su celular.
   */
  async crearInterno(d: CrearTitularDto, permitirCobrables: boolean, llave: string | null = null): Promise<{ id: string; tagIds: string[] }> {
    const s = this.contexto.sesion();
    const vehiculos = d.vehiculos ?? [];
    const tags = d.tags ?? [];
    const fiscales = d.datosFiscales ? this.fiscales(d.tipo, d.datosFiscales, 'datosFiscales.') : null;
    const campos = [...this.validar(d, true, d.tipo), ...this.validarVehiculos(vehiculos), ...this.validarTags(tags, vehiculos.length), ...(fiscales?.campos ?? [])];
    if (d.tipo === 'residente' && !d.unidadId) campos.push({ campo: 'unidadId', codigo: 'invalido', mensaje: 'Un residente necesita su unidad.' });
    this.lanzar(campos);

    const regla = await this.reglaAlta(d.tipo);
    if (tags.length > 0 && !permitirCobrables) {
      this.exigirAltaSinCobro(d.tipo, regla);
      if (regla.sinCobro) throw new EntregaConTicket();
    }
    const unidad = d.unidadId ? await this.unidadDePrivada(d.unidadId) : null;
    const numeros = tags.map((t) => t.numero);
    await bloquearNumeros(this.m, this.privadaId, numeros);
    if (llave) {
      // La misma petición llegó dos veces y la otra terminó mientras esta esperaba sus candados: es su alta, no un TAG ni un celular repetido.
      const previo = await this.m.findOneBy(Titular, { privadaId: this.privadaId, idempotencyKey: llave });
      if (previo) return { id: previo.id, tagIds: [] };
    }
    await this.verificarNumeros(numeros);
    await this.altasEnEspera.exigirSinRegistrar(d.documentosAlta);
    await this.exigirCelularLibre(d.celular);

    const base = { empresaId: s.empresaId as string, privadaId: this.privadaId, creadoPor: s.usuarioId };
    const id = randomUUID();
    try {
      await this.m.insert(Titular, {
        ...base, id, idempotencyKey: llave, tipo: d.tipo, nombre: d.nombre.trim(), busqueda: normalizarTexto(`${d.nombre} ${d.razonSocial ?? ''} ${d.alumno ?? ''} ${normalizarCelular(d.celular) ?? ''}`),
        celular: normalizarCelular(d.celular), correo: normalizarCorreo(d.correo), unidadId: unidad?.id ?? null,
        tenencia: d.tipo === 'residente' ? textoONulo(d.tenencia) : null, razonSocial: textoONulo(d.razonSocial), conFactura: d.conFactura ?? false,
        escuela: textoONulo(d.escuela), puesto: textoONulo(d.puesto), alumno: textoONulo(d.alumno), nivel: textoONulo(d.nivel),
        dependenciaMotivo: d.dependenciaMotivo ?? null, comentarios: d.comentarios ?? null, nota: textoONulo(d.nota),
      });
    } catch (e) {
      // Dos altas simultáneas con la misma llave: la segunda espera a la primera y choca en el índice único; que reintente.
      if (llave && esDuplicadoDeLlave(e)) throw new ErrorApi(409, 'SOLICITUD_EN_CURSO', 'Esa alta ya se está registrando; vuelve a intentar con la misma llave.');
      throw e;
    }
    const vehiculoIds = vehiculos.map(() => randomUUID());
    if (vehiculos.length > 0) {
      await this.m.insert(Vehiculo, vehiculos.map((v, i) => ({ ...base, id: vehiculoIds[i], titularId: id, ...datosVehiculo(v) })));
    }
    await this.bitacora.registrar({ entidad: 'titular', entidadId: id, privadaId: this.privadaId, accion: 'crear', despues: { tipo: d.tipo, nombre: d.nombre.trim(), dependenciaMotivo: d.dependenciaMotivo ?? null, nota: textoONulo(d.nota) } });
    // Spec 050: los documentos y las firmas del alta, en esta transacción y con el titular ya insertado (orden: titular → ancla → lo suyo). Si faltan, 422 y
    // no queda nada; si algo falla después, vuelven a quedar en espera.
    await this.altasEnEspera.ligar(id, d.documentosAlta, { tipo: d.tipo, tenencia: d.tipo === 'residente' ? textoONulo(d.tenencia) : null, nombre: d.nombre.trim(), unidadId: unidad?.id ?? null });
    if (fiscales?.datos) await this.agregarFiscales(id, fiscales.datos);
    const tagIds: string[] = [];
    for (const t of tags) {
      tagIds.push(await this.insertarTag(id, unidad?.id ?? null, t.numero, t.vehiculoIndice === undefined ? null : vehiculoIds[t.vehiculoIndice], regla.sinCobro));
    }
    return { id, tagIds };
  }

  /** TAGs (y vehículos) nuevos de un titular que ya existe, dentro del ticket (REQ-54). Devuelve los ids de los TAGs en orden. */
  async agregarTagsInterno(titularId: string, vehiculos: VehiculoNuevoDto[], tags: TagNuevoDto[]): Promise<string[]> {
    const titular = await this.titularParaAlta(titularId);
    this.lanzar([...this.validarVehiculos(vehiculos), ...this.validarTags(tags, vehiculos.length, 'tags', true), ...(await this.validarVehiculoIds(titularId, tags))]);
    const regla = await this.reglaAlta(titular.tipo as TipoTitularDto);
    await this.tomarNumeros(tags.map((x) => x.numero));
    const s = this.contexto.sesion();
    const base = { empresaId: s.empresaId as string, privadaId: this.privadaId, creadoPor: s.usuarioId };
    const vehiculoIds = vehiculos.map(() => randomUUID());
    if (vehiculos.length > 0) {
      await this.m.insert(Vehiculo, vehiculos.map((v, i) => ({ ...base, id: vehiculoIds[i], titularId, ...datosVehiculo(v) })));
    }
    const ids: string[] = [];
    for (const x of tags) ids.push(await this.insertarTag(titularId, titular.unidadId, x.numero, x.vehiculoIndice === undefined ? x.vehiculoId ?? null : vehiculoIds[x.vehiculoIndice], regla.sinCobro));
    return ids;
  }

  /** Validaciones del alta sin escribir nada (vista previa del cobro). */
  /** `exigirNumeros=false` (vista previa): un número vacío o mal formado no es error; los bien formados se validan igual. */
  async validarAltaSinEscribir(titular: CrearTitularDto | null, vehiculos: VehiculoNuevoDto[], tags: TagNuevoDto[], titularId?: string, exigirNumeros = true, reutiliza: ReadonlySet<string> = new Set()): Promise<void> {
    const campos = [
      ...(titular ? this.validar(titular, true, titular.tipo) : []), ...this.validarVehiculos(vehiculos), ...this.validarTags(tags, vehiculos.length, 'tags', !titular, exigirNumeros),
      ...(titularId ? await this.validarVehiculoIds(titularId, tags) : []), ...(titular?.datosFiscales ? this.fiscales(titular.tipo, titular.datosFiscales, 'datosFiscales.').campos : []),
    ];
    if (titular?.tipo === 'residente' && !titular.unidadId) campos.push({ campo: 'unidadId', codigo: 'invalido', mensaje: 'Un residente necesita su unidad.' });
    this.lanzar(campos);
    await this.verificarNumeros(tags.map((x) => x.numero).filter((n) => exigirNumeros || NUMERO_TAG.test(n ?? '')), reutiliza);
    if (!titular) return;
    await this.altasEnEspera.exigirSinRegistrar(titular.documentosAlta);
    await this.exigirCelularLibre(titular.celular);
  }

  private async insertarTag(titularId: string, unidadId: string | null, numero: string, vehiculoId: string | null, sinCobro: boolean): Promise<string> {
    const s = this.contexto.sesion();
    const id = randomUUID();
    await this.m.insert(Tag, { id, empresaId: s.empresaId as string, privadaId: this.privadaId, numero, titularId, unidadId, vehiculoId, sinCobro, creadoPor: s.usuarioId });
    await entregarNumero(this.m, this.privadaId, numero, s.usuarioId);
    await this.bitacora.registrar({ entidad: 'tag', entidadId: id, privadaId: this.privadaId, accion: 'crear', despues: { numero, titularId, sinCobro, estadoAdmin: 'activo' } });
    return id;
  }

  async crearTag(titularId: string, d: CrearTagDto): Promise<TitularFichaDto> {
    const titular = await this.titularParaAlta(titularId);
    this.lanzar(this.validarTags([{ numero: d.numero }], 0));
    const regla = await this.reglaAlta(titular.tipo as TipoTitularDto);
    this.exigirAltaSinCobro(titular.tipo as TipoTitularDto, regla);
    if (regla.sinCobro) throw new EntregaConTicket();
    if (d.vehiculoId && !(await this.m.existsBy(Vehiculo, { id: d.vehiculoId, privadaId: this.privadaId, titularId }))) throw NO_ENCONTRADO();
    await this.tomarNumeros([d.numero]);
    await this.insertarTag(titularId, titular.unidadId, d.numero, d.vehiculoId ?? null, regla.sinCobro);
    return this.ficha(titularId);
  }

  async crearVehiculo(titularId: string, d: CrearVehiculoDto): Promise<TitularFichaDto> {
    await this.titular(titularId);
    this.lanzar(this.validarVehiculos([d], 'vehiculo'));
    const s = this.contexto.sesion();
    const id = randomUUID();
    await this.m.insert(Vehiculo, { id, empresaId: s.empresaId as string, privadaId: this.privadaId, titularId, ...datosVehiculo(d), creadoPor: s.usuarioId });
    await this.bitacora.registrar({ entidad: 'vehiculo', entidadId: id, privadaId: this.privadaId, accion: 'crear', despues: { titularId, ...datosVehiculo(d) } });
    return this.ficha(titularId);
  }

  // --- lecturas ---

  private async titular(id: string, privadaId = this.privadaId): Promise<Titular> {
    const t = await this.m.findOneBy(Titular, { id, privadaId });
    if (!t) throw NO_ENCONTRADO();
    return t;
  }

  /** El titular FOR SHARE antes de dar de alta TAGs: su tipo decide `sin_cobro` y un cambio de tipo en curso no puede colarse. */
  private async titularParaAlta(id: string): Promise<Titular> {
    const t = await this.m.createQueryBuilder(Titular, 't').setLock('pessimistic_read').where('t.id = :id AND t.privadaId = :p', { id, p: this.privadaId }).getOne();
    if (!t) throw NO_ENCONTRADO();
    return t;
  }

  async ficha(id: string): Promise<TitularFichaDto> {
    const t = await this.titular(id);
    const ce = await contextoEstado(this.m, this.privadaId, this.config);
    const [unidad, vehiculos, todos, tickets, fiscales] = await Promise.all([
      t.unidadId ? this.m.findOneBy(Unidad, { id: t.unidadId }) : null,
      this.m.find(Vehiculo, { where: { titularId: id }, order: { placas: 'ASC', creadoEn: 'ASC' } }),
      this.m.find(Tag, { where: { titularId: id }, order: { numero: 'ASC', creadoEn: 'ASC' } }),
      this.m.find(Ticket, { where: { titularId: id }, order: { creadoEn: 'DESC' }, take: 20 }),
      this.fiscalesDe(id),
    ]);
    const tags = ultimaAsignacion(todos); // «reemplaza a» y «reemplazado por» se buscan en todas
    const marbetes = vehiculos.length ? await this.m.find(Marbete, { where: { vehiculoId: In(vehiculos.map((v) => v.id)) } }) : [];
    const [autor, importacion] = await Promise.all([
      t.creadoPor ? this.m.findOne(Usuario, { where: { id: t.creadoPor }, select: { id: true, nombre: true } }) : null,
      t.importacionId ? this.m.findOne(Importacion, { where: { id: t.importacionId }, select: { id: true, confirmadaEn: true, creadoEn: true } }) : null,
    ]);
    // Spec 008: en cobro por casa, cada TAG dice si lo cubre la casa y la ficha trae el estado de la casa que paga por el titular.
    const porCasa = (await modalidadCobro(this.m, this.privadaId)) === 'por_unidad';
    const cubre = (x: Tag): boolean | undefined =>
      porCasa ? cubiertoPorCasa('por_unidad', { tipoTitular: t.tipo as TipoTitularDto, titularActivo: t.estado === 'activo', unidadId: t.unidadId, sinCobro: x.sinCobro, estadoAdmin: x.estadoAdmin as TagVistaDto['estadoAdmin'] }) : undefined;
    const casa = porCasa && unidad && t.tipo === 'residente' && t.estado === 'activo' ? vistaCasa(unidad, ce) : null;
    const [anulados, aviso] = await Promise.all([altasAnuladas(this.m, tags), leerAviso(this.m, id)]);
    const portal = await this.vistaPortal(t);
    return {
      id: t.id, tipo: t.tipo as TipoTitularDto, nombre: t.nombre, celular: celularVisible(t.celular), telefonoProvisional: esTelefonoProvisional(t.celular), correo: t.correo, estado: t.estado as 'activo' | 'baja',
      motivoBaja: t.motivoBaja, tenencia: t.tenencia, razonSocial: t.razonSocial, conFactura: t.conFactura, escuela: t.escuela, puesto: t.puesto,
      alumno: t.alumno, nivel: t.nivel, dependenciaMotivo: t.dependenciaMotivo, comentarios: t.comentarios, nota: t.nota,
      unidad: unidad ? { id: unidad.id, clave: unidad.clave } : null,
      vehiculos: vehiculos.map((v) => ({ id: v.id, marcaModelo: v.marcaModelo, placas: v.placas, marbete: marbetes.find((x) => x.vehiculoId === v.id)?.folio ?? null })),
      tags: tags.map((x) => vistaTag(x, t, ce, vehiculos, todos, cubre(x), anulados)),
      ultimosTickets: tickets.map((k) => ({ id: k.id, folio: k.folio, estado: k.estado, totalCentavos: k.totalCentavos, creadoEn: k.creadoEn.toISOString() })),
      datosFiscales: fiscales ? [fiscales] : [],
      alta: {
        en: t.creadoEn.toISOString(),
        por: autor ? { id: autor.id, nombre: autor.nombre } : null,
        importacion: importacion ? { id: importacion.id, en: (importacion.confirmadaEn ?? importacion.creadoEn).toISOString() } : null,
      },
      avisosWhatsapp: vistaAviso(aviso, t.celular),
      accesoPadresSuspendido: tags.some((x) => accesoPadresSuspendido(x, t, ce)),
      ...(casa ? { casa } : {}),
      ...(portal ? { portal } : {}),
    };
  }

  /** Spec 031: se omite con el portal apagado o si el titular no es un residente activo con celular real. */
  private async vistaPortal(t: Titular): Promise<PortalVistaDto | null> {
    const celular = celularVisible(t.celular);
    if (!this.config.residentesHabilitado || t.tipo !== 'residente' || t.estado !== 'activo' || celular === null) return null;
    return { activadoEn: (await cuentaDeTitular(this.m, t.id))?.activadoEn ?? null };
  }

  /**
   * Spec 031: restablece el portal del residente desde la caja (borra su cuenta y cierra sus sesiones). El titular se lee con la RLS de la
   * privada activa y **sin** FOR SHARE: el alta del portal toma primero el candado `cuenta:` y luego el titular, y aquí `residente_restablecer`
   * toma `cuenta:` sin ningún candado de fila antes (al revés habría deadlock). Dos restablecimientos a la vez: uno borra (200) y el otro no
   * encuentra cuenta (409 `PORTAL_SIN_ACTIVAR`). La bitácora va en la misma transacción, sin celular ni hash.
   */
  async restablecerPortal(id: string): Promise<TitularFichaDto> {
    const t = await this.titular(id);
    if (t.estado === 'baja') throw new ErrorApi(409, 'TITULAR_EN_BAJA', 'El titular está dado de baja: no se puede restablecer su portal.');
    const celular = celularVisible(t.celular);
    if (celular === null) throw new ErrorApi(422, 'SIN_CELULAR', 'El titular no tiene celular: captúralo antes de restablecer su portal.');
    const sinPortal = () => new ErrorApi(409, 'PORTAL_SIN_ACTIVAR', 'El residente no tiene contraseña del portal que restablecer.');
    if (!this.config.residentesHabilitado || t.tipo !== 'residente') throw sinPortal();
    const cuenta = await cuentaDeTitular(this.m, id);
    if (!cuenta) throw sinPortal();
    const r = await restablecerCuenta(this.m, cuenta.celular);
    if (r.resultado !== 'ok') throw sinPortal();
    await this.bitacora.registrar({ entidad: 'titular', entidadId: id, privadaId: this.privadaId, accion: 'restablecer_portal', despues: { cuentaId: r.cuentaId, sesionesCerradas: r.sesiones } });
    return this.ficha(id);
  }

  /** REQ-16: sin paginación (son unas decenas). Un titular dado de baja no aparece: no se puede completar (409 `TITULAR_EN_BAJA`). */
  async sinTelefono(): Promise<TitularSinTelefonoDto[]> {
    const filas: { id: string; nombre: string; tipo: TitularSinTelefonoDto['tipo']; unidad_id: string | null; unidad_clave: string | null }[] = await this.m.query(
      `SELECT t.id, t.nombre, t.tipo, u.id AS unidad_id, u.clave AS unidad_clave FROM titulares t LEFT JOIN unidades u ON u.id = t.unidad_id
       WHERE t.privada_id = $1 AND t.celular = $2 AND t.estado = 'activo' ORDER BY t.tipo, u.clave NULLS LAST, t.nombre, t.id`,
      [this.privadaId, TELEFONO_PROVISIONAL],
    );
    return filas.map((f) => ({ id: f.id, nombre: f.nombre, tipo: f.tipo, unidad: f.unidad_id ? { id: f.unidad_id, clave: f.unidad_clave as string } : null }));
  }

  // --- ediciones (supervisor y administrador) ---

  async editar(id: string, d: EditarTitularDto): Promise<TitularFichaDto> {
    const { actual, numeroNuevo, cambioCelular } = await this.tomarParaEditar(id, d);
    // Spec 008 (P-16, R-7): un residente que cambia de casa en una privada por casa: privada (FOR SHARE) → titular (FOR UPDATE) →
    // casa nueva (FOR SHARE) → sus TAGs.
    const cambiaCasa = !!d.unidadId && d.unidadId !== actual.unidadId;
    const casa = cambiaCasa ? await this.bloquearCambioDeCasa(actual, d.unidadId as string) : null;
    const campos = this.validar(d, false, actual.tipo);
    // REQ-14: sin teléfono real no se guarda ninguna edición, aunque se edite otro campo.
    if (d.celular === undefined && exigeTelefono(actual.tipo) && celularVisible(actual.celular) === null) campos.push({ campo: 'celular', codigo: 'requerido', mensaje: TELEFONO_DE_10 });
    // Spec 040 (A9): editar no pide lo que ya faltaba, pero no deja vacío un obligatorio que tenía valor (con el puesto que quede).
    for (const k of obligatoriosDeAlta(actual.tipo, d.puesto !== undefined ? textoONulo(d.puesto) : actual.puesto)) {
      const tenia = lleno(k === 'celular' ? celularVisible(actual.celular) : actual[k]);
      if (d[k] !== undefined && !lleno(d[k]) && tenia && !campos.some((c) => c.campo === k)) campos.push({ campo: k, codigo: 'requerido', mensaje: FALTA[k] });
    }
    this.lanzar(campos);
    // Primero el número en uso: no se pregunta por la cuenta de un número que se va a rechazar.
    if (numeroNuevo) await this.exigirCelularLibre(numeroNuevo, id);
    const conservar = cambioCelular ? await this.conservarCuenta(d.cuentaPortal, id) : false;
    const s = this.contexto.sesion();
    const unidad = d.unidadId ? await this.unidadDePrivada(d.unidadId, actual.unidadId) : null;
    const cambios: Partial<Titular> = { actualizadoEn: new Date(), actualizadoPor: s.usuarioId };
    if (d.nombre !== undefined) cambios.nombre = (d.nombre as string).trim();
    if (d.conFactura !== undefined && d.conFactura !== null) cambios.conFactura = d.conFactura;
    // Mandar "" o null en un opcional lo vacía (REQ-52).
    for (const k of ['tenencia', 'razonSocial', 'escuela', 'puesto', 'alumno', 'nivel', 'dependenciaMotivo', 'comentarios'] as const) {
      if (d[k] !== undefined) cambios[k] = textoONulo(d[k]);
    }
    if (d.correo !== undefined) cambios.correo = normalizarCorreo(d.correo);
    if (d.celular !== undefined) cambios.celular = normalizarCelular(d.celular);
    if (unidad) cambios.unidadId = unidad.id;
    if (['nombre', 'celular', 'razonSocial', 'alumno'].some((k) => (d as Record<string, unknown>)[k] !== undefined)) {
      cambios.busqueda = normalizarTexto(`${cambios.nombre ?? actual.nombre} ${(d.razonSocial !== undefined ? cambios.razonSocial : actual.razonSocial) ?? ''} ${(d.alumno !== undefined ? cambios.alumno : actual.alumno) ?? ''} ${(d.celular !== undefined ? cambios.celular : celularVisible(actual.celular)) ?? ''}`);
    }
    await this.m.update(Titular, { id }, cambios as object);
    // Los TAGs que tenían la unidad del titular siguen a su titular (REQ-112).
    if (unidad && unidad.id !== actual.unidadId) await this.m.update(Tag, { titularId: id, unidadId: actual.unidadId ?? IsNull() }, { unidadId: unidad.id });
    if (casa) await this.espejarTitular(id, casa.id, [], 'Cambio de casa');
    const antes = Object.fromEntries(Object.keys(cambios).filter((k) => !['actualizadoEn', 'actualizadoPor', 'busqueda'].includes(k)).map((k) => [k, k === 'celular' ? celularVisible(actual.celular) : (actual as unknown as Record<string, unknown>)[k]]));
    const despues = Object.fromEntries(Object.keys(antes).map((k) => [k, (cambios as Record<string, unknown>)[k]]));
    await this.bitacora.registrar({ entidad: 'titular', entidadId: id, privadaId: this.privadaId, accion: 'editar', antes, despues });
    if (!cambioCelular) return this.ficha(id);
    const portalCambio = await this.moverCuenta(id, cambioCelular.anterior, cambioCelular.nuevo, conservar, d.cuentaPortal);
    return { ...(await this.ficha(id)), portalCambio };
  }

  /**
   * SCRUM-84: con `celular` en el cuerpo, toma los candados en orden (`cuenta:` de los dos números → privada → titular) y relee al titular: si su
   * celular, tipo o estado cambiaron entretanto, 409 `TITULAR_CAMBIO` (sin eso se pisaría el número sin mover la cuenta). `numeroNuevo`: el número
   * real al que cambia un titular activo de cualquier tipo; `cambioCelular`: además es residente y su cuenta del portal se mueve.
   */
  private async tomarParaEditar(id: string, d: EditarTitularDto): Promise<{ actual: Titular; numeroNuevo: string | null; cambioCelular: { anterior: string | null; nuevo: string } | null }> {
    const leido = await this.titular(id);
    if (d.celular === undefined) return { actual: leido, numeroNuevo: null, cambioCelular: null };
    const anterior = celularVisible(leido.celular);
    const nuevo = celularVisible(normalizarCelular(d.celular));
    const numeroNuevo = leido.estado === 'activo' && nuevo !== anterior ? nuevo : null;
    if (numeroNuevo) await bloquearCuentas(this.m, [anterior, numeroNuevo]);
    await modalidadBloqueada(this.m, this.privadaId);
    const actual = await this.m.createQueryBuilder(Titular, 't').setLock('pessimistic_write').where('t.id = :id AND t.privadaId = :p', { id, p: this.privadaId }).getOne();
    if (!actual) throw NO_ENCONTRADO();
    if (actual.celular !== leido.celular || actual.tipo !== leido.tipo || actual.estado !== leido.estado) throw TITULAR_CAMBIO();
    return { actual, numeroNuevo, cambioCelular: numeroNuevo && leido.tipo === 'residente' ? { anterior, nuevo: numeroNuevo } : null };
  }

  /**
   * SCRUM-84: el único punto de la pregunta de la caja («¿es la misma persona o el número estaba mal?», pendiente del Chief). Devuelve si la cuenta
   * del portal se conserva. Solo se exige cuando el titular está ligado a una cuenta; con el portal apagado nadie puede preguntarla y se retira.
   */
  private async conservarCuenta(pedido: EditarTitularDto['cuentaPortal'], id: string): Promise<boolean> {
    // Sin liga no hay contraseña suya que llevar: aunque el número tenga una cuenta, es de otros.
    if ((await cuentaDeTitular(this.m, id)) === null) return false;
    if (pedido) return pedido === 'conservar';
    if (!this.config.residentesHabilitado) return false;
    const mensaje = 'Indica si es la misma persona.';
    throw new ErrorApi(422, 'CUENTA_PORTAL_SIN_DECIDIR', mensaje, { campos: [{ campo: 'cuentaPortal', codigo: 'requerido', mensaje }] });
  }

  /** SCRUM-84: mueve, separa o retira la cuenta y lo deja en la bitácora, sin celulares (ni nombres de otros titulares). */
  private async moverCuenta(id: string, anterior: string | null, nuevo: string | null, conservar: boolean, decision?: string): Promise<CambioPortal> {
    const r = await cambiarCelularPortal(this.m, id, anterior, nuevo, conservar);
    if (r.resultado !== 'sin_cuenta') {
      await this.bitacora.registrar({
        entidad: 'titular', entidadId: id, privadaId: this.privadaId, accion: 'cambiar_celular_portal',
        despues: { decision: decision ?? null, resultado: r.resultado, cuentaId: r.cuentaId, cuentaAnteriorId: r.cuentaAnteriorId, sesionesCerradas: r.sesiones },
      });
    }
    return r.resultado;
  }

  /** SCRUM-84: el celular con el que hoy entra al portal (residente activo), o nulo. */
  private celularDePortal(t: Titular): string | null {
    return t.tipo === 'residente' && t.estado === 'activo' ? celularVisible(t.celular) : null;
  }

  /** SCRUM-84: tras bloquear la fila, su número de portal tiene que ser el del candado `cuenta:` que ya se tomó. */
  private exigirMismoPortal(leido: Titular, actual: Titular): void {
    const celular = this.celularDePortal(actual);
    if (celular !== null && celular !== this.celularDePortal(leido)) throw TITULAR_CAMBIO();
  }

  /** Cambio de casa en cobro por casa: bloquea al titular, la casa nueva y sus TAGs (en ese orden); nula si no aplica. */
  private async bloquearCambioDeCasa(actual: Titular, unidadId: string): Promise<Unidad | null> {
    // La privada FOR SHARE es el primer bloqueo (antes del titular): la modalidad no cambia hasta que termine la edición.
    if (actual.tipo !== 'residente' || actual.estado !== 'activo' || (await modalidadBloqueada(this.m, this.privadaId)) !== 'por_unidad') return null;
    await this.m.createQueryBuilder(Titular, 't').setLock('pessimistic_write').where('t.id = :id AND t.privadaId = :p', { id: actual.id, p: this.privadaId }).getOne();
    const casa = await this.casaParaEspejo(actual.tipo, actual.estado, unidadId);
    await this.m.createQueryBuilder(Tag, 'g').setLock('pessimistic_write').where('g.titularId = :id AND g.privadaId = :p', { id: actual.id, p: this.privadaId }).orderBy('g.id').getMany();
    return casa;
  }

  /** REQ-9: se conserva el historial; sus TAGs activos se cancelan y salen de la carga. */
  async baja(id: string, d: BajaDto): Promise<TitularFichaDto> {
    const t = await this.titular(id);
    if (!lleno(d.motivo)) throw new ErrorApi(422, 'MOTIVO_REQUERIDO', 'La baja necesita un motivo.');
    const s = this.contexto.sesion();
    // Spec 019 (B2): candados en el orden global antes de escribir: privada FOR SHARE → titular FOR UPDATE → sus TAGs FOR UPDATE
    // ORDER BY id. Así un cobro o una suspensión en curso de estos TAGs termina antes y aquí se leen ya bloqueados.
    await bloquearCuentas(this.m, [this.celularDePortal(t)]);
    await modalidadBloqueada(this.m, this.privadaId);
    const bloqueado = await this.m.createQueryBuilder(Titular, 't').setLock('pessimistic_write').where('t.id = :id AND t.privadaId = :p', { id, p: this.privadaId }).getOne();
    if (bloqueado) this.exigirMismoPortal(t, bloqueado);
    const tags = await this.m.createQueryBuilder(Tag, 'g').setLock('pessimistic_write').where('g.titularId = :id AND g.privadaId = :p', { id, p: this.privadaId }).orderBy('g.id').getMany();
    await this.m.update(Titular, { id }, { estado: 'baja', motivoBaja: d.motivo, actualizadoEn: new Date(), actualizadoPor: s.usuarioId });
    const suspendidos = tags.some((x) => x.estadoAdmin !== 'cancelado' && x.suspendidoDesde);
    const h = suspendidos ? await this.periodoHoy() : null;
    for (const tag of tags.filter((x) => x.estadoAdmin !== 'cancelado')) {
      // Spec 019 (P4): un TAG suspendido se reanuda antes de cancelarse; los meses suspendidos no se cobran.
      if (tag.suspendidoDesde) await this.reanudarTag(tag, `Baja del titular: ${d.motivo}`, t.tipo, h as string);
      await this.m.update(Tag, { id: tag.id }, { estadoAdmin: 'cancelado', motivoEstado: `Baja del titular: ${d.motivo}`, actualizadoEn: new Date(), actualizadoPor: s.usuarioId });
      await this.bitacora.registrar({ entidad: 'tag', entidadId: tag.id, privadaId: this.privadaId, accion: 'cancelar', antes: { estadoAdmin: tag.estadoAdmin }, despues: { estadoAdmin: 'cancelado' }, motivo: `Baja del titular: ${d.motivo}` });
    }
    await this.bitacora.registrar({ entidad: 'titular', entidadId: id, privadaId: this.privadaId, accion: 'baja', antes: { estado: t.estado }, despues: { estado: 'baja' }, motivo: d.motivo });
    // SCRUM-84: un número reciclado no debe abrir los datos de quien se dio de baja.
    if (this.celularDePortal(t)) await this.moverCuenta(id, this.celularDePortal(t), null, false);
    return this.ficha(id);
  }

  /** Spec 004, R-6: la escriben los tres roles; un titular en baja no la cambia (409 `TITULAR_EN_BAJA`). */
  async nota(id: string, d: NotaTitularDto): Promise<TitularFichaDto> {
    const t = await this.titular(id);
    if (t.estado === 'baja') throw new ErrorApi(409, 'TITULAR_EN_BAJA', 'El titular está dado de baja: no se puede cambiar su nota.');
    const nota = textoONulo(d.nota);
    if (notaLarga(nota)) this.lanzar([{ campo: 'nota', codigo: 'invalido', mensaje: 'La nota admite hasta 300 caracteres.' }]);
    await this.m.update(Titular, { id }, { nota, actualizadoEn: new Date(), actualizadoPor: this.contexto.sesion().usuarioId });
    await this.bitacora.registrar({ entidad: 'titular', entidadId: id, privadaId: this.privadaId, accion: 'nota', antes: { nota: t.nota }, despues: { nota } });
    return this.ficha(id);
  }

  /**
   * Spec 021 (AC-13, AC-14): el titular acepta o retira los avisos de pago por WhatsApp, desde la caja o (con `autor`) desde su portal.
   * Se acepta para el celular que tiene hoy: sin celular real, 422 `SIN_CELULAR`. Si lo que vale hoy no cambia, no escribe nada.
   * El titular va FOR SHARE: un cambio de celular en curso termina antes y aquí se lee ya cambiado.
   */
  async avisosWhatsapp(id: string, acepta: boolean, autor?: AutorResidente): Promise<AvisosWhatsappVistaDto> {
    const a = this.autoria(autor);
    if (autor && id !== autor.titularId) throw NO_ENCONTRADO();
    const t = await this.m.createQueryBuilder(Titular, 't').setLock('pessimistic_read').where('t.id = :id AND t.privadaId = :p', { id, p: a.privadaId }).getOne();
    if (!t) throw NO_ENCONTRADO();
    if (t.estado === 'baja') throw new ErrorApi(409, 'TITULAR_EN_BAJA', 'El titular está dado de baja: no se pueden cambiar sus avisos.');
    const fila = await leerAviso(this.m, id);
    const antes = vistaAviso(fila, t.celular);
    const celular = celularVisible(t.celular);
    if (acepta && celular === null) throw new ErrorApi(422, 'SIN_CELULAR', 'El titular no tiene celular: captúralo antes de activar los avisos por WhatsApp.');
    if (antes.acepta === acepta) return antes;
    await guardarAviso(this.m, {
      empresaId: t.empresaId, privadaId: t.privadaId, titularId: id, celular: celular as string, acepta,
      origen: autor ? 'portal' : 'caja', usuarioId: a.actualizadoPor, cuentaResidenteId: autor?.cuentaResidenteId ?? null,
    });
    await this.bitacora.registrar({
      entidad: 'titular', entidadId: id, privadaId: a.privadaId, accion: 'avisos_whatsapp',
      antes: { acepta: antes.acepta }, despues: { acepta, origen: autor ? 'portal' : 'caja' }, ...a.bitacora,
    });
    return vistaAviso(await leerAviso(this.m, id), t.celular);
  }

  /**
   * Spec 005 (R-2 a R-5, R-8): cambia el tipo con motivo y recalcula `sin_cobro` de sus TAGs no cancelados sin tocar lo pagado.
   * Los datos del tipo anterior (razón social, escuela, alumno, nivel, puesto) se conservan (D5-7).
   */
  async convertirTipo(id: string, d: ConvertirTipoDto): Promise<TitularFichaDto> {
    // Orden de bloqueo: el titular (FOR UPDATE) y luego sus TAGs (FOR UPDATE, por id). El cobro y el alta de TAGs toman el
    // titular FOR SHARE antes que los TAGs, así que esperan a que termine la conversión (o ella a que terminen ellos) y nunca
    // se cruzan; el INSERT con FK a `titulares` (FOR KEY SHARE) ya no espera a una conversión que espera sus TAGs.
    // Spec 008 (R-7): antes que todo, la privada FOR SHARE (orden global privada → titular → unidad → TAGs): la modalidad que lee
    // `casaParaEspejo` no cambia hasta que termine la conversión.
    // SCRUM-84: antes van los candados `cuenta:`: el del número que tenía, si deja de ser residente, y el que se va a revisar (al quedar como
    // residente, siempre; en los demás tipos, solo si cambia).
    const leido = await this.titular(id);
    const dePortal = d.tipo !== 'residente' ? this.celularDePortal(leido) : null;
    const quedaria = lleno(d.celular) ? celularVisible(normalizarCelular(d.celular)) : celularVisible(leido.celular);
    await bloquearCuentas(this.m, [dePortal, d.tipo === 'residente' || quedaria !== celularVisible(leido.celular) ? quedaria : null]);
    await modalidadBloqueada(this.m, this.privadaId);
    const actual = await this.m.createQueryBuilder(Titular, 't').setLock('pessimistic_write').where('t.id = :id AND t.privadaId = :p', { id, p: this.privadaId }).getOne();
    if (!actual) throw NO_ENCONTRADO();
    if (d.tipo !== 'residente') this.exigirMismoPortal(leido, actual);
    // El número que se revisa tiene que ser el del candado.
    if ((d.tipo === 'residente' || lleno(d.celular)) && actual.celular !== leido.celular) throw TITULAR_CAMBIO();
    // Spec 008 (P-15, R-7): si queda como residente en una privada por casa, su casa (FOR SHARE) va entre el titular y sus TAGs.
    const casa = await this.casaParaEspejo(d.tipo, actual.estado, d.unidadId ?? actual.unidadId);
    const tags = await this.m.createQueryBuilder(Tag, 'g').setLock('pessimistic_write').where('g.titularId = :id AND g.privadaId = :p', { id, p: this.privadaId }).orderBy('g.id').getMany();
    if (actual.estado === 'baja') throw new ErrorApi(409, 'TITULAR_EN_BAJA', 'El titular está dado de baja: no se puede cambiar su tipo.');
    if (d.tipo === actual.tipo) throw new ErrorApi(422, 'TIPO_SIN_CAMBIO', 'El titular ya es de ese tipo.');
    if (!lleno(d.motivo)) throw new ErrorApi(422, 'MOTIVO_REQUERIDO', 'El cambio de tipo necesita un motivo.');
    const motivo = d.motivo.trim();

    // Sin celular en el cuerpo se valida el que tiene: el provisional cuenta como ausente (003/REQ-13).
    const campos = this.validarCelular(lleno(d.celular) ? d.celular : celularVisible(actual.celular), exigeTelefono(d.tipo), true);
    if (lleno(d.tenencia) && !TENENCIAS.includes(d.tenencia)) campos.push({ campo: 'tenencia', codigo: 'invalido', mensaje: 'La tenencia es propietario o inquilino.' });
    if (d.tipo === 'residente' && !d.unidadId && !actual.unidadId) campos.push({ campo: 'unidadId', codigo: 'invalido', mensaje: 'Un residente necesita su unidad.' });
    this.lanzar(campos);
    const unidad = d.unidadId ? await this.unidadDePrivada(d.unidadId, actual.unidadId) : null;

    const celular = lleno(d.celular) ? normalizarCelular(d.celular) : esTelefonoProvisional(actual.celular) && !exigeTelefono(d.tipo) ? null : actual.celular;
    // Al quedar como residente se revisa aunque no cambie: un proveedor que comparte número entraría a la cuenta del vecino.
    if (d.tipo === 'residente' || celularVisible(celular) !== celularVisible(actual.celular)) await this.exigirCelularLibre(celular, id);
    const tenencia = d.tipo !== 'residente' ? null : d.tenencia !== undefined ? textoONulo(d.tenencia) : actual.tenencia;
    const unidadId = unidad?.id ?? actual.unidadId;
    const s = this.contexto.sesion();
    await this.m.update(Titular, { id }, {
      tipo: d.tipo, tenencia, unidadId, celular, actualizadoEn: new Date(), actualizadoPor: s.usuarioId,
      busqueda: normalizarTexto(`${actual.nombre} ${actual.razonSocial ?? ''} ${actual.alumno ?? ''} ${celularVisible(celular) ?? ''}`),
    });
    // Los TAGs que tenían la unidad del titular siguen a su titular (REQ-112).
    if (unidad && unidad.id !== actual.unidadId) await this.m.update(Tag, { titularId: id, unidadId: actual.unidadId ?? IsNull() }, { unidadId: unidad.id });
    await this.bitacora.registrar({
      entidad: 'titular', entidadId: id, privadaId: this.privadaId, accion: 'convertir', motivo,
      antes: { tipo: actual.tipo, tenencia: actual.tenencia, unidadId: actual.unidadId, celular: celularVisible(actual.celular) },
      despues: { tipo: d.tipo, tenencia, unidadId, celular: celularVisible(celular) },
    });
    if (dePortal) await this.moverCuenta(id, dePortal, null, false);

    // R-4/R-5: solo los TAGs cuyo `sin_cobro` cambia; los cancelados quedan intactos. Al dejar de cobrarse, `pagado_hasta` no se toca.
    const sinCobro = sinCobroDeTipo(d.tipo, await this.tarifaSiEspecial(d.tipo));
    const { hoy, diaInicio } = await contextoEstado(this.m, this.privadaId, this.config);
    const mes = (x: string | null) => (x === null ? null : normalizarMes(x));
    for (const tag of tags.filter((x) => x.estadoAdmin !== 'cancelado' && x.sinCobro !== sinCobro)) {
      const sinCobroDesde = sinCobro ? hoy : null;
      // Spec 008 (P-15): con casa, el TAG que vuelve a cobrarse toma lo pagado por la casa (lo escribe `espejarCasa`, abajo) y no arrastra adeudo propio.
      const pagadoHasta = sinCobro ? mes(tag.pagadoHasta) : casa ? mes(casa.pagadoHasta) : pagadoHastaAlReconvertir(tag.pagadoHasta, tag.sinCobroDesde, hoy, diaInicio);
      // `pagado_hasta` guarda la etiqueta del periodo (el mes en que empieza, spec 007) en su día 1, con cualquier día de inicio.
      const nuevoPagado = sinCobro || casa ? {} : { pagadoHasta: pagadoHasta === null ? null : `${pagadoHasta}-01` };
      await this.m.update(Tag, { id: tag.id }, { sinCobro, sinCobroDesde, ...nuevoPagado, actualizadoEn: new Date(), actualizadoPor: s.usuarioId });
      await this.bitacora.registrar({
        entidad: 'tag', entidadId: tag.id, privadaId: this.privadaId, accion: 'convertir', motivo,
        antes: { sinCobro: tag.sinCobro, sinCobroDesde: tag.sinCobroDesde, pagadoHasta: mes(tag.pagadoHasta) },
        despues: { sinCobro, sinCobroDesde, pagadoHasta },
      });
    }
    if (casa) await this.espejarTitular(id, casa.id, tags.filter((x) => x.estadoAdmin !== 'cancelado' && x.sinCobro !== sinCobro).map((x) => x.id), motivo);
    return this.ficha(id);
  }

  /**
   * Spec 008 (P-15, P-16, R-7): la casa que paga por el titular si queda como residente activo con casa en una privada por casa,
   * bloqueada FOR SHARE (quien llama ya bloqueó al titular y bloquea sus TAGs después). Nula en los demás casos.
   */
  private casaParaEspejo(tipo: string, estado: string, unidadId: string | null | undefined): Promise<Unidad | null> {
    return casaParaEspejo(this.m, this.privadaId, tipo, estado, unidadId);
  }

  /** Los TAGs cubiertos del titular toman lo pagado por su casa; la bitácora lo deja por TAG (salvo los que ya registró `convertir`). */
  private async espejarTitular(titularId: string, unidadId: string, yaRegistrados: string[], motivo: string | null): Promise<void> {
    for (const c of await espejarCasa(this.m, this.privadaId, [unidadId], this.contexto.sesion().usuarioId, titularId)) {
      if (yaRegistrados.includes(c.tagId)) continue;
      const mes = (x: string | null) => (x ? normalizarMes(x) : null);
      if (c.antes !== c.despues) {
        await this.bitacora.registrar({
          entidad: 'tag', entidadId: c.tagId, privadaId: this.privadaId, accion: 'espejar_casa', motivo,
          antes: { pagadoHasta: mes(c.antes) }, despues: { pagadoHasta: mes(c.despues), unidadId },
        });
      }
      // Spec 019: también toma la suspensión de su casa (p. ej. al cambiarse a una casa suspendida).
      if (c.suspendidoAntes !== c.suspendidoDespues) {
        await this.bitacora.registrar({
          entidad: 'tag', entidadId: c.tagId, privadaId: this.privadaId, accion: c.suspendidoDespues ? 'suspender' : 'reanudar', motivo,
          antes: { suspendidoDesde: mes(c.suspendidoAntes) }, despues: { suspendidoDesde: mes(c.suspendidoDespues), unidadId },
        });
      }
    }
  }

  async editarVehiculo(id: string, d: EditarVehiculoDto): Promise<TitularFichaDto> {
    const v = await this.m.findOneBy(Vehiculo, { id, privadaId: this.privadaId });
    if (!v) throw NO_ENCONTRADO();
    // Sin el campo no cambia; con "" o null se vacía, mientras quede la marca o las placas.
    const nuevo = datosVehiculo({ marcaModelo: d.marcaModelo !== undefined ? d.marcaModelo : v.marcaModelo, placas: d.placas !== undefined ? d.placas : v.placas });
    // Spec 040: unas placas largas de antes (importadas) solo se rechazan si cambian.
    this.lanzar(this.validarVehiculos([nuevo], 'vehiculo').filter((c) => c.mensaje !== PLACAS_LARGAS || nuevo.placas !== v.placas));
    await this.m.update(Vehiculo, { id }, { marcaModelo: nuevo.marcaModelo, placas: nuevo.placas, placasNorm: nuevo.placasNorm, actualizadoEn: new Date(), actualizadoPor: this.contexto.sesion().usuarioId });
    await this.bitacora.registrar({ entidad: 'vehiculo', entidadId: id, privadaId: this.privadaId, accion: 'editar', antes: { marcaModelo: v.marcaModelo, placas: v.placas }, despues: { marcaModelo: nuevo.marcaModelo, placas: nuevo.placas } });
    return this.ficha(v.titularId);
  }

  /** Completar datos de un titular dado de baja no tiene caso: 409 `TITULAR_EN_BAJA` (la baja se conserva como historial). */
  private exigirActivo(t: Titular): void {
    if (t.estado === 'baja') throw new ErrorApi(409, 'TITULAR_EN_BAJA', 'El titular está dado de baja: no se pueden completar sus datos.');
  }

  /** Quién escribe: el usuario del panel (`actualizado_por`) o la cuenta de residente (`actualizado_por` NULL y autor en la bitácora). */
  private autoria(autor?: AutorResidente) {
    return autor ? { privadaId: autor.privadaId, actualizadoPor: null, bitacora: { empresaId: autor.empresaId, cuentaResidenteId: autor.cuentaResidenteId } } : { privadaId: this.privadaId, actualizadoPor: this.contexto.sesion().usuarioId, bitacora: {} };
  }

  /** REQ-129: escribe solo los datos que hoy están vacíos, con la validación del alta; todo o nada. */
  async completar(id: string, d: CompletarTitularDto): Promise<TitularFichaDto> {
    await this.completarDatos(id, d);
    return this.ficha(id);
  }

  /** `completar` sin la ficha de respuesta; con `autor` es la cuenta de residente (REQ-R26), que solo toca a su titular. */
  async completarDatos(id: string, d: CompletarTitularDto, autor?: AutorResidente): Promise<void> {
    const a = this.autoria(autor);
    if (autor && id !== autor.titularId) throw NO_ENCONTRADO();
    if (d.celular !== undefined) await bloquearCuentas(this.m, [normalizarCelular(d.celular)]);
    // Se bloquea la fila: dos cajas que completan a la vez se serializan y la segunda ve el dato ya capturado (409).
    const actual = await this.m.createQueryBuilder(Titular, 't').setLock('pessimistic_write').where('t.id = :id AND t.privadaId = :p', { id, p: a.privadaId }).getOne();
    if (!actual) throw NO_ENCONTRADO();
    this.exigirActivo(actual);
    const enviados = (Object.keys(COMPLETABLES) as (keyof CompletarTitularDto)[]).filter((k) => d[k] !== undefined);
    const campos: Campo[] = [];
    for (const k of enviados) {
      if (!lleno(d[k])) campos.push({ campo: k, codigo: 'invalido', mensaje: 'Escribe el dato que quieres completar.' });
      else if (COMPLETABLES[k] && !COMPLETABLES[k]?.includes(actual.tipo as TipoTitularDto)) campos.push({ campo: k, codigo: 'invalido', mensaje: 'Este dato no aplica a este tipo de titular.' });
    }
    if (enviados.length === 0) campos.push({ campo: 'cuerpo', codigo: 'invalido', mensaje: 'Manda al menos un dato para completar.' });
    this.lanzar([...campos, ...this.validar(d, false, actual.tipo, false)]);
    // El teléfono provisional cuenta como vacío (REQ-13): se puede completar.
    const yaCapturados = enviados.filter((k) => lleno(k === 'celular' ? celularVisible(actual.celular) : actual[k]));
    if (yaCapturados.length > 0) {
      throw new ErrorApi(409, 'DATO_YA_CAPTURADO', 'Ese dato ya está capturado: cambiarlo lo hace un supervisor.', { detalles: { campos: yaCapturados } });
    }
    if (d.celular !== undefined) await this.exigirCelularLibre(d.celular, id, a.privadaId);
    const cambios: Partial<Titular> = { actualizadoEn: new Date(), actualizadoPor: a.actualizadoPor };
    for (const k of enviados) {
      cambios[k] = k === 'celular' ? normalizarCelular(d[k]) : k === 'correo' ? normalizarCorreo(d[k]) : textoONulo(d[k]);
    }
    if (['celular', 'razonSocial', 'alumno'].some((k) => enviados.includes(k as keyof CompletarTitularDto))) {
      cambios.busqueda = normalizarTexto(`${actual.nombre} ${cambios.razonSocial ?? actual.razonSocial ?? ''} ${cambios.alumno ?? actual.alumno ?? ''} ${cambios.celular ?? celularVisible(actual.celular) ?? ''}`);
    }
    await this.m.update(Titular, { id }, cambios as object);
    await this.bitacora.registrar({
      entidad: 'titular', entidadId: id, privadaId: a.privadaId, accion: 'completar',
      antes: Object.fromEntries(enviados.map((k) => [k, k === 'celular' ? celularVisible(actual.celular) : actual[k]])), despues: Object.fromEntries(enviados.map((k) => [k, cambios[k]])), ...a.bitacora,
    });
  }

  /** REQ-129: completa la marca o las placas de un vehículo que las tiene vacías. */
  async completarVehiculo(id: string, d: CompletarVehiculoDto): Promise<TitularFichaDto> {
    const v = await this.completarVehiculoDatos(id, d);
    return this.ficha(v.titularId);
  }

  /** `completarVehiculo` sin la ficha; con `autor` solo sirve para un vehículo de ese titular (si no, 404). */
  async completarVehiculoDatos(id: string, d: CompletarVehiculoDto, autor?: AutorResidente): Promise<Vehiculo> {
    const a = this.autoria(autor);
    const v = await this.m.createQueryBuilder(Vehiculo, 'v').setLock('pessimistic_write').where('v.id = :id AND v.privadaId = :p', { id, p: a.privadaId }).getOne();
    if (!v || (autor && v.titularId !== autor.titularId)) throw NO_ENCONTRADO();
    this.exigirActivo(await this.titular(v.titularId, a.privadaId));
    const enviados = (['marcaModelo', 'placas'] as const).filter((k) => d[k] !== undefined);
    const campos: Campo[] = enviados.filter((k) => !lleno(d[k])).map((k) => ({ campo: k, codigo: 'invalido', mensaje: 'Escribe el dato que quieres completar.' }));
    if (enviados.length === 0) campos.push({ campo: 'cuerpo', codigo: 'invalido', mensaje: 'Manda al menos un dato para completar.' });
    if (!placasDentroDelTope(d.placas ?? '')) campos.push({ campo: 'placas', codigo: 'invalido', mensaje: PLACAS_LARGAS });
    this.lanzar(campos);
    const yaCapturados = enviados.filter((k) => lleno(v[k]));
    if (yaCapturados.length > 0) {
      throw new ErrorApi(409, 'DATO_YA_CAPTURADO', 'Ese dato ya está capturado: cambiarlo lo hace un supervisor.', { detalles: { campos: yaCapturados } });
    }
    // Solo se escriben los campos enviados: lo que no se mandó no se reescribe.
    const nuevo = datosVehiculo(d);
    const cambios: Partial<Vehiculo> = { actualizadoEn: new Date(), actualizadoPor: a.actualizadoPor };
    if (enviados.includes('marcaModelo')) cambios.marcaModelo = nuevo.marcaModelo;
    if (enviados.includes('placas')) Object.assign(cambios, { placas: nuevo.placas, placasNorm: nuevo.placasNorm });
    await this.m.update(Vehiculo, { id }, cambios as object);
    await this.bitacora.registrar({
      entidad: 'vehiculo', entidadId: id, privadaId: a.privadaId, accion: 'completar',
      antes: Object.fromEntries(enviados.map((k) => [k, v[k]])), despues: Object.fromEntries(enviados.map((k) => [k, nuevo[k]])), ...a.bitacora,
    });
    return v;
  }

  async editarTag(id: string, d: EditarTagDto): Promise<TitularFichaDto> {
    const tag = await this.m.findOneBy(Tag, { id, privadaId: this.privadaId });
    if (!tag) throw NO_ENCONTRADO();
    if (d.unidadId) await this.unidadDePrivada(d.unidadId, tag.unidadId);
    if (d.vehiculoId && !(await this.m.existsBy(Vehiculo, { id: d.vehiculoId, privadaId: this.privadaId, titularId: tag.titularId }))) throw NO_ENCONTRADO();
    const cambios = { ...(d.unidadId ? { unidadId: d.unidadId } : {}), ...(d.vehiculoId ? { vehiculoId: d.vehiculoId } : {}) };
    await this.m.update(Tag, { id }, { ...cambios, actualizadoEn: new Date(), actualizadoPor: this.contexto.sesion().usuarioId });
    await this.bitacora.registrar({ entidad: 'tag', entidadId: id, privadaId: this.privadaId, accion: 'editar', antes: { unidadId: tag.unidadId, vehiculoId: tag.vehiculoId }, despues: { unidadId: tag.unidadId, vehiculoId: tag.vehiculoId, ...cambios } });
    return this.ficha(tag.titularId);
  }

  /** REQ-28: cancelar o activar (y, spec 017, reactivar), con motivo; queda en la bitácora (historial del TAG). Sacar y reintegrar ya no existen (D-8). */
  async cambiarEstado(id: string, d: CambiarEstadoTagDto): Promise<TagVistaDto> {
    if (d.accion === 'reactivar') return this.reactivar(id, d.motivo);
    if (d.accion === 'suspender') {
      // Spec 019 (T-0 complementario): la suspensión se pide y la aprueba otra persona, que decide el reembolso.
      if (!(await this.m.existsBy(Tag, { id, privadaId: this.privadaId }))) throw NO_ENCONTRADO();
      throw new ErrorApi(422, 'SUSPENDER_CON_SOLICITUD', 'La suspensión se solicita y la aprueba un supervisor o administrador (Solicitudes).');
    }
    if (d.accion === 'reanudar') return this.reanudar(id, d);
    let tag = await this.m.findOneBy(Tag, { id, privadaId: this.privadaId });
    if (!tag) throw NO_ENCONTRADO();
    if (!lleno(d.motivo)) throw new ErrorApi(422, 'MOTIVO_REQUERIDO', 'El cambio de estado necesita un motivo.');
    // Spec 019 (B2): al cancelar, el TAG se relee FOR UPDATE en el orden global (privada FOR SHARE → titular FOR SHARE → TAG), como
    // `suspension()`: un cobro, una suspensión o una reanudación en curso termina antes y aquí se ve su resultado.
    if (d.accion === 'cancelar') {
      await modalidadBloqueada(this.m, this.privadaId);
      await this.m.createQueryBuilder(Titular, 't').setLock('pessimistic_read').where('t.id = :id AND t.privadaId = :p', { id: tag.titularId, p: this.privadaId }).getOne();
      tag = await this.m.createQueryBuilder(Tag, 'g').setLock('pessimistic_write').where('g.id = :id', { id }).getOneOrFail();
    }
    const hacia = { cancelar: 'cancelado', activar: 'activo' }[d.accion];
    const validas: Record<string, string[]> = { cancelar: ['activo', 'pendiente_activar'], activar: ['pendiente_activar'] };
    if (!validas[d.accion].includes(tag.estadoAdmin)) {
      throw new ErrorApi(422, 'TRANSICION_INVALIDA', `No se puede ${d.accion} un TAG que está ${tag.estadoAdmin}.`, { detalles: { estadoAdmin: tag.estadoAdmin, accion: d.accion } });
    }
    // Spec 019 (P4): cancelar un suspendido primero lo reanuda; los meses suspendidos no se cobran.
    if (d.accion === 'cancelar' && tag.suspendidoDesde) {
      const dueno = await this.m.findOneByOrFail(Titular, { id: tag.titularId, privadaId: this.privadaId });
      await this.reanudarTag(tag, `Cancelación: ${d.motivo.trim()}`, dueno.tipo);
    }
    const s = this.contexto.sesion();
    await this.m.update(Tag, { id }, { estadoAdmin: hacia, motivoEstado: d.motivo, actualizadoEn: new Date(), actualizadoPor: s.usuarioId });
    await this.bitacora.registrar({ entidad: 'tag', entidadId: id, privadaId: this.privadaId, accion: d.accion, antes: { estadoAdmin: tag.estadoAdmin }, despues: { estadoAdmin: hacia }, motivo: d.motivo });
    // REQ-30: un TAG que quedó pendiente de antes se resuelve a mano; la solicitud de activación que tuviera se cierra.
    if (tag.estadoAdmin === 'pendiente_activar') {
      await this.m.update(
        Solicitud, { tagId: id, tipo: 'activacion_reposicion', estado: 'pendiente' },
        { estado: 'rechazada', resueltaPor: s.usuarioId, resueltaEn: new Date(), motivoRechazo: 'Resuelta a mano (003/REQ-30)', actualizadoEn: new Date(), actualizadoPor: s.usuarioId },
      );
    }
    return this.vistaDe(id);
  }

  private async vistaDe(id: string): Promise<TagVistaDto> {
    const actualizado = await this.m.findOneByOrFail(Tag, { id });
    const vehiculo = actualizado.vehiculoId ? await this.m.find(Vehiculo, { where: { id: actualizado.vehiculoId } }) : [];
    const delTitular = await this.m.find(Tag, { where: { titularId: actualizado.titularId } });
    const titular = await this.titular(actualizado.titularId);
    return vistaTag(actualizado, titular, await contextoEstado(this.m, this.privadaId, this.config), vehiculo, delTitular, undefined, await altasAnuladas(this.m, [actualizado]));
  }

  /**
   * Spec 017 (S-4, D-9): un cancelado vuelve a activo. `pagado_hasta` no cambia: debe los meses que estuvo cancelado (P5; el
   * perdón va por el descuento 006). En `por_unidad` toma el de su casa (`espejarCasa`). Candados en el orden global: privada
   * FOR SHARE → titular FOR SHARE → casa FOR SHARE (si la cubre) → TAG FOR UPDATE; las validaciones van con todo tomado.
   */
  private async reactivar(id: string, motivo: string | undefined): Promise<TagVistaDto> {
    await modalidadBloqueada(this.m, this.privadaId);
    const previo = await this.m.findOneBy(Tag, { id, privadaId: this.privadaId });
    if (!previo) throw NO_ENCONTRADO();
    const titular = await this.m.createQueryBuilder(Titular, 't').setLock('pessimistic_read').where('t.id = :id AND t.privadaId = :p', { id: previo.titularId, p: this.privadaId }).getOneOrFail();
    const casa = await this.casaParaEspejo(titular.tipo, titular.estado, titular.unidadId);
    const tag = await this.m.createQueryBuilder(Tag, 'g').setLock('pessimistic_write').where('g.id = :id', { id }).getOneOrFail();
    const rechazo = rechazoReactivar({
      motivo, estadoAdmin: tag.estadoAdmin, titularEnBaja: titular.estado === 'baja', reasignado: !tag.asignacionActual,
      repuesto: await this.m.existsBy(Tag, { privadaId: this.privadaId, reponeATagId: id }), anulado: (await altasAnuladas(this.m, [tag])).has(id),
    });
    if (rechazo) {
      const detalles = rechazo.codigo === 'TRANSICION_INVALIDA' ? { detalles: { estadoAdmin: tag.estadoAdmin, accion: 'reactivar' } } : rechazo.codigo === 'TAG_REASIGNADO' ? { detalles: { tagId: id, numero: tag.numero } } : {};
      throw new ErrorApi(rechazo.estado, rechazo.codigo, rechazo.mensaje, detalles);
    }
    const texto = (motivo as string).trim();
    const s = this.contexto.sesion();
    // `baja_en` lo limpia el disparador al salir de `cancelado`.
    await this.m.update(Tag, { id }, { estadoAdmin: 'activo', motivoEstado: texto, actualizadoEn: new Date(), actualizadoPor: s.usuarioId });
    await this.bitacora.registrar({
      entidad: 'tag', entidadId: id, privadaId: this.privadaId, accion: 'reactivar', motivo: texto,
      antes: { estadoAdmin: 'cancelado', motivoEstado: tag.motivoEstado, pagadoHasta: tag.pagadoHasta ? normalizarMes(tag.pagadoHasta) : null }, despues: { estadoAdmin: 'activo' },
    });
    if (casa) await this.espejarTitular(titular.id, casa.id, [], texto);
    return this.vistaDe(id);
  }

  /**
   * Spec 019: reanudar un TAG (`pagadoHastaAlReanudar`). Suspender ya no es directo: va por solicitud (`POST /tags/:id/solicitar-suspension`)
   * y se ejecuta al aprobarla. Bloqueo y reglas en `bloquearSuspensionTag` (orden global de candados, `SUSPENDER_POR_CASA`).
   */
  private async reanudar(id: string, d: CambiarEstadoTagDto): Promise<TagVistaDto> {
    const b = await bloquearSuspensionTag(this.m, this.privadaId, this.config, id, 'reanudar', d);
    await this.reanudarTag(b.tag, b.motivo, await this.tipoDe(b.tag), b.h);
    return this.vistaDe(id);
  }

  /**
   * Spec 036 (M1): `POST /tags/:id/reanudar` (permiso `tag.reanudar`, también el cajero). Con el mes en curso ya pagado (`pagadoAlReanudar`)
   * reactiva sin ticket y deja P' = S0; si se cobra, 422 `REANUDAR_AL_COBRAR` (se reactiva al cobrar). Ya reactivado: 409 `YA_REANUDADO`.
   * Tarifa $0: igual que por `/estado`, solo con `tag.estadoAdmin` (el cajero recibe 403). Motivo obligatorio.
   */
  async reanudarDirecto(id: string, d: ReanudarDto): Promise<TagVistaDto> {
    const b = await bloquearSuspensionTag(this.m, this.privadaId, this.config, id, 'reanudar', d, { rol: this.contexto.sesion().rol });
    await this.reanudarTag(b.tag, b.motivo, await this.tipoDe(b.tag), b.h);
    return this.vistaDe(id);
  }

  private async tipoDe(tag: Tag): Promise<string> {
    return (await this.m.findOneByOrFail(Titular, { id: tag.titularId, privadaId: this.privadaId })).tipo;
  }

  /** H: el periodo en curso de la privada activa (con su zona y su día de inicio). */
  private async periodoHoy(): Promise<string> {
    const ce = await contextoEstado(this.m, this.privadaId, this.config);
    return periodoDe(ce.hoy, ce.diaInicio);
  }

  /**
   * Spec 019: quita la suspensión del TAG con `pagadoHastaAlReanudar` y lo deja en la bitácora. Quien llama ya bloqueó el TAG
   * (FOR UPDATE, orden global) y lo leyó bajo el candado: P y S0 tienen que ser los vigentes o la fórmula perdona o cobra de más.
   * Escribe `tags.pagado_hasta` directo, no por `espejarCasa`: los llamadores son suspender/reanudar por TAG (que rechazan los TAGs
   * cubiertos por su casa) y cancelar o dar de baja, que dejan el TAG cancelado y por lo tanto fuera de la casa.
   * `periodoHoy` (H) se pasa ya calculado cuando quien llama reanuda varios TAGs.
   */
  private async reanudarTag(tag: Tag, motivo: string, tipoTitular: string, periodoHoy?: string): Promise<void> {
    const desde = tag.suspendidoDesde as string;
    const h = periodoHoy ?? (await this.periodoHoy());
    // Spec 036 (M1): la misma regla que la ficha y el cobro. Con el mes en curso pagado, P' = S0 y no se cobra (también al cancelar o dar de baja:
    // si no, cancelar y reactivar cobraría otra vez el mes ya pagado).
    const r = pagadoAlReanudar(tag.pagadoHasta, desde, h, tipoTitular);
    const pagadoHasta = r.pagadoHasta;
    await this.m.update(Tag, { id: tag.id }, { pagadoHasta: `${pagadoHasta}-01`, suspendidoDesde: null, actualizadoEn: new Date(), actualizadoPor: this.contexto.sesion().usuarioId });
    await this.bitacora.registrar({
      entidad: 'tag', entidadId: tag.id, privadaId: this.privadaId, accion: 'reanudar', motivo,
      antes: { suspendidoDesde: normalizarMes(desde), pagadoHasta: tag.pagadoHasta ? normalizarMes(tag.pagadoHasta) : null }, despues: { suspendidoDesde: null, pagadoHasta, ...(r.sinCobro ? { causa: 'mes_pagado' } : {}) },
    });
  }

  async historial(id: string): Promise<HistorialTagDto[]> {
    if (!(await this.m.existsBy(Tag, { id, privadaId: this.privadaId }))) throw NO_ENCONTRADO();
    const filas = await this.m.find(Bitacora, { where: { entidad: 'tag', entidadId: id }, order: { id: 'DESC' } });
    return filas.map((b) => ({ en: b.en.toISOString(), usuarioId: b.usuarioId, autor: autorBitacora(b), accion: b.accion, antes: b.antes, despues: b.despues, motivo: b.motivo }));
  }
}
