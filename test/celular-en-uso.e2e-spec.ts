import ExcelJS from 'exceljs';
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { escenarioResidente } from './arnes';
import { ayudas, ApiPanel, CONTRASENA, V } from './sin-codigo';

/** SCRUM-84: dentro de una privada un celular real lo usa un solo titular activo (409 `CELULAR_EN_USO`). Datos solo sintéticos. */
describe('celular en uso', () => {
  let e: Awaited<ReturnType<typeof escenarioResidente>>;
  let h!: ReturnType<typeof ayudas>;
  let caja!: ApiPanel;
  let sur!: ApiPanel;
  let db: Client;
  let unidadId: string;
  let tag = 0;

  beforeAll(async () => {
    e = await escenarioResidente({ codigoModo: 'ninguno' });
    h = ayudas(e);
    caja = await h.panel('admin.demo');
    sur = await h.panel('admin.demo', h.ids.privadas.sur);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
    unidadId = (await db.query('SELECT unidad_id FROM titulares WHERE id = $1', [h.ids.titulares.ana])).rows[0].unidad_id as string;
  });
  afterAll(async () => {
    await db.end();
    await e.cerrar();
  });

  const nuevo = () => h.celularNuevo('87185');
  const numeroTag = () => `100003${String(++tag).padStart(2, '0')}`;
  const persona = (celular: string, nombre = `Persona ${celular} ${randomUUID().slice(0, 8)}`) => ({ tipo: 'residente', nombre, celular, unidadId });
  const proveedor = (celular: string) => ({ tipo: 'proveedor', nombre: `Proveedor ${celular} ${randomUUID().slice(0, 8)}`, celular, razonSocial: 'Ficticio SA' });
  const alta = async (cuerpo: object, api: ApiPanel = caja) => {
    const r = await api.post(`${V}/titulares`, cuerpo);
    expect([r.status, r.body.codigo]).toEqual([201, undefined]);
    return r.body.id as string;
  };
  const conCuenta = async () => {
    const celular = nuevo();
    const id = await alta(persona(celular));
    expect((await h.crear(celular)).status).toBe(200);
    return { id, celular };
  };
  const ven = async (celular: string) => (((await h.entrarComoResidente(celular, CONTRASENA)).body.titulares ?? []) as { id: string }[]).map((t) => t.id);
  const uno = async (sql: string, p: unknown[] = []) => (await db.query(sql, p)).rows[0];
  const celularDe = async (id: string) => (await uno('SELECT celular FROM titulares WHERE id = $1', [id])).celular as string;
  const foto = async () => uno(`SELECT (SELECT count(*)::int FROM titulares) AS titulares, (SELECT count(*)::int FROM tickets) AS tickets, (SELECT count(*)::int FROM tags) AS tags,
    (SELECT count(*)::int FROM bitacora WHERE accion <> 'login') AS bitacora, (SELECT md5(coalesce(string_agg(id::text || celular || hash, ',' ORDER BY id), '')) FROM cuentas_residente) AS cuentas,
    (SELECT count(*)::int FROM sesiones_residente) AS sesiones, (SELECT md5(coalesce(string_agg(id::text || celular || tipo, ',' ORDER BY id), '')) FROM titulares) AS celulares`);
  const enUso = (r: { status: number; body: Record<string, unknown> }, titularId: string) => {
    expect([r.status, r.body.codigo, r.body.mensaje]).toEqual([409, 'CELULAR_EN_USO', 'Ese número ya está en uso.']);
    expect(r.body).toMatchObject({ campos: [{ campo: 'celular', codigo: 'en_uso' }], detalles: { titularId, titular: expect.any(String) } });
  };
  const borrador = (celular: string, numero: string) => ({ metodo: 'efectivo', alta: { titular: persona(celular), tags: [{ numero }] }, renglones: [{ tagIndiceAlta: 0, esquema: 'mensual', meses: 1 }], extras: { nuevoTag: 1 } });
  const previa = (b: object) => caja.post(`${V}/cobro/vista-previa`, b);
  const ticket = (b: object, total: number, llave: string = randomUUID()) => caja.post(`${V}/tickets`, { ...b, totalEsperadoCentavos: total }).set('Idempotency-Key', llave);
  const totalDeAlta = async () => {
    const r = await previa(borrador(nuevo(), numeroTag()));
    expect([r.status, r.body.codigo]).toEqual([200, undefined]);
    return r.body.totalCentavos as number;
  };

  it('AC-1: ponerle a un titular el número de otro se rechaza, no cambia nada y el otro sigue viendo solo lo suyo', async () => {
    const [a, b] = [await conCuenta(), await conCuenta()];
    const antes = await foto();
    enUso(await caja.patch(`${V}/titulares/${a.id}`, { celular: b.celular }), b.id);
    // Primero el número, después la pregunta de la cuenta.
    enUso(await caja.patch(`${V}/titulares/${a.id}`, { celular: b.celular, cuentaPortal: 'conservar', nombre: 'No Se Guarda' }), b.id);
    const despues = await foto();
    expect({ ...despues, sesiones: 0 }).toEqual({ ...antes, sesiones: 0 });
    expect(despues.sesiones).toBe(antes.sesiones);
    expect(await ven(b.celular)).toEqual([b.id]);
  });

  it('AC-2 y AC-3: alta, alta en el ticket (también en la vista previa), completar y convertir', async () => {
    const b = await conCuenta();
    const sin = await e.nuevoResidente('0000000000', 'Sin Telefono Uso');
    const prov = await alta(proveedor(nuevo()));
    const total = await totalDeAlta();
    const antes = await foto();
    enUso(await caja.post(`${V}/titulares`, persona(b.celular)), b.id);
    enUso(await caja.post(`${V}/titulares`, proveedor(b.celular)), b.id);
    const conTag = borrador(b.celular, numeroTag());
    enUso(await previa(conTag), b.id);
    enUso(await ticket(conTag, total), b.id);
    enUso(await caja.post(`${V}/titulares/${sin}/completar`, { celular: b.celular }), b.id);
    enUso(await caja.post(`${V}/titulares/${prov}/tipo`, { tipo: 'residente', unidadId, celular: b.celular, motivo: 'Prueba' }), b.id);
    enUso(await caja.post(`${V}/titulares/${prov}/tipo`, { tipo: 'visita_programada', celular: b.celular, motivo: 'Prueba' }), b.id);
    expect(await foto()).toEqual(antes);
    const libre = await ticket(borrador(nuevo(), conTag.alta.tags[0].numero), total);
    expect([libre.status, libre.body.codigo]).toEqual([201, undefined]);
  });

  it('AC-4: quien ya compartía número no entra como residente a la cuenta del vecino; dejar de serlo sí se puede', async () => {
    const b = await conCuenta();
    const prov = await alta(proveedor(nuevo()));
    await db.query('UPDATE titulares SET celular = $2 WHERE id = $1', [prov, b.celular]);
    enUso(await caja.post(`${V}/titulares/${prov}/tipo`, { tipo: 'residente', unidadId, motivo: 'Prueba' }), b.id);
    expect(await ven(b.celular)).toEqual([b.id]);
    expect((await caja.post(`${V}/titulares/${prov}/tipo`, { tipo: 'visita_programada', motivo: 'Prueba' })).status).toBe(200);
  });

  it('AC-5: el número de una baja se reutiliza y la persona nueva no ve nada de la anterior', async () => {
    const a = await conCuenta();
    expect((await caja.post(`${V}/titulares/${a.id}/baja`, { motivo: 'Se mudó' })).status).toBe(200);
    const id = await alta(persona(a.celular));
    expect((await h.entrarComoResidente(a.celular, CONTRASENA)).status).toBe(401);
    expect((await h.crear(a.celular, 'clave-de-la-nueva-1')).status).toBe(200);
    expect(((await h.entrarComoResidente(a.celular, 'clave-de-la-nueva-1')).body.titulares as { id: string }[]).map((t) => t.id)).toEqual([id]);
  });

  it('AC-6: el mismo número en otra privada se acepta', async () => {
    const b = await conCuenta();
    await alta(proveedor(b.celular), sur);
  });

  it('AC-7: quienes ya comparten editan otros datos con el teléfono en el cuerpo; quien sale del compartido no regresa', async () => {
    const celular = nuevo();
    const [a, b] = [await e.nuevoResidente(celular, 'Comparte Uno'), await e.nuevoResidente(celular, 'Comparte Dos')];
    const r = await caja.patch(`${V}/titulares/${a}`, { celular, nombre: 'Comparte Uno Editado' });
    expect([r.status, r.body.codigo]).toEqual([200, undefined]);
    expect((await caja.patch(`${V}/titulares/${a}`, { celular: nuevo() })).status).toBe(200);
    enUso(await caja.patch(`${V}/titulares/${a}`, { celular }), b);
  });

  /**
   * Dos peticiones a la vez: la primera queda detenida al escribir la bitácora (ya revisó y no ha confirmado) y entonces llega la segunda.
   * Sin el candado, la segunda no vería lo de la primera y pasarían las dos.
   */
  const aLaVez = async <A, B>(primera: () => PromiseLike<A>, segunda: () => PromiseLike<B>): Promise<[A, B]> => {
    const freno = new Client({ connectionString: e.base.urlAdmin });
    await freno.connect();
    const esperan = async (n: number) => {
      for (let vuelta = 0; vuelta < 150; vuelta++) {
        const f = await uno("SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'");
        if ((f.n as number) >= n) return;
        await new Promise((r) => setTimeout(r, 20));
      }
    };
    try {
      await freno.query('BEGIN');
      await freno.query('LOCK TABLE bitacora IN SHARE MODE');
      const a = Promise.resolve(primera());
      await esperan(1);
      const b = Promise.resolve(segunda());
      await esperan(2);
      await freno.query('COMMIT');
      return await Promise.all([a, b]);
    } finally {
      await freno.end();
    }
  };
  const gana = (rs: { status: number; body: Record<string, unknown> }[], ok: number) =>
    expect(rs.map((r) => [r.status, r.body.codigo])).toEqual([[ok, undefined], [409, 'CELULAR_EN_USO']]);

  it('AC-8: dos cajas a la vez con el mismo número: una guarda y la otra recibe 409', async () => {
    let celular = nuevo();
    gana(await aLaVez(() => caja.post(`${V}/titulares`, persona(celular)), () => caja.post(`${V}/titulares`, persona(celular))), 201);

    const a = await alta(persona(nuevo()));
    celular = nuevo();
    gana(await aLaVez(() => caja.post(`${V}/titulares`, persona(celular)), () => caja.patch(`${V}/titulares/${a}`, { celular })), 201);

    const total = await totalDeAlta();
    const sin = await e.nuevoResidente('0000000000', 'Sin Telefono A La Vez');
    celular = nuevo();
    const conTag = borrador(celular, numeroTag());
    gana(await aLaVez(() => ticket(conTag, total), () => caja.post(`${V}/titulares/${sin}/completar`, { celular })), 201);
    expect(await celularDe(sin)).toBe('0000000000');
  });

  it('AC-9: la misma llave dos veces a la vez devuelve el mismo titular o ticket, nunca «en uso»', async () => {
    const cuerpo = persona(nuevo());
    const llave = randomUUID();
    const pedir = () => caja.post(`${V}/titulares`, cuerpo).set('Idempotency-Key', llave);
    const [x, y] = await aLaVez(pedir, pedir);
    expect([x.status, y.status, y.body.codigo]).toEqual([201, 201, undefined]);
    expect(y.body.id).toBe(x.body.id);

    const total = await totalDeAlta();
    const conTag = borrador(nuevo(), numeroTag());
    const otra = randomUUID();
    const [p, q] = await aLaVez(() => ticket(conTag, total, otra), () => ticket(conTag, total, otra));
    expect([p.status, q.status, q.body.codigo]).toEqual([201, 201, undefined]);
    expect(q.body.id).toBe(p.body.id);
  });

  describe('AC-11: importar', () => {
    let n = 0;
    const libro = async (filas: [string, string, string][]) => {
      const x = new ExcelJS.Workbook();
      const calles = x.addWorksheet('Calles');
      [['nombre', 'clave_corta'], ['Calle En Uso', 'USO']].forEach((f) => calles.addRow(f));
      const hoja = x.addWorksheet('Titulares');
      [['clave_externa', 'tipo', 'nombre', 'celular', 'calle', 'interior'], ...filas.map(([clave, nombre, celular]) => [clave, 'residente', nombre, celular, 'Calle En Uso', clave])].forEach((f) => hoja.addRow(f));
      const r = await caja.enviarArchivo(`${V}/importaciones`, Buffer.from(await x.xlsx.writeBuffer()), 'en-uso.xlsx');
      expect(r.status).toBeLessThan(300);
      return r.body as { id: string; advertencias: { fila: number; motivo: string }[] };
    };
    const confirmar = async (id: string) => expect((await caja.post(`${V}/importaciones/${id}/confirmar`)).status).toBe(200);
    const clave = () => `U84-${++n}`;
    const importado = async (celular: string) => {
      const c = clave();
      const id = await alta(persona(celular));
      await db.query('UPDATE titulares SET clave_externa = $2 WHERE id = $1', [id, c]);
      return { id, clave: c, celular };
    };
    const porClave = async (c: string) => (await uno('SELECT id, celular FROM titulares WHERE clave_externa = $1', [c])) as { id: string; celular: string };

    it('avisa y termina: nadie se liga a una cuenta que ya existía y quien tenía teléfono lo conserva', async () => {
      const portal = await conCuenta();
      const sinPortal = await importado(nuevo());
      const conSuyo = await importado(nuevo());
      const repetido = nuevo();
      const [deOtro, deSinPortal, uno1, dos2] = [clave(), clave(), clave(), clave()];
      const previa = await libro([
        [deOtro, 'Nueva Con Numero Del Portal', portal.celular], [deSinPortal, 'Nueva Comparte', sinPortal.celular],
        [conSuyo.clave, 'Ya Tenia Numero', portal.celular], [uno1, 'Repetido Uno', repetido], [dos2, 'Repetido Dos', repetido],
      ]);
      const motivos = previa.advertencias.map((a) => a.motivo);
      expect(motivos).toEqual(expect.arrayContaining([
        `El número ${portal.celular} ya está en uso: se importa con teléfono provisional. Captúralo en su ficha cuando esté libre.`,
        'Ese número ya está en uso: los dos titulares lo van a compartir.', 'Ese número ya está en uso: conserva el que ya tiene.',
      ]));
      expect(motivos.filter((m) => m === 'El número se repite en el archivo.')).toHaveLength(2);
      await confirmar(previa.id);
      expect([(await porClave(deOtro)).celular, (await porClave(deSinPortal)).celular, await celularDe(conSuyo.id), (await porClave(uno1)).celular, (await porClave(dos2)).celular])
        .toEqual(['0000000000', sinPortal.celular, conSuyo.celular, repetido, repetido]);
      expect(await ven(portal.celular)).toEqual([portal.id]);
    });

    it('lo vuelve a revisar al confirmar', async () => {
      const deAlta = nuevo();
      const conSuyo = await importado(nuevo());
      const tomado = nuevo();
      const c = clave();
      const previa = await libro([[c, 'Llega Antes El Portal', deAlta], [conSuyo.clave, 'Cambia', tomado]]);
      const portal = await alta(persona(deAlta));
      expect((await h.crear(deAlta)).status).toBe(200);
      await alta(persona(tomado));
      await confirmar(previa.id);
      expect([(await porClave(c)).celular, await celularDe(conSuyo.id)]).toEqual(['0000000000', conSuyo.celular]);
      expect(await ven(deAlta)).toEqual([portal]);
    });
  });
});
