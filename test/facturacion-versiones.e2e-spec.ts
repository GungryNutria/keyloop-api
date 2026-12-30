import ExcelJS from 'exceljs';
import { Client } from 'pg';
import { CONTRASENA_F1R, entrar, escenarioResidente, textoPdf } from './arnes';
import { prepararDevoluciones } from './escenarios/devoluciones';
import { CELULARES_F1R } from '../src/db/semillas-f1r';

/** SCRUM-85: los datos fiscales tienen versiones; la factura pendiente usa los vigentes y la atendida queda ligada a los que se usaron. */
const V = '/api/v1';
const ANA = { rfc: 'PUAA900101AB1', razonSocial: 'Ana Prueba', regimenFiscal: '605', codigoPostal: '27000', usoCfdi: 'S01', correo: 'ana.factura@ejemplo.test' };
const OTROS = { ...ANA, rfc: 'PUAA900101ZZ9', razonSocial: 'Ana Otra' };
const FOLIO = (n: number) => `AAAA1111-BB22-CC33-DD44-${String(n).padStart(12, '0')}`;

describe('datos fiscales con versiones (SCRUM-85)', () => {
  let x: Awaited<ReturnType<typeof prepararDevoluciones>>;
  let e: Awaited<ReturnType<typeof prepararDevoluciones>>['e'];
  let llave = 0;
  let ana = '';
  beforeAll(async () => {
    x = await prepararDevoluciones();
    e = x.e;
    ana = e.ids.titulares.ana;
  });
  afterAll(() => x.cerrar());
  beforeEach(async () => {
    expect((await guardar(ANA)).status).toBe(200);
  });

  const guardar = (d: object, id = ana, u = 'super.norte') => e.api(u).put(`${V}/titulares/${id}/datos-fiscales`, d);
  const cobrar = async (extra: object = {}) => {
    const r = await e.api('caja.norte').post(`${V}/tickets`, { titularId: ana, renglones: [], extras: { portaTag: 1 }, metodo: 'efectivo', requiereFactura: true, totalEsperadoCentavos: 3_480, ...extra }).set('Idempotency-Key', `fv-${++llave}`);
    expect([r.status, r.body.codigo]).toEqual([201, undefined]);
    return r.body;
  };
  const deTicket = async (id: string) => (await e.api('super.norte').get(`${V}/tickets/${id}`)).body.factura;
  const enBandeja = async (id: string) => (await e.api('super.norte').get(`${V}/facturas?estado=todas`)).body.items.find((f: { ticket: { id: string } }) => f.ticket.id === id);
  const accion = (id: string, a: string, cuerpo: object = {}) => e.api('super.norte').post(`${V}/facturas/${id}/${a}`, cuerpo);
  const anular = (id: string) => e.api('admin.demo').post(`${V}/tickets/${id}/solicitar-anulacion`, { motivo: 'prueba', devolucion: { montoCentavos: 0 } });
  const binario = (r: ReturnType<ReturnType<typeof e.api>['get']>) => r.buffer(true).parse((res, cb) => {
    const trozos: Buffer[] = [];
    res.on('data', (c: Buffer) => trozos.push(c));
    res.on('end', () => cb(null, Buffer.concat(trozos)));
  });
  const pdf = async (id: string) => textoPdf((await binario(e.api('admin.demo').get(`${V}/tickets/${id}/pdf`))).body as Buffer);
  const excel = async () => {
    const libro = new ExcelJS.Workbook();
    await libro.xlsx.load((await binario(e.api('super.norte').post(`${V}/facturas/exportar`, { estado: 'todas' }) as never)).body);
    return libro.worksheets[0].getSheetValues().slice(2).map((f) => (f as unknown[]).slice(1));
  };
  const guardada = async (id: string) => (await x.db.query('SELECT estado, folio_fiscal, datos_fiscales_id AS version, datos_fiscales AS copia FROM solicitudes_factura WHERE id = $1', [id])).rows[0];

  it('AC-1 y AC-3: corregir cambia todas las pendientes en bandeja, ticket y Excel; el ticket impreso queda igual', async () => {
    const [a, b] = [await cobrar(), await cobrar()];
    const impresos = new Map([[a.id, await pdf(a.id)], [b.id, await pdf(b.id)]]);
    expect([a.factura.cambiaronDespuesDelCobro, impresos.get(a.id)?.includes(ANA.rfc)]).toEqual([false, true]);
    expect((await guardar(OTROS)).status).toBe(200);
    for (const t of [a, b]) {
      expect(await deTicket(t.id)).toMatchObject({ estado: 'pendiente', datosFiscales: OTROS, cambiaronDespuesDelCobro: true });
      expect((await enBandeja(t.id)).datosFiscales).toMatchObject(OTROS);
      expect((await excel()).find((f) => f[1] === t.folio)).toEqual(expect.arrayContaining([OTROS.rfc, OTROS.razonSocial]));
      expect(await pdf(t.id)).toBe(impresos.get(t.id));
    }
    const fila = (await excel()).find((f) => f[1] === a.folio) as unknown[];
    expect(fila[16]).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
    // Quién y cuándo quedan en la versión.
    const autor = (await x.db.query('SELECT creado_por FROM datos_fiscales WHERE titular_id = $1 AND activo', [ana])).rows;
    expect(autor).toEqual([{ creado_por: e.ids.usuarios['super.norte'] }]);
    expect(await guardada(a.factura.id)).toEqual({ estado: 'pendiente', folio_fiscal: null, version: null, copia: ANA });
  });

  it('AC-2: una hecha no cambia aunque los corrijan después; rechazada y cancelada conservan los de ese momento', async () => {
    const [a, b, c] = [await cobrar(), await cobrar(), await cobrar()];
    const version = a.factura.datosFiscales.id;
    expect((await accion(a.factura.id, 'hecha', { folioFiscal: FOLIO(1), datosFiscalesId: version })).status).toBe(200);
    expect((await accion(b.factura.id, 'rechazar', { motivo: 'prueba' })).status).toBe(200);
    expect((await anular(c.id)).status).toBe(201);
    await guardar(OTROS);
    for (const [t, estado] of [[a, 'hecha'], [b, 'rechazada'], [c, 'cancelada']] as const) {
      expect(await deTicket(t.id)).toMatchObject({ estado, datosFiscales: { id: version, ...ANA }, cambiaronDespuesDelCobro: false });
      expect((await enBandeja(t.id)).datosFiscales).toMatchObject({ id: version, ...ANA });
    }
    // Se anula ya hecha: por cancelar, y cancelada ante el SAT, con la suya.
    expect((await anular(a.id)).status).toBe(201);
    expect(await enBandeja(a.id)).toMatchObject({ estado: 'por_cancelar', datosFiscales: { id: version } });
    expect((await accion(a.factura.id, 'cancelada')).body).toMatchObject({ estado: 'cancelada', datosFiscales: { id: version } });
  });

  it('AC-4: con la versión vieja, 409 y nada guardado; aceptarla de forma expresa guarda la que se usó', async () => {
    const [a, b] = [await cobrar(), await cobrar()];
    const vista = a.factura.datosFiscales.id;
    await guardar(OTROS);
    const nueva = (await enBandeja(a.id)).datosFiscales.id;
    const r = await accion(a.factura.id, 'hecha', { folioFiscal: FOLIO(10), datosFiscalesId: vista });
    expect([r.status, r.body.codigo]).toEqual([409, 'DATOS_FISCALES_CAMBIARON']);
    expect(r.body.detalles).toMatchObject({ anteriores: { id: vista, ...ANA }, vigentes: { id: nueva, ...OTROS } });
    expect(await guardada(a.factura.id)).toMatchObject({ estado: 'pendiente', folio_fiscal: null, version: null });
    // La de otra persona no se acepta ni con la confirmación.
    const ajena = (await guardar({ ...ANA, rfc: 'MUEJ900101AB1' }, e.ids.titulares.jose)).body.datosFiscales[0].id;
    const deOtro = await accion(a.factura.id, 'hecha', { folioFiscal: FOLIO(10), datosFiscalesId: ajena, usarAnteriores: true });
    expect([deOtro.status, deOtro.body.campos[0].campo]).toEqual([400, 'datosFiscalesId']);

    const cuerpo = { folioFiscal: FOLIO(10), datosFiscalesId: vista, usarAnteriores: true };
    expect((await accion(a.factura.id, 'hecha', cuerpo)).body).toMatchObject({ estado: 'hecha', datosFiscales: { id: vista, ...ANA } });
    expect((await accion(a.factura.id, 'hecha', cuerpo)).status).toBe(200); // el reintento
    expect((await accion(a.factura.id, 'hecha', { ...cuerpo, datosFiscalesId: nueva })).body.codigo).toBe('FACTURA_YA_ATENDIDA');
    // La web de antes no manda la versión: usa los vigentes.
    for (let i = 0; i < 2; i++) expect((await accion(b.factura.id, 'hecha', { folioFiscal: FOLIO(11) })).body).toMatchObject({ estado: 'hecha', datosFiscales: { id: nueva, ...OTROS } });
    expect((await guardada(b.factura.id)).copia).toEqual(OTROS);
  });

  it('A → B → A: vuelve a decir lo mismo, así que ni avisa que cambiaron ni da 409; se usa la vigente', async () => {
    const t = await cobrar();
    const vista = t.factura.datosFiscales.id;
    await guardar(OTROS);
    await guardar(ANA);
    const vigente = (await enBandeja(t.id)).datosFiscales.id;
    expect(vigente).not.toBe(vista);
    expect(await deTicket(t.id)).toMatchObject({ datosFiscales: { id: vigente, ...ANA }, cambiaronDespuesDelCobro: false });
    const sin = await accion(t.factura.id, 'hecha', { folioFiscal: FOLIO(20), usarAnteriores: true });
    expect([sin.status, sin.body.campos[0].campo]).toEqual([400, 'datosFiscalesId']);
    for (const intento of [1, 2]) expect([intento, (await accion(t.factura.id, 'hecha', { folioFiscal: FOLIO(20), datosFiscalesId: vista })).body]).toEqual([intento, expect.objectContaining({ estado: 'hecha', datosFiscales: expect.objectContaining({ id: vigente, ...ANA }) })]);
  });

  it('el ticket con factura queda ligado a la versión del cobro, y ahí se queda al corregir', async () => {
    const vigente = async () => (await x.db.query('SELECT id FROM datos_fiscales WHERE titular_id = $1 AND activo', [ana])).rows[0].id;
    const t = await cobrar();
    const alCobrar = await vigente();
    await guardar(OTROS);
    const u = await cobrar();
    const liga = async (id: string) => (await x.db.query('SELECT requiere_factura, datos_fiscales_id FROM tickets WHERE id = $1', [id])).rows[0];
    expect([await liga(t.id), await liga(u.id)]).toEqual([{ requiere_factura: true, datos_fiscales_id: alCobrar }, { requiere_factura: true, datos_fiscales_id: await vigente() }]);
    expect(await vigente()).not.toBe(alCobrar);
  });

  it('AC-5: corregir, marcar hecha y anular a la vez: sin bloqueo mutuo ni 500, y queda una versión coherente', async () => {
    for (let i = 0; i < 8; i++) {
      const t = await cobrar();
      const vista = (await enBandeja(t.id)).datosFiscales.id;
      const [c, h, n] = await Promise.all([
        guardar({ ...ANA, codigoPostal: String(27100 + i) }), accion(t.factura.id, 'hecha', { folioFiscal: FOLIO(100 + i), datosFiscalesId: vista }), i % 2 ? anular(t.id) : null,
      ]);
      expect([c.status, n?.status ?? 201]).toEqual([200, 201]);
      expect([200, 409]).toContain(h.status);
      const g = await guardada(t.factura.id);
      if (h.status === 200) expect([g.version, g.folio_fiscal]).toEqual([vista, FOLIO(100 + i)]);
      else expect([g.folio_fiscal, ['DATOS_FISCALES_CAMBIARON', 'FACTURA_YA_ATENDIDA'].includes(h.body.codigo)]).toEqual([null, true]);
    }
    expect((await x.db.query('SELECT count(*)::int AS n FROM datos_fiscales WHERE titular_id = $1 AND activo', [ana])).rows).toEqual([{ n: 1 }]);
  });

  it('sin versión activa: la pendiente dice que faltan datos, no puede marcarse hecha (422) y sí rechazarse', async () => {
    const t = await cobrar();
    const vista = t.factura.datosFiscales.id;
    await x.db.query('UPDATE datos_fiscales SET activo = false WHERE titular_id = $1', [ana]);
    expect(await deTicket(t.id)).toMatchObject({ datosFiscales: null, cambiaronDespuesDelCobro: true });
    expect((await enBandeja(t.id)).datosFiscales).toBeNull();
    expect((await excel()).find((f) => f[1] === t.folio)).toContain('Faltan datos');
    const h = await accion(t.factura.id, 'hecha', { folioFiscal: FOLIO(200), datosFiscalesId: vista, usarAnteriores: true });
    expect([h.status, h.body.codigo]).toEqual([422, 'DATOS_FISCALES_REQUERIDOS']);
    expect((await accion(t.factura.id, 'rechazar', { motivo: 'Faltan sus datos' })).body).toMatchObject({ estado: 'rechazada', datosFiscales: { id: null, ...ANA } }); // los del cobro
  });

  it('`visto`: 409 sin guardar si otra persona cambió ese dato; no estorba lo que no chocó, el reintento ni a quien no lo manda', async () => {
    const con = (d: object, visto: object) => guardar({ ...d, visto });
    expect((await guardar({ ...ANA, codigoPostal: '27001' })).status).toBe(200); // otra persona
    const choque = await con({ ...ANA, codigoPostal: '27002' }, ANA);
    expect([choque.status, choque.body.codigo, choque.body.detalles.campos, choque.body.detalles.vigentes.codigoPostal]).toEqual([409, 'TITULAR_CAMBIO', ['codigoPostal'], '27001']);
    expect((await e.api('super.norte').get(`${V}/titulares/${ana}`)).body.datosFiscales[0].codigoPostal).toBe('27001');
    expect((await con({ ...ANA, codigoPostal: '27001' }, ANA)).status).toBe(200); // lo mismo que ya quedó
    expect((await con({ ...ANA, codigoPostal: '27003' }, { ...ANA, codigoPostal: '27001' })).status).toBe(200);
    expect((await con({ ...ANA, razonSocial: 'Ana Nueva', codigoPostal: '27003' }, { razonSocial: ANA.razonSocial })).status).toBe(200);
    // Dos a la vez con lo mismo en pantalla: uno guarda y el otro recibe el 409.
    const visto = { ...ANA, razonSocial: 'Ana Nueva', codigoPostal: '27003' };
    const dos = await Promise.all(['27004', '27005'].map((codigoPostal) => con({ ...visto, codigoPostal }, visto)));
    expect(dos.map((r) => r.status).sort()).toEqual([200, 409]);
    // No había datos en pantalla y otra persona los agregó.
    const maria = e.ids.titulares.maria;
    expect((await guardar({ ...ANA, visto: { rfc: null, razonSocial: '' } }, maria)).status).toBe(200);
    expect((await guardar({ ...OTROS, visto: { rfc: null, razonSocial: null } }, maria)).body.detalles.campos).toEqual(['rfc', 'razonSocial']);
    expect((await con(ANA, { inventado: 'x' })).status).toBe(400);
  });

  it('en baja: se corrigen solo si tiene una factura pendiente (por confirmar)', async () => {
    const alta = await e.api('super.norte').post(`${V}/titulares`, { tipo: 'proveedor', nombre: 'Proveedor Baja', celular: '8710000701', razonSocial: 'Demo Baja', datosFiscales: ANA });
    const id = alta.body.id;
    const t = await cobrar({ titularId: id });
    expect((await e.api('super.norte').post(`${V}/titulares/${id}/baja`, { motivo: 'prueba' })).status).toBeLessThan(300);
    expect((await guardar(OTROS, id)).status).toBe(200);
    expect((await enBandeja(t.id)).datosFiscales).toMatchObject(OTROS);
    expect((await accion(t.factura.id, 'rechazar', { motivo: 'prueba' })).status).toBe(200);
    const r = await guardar(ANA, id);
    expect([r.status, r.body.codigo]).toEqual([409, 'TITULAR_EN_BAJA']);
  });

  it('regreso a la API anterior: sobre la base migrada cobra con factura, la marca hecha, la rechaza y anula; al volver, todo se lee bien', async () => {
    // Lo mismo que escribe la API anterior, con su rol y sus columnas: solo la copia.
    const app = new Client({ connectionString: e.base.urlApp });
    await app.connect();
    try {
      await app.query("SELECT set_config('app.empresa_id', $1, false), set_config('app.privadas', $2, false), set_config('app.privada_id', $3, false), set_config('app.rol', 'supervisor', false)", [e.ids.empresas.innovaccess, `{${x.norte}}`, x.norte]);
      const cobrarAntes = async (folio: number) => {
        const id = (await app.query(
          `INSERT INTO tickets (empresa_id, privada_id, folio, titular_id, cajero_id, tarifa_id, metodo, subtotal_centavos, extras_centavos, base_iva_centavos, iva_centavos, total_centavos, idempotency_key, requiere_factura, datos_fiscales)
           SELECT $1, $2, $3::bigint, $4, $5, t.id, 'efectivo', 3000, 0, 3000, 480, 3480, 'antes-' || $3::text, true, $6 FROM tarifas t WHERE t.privada_id = $2 LIMIT 1 RETURNING id`,
          [e.ids.empresas.innovaccess, x.norte, folio, ana, e.ids.usuarios['caja.norte'], JSON.stringify(ANA)],
        )).rows[0].id as string;
        const f = (await app.query('INSERT INTO solicitudes_factura (empresa_id, privada_id, ticket_id, datos_fiscales, base_centavos, iva_centavos, total_centavos, estado) SELECT empresa_id, privada_id, id, datos_fiscales, 3000, 480, 3480, $2 FROM tickets WHERE id = $1 RETURNING id', [id, 'pendiente'])).rows[0].id as string;
        return { id, f };
      };
      const [p, h, r, c] = [await cobrarAntes(880_001), await cobrarAntes(880_002), await cobrarAntes(880_003), await cobrarAntes(880_004)];
      const atender = "UPDATE solicitudes_factura SET estado = $2, folio_fiscal = $3, motivo_rechazo = $4, gestionada_en = now(), actualizado_en = now() WHERE id = $1";
      await app.query(atender, [h.f, 'hecha', FOLIO(300), null]);
      await app.query(atender, [r.f, 'rechazada', null, 'prueba']);
      await app.query(atender, [c.f, 'cancelada', null, null]);
      // Lo que cobró la nueva también lo atiende, con su copia.
      const nuevo = await cobrar();
      await app.query(atender, [nuevo.factura.id, 'hecha', FOLIO(301), null]);
      expect((await app.query('SELECT datos_fiscales AS d FROM tickets WHERE id = $1', [nuevo.id])).rows[0].d).toEqual(ANA);
      // Lo único que no puede: corregir.
      await expect(app.query('UPDATE datos_fiscales SET cp = $2 WHERE titular_id = $1 AND activo', [ana, '27009'])).rejects.toMatchObject({ code: '42501' });

      expect((await guardar(OTROS)).status).toBe(200);
      expect(await deTicket(p.id)).toMatchObject({ estado: 'pendiente', datosFiscales: OTROS, cambiaronDespuesDelCobro: true });
      for (const t of [h, r, c, nuevo]) {
        expect(await deTicket(t.id)).toMatchObject({ datosFiscales: { id: null, actualizadoEn: null, ...ANA }, cambiaronDespuesDelCobro: false });
        expect((await enBandeja(t.id)).datosFiscales).toEqual({ id: null, actualizadoEn: null, ...ANA });
      }
      expect(await pdf(p.id)).toContain(ANA.rfc);
      expect((await anular(h.id)).status).toBe(201);
      expect((await accion(h.f, 'cancelada')).body).toMatchObject({ estado: 'cancelada', datosFiscales: ANA });
    } finally {
      await app.end();
    }
  });

  it('convertido a un tipo que no factura: se corrigen solo si tiene una factura pendiente, y no puede pedir otra (por confirmar)', async () => {
    const alta = await e.api('super.norte').post(`${V}/titulares`, { tipo: 'proveedor', nombre: 'Proveedor Convertido', celular: '8710000703', razonSocial: 'Demo Convertido', datosFiscales: ANA });
    const id = alta.body.id;
    const t = await cobrar({ titularId: id });
    const c = await e.api('admin.demo').post(`${V}/titulares/${id}/tipo`, { tipo: 'visita_programada', motivo: 'prueba' });
    expect([c.status, c.body.codigo]).toEqual([200, undefined]);
    expect((await guardar(OTROS, id)).status).toBe(200);
    expect((await enBandeja(t.id)).datosFiscales).toMatchObject(OTROS);
    const otra = await e.api('caja.norte').post(`${V}/tickets`, { titularId: id, renglones: [], extras: { portaTag: 1 }, metodo: 'efectivo', requiereFactura: true, totalEsperadoCentavos: 3_480 }).set('Idempotency-Key', 'fv-conv');
    expect([otra.status, otra.body.codigo]).toEqual([422, 'FACTURA_NO_DISPONIBLE']);
    expect((await accion(t.factura.id, 'rechazar', { motivo: 'prueba' })).status).toBe(200);
    const r = await guardar(ANA, id);
    expect([r.status, r.body.codigo]).toEqual([422, 'FACTURA_NO_DISPONIBLE']);
  });

  it('los candados de la base: una versión no cambia, y cada estado exige o prohíbe la suya', async () => {
    const t = await cobrar();
    const falla = (sql: string, p: unknown[] = []) => x.db.query(sql, p).then(() => null, (y: { code: string; constraint?: string }) => [y.code, y.constraint]);
    for (const c of ["rfc = 'X'", 'actualizado_en = now()', 'correo = NULL', 'titular_id = gen_random_uuid()']) expect(await falla(`UPDATE datos_fiscales SET ${c} WHERE titular_id = $1 AND activo`, [ana])).toEqual(['42501', undefined]);
    const v = t.factura.datosFiscales.id;
    expect(await falla('UPDATE solicitudes_factura SET datos_fiscales_id = $2 WHERE id = $1', [t.factura.id, v])).toEqual(['23514', 'solicitudes_factura_datos_ck']);
    expect(await falla("UPDATE solicitudes_factura SET estado = 'hecha', folio_fiscal = 'F-X', datos_fiscales = NULL WHERE id = $1", [t.factura.id])).toEqual(['23514', 'solicitudes_factura_datos_ck']);
    expect(await falla('UPDATE tickets SET datos_fiscales_id = NULL, datos_fiscales = NULL WHERE id = $1', [t.id])).toEqual(['23514', 'tickets_factura_ck']);
    // Ni la versión de otra persona de la misma privada.
    const jose = (await guardar(OTROS, e.ids.titulares.jose)).body.datosFiscales[0].id;
    expect(await falla('UPDATE tickets SET datos_fiscales_id = $2 WHERE id = $1', [t.id, jose])).toEqual(['23503', 'tickets_datos_fiscales_fk']);
    // Una versión de otra privada no se puede ligar.
    const sur = (await x.db.query("INSERT INTO titulares (empresa_id, privada_id, tipo, nombre, busqueda, celular) SELECT empresa_id, id, 'proveedor', 'Sur', 'sur', '8710000702' FROM privadas WHERE id = $1 RETURNING id, empresa_id", [e.ids.privadas.sur])).rows[0];
    const otra = (await x.db.query("INSERT INTO datos_fiscales (empresa_id, privada_id, titular_id, rfc, razon_social, regimen, cp, uso_cfdi) VALUES ($1, $2, $3, 'DEM010101AB1', 'Sur', '601', '27000', 'G03') RETURNING id", [sur.empresa_id, e.ids.privadas.sur, sur.id])).rows[0].id;
    expect(await falla('UPDATE tickets SET datos_fiscales_id = $2 WHERE id = $1', [t.id, otra])).toEqual(['23503', 'tickets_datos_fiscales_fk']);
  });
});

