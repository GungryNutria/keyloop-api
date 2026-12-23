import type { Config } from '../../comun/config';
import { ErrorNegocio } from '../../core/errores';
import type { Tarifa } from '../../core/precios';
import type { ContextoCobro, TagCobro, TicketCalculado } from '../../core/ticket';
import { ContextoSolicitud } from '../../db/contexto-solicitud';
import type { BitacoraService } from '../bitacora/bitacora.service';
import type { TarifasService } from '../catalogos/catalogos.service';
import type { TitularesService } from '../titulares/titulares.service';
import { CobroService } from './cobro.service';
import type { TicketsService } from './tickets.service';

/** Spec 032: cómo el servicio cruza los renglones calculados con los TAGs que da de alta el ticket. La regla pura: `core/tag-nuevo-un-mes.spec.ts`. */
const TARIFA = { mensualResidente: 9000, mensualProveedor: 11500, mensualPersonalEspecial: 0, cicloEscolar: 20000 } as Tarifa;
const CTX = { tarifa: TARIFA } as ContextoCobro;

type Privado = { candadoUnMes(calc: TicketCalculado, r: unknown): void };

const cobro = new CobroService(new ContextoSolicitud(), {} as BitacoraService, {} as TitularesService, {} as TarifasService, {} as TicketsService, {} as Config) as unknown as Privado;

const tag = (tagId: string, extra: Partial<TagCobro> = {}): TagCobro =>
  ({ tagId, titularId: 'tit-1', tipoTitular: 'residente', pagadoHasta: null, sinCobro: false, estadoAdmin: 'activo', ...extra }) as TagCobro;
const resuelto = (tags: TagCobro[]) => ({
  ctx: CTX,
  tags: new Map(tags.map((t) => [t.tagId, { numero: null, tag: t }])),
  altas: tags.map((t, i) => ({ ref: t.tagId, indice: i, numero: `1000088${i}` })),
});
const calc = (renglones: { tipo: string; tagId?: string }[]) => ({ renglones }) as unknown as TicketCalculado;
const codigo = (f: () => void): string | null => {
  try {
    f();
    return null;
  } catch (e) {
    if (e instanceof ErrorNegocio) return e.codigo;
    throw e;
  }
};

describe('CobroService: TAG nuevo con un mes de servicio (spec 032)', () => {
  it('mensualidad, anualidad o ciclo de ese mismo TAG cuentan; el cargo de TAG nuevo y el servicio de otro TAG no', () => {
    const r = resuelto([tag('alta:0')]);
    for (const tipo of ['mensual', 'anual', 'ciclo']) expect(codigo(() => cobro.candadoUnMes(calc([{ tipo, tagId: 'alta:0' }]), r))).toBeNull();
    expect(codigo(() => cobro.candadoUnMes(calc([{ tipo: 'nuevo_tag', tagId: 'alta:0' }]), r))).toBe('TAG_NUEVO_SIN_MES');
    expect(codigo(() => cobro.candadoUnMes(calc([{ tipo: 'mensual', tagId: 'tag-existente' }, { tipo: 'nuevo_tag' }]), r))).toBe('TAG_NUEVO_SIN_MES');
    expect(codigo(() => cobro.candadoUnMes(calc([{ tipo: 'cuota_unidad', tagId: 'alta:0' }]), r))).toBe('TAG_NUEVO_SIN_MES');
  });

  it('con dos TAGs nuevos, el mes de uno no cubre al otro y el detalle trae la posición del que falta', () => {
    const r = resuelto([tag('alta:0'), tag('alta:1')]);
    expect(() => cobro.candadoUnMes(calc([{ tipo: 'mensual', tagId: 'alta:0' }]), r)).toThrow(
      expect.objectContaining({ codigo: 'TAG_NUEVO_SIN_MES', detalles: { tags: [{ tagIndiceAlta: 1, numero: '10000881' }] } }),
    );
  });

  it('sin cobro y cubierto por su casa quedan fuera; el que no es residente en una casa sigue obligado', () => {
    expect(codigo(() => cobro.candadoUnMes(calc([]), resuelto([tag('alta:0', { sinCobro: true, tipoTitular: 'personal_especial' })])))).toBeNull();
    expect(codigo(() => cobro.candadoUnMes(calc([]), resuelto([tag('alta:0', { cubiertoPorCasa: true })])))).toBeNull();
    expect(codigo(() => cobro.candadoUnMes(calc([]), resuelto([tag('alta:0', { tipoTitular: 'proveedor' })])))).toBe('TAG_NUEVO_SIN_MES');
  });

  it('sin altas no hay nada que verificar (la reposición no es un alta)', () => {
    expect(codigo(() => cobro.candadoUnMes(calc([{ tipo: 'reposicion' }]), { ctx: CTX, tags: new Map(), altas: [] }))).toBeNull();
  });
});
