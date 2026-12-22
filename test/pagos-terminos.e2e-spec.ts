import type { INestApplication } from '@nestjs/common';
import { Client } from 'pg';
import { CONTRASENA_F1R, CUERPO_PAGAR, appResidente, clienteResidenteWeb, cookieResidente, entrar, escenarioResidente } from './arnes';
import { openpayFalso } from './openpay-falso';
import { TERMINOS_PAGO_VIGENTES } from '../src/core/terminos-pago';
import { CELULARES_F1R } from '../src/db/semillas-f1r';

const R = '/api/v1/residente';
const IP = '198.51.100.41';

/**
 * Spec 020 F2, T-2b: `InicioDto.privada.pagosEnLinea`, la vista previa del Pagar (`GET /residente/pagos/a-pagar`) con la misma cuenta que
 * el `POST`, y la evidencia append-only de la aceptación de los términos y la política de reembolsos (`pagos_terminos_aceptaciones`,
 * 409 `TERMINOS_DESACTUALIZADOS`). Datos de F1 y F1-R (María debe 10000001 y 10000002); hoy = 2026-12-05. Las pruebas van en orden.
 */
describe('pago en línea: vista previa y términos (spec 020 F2, T-2b)', () => {
  const falso = openpayFalso();
  let e: Awaited<ReturnType<typeof escenarioResidente>>;
  let app: Client;
  let maria: string;
  let cuentaMaria: string;
  const norte = () => e.ids.privadas.norte;
  const tag = (n: string) => e.ids.tags[`norte:${n}`];

  const entrarWeb = async (a: INestApplication, ip = IP) => {
    const r = await clienteResidenteWeb(a, undefined, ip).post(`${R}/sesion`, { celular: CELULARES_F1R.maria, contrasena: CONTRASENA_F1R });
    expect(r.status).toBe(200);
    return cookieResidente(r) as string;
  };
  const pagar = (llave: string, cuerpo: object = CUERPO_PAGAR) => clienteResidenteWeb(e.app, maria, IP).post(`${R}/pagos`, cuerpo).set('Idempotency-Key', llave);
  const aPagar = () => e.web(maria, IP).get(`${R}/pagos/a-pagar`);
  const evidencias = async () => (await e.admin.query('SELECT pago_id, cuenta_id, version, texto_sha256, ip, aceptado_en FROM pagos_terminos_aceptaciones ORDER BY aceptado_en')).rows;
  const cerrarAbiertos = () => e.admin.query("UPDATE pagos_en_linea SET estado = 'rechazado', actualizado_en = now() WHERE titular_id = $1 AND estado IN ('creando', 'pendiente')", [e.ids.titulares.maria]);
  /** Fija el pagado hasta de un TAG de María (como superusuario; `actualizado_en` a mano) y devuelve cómo restaurarlo. */
  const pagadoHasta = async (n: string, mes: string) => {
    const [{ antes }] = (await e.admin.query('SELECT pagado_hasta::text AS antes FROM tags WHERE id = $1', [tag(n)])).rows;
    await e.admin.query('UPDATE tags SET pagado_hasta = $2, actualizado_en = now() WHERE id = $1', [tag(n), mes]);
    return () => e.admin.query('UPDATE tags SET pagado_hasta = $2, actualizado_en = now() WHERE id = $1', [tag(n), antes]);
  };
  /** Corre `sql` como `keyloop_app` con ese rol de contexto y siempre revierte; devuelve el número de filas o el código del error. */
  const comoApp = async (rol: string, sql: string, params: unknown[] = [], titularId = '') => {
    await app.query('BEGIN');
    try {
      await app.query(
        "SELECT set_config('app.empresa_id', $1, true), set_config('app.privadas', $2, true), set_config('app.privada_id', $3, true), set_config('app.rol', $4, true), set_config('app.titular_id', $5, true)",
        [e.ids.empresas.innovaccess, `{${norte()}}`, norte(), rol, titularId],
      );
      return (await app.query(sql, params)).rowCount;
    } catch (x) {
      return (x as { code?: string }).code;
    } finally {
      await app.query('ROLLBACK');
    }
  };

  beforeAll(async () => {
    e = await escenarioResidente({ pasarela: falso.pasarela });
    await e.admin.query('UPDATE privadas SET pagos_en_linea_activo = true WHERE id = $1', [norte()]);
    app = new Client({ connectionString: e.base.urlApp });
    await app.connect();
    maria = await entrarWeb(e.app);
    cuentaMaria = (await e.admin.query('SELECT id FROM cuentas_residente WHERE celular = $1', [CELULARES_F1R.maria])).rows[0].id;
  });
  afterAll(async () => {
    await app?.end();
    await e?.cerrar();
  });

  it('InicioDto.privada.pagosEnLinea: verdadero con el modo encendido y la privada activa; falso con la privada apagada o el modo apagado', async () => {
    expect((await e.web(maria, IP).get(`${R}/inicio`)).body.privada).toEqual({ nombre: expect.any(String), tieneLogo: expect.any(Boolean), pagosEnLinea: true });
    await e.admin.query('UPDATE privadas SET pagos_en_linea_activo = false WHERE id = $1', [norte()]);
    try {
      expect((await e.web(maria, IP).get(`${R}/inicio`)).body.privada.pagosEnLinea).toBe(false);
    } finally {
      await e.admin.query('UPDATE privadas SET pagos_en_linea_activo = true WHERE id = $1', [norte()]);
    }
    // Sin PAGOS_EN_LINEA_MODO (producción hoy): falso aunque la privada esté activa.
    const apagada = await appResidente(e.base.urlApp);
    try {
      const cookie = await entrarWeb(apagada.app, '203.0.113.81');
      const r = await clienteResidenteWeb(apagada.app, cookie, IP).get(`${R}/inicio`);
      expect([r.status, r.body.privada.pagosEnLinea]).toEqual([200, false]);
      expect((await clienteResidenteWeb(apagada.app, cookie, IP).get(`${R}/pagos/a-pagar`)).body.codigo).toBe('PAGO_EN_LINEA_NO_DISPONIBLE');
    } finally {
      await apagada.app.close();
    }
  });

  it('vista previa = POST (discriminante): con un TAG que debe y otro por vencer, el mismo total (que no es el del adeudo) y los mismos renglones congelados', async () => {
    // 10000001 al corriente hasta 2026-12: entra por lo que vence (2027-01), que `GET /residente/adeudo` no trae.
    const restaurar = await pagadoHasta('10000001', '2026-12-01');
    try {
      const adeudo = (await e.web(maria, IP).get(`${R}/adeudo`)).body;
      const previa = await aPagar();
      expect(previa.status).toBe(200);
      const r = await pagar('vp-1');
      expect(r.status).toBe(201);
      const [fila] = (await e.admin.query('SELECT total_centavos::int AS total, borrador, to_char(periodo, \'YYYY-MM\') AS periodo FROM pagos_en_linea WHERE id = $1', [r.body.id])).rows;
      // Lo mismo en los tres: la vista previa, la respuesta del POST y lo congelado; y no es el adeudo (si el POST cobrara solo el adeudo, difiere).
      expect([previa.body.totalCentavos, r.body.totalCentavos, fila.total]).toEqual([36000, 36000, 36000]);
      expect(adeudo.totalCentavos).toBe(27000);
      expect(previa.body.periodo).toBe(fila.periodo);
      expect(previa.body.renglones.map((x: { tagId: string; desdeMes: string; meses: number }) => [x.tagId, x.desdeMes, x.meses]).sort())
        .toEqual(fila.borrador.renglones.map((x: { tagId: string; desde: string; meses: number }) => [x.tagId, x.desde, x.meses]).sort());
      expect(previa.body).toMatchObject({ variante: 'debe', periodo: '2027-01', subtotalCentavos: expect.any(Number), ivaCentavos: expect.any(Number) });
      expect(previa.body.renglones).toEqual(expect.arrayContaining([
        expect.objectContaining({ tipo: 'mensual', tagId: tag('10000001'), numero: '10000001', unidad: null, desdeMes: '2027-01', hastaMes: '2027-01', meses: 1, importeCentavos: 9000, situacion: 'por_vencer', fechaLimite: expect.stringMatching(/^2027-01-\d{2}$/) }),
        expect.objectContaining({ tipo: 'mensual', tagId: tag('10000002'), numero: '10000002', desdeMes: '2026-10', hastaMes: '2026-12', meses: 3, importeCentavos: 27000, situacion: 'debe', estadoCobranza: 'SUSPENDER', fechaLimite: null }),
      ]));
      expect(previa.body.renglones.reduce((n: number, x: { importeCentavos: number }) => n + x.importeCentavos, 0)).toBe(previa.body.subtotalCentavos);
    } finally {
      await cerrarAbiertos();
      await restaurar();
    }
  });

  it('vista previa y POST dan los mismos errores antes de crear: TOPE_EXCEDIDO (por pago) y NADA_QUE_PAGAR, sin fila ni cargo', async () => {
    const cargos = falso.cargos.length;
    const pagos = (await e.admin.query('SELECT count(*)::int AS n FROM pagos_en_linea')).rows[0].n;
    const r1 = await pagadoHasta('10000002', '2020-01-01');
    try {
      expect([(await aPagar()).body.codigo, (await pagar('tope-1')).body.codigo]).toEqual(['TOPE_EXCEDIDO', 'TOPE_EXCEDIDO']);
    } finally {
      await r1();
    }
    const r2 = await pagadoHasta('10000001', '2027-06-01');
    const r3 = await pagadoHasta('10000002', '2027-06-01');
    try {
      const previa = await aPagar();
      expect([previa.status, previa.body.codigo]).toEqual([422, 'NADA_QUE_PAGAR']);
      expect((await pagar('nada-1')).body.codigo).toBe('NADA_QUE_PAGAR');
    } finally {
      await r3();
      await r2();
    }
    expect([falso.cargos.length, (await e.admin.query('SELECT count(*)::int AS n FROM pagos_en_linea')).rows[0].n]).toEqual([cargos, pagos]);
  });

  it('409 TERMINOS_DESACTUALIZADOS con otra versión (y 400 sin términos): sin pago, sin evidencia y sin cargo', async () => {
    const cargos = falso.cargos.length;
    const antes = await evidencias();
    const r = await pagar('t-vieja', { terminos: { version: '2026-01-01' } });
    expect([r.status, r.body.codigo]).toEqual([409, 'TERMINOS_DESACTUALIZADOS']);
    const sin = await pagar('t-sin', {});
    expect([sin.status, sin.body.codigo, sin.body.campos?.[0]?.campo]).toEqual([400, 'VALIDACION', 'terminos']);
    expect((await e.admin.query("SELECT count(*)::int AS n FROM pagos_en_linea WHERE llave IN ('t-vieja', 't-sin')")).rows[0].n).toBe(0);
    expect([await evidencias(), falso.cargos.length]).toEqual([antes, cargos]);
  });

  it('la evidencia: 1 fila por pago con la cuenta, el pago, la versión y el hash de la constante, la IP y la fecha; repetir la llave no agrega otra', async () => {
    const antes = (await evidencias()).length;
    const inicio = Date.now();
    const r = await pagar('ev-1');
    expect(r.status).toBe(201);
    expect(await pagar('ev-1').then((x) => x.body.id)).toBe(r.body.id);
    const nuevas = (await evidencias()).slice(antes);
    expect(nuevas).toEqual([{ pago_id: r.body.id, cuenta_id: cuentaMaria, version: TERMINOS_PAGO_VIGENTES.version, texto_sha256: TERMINOS_PAGO_VIGENTES.sha256, ip: IP, aceptado_en: expect.any(Date) }]);
    expect(nuevas[0].aceptado_en.getTime()).toBeGreaterThanOrEqual(inicio - 5_000);
    // En la misma transacción que el pago: misma hora de inicio de transacción.
    const [{ creado }] = (await e.admin.query('SELECT creado_en AS creado FROM pagos_en_linea WHERE id = $1', [r.body.id])).rows;
    expect(nuevas[0].aceptado_en.getTime()).toBe(creado.getTime());
    await cerrarAbiertos();
  });

  it('append-only (discriminante): UPDATE, DELETE y TRUNCATE fallan con 42501 aun para el superusuario y la pasarela; el panel no inserta y el residente no ve nada', async () => {
    const [{ id, pago_id: pagoId }] = (await e.admin.query('SELECT id, pago_id FROM pagos_terminos_aceptaciones LIMIT 1')).rows;
    for (const sql of [`UPDATE pagos_terminos_aceptaciones SET version = '2027-01-01' WHERE id = '${id}'`, `DELETE FROM pagos_terminos_aceptaciones WHERE id = '${id}'`, 'TRUNCATE pagos_terminos_aceptaciones']) {
      await expect(e.admin.query(sql)).rejects.toMatchObject({ code: '42501' });
    }
    // La app: sin GRANT de UPDATE ni DELETE (42501) ni siquiera con el rol pasarela; INSERT solo con él (el panel choca con la RLS).
    expect(await comoApp('pasarela', "UPDATE pagos_terminos_aceptaciones SET ip = 'x'")).toBe('42501');
    expect(await comoApp('pasarela', 'DELETE FROM pagos_terminos_aceptaciones')).toBe('42501');
    const insertar = `INSERT INTO pagos_terminos_aceptaciones (empresa_id, privada_id, pago_id, cuenta_id, version, texto_sha256, ip) VALUES ($1, $2, gen_random_uuid(), gen_random_uuid(), '2026-12-19', $3, '203.0.113.1')`;
    const args = [e.ids.empresas.innovaccess, norte(), 'a'.repeat(64)];
    expect(await comoApp('administrador', insertar, args)).toBe('42501');
    expect(await comoApp('pasarela', insertar, args)).toBe(1);
    // Una sola evidencia por pago.
    expect(await comoApp('pasarela', insertar.replace('gen_random_uuid(), gen_random_uuid()', '$4, gen_random_uuid()'), [...args, pagoId])).toBe('23505');
    // El residente no la ve (ni la suya); el panel sí.
    expect(await comoApp('residente', 'SELECT 1 FROM pagos_terminos_aceptaciones', [], e.ids.titulares.maria)).toBe(0);
    expect(await comoApp('administrador', 'SELECT 1 FROM pagos_terminos_aceptaciones')).toBeGreaterThan(0);
    expect((await e.admin.query('SELECT count(*)::int AS n FROM pagos_terminos_aceptaciones WHERE id = $1', [id])).rows[0].n).toBe(1);
  });

  it('R1 (review #93): con un pago vigente y después un cobro en caja de lo mismo, la vista previa trae `pagoEnCurso` con el total viejo (lo que devuelve el POST)', async () => {
    const antes = (await e.admin.query('SELECT id, pagado_hasta::text AS p FROM tags WHERE titular_id = $1', [e.ids.titulares.maria])).rows;
    try {
      const r = await pagar('r1-1');
      expect([r.status, r.body.totalCentavos]).toEqual([201, 36000]);
      const { borrador } = (await e.admin.query('SELECT borrador FROM pagos_en_linea WHERE id = $1', [r.body.id])).rows[0];
      const panel = await entrar(e.app, 'admin.demo');
      if (panel.res.body.requiereElegirPrivada) await panel.api.put('/api/v1/sesion/privada', { privadaId: norte() });
      const caja = await panel.api.post('/api/v1/tickets', { ...borrador, metodo: 'efectivo', totalEsperadoCentavos: 36000 }).set('Idempotency-Key', 'caja-r1');
      expect(caja.status).toBe(201);
      const previa = await aPagar();
      expect([previa.status, previa.body]).toEqual([200, {
        variante: null, periodo: '2027-01', renglones: [], subtotalCentavos: 0, ivaCentavos: 0, totalCentavos: 0, medio: null, cargoServicioCentavos: 0, importeCentavos: 0, division: [],
        pagoEnCurso: { id: r.body.id, medio: 'tarjeta', totalCentavos: 36000, cargoServicioCentavos: 0, importeCentavos: 36000, expiraEn: r.body.expiraEn },
      }]);
      // Es lo mismo que devuelve el POST con otra llave.
      const otro = await pagar('r1-2');
      expect([otro.status, otro.body.id, otro.body.totalCentavos]).toEqual([201, r.body.id, 36000]);
      // Sin el pago en curso, la vista previa ya no lo trae (lo cobró la caja).
      await cerrarAbiertos();
      const despues = await aPagar();
      expect(despues.body.pagoEnCurso ?? null).toBeNull();
      expect(despues.body.totalCentavos ?? 0).not.toBe(36000);
    } finally {
      await cerrarAbiertos();
      for (const t of antes) await e.admin.query('UPDATE tags SET pagado_hasta = $2, actualizado_en = now() WHERE id = $1', [t.id, t.p]);
    }
  });
});
