import { In, LessThan, MoreThan, type EntityManager } from 'typeorm';
import { ErrorApi } from '../../comun/error-api';
import type { CifrasCierre } from '../../core/cierre';
import { corregirCorte, exigirEfectivo, noCorregible, piezasDeCorreccion, recibirCorreccion } from '../../core/correccion-cierre';
import { filasDesglose, saldoDesglose, type Desglose } from '../../core/denominaciones';
import type { Fecha } from '../../core/meses';
import { CierreCaja, CierreCorreccion, Usuario } from '../../db/entidades';
import type { BitacoraService } from '../bitacora/bitacora.service';
import { cifrasDe } from './ajuste';
import type { CorreccionAplicadaDto, CorreccionDto, CorregibleDto, CorteAntesDto, OriginalDto, SaldoInicialCorregidoDto, VistaCorreccionDto, VistaSiguienteDto } from './cierres.dto';
import { netoEntre } from './movimientos';

/** Spec 057 (E1): corregir un corte cerrado. Las reglas están en `core/correccion-cierre.ts`; quien llama ya tomó el candado `cierre:`. */

export const siguienteCierre = (m: EntityManager, privadaId: string, fecha: Fecha): Promise<CierreCaja | null> =>
  m.findOne(CierreCaja, { where: { privadaId, fecha: MoreThan(fecha) }, order: { fecha: 'ASC' } });

export const cierreAnterior = (m: EntityManager, privadaId: string, fecha: Fecha): Promise<CierreCaja | null> =>
  m.findOne(CierreCaja, { where: { privadaId, fecha: LessThan(fecha) }, order: { fecha: 'DESC' } });

export interface CorreccionCalculada {
  cierre: CierreCaja;
  siguiente: CierreCaja | null;
  monto: number;
  /** Las de esta corrección, sin las anteriores. */
  piezas: Desglose;
  este: { antes: CifrasCierre; despues: CifrasCierre };
  delSiguiente: { antes: CifrasCierre; despues: CifrasCierre } | null;
}

/** La misma cuenta para la vista previa y para guardar: valida todo y no escribe. */
export async function calcularCorreccion(m: EntityManager, dia: { tz: string; hoy: Fecha }, cierre: CierreCaja, siguiente: CierreCaja | null, d: CorreccionDto): Promise<CorreccionCalculada> {
  const piezas = piezasDeCorreccion(d.correccionCentavos, d.desglose);
  const antes = cifrasDe(cierre);
  const antesSiguiente = siguiente && cifrasDe(siguiente);
  const despues = corregirCorte(antes, piezas);
  if (noCorregible(antes, antesSiguiente)) {
    throw new ErrorApi(422, 'SIGUIENTE_SIN_DESGLOSE', 'Este corte no se puede corregir: el siguiente se hizo antes de contar por billetes y monedas.');
  }
  const monto = d.correccionCentavos;
  if (monto < 0) exigirEfectivo(-monto, antesSiguiente ? antesSiguiente.esperado : antes.saldoAContinuar + (await netoEntre(m, cierre.privadaId, dia.tz, cierre.fecha, dia.hoy)));
  return { cierre, siguiente, monto, piezas, este: { antes, despues }, delSiguiente: antesSiguiente && { antes: antesSiguiente, despues: recibirCorreccion(antesSiguiente, monto) } };
}

export async function guardarCorreccion(m: EntityManager, bitacora: BitacoraService, c: CorreccionCalculada, x: { motivo: string; llave: string; usuarioId: string }): Promise<void> {
  const { cierre, siguiente, monto, este, delSiguiente } = c;
  const quien = { actualizadoEn: new Date(), actualizadoPor: x.usuarioId };
  await m.insert(CierreCorreccion, {
    empresaId: cierre.empresaId, privadaId: cierre.privadaId, creadoPor: x.usuarioId, cierreId: cierre.id, siguienteId: siguiente?.id ?? null, montoCentavos: monto, desglose: c.piezas,
    motivo: x.motivo, antes: guardadas(cierre), siguienteAntes: siguiente && guardadas(siguiente), idempotencyKey: x.llave,
  });
  await m.update(CierreCaja, { id: cierre.id }, {
    correccionCentavos: este.despues.correccion?.centavos ?? 0, correccionDesglose: este.despues.correccion?.desglose ?? null, saldoAContinuarCentavos: este.despues.saldoAContinuar, ...quien,
  });
  if (siguiente && delSiguiente) {
    const s = delSiguiente.despues;
    await m.update(CierreCaja, { id: siguiente.id }, {
      saldoInicialCentavos: s.saldoInicial, esperadoCentavos: s.esperado, diferenciaCentavos: s.diferencia, saldoInicialCorreccionCentavos: siguiente.saldoInicialCorreccionCentavos + monto, ...quien,
    });
  }
  const resumen = (a: CifrasCierre, b: CifrasCierre | undefined) => ({
    correccion: a.correccion?.centavos ?? 0, saldoAContinuar: a.saldoAContinuar, ...(b && siguiente ? { siguiente: { fecha: siguiente.fecha, saldoInicial: b.saldoInicial, esperado: b.esperado, diferencia: b.diferencia } } : {}),
  });
  await bitacora.registrar({
    entidad: 'cierre', entidadId: cierre.id, privadaId: cierre.privadaId, accion: 'corregir_cierre', motivo: x.motivo, usuarioId: x.usuarioId,
    antes: { fecha: cierre.fecha, ...resumen(este.antes, delSiguiente?.antes) }, despues: { fecha: cierre.fecha, montoCentavos: monto, desglose: c.piezas, ...resumen(este.despues, delSiguiente?.despues) },
  });
}

