import { Inject, Injectable, Logger } from '@nestjs/common';
import { QueryFailedError, type EntityManager } from 'typeorm';
import type { Config } from '../../comun/config';
import { ErrorApi } from '../../comun/error-api';
import { hoyEnZona } from '../../comun/hoy';
import { describirFalloOpenpay, HOST_OPENPAY, PASARELA_PAGOS, type PasarelaPagos } from '../../comun/openpay';
import type { SesionResidente } from '../../comun/sesion';
import { ErrorNegocio } from '../../core/errores';
import { periodoQueVence, venceEl } from '../../core/fechas-cobranza';
import { compararMeses, sumarMeses, type Fecha, type Mes } from '../../core/meses';
import {
  aDevolverSpei, cargoServicio, esAbierto, excedeLimite, excedeTopeDelDia, importeDelPago, importePasarela, MEDIOS_PAGAR, motivoLegible, TOPES_PAGO, urlDePagoValida, VIGENCIA_PAGO_MIN,
  type MedioPago,
} from '../../core/pago-en-linea';
import { sonTerminosVigentes, TERMINOS_PAGO_VIGENTES } from '../../core/terminos-pago';
import type { TitularResidente } from '../../db/acceso-residente';
import { ContextoSolicitud } from '../../db/contexto-solicitud';
import { CONFIG } from '../../db/db.module';
import { Privada, Tag, Titular, Unidad } from '../../db/entidades';
import { PagosDb, type DetallePago, type PagoEnLinea } from '../../db/pagos';
import type { BorradorCon, PropuestaDto, VistaPreviaDto } from '../cobro/cobro.dto';
import { CobroService } from '../cobro/cobro.service';
import { ultimoDiaPago } from '../residente/limite-pago';
import {
  ANUALIDAD_NO_DISPONIBLE, aPagarDeVista, bloquesDeVista, borradorAPagar, borradorDelGrupo, conAnualidad, dividirPorTope, elegiblesAnualidad, enAvisoDeVence, grupoDto,
  sinLoNuevoDeLoPagado, TOPE_EXCEDIDO, type BloquePago, type GrupoPago, type VarianteAPagar,
} from './a-pagar';
import { ConfirmacionPagos } from './confirmacion.service';
import type { APagarDto, ConceptoPagoEnLineaDto, GrupoAPagarDto, OpcionAnualDto, PagoEnLineaDto } from './pagos-en-linea.dto';

const NO_ENCONTRADO = () => new ErrorApi(404, 'NO_ENCONTRADO', 'No se encontró lo que buscas.');
const NO_DISPONIBLE = () => new ErrorApi(422, 'PAGO_EN_LINEA_NO_DISPONIBLE', 'El pago en línea no está disponible. Puedes pagar en la caja.');
const EN_CURSO = () => new ErrorApi(409, 'PAGO_EN_CURSO', 'Ya hay un pago en línea en curso para tu casa. Espera a que termine o vuelve a intentarlo en unos minutos.');
/** S18: el pago (o lo del día de la privada) pasa el tope del pago en línea. */
const TOPE = TOPE_EXCEDIDO;
/** Spec 025, T-2 (Q2-A): solo se cancela una referencia que todavía espera el pago. */
const NO_CANCELABLE = () => new ErrorApi(409, 'PAGO_NO_CANCELABLE', 'Este pago ya no se puede cancelar.');
/** Sin datos personales (S17): Openpay la muestra en su formulario y en su dashboard. */
const DESCRIPCION = 'Pago de cuotas Keyloop';

/** Spec 025: una suspensión se aprobó entre el cálculo y el INSERT del pago (bajo `candadoPrivada`): lo calculado ya no aplica. */
const CAMBIO_EN_LA_CUENTA = () => new ErrorApi(409, 'PAGO_DESACTUALIZADO', 'Tu cuenta cambió mientras pagabas. Vuelve a revisar lo que debes e inténtalo de nuevo.');
const NADA_QUE_PAGAR = () => new ErrorApi(422, 'NADA_QUE_PAGAR', 'No tienes nada que pagar en este momento.');
/** T-2b: la web mostró otra versión de los términos y la política de reembolsos que la vigente. */
const TERMINOS_DESACTUALIZADOS = () => new ErrorApi(409, 'TERMINOS_DESACTUALIZADOS', 'Actualizamos los términos y condiciones del pago en línea. Recarga la página.');

/**
 * Lo que se pagaría ahora (T-2b): el borrador que se congela y la vista previa de la caja de ese borrador. Lo calcula solo `calcular`, que
 * usan la vista previa del Pagar y el Pagar: los dos dan el mismo total en el mismo instante.
 */
interface APagarAhora {
  /** El borrador que se congela: el del primer pago de la división (spec 025, T-2). */
  borrador: BorradorCon<'en_linea'>;
  /** Spec 025: el medio de un pago nuevo (`MEDIOS_PAGAR`) y su cargo por servicio. */
  medio: MedioPago;
  cargoServicioCentavos: number;
  variante: VarianteAPagar;
  /** La vista previa del borrador que se congela (el primer pago). */
  vista: VistaPreviaDto;
  /** Spec 025, T-2: la de toda la selección (igual a `vista` si cabe en un pago), con sus bloques y su división. */
  vistaCompleta: VistaPreviaDto;
  bloques: BloquePago[];
  grupos: GrupoPago[];
  /** El borrador del Pagar sin la anualidad (lo que se ofrece) y si la privada cobra por casa. */
  base: BorradorCon<'en_linea'>;
  porUnidad: boolean;
  /** Q-3 B: la selección de anualidad con que se calculó (la de la web o la de una división pendiente) y los pagos ya hechos de esa división. */
  anual: string[];
  previos: number;
  /** Lo que cubrieron los pagos ya hechos de la división que se sigue. */
  antes: Record<string, Mes> | undefined;
  propuesta: PropuestaDto;
  periodo: Mes;
  hoy: Fecha;
}

