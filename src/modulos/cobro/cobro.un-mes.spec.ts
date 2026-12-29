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
import type { AnulacionTickets } from './anulacion';

/** Spec 032: cómo el servicio cruza los renglones calculados con los TAGs que da de alta el ticket. La regla pura: `core/tag-nuevo-un-mes.spec.ts`. */
const TARIFA = { mensualResidente: 9000, mensualProveedor: 11500, mensualPersonalEspecial: 0, cicloEscolar: 20000 } as Tarifa;
const CTX = { tarifa: TARIFA } as ContextoCobro;

type Privado = { candadoUnMes(calc: TicketCalculado, r: unknown): void };

const cobro = new CobroService(new ContextoSolicitud(), {} as BitacoraService, {} as TitularesService, {} as TarifasService, {} as TicketsService, {} as Config, {} as AnulacionTickets) as unknown as Privado;

const tag = (tagId: string, extra: Partial<TagCobro> = {}): TagCobro =>
  ({ tagId, titularId: 'tit-1', tipoTitular: 'residente', pagadoHasta: null, sinCobro: false, estadoAdmin: 'activo', ...extra }) as TagCobro;
const resuelto = (tags: TagCobro[]) => ({
  ctx: CTX,
  borrador: {},
  tags: new Map(tags.map((t) => [t.tagId, { numero: null, tag: t }])),
  altas: tags.map((t, i) => ({ ref: t.tagId, indice: i, numero: `1000088${i}` })),
});
const calc = (renglones: { tipo: string; tagId?: string }[]) => ({ renglones: renglones.map((l) => ({ importeCentavos: 9000, ...l })), ajusteCentavos: 0, descuentoCentavos: 0 }) as unknown as TicketCalculado;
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
    expect(codigo(() => cobro.candadoUnMes(calc([{ tipo: 'reposicion' }]), { ctx: CTX, borrador: {}, tags: new Map(), altas: [] }))).toBeNull();
  });

  describe('R5: el descuento no deja en $0 el servicio del TAG nuevo', () => {
    const renglon = (tagId: string, importeCentavos: number, tipo = 'mensual') => ({ tipo, tagId, importeCentavos });
    const con = (descuento: unknown, tags = [tag('alta:0'), tag('alta:1')]) => ({ ...resuelto(tags), borrador: { descuento } });
    const calcD = (renglones: object[], descuentoCentavos: number) => ({ renglones, ajusteCentavos: 0, descuentoCentavos }) as unknown as TicketCalculado;

    it('alcance tags: el descuento de un TAG nuevo igual a su servicio se rechaza; parcial o sobre un TAG existente pasa', () => {
      const renglones = [renglon('alta:0', 9000), renglon('alta:1', 9000), renglon('existente', 9000)];
      const porTag = (...x: [string, number][]) => ({ alcance: 'tags', porTag: x.map(([tagId, centavos]) => ({ tagId, centavos })) });
      expect(() => cobro.candadoUnMes(calcD(renglones, 9000), con(porTag(['alta:0', 9000])))).toThrow(expect.objectContaining({ codigo: 'DESCUENTO_TAG_NUEVO_EN_CERO', detalles: { tags: [expect.objectContaining({ tagIndiceAlta: 0 })] } }));
      expect(codigo(() => cobro.candadoUnMes(calcD(renglones, 8999), con(porTag(['alta:0', 8999]))))).toBeNull();
      expect(codigo(() => cobro.candadoUnMes(calcD(renglones, 9000), con(porTag(['existente', 9000]))))).toBeNull();
      // Dos nuevos, solo el segundo en $0.
      expect(() => cobro.candadoUnMes(calcD(renglones, 12000), con(porTag(['alta:0', 3000], ['alta:1', 9000])))).toThrow(
        expect.objectContaining({ detalles: { tags: [expect.objectContaining({ tagIndiceAlta: 1, maximoDescuentoCentavos: 8999 })] } }),
      );
    });

    it('alcance total: solo si el descuento absorbe todo el servicio del ticket', () => {
      const renglones = [renglon('alta:0', 9000), renglon('alta:1', 9000)];
      const total = { alcance: 'total', centavos: 18000 };
      expect(codigo(() => cobro.candadoUnMes(calcD(renglones, 18000), con(total)))).toBe('DESCUENTO_TAG_NUEVO_EN_CERO');
      expect(codigo(() => cobro.candadoUnMes(calcD(renglones, 17999), con({ alcance: 'total', centavos: 17999 })))).toBeNull();
    });
  });
});
