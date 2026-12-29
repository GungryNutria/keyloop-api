import { Client } from 'pg';
import { escenarioHttp, textoPdf } from './arnes';

/**
 * Spec 033: promo «Porta TAG gratis». Hoy 2026-12-05 (`KEYLOOP_HOY`), día de inicio 1. Precios de F1: mes $90, TAG nuevo $200, porta TAG $30.
 * María (residente de Demo Norte) debe oct y nov de 10000002 (candado de la 026): aquí se pone al corriente para probar la promo, no el candado.
 * Los TAGs nuevos llevan números sintéticos 100009xx.
 */
const V = '/api/v1';
const MES = 9000;
const PLASTICO = 20000;
const PORTA = 3000;
const ZONA = 'America/Monterrey';
/** Un TAG nuevo con su primer mes: $290.00. */
const UNO = PLASTICO + MES;

describe('promo Porta TAG gratis (spec 033)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  let n = 0;
  const admin = () => e.api('admin.demo');
  const caja = () => e.api('caja.norte');
  const maria = () => e.ids.titulares.maria;
  const norte = () => e.ids.privadas.norte;

  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte', 'caja.sur']);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
    await db.query("UPDATE tags SET pagado_hasta = '2026-11-01' WHERE id = $1", [e.ids.tags['norte:10000002']]);
    await db.query('UPDATE privadas SET zona_horaria = $1 WHERE id = $2', [ZONA, norte()]);
  });
  afterAll(async () => {
    await db.end();
    await e.cerrar();
  });

  /** Números de TAG nuevos y distintos en cada llamada. */
  const numeros = (cuantos: number): string[] => Array.from({ length: cuantos }, () => `100009${String(++n).padStart(2, '0')}`);
  /** `cuantos` TAGs nuevos con su primer mes y los extras indicados (`nuevoTag` se pone solo). */
  const altaDe = (cuantos: number, extras: object = {}, resto: object = {}) => ({
    titularId: maria(),
    alta: { tags: numeros(cuantos).map((numero) => ({ numero })) },
    renglones: Array.from({ length: cuantos }, (_, i) => ({ tagIndiceAlta: i, esquema: 'mensual', meses: 1 })),
    extras: { nuevoTag: cuantos, ...extras },
    ...resto,
  });
  const previa = (u: string, b: object) => e.api(u).post(`${V}/cobro/vista-previa`, { metodo: 'efectivo', ...b });
  const cobrar = (u: string, b: object, total: number, llave: string) =>
    e.api(u).post(`${V}/tickets`, { metodo: 'efectivo', totalEsperadoCentavos: total, ...b }).set('Idempotency-Key', llave);
  const promo = (activa: boolean, fechas: { inicio?: string | null; fin?: string | null } = {}, tipo = 'porta_tag_gratis') =>
    admin().put(`${V}/promos/${tipo}`, { activa, ...fechas });
  const portas = (r: { body: { renglones: { tipo: string; cantidad: number; precioUnitarioCentavos: number; importeCentavos: number; cantidadRegalo: number }[] } }) =>
    r.body.renglones.filter((x) => x.tipo === 'porta_tag').map((x) => [x.cantidad, x.precioUnitarioCentavos, x.importeCentavos, x.cantidadRegalo]);
  const regalados = async (): Promise<number | undefined> =>
    (await admin().get(`${V}/promos`)).body.promos.find((p: { tipo: string }) => p.tipo === 'porta_tag_gratis').regaladosMes;
  const cuenta = async (tabla: string) => (await db.query(`SELECT count(*)::int AS n FROM ${tabla}`)).rows[0].n as number;
  const folio = async () => (await db.query("SELECT siguiente FROM series_folio WHERE privada_id = $1 AND serie = 'ticket'", [norte()])).rows[0].siguiente as string;
  const campo = (r: { body: { campos?: { campo: string }[] } }) => r.body.campos?.map((c) => c.campo);
  /**
   * Pone `creado_en` de un ticket en la hora local de la privada (AAAA-MM-DD HH:MM). Los tickets nacen con el reloj real y
   * `regaladosMes` cuenta el mes de `KEYLOOP_HOY` (2026-12): una prueba que cuenta tickets del mes los fecha siempre, o caduca cuando el
   * reloj real sale de ese mes. El trigger de inmutabilidad se salta con replica.
   */
  const fechar = async (id: string, local: string) => {
    await db.query("SET session_replication_role = 'replica'");
    try {
      await db.query('UPDATE tickets SET creado_en = ($2::timestamp AT TIME ZONE $3) WHERE id = $1', [id, local, ZONA]);
    } finally {
      await db.query("SET session_replication_role = 'origin'");
    }
  };
  /** Un ticket de diciembre de 2026 (el mes de KEYLOOP_HOY), cobrado y fechado. */
  const enDiciembre = async (b: object, total: number) => {
    const t = await creado('caja.norte', b, total);
    await fechar(t.id, '2026-12-10 12:00');
    return t;
  };
  let llave = 0;
  const creado = async (u: string, b: object, total: number) => {
    const r = await cobrar(u, b, total, `ppt-${++llave}`);
    expect([r.status, r.body.codigo]).toEqual([201, undefined]);
    return r.body as { id: string; folio: number; totalCentavos: number; renglones: { tipo: string; cantidad: number; precioUnitarioCentavos: number; importeCentavos: number; cantidadRegalo: number }[] };
  };

  it('AC-1 y AC-5 (apagada): sin promo, portaTagNuevo y portaTag dan lo mismo que antes: total $320 y un solo renglón de $30', async () => {
    const viejo = await previa('caja.norte', altaDe(1, { portaTag: 1 }));
    const nuevo = await previa('caja.norte', altaDe(1, { portaTagNuevo: 1 }));
    expect([viejo.status, viejo.body.totalCentavos, portas(viejo)]).toEqual([200, UNO + PORTA, [[1, PORTA, PORTA, 0]]]);
    expect([nuevo.status, nuevo.body.totalCentavos, portas(nuevo)]).toEqual([200, UNO + PORTA, [[1, PORTA, PORTA, 0]]]);
    expect(nuevo.body.portaTagGratis).toBe(false);
    // Juntos: un solo renglón con las dos piezas.
    const juntos = await previa('caja.norte', altaDe(2, { portaTagNuevo: 2, portaTag: 1 }));
    expect([juntos.body.totalCentavos, portas(juntos)]).toEqual([2 * UNO + 3 * PORTA, [[3, PORTA, 3 * PORTA, 0]]]);
    // Sin la promo, el ticket tampoco regala nada: ni el conteo ni el renglón.
    const t = await creado('caja.norte', altaDe(1, { portaTagNuevo: 1 }), UNO + PORTA);
    expect([t.totalCentavos, portas({ body: t })]).toEqual([UNO + PORTA, [[1, PORTA, PORTA, 0]]]);
    expect(await regalados()).toBe(0);
  });

  it('AC-12: PUT /promos/porta_tag_gratis la enciende con su tipo en la bitácora y no toca mes_regalo; GET trae los dos, mes_regalo primero', async () => {
    const r = await promo(true);
    expect([r.status, r.body]).toEqual([200, { tipo: 'porta_tag_gratis', activa: true, inicio: null, fin: null, metodos: ['efectivo', 'tarjeta', 'transferencia'], aplicaHoy: true, regaladosMes: 0 }]);
    const g = await admin().get(`${V}/promos`);
    expect(g.body.promos.map((p: { tipo: string; activa: boolean }) => [p.tipo, p.activa])).toEqual([['mes_regalo', false], ['porta_tag_gratis', true]]);
    // mes_regalo no trae el conteo (la web anterior lo busca por tipo y no lo conoce).
    expect(g.body.promos[0]).toEqual({ tipo: 'mes_regalo', activa: false, inicio: null, fin: null, metodos: ['efectivo', 'transferencia'], aplicaHoy: false });
    const bit = (await admin().get(`${V}/bitacora?entidad=promo`)).body.items;
    expect(bit[0]).toMatchObject({ accion: 'activar', usuarioId: e.ids.usuarios['admin.demo'], antes: { tipo: 'porta_tag_gratis', activa: false }, despues: { tipo: 'porta_tag_gratis', activa: true } });
    // Sin cambios no escribe otra entrada.
    expect((await promo(true)).status).toBe(200);
    expect((await admin().get(`${V}/bitacora?entidad=promo`)).body.items).toHaveLength(bit.length);
    // PUT /promos/mes_regalo sigue igual que en la 024 y no afecta a la otra.
    const mes = await promo(true, {}, 'mes_regalo');
    expect([mes.status, mes.body]).toEqual([200, { tipo: 'mes_regalo', activa: true, inicio: null, fin: null, metodos: ['efectivo', 'transferencia'], aplicaHoy: true }]);
    expect((await promo(false, {}, 'mes_regalo')).status).toBe(200);
    expect((await admin().get(`${V}/promos`)).body.promos.map((p: { tipo: string; activa: boolean }) => [p.tipo, p.activa])).toEqual([['mes_regalo', false], ['porta_tag_gratis', true]]);
  });

  it('AC-12: supervisor y cajero no la cambian (403, sin escribir); un tipo desconocido es 400; la fecha mala, 400', async () => {
    const antes = (await admin().get(`${V}/bitacora?entidad=promo`)).body.items.length;
    for (const u of ['super.norte', 'caja.norte']) {
      const r = await e.api(u).put(`${V}/promos/porta_tag_gratis`, { activa: false });
      expect([u, r.status, r.body.codigo]).toEqual([u, 403, 'SIN_PERMISO']);
      expect([u, (await e.api(u).get(`${V}/promos`)).status]).toEqual([u, 403]);
    }
    expect((await promo(true, {}, 'dos_por_uno')).status).toBe(400);
    expect((await admin().put(`${V}/promos/porta_tag_gratis`, { inicio: '2026-12-01' })).status).toBe(400);
    expect((await promo(true, { inicio: '2027-01-02', fin: '2027-01-01' })).status).toBe(400);
    expect((await admin().get(`${V}/bitacora?entidad=promo`)).body.items).toHaveLength(antes);
    expect((await admin().get(`${V}/promos`)).body.promos[1].activa).toBe(true);
  });

  it('AC-2: con la promo vigente, portaTagNuevo sale en $0 (total $290, precio $30, cantidadRegalo 1); la caja lo ve en la vista previa y en el ticket', async () => {
    const p = await previa('caja.norte', altaDe(1, { portaTagNuevo: 1 }));
    expect([p.status, p.body.totalCentavos, p.body.extrasCentavos, portas(p), p.body.portaTagGratis]).toEqual([200, UNO, PLASTICO, [[1, PORTA, 0, 1]], true]);
    const t = await creado('caja.norte', altaDe(1, { portaTagNuevo: 1 }), UNO);
    expect([t.totalCentavos, portas({ body: t })]).toEqual([UNO, [[1, PORTA, 0, 1]]]);
    // La respuesta del ticket no lleva `portaTagGratis`: solo la vista previa.
    expect((t as unknown as Record<string, unknown>).portaTagGratis).toBeUndefined();
    // AC-8: la base guarda el precio de tarifa y el importe en cero.
    const r = (await db.query("SELECT cantidad, precio_unitario_centavos::int AS precio, importe_centavos::int AS importe FROM ticket_renglones WHERE ticket_id = $1 AND tipo = 'porta_tag'", [t.id])).rows;
    expect(r).toEqual([{ cantidad: 1, precio: PORTA, importe: 0 }]);
  });

  it('AC-3: dos TAGs nuevos y un suelto: renglón regalado primero y suelto después, igual en vista previa, POST y GET /tickets/:id; total $610', async () => {
    const cuerpo = () => altaDe(2, { portaTagNuevo: 2, portaTag: 1 });
    const b = cuerpo();
    const p = await previa('caja.norte', b);
    expect([p.body.totalCentavos, portas(p)]).toEqual([2 * UNO + PORTA, [[2, PORTA, 0, 2], [1, PORTA, PORTA, 0]]]);
    const t = await creado('caja.norte', b, 2 * UNO + PORTA);
    const detalle = await caja().get(`${V}/tickets/${t.id}`);
    expect([portas({ body: t }), portas(detalle)]).toEqual([[[2, PORTA, 0, 2], [1, PORTA, PORTA, 0]], [[2, PORTA, 0, 2], [1, PORTA, PORTA, 0]]]);
    expect(detalle.body.totalCentavos).toBe(61000);
  });

  it('AC-5: con la promo vigente el porta TAG suelto se cobra siempre; la web anterior (solo portaTag) paga lo de hoy', async () => {
    const p = await previa('caja.norte', altaDe(1, { portaTag: 1 }));
    expect([p.body.totalCentavos, portas(p)]).toEqual([UNO + PORTA, [[1, PORTA, PORTA, 0]]]);
    // Un suelto sin TAG nuevo (ni alta): se cobra y la promo no lo toca.
    const suelto = await previa('caja.norte', { titularId: maria(), renglones: [], extras: { portaTag: 2 } });
    expect([suelto.status, suelto.body.totalCentavos, portas(suelto)]).toEqual([200, 2 * PORTA, [[2, PORTA, 2 * PORTA, 0]]]);
    // `portaTagNuevo: 0` es lo mismo que no mandarlo.
    const cero = await previa('caja.norte', altaDe(1, { portaTagNuevo: 0, portaTag: 1 }));
    expect([cero.body.totalCentavos, portas(cero)]).toEqual([UNO + PORTA, [[1, PORTA, PORTA, 0]]]);
  });

  it('AC-4: portaTagNuevo mayor que los TAGs del alta, o sin alta (reposición), da 400 en vista previa y ticket, con la promo encendida y apagada, sin dejar nada', async () => {
    const tickets = await cuenta('tickets');
    const tags = await cuenta('tags');
    const f = await folio();
    const malos = [altaDe(1, { portaTagNuevo: 2 }), altaDe(2, { portaTagNuevo: 3, portaTag: 1 }), { titularId: maria(), renglones: [], extras: { portaTagNuevo: 1 } }, {
      titularId: maria(), renglones: [], extras: { portaTagNuevo: 1, reposicion: [{ tagAnteriorId: e.ids.tags['norte:10000001'], numeroNuevo: '10000899' }] },
    }];
    for (const vigente of [true, false]) {
      expect((await promo(vigente)).status).toBe(200);
      for (const b of malos) {
        const p = await previa('caja.norte', b);
        const t = await cobrar('caja.norte', b, UNO, `ppt-malo-${++llave}`);
        for (const r of [p, t]) expect([vigente, r.status, r.body.codigo, campo(r)]).toEqual([vigente, 400, 'VALIDACION', ['extras.portaTagNuevo']]);
      }
    }
    // Uno por TAG, justo el tope, pasa.
    expect((await previa('caja.norte', altaDe(2, { portaTagNuevo: 2 }))).status).toBe(200);
    expect([await cuenta('tickets'), await cuenta('tags'), await folio()]).toEqual([tickets, tags, f]);
    // Más de 50 o negativo: lo rechaza el DTO.
    expect((await previa('caja.norte', altaDe(1, { portaTagNuevo: -1 }))).status).toBe(400);
    expect((await previa('caja.norte', altaDe(1, { portaTagNuevo: 51 }))).status).toBe(400);
    expect((await previa('caja.norte', altaDe(1, { portaTagNuevo: 'uno' }))).status).toBe(400);
    expect((await promo(true)).status).toBe(200);
  });

  it('AC-13: el cajero lee portaTagGratis en GET /configuracion y es por privada; la vista previa lo trae al momento', async () => {
    const lee = async (u: string) => (await e.api(u).get(`${V}/configuracion`)).body.portaTagGratis;
    expect([await lee('caja.norte'), await lee('super.norte'), await lee('admin.demo')]).toEqual([true, true, true]);
    // Demo Sur no la tiene aunque Norte la encienda.
    const sur = await e.api('caja.sur').get(`${V}/configuracion`);
    expect([sur.status, sur.body.privadaId, sur.body.portaTagGratis]).toEqual([200, e.ids.privadas.sur, false]);
    await promo(false);
    expect([await lee('caja.norte'), (await previa('caja.norte', altaDe(1, { portaTagNuevo: 1 }))).body.portaTagGratis]).toEqual([false, false]);
    await promo(true);
    expect(await lee('caja.norte')).toBe(true);
  });

  it('AC-6: los dos bordes de fechas aplican; un día antes o después, no (configuración, vista previa y total)', async () => {
    const estado = async () => {
      const p = await previa('caja.norte', altaDe(1, { portaTagNuevo: 1 }));
      return [(await caja().get(`${V}/configuracion`)).body.portaTagGratis, p.body.portaTagGratis, p.body.totalCentavos];
    };
    // hoy = 2026-12-05
    expect((await promo(true, { inicio: '2026-12-05', fin: '2026-12-05' })).body.aplicaHoy).toBe(true);
    expect(await estado()).toEqual([true, true, UNO]);
    expect((await promo(true, { inicio: '2026-12-06' })).body.aplicaHoy).toBe(false);
    expect(await estado()).toEqual([false, false, UNO + PORTA]);
    expect((await promo(true, { fin: '2026-12-04' })).body.aplicaHoy).toBe(false);
    expect(await estado()).toEqual([false, false, UNO + PORTA]);
    expect((await promo(true, { inicio: '2026-12-01', fin: '2026-12-31' })).body.aplicaHoy).toBe(true);
    expect(await estado()).toEqual([true, true, UNO]);
    expect((await promo(true)).status).toBe(200);
  });

  it('AC-7: si la promo se apaga entre la vista previa y el ticket: 409 TOTAL_CAMBIO con la vista previa nueva, sin ticket, folio ni TAG', async () => {
    const b = altaDe(1, { portaTagNuevo: 1 });
    expect((await previa('caja.norte', b)).body.totalCentavos).toBe(UNO);
    const tickets = await cuenta('tickets');
    const tags = await cuenta('tags');
    const f = await folio();
    await promo(false);
    const r = await cobrar('caja.norte', b, UNO, 'ppt-7');
    expect([r.status, r.body.codigo, r.body.detalles.vistaPrevia.totalCentavos, r.body.detalles.vistaPrevia.portaTagGratis]).toEqual([409, 'TOTAL_CAMBIO', UNO + PORTA, false]);
    expect(portas({ body: r.body.detalles.vistaPrevia })).toEqual([[1, PORTA, PORTA, 0]]);
    expect([await cuenta('tickets'), await cuenta('tags'), await folio()]).toEqual([tickets, tags, f]);
    expect((await db.query("SELECT 1 FROM tickets WHERE idempotency_key = 'ppt-7'")).rowCount).toBe(0);
    await promo(true);
  });

  it('AC-8 y AC-9: lo guardado manda; al apagar la promo después, el detalle y el PDF no cambian; el PDF lleva "Porta tag (promo) $0.00" y el suelto aparte', async () => {
    const b = altaDe(2, { portaTagNuevo: 2, portaTag: 1 });
    const t = await creado('caja.norte', b, 2 * UNO + PORTA);
    const pdf = async () => {
      const r = await caja().get(`${V}/tickets/${t.id}/pdf`).buffer(true).parse((res, cb) => {
        const trozos: Buffer[] = [];
        res.on('data', (c: Buffer) => trozos.push(c));
        res.on('end', () => cb(null, Buffer.concat(trozos)));
      });
      expect(r.status).toBe(200);
      return textoPdf(r.body as Buffer);
    };
    const antesPdf = await pdf();
    const antesDetalle = (await caja().get(`${V}/tickets/${t.id}`)).body;
    expect(antesPdf).toContain('Porta tag x2 (promo)');
    expect(antesPdf).toContain('$0.00');
    expect(antesPdf).toContain('$30.00');
    expect(antesPdf.replace('Porta tag x2 (promo)', '')).toContain('Porta tag');
    await promo(false);
    expect(await pdf()).toBe(antesPdf);
    expect((await caja().get(`${V}/tickets/${t.id}`)).body).toEqual(antesDetalle);
    expect(portas({ body: antesDetalle })).toEqual([[2, PORTA, 0, 2], [1, PORTA, PORTA, 0]]);
    // Uno solo: "Porta tag (promo)" sin cantidad.
    await promo(true);
    const uno = await creado('caja.norte', altaDe(1, { portaTagNuevo: 1 }), UNO);
    const r = await caja().get(`${V}/tickets/${uno.id}/pdf`).buffer(true).parse((res, cb) => {
      const trozos: Buffer[] = [];
      res.on('data', (c: Buffer) => trozos.push(c));
      res.on('end', () => cb(null, Buffer.concat(trozos)));
    });
    const texto = textoPdf(r.body as Buffer);
    expect(texto).toContain('Porta tag (promo)');
    expect(texto).not.toContain('Porta tag x');
  });

  it('AC-10: con la promo vigente un descuento de $90 sobre 1 TAG + 1 mes da 422 DESCUENTO_TAG_NUEVO_EN_CERO y uno de $89.99 pasa (el tope baja solo)', async () => {
    const MOTIVO = 'cortesía de prueba sintética';
    const con = (centavos: number) => altaDe(1, { portaTagNuevo: 1 }, { descuento: { alcance: 'total', montoCentavos: centavos, motivo: MOTIVO } });
    const cero = await previa('caja.norte', con(MES));
    expect([cero.status, cero.body.codigo]).toEqual([422, 'DESCUENTO_TAG_NUEVO_EN_CERO']);
    const ok = await previa('caja.norte', con(MES - 1));
    expect([ok.status, ok.body.totalCentavos, ok.body.descuentoCentavos]).toEqual([200, UNO - (MES - 1), MES - 1]);
    // El descuento de la caja no toca el renglón regalado: sigue en $0 con precio de tarifa.
    expect(portas(ok)).toEqual([[1, PORTA, 0, 1]]);
    // Más que todo el ticket: el tope es el total menos un centavo, sin contar el porta TAG gratis.
    const excede = await previa('caja.norte', altaDe(1, { portaTagNuevo: 1 }, { descuento: { alcance: 'total', montoCentavos: UNO, motivo: MOTIVO } }));
    expect([excede.status, excede.body.codigo]).toEqual([422, expect.stringMatching(/DESCUENTO_/)]);
  });

  it('el porta TAG gratis no sostiene un ticket: sin mes de servicio el TAG nuevo da 422 TAG_NUEVO_SIN_MES (el plástico y su porta TAG solos no se venden)', async () => {
    const solo = { titularId: maria(), alta: { tags: [{ numero: '10000998' }] }, renglones: [], extras: { nuevoTag: 1, portaTagNuevo: 1 } };
    const r = await previa('caja.norte', solo);
    expect([r.status, r.body.codigo]).toEqual([422, 'TAG_NUEVO_SIN_MES']);
  });

  it('un titular nuevo (alta.titular): portaTagNuevo cuenta contra los TAGs de su alta; regala con la promo, se cobra sin ella y el exceso es 400', async () => {
    const titular = (celular: string) => ({ tipo: 'proveedor', nombre: 'Proveedor Promo Sintético', celular, razonSocial: 'PPS SA' });
    const nuevo = (celular: string, tags: number, extras: object) => ({
      alta: { titular: titular(celular), tags: numeros(tags).map((numero) => ({ numero })) },
      renglones: Array.from({ length: tags }, (_, i) => ({ tagIndiceAlta: i, esquema: 'mensual', meses: 1 })),
      extras: { nuevoTag: tags, ...extras },
    });
    const PROV = PLASTICO + 11500;
    // Con la promo vigente: los dos del alta salen en $0.
    const p = await previa('caja.norte', nuevo('8710000331', 2, { portaTagNuevo: 2 }));
    expect([p.status, p.body.totalCentavos, portas(p), p.body.portaTagGratis]).toEqual([200, 2 * PROV, [[2, PORTA, 0, 2]], true]);
    const t = await creado('caja.norte', nuevo('8710000331', 2, { portaTagNuevo: 2, portaTag: 1 }), 2 * PROV + PORTA);
    expect(portas({ body: t })).toEqual([[2, PORTA, 0, 2], [1, PORTA, PORTA, 0]]);
    // Más que los TAGs del alta: 400 en vista previa y ticket, sin crear al titular ni el ticket.
    const titulares = await cuenta('titulares');
    const tickets = await cuenta('tickets');
    const exceso = nuevo('8710000332', 1, { portaTagNuevo: 2 });
    for (const r of [await previa('caja.norte', exceso), await cobrar('caja.norte', exceso, PROV, 'ppt-exceso-nuevo')]) {
      expect([r.status, r.body.codigo, campo(r)]).toEqual([400, 'VALIDACION', ['extras.portaTagNuevo']]);
    }
    expect([await cuenta('titulares'), await cuenta('tickets')]).toEqual([titulares, tickets]);
    // Sin promo se cobra completo y en un solo renglón.
    await promo(false);
    const sin = await previa('caja.norte', nuevo('8710000333', 1, { portaTagNuevo: 1 }));
    expect([sin.body.totalCentavos, portas(sin), sin.body.portaTagGratis]).toEqual([PROV + PORTA, [[1, PORTA, PORTA, 0]], false]);
    await promo(true);
  });

  describe('regaladosMes: las piezas regaladas en el mes en curso de la privada', () => {

    it('borde de mes en la zona de la privada: 23:59 del día 30 no cuenta, 00:00 del 1 sí, 23:59 del 31 sí y 00:00 del 1 siguiente no; el anulado deja de contar', async () => {
      // Todo lo anterior queda fuera del mes: se manda a noviembre para medir solo lo de esta prueba.
      await db.query("SET session_replication_role = 'replica'");
      await db.query("UPDATE tickets SET creado_en = '2026-11-15T12:00:00Z'");
      await db.query("SET session_replication_role = 'origin'");
      expect(await regalados()).toBe(0);
      await promo(true);
      // Cuatro tickets con 1, 2, 4 y 8 piezas regaladas (1, 2, 3 y 4 TAGs nuevos: usamos cantidades que no se confunden entre sí).
      const t1 = await creado('caja.norte', altaDe(1, { portaTagNuevo: 1 }), UNO);
      const t2 = await creado('caja.norte', altaDe(2, { portaTagNuevo: 2 }), 2 * UNO);
      const t3 = await creado('caja.norte', altaDe(3, { portaTagNuevo: 3 }), 3 * UNO);
      const t4 = await creado('caja.norte', altaDe(4, { portaTagNuevo: 4 }), 4 * UNO);
      await fechar(t1.id, '2026-11-30 23:59'); // mes anterior (en UTC ya sería diciembre: discrimina la zona)
      await fechar(t2.id, '2026-12-01 00:00'); // primer instante del mes
      await fechar(t3.id, '2026-12-31 23:59'); // último minuto (en UTC ya sería enero)
      await fechar(t4.id, '2027-01-01 00:00'); // mes siguiente
      expect(await regalados()).toBe(2 + 3);

      // Anular el de 3 piezas las saca del conteo (y cancela sus TAGs).
      const s = await caja().post(`${V}/tickets/${t3.id}/solicitar-anulacion`, { motivo: 'cobro por error', devolucion: { montoCentavos: 0 } });
      expect(s.status).toBe(201);
      expect((await e.api('super.norte').post(`${V}/solicitudes/${s.body.solicitudId}/aprobar`, {})).status).toBe(200);
      expect((await caja().get(`${V}/tickets/${t3.id}`)).body.estado).toBe('anulado');
      expect(await regalados()).toBe(2);
      const estados = (await db.query("SELECT DISTINCT estado_admin FROM tags WHERE creado_por_ticket_id = $1", [t3.id])).rows;
      expect(estados).toEqual([{ estado_admin: 'cancelado' }]);
      // El PUT devuelve el mismo conteo que el GET.
      expect((await promo(true)).body.regaladosMes).toBe(2);
    });

    it('solo cuenta el regalo: un porta TAG cobrado (aunque lleve descuento), el de una tarifa en $0 y un ticket sin porta TAG no suman; un ticket con descuento sí suma su regalo', async () => {
      const antes = (await regalados()) as number;
      await enDiciembre(altaDe(1, { portaTag: 1 }), UNO + PORTA);
      await enDiciembre(altaDe(1, { portaTag: 1 }, { descuento: { alcance: 'total', montoCentavos: 1000, motivo: 'cortesía de prueba sintética' } }), UNO + PORTA - 1000);
      await enDiciembre(altaDe(1), UNO);
      expect(await regalados()).toBe(antes);
      // Un ticket con descuento y regalo: el regalo cuenta, el descuento no lo confunde.
      await enDiciembre(altaDe(2, { portaTagNuevo: 2, portaTag: 1 }, { descuento: { alcance: 'total', montoCentavos: 500, motivo: 'cortesía de prueba sintética' } }), 2 * UNO + PORTA - 500);
      expect(await regalados()).toBe(antes + 2);
      // Tarifa del porta TAG en $0: sale en $0 y no es regalo (no hay precio que regalar).
      await db.query("UPDATE tarifas SET porta_tag = 0 WHERE privada_id = $1", [norte()]);
      const cero = await enDiciembre(altaDe(1, { portaTagNuevo: 1 }), UNO);
      expect(portas({ body: cero })).toEqual([[1, 0, 0, 0]]);
      expect(await regalados()).toBe(antes + 2);
      await db.query("UPDATE tarifas SET porta_tag = $2 WHERE privada_id = $1", [norte(), PORTA]);
    });

    it('es por privada: Demo Sur no suma lo regalado en Demo Norte', async () => {
      expect(await regalados()).toBeGreaterThan(0);
      expect((await admin().put(`${V}/sesion/privada`, { privadaId: e.ids.privadas.sur })).status).toBe(200);
      try {
        const p = (await admin().get(`${V}/promos`)).body.promos[1];
        expect([p.activa, p.regaladosMes]).toEqual([false, 0]);
      } finally {
        await admin().put(`${V}/sesion/privada`, { privadaId: norte() });
      }
    });
  });
});