/** Lo que una corrección puede cambiar de un corte, tal como estaba. */
const guardadas = (c: CierreCaja): Record<string, unknown> => ({
  version: c.version, saldoInicialCentavos: c.saldoInicialCentavos, saldoInicialCorreccionCentavos: c.saldoInicialCorreccionCentavos, esperadoCentavos: c.esperadoCentavos,
  diferenciaCentavos: c.diferenciaCentavos, ajusteSaldoCentavos: c.ajusteSaldoCentavos, correccionCentavos: c.correccionCentavos, correccionDesglose: c.correccionDesglose, saldoAContinuarCentavos: c.saldoAContinuarCentavos,
});

// --- lo que se muestra ---

export const saldoDe = (c: CifrasCierre): Desglose | null => c.desglose ? saldoDesglose(c.desglose.contado, c.desglose.retiro, c.desglose.ajuste, c.correccion?.desglose) : null;

const vistaCorte = (c: CifrasCierre): CorteAntesDto => ({
  contadoCentavos: c.contado, retiroBancoCentavos: c.retiroBanco, saldoAContinuarCentavos: c.saldoAContinuar, saldoDesglose: filasDesglose(saldoDe(c) ?? {}),
});
const vistaSiguiente = (c: CifrasCierre): VistaSiguienteDto => ({
  saldoInicialCentavos: c.saldoInicial, esperadoCentavos: c.esperado, contadoCentavos: c.contado, diferenciaCentavos: c.diferencia, saldoAContinuarCentavos: c.saldoAContinuar,
});

/** `abierto`: hoy sin cerrar, con el saldo inicial y el esperado de ahora; nulo si hoy ya cerró. */
export function vistaCorreccion(c: CorreccionCalculada, abierto: { fecha: Fecha; saldoInicialCentavos: number; esperadoCentavos: number } | null): VistaCorreccionDto {
  const { siguiente, delSiguiente } = c;
  return {
    version: c.cierre.version,
    siguienteVista: siguiente && { cierreId: siguiente.id, version: siguiente.version },
    este: { antes: vistaCorte(c.este.antes), despues: vistaCorte(c.este.despues) },
    siguiente: siguiente && delSiguiente && { fecha: siguiente.fecha, antes: vistaSiguiente(delSiguiente.antes), despues: vistaSiguiente(delSiguiente.despues) },
    diaAbierto: siguiente || !abierto ? null : {
      fecha: abierto.fecha,
      antes: { saldoInicialCentavos: abierto.saldoInicialCentavos, esperadoCentavos: abierto.esperadoCentavos },
      despues: { saldoInicialCentavos: abierto.saldoInicialCentavos + c.monto, esperadoCentavos: abierto.esperadoCentavos + c.monto },
    },
  };
}

/** Las cifras del corte sin sus correcciones ni la del anterior; nulo si no hubo ninguna. */
export function originalDe(c: CierreCaja, corregido: boolean): OriginalDto | null {
  if (!corregido && c.saldoInicialCorreccionCentavos === 0) return null;
  return {
    saldoInicialCentavos: c.saldoInicialCentavos - c.saldoInicialCorreccionCentavos, diferenciaCentavos: c.diferenciaCentavos + c.saldoInicialCorreccionCentavos,
    saldoAContinuarCentavos: c.saldoAContinuarCentavos - c.correccionCentavos,
  };
}

export async function saldoInicialCorregidoDe(m: EntityManager, c: CierreCaja): Promise<SaldoInicialCorregidoDto | null> {
  if (c.saldoInicialCorreccionCentavos === 0) return null;
  const anterior = await cierreAnterior(m, c.privadaId, c.fecha);
  return { montoCentavos: c.saldoInicialCorreccionCentavos, cierreFecha: (anterior as CierreCaja).fecha };
}

export function corregibleDe(c: CierreCaja, siguiente: CierreCaja | null, ajustePendiente: boolean): CorregibleDto {
  const motivo = noCorregible(cifrasDe(c), siguiente && cifrasDe(siguiente)) ?? (ajustePendiente ? 'ajuste_pendiente' : null);
  return { puede: motivo === null, motivo };
}

/** De la más nueva a la más vieja. */
export async function correccionesDe(m: EntityManager, c: CierreCaja): Promise<CorreccionAplicadaDto[]> {
  const filas = await m.find(CierreCorreccion, { where: { privadaId: c.privadaId, cierreId: c.id }, order: { creadoEn: 'DESC', id: 'DESC' } });
  const usuarios = await m.find(Usuario, { where: { id: In(filas.map((f) => f.creadoPor as string)) } });
  return filas.map((f) => ({
    id: f.id, montoCentavos: f.montoCentavos, desglose: filasDesglose(f.desglose), motivo: f.motivo,
    corrigio: { id: f.creadoPor as string, nombre: usuarios.find((u) => u.id === f.creadoPor)?.nombre ?? '' }, en: f.creadoEn.toISOString(),
  }));
}
