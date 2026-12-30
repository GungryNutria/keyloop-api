import { Injectable } from '@nestjs/common';
import { ErrorApi } from '../../comun/error-api';
import { desgloseDe, filasDesglose, mismoDesglose, sumaDesglose } from '../../core/denominaciones';
import { ErrorNegocio } from '../../core/errores';
import { sumarDias } from '../../core/meses';
import { ContextoSolicitud } from '../../db/contexto-solicitud';
import { CajaInicial, CierreCaja, Usuario } from '../../db/entidades';
import { BitacoraService } from '../bitacora/bitacora.service';
import { cajaInicialDe, hoyDeLaBase } from '../cierres/efectivo';
import { netoEntre } from '../cierres/movimientos';
import { candadoCierreExclusivo } from '../gastos/cierre-del-dia';
import { instanteDeLaBase } from '../unidades/casa';
import type { CajaInicialDto, GuardarCajaInicialDto } from './configuracion.dto';

/**
 * SCRUM-82: el dinero con el que empieza la caja de la privada activa. Se cuenta lo que hay AHORA y de ahí sale el saldo inicial: contado − lo que ya se
 * movió en efectivo desde el inicio de `fecha`. Se puede volver a contar hasta el primer corte; `fecha` no se mueve.
 */
@Injectable()
export class CajaInicialService {
  constructor(
    private readonly contexto: ContextoSolicitud,
    private readonly bitacora: BitacoraService,
  ) {}

  private get m() {
    return this.contexto.manager();
  }
  private get privadaId(): string {
    return this.contexto.sesion().privadaActivaId as string;
  }

  /** La fila, el día desde el que cuenta (hoy, si no hay fila) y el neto en efectivo desde el inicio de ese día. */
  private async actual(): Promise<{ caja: CajaInicial | null; fecha: string; neto: number }> {
    const { tz, hoy } = await hoyDeLaBase(this.m, this.privadaId);
    const caja = await cajaInicialDe(this.m, this.privadaId);
    const fecha = caja?.fecha ?? hoy;
    return { caja, fecha, neto: await netoEntre(this.m, this.privadaId, tz, sumarDias(fecha, -1), hoy) };
  }

  private enUso(): Promise<boolean> {
    return this.m.existsBy(CierreCaja, { privadaId: this.privadaId });
  }

  async leer(): Promise<CajaInicialDto> {
    const { caja, fecha, neto } = await this.actual();
    const enUso = await this.enUso();
    const quien = caja ? caja.actualizadoPor ?? (caja.creadoPor as string) : null;
    const autor = quien ? await this.m.findOne(Usuario, { where: { id: quien }, select: { id: true, nombre: true } }) : null;
    return {
      estado: enUso ? 'enUso' : caja ? 'configurada' : 'sinConfigurar',
      fecha,
      montoCentavos: caja?.montoCentavos ?? null,
      desglose: caja ? filasDesglose(caja.desglose) : null,
      saldoInicialCentavos: caja?.saldoInicialCentavos ?? null,
      version: caja?.version ?? 0,
      guardadoPor: quien ? { id: quien, nombre: autor?.nombre ?? '' } : null,
      guardadoEn: caja?.actualizadoEn.toISOString() ?? null,
      netoCentavos: neto,
    };
  }

  async guardar(d: GuardarCajaInicialDto): Promise<CajaInicialDto> {
    const s = this.contexto.sesion();
    // Antes de leer nada: con él no entra ni sale efectivo, y no hay un primer corte a medias.
    await candadoCierreExclusivo(this.m, this.privadaId);
    if (await this.enUso()) throw new ErrorApi(409, 'CAJA_EN_USO', 'La caja ya tiene cortes. Usa «Meter o quitar dinero hoy» o corrige el corte.');
    const { caja, fecha, neto } = await this.actual();
    const desglose = desgloseDe('desglose', d.desglose);
    // El reintento de una petición que sí se guardó pero cuya respuesta se perdió: lo mismo, sin escribir.
    if (caja && d.versionVista === caja.version - 1 && (caja.actualizadoPor ?? caja.creadoPor) === s.usuarioId && mismoDesglose(caja.desglose, desglose)) return this.leer();
    if (d.versionVista !== (caja?.version ?? 0) || d.fechaVista !== fecha || d.netoVistoCentavos !== neto) {
      throw new ErrorApi(409, 'CIFRAS_CAMBIARON', 'Entraron movimientos mientras contabas. Revisa y guarda otra vez.');
    }
    const monto = sumaDesglose(desglose);
    if (monto !== d.totalCentavos) {
      throw new ErrorNegocio('DESGLOSE_NO_COINCIDE', 'La suma de billetes y monedas no coincide con el total.', { campo: 'desglose', desgloseCentavos: monto, declaradoCentavos: d.totalCentavos });
    }
    const ahora = await instanteDeLaBase(this.m);
    const cifras = { montoCentavos: monto, desglose, saldoInicialCentavos: monto - neto };
    // `version` la sube la base (trigger `cajas_iniciales_abierta`).
    if (caja) await this.m.update(CajaInicial, { id: caja.id }, { ...cifras, actualizadoEn: ahora, actualizadoPor: s.usuarioId });
    else await this.m.insert(CajaInicial, { ...cifras, fecha, empresaId: s.empresaId as string, privadaId: this.privadaId, creadoPor: s.usuarioId, creadoEn: ahora, actualizadoEn: ahora });
    await this.bitacora.registrar({
      entidad: 'configuracion', entidadId: this.privadaId, privadaId: this.privadaId, accion: 'configurar_caja_inicial',
      ...(caja ? { antes: { fecha, montoCentavos: caja.montoCentavos, desglose: caja.desglose, saldoInicialCentavos: caja.saldoInicialCentavos } } : {}),
      despues: { fecha, ...cifras },
    });
    return this.leer();
  }
}