/** Lo que se congela en el intento, calculado con la misma cuenta que la caja. */
interface Calculo {
  borrador: BorradorCon<'en_linea'>;
  /** Spec 025, T-2: los renglones de la vista previa que se congelan con el pago (`pagos_en_linea.desglose`). */
  desglose: DesglosePago;
  medio: MedioPago;
  totalCentavos: number;
  cargoServicioCentavos: number;
  periodo: Mes;
  unidadId: string | null;
  nombre: string;
  correo: string;
  zonaHoraria: string;
}

/**
 * El Pagar del portal (spec 020 F2, T-2): crea el intento con el total congelado y el cargo con redirección en Openpay, y el regreso
 * consulta su estado. Ruta `@SinTransaccion()`: tramos cortos y secuenciales (`PagosDb`), y la llamada a Openpay sin ninguna transacción
 * abierta. La confirmación (webhook, GET a Openpay y ticket) es de la T-3.
 */
@Injectable()
export class PagosEnLineaService {
  private readonly log = new Logger('PagosEnLinea');

  constructor(
    private readonly db: PagosDb,
    private readonly contexto: ContextoSolicitud,
    private readonly cobro: CobroService,
    @Inject(PASARELA_PAGOS) private readonly pasarela: PasarelaPagos,
    @Inject(CONFIG) private readonly config: Config,
    private readonly confirmacion: ConfirmacionPagos,
  ) {}

  /**
   * La única cuenta de lo que se paga en línea (T-2b): `borradorAPagar` + `vistaPrevia` de la caja, anclados al periodo que vence hoy, con
   * `NADA_QUE_PAGAR` y el tope por pago (S18; spec 025: el del medio, sobre el importe = cuotas + cargo por servicio). La usan `aPagar` (vista
   * previa) y `crear` (lo que se congela), así que sus totales no pueden diferir en el mismo instante. Corre en el tramo del residente (`m`)
   * y pasa al contexto de sistema de solo lectura para la propuesta.
   * Spec 025, T-2: `anual` cambia la mensualidad de esos TAGs por lo vencido + la anualidad (`conAnualidad`; 422 `ANUALIDAD_NO_DISPONIBLE` en
   * una privada que cobra por casa). Si la selección pasa del tope por pago, se divide (`dividirPorTope`) y lo que se congela es el primer
   * pago; `TOPE_EXCEDIDO` solo si no se puede dividir.
   * Q-3 B: sin `anual` (`undefined`), si el último pago aplicado del titular en el periodo dejó una división sin terminar, se sigue con su
   * selección (y su numeración); con `anual` explícito gana la web (la numeración sigue solo si es la misma selección).
   * Al seguirla se cobra lo anunciado (`sinLoNuevoDeLoPagado`); si de eso ya no queda nada, es un Pagar nuevo.
   */
  private async calcular(m: EntityManager, t: TitularResidente, p: Privada, pedida: readonly string[] | undefined): Promise<APagarAhora> {
    const hoy = hoyEnZona(p.zonaHoraria, this.config.keyloopHoy);
    const periodo = periodoQueVence(hoy, p.diaInicioPeriodo);
    // ADR 0008 §2: la tarjeta está apagada en el portal; un pago nuevo sale con el primer medio que se ofrece.
    const medio = MEDIOS_PAGAR[0];
    const cargo = cargoServicio(medio);
    const porUnidad = p.modalidadCobro === 'por_unidad';
    // Reglas del Chief (2026-12-21): solo en privadas que cobran por TAG. Por modalidad y no por la propuesta: en `por_unidad` un TAG que
    // no cubre la casa sí trae anualidad en la propuesta.
    if (porUnidad && pedida && pedida.length > 0) throw ANUALIDAD_NO_DISPONIBLE();
    // Con la RLS del residente, antes del contexto de sistema.
    const pendiente = porUnidad ? null : divisionPendiente(await this.db.desgloseUltimoAplicado(m, t.id, periodo));
    const anual = normalizarSeleccion(pedida ?? pendiente?.anual ?? []);
    return this.contexto.ejecutarSistema(m, { empresaId: t.empresaId, privadaId: t.privadaId }, async () => {
      const propuesta = await this.cobro.propuesta(t.id);
      const a = borradorAPagar(propuesta, periodo, 'en_linea', enAvisoDeVence(hoy, p.diaInicioPeriodo, p.avisoVenceDias));
      if (!a?.borrador) throw NADA_QUE_PAGAR();
      // Q-3 B (review #102, M2): la numeración sigue si lo que queda de la selección pendiente es lo mismo que se pide (los TAGs que ya no
      // están en el Pagar no cuentan); no sigue si la división era de anualidades y ya no queda ninguna (lo que falta se pagó en la caja).
      const enPagar = new Set(a.borrador.renglones.map((r) => r.tagId));
      const queda = (ids: readonly string[]) => ids.filter((x) => enPagar.has(x));
      const sigue = pendiente && mismaSeleccion(queda(anual), queda(pendiente.anual)) && (pendiente.anual.length === 0 || queda(pendiente.anual).length > 0) ? pendiente : null;
      const anunciado = sigue && sinLoNuevoDeLoPagado(a.borrador, propuesta, sigue.pagado, anual);
      const resto = anunciado && anunciado.renglones.length > 0 ? anunciado : null;
      const previos = resto ? (sigue as NonNullable<typeof sigue>).numero : 0;
      const base = resto ?? a.borrador;
      const borrador = anual.length > 0 ? conAnualidad(base, propuesta, anual) : base;
      const vistaCompleta = await this.cobro.vistaPrevia(borrador);
      if (vistaCompleta.totalCentavos <= 0) throw NADA_QUE_PAGAR();
      const tope = TOPES_PAGO[medio].porPago;
      let bloques: BloquePago[] = [];
      let grupos: GrupoPago[] = [{ piezas: [], totalCentavos: vistaCompleta.totalCentavos }];
      let primero = { borrador, vista: vistaCompleta };
      if (importeDelPago({ totalCentavos: vistaCompleta.totalCentavos, cargoServicioCentavos: cargo }) > tope) {
        // Q1-A: pagos sucesivos por TAG completo, cada uno con su cargo; si no se puede dividir (o no se sabe cómo), «paga en la caja».
        bloques = bloquesDeVista(vistaCompleta, propuesta) ?? [];
        if (bloques.length === 0) throw TOPE();
        grupos = dividirPorTope(bloques, tope, cargo);
        const b1 = borradorDelGrupo(borrador, grupos[0]);
        primero = { borrador: b1, vista: await this.cobro.vistaPrevia(b1) };
        // Review #102 (M5): el pago 1 recalculado (la misma cuenta de la caja) también tiene que caber.
        if (importeDelPago({ totalCentavos: primero.vista.totalCentavos, cargoServicioCentavos: cargo }) > tope) throw TOPE();
      }
      return {
        borrador: primero.borrador, medio, cargoServicioCentavos: cargo, variante: a.variante, vista: primero.vista, vistaCompleta, bloques, grupos, base, porUnidad,
        anual, previos, antes: resto ? sigue?.pagado : undefined, propuesta, periodo, hoy,
      };
    });
  }

