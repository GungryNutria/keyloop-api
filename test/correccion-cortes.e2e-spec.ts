import { conContexto } from '../src/db/contexto';
import { crearDs, textoPdf } from './arnes';
import { conSigno, prepararCorreccion } from './escenarios/correccion';
import { cerrarViejo, conCajaInicial } from './escenarios/corte';

/** Spec 057, E1: corregir un corte cerrado, el último o uno anterior. Hoy = 2026-12-05. Datos inventados. */
const V = '/api/v1';
const [D1, D2, D3, HOY] = ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-05'];
const p = (pesos: number, cantidad: number) => ({ denominacionCentavos: pesos * 100, cantidad });

describe('corregir cortes cerrados (spec 057, E1)', () => {
  let x: Awaited<ReturnType<typeof prepararCorreccion>>;
  beforeEach(async () => {
    x = await prepararCorreccion();
  });
  afterEach(() => x.cerrarTodo());

  /** El ejemplo de la spec: el día 1 retiró $1,500 y anotó $1,000. Quedan en la caja 4 de $500. */
  const tresDias = async () => {
    const uno = await x.cierra(D1, 300_000, 100_000, 300_000);
    await x.ticket(D2, 150_000);
    const dos = await x.cierra(D2, 300_000);
    await x.ticket(D3, 10_000);
    const tres = await x.cierra(D3, 310_000);
    return { uno, dos, tres };
  };
  /** Con piezas de $500, para poder quitar una. */
  const DE_500 = [p(500, -1)];

  it('AC-1: el ejemplo de 3 días sale exacto; la vista previa dice lo mismo y no escribe; contado y resumen no cambian', async () => {
    await x.cerrar(await conCajaInicial(x.db, x.norte, { fecha: D1, saldoInicialCentavos: 300_000, esperadoCentavos: 300_000, contadoCentavos: 300_000, contadoDesglose: [p(500, 6)], retiroBancoCentavos: 100_000, retiroDesglose: [p(500, 2)], retiroRecibe: 'Persona Prueba' }));
    await x.ticket(D2, 150_000);
    const dos = await x.cierra(D2, 300_000);
    await x.ticket(D3, 10_000);
    await x.cierra(D3, 310_000);
    const uno = (await x.dia(D1)).cierre.id;
    const antes = await x.foto();
    expect((await x.dia(D1)).corregible).toEqual({ puede: true, motivo: null });

    const v = await x.vista(uno, -50_000, DE_500);
    expect([v.status, v.body]).toEqual([200, {
      version: 1, siguienteVista: { cierreId: dos, version: 1 },
      este: {
        antes: { contadoCentavos: 300_000, retiroBancoCentavos: 100_000, saldoAContinuarCentavos: 200_000, saldoDesglose: [p(500, 4)] },
        despues: { contadoCentavos: 300_000, retiroBancoCentavos: 100_000, saldoAContinuarCentavos: 150_000, saldoDesglose: [p(500, 3)] },
      },
      siguiente: {
        fecha: D2,
        antes: { saldoInicialCentavos: 200_000, esperadoCentavos: 350_000, contadoCentavos: 300_000, diferenciaCentavos: -50_000, saldoAContinuarCentavos: 300_000 },
        despues: { saldoInicialCentavos: 150_000, esperadoCentavos: 300_000, contadoCentavos: 300_000, diferenciaCentavos: 0, saldoAContinuarCentavos: 300_000 },
      },
      diaAbierto: null,
    }]);
    expect(await x.foto()).toEqual(antes);

    const r = await x.guarda(uno, { correccionCentavos: -50_000, desglose: DE_500, motivo: '  Retiró $1,500 y anotó $1,000 ', versionVista: v.body.version, siguienteVista: v.body.siguienteVista });
    expect(r.status).toBe(201);
    expect(r.body).toEqual(await x.dia(D1));
    expect(r.body).toMatchObject({
      original: { saldoInicialCentavos: 300_000, diferenciaCentavos: 0, saldoAContinuarCentavos: 200_000 }, saldoInicialCorregido: null, corregible: { puede: true, motivo: null }, saldoConMovimientosCentavos: 150_000,
      cierre: {
        contadoCentavos: 300_000, retiroBancoCentavos: 100_000, saldoCalculadoCentavos: 200_000, saldoAContinuarCentavos: 150_000, saldoDesglose: [p(500, 3)], ajusteSaldoCentavos: 0,
        version: 2, corregido: true, correccionCentavos: -50_000, correccionDesglose: DE_500,
        correcciones: [{ id: expect.any(String), montoCentavos: -50_000, desglose: DE_500, motivo: 'Retiró $1,500 y anotó $1,000', corrigio: { id: x.e.ids.usuarios['admin.demo'], nombre: expect.any(String) }, en: expect.any(String) }],
      },
    });
    const d2 = await x.dia(D2);
    expect(d2).toMatchObject({
      saldoInicial: { centavos: 150_000, desdeCierre: D1 }, esperadoCentavos: 300_000, original: { saldoInicialCentavos: 200_000, diferenciaCentavos: -50_000, saldoAContinuarCentavos: 300_000 },
      saldoInicialCorregido: { montoCentavos: -50_000, cierreFecha: D1 }, cierre: { contadoCentavos: 300_000, diferenciaCentavos: 0, saldoAContinuarCentavos: 300_000, version: 2, corregido: false, correcciones: [], correccionCentavos: 0 },
    });
    const despues = await x.foto();
    const [a, b] = [antes.cortes, despues.cortes];
    expect(b[2]).toEqual(a[2]); // el día 3, idéntico
    for (const i of [0, 1]) expect([b[i].contado_centavos, b[i].contado_desglose, b[i].resumen, b[i].cerrado_en]).toEqual([a[i].contado_centavos, a[i].contado_desglose, a[i].resumen, a[i].cerrado_en]);
    // El supervisor ve quién y por qué, y no se le dice si puede corregir.
    const suyo = await x.dia(D1, 'super.norte');
    expect([suyo.cierre.correcciones[0].motivo, 'corregible' in suyo]).toEqual(['Retiró $1,500 y anotó $1,000', false]);

    const fila = (await x.db.query('SELECT to_jsonb(c) AS c FROM cierres_correcciones c')).rows[0].c;
    expect(fila).toMatchObject({ cierre_id: uno, siguiente_id: dos, antes: { version: 1, saldoAContinuarCentavos: 200_000 }, siguiente_antes: { version: 1, saldoInicialCentavos: 200_000, diferenciaCentavos: -50_000 } });
    const [bit] = (await x.db.query("SELECT motivo, antes, despues FROM bitacora WHERE accion = 'corregir_cierre'")).rows;
    expect(bit).toMatchObject({ motivo: 'Retiró $1,500 y anotó $1,000', antes: { fecha: D1, saldoAContinuar: 200_000, siguiente: { fecha: D2, diferencia: -50_000 } }, despues: { montoCentavos: -50_000, saldoAContinuar: 150_000, siguiente: { diferencia: 0 } } });

    // Reportes: la diferencia del mes cambia y se conserva la de cuando se cerró; la corrección sale con la fecha en que se hizo.
    const reporte = async (ruta: string) => (await x.e.api('super.norte').get(`${V}/reportes/${ruta}`)).body;
    expect((await reporte('mes?mes=2026-12')).cortes).toMatchObject({ faltantesCentavos: 0, faltantesAlCerrarCentavos: 50_000, cortesCorregidos: 1, cambioDesdeAntes: false });
    const dia1 = await reporte(`cierre?fecha=${D1}`);
    expect(dia1.efectivoEnCaja).toMatchObject({ correccionesCentavos: -50_000, correcciones: 1, saldoAContinuarCentavos: 150_000, original: { saldoAContinuarCentavos: 200_000 }, desglose: { correccion: DE_500, saldo: [p(500, 3)] } });
    expect(dia1.ajustes.filter((i: { tipo: string }) => i.tipo === 'saldo_corregido')).toEqual([expect.objectContaining({ fechaOperacion: D1, folio: null, anteriorCentavos: 200_000, nuevoCentavos: 150_000, diferenciaCentavos: -50_000, motivo: 'Retiró $1,500 y anotó $1,000' })]);
    const pdf = async (f: string) => textoPdf((await x.e.api('super.norte').get(`${V}/reportes/cierre/pdf?fecha=${f}`)).body);
    const [pdf1, pdf2] = [await pdf(D1), await pdf(D2)];
    for (const t of ['Correcciones', 'Corte corregido.']) expect(pdf1).toContain(t);
    expect(pdf2).toContain('Cambió por la corrección del');
  });

  it('AC-6: corregir y deshacer regresa las cifras y deja el rastro; `corregido` sigue en verdadero', async () => {
    const { uno } = await tresDias();
    const antes = [await x.dia(D1), await x.dia(D2)];
    expect((await x.corrige(uno, -50_000, { desglose: [p(500, -1)] })).status).toBe(422); // quedaron 2 de $1,000: no hay de $500
    expect((await x.corrige(uno, -100_000)).status).toBe(201);
    const r = await x.corrige(uno, 100_000);
    expect([r.status, r.body.cierre.correcciones.map((c: { montoCentavos: number }) => c.montoCentavos)]).toEqual([201, [100_000, -100_000]]);
    expect(r.body).toMatchObject({ original: { saldoAContinuarCentavos: 200_000 }, cierre: { corregido: true, correccionCentavos: 0, correccionDesglose: [], saldoAContinuarCentavos: 200_000, saldoDesglose: antes[0].cierre.saldoDesglose, version: 3 } });
    const d2 = await x.dia(D2);
    expect(d2).toEqual({ ...antes[1], cierre: { ...antes[1].cierre, version: 3 } });
  });

  it('AC-5: con días sin cerrar en medio y sin corte siguiente, cambia el día abierto; al cerrar, el siguiente cambia exactamente X', async () => {
    const uno = await x.cierra(D1, 200_000, 0, 200_000);
    await x.ticket(D2, 30_000);
    await x.gasto(D3, 10_000);
    const v = (await x.vista(uno, 20_000)).body;
    expect([v.siguiente, v.siguienteVista, v.diaAbierto]).toEqual([null, null, {
      fecha: HOY, antes: { saldoInicialCentavos: 220_000, esperadoCentavos: 220_000 }, despues: { saldoInicialCentavos: 240_000, esperadoCentavos: 240_000 },
    }]);
    expect((await x.corrige(uno, 20_000)).status).toBe(201);
    expect(await x.dia(HOY)).toMatchObject({ esperadoCentavos: 240_000, original: null, saldoInicialCorregido: null });
    await x.cierra(HOY, 240_000);
    expect((await x.corrige(uno, -5_000)).status).toBe(422); // en el corte hay un billete de $200 y dos de $1,000: ninguno de $50
    expect((await x.corrige(uno, -20_000)).status).toBe(201);
    expect(await x.dia(HOY)).toMatchObject({ esperadoCentavos: 220_000, cierre: { diferenciaCentavos: 20_000 }, original: { saldoInicialCentavos: 240_000, diferenciaCentavos: 0 } });
    // Corregir hoy mismo, ya cerrado: no hay día abierto que cambie.
    expect((await x.vista((await x.dia(HOY)).cierre.id, 100)).body).toMatchObject({ siguiente: null, diaAbierto: null });
  });

  it('AC-2: cada 400, 404, 409 y 422 con su detalle, y ninguna fila cambia', async () => {
    const { uno, dos } = await tresDias();
    const antes = await x.foto();
    const da = async (r: PromiseLike<{ status: number; body: { codigo: string } }>) => { const y = await r; return [y.status, y.body.codigo]; };
    const con = (monto: number, y: object = {}) => x.corrige(uno, monto, y);
    expect(await da(con(0))).toEqual([400, 'VALIDACION']);
    expect(await da(con(-100_000, { correccionCentavos: 1.5 }))).toEqual([400, 'VALIDACION']);
    expect(await da(con(-100_000, { siguienteVista: undefined }))).toEqual([400, 'VALIDACION']);
    expect(await da(con(-100_000, { siguienteVista: { version: 1 } }))).toEqual([400, 'VALIDACION']);
    expect(await da(con(-100_000, { motivo: 'x'.repeat(301) }))).toEqual([400, 'VALIDACION']);
    expect(await da(con(-100_000, { motivo: '  ' }))).toEqual([422, 'MOTIVO_REQUERIDO']);
    expect(await da(con(-100_000, { motivo: undefined }))).toEqual([422, 'MOTIVO_REQUERIDO']);
    expect(await da(con(-100_000, { desglose: undefined }))).toEqual([422, 'DESGLOSE_REQUERIDO']);
    expect(await da(con(-50_000, { desglose: [p(1000, -1), p(500, 1)] }))).toEqual([422, 'DESGLOSE_INVALIDO']);
    expect(await da(con(-90_000, { desglose: [p(1000, -1)] }))).toEqual([422, 'DESGLOSE_NO_COINCIDE']);
    const mucho = await con(-300_000);
    expect([mucho.status, mucho.body.codigo, mucho.body.detalles]).toEqual([422, 'CORRECCION_MAYOR_QUE_SALDO', { denominaciones: [{ denominacionCentavos: 100_000, enCaja: 2, correccion: -3 }] }]);
    expect(await da(con(-100_000, { versionVista: 9 }))).toEqual([409, 'CIFRAS_CAMBIARON']);
    expect(await da(con(-100_000, { siguienteVista: null }))).toEqual([409, 'CIFRAS_CAMBIARON']);
    expect(await da(con(-100_000, { siguienteVista: { cierreId: dos, version: 2 } }))).toEqual([409, 'CIFRAS_CAMBIARON']);
    const cuerpo = await x.cuerpo(uno, -100_000);
    for (const llave of ['', 'x'.repeat(101)]) expect(await da(x.guarda(uno, cuerpo, llave))).toEqual([400, 'VALIDACION']);
    expect(await da(x.guarda('00000000-0000-4000-8000-000000000001', cuerpo))).toEqual([404, 'NO_ENCONTRADO']);
    // De otra privada, aunque el administrador la vea.
    await x.e.api('admin.demo').put(`${V}/sesion/privada`, { privadaId: x.e.ids.privadas.sur });
    expect(await da(x.guarda(uno, cuerpo))).toEqual([404, 'NO_ENCONTRADO']);
    await x.e.api('admin.demo').put(`${V}/sesion/privada`, { privadaId: x.norte });
    // AC-3: ni el supervisor ni el cajero, tampoco la vista previa.
    for (const u of ['super.norte', 'caja.norte']) {
      expect((await x.guarda(uno, cuerpo, 'k', u)).status).toBe(403);
      expect((await x.vista(uno, -100_000, undefined, u)).status).toBe(403);
    }
    expect(await x.foto()).toEqual(antes);
  });

  it('no quita dinero que ya se usó: con corte siguiente, hasta su esperado; sin él, el saldo y lo que se movió hasta hoy', async () => {
    const uno = await x.cierra(D1, 200_000, 0, 200_000);
    await x.gasto(D2, 150_000);
    const da = async (r: PromiseLike<{ status: number; body: { codigo: string; detalles: unknown } }>) => { const y = await r; return [y.status, y.body.codigo, y.body.detalles]; };
    const DOS_MIL = [p(1000, -1)];
    expect(await da(x.vista(uno, -100_000, DOS_MIL))).toEqual([422, 'EFECTIVO_INSUFICIENTE', { maximoCentavos: 50_000 }]);
    expect(await da(x.corrige(uno, -100_000))).toEqual([422, 'EFECTIVO_INSUFICIENTE', { maximoCentavos: 50_000 }]);
    // El ajuste, igual, al hacerlo y al pedirlo; subir el saldo siempre pasa.
    expect(await da(x.ajusta(uno, -100_000))).toEqual([422, 'EFECTIVO_INSUFICIENTE', { maximoCentavos: 50_000 }]);
    expect(await da(x.ajusta(uno, -100_000, 'super.norte'))).toEqual([422, 'EFECTIVO_INSUFICIENTE', { maximoCentavos: 50_000 }]);
    await x.cierra(D2, 50_000);
    expect(await da(x.corrige(uno, -100_000))).toEqual([422, 'EFECTIVO_INSUFICIENTE', { maximoCentavos: 50_000 }]);
    const dos = (await x.dia(D2)).cierre.id;
    await x.gasto(D3, 300_000);
    expect(await da(x.corrige(dos, -50_000))).toEqual([422, 'EFECTIVO_INSUFICIENTE', { maximoCentavos: 0 }]);
    expect((await x.ajusta(dos, 5_000)).status).toBe(201);
    expect(await da(x.ajusta(dos, 1_000, 'admin.demo', { versionVista: 2 }))).toEqual([422, 'EFECTIVO_INSUFICIENTE', { maximoCentavos: 0 }]); // de +$50 a +$10: baja
    expect((await x.ajusta(dos, 10_000, 'admin.demo', { versionVista: 2 })).status).toBe(201);
  });

  it('un ajuste que ya no se puede al autorizarlo responde 422 y la solicitud sigue pendiente', async () => {
    const uno = await x.cierra(D1, 200_000, 0, 200_000);
    const s = (await x.ajusta(uno, -100_000, 'super.norte')).body.ajustePendiente.solicitudId;
    await x.gasto(D2, 150_000);
    const aprobar = () => x.e.api('admin.demo').post(`${V}/solicitudes/${s}/aprobar`, {});
    const r = await aprobar();
    expect([r.status, r.body.codigo, r.body.detalles]).toEqual([422, 'EFECTIVO_INSUFICIENTE', { maximoCentavos: 50_000 }]);
    expect((await x.db.query('SELECT estado FROM solicitudes WHERE id = $1', [s])).rows[0].estado).toBe('pendiente');
    expect(await x.dia(D1)).toMatchObject({ corregible: { puede: false, motivo: 'ajuste_pendiente' }, cierre: { saldoAContinuarCentavos: 200_000 } });
    const pendiente = await x.corrige(uno, 100);
    expect([pendiente.status, pendiente.body.codigo, pendiente.body.detalles]).toEqual([409, 'SOLICITUD_PENDIENTE', { solicitudId: s }]);
    expect((await x.vista(uno, 100)).status).toBe(409);
    await x.ticket(D2, 60_000);
    expect((await aprobar()).status).toBe(200);
    expect((await x.dia(D1)).cierre.saldoAContinuarCentavos).toBe(100_000);
  });

  it('un ajuste pendiente de un corte no impide corregir el anterior', async () => {
    const uno = await x.cierra(D1, 200_000, 0, 200_000);
    const dos = await x.cierra(D2, 200_000);
    expect((await x.ajusta(dos, 5_000, 'super.norte')).status).toBe(201);
    expect((await x.corrige(uno, -100_000)).status).toBe(201);
    const s = (await x.dia(D2)).ajustePendiente.solicitudId;
    expect((await x.e.api('admin.demo').post(`${V}/solicitudes/${s}/aprobar`, {})).status).toBe(200);
    expect((await x.dia(D2)).cierre).toMatchObject({ saldoAContinuarCentavos: 205_000, diferenciaCentavos: 100_000 });
  });

  it('ajuste y corrección en el mismo corte: se suman, el ajuste no cuenta la corrección y pide la versión que se vio', async () => {
    const uno = await x.cierra(D1, 200_000, 0, 200_000);
    expect((await x.ajusta(uno, 5_000)).status).toBe(201); // recién cerrado, la versión no hace falta
    const r = await x.corrige(uno, -100_000);
    expect(r.body).toMatchObject({ original: { saldoAContinuarCentavos: 205_000 }, cierre: { version: 3, ajusteSaldoCentavos: 5_000, saldoCalculadoCentavos: 200_000, correccionCentavos: -100_000, saldoAContinuarCentavos: 105_000, saldoDesglose: [p(1000, 1), p(50, 1)] } });
    for (const y of [{}, { versionVista: 2 }]) {
      const viejo = await x.ajusta(uno, 10_000, 'admin.demo', y);
      expect([viejo.status, viejo.body.codigo]).toEqual([409, 'CIFRAS_CAMBIARON']);
    }
    const ok = await x.ajusta(uno, 10_000, 'admin.demo', { versionVista: 3 });
    expect([ok.status, ok.body.cierre.saldoAContinuarCentavos, ok.body.cierre.version, ok.body.cierre.correcciones.length]).toEqual([201, 110_000, 4, 1]);
    expect((await x.dia(D2)).esperadoCentavos).toBe(110_000);
    const pide = await x.ajusta(uno, 0, 'super.norte', { versionVista: 4, ajusteDesglose: [] });
    expect(pide.status).toBe(201);
    const { items } = (await x.e.api('super.norte').get(`${V}/solicitudes`)).body;
    expect(items.find((i: { tipo: string }) => i.tipo === 'cierre_ajuste').cierreAjuste).toMatchObject({ saldoCalculadoCentavos: 200_000, correccionCentavos: -100_000 });
  });

  it('un corte sin desglose no se corrige, ni el que tiene uno así enseguida; las piezas acumuladas tienen tope', async () => {
    const uno = await x.cierra('2026-11-28', 200_000, 0, 200_000);
    const base = { esperadoCentavos: 200_000, contadoCentavos: 200_000, retiroBancoCentavos: 0 };
    const viejo = (await cerrarViejo(x.e.api('admin.demo'), x.db, { ...base, fecha: '2026-11-29' })).body;
    expect(viejo.corregible).toEqual({ puede: false, motivo: 'sin_desglose' });
    expect((await x.dia('2026-11-28')).corregible).toEqual({ puede: false, motivo: 'siguiente_sin_desglose' });
    expect([(await x.corrige(uno, 100)).body.codigo, (await x.corrige(viejo.cierre.id, 100)).body.codigo]).toEqual(['SIGUIENTE_SIN_DESGLOSE', 'CORTE_SIN_DESGLOSE']);
    // El ajuste de uno sin desglose va solo en pesos, y también revisa el efectivo.
    await x.gasto('2026-11-30', 150_000);
    const baja = await x.ajusta(viejo.cierre.id, -60_000, 'admin.demo', { ajusteDesglose: undefined });
    expect([baja.status, baja.body.codigo, baja.body.detalles]).toEqual([422, 'EFECTIVO_INSUFICIENTE', { maximoCentavos: 50_000 }]);
    expect((await x.ajusta(viejo.cierre.id, -50_000, 'admin.demo', { ajusteDesglose: undefined })).status).toBe(201);

    const tres = await x.cierra(D1, 10_000);
    expect((await x.corrige(tres, 99_999 * 50, { desglose: [p(0.5, 99_999)] })).status).toBe(201);
    const pasa = await x.corrige(tres, 50, { desglose: [p(0.5, 1)] });
    expect([pasa.status, pasa.body.codigo]).toEqual([422, 'DESGLOSE_INVALIDO']);
  });

  it('AC-4: la misma llave devuelve lo guardado aunque las versiones ya sean otras; en otro corte o con otros datos, 400', async () => {
    const { uno, dos } = await tresDias();
    const cuerpo = await x.cuerpo(uno, -100_000);
    const primera = await x.guarda(uno, cuerpo, 'llave-1');
    const otra = await x.guarda(uno, cuerpo, 'llave-1');
    expect([primera.status, otra.status, otra.body]).toEqual([201, 201, primera.body]);
    expect((await x.foto()).correcciones).toBe(1);
    for (const r of [await x.guarda(dos, await x.cuerpo(dos, -100_000), 'llave-1'), await x.guarda(uno, { ...cuerpo, motivo: 'Otro' }, 'llave-1')]) expect([r.status, r.body.codigo]).toEqual([400, 'VALIDACION']);
    expect((await x.foto()).correcciones).toBe(1);
  });

  it('el último día del mes: diciembre no cuenta una corrección que es de noviembre, pero avisa; igual en el año', async () => {
    const nov = await x.cierra('2026-11-30', 200_000, 0, 200_000);
    await x.cierra(D1, 200_000);
    await x.corrige(nov, -100_000);
    const cortes = async (ruta: string) => (await x.e.api('super.norte').get(`${V}/reportes/${ruta}`)).body.cortes;
    expect(await cortes('mes?mes=2026-11')).toMatchObject({ cortesCorregidos: 1, cambioDesdeAntes: false, sobrantesCentavos: 0, sobrantesAlCerrarCentavos: 0 });
    expect(await cortes('mes?mes=2026-12')).toMatchObject({ cortesCorregidos: 0, cambioDesdeAntes: true, sobrantesCentavos: 100_000, sobrantesAlCerrarCentavos: 0 });
    expect(await cortes('anio?anio=2026')).toMatchObject({ cortesCorregidos: 1, cambioDesdeAntes: false, sobrantesCentavos: 100_000 });
    const pdf = textoPdf((await x.e.api('super.norte').get(`${V}/reportes/mes/pdf?mes=2026-12`)).body);
    expect(pdf).toContain('de un corte anterior a este mes');
  });

  it('AC-7: el cajero, en los tres casos: su corte corregido, el día abierto y su corte cerrado tras corregir el anterior', async () => {
    const ayer = await x.cierra('2026-12-04', 200_000, 0, 200_000);
    const suyo = () => x.dia(HOY, 'caja.norte');
    const NADA = ['version', 'correccionCentavos', 'correccionDesglose', 'correcciones'];

    // Día abierto: el saldo inicial vigente, sin decirle que cambió.
    const abiertoAntes = await suyo();
    await x.corrige(ayer, -100_000);
    expect(await suyo()).toEqual({ ...abiertoAntes, saldoInicial: { ...abiertoAntes.saldoInicial, centavos: 100_000 }, esperadoCentavos: 100_000 });

    // Su corte cerrado, y luego se corrige el de ayer: como lo cerró, y la fecha del que se corrigió.
    expect((await x.cerrar(await x.cuerpoCierre(HOY, 100_000), 'caja.norte')).status).toBe(201);
    const cerrado = await suyo();
    for (const k of NADA) expect(k in cerrado.cierre).toBe(false);
    expect([cerrado.cierre.corregido, 'original' in cerrado, 'corregible' in cerrado, cerrado.saldoInicialCorregido]).toEqual([false, false, false, null]);
    await x.corrige(ayer, 20_000);
    const conAnterior = await suyo();
    expect(conAnterior).toEqual({ ...cerrado, saldoInicialCorregido: { cierreFecha: '2026-12-04' } });
    expect((await x.dia(HOY)).cierre.diferenciaCentavos).toBe(-20_000); // el administrador ve la vigente

    // Se corrige su propio corte: sin saldo en ningún campo.
    const hoyId = cerrado.cierre.id;
    await x.corrige(hoyId, -100_000);
    expect(await suyo()).toEqual({ ...conAnterior, saldoConMovimientosCentavos: null, cierre: { ...cerrado.cierre, corregido: true, saldoAContinuarCentavos: null, saldoDesglose: null } });
    expect(JSON.stringify(await suyo())).not.toMatch(/Motivo secreto|admin/i);
  });

  it('AC-3: la base rechaza cambiar lo que se cerró, corregir sin ser administrador y tocar una corrección; toda actualización sube la versión', async () => {
    const { uno } = await tresDias();
    await x.corrige(uno, -100_000);
    const antes = await x.foto();
    const ds = crearDs(x.e.base.urlApp, 1);
    await ds.initialize();
    const como = (rol: string) => ({ empresaId: x.e.ids.empresas.innovaccess, privadas: [x.norte], privadaId: x.norte, rol }) as Parameters<typeof conContexto>[1];
    const error = (rol: string, sql: string) => conContexto(ds, como(rol), (m) => m.query(sql, [uno])).then(() => null, (y: { driverError: { code: string } }) => y.driverError.code);
    try {
      const cambia = (s: string) => `UPDATE cierres_caja SET ${s} WHERE id = $1`;
      for (const s of [
        "contado_centavos = contado_centavos + 1", "contado_desglose = '{\"100000\": 3}'::jsonb || '{\"50\": 0}'", "resumen = '{}'", "fecha = fecha - 1", "observaciones = 'otra'", "retiro_recibe = 'otra'", 'cerrado_en = now()',
        'saldo_inicial_centavos = saldo_inicial_centavos + 5, esperado_centavos = esperado_centavos + 5, diferencia_centavos = diferencia_centavos - 5',
      ]) expect([s, await error('administrador', cambia(s))]).toEqual([s, '42501']);
      const corrige = "correccion_centavos = 0, correccion_desglose = NULL, saldo_a_continuar_centavos = saldo_calculado_centavos";
      expect(await error('supervisor', cambia(corrige))).toBe('42501');
      expect(await error('administrador', cambia('correccion_centavos = correccion_centavos - 100, saldo_a_continuar_centavos = saldo_a_continuar_centavos - 100'))).toBe('23514');
      expect(await error('administrador', "UPDATE cierres_correcciones SET motivo = 'otro' WHERE cierre_id = $1")).toBe('42501');
      expect(await error('administrador', 'DELETE FROM cierres_correcciones WHERE cierre_id = $1')).toBe('42501');
      const alta = `INSERT INTO cierres_correcciones (empresa_id, privada_id, cierre_id, monto_centavos, desglose, motivo, antes, idempotency_key, creado_por)
        SELECT empresa_id, privada_id, id, 100, '{"100": 1}', 'x', '{}', 'directa', cerrado_por FROM cierres_caja WHERE id = $1`;
      expect([await error('supervisor', alta), await error('cajero', alta)]).toEqual(['42501', '42501']);
      expect(await x.foto()).toEqual(antes);
      // Ni el dueño de la tabla cambia una corrección.
      await expect(x.db.query("UPDATE cierres_correcciones SET motivo = 'otro'")).rejects.toMatchObject({ code: '42501' });
      await x.db.query('UPDATE cierres_caja SET actualizado_en = now(), version = 99 WHERE id = $1', [uno]);
      expect((await x.dia(D1)).cierre.version).toBe(3);
    } finally {
      await ds.destroy();
    }
  });

  it('las piezas con signo suman lo que dicen (auxiliar de la prueba)', () => {
    expect(conSigno(-70_000)).toEqual([p(500, -1), p(200, -1)]);
  });
});
