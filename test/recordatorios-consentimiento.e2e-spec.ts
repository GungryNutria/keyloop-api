import { Client } from 'pg';
import { AVISO_VIGENTE, TERMINOS_VIGENTE, CONTRASENA_F1R, escenarioHttp, escenarioResidente } from './arnes';

const V = '/api/v1';

describe('recordatorios: configuración por privada (spec 021, AC-1)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte']);
  });
  afterAll(() => e.cerrar());

  it('AC-1: por omisión apagados, a las 9, aviso 1 a 3 días y aviso 2 apagado a 2 días; sin RECORDATORIOS_MODO no están disponibles', async () => {
    const r = await e.api('caja.norte').get(`${V}/configuracion`);
    expect(r.body).toMatchObject({ recordatoriosActivos: false, recordatoriosHora: 9, avisoVenceDias: 3, avisoPlazoActivo: false, avisoPlazoDias: 2, recordatoriosDisponibles: false });
  });

  it('AC-1: el administrador los cambia, queda en la bitácora; fuera de rango es 400 y el supervisor recibe 403', async () => {
    const api = e.api('admin.demo');
    const r = await api.patch(`${V}/configuracion`, { recordatoriosActivos: true, recordatoriosHora: 8, avisoVenceDias: 5, avisoPlazoActivo: true, avisoPlazoDias: 1 });
    expect([r.status, r.body.recordatoriosActivos, r.body.recordatoriosHora, r.body.avisoVenceDias, r.body.avisoPlazoActivo, r.body.avisoPlazoDias]).toEqual([200, true, 8, 5, true, 1]);
    const log = await e.api('super.norte').get(`${V}/bitacora?entidad=configuracion`);
    expect(log.body.items[0]).toMatchObject({ accion: 'cambiar', antes: { recordatoriosActivos: false, recordatoriosHora: 9 }, despues: { recordatoriosActivos: true, recordatoriosHora: 8, avisoPlazoDias: 1 } });
    for (const malo of [{ recordatoriosHora: 5 }, { recordatoriosHora: 21 }, { avisoVenceDias: 16 }, { avisoPlazoDias: -1 }, { recordatoriosActivos: 'si' }]) {
      const x = await api.patch(`${V}/configuracion`, malo);
      expect([JSON.stringify(malo), x.status]).toEqual([JSON.stringify(malo), 400]);
    }
    expect((await e.api('super.norte').patch(`${V}/configuracion`, { recordatoriosActivos: false })).status).toBe(403);
    expect((await api.get(`${V}/configuracion`)).body).toMatchObject({ recordatoriosActivos: true, recordatoriosHora: 8, avisoVenceDias: 5 });
  });
});

describe('recordatorios: con RECORDATORIOS_MODO=registro están disponibles (spec 021)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  beforeAll(async () => {
    process.env.RECORDATORIOS_MODO = 'registro';
    e = await escenarioHttp(['caja.norte']);
  });
  afterAll(async () => {
    delete process.env.RECORDATORIOS_MODO;
    await e.cerrar();
  });

  it('recordatoriosDisponibles es true', async () => {
    expect((await e.api('caja.norte').get(`${V}/configuracion`)).body.recordatoriosDisponibles).toBe(true);
  });
});

