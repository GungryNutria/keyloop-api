import { Inject, Injectable, StreamableFile } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { IsNull } from 'typeorm';
import type { Config } from '../../comun/config';
import { ErrorApi } from '../../comun/error-api';
import { hoyEnZona } from '../../comun/hoy';
import type { Calendario } from '../../core/calendario';
import { celularVisible } from '../../core/contacto';
import { estadoCobranza, suspension } from '../../core/estado-cobranza';
import { venceEl } from '../../core/fechas-cobranza';
import { normalizarMes } from '../../core/meses';
import { estadoConReanudacion, reanudadoVigente, suspensionConReanudacion, vistaSuspendido } from '../../core/suspendido';
import type { EstadoCobranza } from '../../core/tipos';
import type { TitularResidente } from '../../db/acceso-residente';
import { ContextoSolicitud } from '../../db/contexto-solicitud';
import { CONFIG } from '../../db/db.module';
import { Logo, Marbete, Privada, Tag, Titular, Unidad, Vehiculo } from '../../db/entidades';
import { calendarioDe } from '../calendario/calendario';
import { AutorResidente, TitularesService } from '../titulares/titulares.service';
import { leerAviso, vistaAviso } from '../titulares/avisos-whatsapp';
import { limitePago } from './limite-pago';
import type {
  AvisosResidenteDto, CompletarResidenteDto, CompletarVehiculoResidenteDto, FaltanteDto, InicioDto, PerfilResidenteDto, TagDetalleResidenteDto, TagResidenteDto, VehiculoResidenteDto,
} from './residente.dto';

const NO_ENCONTRADO = () => new ErrorApi(404, 'NO_ENCONTRADO', 'No se encontró lo que buscas.');
/** Orden de las tarjetas (FX-R6): lo más urgente primero. */
const URGENCIA: EstadoCobranza[] = ['SUSPENDER', 'MOROSO', 'SIN_PAGO', 'AVISAR', 'OK'];
/** Un TAG con suspensión vigente no genera cobro: va al final, después de los al corriente. */
const urgencia = (t: TagResidenteDto): number => (t.suspendido?.vigente ? URGENCIA.length : URGENCIA.indexOf(t.estadoCobranza));
const lleno = (x: string | null | undefined): boolean => typeof x === 'string' && x.trim() !== '';

/**
 * Datos del residente (spec 002): corre dentro de la transacción con el rol de contexto `residente`, así que aunque
 * una consulta olvide un filtro la base solo devuelve al titular elegido (ADR 0003). Un recurso ajeno responde 404.
 */