  /**
   * Spec 025, T-2: la opción de anualidad de cada TAG elegible (`elegiblesAnualidad`), con lo que pagaría ese TAG con anualidad: la vista
   * previa de la caja con todos los elegibles en anualidad (la misma cuenta que el cobro). Corre en el contexto de sistema de `calcular`.
   */
  private async opcionesAnual(m: EntityManager, t: TitularResidente, c: APagarAhora): Promise<Map<string, OpcionAnualDto>> {
    const elegibles = elegiblesAnualidad(c.base, c.propuesta, c.porUnidad);
    if (elegibles.length === 0) return new Map();
    let v: VistaPreviaDto;
    try {
      v = await this.contexto.ejecutarSistema(m, { empresaId: t.empresaId, privadaId: t.privadaId }, () => this.cobro.vistaPrevia(conAnualidad(c.base, c.propuesta, elegibles)));
    } catch (e) {
      // Review #102 (M4): la oferta nunca tumba el Pagar; si la caja no puede calcular la anualidad, no se ofrece.
      if (!(e instanceof ErrorNegocio) && !(e instanceof ErrorApi && e.getStatus() === 422)) throw e;
      this.log.warn(`Sin opción de anualidad para el titular ${t.id}: ${e instanceof ErrorNegocio ? e.codigo : 'ErrorApi 422'}`);
      return new Map();
    }
    const elegidos = new Set(c.anual);
    return new Map(
      elegibles.map((tagId) => {
        const a = c.propuesta.renglones.find((x) => x.tagId === tagId)?.anualidad as NonNullable<PropuestaDto['renglones'][number]['anualidad']>;
        const suma = (tipos: readonly string[]) => v.renglones.filter((r) => r.tagId === tagId && tipos.includes(r.tipo)).reduce((n, r) => n + r.importeCentavos, 0);
        return [tagId, { elegida: elegidos.has(tagId), vencidas: a.vencidas, desde: a.desde, hasta: a.hasta, importeCentavos: suma(['mensual', 'anual']), vencidasCentavos: suma(['mensual']) }];
      }),
    );
  }

  /** El Pagar encendido en la privada y el titular (con su RLS). */
  private async disponible(m: EntityManager, t: TitularResidente): Promise<Titular> {
    if (!(await this.db.pagarActivo(m, t.privadaId))) throw NO_DISPONIBLE();
    const titular = await m.findOneBy(Titular, { id: t.id });
    if (!titular) throw NO_ENCONTRADO();
    return titular;
  }

