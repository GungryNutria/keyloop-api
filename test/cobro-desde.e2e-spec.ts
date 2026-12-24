import { Client } from 'pg';
import { escenarioHttp } from './arnes';

/**
 * `desde` obligatorio al crear el ticket en la caja (spec 036, T1). Hoy 2026-12-05, día de inicio 1, gracia 1.
 * F1: Ana (residente) 10000003 pagado hasta dic 2026 (propone 2027-01); María (residente) 10000001 hasta nov y 10000002 hasta sep;
 * Luis (escolar) 10000020. Cada caso usa un TAG propio para no depender del orden.
 * Contrato: sin `desde` en mensualidad, anualidad o cuota de la casa, 422 DESDE_REQUERIDO; si no es el mes que toca, 409 MESES_CAMBIARON
 * (ya con los candados tomados), nunca MES_YA_PAGADO; la misma llave devuelve el ticket ya creado; el ciclo no lo exige.
 */
const V = '/api/v1';
const MES = 9000;
const ANUAL = 12 * MES;
const CUOTA = 25000;

describe('desde obligatorio al cobrar (spec 036 T1)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  let n = 0;
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'caja.norte', 'caja2.norte']);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
  });
  afterAll(async () => {
    await db.end();
    await e.cerrar();
  });

  const tag = (numero: string) => e.ids.tags[`norte:${numero}`];
  const cobrar = (u: string, borrador: object, total: number, llave = `desde-${++n}`) =>
    e.api(u).post(`${V}/tickets`, { metodo: 'efectivo', totalEsperadoCentavos: total, ...borrador }).set('Idempotency-Key', llave);
  const previa = (borrador: object) => e.api('caja.norte').post(`${V}/cobro/vista-previa`, { metodo: 'efectivo', ...borrador });
  const tickets = async (titular: string): Promise<number> => (await db.query('SELECT count(*)::int AS n FROM tickets WHERE titular_id = $1', [titular])).rows[0].n;
  const folios = async (): Promise<number> => Number((await db.query("SELECT siguiente FROM series_folio WHERE serie = 'ticket' AND privada_id = $1", [e.ids.privadas.norte])).rows[0].siguiente);
  const pagado = async (numero: string): Promise<string | null> => (await db.query("SELECT to_char(pagado_hasta, 'YYYY-MM') AS p FROM tags WHERE numero = $1 AND privada_id = $2", [numero, e.ids.privadas.norte])).rows[0].p;
  const resumen = (r: { status: number; body: { codigo?: string } }) => [r.status, r.body.codigo];
  const sinErrorDeServidor = (rs: { status: number }[]) => expect(rs.map((r) => r.status).filter((s) => s >= 500)).toEqual([]);

  describe('sin desde', () => {
    it('mensualidad, anualidad y cuota de la casa: 422 DESDE_REQUERIDO con su mensaje, `campos` por renglón y ningún ticket ni folio', async () => {
      const ana = e.ids.titulares.ana;
      const antes = await folios();
      const mensual = await cobrar('caja.norte', { titularId: ana, renglones: [{ tagId: tag('10000003'), esquema: 'mensual', meses: 1 }] }, MES);
      expect([mensual.status, mensual.body.codigo, mensual.body.mensaje]).toEqual([422, 'DESDE_REQUERIDO', 'Recarga la página para cobrar.']);
      expect(mensual.body.campos).toEqual([{ campo: 'renglones.0.desde', codigo: 'requerido', mensaje: 'Falta el mes desde el que se cobra.' }]);
      const anual = await cobrar('caja.norte', { titularId: ana, renglones: [{ tagId: tag('10000003'), esquema: 'anual' }] }, ANUAL);
      expect(resumen(anual)).toEqual([422, 'DESDE_REQUERIDO']);
      const cuota = await cobrar('caja.norte', { titularId: ana, renglones: [], cuotaCasa: { meses: 1 } }, CUOTA);
      expect([cuota.status, cuota.body.codigo, cuota.body.campos[0].campo]).toEqual([422, 'DESDE_REQUERIDO', 'cuotaCasa.desde']);
      // Con dos renglones, el campo apunta al que falta (el índice es el de la petición).
      const dos = await cobrar('caja.norte', { titularId: e.ids.titulares.maria, renglones: [{ tagId: tag('10000001'), esquema: 'mensual', desde: '2026-12', meses: 1 }, { tagId: tag('10000002'), esquema: 'mensual', meses: 3 }] }, 4 * MES);
      expect([dos.status, dos.body.codigo, dos.body.campos.map((c: { campo: string }) => c.campo)]).toEqual([422, 'DESDE_REQUERIDO', ['renglones.1.desde']]);
      expect([await tickets(ana), await tickets(e.ids.titulares.maria), await folios()]).toEqual([0, 0, antes]);
    });

    it('la vista previa sigue sin exigirlo (por omisión, el mes que toca)', async () => {
      const r = await previa({ titularId: e.ids.titulares.ana, renglones: [{ tagId: tag('10000003'), esquema: 'mensual', meses: 1 }] });
      expect([r.status, r.body.renglones[0].desdeMes, r.body.totalCentavos]).toEqual([200, '2027-01', MES]);
    });
  });

  describe('mensualidad', () => {
    const borrador = (desde: string) => ({ titularId: e.ids.titulares.ana, renglones: [{ tagId: tag('10000003'), esquema: 'mensual', desde, meses: 1 }] });

    it('dos cajas con la misma pantalla a la vez: un solo ticket y un 409 MESES_CAMBIARON (sin 500)', async () => {
      const antes = await folios();
      const rs = await Promise.all([cobrar('caja.norte', borrador('2027-01'), MES), cobrar('caja2.norte', borrador('2027-01'), MES)]);
      sinErrorDeServidor(rs);
      expect(rs.map((r) => r.status).sort()).toEqual([201, 409]);
      const perdedora = rs.find((r) => r.status === 409) as (typeof rs)[number];
      expect([perdedora.body.codigo, perdedora.body.detalles]).toEqual(['MESES_CAMBIARON', { tagId: tag('10000003'), esperado: '2027-02', recibido: '2027-01' }]);
      expect([await tickets(e.ids.titulares.ana), await pagado('10000003'), await folios()]).toEqual([1, '2027-01', antes + 1]);
    });

    it('en secuencia: la caja con la pantalla vieja recibe 409 MESES_CAMBIARON (no MES_YA_PAGADO) y no cobra los meses siguientes', async () => {
      const antes = await folios();
      const r = await cobrar('caja2.norte', borrador('2027-01'), MES);
      expect([r.status, r.body.codigo]).toEqual([409, 'MESES_CAMBIARON']);
      expect(r.body.mensaje).toBe('Los meses por cobrar cambiaron. Este cobro no se hizo.');
      expect([await tickets(e.ids.titulares.ana), await pagado('10000003'), await folios()]).toEqual([1, '2027-01', antes]);
    });

    it('un desde adelantado (hueco) también es MESES_CAMBIARON, y con el mes que toca sí cobra', async () => {
      const hueco = await cobrar('caja.norte', borrador('2027-05'), MES);
      expect([hueco.status, hueco.body.codigo, hueco.body.detalles.esperado]).toEqual([409, 'MESES_CAMBIARON', '2027-02']);
      const bien = await cobrar('caja.norte', borrador('2027-02'), MES);
      expect([bien.status, bien.body.renglones[0].desdeMes, await pagado('10000003')]).toEqual([201, '2027-02', '2027-02']);
    });

    it('el reintento con la misma llave tras un corte de red devuelve el ticket ya creado, no un 409 (también si llega mientras el original aún cobra)', async () => {
      const b = { titularId: e.ids.titulares.jardines, renglones: [{ tagId: tag('10000010'), esquema: 'mensual', desde: '2026-12', meses: 1 }] };
      const total = 11500;
      const primero = await cobrar('caja.norte', b, total, 'reintento-1');
      const otra = await cobrar('caja.norte', b, total, 'reintento-1');
      expect([primero.status, otra.status, otra.body.id, otra.body.folio]).toEqual([201, 201, primero.body.id, primero.body.folio]);

      // Misma llave a la vez, con los meses por cambiar: la perdedora espera el candado del TAG, relee y devuelve el ticket ganador.
      const c = { titularId: e.ids.titulares.jardines, renglones: [{ tagId: tag('10000010'), esquema: 'mensual', desde: '2027-01', meses: 1 }] };
      const antes = await tickets(e.ids.titulares.jardines);
      const rs = await Promise.all([cobrar('caja.norte', c, total, 'reintento-2'), cobrar('caja.norte', c, total, 'reintento-2')]);
      sinErrorDeServidor(rs);
      expect(rs.map((r) => r.status)).toEqual([201, 201]);
      expect(rs[0].body.id).toBe(rs[1].body.id);
      expect([await tickets(e.ids.titulares.jardines), await pagado('10000010')]).toEqual([antes + 1, '2027-01']);
    });

    it('una web vieja que reintenta la misma llave sin `desde` (su ticket sí se creó) recibe ese ticket, no 422 DESDE_REQUERIDO', async () => {
      const conDesde = { titularId: e.ids.titulares.jardines, renglones: [{ tagId: tag('10000010'), esquema: 'mensual', desde: '2027-02', meses: 1 }] };
      const primero = await cobrar('caja.norte', conDesde, 11500, 'web-vieja');
      const sinDesde = await cobrar('caja.norte', { ...conDesde, renglones: [{ tagId: tag('10000010'), esquema: 'mensual', meses: 1 }] }, 11500, 'web-vieja');
      expect([primero.status, sinDesde.status, sinDesde.body.id]).toEqual([201, 201, primero.body.id]);
      // Con otra llave sigue siendo obligatorio.
      expect(resumen(await cobrar('caja.norte', { ...conDesde, renglones: [{ tagId: tag('10000010'), esquema: 'mensual', meses: 1 }] }, 11500, 'web-vieja-2'))).toEqual([422, 'DESDE_REQUERIDO']);
    });

    it('MES_YA_PAGADO ya no sale de la caja por `desde` (ni con un mes anterior ni con uno ya pagado)', async () => {
      for (const desde of ['2020-01', '2026-12', '2027-02']) {
        const r = await cobrar('caja.norte', borrador(desde), MES);
        expect([desde, r.status, r.body.codigo]).toEqual([desde, 409, 'MESES_CAMBIARON']);
      }
    });

    it('un TAG que no se puede cobrar conserva el código del núcleo (el candado de `desde` no lo enmascara)', async () => {
      const r = await cobrar('caja.norte', { titularId: e.ids.titulares.visita, renglones: [{ tagId: tag('10000040'), esquema: 'mensual', desde: '2020-01', meses: 1 }] }, MES);
      expect(resumen(r)).toEqual([422, 'TAG_SIN_COBRO']);
    });
  });

  describe('anualidad', () => {
    const anual = (tagNumero: string, titular: string, desde: string, extra: object[] = []) => ({ titularId: titular, renglones: [...extra, { tagId: tag(tagNumero), esquema: 'anual', desde }] });

    it('dos cajas a la vez: un solo ticket y un 409; no se cobra un segundo año', async () => {
      const maria = e.ids.titulares.maria;
      const rs = await Promise.all([cobrar('caja.norte', anual('10000001', maria, '2026-12'), ANUAL), cobrar('caja2.norte', anual('10000001', maria, '2026-12'), ANUAL)]);
      sinErrorDeServidor(rs);
      expect(rs.map((r) => r.status).sort()).toEqual([201, 409]);
      const perdedora = rs.find((r) => r.status === 409) as (typeof rs)[number];
      expect([perdedora.body.codigo, perdedora.body.detalles]).toEqual(['MESES_CAMBIARON', { tagId: tag('10000001'), esperado: '2027-12', recibido: '2026-12' }]);
      expect([await tickets(maria), await pagado('10000001')]).toEqual([1, '2027-11']);
    });

    it('en secuencia: la pantalla vieja recibe 409 MESES_CAMBIARON y el TAG sigue pagado hasta 2027-11 (antes la API ignoraba `desde` y cobraba otro año)', async () => {
      const r = await cobrar('caja2.norte', anual('10000001', e.ids.titulares.maria, '2026-12'), ANUAL);
      expect([r.status, r.body.codigo, await pagado('10000001'), await tickets(e.ids.titulares.maria)]).toEqual([409, 'MESES_CAMBIARON', '2027-11', 1]);
    });

    it('se compara, no se congela: con meses vencidos la anualidad exige sus mensualidades (ADEUDO_PENDIENTE) y su `desde` es donde empieza el año', async () => {
      // 10000002 sigue en sep: oct y nov vencidos; el año arranca en dic (periodo en curso).
      const maria = e.ids.titulares.maria;
      const sinVencidas = await cobrar('caja.norte', anual('10000002', maria, '2026-12'), ANUAL);
      expect([sinVencidas.status, sinVencidas.body.codigo]).toEqual([422, 'ADEUDO_PENDIENTE']); // congelar `desde` la dejaría pasar
      const vencidas = { esquema: 'mensual', tagId: tag('10000002'), desde: '2026-10', meses: 2 };
      const mal = await cobrar('caja.norte', anual('10000002', maria, '2026-10', [vencidas]), 2 * MES + ANUAL);
      expect([mal.status, mal.body.codigo, mal.body.detalles.esperado]).toEqual([409, 'MESES_CAMBIARON', '2026-12']);
      const ok = await cobrar('caja.norte', anual('10000002', maria, '2026-12', [vencidas]), 2 * MES + ANUAL);
      expect([ok.status, ok.body.renglones.map((r: { tipo: string; desdeMes: string }) => [r.tipo, r.desdeMes]), await pagado('10000002')]).toEqual([201, [['mensual', '2026-10'], ['anual', '2026-12']], '2027-11']);
    });
  });

  describe('ciclo escolar y TAG nuevo', () => {
    it('el ciclo no exige `desde`: sin él cobra; la segunda caja con la pantalla vieja la frena VIGENCIA_INVALIDA (un solo ticket)', async () => {
      const luis = e.ids.titulares.luis;
      const b = { titularId: luis, renglones: [{ tagId: tag('10000020'), esquema: 'ciclo', vigenteHasta: '2028-07-31' }] };
      const rs = await Promise.all([cobrar('caja.norte', b, 20000), cobrar('caja2.norte', b, 20000)]);
      sinErrorDeServidor(rs);
      expect(rs.map((r) => r.status).sort()).toEqual([201, 422]);
      expect(rs.find((r) => r.status === 422)?.body.codigo).toBe('VIGENCIA_INVALIDA');
      const otra = await cobrar('caja.norte', b, 20000);
      expect(resumen(otra)).toEqual([422, 'VIGENCIA_INVALIDA']);
      expect(await tickets(luis)).toBe(1);
    });

    it('TAG nuevo del alta: `desde` opcional (por omisión, el periodo en curso); si viene, se compara con él', async () => {
      const altaProveedor = (numero: string, renglon: object) => ({
        titularId: e.ids.titulares.jardines, alta: { tags: [{ numero }] }, extras: { nuevoTag: 1 }, renglones: [{ tagIndiceAlta: 0, esquema: 'mensual', meses: 1, ...renglon }],
      });
      // El proveedor cobra 11500 por mes + 20000 del plástico (lo que devuelva la vista previa manda).
      const total = (await previa(altaProveedor('10000830', {}))).body.totalCentavos;
      const mal = await cobrar('caja.norte', altaProveedor('10000830', { desde: '2027-03' }), total);
      expect([mal.status, mal.body.codigo, mal.body.detalles]).toEqual([409, 'MESES_CAMBIARON', { tagIndiceAlta: 0, esperado: '2026-12', recibido: '2027-03' }]);
      expect((await db.query("SELECT 1 FROM tags WHERE numero = '10000830'")).rowCount).toBe(0); // el alta se revirtió
      const sin = await cobrar('caja.norte', altaProveedor('10000830', {}), total);
      expect([sin.status, sin.body.renglones.find((r: { tipo: string }) => r.tipo === 'mensual').desdeMes]).toEqual([201, '2026-12']);
      const con = await cobrar('caja.norte', altaProveedor('10000831', { desde: '2026-12' }), total);
      expect(resumen(con)).toEqual([201, undefined]);
    });
  });
});

