import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { In, QueryFailedError } from 'typeorm';
import type { Config } from '../../comun/config';
import { ErrorApi } from '../../comun/error-api';
import { hoyEnZona } from '../../comun/hoy';
import { ContextoSolicitud } from '../../db/contexto-solicitud';
import { CONFIG } from '../../db/db.module';
import { Gasto, Privada, Solicitud, Usuario } from '../../db/entidades';
import { BitacoraService } from '../bitacora/bitacora.service';
import { autoaprueba, registrarAprobacionAutomatica, resueltaAlNacer } from '../solicitudes/autoaprobacion';
import { exigirEfectivoEnCaja } from '../cierres/efectivo';
import { cancelarGastoAprobado } from './cancelacion';
import { candadoCierreCompartido, candadoSalidaEfectivo, diaCerrado } from './cierre-del-dia';
import type { CancelacionSolicitadaDto, ConsultaGastosDto, CrearGastoDto, GastoDto, ListaGastosDto } from './gastos.dto';

const NO_ENCONTRADO = () => new ErrorApi(404, 'NO_ENCONTRADO', 'No se encontró lo que buscas.');
const invalido = (campo: string, mensaje: string) =>
  new ErrorApi(400, 'VALIDACION', 'Hay datos inválidos en la solicitud.', { campos: [{ campo, codigo: 'invalido', mensaje }] });
const esDuplicado = (e: unknown): boolean => e instanceof QueryFailedError && (e.driverError as { code?: string }).code === '23505';
const lleno = (x: string | undefined): x is string => typeof x === 'string' && x.trim() !== '';