describe('el PDF del portal (SCRUM-85, AC-7)', () => {
  it('muestra el RFC de su ticket, el del momento del cobro, igual que en la caja', async () => {
    const e = await escenarioResidente();
    try {
      const maria = (await e.api().post(`${V}/residente/sesion`, { celular: CELULARES_F1R.maria, contrasena: CONTRASENA_F1R })).body.token;
      const s = await entrar(e.app, 'super.norte');
      if (s.res.body.requiereElegirPrivada) await s.api.put(`${V}/sesion/privada`, { privadaId: e.ids.privadas.norte });
      const id = e.ids.titulares.maria;
      expect((await s.api.put(`${V}/titulares/${id}/datos-fiscales`, ANA)).status).toBe(200);
      const t = await s.api.post(`${V}/tickets`, { titularId: id, renglones: [], extras: { portaTag: 1 }, metodo: 'efectivo', requiereFactura: true, totalEsperadoCentavos: 3_480 }).set('Idempotency-Key', 'fv-portal');
      expect([t.status, t.body.codigo]).toEqual([201, undefined]);
      expect((await s.api.put(`${V}/titulares/${id}/datos-fiscales`, OTROS)).status).toBe(200);
      for (const formato of ['80mm', 'carta']) {
        const r = await e.api(maria).get(`${V}/residente/tickets/${t.body.id}/pdf?formato=${formato}`).buffer(true).parse((res, cb) => {
          const trozos: Buffer[] = [];
          res.on('data', (c: Buffer) => trozos.push(c));
          res.on('end', () => cb(null, Buffer.concat(trozos)));
        });
        const texto = textoPdf(r.body as Buffer);
        expect([r.status, texto.includes(ANA.rfc), texto.includes(OTROS.rfc)]).toEqual([200, true, false]);
      }
    } finally {
      await e.cerrar();
    }
  });
});