describe('desde obligatorio en la cuota de la casa (spec 036 T1)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  let n = 0;
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'caja.norte', 'caja2.norte']);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
    // Casa UNO-B-204 (Ana y José) pagada hasta ago 2026, como en cobro-por-casa.
    await db.query("UPDATE tags SET pagado_hasta = '2026-08-01' WHERE id = ANY ($1)", [[e.ids.tags['norte:10000003'], e.ids.tags['norte:10000004']]]);
    const t = await e.api('admin.demo').post(`${V}/tarifas`, {
      mensualResidente: 9000, mensualProveedor: 11500, mensualPersonalEspecial: 0, cicloEscolar: 20000, nuevoTag: 20000, reposicion: 15000, portaTag: 3000, ivaBp: 1600, mensualUnidad: CUOTA,
    });
    expect(t.status).toBe(201);
    expect((await e.api('admin.demo').patch(`${V}/configuracion`, { modalidadCobro: 'por_unidad' })).status).toBe(200);
  });
  afterAll(async () => {
    await db.end();
    await e.cerrar();
  });

  const cobrar = (u: string, titular: string, desde: string | undefined, llave = `casa-${++n}`) =>
    e.api(u).post(`${V}/tickets`, { metodo: 'efectivo', totalEsperadoCentavos: CUOTA, titularId: titular, renglones: [], cuotaCasa: { meses: 1, ...(desde ? { desde } : {}) } }).set('Idempotency-Key', llave);
  const casa = async (): Promise<string | null> => (await db.query("SELECT to_char(pagado_hasta, 'YYYY-MM') AS p FROM unidades WHERE clave = 'UNO-B-204'")).rows[0].p;
  const tickets = async (): Promise<number> => (await db.query('SELECT count(*)::int AS n FROM tickets t JOIN ticket_renglones r ON r.ticket_id = t.id WHERE r.tipo = \'cuota_unidad\'')).rows[0].n;

  it('dos cajas a la vez (Ana y José, misma casa): un solo ticket y un 409; la casa avanza un mes', async () => {
    expect(await casa()).toBe('2026-08');
    const rs = await Promise.all([cobrar('caja.norte', e.ids.titulares.ana, '2026-09'), cobrar('caja2.norte', e.ids.titulares.jose, '2026-09')]);
    expect(rs.map((r) => r.status).filter((s) => s >= 500)).toEqual([]);
    expect(rs.map((r) => r.status).sort()).toEqual([201, 409]);
    const perdedora = rs.find((r) => r.status === 409) as (typeof rs)[number];
    expect([perdedora.body.codigo, perdedora.body.detalles]).toEqual(['MESES_CAMBIARON', { unidadId: expect.any(String), esperado: '2026-10', recibido: '2026-09' }]);
    expect([await casa(), await tickets()]).toEqual(['2026-09', 1]);
  });

  it('en secuencia: la pantalla vieja recibe 409 y la casa no avanza; sin `desde`, 422 DESDE_REQUERIDO', async () => {
    const vieja = await cobrar('caja2.norte', e.ids.titulares.jose, '2026-09');
    expect([vieja.status, vieja.body.codigo]).toEqual([409, 'MESES_CAMBIARON']);
    const sin = await cobrar('caja2.norte', e.ids.titulares.jose, undefined);
    expect([sin.status, sin.body.codigo]).toEqual([422, 'DESDE_REQUERIDO']);
    expect([await casa(), await tickets()]).toEqual(['2026-09', 1]);
    const bien = await cobrar('caja2.norte', e.ids.titulares.jose, '2026-10');
    expect([bien.status, await casa()]).toEqual([201, '2026-10']);
  });

  it('la misma llave devuelve el ticket de la cuota ya creada', async () => {
    const a = await cobrar('caja.norte', e.ids.titulares.ana, '2026-11', 'casa-llave');
    const b = await cobrar('caja.norte', e.ids.titulares.ana, '2026-11', 'casa-llave');
    expect([a.status, b.status, b.body.id]).toEqual([201, 201, a.body.id]);
    expect(await casa()).toBe('2026-11');
  });
});