  /**
   * `GET /residente/pagos/a-pagar` (T-2b): lo que el `POST` (con una llave nueva) haría ahora.
   * - Si el titular tiene un pago abierto vigente, el `POST` devuelve ese pago con su total congelado (aunque la caja haya cobrado después):
   *   aquí sale en `pagoEnCurso`, sin calcular nada (`variante` nulo, sin renglones y totales en 0), igual que el `POST`, que lo devuelve
   *   antes de revisar la privada o de calcular.
   * - Si no, lo que congelaría (`calcular`, la misma cuenta), con los mismos errores: `PAGO_EN_LINEA_NO_DISPONIBLE`, `NADA_QUE_PAGAR` y
   *   `TOPE_EXCEDIDO` por pago.
   * Solo el `POST` da `CORREO_REQUERIDO`, `PAGO_EN_CURSO` (el pago abierto de otro titular de la casa), `DEMASIADOS_INTENTOS` (429) y el tope
   * del día de la privada. Sin escrituras: también con el Bearer de la app.
   */
  async aPagar(s: SesionResidente, anual?: readonly string[]): Promise<APagarDto> {
    if (!this.config.pagosEnLinea.pagar) throw NO_DISPONIBLE();
    const t = s.titular as TitularResidente;
    return this.db.comoResidente(s, async (m) => {
      // El mismo pago abierto que devolvería el POST con una llave nueva (`crear`, antes de `disponible`).
      const enCurso = (await this.db.abiertos(m, t.id, null)).find(vigente);
      if (enCurso) {
        const { periodo } = await this.db.detalle(m, enCurso);
        return {
          variante: null, periodo, renglones: [], subtotalCentavos: 0, ivaCentavos: 0, totalCentavos: 0, medio: null, cargoServicioCentavos: 0, importeCentavos: 0, division: [],
          pagoEnCurso: {
            id: enCurso.id, medio: enCurso.medio, totalCentavos: enCurso.totalCentavos, cargoServicioCentavos: enCurso.cargoServicioCentavos, importeCentavos: importeDelPago(enCurso),
            expiraEn: enCurso.expiraEn.toISOString(),
          },
        };
      }
      const titular = await this.disponible(m, t);
      const p = await m.findOneByOrFail(Privada, { id: t.privadaId });
      // Con su RLS y antes del contexto de sistema (que cambia el rol de toda la transacción): sus TAGs y su casa, para la fecha límite.
      const tags = await m.find(Tag, { where: { titularId: t.id } });
      const unidad = titular.unidadId ? await m.findOneBy(Unidad, { id: titular.unidadId }) : null;
      const c = await this.calcular(m, t, p, anual);
      const opciones = await this.opcionesAnual(m, t, c);
      const reglas = { hoy: c.hoy, mesesGracia: p.mesesGracia, diasAviso: p.diasAviso, diaInicio: p.diaInicioPeriodo, diasParaPagar: p.diasParaPagar };
      const vista = aPagarDeVista(c.variante, c.periodo, c.vistaCompleta, venceEl(sumarMeses(c.periodo, -1), p.diaInicioPeriodo), (tagId) => {
        // El estado es el de la propuesta (con la capa de reanudación); la fecha del MOROSO, la del adeudo del residente.
        const estado = (tagId ? c.propuesta.renglones.find((x) => x.tagId === tagId)?.estadoActual : c.propuesta.cuotaCasa?.estadoActual) as APagarDto['renglones'][number]['estadoCobranza'];
        const tag = tagId ? tags.find((x) => x.id === tagId) : undefined;
        const fuente = tag ? { pagadoHasta: tag.pagadoHasta, sinCobro: tag.sinCobro, reanudado: tag.reanudadoPeriodo } : unidad ? { pagadoHasta: unidad.pagadoHasta, sinCobro: false, reanudado: unidad.reanudadaPeriodo } : null;
        return { estadoCobranza: estado, ultimoDiaPago: estado === 'MOROSO' && fuente ? ultimoDiaPago(fuente, reglas) : null };
      }, { grupos: c.grupos, opciones });
      // Spec 025, T-2: los renglones son toda la selección; los totales, los del primer pago (lo que congela el POST). Q-3 B: los números
      // siguen a los pagos ya hechos de la división.
      const division: GrupoAPagarDto[] = c.bloques.length > 0
        ? c.grupos.map((g, i) => grupoDto(g, c.bloques, c.cargoServicioCentavos, c.previos + i + 1))
        : [{ numero: c.previos + 1, tagIds: [...new Set(c.borrador.renglones.flatMap((r) => (r.tagId ? [r.tagId] : [])))], anual: c.borrador.renglones.filter((r) => r.esquema === 'anual' && r.tagId).map((r) => r.tagId as string),
             cuotaCasa: c.borrador.cuotaCasa !== undefined, totalCentavos: c.vista.totalCentavos, cargoServicioCentavos: c.cargoServicioCentavos,
             importeCentavos: importeDelPago({ totalCentavos: c.vista.totalCentavos, cargoServicioCentavos: c.cargoServicioCentavos }) }];
      // Spec 025 (LFPC art. 7 Bis): el cargo por servicio se muestra antes de pagar, aparte del total, con el importe a transferir.
      return {
        ...vista, renglones: vista.renglones.map((r) => ({ ...r, pago: r.pago + c.previos })), subtotalCentavos: c.vista.subtotalCentavos, ivaCentavos: c.vista.ivaCentavos, totalCentavos: c.vista.totalCentavos, medio: c.medio,
        cargoServicioCentavos: c.cargoServicioCentavos, importeCentavos: importeDelPago({ totalCentavos: c.vista.totalCentavos, cargoServicioCentavos: c.cargoServicioCentavos }), division,
      };
    });
  }

