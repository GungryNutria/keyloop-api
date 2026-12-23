import { ErrorNegocio } from './errores';
import { Tarifa } from './precios';
import { AltaDelTicket, altaExentaDeServicio, precioDeServicio, verificarAltasConServicio } from './tag-nuevo-un-mes';

/** Spec 032: el alta de un TAG nuevo lleva al menos un mes de servicio en el mismo ticket (R1 a R4). */
describe('TAG nuevo con al menos un mes de servicio (spec 032)', () => {
  const TARIFA: Tarifa = {
    vigenteDesde: '2026-01-01', mensualResidente: 9000, mensualProveedor: 11500, mensualPersonalEspecial: 0, cicloEscolar: 20000,
    nuevoTag: 20000, reposicion: 15000, portaTag: 3000, ivaBp: 1600,
  };
  const alta = (extra: Partial<AltaDelTicket> = {}): AltaDelTicket => ({
    indice: 0, numero: '10000888', tipoTitular: 'residente', sinCobro: false, cubiertoPorCasa: false, conServicio: false, ...extra,
  });
  const rechazo = (altas: AltaDelTicket[], tarifa: Tarifa = TARIFA): ErrorNegocio | null => {
    try {
      verificarAltasConServicio(altas, tarifa);
      return null;
    } catch (e) {
      if (e instanceof ErrorNegocio) return e;
      throw e;
    }
  };

  it('R1: el plástico solo (sin mensualidad, anualidad ni ciclo) se rechaza con 422 TAG_NUEVO_SIN_MES y dice qué TAG', () => {
    const e = rechazo([alta()]);
    expect(e?.codigo).toBe('TAG_NUEVO_SIN_MES');
    expect(e?.message).toBe('Un TAG nuevo se da de alta con al menos un mes de servicio: agrega a este cobro la mensualidad, la anualidad o el ciclo escolar del TAG 10000888.');
    expect(e?.detalles).toEqual({ tags: [{ tagIndiceAlta: 0, numero: '10000888' }] });
  });

  it('R1: con su servicio en el ticket (mensualidad, anualidad o ciclo, que llegan como `conServicio`) procede', () => {
    expect(rechazo([alta({ conServicio: true })])).toBeNull();
    expect(rechazo([alta({ tipoTitular: 'escolar', conServicio: true })])).toBeNull();
  });

  it('R1: con varios TAGs nuevos, solo se señalan los que no llevan servicio y el número vacío de la vista previa sale por su posición', () => {
    const e = rechazo([alta({ conServicio: true }), alta({ indice: 1, numero: null }), alta({ indice: 2, numero: '10000890' })]);
    expect(e?.message).toContain('de cada uno (TAG nuevo 2, TAG 10000890)');
    expect(e?.detalles).toEqual({ tags: [{ tagIndiceAlta: 1, numero: null }, { tagIndiceAlta: 2, numero: '10000890' }] });
  });

  it('R2: sin cobro (visita, personal especial a $0) o con la tarifa de su tipo en $0 no exige servicio', () => {
    expect(rechazo([alta({ tipoTitular: 'visita_programada', sinCobro: true })])).toBeNull();
    expect(rechazo([alta({ tipoTitular: 'personal_especial', sinCobro: true })])).toBeNull();
    // Personal especial con precio: sí lo exige (la misma regla, otro precio).
    expect(rechazo([alta({ tipoTitular: 'personal_especial' })], { ...TARIFA, mensualPersonalEspecial: 5000 })?.codigo).toBe('TAG_NUEVO_SIN_MES');
    // Tarifa de residente en $0, de proveedor en $0 y ciclo escolar en $0.
    expect(rechazo([alta()], { ...TARIFA, mensualResidente: 0 })).toBeNull();
    expect(rechazo([alta({ tipoTitular: 'proveedor' })], { ...TARIFA, mensualProveedor: 0 })).toBeNull();
    expect(rechazo([alta({ tipoTitular: 'escolar' })], { ...TARIFA, cicloEscolar: 0 })).toBeNull();
    // Y con precio vigente, cada tipo lo exige.
    for (const tipoTitular of ['residente', 'proveedor', 'escolar'] as const) expect(rechazo([alta({ tipoTitular })])?.codigo).toBe('TAG_NUEVO_SIN_MES');
  });

  it('R3: un TAG que cubre la cuota de su casa no exige servicio propio', () => {
    expect(rechazo([alta({ cubiertoPorCasa: true })])).toBeNull();
    expect(altaExentaDeServicio({ tipoTitular: 'residente', sinCobro: false, cubiertoPorCasa: true }, TARIFA)).toBe(true);
    // En una casa, un proveedor no lo cubre la cuota: sí lleva su mes.
    expect(rechazo([alta({ tipoTitular: 'proveedor', cubiertoPorCasa: false })])?.codigo).toBe('TAG_NUEVO_SIN_MES');
  });

  it('sin altas no hay nada que verificar', () => {
    expect(rechazo([])).toBeNull();
  });

  it('precioDeServicio: el escolar paga el ciclo; la visita no paga servicio', () => {
    expect(precioDeServicio(TARIFA, 'escolar')).toBe(20000);
    expect(precioDeServicio(TARIFA, 'residente')).toBe(9000);
    expect(precioDeServicio(TARIFA, 'visita_programada')).toBeNull();
  });
});