describe('recordatorios: consentimiento en la caja (spec 021, AC-13, AC-14)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let admin: Client;
  beforeAll(async () => {
    e = await escenarioHttp(['super.norte', 'caja.norte', 'caja.sur']);
    admin = new Client({ connectionString: e.base.urlAdmin });
    await admin.connect();
  });
  afterAll(async () => {
    await admin.end();
    await e.cerrar();
  });

  const avisos = (u: string, titular: string, cuerpo: object) => e.api(u).put(`${V}/titulares/${titular}/avisos-whatsapp`, cuerpo);
  const ficha = async (titular: string) => (await e.api('caja.norte').get(`${V}/titulares/${titular}`)).body;

  it('AC-13: el cajero lo marca (la ficha lo trae), queda en la bitácora y en el historial; repetirlo no escribe otra vez', async () => {
    const maria = e.ids.titulares.maria;
    expect((await ficha(maria)).avisosWhatsapp).toEqual({ acepta: false, actualizadoEn: null, origen: null });
    const r = await avisos('caja.norte', maria, { acepta: true });
    expect([r.status, r.body.id, r.body.avisosWhatsapp.acepta, r.body.avisosWhatsapp.origen]).toEqual([200, maria, true, 'caja']);
    expect(typeof r.body.avisosWhatsapp.actualizadoEn).toBe('string');
    expect((await avisos('caja.norte', maria, { acepta: true })).status).toBe(200);
    const log = await e.api('super.norte').get(`${V}/bitacora?entidad=titular&entidadId=${maria}`);
    const entradas = log.body.items.filter((x: { accion: string }) => x.accion === 'avisos_whatsapp');
    expect(entradas).toHaveLength(1);
    expect(entradas[0]).toMatchObject({ usuarioId: e.ids.usuarios['caja.norte'], autor: 'usuario', antes: { acepta: false }, despues: { acepta: true, origen: 'caja' } });
    const historial = await e.api('super.norte').get(`${V}/titulares/${maria}/historial`);
    expect(historial.body.items[0]).toMatchObject({ tipo: 'titular', accion: 'avisos_whatsapp', frase: 'Acepta avisos de pago por WhatsApp' });

    const baja = await avisos('caja.norte', maria, { acepta: false });
    expect([baja.status, baja.body.avisosWhatsapp.acepta]).toEqual([200, false]);
    expect((await e.api('super.norte').get(`${V}/titulares/${maria}/historial`)).body.items[0].frase).toBe('Ya no recibe avisos de pago por WhatsApp');
  });

  it('AC-14: solo vale con el celular con el que se dio; al cambiar el celular deja de valer hasta que se vuelva a dar', async () => {
    const jardines = e.ids.titulares.jardines;
    expect((await avisos('caja.norte', jardines, { acepta: true })).body.avisosWhatsapp.acepta).toBe(true);
    expect((await e.api('super.norte').patch(`${V}/titulares/${jardines}`, { celular: '8719990001' })).status).toBe(200);
    expect((await ficha(jardines)).avisosWhatsapp).toEqual({ acepta: false, actualizadoEn: null, origen: null });
    // Volver a aceptar lo da con el celular nuevo.
    const r = await avisos('caja.norte', jardines, { acepta: true });
    expect([r.status, r.body.avisosWhatsapp.acepta]).toEqual([200, true]);
    const [fila] = (await e.api('super.norte').get(`${V}/bitacora?entidad=titular&entidadId=${jardines}`)).body.items;
    expect(fila).toMatchObject({ accion: 'avisos_whatsapp', antes: { acepta: false }, despues: { acepta: true } });
  });

  it('AC-14: sin celular real (provisional) no se acepta: 422 SIN_CELULAR; retirar sin haber aceptado no escribe nada', async () => {
    const ana = e.ids.titulares.ana;
    const r = await avisos('caja.norte', ana, { acepta: true });
    expect([r.status, r.body.codigo]).toEqual([422, 'SIN_CELULAR']);
    expect((await avisos('caja.norte', ana, { acepta: false })).body.avisosWhatsapp).toEqual({ acepta: false, actualizadoEn: null, origen: null });
    const log = await e.api('super.norte').get(`${V}/bitacora?entidad=titular&entidadId=${ana}`);
    expect(log.body.items.filter((x: { accion: string }) => x.accion === 'avisos_whatsapp')).toEqual([]);
  });

  it('AC-8a.1 y AC-8a.3: aceptar, retirar y aceptar deja tres filas en orden con su autor; al cambiar el celular siguen ahí y no autorizan al nuevo', async () => {
    const luis = e.ids.titulares.luis;
    const historial = async () => (await admin.query('SELECT acepta, celular, origen, usuario_id, cuenta_residente_id, en FROM consentimientos_whatsapp WHERE titular_id = $1 ORDER BY numero', [luis])).rows;
    const { celular } = await ficha(luis);
    for (const acepta of [true, true, false, true]) expect((await avisos('caja.norte', luis, { acepta })).body.avisosWhatsapp.acepta).toBe(acepta);
    const autor = { celular, origen: 'caja', usuario_id: e.ids.usuarios['caja.norte'], cuenta_residente_id: null, en: expect.any(Date) };
    const filas = await historial();
    expect(filas).toEqual([{ acepta: true, ...autor }, { acepta: false, ...autor }, { acepta: true, ...autor }]);
    expect(filas[0].en < filas[1].en && filas[1].en < filas[2].en).toBe(true);
    expect((await ficha(luis)).avisosWhatsapp).toEqual({ acepta: true, actualizadoEn: filas[2].en.toISOString(), origen: 'caja' });

    expect((await e.api('super.norte').patch(`${V}/titulares/${luis}`, { celular: '8719990085' })).status).toBe(200);
    expect((await ficha(luis)).avisosWhatsapp).toEqual({ acepta: false, actualizadoEn: null, origen: null });
    expect(await historial()).toEqual(filas);
  });

  it('AC-13: sin acepta o con otro tipo es 400; un titular en baja da 409; uno de otra privada, 404', async () => {
    expect((await avisos('caja.norte', e.ids.titulares.luis, {})).status).toBe(400);
    expect((await avisos('caja.norte', e.ids.titulares.luis, { acepta: 'si' })).status).toBe(400);
    const visita = e.ids.titulares.visita;
    expect((await e.api('super.norte').post(`${V}/titulares/${visita}/baja`, { motivo: 'prueba de avisos' })).status).toBe(200);
    const r = await avisos('caja.norte', visita, { acepta: true });
    expect([r.status, r.body.codigo]).toEqual([409, 'TITULAR_EN_BAJA']);
    expect((await avisos('caja.sur', e.ids.titulares.luis, { acepta: true })).status).toBe(404);
  });
});

