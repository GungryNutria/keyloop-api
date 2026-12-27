import { Client } from 'pg';
import { escenarioHttp, conDesde } from './arnes';

/**
 * TAG nuevo con al menos un mes de servicio (spec 032, R1 a R4). Hoy 2026-12-05, día de inicio 1, gracia 1.
 * F1: María (residente) tiene 10000001 pagado hasta nov y 10000002 hasta sep (oct y nov vencidos, candado de la 026); Luis es escolar.
 */
const V = '/api/v1';
const MES = 9000;
const PLASTICO = 20000;
const CUOTA = 25000;
const MENSAJE = 'Un TAG nuevo se da de alta con al menos un mes de servicio';

describe('TAG nuevo con al menos un mes de servicio (spec 032)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte']);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
  });
  afterAll(async () => {
    await db.end();
    await e.cerrar();
  });

  const tag = (numero: string) => e.ids.tags[`norte:${numero}`];
  const maria = () => e.ids.titulares.maria;
  const previa = (u: string, borrador: object) => e.api(u).post(`${V}/cobro/vista-previa`, { metodo: 'efectivo', ...borrador });
  const cobrar = async (u: string, borrador: object, total: number, llave: string) =>
    e.api(u).post(`${V}/tickets`, await conDesde(e.api(u), { metodo: 'efectivo', totalEsperadoCentavos: total, ...borrador })).set('Idempotency-Key', llave);
  const existe = async (numero: string) => (await db.query('SELECT 1 FROM tags WHERE numero = $1', [numero])).rowCount === 1;
  const tickets = async () => (await db.query('SELECT count(*)::int AS n FROM tickets')).rows[0].n;
  const pagado = (numero: string, mes: string) => db.query('UPDATE tags SET pagado_hasta = $2 WHERE id = $1', [tag(numero), `${mes}-01`]);
  const soloPlastico = (numero: string, extra: object = {}) => ({ titularId: maria(), alta: { tags: [{ numero }] }, renglones: [], extras: { nuevoTag: 1 }, ...extra });
  const conMes = (numero: string, renglon: object = { esquema: 'mensual', meses: 1 }) => ({ ...soloPlastico(numero), renglones: [{ tagIndiceAlta: 0, ...renglon }] });
  const sinMes = (r: { status: number; body: { codigo?: string; mensaje?: string; detalles?: unknown } }) => [r.status, r.body.codigo, r.body.mensaje?.startsWith(MENSAJE)];

  beforeAll(async () => {
    // Que María no deba nada vencido: aquí se prueba el servicio del TAG nuevo, no el candado de la 026 (que se cruza en su propio caso).
    await pagado('10000002', '2026-11');
  });

  it('R1 y R4: el plástico solo se rechaza con 422 TAG_NUEVO_SIN_MES en la vista previa y en el ticket, para cajero, supervisor y administrador, sin dejar TAG ni ticket', async () => {
    const antes = await tickets();
    for (const u of ['caja.norte', 'super.norte', 'admin.demo']) {
      const p = await previa(u, soloPlastico('10000820'));
      expect([u, ...sinMes(p)]).toEqual([u, 422, 'TAG_NUEVO_SIN_MES', true]);
      expect(p.body.mensaje).toContain('del TAG 10000820');
      expect(p.body.detalles).toEqual({ tags: [{ tagIndiceAlta: 0, numero: '10000820' }] });
      const t = await cobrar(u, soloPlastico('10000820'), PLASTICO, `un-mes-${u}`);
      expect([u, ...sinMes(t)]).toEqual([u, 422, 'TAG_NUEVO_SIN_MES', true]);
    }
    expect(await existe('10000820')).toBe(false);
    expect(await tickets()).toBe(antes);
  });

  it('R1: un mes (mensualidad) del mismo TAG deja pasar: vista previa 200 y ticket 201 con el TAG pagado', async () => {
    const p = await previa('caja.norte', conMes('10000821'));
    expect([p.status, p.body.totalCentavos]).toEqual([200, PLASTICO + MES]);
    const r = await cobrar('caja.norte', conMes('10000821'), PLASTICO + MES, 'un-mes-ok');
    expect([r.status, r.body.tagsCreados.map((t: { numero: string; pagadoHasta: string }) => [t.numero, t.pagadoHasta])]).toEqual([201, [['10000821', '2026-12']]]);
  });

  it('R1: la anualidad cuenta como servicio del TAG nuevo', async () => {
    const p = await previa('caja.norte', conMes('10000822', { esquema: 'anual' }));
    expect(p.status).toBe(200);
    const r = await cobrar('caja.norte', conMes('10000822', { esquema: 'anual' }), p.body.totalCentavos, 'un-mes-anual');
    expect([r.status, r.body.tagsCreados[0].numero]).toEqual([201, '10000822']);
  });

  it('R1: el ciclo escolar cuenta como servicio del TAG nuevo de un escolar; sin él se rechaza', async () => {
    const luis = { titularId: e.ids.titulares.luis, alta: { tags: [{ numero: '10000823' }] }, extras: { nuevoTag: 1 } };
    const sin = await previa('caja.norte', { ...luis, renglones: [] });
    expect(sinMes(sin)).toEqual([422, 'TAG_NUEVO_SIN_MES', true]);
    const con = { ...luis, renglones: [{ tagIndiceAlta: 0, esquema: 'ciclo', vigenteHasta: '2027-07-31' }] };
    const p = await previa('caja.norte', con);
    expect([p.status, p.body.totalCentavos]).toEqual([200, PLASTICO + 20000]);
    expect((await cobrar('caja.norte', con, PLASTICO + 20000, 'un-mes-ciclo')).status).toBe(201);
  });

  it('R1: con dos TAGs nuevos, el mes de uno no cubre al otro y el detalle dice cuál falta', async () => {
    const dos = { titularId: maria(), alta: { tags: [{ numero: '10000824' }, { numero: '10000825' }] }, renglones: [{ tagIndiceAlta: 0, esquema: 'mensual', meses: 1 }], extras: { nuevoTag: 2 } };
    const p = await previa('caja.norte', dos);
    expect([p.status, p.body.codigo, p.body.detalles]).toEqual([422, 'TAG_NUEVO_SIN_MES', { tags: [{ tagIndiceAlta: 1, numero: '10000825' }] }]);
    expect((await cobrar('caja.norte', dos, 2 * PLASTICO + MES, 'un-mes-dos')).body.codigo).toBe('TAG_NUEVO_SIN_MES');
    expect(await existe('10000824')).toBe(false);
  });

  it('R1: el mes de OTRO TAG del titular no cuenta como servicio del TAG nuevo', async () => {
    const ajeno = { ...soloPlastico('10000826'), renglones: [{ tagId: tag('10000001'), esquema: 'mensual', meses: 1 }] };
    expect(sinMes(await previa('caja.norte', ajeno))).toEqual([422, 'TAG_NUEVO_SIN_MES', true]);
  });

  it('R1: el alta de un titular nuevo también lo exige (aunque no se cobre el plástico) y con su mes procede', async () => {
    const titular = { tipo: 'residente', nombre: 'Titular Sintetico Nuevo', celular: '8710000321', unidadId: (await db.query("SELECT id FROM unidades WHERE clave = 'UNO-A-101'")).rows[0].id };
    const alta = (nuevoTag: number, renglones: object[]) => ({ alta: { titular, tags: [{ numero: '10000827' }] }, renglones, extras: { nuevoTag, portaTag: 1 } });
    expect(sinMes(await previa('caja.norte', alta(1, [])))).toEqual([422, 'TAG_NUEVO_SIN_MES', true]);
    expect(sinMes(await previa('caja.norte', alta(0, [])))).toEqual([422, 'TAG_NUEVO_SIN_MES', true]);
    expect((await previa('caja.norte', alta(1, [{ tagIndiceAlta: 0, esquema: 'mensual', meses: 1 }]))).status).toBe(200);
    expect(await existe('10000827')).toBe(false);
    // Y en el ticket: rechazado sin dejar titular, TAG ni ticket; con su mes, 201.
    const antes = await tickets();
    const t = await cobrar('caja.norte', alta(0, []), PLASTICO + 3000, 'un-mes-titular-sin');
    expect(sinMes(t)).toEqual([422, 'TAG_NUEVO_SIN_MES', true]);
    expect([await existe('10000827'), await tickets(), (await db.query("SELECT 1 FROM titulares WHERE nombre = 'Titular Sintetico Nuevo'")).rowCount]).toEqual([false, antes, 0]);
    const ok = await cobrar('caja.norte', alta(1, [{ tagIndiceAlta: 0, esquema: 'mensual', meses: 1 }]), PLASTICO + MES + 3000, 'un-mes-titular-con');
    expect([ok.status, await existe('10000827')]).toEqual([201, true]);
  });

  it('vista previa con el número a medio escribir: sin servicio también se rechaza, con él procede (sinNumero)', async () => {
    expect(sinMes(await previa('caja.norte', soloPlastico('')))).toEqual([422, 'TAG_NUEVO_SIN_MES', true]);
    const p = await previa('caja.norte', conMes('123'));
    expect([p.status, p.body.tags[0].sinNumero]).toEqual([200, true]);
    expect((await previa('caja.norte', soloPlastico(''))).body.mensaje).toContain('del TAG nuevo 1');
  });

  it('R2: la reposición no es un alta y no exige mes; una reposición junto al plástico solo del alta sigue rechazada', async () => {
    const anterior = (await db.query("SELECT id FROM tags WHERE numero = '10000821'")).rows[0].id; // el que dio de alta el primer caso
    const repone = { tagAnteriorId: anterior, numeroNuevo: '10000828' };
    const sola = { titularId: maria(), renglones: [], extras: { reposicion: [repone] } };
    expect([(await previa('caja.norte', sola)).status, (await previa('caja.norte', sola)).body.totalCentavos]).toEqual([200, 15000]);
    const con = { ...soloPlastico('10000829'), extras: { nuevoTag: 1, reposicion: [repone] } };
    expect(sinMes(await previa('caja.norte', con))).toEqual([422, 'TAG_NUEVO_SIN_MES', true]);
    expect(sinMes(await cobrar('caja.norte', con, PLASTICO + 15000, 'un-mes-repo-alta'))).toEqual([422, 'TAG_NUEVO_SIN_MES', true]);
    const real = await cobrar('caja.norte', sola, 15000, 'un-mes-repo');
    expect([real.status, await existe('10000828')]).toEqual([201, true]);
  });

  it('R2: lo que no paga servicio no lo exige: visita programada (sin cobro) y personal especial a $0', async () => {
    for (const [tipo, nombre, celular] of [['visita_programada', 'Visita Sintetica', '8710000322'], ['personal_especial', 'Personal Sintetico', '8710000323']]) {
      const p = await previa('super.norte', { alta: { titular: { tipo, nombre, celular, dependenciaMotivo: 'Servicio Demo' }, tags: [{ numero: '10000830' }] }, renglones: [], extras: { nuevoTag: 1 } });
      expect([tipo, p.status, p.body.codigo]).toEqual([tipo, 200, undefined]);
      const t = await cobrar('super.norte', { alta: { titular: { tipo, nombre, celular, dependenciaMotivo: 'Servicio Demo' }, tags: [{ numero: tipo === 'visita_programada' ? '10000835' : '10000830' }] }, renglones: [], extras: { nuevoTag: 1 } }, PLASTICO, `un-mes-sc-${tipo}`);
      expect([tipo, t.status]).toEqual([tipo, 201]);
    }
  });

  it('R1 y 026: moroso + plástico solo cae en el candado de lo vencido; pagando lo vencido sin mes cae en este; con las dos cosas procede', async () => {
    await pagado('10000002', '2026-09');
    const vencidoYPlastico = await previa('caja.norte', soloPlastico('10000831'));
    expect([vencidoYPlastico.status, vencidoYPlastico.body.codigo]).toEqual([422, 'ADEUDO_VENCIDO']);
    // Con su mes pero sin lo vencido: sigue el candado de la 026.
    expect((await previa('caja.norte', conMes('10000831'))).body.codigo).toBe('ADEUDO_VENCIDO');
    // Paga lo vencido (oct y nov de 10000002) pero el TAG nuevo va sin mes: ahora es esta regla.
    const vencidas = { tagId: tag('10000002'), esquema: 'mensual', desde: '2026-10', meses: 2 };
    const sinNuevo = { ...soloPlastico('10000831'), renglones: [vencidas] };
    const p = await previa('caja.norte', sinNuevo);
    expect(sinMes(p)).toEqual([422, 'TAG_NUEVO_SIN_MES', true]);
    expect((await cobrar('caja.norte', sinNuevo, PLASTICO + 2 * MES, 'un-mes-026-sin')).body.codigo).toBe('TAG_NUEVO_SIN_MES');
    // Las dos cosas: 200 y 201.
    const todo = { ...soloPlastico('10000831'), renglones: [vencidas, { tagIndiceAlta: 0, esquema: 'mensual', meses: 1 }] };
    const total = PLASTICO + 3 * MES;
    expect([(await previa('caja.norte', todo)).status, (await cobrar('caja.norte', todo, total, 'un-mes-026-todo')).status]).toEqual([200, 201]);
    await pagado('10000002', '2026-11');
  });

  it('R5: ningún descuento deja en $0 el servicio del TAG nuevo (por TAG y total), en vista previa y ticket, para todos los roles y sin efectos al rechazar; uno parcial pasa', async () => {
    const MOTIVO = 'cortesía de prueba sintética';
    const porTag = (...montos: number[]) => ({ alcance: 'tags', tags: montos.map((montoCentavos, i) => ({ tagIndiceAlta: i, montoCentavos })), motivo: MOTIVO });
    const total = (montoCentavos: number) => ({ alcance: 'total', montoCentavos, motivo: MOTIVO });
    const solicitudes = async () => (await db.query("SELECT count(*)::int AS n FROM solicitudes WHERE tipo = 'descuento_libre'")).rows[0].n;
    const antesT = await tickets();
    const antesS = await solicitudes();
    const cero = (r: { status: number; body: { codigo?: string; detalles?: unknown } }) => [r.status, r.body.codigo];
    const EN_CERO = [422, 'DESCUENTO_TAG_NUEVO_EN_CERO'];

    // Por TAG: igual al servicio.
    for (const u of ['caja.norte', 'super.norte', 'admin.demo']) {
      const b = { ...conMes('10000840'), descuento: porTag(MES) };
      const p = await previa(u, b);
      expect([u, ...cero(p)]).toEqual([u, ...EN_CERO]);
      expect(p.body.mensaje).toContain('baja el descuento de ese TAG (TAG 10000840: $89.99 como máximo)');
      expect(p.body.detalles).toEqual({ tags: [{ tagIndiceAlta: 0, numero: '10000840', servicioCentavos: MES, maximoDescuentoCentavos: MES - 1 }] });
      expect([u, ...cero(await cobrar(u, b, PLASTICO, `r5-tag-${u}`))]).toEqual([u, ...EN_CERO]);
    }
    // Total: absorbe todo el servicio del ticket (el plástico sigue pagando, así que el total es positivo y el tope de la 006 no lo ataja).
    for (const u of ['caja.norte', 'super.norte', 'admin.demo']) {
      const b = { ...conMes('10000840'), descuento: total(MES) };
      const p = await previa(u, b);
      expect([u, ...cero(p)]).toEqual([u, ...EN_CERO]);
      expect(p.body.detalles).toEqual({ tags: [{ tagIndiceAlta: 0, numero: '10000840', servicioCentavos: MES, maximoDescuentoCentavos: MES - 1 }] });
      expect([u, ...cero(await cobrar(u, b, PLASTICO, `r5-total-${u}`))]).toEqual([u, ...EN_CERO]);
    }
    // Sin efectos: ni TAG, ni ticket, ni solicitud de descuento.
    expect([await existe('10000840'), await tickets(), await solicitudes()]).toEqual([false, antesT, antesS]);

    // Dos TAGs nuevos con descuento por TAG: solo el primero queda en $0 y solo él se señala.
    const dos = { titularId: maria(), alta: { tags: [{ numero: '10000841' }, { numero: '10000842' }] }, renglones: [0, 1].map((i) => ({ tagIndiceAlta: i, esquema: 'mensual', meses: 1 })), extras: { nuevoTag: 2 }, descuento: porTag(MES, 3000) };
    const d = await previa('caja.norte', dos);
    expect([...cero(d), d.body.detalles]).toEqual([...EN_CERO, { tags: [{ tagIndiceAlta: 0, numero: '10000841', servicioCentavos: MES, maximoDescuentoCentavos: MES - 1 }] }]);
    expect((await previa('caja.norte', { ...dos, descuento: porTag(MES - 1, 3000) })).status).toBe(200);

    // Descuento parcial: pasa en la vista previa y en el ticket.
    const parcial = { ...conMes('10000843'), descuento: porTag(MES - 1) };
    const p = await previa('caja.norte', parcial);
    expect([p.status, p.body.descuentoCentavos, p.body.totalCentavos]).toEqual([200, MES - 1, PLASTICO + 1]);
    expect((await cobrar('caja.norte', parcial, PLASTICO + 1, 'r5-parcial-tag')).status).toBe(201);
    const parcialTotal = { ...conMes('10000844'), descuento: total(MES - 1) };
    expect((await cobrar('caja.norte', parcialTotal, PLASTICO + 1, 'r5-parcial-total')).status).toBe(201);

    // Un TAG que ya existe sí puede ir a $0 por descuento (la R5 es solo del TAG nuevo).
    const existente = { ...conMes('10000845'), renglones: [{ tagIndiceAlta: 0, esquema: 'mensual', meses: 1 }, { tagId: tag('10000001'), esquema: 'mensual', meses: 1 }], descuento: { alcance: 'tags', tags: [{ tagId: tag('10000001'), montoCentavos: MES }], motivo: MOTIVO } };
    const x = await previa('caja.norte', existente);
    expect([x.status, x.body.descuentoCentavos]).toEqual([200, MES]);
  });

  it('no toca lo que ya existe: cobrar sin alta (un mes suelto) sigue igual', async () => {
    const r = await previa('caja.norte', { titularId: maria(), renglones: [{ tagId: tag('10000001'), esquema: 'mensual', meses: 1 }] });
    expect(r.status).toBe(200);
  });

  describe('R2: tarifa en $0', () => {
    it('con la mensualidad de residente en $0 el TAG nuevo no exige mes; al volver el precio, sí', async () => {
      const tarifa = (mensualResidente: number) => e.api('admin.demo').post(`${V}/tarifas`, {
        mensualResidente, mensualProveedor: 11500, mensualPersonalEspecial: 0, cicloEscolar: 20000, nuevoTag: PLASTICO, reposicion: 15000, portaTag: 3000, ivaBp: 1600,
      });
      expect((await tarifa(0)).status).toBe(201);
      const gratis = await previa('caja.norte', soloPlastico('10000832'));
      expect([gratis.status, gratis.body.totalCentavos]).toEqual([200, PLASTICO]);
      expect((await cobrar('caja.norte', soloPlastico('10000832'), PLASTICO, 'un-mes-cero')).status).toBe(201);
      // El ticket de arriba dejó fija la tarifa del día: se restituye el precio a mano para poder crear la siguiente.
      await db.query('UPDATE tarifas SET mensual_residente = $1 WHERE mensual_residente = 0', [MES]);
      expect(sinMes(await previa('caja.norte', soloPlastico('10000836')))).toEqual([422, 'TAG_NUEVO_SIN_MES', true]);
      expect(sinMes(await cobrar('caja.norte', soloPlastico('10000836'), PLASTICO, 'un-mes-precio'))).toEqual([422, 'TAG_NUEVO_SIN_MES', true]);
    });
  });

  describe('R3: privada por casa', () => {
    beforeAll(async () => {
      // La tarifa del día ya tiene tickets (409 TARIFA_EN_USO si se crea otra): se le pone la cuota de la casa a mano.
      await db.query('UPDATE tarifas SET mensual_unidad = $1', [CUOTA]);
      expect((await e.api('admin.demo').patch(`${V}/configuracion`, { modalidadCobro: 'por_unidad' })).status).toBe(200);
      await db.query("UPDATE unidades SET pagado_hasta = '2026-11-01' WHERE clave = 'UNO-A-101'");
      await db.query('UPDATE tags SET pagado_hasta = $2 WHERE titular_id = $1', [maria(), '2026-11-01']);
    });

    it('el plástico solo del residente de una casa procede (el servicio es la cuota de la casa); sigue valiendo el candado de la 026', async () => {
      const plastico = soloPlastico('10000833');
      const p = await previa('caja.norte', plastico);
      expect([p.status, p.body.totalCentavos]).toEqual([200, PLASTICO]);
      // La casa debe oct y nov: manda la 026, no esta regla.
      await db.query("UPDATE unidades SET pagado_hasta = '2026-09-01' WHERE clave = 'UNO-A-101'");
      expect((await previa('caja.norte', plastico)).body.codigo).toBe('ADEUDO_VENCIDO');
      const conCuota = { ...plastico, cuotaCasa: { meses: 2 } };
      const r = await cobrar('caja.norte', conCuota, PLASTICO + 2 * CUOTA, 'un-mes-casa');
      expect(r.status).toBe(201);
    });

    it('lo que la cuota de la casa no cubre sí lleva su mes: un proveedor en una casa', async () => {
      const proveedor = { alta: { titular: { tipo: 'proveedor', nombre: 'Proveedor Sintetico', celular: '8710000324', razonSocial: 'PS SA' }, tags: [{ numero: '10000834' }] }, renglones: [], extras: { nuevoTag: 1 } };
      expect(sinMes(await previa('caja.norte', proveedor))).toEqual([422, 'TAG_NUEVO_SIN_MES', true]);
      expect(sinMes(await cobrar('caja.norte', proveedor, PLASTICO, 'un-mes-prov'))).toEqual([422, 'TAG_NUEVO_SIN_MES', true]);
    });
  });
});
