import { Client } from 'pg';
import { escenarioHttp } from './arnes';

/**
 * Candado de TAG nuevo para titulares morosos (spec 026, R1 a R5). Hoy 2026-12-05, día de inicio 1, sin días para pagar, gracia 1.
 * F1: María tiene 10000001 pagado hasta nov (por pagar: dentro de su plazo) y 10000002 hasta sep (oct y nov vencidos).
 */
const V = '/api/v1';
const MES = 9000;
const PLASTICO = 20000;
const CUOTA = 25000;

describe('candado de TAG nuevo con adeudo vencido (spec 026)', () => {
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
  const cobrar = (u: string, borrador: object, total: number, llave: string) =>
    e.api(u).post(`${V}/tickets`, { metodo: 'efectivo', totalEsperadoCentavos: total, ...borrador }).set('Idempotency-Key', llave);
  /** Alta de un TAG para María con su primer mes, más los renglones que se pidan. */
  const alta = (numero: string, renglones: object[] = [], extra: object = {}) => ({
    titularId: maria(), alta: { tags: [{ numero }] }, renglones: [{ tagIndiceAlta: 0, esquema: 'mensual', meses: 1 }, ...renglones], extras: { nuevoTag: 1 }, ...extra,
  });
  const existe = async (numero: string) => (await db.query('SELECT 1 FROM tags WHERE numero = $1', [numero])).rowCount === 1;
  const pagado = (numero: string, mes: string) => db.query('UPDATE tags SET pagado_hasta = $2 WHERE id = $1', [tag(numero), `${mes}-01`]);
  const VENCIDO_10000002 = { tipo: 'tag', tagId: '', numero: '10000002', desde: '2026-10', hasta: '2026-11', meses: 2 };

  it('R1: moroso + alta sin las vencidas ⇒ 422 ADEUDO_VENCIDO en la vista previa y al cobrar (también para el supervisor y el administrador), sin dejar el TAG', async () => {
    const esperado = {
      codigo: 'ADEUDO_VENCIDO',
      mensaje: 'Tiene pagos vencidos: para dar de alta otro TAG, incluye en este cobro lo que debe (TAG 10000002 (2 meses, de oct 2026 a nov 2026)).',
      detalles: { adeudos: [{ ...VENCIDO_10000002, tagId: tag('10000002') }] },
    };
    for (const u of ['caja.norte', 'super.norte', 'admin.demo']) {
      const p = await previa(u, alta('10000801'));
      expect([u, p.status, p.body]).toEqual([u, 422, esperado]);
    }
    const r = await cobrar('caja.norte', alta('10000801'), PLASTICO + MES, 'c26-sin');
    expect([r.status, r.body]).toEqual([422, esperado]);
    // Pagar el TAG que está por pagar (10000001) no es pagar lo vencido.
    const otro = await previa('caja.norte', alta('10000801', [{ tagId: tag('10000001'), esquema: 'mensual', meses: 1 }]));
    expect([otro.status, otro.body.codigo]).toEqual([422, 'ADEUDO_VENCIDO']);
    expect(await existe('10000801')).toBe(false);
  });

  it('R1: moroso + alta + solo parte de lo vencido ⇒ 422', async () => {
    const parcial = alta('10000802', [{ tagId: tag('10000002'), esquema: 'mensual', meses: 1 }]);
    const p = await previa('caja.norte', parcial);
    expect([p.status, p.body.codigo, p.body.detalles]).toEqual([422, 'ADEUDO_VENCIDO', { adeudos: [{ ...VENCIDO_10000002, tagId: tag('10000002') }] }]);
    const r = await cobrar('caja.norte', parcial, PLASTICO + 2 * MES, 'c26-parcial');
    expect([r.status, r.body.codigo]).toEqual([422, 'ADEUDO_VENCIDO']);
    expect(await existe('10000802')).toBe(false);
  });

  it('R1: moroso + alta + todas las vencidas ⇒ 200 y el ticket; 10000001, por pagar, no se exige', async () => {
    const completo = alta('10000803', [{ tagId: tag('10000002'), esquema: 'mensual', meses: 2 }]);
    const total = PLASTICO + MES + 2 * MES;
    const p = await previa('caja.norte', completo);
    expect([p.status, p.body.totalCentavos]).toEqual([200, total]);
    const r = await cobrar('caja.norte', completo, total, 'c26-completo');
    expect([r.status, r.body.tagsCreados.map((t: { numero: string }) => t.numero)]).toEqual([201, ['10000803']]);
    expect((await db.query("SELECT to_char(pagado_hasta, 'YYYY-MM') AS p FROM tags WHERE id = $1", [tag('10000002')])).rows[0].p).toBe('2026-11');
  });

  it('R2: quien solo debe el periodo en curso dentro de su plazo (por pagar) da de alta el TAG sin pagarlo', async () => {
    // María quedó con 10000001 y 10000002 hasta nov (por pagar) y 10000803 hasta dic.
    const p = await previa('caja.norte', alta('10000804'));
    expect([p.status, p.body.totalCentavos]).toEqual([200, PLASTICO + MES]);
    expect((await cobrar('caja.norte', alta('10000804'), PLASTICO + MES, 'c26-por-pagar')).status).toBe(201);
  });

  it('un TAG suspendido o cancelado no cuenta como adeudo', async () => {
    await pagado('10000002', '2026-08');
    expect((await previa('caja.norte', alta('10000805'))).body.codigo).toBe('ADEUDO_VENCIDO');
    // Suspendido (spec 019): está fuera de cobro.
    await db.query("UPDATE tags SET suspendido_desde = '2026-12-01' WHERE id = $1", [tag('10000002')]);
    expect((await previa('caja.norte', alta('10000805'))).status).toBe(200);
    // Una suspensión que aún no empieza no lo saca de cobro.
    await db.query("UPDATE tags SET suspendido_desde = '2027-01-01' WHERE id = $1", [tag('10000002')]);
    expect((await previa('caja.norte', alta('10000805'))).body.codigo).toBe('ADEUDO_VENCIDO');
    // Cancelado.
    await db.query("UPDATE tags SET suspendido_desde = NULL, estado_admin = 'cancelado', motivo_estado = 'prueba' WHERE id = $1", [tag('10000002')]);
    const r = await cobrar('caja.norte', alta('10000805'), PLASTICO + MES, 'c26-cancelado');
    expect(r.status).toBe(201);
  });

  it('sin alta de TAG no aplica: se puede cobrar solo una parte de lo vencido', async () => {
    await db.query("UPDATE tags SET estado_admin = 'activo', motivo_estado = NULL WHERE id = $1", [tag('10000002')]);
    const r = await previa('caja.norte', { titularId: maria(), renglones: [{ tagId: tag('10000002'), esquema: 'mensual', meses: 1 }] });
    expect([r.status, r.body.totalCentavos]).toEqual([200, MES]);
  });

  it('el TAG que da de alta el mismo ticket no cuenta (plástico sin mes); y un TAG que nunca registró un pago tampoco (decisión del Chief)', async () => {
    await pagado('10000002', '2026-11');
    const plastico = { titularId: maria(), alta: { tags: [{ numero: '10000807' }] }, renglones: [], extras: { nuevoTag: 1 } };
    expect((await previa('caja.norte', plastico)).status).toBe(200);
    expect((await cobrar('caja.norte', plastico, PLASTICO, 'c26-plastico')).status).toBe(201);
    // 10000807 quedó sin pagos registrados (P nulo; desde la spec 027 nace suspendido): no bloquea otra alta sin pagarlo.
    expect((await db.query("SELECT pagado_hasta, to_char(suspendido_desde, 'YYYY-MM') AS s FROM tags WHERE numero = $1", ['10000807'])).rows[0]).toEqual({ pagado_hasta: null, s: '2026-12' });
    const otra = await previa('caja.norte', alta('10000808'));
    expect([otra.status, otra.body.totalCentavos]).toEqual([200, PLASTICO + MES]);
    expect((await cobrar('caja.norte', alta('10000808'), PLASTICO + MES, 'c26-sin-pagos')).status).toBe(201);
    // Pero si además debe meses con fecha, el candado sigue.
    await pagado('10000002', '2026-09');
    const vencida = await previa('caja.norte', alta('10000809'));
    expect([vencida.status, vencida.body.detalles]).toEqual([422, { adeudos: [{ ...VENCIDO_10000002, tagId: tag('10000002') }] }]);
    await pagado('10000002', '2026-11');
  });

  describe('R4: privada por casa', () => {
    beforeAll(async () => {
      const t = await e.api('admin.demo').post(`${V}/tarifas`, {
        mensualResidente: MES, mensualProveedor: 11500, mensualPersonalEspecial: 0, cicloEscolar: 20000, nuevoTag: PLASTICO, reposicion: 15000, portaTag: 3000, ivaBp: 1600, mensualUnidad: CUOTA,
      });
      expect(t.status).toBe(201);
      // Spec 027: con un suspendido (10000807, sin pagos) no se cambia al cobro por casa (HAY_TAGS_SUSPENDIDOS); se cancela primero.
      const plastico = (await db.query('SELECT id FROM tags WHERE numero = $1', ['10000807'])).rows[0].id;
      const bloqueado = await e.api('admin.demo').patch(`${V}/configuracion`, { modalidadCobro: 'por_unidad' });
      expect([bloqueado.body.codigo, bloqueado.body.detalles]).toEqual(['HAY_TAGS_SUSPENDIDOS', { tagsSuspendidos: 1, automaticos: 1 }]);
      expect(bloqueado.body.mensaje).toContain('cóbralos o cancélalos');
      expect((await e.api('super.norte').post(`${V}/tags/${plastico}/estado`, { accion: 'cancelar', motivo: 'Prueba 026' })).status).toBe(200);
      expect((await e.api('admin.demo').patch(`${V}/configuracion`, { modalidadCobro: 'por_unidad' })).status).toBe(200);
    });

    it('cuota de la casa vencida ⇒ 422 con la casa; pagándola en el mismo cobro ⇒ 200', async () => {
      // Casa UNO-A-101 (María) pagada hasta sep: oct y nov vencidos.
      await db.query("UPDATE unidades SET pagado_hasta = '2026-09-01' WHERE clave = 'UNO-A-101'");
      await db.query("UPDATE tags SET pagado_hasta = '2026-09-01' WHERE titular_id = $1", [maria()]);
      const unidad = (await db.query("SELECT id FROM unidades WHERE clave = 'UNO-A-101'")).rows[0].id;
      const plastico = { titularId: maria(), renglones: [], alta: { tags: [{ numero: '10000806' }] }, extras: { nuevoTag: 1 } };

      const sin = await previa('caja.norte', plastico);
      expect([sin.status, sin.body.codigo, sin.body.detalles]).toEqual([
        422, 'ADEUDO_VENCIDO', { adeudos: [{ tipo: 'casa', unidadId: unidad, clave: 'UNO-A-101', desde: '2026-10', hasta: '2026-11', meses: 2 }] },
      ]);
      expect(sin.body.mensaje).toContain('cuota de la casa UNO-A-101 (2 meses, de oct 2026 a nov 2026)');
      expect((await cobrar('caja.norte', plastico, PLASTICO, 'c26-casa-sin')).body.codigo).toBe('ADEUDO_VENCIDO');
      expect((await previa('caja.norte', { ...plastico, cuotaCasa: { meses: 1 } })).body.codigo).toBe('ADEUDO_VENCIDO');

      const con = { ...plastico, cuotaCasa: { meses: 2 } };
      const p = await previa('caja.norte', con);
      expect([p.status, p.body.totalCentavos]).toEqual([200, PLASTICO + 2 * CUOTA]);
      const r = await cobrar('caja.norte', con, PLASTICO + 2 * CUOTA, 'c26-casa-con');
      expect([r.status, r.body.casa?.pagadoHastaNuevo]).toEqual([201, '2026-11']);
    });
  });
});
