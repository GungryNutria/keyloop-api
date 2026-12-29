import { Client } from 'pg';
import { escenarioHttp, conDesde } from './arnes';

/** Spec 024: Configuración → Promos (mes de regalo por privada), su bitácora, sus fechas y su efecto en la caja y la proyección. */
describe('promos: mes de regalo (spec 024)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  const V = '/api/v1';
  const admin = () => e.api('admin.demo');
  const guardar = (cuerpo: object) => admin().put(`${V}/promos/mes_regalo`, cuerpo);
  const anualidad = () => ({ titularId: e.ids.titulares.ana, renglones: [{ tagId: e.ids.tags['norte:10000003'], esquema: 'anual' }] });
  const totalAnual = async () => (await e.api('caja.norte').post(`${V}/cobro/vista-previa`, { ...anualidad(), metodo: 'efectivo' })).body.totalCentavos;
  const bitacora = async () => (await admin().get(`${V}/bitacora?entidad=promo`)).body.items as { accion: string; usuarioId: string; antes: object; despues: object }[];

  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte']);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
  });
  afterAll(async () => {
    await db.end();
    await e.cerrar();
  });

  it('(d) sin fila la promo sale apagada; GET trae hoy de la zona de la privada', async () => {
    const r = await admin().get(`${V}/promos`);
    // Spec 033: la promo del porta TAG va después de mes_regalo (la web anterior busca por tipo) y trae el conteo del mes.
    expect([r.status, r.body]).toEqual([200, {
      hoy: '2026-12-05',
      promos: [
        { tipo: 'mes_regalo', activa: false, inicio: null, fin: null, metodos: ['efectivo', 'transferencia'], aplicaHoy: false },
        { tipo: 'porta_tag_gratis', activa: false, inicio: null, fin: null, metodos: ['efectivo', 'tarjeta', 'transferencia'], aplicaHoy: false, regaladosMes: 0 },
      ],
    }]);
    expect(await totalAnual()).toBe(108000);
  });

  it('(i) solo el administrador la ve y la cambia (Q3: como los precios)', async () => {
    for (const u of ['super.norte', 'caja.norte']) {
      const ver = await e.api(u).get(`${V}/promos`);
      const cambiar = await e.api(u).put(`${V}/promos/mes_regalo`, { activa: true });
      expect([u, ver.status, cambiar.status, cambiar.body.codigo]).toEqual([u, 403, 403, 'SIN_PERMISO']);
    }
    expect((await admin().get(`${V}/promos`)).body.promos[0].activa).toBe(false);
  });

  it('activar deja promo/activar en la bitácora y la caja cobra 11; sin cambios no escribe otra entrada', async () => {
    const r = await guardar({ activa: true });
    expect([r.status, r.body]).toEqual([200, { tipo: 'mes_regalo', activa: true, inicio: null, fin: null, metodos: ['efectivo', 'transferencia'], aplicaHoy: true }]);
    expect(await totalAnual()).toBe(99000);
    const [ultima] = await bitacora();
    expect(ultima).toMatchObject({
      accion: 'activar', usuarioId: e.ids.usuarios['admin.demo'],
      antes: { tipo: 'mes_regalo', activa: false, inicio: null, fin: null, metodos: ['efectivo', 'transferencia'] },
      despues: { tipo: 'mes_regalo', activa: true, inicio: null, fin: null, metodos: ['efectivo', 'transferencia'] },
    });
    expect((await guardar({ activa: true })).status).toBe(200);
    expect(await bitacora()).toHaveLength(1);
  });

  it('(e) fechas: los dos bordes cuentan; fuera de ellas no aplica aunque el switch siga encendido (Q8); actualizado_en se mueve', async () => {
    const fecha = async () => (await db.query("SELECT actualizado_en FROM promos WHERE privada_id = $1 AND tipo = 'mes_regalo'", [e.ids.privadas.norte])).rows[0].actualizado_en as Date;
    const antes = await fecha();
    // Inicio futuro: todavía no aplica.
    expect((await guardar({ activa: true, inicio: '2026-12-06' })).body).toMatchObject({ activa: true, inicio: '2026-12-06', fin: null, aplicaHoy: false });
    expect(await totalAnual()).toBe(108000);
    expect((await fecha()).getTime()).toBeGreaterThan(antes.getTime());
    // Hoy es el inicio y el fin: aplica.
    expect((await guardar({ activa: true, inicio: '2026-12-05', fin: '2026-12-05' })).body.aplicaHoy).toBe(true);
    expect(await totalAnual()).toBe(99000);
    // Fin vencido: el switch sigue encendido, no aplica.
    const vencida = await guardar({ activa: true, inicio: null, fin: '2026-12-04' });
    expect(vencida.body).toMatchObject({ activa: true, fin: '2026-12-04', aplicaHoy: false });
    expect((await admin().get(`${V}/promos`)).body.promos[0]).toMatchObject({ activa: true, fin: '2026-12-04', aplicaHoy: false });
    expect(await totalAnual()).toBe(108000);
    expect((await bitacora())[0]).toMatchObject({ accion: 'editar', antes: { activa: true, inicio: '2026-12-05', fin: '2026-12-05' }, despues: { activa: true, inicio: null, fin: '2026-12-04' } });
  });

  it('validación: fechas reales, fin no anterior al inicio y activa obligatoria (400 sin escribir)', async () => {
    const n = (await bitacora()).length;
    const finAntes = await guardar({ activa: true, inicio: '2027-01-02', fin: '2027-01-01' });
    expect([finAntes.status, finAntes.body.campos[0].campo]).toEqual([400, 'fin']);
    expect((await guardar({ activa: true, inicio: '2027-02-30' })).status).toBe(400);
    expect((await guardar({ activa: true, fin: '2027-1-1' })).status).toBe(400);
    expect((await guardar({ inicio: '2027-01-01' })).status).toBe(400);
    expect((await guardar({ activa: 'si' })).status).toBe(400);
    expect(await bitacora()).toHaveLength(n);
  });

  it('(f) si la promo cambia entre la vista previa y el ticket: 409 TOTAL_CAMBIO con la vista previa nueva y sin ticket', async () => {
    expect((await guardar({ activa: true })).body.aplicaHoy).toBe(true);
    expect(await totalAnual()).toBe(99000);
    expect((await guardar({ activa: false })).status).toBe(200);
    expect((await bitacora())[0]).toMatchObject({ accion: 'desactivar', despues: { activa: false } });
    const r = await e.api('caja.norte').post(`${V}/tickets`, await conDesde(e.api('caja.norte'), { ...anualidad(), metodo: 'efectivo', totalEsperadoCentavos: 99000 })).set('Idempotency-Key', 'promo-f');
    expect([r.status, r.body.codigo, r.body.detalles.vistaPrevia.totalCentavos]).toEqual([409, 'TOTAL_CAMBIO', 108000]);
    expect(Number((await db.query("SELECT count(*) AS n FROM tickets WHERE idempotency_key = 'promo-f'")).rows[0].n)).toBe(0);
  });

  it('(g) la proyección vale la anualidad en 11 con la promo vigente a la fecha de la corrida y en 12 sin ella (Q5)', async () => {
    const amc = async () => {
      const r = await admin().post(`${V}/proyecciones`, {});
      expect(r.status).toBe(201);
      return (await db.query('SELECT DISTINCT parametros->>\'anualidadMesesCobrados\' AS amc FROM proyecciones_historial WHERE corrida_id = $1', [r.body.corridaId])).rows.map((x) => x.amc);
    };
    expect(await amc()).toEqual(['12']);
    await guardar({ activa: true });
    expect(await amc()).toEqual(['11']);
    await guardar({ activa: true, fin: '2026-12-04' });
    expect(await amc()).toEqual(['12']);
    await guardar({ activa: false });
  });

  it('es por privada: Demo Sur no la tiene aunque Demo Norte la encienda', async () => {
    await guardar({ activa: true });
    expect((await admin().put(`${V}/sesion/privada`, { privadaId: e.ids.privadas.sur })).status).toBe(200);
    try {
      expect((await admin().get(`${V}/promos`)).body.promos[0]).toMatchObject({ activa: false, aplicaHoy: false });
    } finally {
      await admin().put(`${V}/sesion/privada`, { privadaId: e.ids.privadas.norte });
    }
    expect((await admin().get(`${V}/promos`)).body.promos[0].activa).toBe(true);
  });
});