@Injectable()
export class ResidenteService {
  constructor(
    private readonly contexto: ContextoSolicitud,
    private readonly titulares: TitularesService,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  private get m() {
    return this.contexto.manager();
  }
  private get sesion() {
    return this.contexto.sesionResidente();
  }
  private get titularElegido() {
    return this.sesion.titular as TitularResidente;
  }
  private get autor(): AutorResidente {
    const t = this.titularElegido;
    return { cuentaResidenteId: this.sesion.cuentaId, empresaId: t.empresaId, privadaId: t.privadaId, titularId: t.id };
  }

  private async privada(): Promise<Privada> {
    return this.m.findOneByOrFail(Privada, { id: this.titularElegido.privadaId });
  }

  /** El estado de cobranza se calcula al leer, con la gracia, el aviso, el día de inicio del periodo y los días para pagar de la privada (REQ-R7, REQ-R25, spec 007 y 017). */
  private vistaTag(t: Tag, p: Privada, calendario: Calendario | null, vehiculos: readonly Vehiculo[]): TagResidenteDto {
    const hoy = hoyEnZona(p.zonaHoraria, this.config.keyloopHoy);
    const entrada = { pagadoHasta: t.pagadoHasta, sinCobro: t.sinCobro, hoy, mesesGracia: p.mesesGracia, diasAviso: p.diasAviso, diaInicio: p.diaInicioPeriodo, diasParaPagar: p.diasParaPagar, calendario };
    // Spec 019: un TAG recién reanudado pasado el corte cuenta como dentro de la ventana de pago mientras corra el periodo en que se
    // reanudó; si no paga, pasa a SUSPENDER el día en que inicia el periodo siguiente (ese es su `suspendeEl`).
    const reanudado = reanudadoVigente(t.reanudadoPeriodo, t.pagadoHasta, hoy, p.diaInicioPeriodo);
    const sinCapa = estadoCobranza(entrada);
    const estado = estadoConReanudacion(sinCapa, reanudado);
    const v = t.vehiculoId ? vehiculos.find((x) => x.id === t.vehiculoId) : undefined;
    const conFecha = !t.sinCobro && t.pagadoHasta !== null;
    // Spec 019 (H2 de la 020): con la suspensión vigente el TAG no se cobra ni se suspende por falta de pago; manda el bloque `suspendido`
    // y no sale la etiqueta de SUSPENDER ni la fecha de corte (como en el panel). En `por_unidad`, `espejarCasa` le copia la de su casa.
    const suspendido = vistaSuspendido(t.suspendidoDesde, t.pagadoHasta, hoy, p.diaInicioPeriodo, 'residente');
    // Spec 036 (M1): el portal del residente no reanuda ni muestra lo que se pierde: sin `pagadoAlReanudar` (`pagadoHasta` sí se envía dentro de `suspendido`).
    if (suspendido) delete suspendido.pagadoAlReanudar;
    const vigente = suspendido?.vigente === true;
    return {
      id: t.id,
      numero: t.numero,
      estadoCobranza: estado,
      suspension: vigente ? null : suspensionConReanudacion(suspension(entrada), reanudado),
      estadoAdmin: t.estadoAdmin as TagResidenteDto['estadoAdmin'],
      pagadoHasta: t.pagadoHasta ? normalizarMes(t.pagadoHasta) : null,
      venceEl: conFecha && (estado === 'OK' || estado === 'AVISAR') ? venceEl(t.pagadoHasta as string, p.diaInicioPeriodo) : null,
      suspendeEl: vigente ? null : limitePago({ pagadoHasta: t.pagadoHasta, sinCobro: t.sinCobro, reanudado: t.reanudadoPeriodo }, entrada),
      suspendido,
      sinCobro: t.sinCobro,
      vehiculo: v ? { id: v.id, marcaModelo: v.marcaModelo, placas: v.placas } : null,
    };
  }

  /** Los TAGs del titular sin los cancelados (REQ-R7), del más urgente al menos. */
  private async tags(p: Privada, vehiculos: readonly Vehiculo[]): Promise<TagResidenteDto[]> {
    const filas = await this.m.find(Tag, { where: { titularId: this.titularElegido.id }, order: { numero: 'ASC' } });
    const calendario = await calendarioDe(this.m, p.id);
    return filas
      .filter((t) => t.estadoAdmin !== 'cancelado')
      .map((t) => this.vistaTag(t, p, calendario, vehiculos))
      .sort((a, b) => urgencia(a) - urgencia(b) || a.numero.localeCompare(b.numero));
  }

  private vehiculosDelTitular(): Promise<Vehiculo[]> {
    return this.m.find(Vehiculo, { where: { titularId: this.titularElegido.id }, order: { creadoEn: 'ASC', id: 'ASC' } });
  }

  /** Los mismos datos que REQ-126 marca para un residente: celular y tenencia; por vehículo, placas y marca o modelo. */
  private faltantes(t: Titular, vehiculos: readonly Vehiculo[]): FaltanteDto[] {
    const f: FaltanteDto[] = [];
    if (!lleno(celularVisible(t.celular))) f.push({ campo: 'celular' });
    if (!lleno(t.tenencia)) f.push({ campo: 'tenencia' });
    for (const v of vehiculos) {
      const nombre = v.marcaModelo ?? v.placas ?? undefined;
      if (!lleno(v.placas)) f.push({ campo: 'placas', vehiculoId: v.id, vehiculo: nombre });
      if (!lleno(v.marcaModelo)) f.push({ campo: 'marcaModelo', vehiculoId: v.id, vehiculo: nombre });
    }
    return f;
  }

  private async titular(): Promise<Titular> {
    const t = await this.m.findOneBy(Titular, { id: this.titularElegido.id });
    if (!t) throw NO_ENCONTRADO();
    return t;
  }

  async inicio(): Promise<InicioDto> {
    const [t, p, vehiculos] = await Promise.all([this.titular(), this.privada(), this.vehiculosDelTitular()]);
    const [{ existe, pagar }]: { existe: boolean; pagar: boolean }[] = await this.m.query(
      `SELECT EXISTS (SELECT 1 FROM logos WHERE privada_id = $1 OR (privada_id IS NULL AND empresa_id = $2)) AS existe,
              COALESCE((SELECT pagos_en_linea_activo FROM privadas WHERE id = $1), false) AS pagar`,
      [p.id, p.empresaId],
    );
    // Spec 020 F2 (T-2b): la misma condición con la que el Pagar responde PAGO_EN_LINEA_NO_DISPONIBLE (el modo, los términos y la privada).
    const pagosEnLinea = this.config.pagosEnLinea.pagar && pagar === true;
    return { nombre: t.nombre, privada: { nombre: p.nombre, tieneLogo: existe, pagosEnLinea }, faltantes: this.faltantes(t, vehiculos), tags: await this.tags(p, vehiculos) };
  }

  async tag(id: string): Promise<TagDetalleResidenteDto> {
    const [t, p, vehiculos] = await Promise.all([this.m.findOneBy(Tag, { id, titularId: this.titularElegido.id }), this.privada(), this.vehiculosDelTitular()]);
    // Un TAG ajeno, cancelado o inexistente responde igual (la base ya no deja ver los ajenos).
    if (!t || t.estadoAdmin === 'cancelado') throw NO_ENCONTRADO();
    const unidad = t.unidadId ? await this.m.findOneBy(Unidad, { id: t.unidadId }) : null;
    const pagos: { folio: string; hasta: string; fecha: string }[] = await this.m.query(
      `SELECT k.folio, to_char(max(r.hasta_mes), 'YYYY-MM') AS hasta, to_char(k.creado_en AT TIME ZONE $2, 'YYYY-MM-DD') AS fecha
       FROM ticket_renglones r JOIN tickets k ON k.id = r.ticket_id
       WHERE r.tag_id = $1 AND k.estado = 'vigente' AND r.hasta_mes IS NOT NULL
       GROUP BY k.id ORDER BY k.folio DESC LIMIT 3`,
      [t.id, p.zonaHoraria],
    );
    return { ...this.vistaTag(t, p, await calendarioDe(this.m, p.id), vehiculos), unidad: unidad?.clave ?? null, ultimosPagos: pagos.map((x) => ({ mes: x.hasta, folio: Number(x.folio), fecha: x.fecha })) };
  }

  private async vistaVehiculos(): Promise<VehiculoResidenteDto[]> {
    const vehiculos = await this.vehiculosDelTitular();
    if (vehiculos.length === 0) return [];
    const [tags, marbetes] = await Promise.all([this.m.find(Tag, { where: { titularId: this.titularElegido.id }, order: { numero: 'ASC' } }), this.m.find(Marbete)]);
    return vehiculos.map((v) => ({
      id: v.id,
      marcaModelo: v.marcaModelo,
      placas: v.placas,
      marbete: marbetes.find((x) => x.vehiculoId === v.id) ? { folio: marbetes.find((x) => x.vehiculoId === v.id)?.folio as string } : null,
      tags: tags.filter((t) => t.vehiculoId === v.id && t.estadoAdmin !== 'cancelado').map((t) => ({ id: t.id, numero: t.numero })),
    }));
  }

  vehiculos(): Promise<VehiculoResidenteDto[]> {
    return this.vistaVehiculos();
  }

  async perfil(): Promise<PerfilResidenteDto> {
    const [t, p] = await Promise.all([this.titular(), this.privada()]);
    const unidad = t.unidadId ? await this.m.findOneBy(Unidad, { id: t.unidadId }) : null;
    return { nombre: t.nombre, correo: t.correo, celular: celularVisible(t.celular), unidad: unidad?.clave ?? null, tenencia: t.tenencia as PerfilResidenteDto['tenencia'], privada: { nombre: p.nombre } };
  }

  /** El logo de la privada del titular o, si no tiene, el de la empresa (REQ-118). */
  async logo(): Promise<{ archivo: StreamableFile; etag: string } | null> {
    const p = await this.privada();
    const logo = (await this.m.findOneBy(Logo, { empresaId: p.empresaId, privadaId: p.id })) ?? (await this.m.findOneBy(Logo, { empresaId: p.empresaId, privadaId: IsNull() }));
    if (!logo) return null;
    return { archivo: new StreamableFile(logo.logoColor), etag: `"${createHash('sha1').update(logo.logoColor).digest('hex')}"` };
  }

  /** REQ-R26: la tenencia vacía (el celular ya no: spec 020, H4), con la validación y el candado de la caja; deja la bitácora con autor "residente (app)". */
  async completar(d: CompletarResidenteDto): Promise<PerfilResidenteDto> {
    await this.titulares.completarDatos(this.titularElegido.id, d, this.autor);
    return this.perfil();
  }

  /** Spec 021 (AC-15): sus avisos por WhatsApp (la RLS solo deja ver los suyos). */
  async avisos(): Promise<AvisosResidenteDto> {
    const t = await this.titular();
    return { ...vistaAviso(await leerAviso(this.m, t.id), t.celular), celular: celularVisible(t.celular) };
  }

  /** Spec 021 (AC-15): acepta o retira los avisos con la misma regla que la caja; la bitácora lleva la cuenta como autor. */
  async cambiarAvisos(acepta: boolean): Promise<AvisosResidenteDto> {
    await this.titulares.avisosWhatsapp(this.titularElegido.id, acepta, this.autor);
    return this.avisos();
  }

  async completarVehiculo(id: string, d: CompletarVehiculoResidenteDto): Promise<VehiculoResidenteDto> {
    await this.titulares.completarVehiculoDatos(id, d, this.autor);
    const v = (await this.vistaVehiculos()).find((x) => x.id === id);
    if (!v) throw NO_ENCONTRADO();
    return v;
  }
}