  /**
   * `POST /residente/pagos`. Idempotente por `Idempotency-Key` (la misma llave devuelve el mismo pago sin otro cargo) y con a lo más un
   * pago abierto vigente por titular y por casa (otra llave devuelve el del titular, con su total congelado; el de otro titular de la casa
   * es 409 `PAGO_EN_CURSO`). `ip`: la del residente, detrás de los proxies de confianza. `terminos`: la versión aceptada (T-2b).
   */
  async crear(s: SesionResidente, llave: string | undefined, ip: string, terminos: { version: string }, anual?: readonly string[]): Promise<PagoEnLineaDto> {
    // S13: la app (Bearer sin vencimiento) queda fuera de la F2; solo la sesión web, que vence y pasa por OrigenGuard.
    if (s.canal !== 'web') throw new ErrorApi(403, 'PAGO_SOLO_WEB', 'El pago en línea se hace desde el portal web.');
    if (!llave || llave.length > 100) {
      throw new ErrorApi(400, 'VALIDACION', 'Hay datos inválidos en la solicitud.', { campos: [{ campo: 'Idempotency-Key', codigo: 'invalido', mensaje: 'Falta la cabecera Idempotency-Key (hasta 100 caracteres).' }] });
    }
    if (!this.config.pagosEnLinea.pagar) throw NO_DISPONIBLE();
    // T-2b: la casilla de términos y reembolsos de la versión vigente; la evidencia (con el hash de aquí, no del cliente) va con el pago.
    if (!sonTerminosVigentes(terminos.version)) throw TERMINOS_DESACTUALIZADOS();
    const t = s.titular as TitularResidente;

    // (a) y (b): con la RLS del residente; la cuenta, en el contexto de sistema de solo lectura (como `GET /residente/adeudo`).
    const leido = await this.db.comoResidente(s, async (m): Promise<{ previo: PagoEnLinea } | { calculo: Calculo }> => {
      const previo = (await this.db.porLlave(m, t.id, llave)) ?? (await this.db.abiertos(m, t.id, null)).find(vigente);
      if (previo) return { previo };
      const titular = await this.disponible(m, t);
      if (!titular.correo) throw new ErrorApi(422, 'CORREO_REQUERIDO', 'Agrega tu correo en tus datos para pagar en línea.');
      const p = await m.findOneByOrFail(Privada, { id: t.privadaId });
      const c = await this.calcular(m, t, p, anual);
      return {
        calculo: {
          borrador: c.borrador, desglose: { ...desgloseDeVista(c.vista), anual: c.anual, division: { numero: c.previos + 1, de: c.previos + c.grupos.length }, ...(c.antes ? { antes: c.antes } : {}) }, medio: c.medio, totalCentavos: c.vista.totalCentavos, cargoServicioCentavos: c.cargoServicioCentavos, periodo: c.periodo, unidadId: c.borrador.cuotaCasa ? titular.unidadId : null, nombre: titular.nombre, correo: titular.correo,
          zonaHoraria: p.zonaHoraria,
        },
      };
    });
    if ('previo' in leido) return this.respuesta(s, leido.previo);
    const c = leido.calculo;

    // (c): el intento, con el rol `pasarela`, bajo el candado de la cuenta (límites y pago abierto sin carreras).
    const ctx = { empresaId: t.empresaId, privadaId: t.privadaId };
    const privadasCuenta = s.titulares.filter((x) => x.empresaId === t.empresaId).map((x) => x.privadaId);
    let creado: { pago: PagoEnLinea; nuevo: boolean };
    try {
      creado = await this.db.comoPasarela({ ...ctx, privadas: privadasCuenta }, async (m) => {
        await this.db.candadoCuenta(m, s.cuentaId);
        const previo = await this.db.porLlave(m, t.id, llave);
        if (previo) return { pago: previo, nuevo: false };
        for (const a of await this.db.abiertos(m, t.id, c.unidadId, true)) {
          if (vigente(a)) {
            if (a.titularId === t.id) return { pago: a, nuevo: false };
            throw EN_CURSO();
          }
          // Venció sin cobro: deja pagar otra vez. Si aun así llegara a cobrarse, la confirmación (T-3) lo aplica o lo reembolsa.
          await this.db.pasar(m, a.id, 'vencio');
        }
        const n = await this.db.intentos(m, s.cuentaId);
        if (excedeLimite(n.hora, n.dia)) {
          throw new ErrorApi(429, 'DEMASIADOS_INTENTOS', 'Hiciste muchos intentos de pago. Espera un rato antes de volver a intentarlo.', { detalles: { reintentarEn: n.reintentarEn } });
        }
        // S18: el tope del día de la privada, bajo su candado y en el mismo tramo que inserta (dos POST a la vez no lo rebasan). Spec 025:
        // el del medio, sobre el importe (cuotas + cargo).
        await this.db.candadoPrivada(m, t.privadaId);
        // Con el candado ya tomado: `aprobarSuspension` lo toma antes de mirar los pagos abiertos, así que una suspensión aprobada entre el
        // cálculo y aquí se ve ahora (y el pago que se inserte después, lo ve ella).
        if (await this.db.suspendidosEnBorrador(m, tagsDelBorrador(c.borrador), c.unidadId)) throw CAMBIO_EN_LA_CUENTA();
        if (excedeTopeDelDia(c.medio, await this.db.montoDelDia(m, t.privadaId, c.zonaHoraria, c.medio), importeDelPago(c))) throw TOPE();
        const pago = await this.db.insertar(m, {
          ...ctx, titularId: t.id, unidadId: c.unidadId, cuentaId: s.cuentaId, llave, borrador: c.borrador, desglose: c.desglose, medio: c.medio, totalCentavos: c.totalCentavos,
          cargoServicioCentavos: c.cargoServicioCentavos, periodo: c.periodo, ipCliente: ip, vigenciaMin: VIGENCIA_PAGO_MIN[c.medio],
        });
        await this.db.aceptarTerminos(m, { ...ctx, pagoId: pago.id, cuentaId: s.cuentaId, version: TERMINOS_PAGO_VIGENTES.version, sha256: TERMINOS_PAGO_VIGENTES.sha256, ip });
        await this.db.bitacora(m, { ...ctx, cuentaId: s.cuentaId, pagoId: pago.id, accion: 'crear', despues: { medio: pago.medio, totalCentavos: pago.totalCentavos, cargoServicioCentavos: pago.cargoServicioCentavos, periodo: c.periodo } });
        return { pago, nuevo: true };
      });
    } catch (e) {
      // Otra cuenta abrió el pago de la misma casa al mismo tiempo (único parcial por casa).
      if (e instanceof QueryFailedError && (e.driverError as { code?: string }).code === '23505') throw EN_CURSO();
      throw e;
    }
    if (!creado.nuevo) return this.respuesta(s, creado.pago);
    const pago = creado.pago;

    // (d): el cargo en Openpay, sin ninguna transacción abierta. La URL de regreso sale de APP_ORIGEN, nunca de `Host` (S5). El importe es
    // el total más el cargo por servicio (spec 025); la referencia SPEI vence cuando vence el pago.
    const r = await this.pasarela.crearCargo({
      medio: pago.medio, ordenId: pago.id, importe: importePasarela(importeDelPago(pago)), descripcion: DESCRIPCION, cliente: { nombre: c.nombre, correo: c.correo },
      urlRegreso: `${this.config.appOrigen}/residente/pagos/${pago.id}`, ipCliente: ip, ...(pago.medio === 'spei' ? { venceEn: pago.expiraEn } : {}),
    });

    // (e): el resultado. Solo un rechazo claro de Openpay (4xx que no sea el 409 de un `order_id` repetido) cierra el intento; lo incierto
    // (timeout, red, 5xx, 409) lo deja en `creando` para que el barrido (T-3) busque el cargo por `order_id`.
    if (!r.ok) {
      this.log.warn(`Pago ${pago.id}: Openpay no creó el cargo (${describirFalloOpenpay(r)}).`);
      if (r.motivo === 'http' && r.estado !== null && r.estado >= 400 && r.estado < 500 && r.estado !== 409) {
        // Spec 025, T-2: el residente pudo cancelarlo mientras tanto (`creando` → `expirado`); entonces ya no se mueve.
        await this.db.comoPasarela(ctx, async (m) => {
          if ((await this.db.paraConfirmar(m, pago.id))?.estado === 'creando') await this.db.pasar(m, pago.id, 'cargo_rechazado', { motivo: `PASARELA:${describirFalloOpenpay(r)}` });
        });
      }
      const que = pago.medio === 'spei' ? 'generar la referencia de pago' : 'iniciar el pago con tarjeta';
      throw new ErrorApi(502, 'PASARELA_FALLO', `No pudimos ${que}. Intenta de nuevo en unos minutos o paga en la caja.`);
    }
    if (pago.medio === 'spei') {
      // Spec 025: sin URL (no hay formulario); la referencia queda congelada con el cargo (trigger `pagos_en_linea_congelado`).
      const listo = await this.db.comoPasarela(ctx, (m) => this.db.pasar(m, pago.id, 'cargo_creado', { cargoId: r.valor.id, urlPago: null, spei: r.valor.spei }));
      return this.respuesta(s, listo);
    }
    const host = HOST_OPENPAY[this.config.pagosEnLinea.modo as 'sandbox' | 'produccion'];
    const urlValida = urlDePagoValida(r.valor.url, host);
    // S4: una URL fuera de Openpay no se le da al residente. El cargo existe, así que el pago sigue abierto y se confirma (o vence) igual.
    if (!urlValida) this.log.warn(`Pago ${pago.id}: la URL de pago del cargo ${r.valor.id} no es de ${host}; no se entrega.`);
    const listo = await this.db.comoPasarela(ctx, (m) =>
      this.db.pasar(m, pago.id, 'cargo_creado', { cargoId: r.valor.id, urlPago: urlValida ? r.valor.url : null, motivo: urlValida ? null : 'URL_PAGO_INVALIDA' }),
    );
    return this.respuesta(s, listo);
  }