/** Gastos en efectivo de la caja (spec 010): alta con folio por privada, lista del día y solicitud de cancelación. */
@Injectable()
export class GastosService {
  constructor(
    private readonly contexto: ContextoSolicitud,
    private readonly bitacora: BitacoraService,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  private get m() {
    return this.contexto.manager();
  }
  private get privadaId(): string {
    return this.contexto.sesion().privadaActivaId as string;
  }

  /** Con `Idempotency-Key` (D-5): la misma llave devuelve el mismo gasto sin registrar otro. */
  async crear(d: CrearGastoDto, llave: string | undefined): Promise<GastoDto> {
    if (!llave || llave.length > 100) throw invalido('Idempotency-Key', 'Falta la cabecera Idempotency-Key (hasta 100 caracteres).');
    const s = this.contexto.sesion();
    const previo = await this.m.findOneBy(Gasto, { privadaId: this.privadaId, idempotencyKey: llave });
    if (previo) return (await this.armar([previo]))[0];
    if (d.montoCentavos <= 0) throw new ErrorApi(422, 'MONTO_INVALIDO', 'El monto del gasto debe ser mayor que cero.');
    if (!lleno(d.concepto)) throw new ErrorApi(422, 'CONCEPTO_REQUERIDO', 'El gasto necesita un concepto.');

    // D-6 (Q3): con el candado compartido del cierre, el día del gasto (el de `creado_en` = now() de esta transacción, en la zona
    // de la privada) no se puede cerrar a la mitad del alta; si ya está cerrado, 409.
    await candadoCierreCompartido(this.m, this.privadaId);
    await candadoSalidaEfectivo(this.m, this.privadaId);
    // SCRUM-79: si es el reintento de una petición que seguía en curso, su gasto ya se ve aquí. Sin esto podría recibir 422 por falta de efectivo
    // y la persona lo capturaría dos veces.
    const original = await this.m.findOneBy(Gasto, { privadaId: this.privadaId, idempotencyKey: llave });
    if (original) return (await this.armar([original]))[0];
    const [{ dia }]: { dia: string }[] = await this.m.query('SELECT ((now() AT TIME ZONE zona_horaria)::date)::text AS dia FROM privadas WHERE id = $1', [this.privadaId]);
    if (await diaCerrado(this.m, this.privadaId, dia)) {
      throw new ErrorApi(409, 'DIA_CERRADO', 'La caja de este día ya se cerró: no se pueden capturar más gastos.', { detalles: { dia } });
    }
    await exigirEfectivoEnCaja(this.m, this.privadaId, { montoCentavos: d.montoCentavos, rol: s.rol, tipo: 'gasto' });

    // Folio por privada (D-3): upsert de la serie `gasto` (nace en 1); la fila queda bloqueada hasta el fin de la transacción, así
    // que las altas se serializan y un rollback no deja huecos.
    const [fila]: { folio: string }[] = await this.m.query(
      `INSERT INTO series_folio (privada_id, empresa_id, serie, siguiente) VALUES ($1, $2, 'gasto', 2)
       ON CONFLICT (privada_id, serie) DO UPDATE SET siguiente = series_folio.siguiente + 1
       RETURNING siguiente - 1 AS folio`,
      [this.privadaId, s.empresaId],
    );
    const folio = Number(fila.folio);
    const id = randomUUID();
    const autorizo = lleno(d.autorizo) ? d.autorizo.trim() : null;
    try {
      await this.m.insert(Gasto, {
        id, empresaId: s.empresaId as string, privadaId: this.privadaId, creadoPor: s.usuarioId, folio, montoCentavos: d.montoCentavos,
        concepto: d.concepto.trim(), autorizo, usuarioId: s.usuarioId, estado: 'registrado', idempotencyKey: llave,
      });
    } catch (e) {
      if (esDuplicado(e)) throw new ErrorApi(409, 'SOLICITUD_EN_CURSO', 'Ese gasto ya se está registrando; vuelve a intentar con la misma llave.');
      throw e;
    }
    await this.bitacora.registrar({
      entidad: 'gasto', entidadId: id, privadaId: this.privadaId, accion: 'crear',
      despues: { folio, montoCentavos: d.montoCentavos, concepto: d.concepto.trim(), autorizo },
    });
    return (await this.armar([await this.m.findOneByOrFail(Gasto, { id })]))[0];
  }

  /**
   * Los gastos de un día local de la privada (R-3, R-8, D-T2): la zona se aplica a los límites del día, no a la columna, para usar
   * el índice `gastos_creado`. El cajero solo ve los suyos (Q4).
   */
  async listar(q: ConsultaGastosDto): Promise<ListaGastosDto> {
    const s = this.contexto.sesion();
    const p = await this.m.findOneByOrFail(Privada, { id: this.privadaId });
    const dia = q.dia ?? hoyEnZona(p.zonaHoraria, this.config.keyloopHoy);
    const qb = this.m
      .createQueryBuilder(Gasto, 'g')
      .where('g.privadaId = :p', { p: this.privadaId })
      .andWhere('g.creadoEn >= (CAST(CAST(:dia AS date) AS timestamp) AT TIME ZONE :tz)', { dia, tz: p.zonaHoraria })
      .andWhere('g.creadoEn < (CAST(CAST(:dia AS date) + 1 AS timestamp) AT TIME ZONE :tz)');
    if (s.rol === 'cajero') qb.andWhere('g.usuarioId = :yo', { yo: s.usuarioId });
    if (q.estado) qb.andWhere('g.estado = :estado', { estado: q.estado });
    const items = await this.armar(await qb.orderBy('g.folio', 'ASC').getMany());
    const totalCentavos = items.filter((g) => g.estado === 'registrado').reduce((t, g) => t + g.montoCentavos, 0);
    return { dia, totalCentavos, items };
  }

  /**
   * Cancelar es siempre por solicitud (D-1, Q1): el gasto sigue `registrado` hasta que otra persona la apruebe en
   * `POST /solicitudes/:id/aprobar`. `registro_dinero_por` = quien registró el gasto, así que aplican `dos_personas` y "lo de un
   * supervisor lo autoriza un administrador". Spec 035: la solicitud de un administrador nace aprobada y cancela en el mismo momento.
   */
  async solicitarCancelacion(id: string, motivo: string | undefined): Promise<CancelacionSolicitadaDto> {
    const s = this.contexto.sesion();
    // FOR SHARE (review N-4): espera a una aprobación en curso del mismo gasto (FOR NO KEY UPDATE en `cancelarGastoAprobado`) y
    // después lo lee ya cancelado, en vez de crear una solicitud sobre un gasto que se está cancelando.
    // Spec 035: el administrador cancela en el mismo momento, así que toma de una vez el nivel que necesita (FOR NO KEY UPDATE): con
    // FOR SHARE, dos clics tendrían cada uno el suyo y los dos esperarían el de arriba (deadlock 40P01, 500). El segundo espera, lo lee
    // cancelado y recibe 422 `GASTO_NO_CANCELABLE`.
    const automatica = autoaprueba(s.rol);
    // Spec 057: cancelar regresa efectivo a la caja; el candado COMPARTIDO del cierre va antes de bloquear el gasto.
    if (automatica) await candadoCierreCompartido(this.m, this.privadaId);
    await this.m.query(`SELECT id FROM gastos WHERE id = $1 AND privada_id = $2 ${automatica ? 'FOR NO KEY UPDATE' : 'FOR SHARE'}`, [id, this.privadaId]);
    const gasto = await this.m.findOneBy(Gasto, { id, privadaId: this.privadaId });
    // El cajero no ve los gastos de otros (Q4): para él no existen.
    if (!gasto || (s.rol === 'cajero' && gasto.usuarioId !== s.usuarioId)) throw NO_ENCONTRADO();
    if (!lleno(motivo)) throw new ErrorApi(422, 'MOTIVO_REQUERIDO', 'La cancelación necesita un motivo.');
    if (gasto.estado !== 'registrado') throw new ErrorApi(422, 'GASTO_NO_CANCELABLE', 'Ese gasto ya está cancelado.', { detalles: { estado: gasto.estado } });
    const pendiente = () => new ErrorApi(409, 'SOLICITUD_PENDIENTE', 'Ese gasto ya tiene una solicitud de cancelación pendiente.');
    if (await this.m.existsBy(Solicitud, { gastoId: id, tipo: 'gasto_cancelacion', estado: 'pendiente' })) throw pendiente();
    if (automatica) return this.cancelarAlSolicitar(gasto, motivo.trim());
    let solicitudId: string;
    try {
      solicitudId = (await this.m.insert(Solicitud, {
        empresaId: s.empresaId as string, privadaId: this.privadaId, tipo: 'gasto_cancelacion', estado: 'pendiente', gastoId: id, motivo: motivo.trim(),
        solicitadaPor: s.usuarioId, registroDineroPor: gasto.usuarioId, creadoPor: s.usuarioId,
      })).identifiers[0].id as string;
    } catch (e) {
      // Dos solicitudes simultáneas: el único parcial `solicitudes_gasto_pendiente_uq` deja pasar solo una.
      if (esDuplicado(e)) throw pendiente();
      throw e;
    }
    await this.bitacora.registrar({
      entidad: 'solicitud', entidadId: solicitudId, privadaId: this.privadaId, accion: 'solicitar_cancelacion_gasto',
      despues: { gastoId: id, folio: gasto.folio, montoCentavos: gasto.montoCentavos }, motivo: motivo.trim(),
    });
    return { solicitudId, estado: 'pendiente' };
  }

  /** Spec 035: la cancelación de un administrador. El gasto ya está bloqueado FOR NO KEY UPDATE y leído `registrado`; la solicitud nace aprobada. */
  private async cancelarAlSolicitar(gasto: Gasto, motivo: string): Promise<CancelacionSolicitadaDto> {
    const s = this.contexto.sesion();
    const solicitudId = (await this.m.insert(Solicitud, {
      empresaId: s.empresaId as string, privadaId: this.privadaId, tipo: 'gasto_cancelacion', ...resueltaAlNacer(s.usuarioId), gastoId: gasto.id, motivo,
      solicitadaPor: s.usuarioId, registroDineroPor: gasto.usuarioId, creadoPor: s.usuarioId,
    })).identifiers[0].id as string;
    await this.bitacora.registrar({
      entidad: 'solicitud', entidadId: solicitudId, privadaId: this.privadaId, accion: 'solicitar_cancelacion_gasto',
      despues: { gastoId: gasto.id, folio: gasto.folio, montoCentavos: gasto.montoCentavos }, motivo,
    });
    await cancelarGastoAprobado(this.m, this.bitacora, await this.m.findOneByOrFail(Solicitud, { id: solicitudId }), s.usuarioId);
    await registrarAprobacionAutomatica(this.bitacora, { solicitudId, privadaId: this.privadaId, usuarioId: s.usuarioId, motivo, despues: { gastoId: gasto.id, folio: gasto.folio } });
    return { solicitudId, estado: 'aprobada' };
  }

  private async armar(filas: Gasto[]): Promise<GastoDto[]> {
    if (filas.length === 0) return [];
    const ids = filas.map((g) => g.id);
    const usuarios = await this.m.find(Usuario, {
      where: { id: In([...new Set(filas.flatMap((g) => [g.usuarioId, g.canceladoPor, g.canceladoAutorizoPor]).filter((x): x is string => !!x))]) },
    });
    const pendientes = await this.m.find(Solicitud, { where: { gastoId: In(ids), tipo: 'gasto_cancelacion', estado: 'pendiente' } });
    const persona = (id: string) => ({ id, nombre: usuarios.find((u) => u.id === id)?.nombre ?? '' });
    return filas.map((g): GastoDto => ({
      id: g.id, folio: g.folio, montoCentavos: g.montoCentavos, concepto: g.concepto, autorizo: g.autorizo, estado: g.estado,
      registradoPor: persona(g.usuarioId), creadoEn: g.creadoEn.toISOString(),
      cancelacion: g.estado === 'cancelado'
        ? { en: (g.canceladoEn as Date).toISOString(), solicitadaPor: persona(g.canceladoPor as string), autorizoPor: persona(g.canceladoAutorizoPor as string), motivo: g.canceladoMotivo as string }
        : null,
      solicitudCancelacionId: pendientes.find((x) => x.gastoId === g.id)?.id ?? null,
    }));
  }
}