describe('recordatorios: consentimiento en el portal del residente (spec 021, AC-15)', () => {
  let e: Awaited<ReturnType<typeof escenarioResidente>>;
  let maria: string;
  const R = `${V}/residente`;
  beforeAll(async () => {
    e = await escenarioResidente();
    maria = (await e.api().post(`${R}/sesion`, { celular: '8710000001', contrasena: CONTRASENA_F1R })).body.token;
  });
  afterAll(() => e.cerrar());

  it('AC-15: lo ve, lo acepta y lo retira; la bitácora lleva su cuenta y la caja ve lo mismo', async () => {
    expect((await e.api(maria).get(`${R}/avisos`)).body).toEqual({ acepta: false, actualizadoEn: null, origen: null, celular: '8710000001' });
    const r = await e.api(maria).put(`${R}/avisos`, { acepta: true });
    expect([r.status, r.body.acepta, r.body.origen, r.body.celular]).toEqual([200, true, 'portal', '8710000001']);
    const filas = await e.admin.query("SELECT acepta, celular, origen, cuenta_residente_id IS NOT NULL AS con_cuenta, actualizado_por FROM avisos_whatsapp WHERE titular_id = $1", [e.ids.titulares.maria]);
    expect(filas.rows).toEqual([{ acepta: true, celular: '8710000001', origen: 'portal', con_cuenta: true, actualizado_por: null }]);
    const log = await e.admin.query("SELECT cuenta_residente_id IS NOT NULL AS residente, usuario_id, despues FROM bitacora WHERE entidad = 'titular' AND entidad_id = $1 AND accion = 'avisos_whatsapp'", [e.ids.titulares.maria]);
    expect(log.rows).toEqual([{ residente: true, usuario_id: null, despues: { acepta: true, origen: 'portal' } }]);
    const baja = await e.api(maria).put(`${R}/avisos`, { acepta: false });
    expect([baja.status, baja.body.acepta]).toEqual([200, false]);
    // SCRUM-85: el historial conserva las dos decisiones con la cuenta que las tomó.
    const historial = await e.admin.query("SELECT h.acepta, h.origen, h.usuario_id, c.celular AS cuenta FROM consentimientos_whatsapp h LEFT JOIN cuentas_residente c ON c.id = h.cuenta_residente_id WHERE h.titular_id = $1 ORDER BY h.numero", [e.ids.titulares.maria]);
    expect(historial.rows).toEqual([true, false].map((acepta) => ({ acepta, origen: 'portal', usuario_id: null, cuenta: '8710000001' })));
    expect((await e.api(maria).put(`${R}/avisos`, {})).status).toBe(400);
  });

  it('al activar la cuenta con aceptaAvisos: true queda aceptado (portal, autor la cuenta) en la misma operación, con su bitácora', async () => {
    const celular = '8719021001';
    const titularId = await e.nuevoResidente(celular, 'Persona Acepta');
    const s = await e.activar(celular, 'clave-avisos-1', '203.0.113.61', { aceptaAvisos: true });
    expect(typeof s.token).toBe('string');
    expect((await e.api(s.token).get(`${R}/avisos`)).body).toMatchObject({ acepta: true, origen: 'portal', celular });
    const fila = await e.admin.query('SELECT acepta, celular, origen, cuenta_residente_id IS NOT NULL AS con_cuenta FROM avisos_whatsapp WHERE titular_id = $1', [titularId]);
    expect(fila.rows).toEqual([{ acepta: true, celular, origen: 'portal', con_cuenta: true }]);
    const log = await e.admin.query("SELECT cuenta_residente_id IS NOT NULL AS residente, despues FROM bitacora WHERE entidad = 'titular' AND entidad_id = $1 AND accion = 'avisos_whatsapp'", [titularId]);
    expect(log.rows).toEqual([{ residente: true, despues: { acepta: true, origen: 'portal' } }]);
  });

  it('al activar sin aceptaAvisos o con false no escribe nada; un valor que no es booleano es 400 y no crea la cuenta', async () => {
    for (const [i, extra] of [{}, { aceptaAvisos: false }].entries()) {
      const celular = `871902101${i + 2}`;
      const titularId = await e.nuevoResidente(celular);
      expect(typeof (await e.activar(celular, 'clave-avisos-1', `203.0.113.7${i}`, extra)).token).toBe('string');
      expect((await e.admin.query('SELECT count(*)::int AS n FROM avisos_whatsapp WHERE titular_id = $1', [titularId])).rows[0].n).toBe(0);
    }
    const celular = '8719021009';
    await e.nuevoResidente(celular);
    const c = e.api(undefined, '203.0.113.79');
    await c.post(`${R}/acceso/celular`, { celular });
    const { body: v } = await c.post(`${R}/acceso/verificar`, { celular, proposito: 'activar', codigo: e.ultimoCodigo(celular) });
    const r = await c.post(`${R}/acceso/contrasena`, { celular, proposito: 'activar', avisoPrivacidad: AVISO_VIGENTE, terminos: TERMINOS_VIGENTE, verificacion: v.verificacion, contrasena: 'clave-avisos-1', aceptaAvisos: 'si' });
    expect(r.status).toBe(400);
    expect((await e.admin.query('SELECT count(*)::int AS n FROM cuentas_residente WHERE celular = $1', [celular])).rows[0].n).toBe(0);
  });

  it('AC-15: sin sesión es 401', async () => {
    expect((await e.api().get(`${R}/avisos`)).status).toBe(401);
  });
});