  /**
   * `POST /residente/pagos/:id/cancelar` (spec 025, T-2, Q2-A): el residente cancela su referencia abierta (`creando` o `pendiente`) para
   * pagar otra cosa (p. ej. cambiar de mensualidad a anualidad) sin esperar las 24 h. Sin estado nuevo: pasa a `expirado` (`vencio`, con
   * motivo `CANCELADO`), que ya es «sin cobro, deja pagar otra vez»: libera el pago abierto del titular y deja de contar en el tope del día.
   * Si después llega la transferencia, la confirmación hace lo de un `expirado`: la aplica si todavía procede o la deja `por_reembolsar`
   * (devolución manual: Openpay no devuelve SPEI). Solo el titular dueño (RLS + `titular_id`; ajeno o inexistente: 404) y solo con la sesión
   * web; otro estado: 409 `PAGO_NO_CANCELABLE`.
   * TODO(spec 025, T-10): no se cancela el cargo en Openpay. Su API no documenta cómo cancelar un cargo `bank_account` en curso; verificarlo
   * en el sandbox. Mientras, la referencia sigue viva en Openpay hasta su `due_date` y lo que llegue se concilia como arriba.
   */
  async cancelar(s: SesionResidente, id: string): Promise<PagoEnLineaDto> {
    if (s.canal !== 'web') throw new ErrorApi(403, 'PAGO_SOLO_WEB', 'El pago en línea se hace desde el portal web.');
    const t = s.titular as TitularResidente;
    const pago = await this.db.comoResidente(s, async (m) => {
      const p = await this.db.porId(m, id, t.id);
      if (!p) throw NO_ENCONTRADO();
      return p;
    });
    const ctx = { empresaId: pago.empresaId, privadaId: pago.privadaId };
    const cancelado = await this.db.comoPasarela(ctx, async (m) => {
      // Bajo el FOR UPDATE del pago (el primer candado, como la confirmación): un cobro que llega a la vez espera y lo ve `expirado`.
      const p = await this.db.paraConfirmar(m, id);
      if (!p || p.titularId !== t.id) throw NO_ENCONTRADO();
      const anterior = p.estado;
      if (!esAbierto(anterior)) throw NO_CANCELABLE();
      const listo = await this.db.pasar(m, id, 'vencio', { motivo: MOTIVO_CANCELADO });
      await this.db.bitacora(m, { ...ctx, cuentaId: s.cuentaId, pagoId: id, accion: 'cancelar', despues: { estadoAnterior: anterior, estado: listo.estado, motivo: MOTIVO_CANCELADO } });
      return listo;
    });
    return this.respuesta(s, cancelado);
  }

  /**
   * `GET /residente/pagos/:id` (el regreso de Openpay). Con la RLS del residente: un pago ajeno y uno inexistente dan el mismo 404 (S7).
   * No lo corta ni la privada ni el modo apagados: el residente siempre puede ver en qué quedó su pago (S1). Si sigue `pendiente` o
   * `expirado`, primero lo confirma con Openpay (T-3; con el freno de 5 s), en sus propios tramos y después del de la lectura. Eso sí
   * necesita las llaves: con `PAGOS_EN_LINEA_MODO=apagado` no hay confirmación, por eso el modo nunca se apaga con pagos abiertos ni por
   * reembolsar (para cortar el Pagar se apaga la privada). Si la confirmación falla, el regreso igual responde con lo que hay (el barrido
   * y el webhook la reintentan).
   */
  async ver(s: SesionResidente, id: string): Promise<PagoEnLineaDto> {
    const t = s.titular as TitularResidente;
    const leido = await this.db.comoResidente(s, async (m) => {
      const pago = await this.db.porId(m, id, t.id);
      if (!pago) throw NO_ENCONTRADO();
      return { pago, vista: pago.estado === 'pendiente' || pago.estado === 'expirado' ? null : await this.vista(m, pago) };
    });
    if (leido.vista) return leido.vista;
    const pago = leido.pago;
    try {
      const r = await this.confirmacion.confirmar({ pagoId: pago.id, empresaId: pago.empresaId, privadaId: pago.privadaId }, 'regreso');
      if (r === 'sin_cambio' || r === 'pasarela_fallo' || r === 'apagado') return this.respuesta(s, pago);
    } catch (e) {
      this.log.warn(`Pago ${pago.id}: la confirmación del regreso falló (${e instanceof Error ? e.message : String(e)}).`);
      return this.respuesta(s, pago);
    }
    return this.db.comoResidente(s, async (m) => this.vista(m, (await this.db.porId(m, id, t.id)) ?? pago));
  }

  /** La respuesta de un pago, en su propio tramo con la RLS del residente (después de cualquier llamada a la pasarela). */
  private respuesta(s: SesionResidente, p: PagoEnLinea): Promise<PagoEnLineaDto> {
    return this.db.comoResidente(s, (m) => this.vista(m, p));
  }

  private async vista(m: EntityManager, p: PagoEnLinea): Promise<PagoEnLineaDto> {
    return vistaDePago(p, await this.db.detalle(m, p));
  }
}

/** Los TAGs (ids, sin repetir) del borrador de un pago. */
const tagsDelBorrador = (b: BorradorCon<'en_linea'>): string[] => [...new Set(b.renglones.flatMap((r) => (r.tagId ? [r.tagId] : [])))];

/** Abierto y dentro de su vigencia. */
function vigente(p: PagoEnLinea): boolean {
  return esAbierto(p.estado) && p.expiraEn.getTime() > Date.now();
}

/**
 * Spec 025, T-2: lo que se congela de la vista previa con el pago (`pagos_en_linea.desglose`, en el INSERT; el trigger no deja cambiarlo).
 * Con él, el regreso muestra la anualidad (que en el borrador no trae meses) sin recalcular nada.
 */
export interface DesglosePago {
  version: 1;
  renglones: { tipo: 'mensual' | 'anual' | 'cuota_unidad'; tagId: string | null; numero: string | null; unidad: string | null; desdeMes: Mes; hastaMes: Mes; meses: number; importeCentavos: number }[];
  /** Q-3 B: la selección completa de anualidad (ordenada) y el lugar de este pago en su división por tope. */
  anual?: string[];
  division?: { numero: number; de: number };
  /** En el pago 2 y siguientes: tagId → último mes que cubrieron los anteriores de la división. */
  antes?: Record<string, Mes>;
}

/** Q-3 B: la selección de una división sin terminar (el pago `numero` de `de` ya se aplicó) y lo que ya cubrió, o nula. */
export function divisionPendiente(desglose: unknown): { anual: string[]; numero: number; pagado: Record<string, Mes> } | null {
  const d = desglose as DesglosePago | null;
  if (!d?.division || !Array.isArray(d.anual) || d.division.numero >= d.division.de) return null;
  const pagado = { ...d.antes };
  for (const r of d.renglones ?? []) {
    if (r.tagId && (!pagado[r.tagId] || compararMeses(r.hastaMes, pagado[r.tagId]) > 0)) pagado[r.tagId] = r.hastaMes;
  }
  return { anual: normalizarSeleccion(d.anual), numero: d.division.numero, pagado };
}

const normalizarSeleccion = (ids: readonly string[]): string[] => [...new Set(ids)].sort();
const mismaSeleccion = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

export function desgloseDeVista(v: VistaPreviaDto): DesglosePago {
  return {
    version: 1,
    renglones: (v.renglones ?? []).flatMap((r) =>
      (r.tipo === 'mensual' || r.tipo === 'anual' || r.tipo === 'cuota_unidad') && r.desdeMes && r.hastaMes
        ? [{ tipo: r.tipo, tagId: r.tipo === 'cuota_unidad' ? null : r.tagId, numero: r.numero, unidad: r.unidadClave ?? null, desdeMes: r.desdeMes, hastaMes: r.hastaMes, meses: r.mesesCobrados ?? 0, importeCentavos: r.importeCentavos }]
        : [],
    ),
  };
}

/** Spec 025, T-2: el motivo de un pago que canceló el residente (`expirado`). */
export const MOTIVO_CANCELADO = 'CANCELADO';

/**
 * Lo que ve el residente de un pago (T-2b: folio, periodo, conceptos, motivo legible y fechas). Nada de la tarjeta ni del cargo. Spec 025,
 * T-2: los conceptos salen del desglose congelado si lo hay (con la anualidad); los pagos de antes, del borrador (solo mensualidades). El
 * número del TAG es el de hoy con la RLS de quien lee (nulo si ya no es suyo).
 */
export function vistaDePago(p: PagoEnLinea, d: DetallePago): PagoEnLineaDto {
  const b = (d.borrador ?? {}) as { renglones?: { tagId: string; esquema?: string; desde?: Mes; meses?: number }[]; cuotaCasa?: { desde: Mes; meses: number } };
  const hasta = (desde: Mes, meses: number) => sumarMeses(desde, meses - 1);
  const desglose = d.desglose as DesglosePago | null;
  const conceptos: ConceptoPagoEnLineaDto[] = desglose?.renglones?.length
    ? desglose.renglones.map((r) => ({
      tipo: r.tipo, tagId: r.tagId, numero: r.tagId ? (d.numeros.get(r.tagId) ?? null) : null, unidad: r.tipo === 'cuota_unidad' ? d.unidadClave : null, desdeMes: r.desdeMes, hastaMes: r.hastaMes, meses: r.meses,
    }))
    : [
      ...(b.renglones ?? []).flatMap((r): ConceptoPagoEnLineaDto[] => r.desde && r.meses ? [{
        tipo: 'mensual', tagId: r.tagId, numero: d.numeros.get(r.tagId) ?? null, unidad: null, desdeMes: r.desde, hastaMes: hasta(r.desde, r.meses), meses: r.meses,
      }] : []),
      ...(b.cuotaCasa ? [{ tipo: 'cuota_unidad' as const, tagId: null, numero: null, unidad: d.unidadClave, desdeMes: b.cuotaCasa.desde, hastaMes: hasta(b.cuotaCasa.desde, b.cuotaCasa.meses), meses: b.cuotaCasa.meses }] : []),
    ];
  const porPagar = p.estado === 'pendiente' && vigente(p);
  return {
    id: p.id, estado: p.estado, medio: p.medio, totalCentavos: p.totalCentavos, cargoServicioCentavos: p.cargoServicioCentavos, importeCentavos: importeDelPago(p),
    url: porPagar ? p.urlPago : null,
    spei: porPagar && p.spei
      ? { clabe: p.spei.clabe, banco: p.spei.banco, referencia: p.spei.referencia, venceEn: p.expiraEn.toISOString(), importeCentavos: importeDelPago(p), convenio: p.spei.convenio ?? null }
      : null,
    division: desglose?.division && desglose.division.de > 1 ? { numero: desglose.division.numero, de: desglose.division.de } : null,
    expiraEn: p.expiraEn.toISOString(), ticketId: p.ticketId,
    folio: p.ticketId ? d.folio : null, periodo: d.periodo, conceptos, motivo: motivoLegible(p.estado, d.motivo), creadoEn: p.creadoEn.toISOString(),
    aplicadoEn: p.ticketId && d.aplicadoEn ? d.aplicadoEn.toISOString() : null, reembolsadoEn: d.reembolsadoEn ? d.reembolsadoEn.toISOString() : null,
    // Spec 025, T-3 (frame 14): lo que llegó y lo que se le devuelve a mano de un SPEI que no se aplicó.
    recibidoCentavos: p.medio === 'spei' ? (p.recibidoCentavos ?? null) : null,
    aDevolverCentavos: aDevolverSpei({ ...p, motivo: d.motivo, recibidoCentavos: p.recibidoCentavos ?? null }),
    claveRastreo: p.claveRastreo ?? null,
  };
}
