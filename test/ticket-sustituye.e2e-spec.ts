import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { conDesde, escenarioHttp, esperarBloqueo, textoPdf } from './arnes';

/**
 * Spec 040, parte B: el ticket que sustituye a uno anulado (`sustituyeTicketId`). La liga no cambia montos, corte ni la regla de
 * anulación. Hoy 2026-12-05, mensualidad $90.00, porta TAG suelto.
 */
describe('ticket que sustituye a uno anulado (spec 040, parte B)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  const V = '/api/v1';
  let llave = 0;
  const tag = (n: string) => e.ids.tags[`norte:${n}`];
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'caja.norte', 'caja2.norte', 'caja.sur']);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
  });
  afterAll(async () => {
    await db.end();
    await e.cerrar();
  });

  type Ref = { id: string; folio: number; estado: string; puedeVerlo: boolean };
  type Creado = { id: string; folio: number; totalCentavos: number };
  /** El cuerpo de `POST /tickets` con el total de la vista previa (sin la liga) y su `desde`. */
  const cuerpo = async (u: string, borrador: object): Promise<object> => {
    const previa = await e.api(u).post(`${V}/cobro/vista-previa`, { metodo: 'efectivo', ...borrador });
    expect([previa.status, previa.body.codigo]).toEqual([200, undefined]);
    return conDesde(e.api(u), { metodo: 'efectivo', totalEsperadoCentavos: previa.body.totalCentavos, ...borrador });
  };
  const enviar = async (u: string, borrador: object, sustituyeTicketId?: string, key = `sus-${++llave}`) =>
    e.api(u).post(`${V}/tickets`, { ...(await cuerpo(u, borrador)), ...(sustituyeTicketId ? { sustituyeTicketId } : {}) }).set('Idempotency-Key', key);
  const cobrar = async (u: string, borrador: object, sustituyeTicketId?: string): Promise<Creado> => {
    const r = await enviar(u, borrador, sustituyeTicketId);
    expect([r.status, r.body.codigo]).toEqual([201, undefined]);
    return r.body;
  };
  const anular = async (id: string) => expect((await e.api('admin.demo').post(`${V}/tickets/${id}/solicitar-anulacion`, { motivo: 'se cobró mal', devolucion: { montoCentavos: 0 } })).body.estado).toBe('aprobada');
  const detalle = async (u: string, id: string) => (await e.api(u).get(`${V}/tickets/${id}`)).body as { estado: string; totalCentavos: number; sustituyeA: Ref | null; sustituidoPor: Ref | null };
  const pdf = async (id: string, formato: string) =>
    (await e.api('admin.demo').get(`${V}/tickets/${id}/pdf?formato=${formato}`).buffer(true).parse((res, cb) => {
      const trozos: Buffer[] = [];
      res.on('data', (c: Buffer) => trozos.push(c));
      res.on('end', () => cb(null, Buffer.concat(trozos)));
    })).body as Buffer;
  const mes = (titular: string, numero: string, meses = 1) => ({ titularId: e.ids.titulares[titular as 'ana'], renglones: [{ tagId: tag(numero), esquema: 'mensual', meses }] });
  const porta = (titular: string) => ({ titularId: e.ids.titulares[titular as 'ana'], renglones: [], extras: { portaTag: 1 } });
  const conteo = async () => (await db.query('SELECT (SELECT count(*)::int FROM tickets) AS tickets, (SELECT count(*)::int FROM titulares) AS titulares, (SELECT sum(siguiente)::int FROM series_folio) AS folios')).rows[0];

  it('B1 a B4: el nuevo dice a cuál sustituye y el anulado por cuál; mismos montos; bitácora, historial y PDF (80 mm y carta) con el folio', async () => {
    const uno = await cobrar('caja.norte', mes('ana', '10000003', 2));
    expect(await detalle('caja.norte', uno.id)).toMatchObject({ sustituyeA: null, sustituidoPor: null });
    await anular(uno.id);
    const anuladoAntes = { mm: await pdf(uno.id, '80mm'), carta: await pdf(uno.id, 'carta') };

    const dos = await cobrar('caja.norte', mes('ana', '10000003', 2), uno.id);
    expect(dos.totalCentavos).toBe(uno.totalCentavos);
    expect(await detalle('caja.norte', dos.id)).toMatchObject({ sustituyeA: { id: uno.id, folio: uno.folio, estado: 'anulado', puedeVerlo: true }, sustituidoPor: null });
    expect(await detalle('caja.norte', uno.id)).toMatchObject({ estado: 'anulado', totalCentavos: uno.totalCentavos, sustituyeA: null, sustituidoPor: { id: dos.id, folio: dos.folio, estado: 'vigente', puedeVerlo: true } });

    const log = await e.api('admin.demo').get(`${V}/bitacora?entidad=ticket&entidadId=${dos.id}`);
    expect(log.body.items[0]).toMatchObject({ accion: 'crear', despues: { folio: dos.folio, sustituyeA: { ticketId: uno.id, folio: uno.folio } } });
    const frases = (await e.api('admin.demo').get(`${V}/titulares/${e.ids.titulares.ana}/historial?tipo=tickets`)).body.items.map((x: { frase: string }) => x.frase);
    expect(frases).toEqual([`Ticket ${dos.folio} emitido, sustituye al ticket ${uno.folio} y usa $180.00 de él`, `Ticket ${uno.folio} anulado, sin devolución`, `Ticket ${uno.folio} emitido`]);

    // El renglón va justo debajo del Folio y antes de los datos del titular (diseños 16 y 17).
    for (const f of ['80mm', 'carta']) expect(textoPdf(await pdf(dos.id, f))).toContain(`Folio${dos.folio}Sustituye al ticket${uno.folio}Nombre`);
    // Spec 043: el anulado no cambia hasta tener sustituto; entonces dice cuál es.
    for (const [f, antes] of [['80mm', anuladoAntes.mm], ['carta', anuladoAntes.carta]] as [string, Buffer][]) {
      expect(textoPdf(antes)).not.toMatch(/sustitu/i);
      expect(textoPdf(await pdf(uno.id, f))).toContain(`Folio${uno.folio}Sustituido por el ticket${dos.folio}`);
    }
  });

  it('B5: a lo más un sustituto; si el sustituto se anula, el nuevo sustituye a ese (cadena), no al primero', async () => {
    const uno = await cobrar('caja.norte', mes('jose', '10000004'));
    await anular(uno.id);
    const dos = await cobrar('caja.norte', mes('jose', '10000004'), uno.id);
    const ya = (estado: string) => ({ sustituidoPor: { id: dos.id, folio: dos.folio, estado, puedeVerlo: true } });
    const vigente = await enviar('caja.norte', mes('jose', '10000004'), uno.id);
    expect([vigente.status, vigente.body.codigo, vigente.body.mensaje, vigente.body.detalles]).toEqual([409, 'TICKET_YA_SUSTITUIDO', `El ticket ${uno.folio} ya lo sustituyó el ticket ${dos.folio}.`, ya('vigente')]);
    await anular(dos.id);
    const anulado = await enviar('caja.norte', mes('jose', '10000004'), uno.id);
    expect([anulado.status, anulado.body.codigo, anulado.body.detalles]).toEqual([409, 'TICKET_YA_SUSTITUIDO', ya('anulado')]);
    const previa = await e.api('caja.norte').post(`${V}/cobro/vista-previa`, { metodo: 'efectivo', ...mes('jose', '10000004'), sustituyeTicketId: uno.id });
    expect([previa.status, previa.body.codigo, previa.body.detalles]).toEqual([409, 'TICKET_YA_SUSTITUIDO', ya('anulado')]);
    const tres = await cobrar('caja.norte', mes('jose', '10000004'), dos.id);
    expect(await detalle('caja.norte', dos.id)).toMatchObject({ sustituyeA: { id: uno.id }, sustituidoPor: { id: tres.id, folio: tres.folio } });
  });

  it('rechazos: 404, 400 con titular nuevo, 422 titulares distintos y 422 no anulado; ninguno deja ticket, titular ni gasta folio', async () => {
    const vigente = await cobrar('caja.norte', porta('maria'));
    const anulado = await cobrar('caja.norte', porta('maria'));
    await anular(anulado.id);
    const antes = await conteo();
    const forma = (r: { status: number; body: { codigo: string; detalles?: object; campos?: { campo: string }[] } }) => [r.status, r.body.codigo, r.body.detalles ?? r.body.campos?.map((c) => c.campo)];

    expect(forma(await enviar('caja.norte', porta('maria'), randomUUID()))).toEqual([404, 'NO_ENCONTRADO', undefined]);
    expect(forma(await enviar('caja.norte', porta('maria'), vigente.id))).toEqual([422, 'TICKET_NO_SUSTITUIBLE', { folio: vigente.folio, estado: 'vigente' }]);
    expect(forma(await enviar('caja.norte', porta('ana'), anulado.id))).toEqual([422, 'TITULARES_DISTINTOS', { folio: anulado.folio, titularId: e.ids.titulares.maria }]);
    const nuevo = { alta: { titular: { tipo: 'personal_especial', nombre: 'Persona Demo', celular: '8710000177', dependenciaMotivo: 'Vigilancia Demo' }, tags: [] }, renglones: [], extras: { portaTag: 1 } };
    expect(forma(await enviar('caja.norte', nuevo, anulado.id))).toEqual([400, 'VALIDACION', ['sustituyeTicketId']]);
    expect(forma(await e.api('caja.norte').post(`${V}/tickets`, { ...(await cuerpo('caja.norte', porta('maria'))), sustituyeTicketId: 'x' }).set('Idempotency-Key', 'sus-x'))).toEqual([400, 'VALIDACION', ['sustituyeTicketId']]);
    // La vista previa recibe la liga y da los mismos rechazos; con una válida, la misma cuenta que sin ella.
    const previa = (borrador: object, sustituyeTicketId?: string) => e.api('caja.norte').post(`${V}/cobro/vista-previa`, { metodo: 'efectivo', ...borrador, ...(sustituyeTicketId ? { sustituyeTicketId } : {}) });
    expect(forma(await previa(porta('maria'), randomUUID()))).toEqual([404, 'NO_ENCONTRADO', undefined]);
    expect(forma(await previa(porta('maria'), vigente.id))).toEqual([422, 'TICKET_NO_SUSTITUIBLE', { folio: vigente.folio, estado: 'vigente' }]);
    expect(forma(await previa(porta('ana'), anulado.id))).toEqual([422, 'TITULARES_DISTINTOS', { folio: anulado.folio, titularId: e.ids.titulares.maria }]);
    expect(forma(await previa(nuevo, anulado.id))).toEqual([400, 'VALIDACION', ['sustituyeTicketId']]);
    const [con, sin] = [await previa(porta('maria'), anulado.id), await previa(porta('maria'))];
    // Spec 043: la misma cuenta que sin ella, más lo del saldo.
    expect([con.status, con.body]).toEqual([200, { ...sin.body, saldoAFavorCentavos: 3000, saldoAplicadoCentavos: 3000, porCobrarCentavos: 0, porDevolverCentavos: 0, saldoVenceEn: expect.any(String) }]);
    expect(await conteo()).toEqual(antes);
  });

  it('un ticket de otra privada es 404, aunque esté anulado', async () => {
    const { rows } = await db.query("SELECT id, titular_id FROM tickets WHERE estado = 'anulado' AND privada_id = $1 LIMIT 1", [e.ids.privadas.norte]);
    const { rows: sur } = await db.query("SELECT id FROM titulares WHERE privada_id = $1 AND estado = 'activo' LIMIT 1", [e.ids.privadas.sur]);
    const r = await enviar('caja.sur', { titularId: sur[0].id, renglones: [], extras: { portaTag: 1 } }, rows[0].id);
    expect([r.status, r.body.codigo]).toEqual([404, 'NO_ENCONTRADO']);
  });

  it('un cajero no ve los tickets de otro: la liga trae folio y estado con puedeVerlo en false; el administrador ve los dos', async () => {
    const uno = await cobrar('caja.norte', porta('ana'));
    await anular(uno.id);
    const dos = await cobrar('caja2.norte', porta('ana'), uno.id);
    expect((await detalle('caja2.norte', dos.id)).sustituyeA).toEqual({ id: uno.id, folio: uno.folio, estado: 'anulado', puedeVerlo: false });
    expect((await detalle('caja.norte', uno.id)).sustituidoPor).toEqual({ id: dos.id, folio: dos.folio, estado: 'vigente', puedeVerlo: false });
    expect([(await detalle('admin.demo', dos.id)).sustituyeA?.puedeVerlo, (await detalle('admin.demo', uno.id)).sustituidoPor?.puedeVerlo]).toEqual([true, true]);
    expect((await e.api('caja2.norte').get(`${V}/tickets/${uno.id}`)).status).toBe(404);
  });

  it('la misma llave devuelve el mismo ticket, sin chocar con «ya sustituido»; con otra llave, 409', async () => {
    const uno = await cobrar('caja.norte', mes('ana', '10000003'));
    await anular(uno.id);
    const envio = { ...(await cuerpo('caja.norte', mes('ana', '10000003'))), sustituyeTicketId: uno.id };
    const mandar = (key: string) => e.api('caja.norte').post(`${V}/tickets`, envio).set('Idempotency-Key', key);
    const primera = await mandar('sus-igual');
    const segunda = await mandar('sus-igual');
    expect([primera.status, segunda.status, segunda.body.id]).toEqual([201, 201, primera.body.id]);
    const otra = await mandar('sus-otra');
    expect([otra.status, otra.body.codigo]).toEqual([409, 'TICKET_YA_SUSTITUIDO']);
  });

  /** Retiene lo que da `sql` desde otra conexión, lanza las dos peticiones, espera a que las dos queden esperando y suelta. */
  const aLaVez = async (sql: string, params: unknown[], mandar: ((key: string) => PromiseLike<{ status: number; body: { id: string; codigo?: string } }>), llaves: [string, string]) => {
    await db.query('BEGIN');
    let enCurso: Promise<{ status: number; body: { id: string; codigo?: string } }>[] = [];
    try {
      await db.query(sql, params);
      enCurso = llaves.map((k) => Promise.resolve(mandar(k)));
      await esperarBloqueo(db, 2);
    } finally {
      await db.query('COMMIT');
    }
    return Promise.all(enCurso);
  };

  it('a la vez, sobre el mismo TAG: con la misma llave salen 201 y el mismo ticket; con llaves distintas, un 201 y un 409 TICKET_YA_SUSTITUIDO', async () => {
    for (const igual of [true, false]) {
      const uno = await cobrar('caja.norte', mes('jardines', '10000010'));
      await anular(uno.id);
      const envio = { ...(await cuerpo('caja.norte', mes('jardines', '10000010'))), sustituyeTicketId: uno.id };
      const mandar = (key: string) => e.api('caja.norte').post(`${V}/tickets`, envio).set('Idempotency-Key', key);
      const r = await aLaVez('SELECT 1 FROM tags WHERE id = $1 FOR UPDATE', [tag('10000010')], mandar, igual ? ['sus-par', 'sus-par'] : ['sus-a', 'sus-b']);
      if (igual) expect([r[0].status, r[1].status, r[0].body.id === r[1].body.id]).toEqual([201, 201, true]);
      else expect(r.map((x) => [x.status, x.body.codigo]).sort()).toEqual([[201, undefined], [409, 'TICKET_YA_SUSTITUIDO']]);
      expect((await db.query('SELECT count(*)::int AS n FROM tickets WHERE sustituye_ticket_id = $1', [uno.id])).rows[0].n).toBe(1);
      const vivo = (await db.query('SELECT id FROM tickets WHERE sustituye_ticket_id = $1', [uno.id])).rows[0].id as string;
      await anular(vivo);
    }
  });

  it('a la vez y sin TAG en común (solo porta TAG), decide el índice único: un 201 y un 409; por la llave repetida sigue siendo SOLICITUD_EN_CURSO', async () => {
    for (const [llaves, codigo] of [[['sus-c', 'sus-d'], 'TICKET_YA_SUSTITUIDO'], [['sus-e', 'sus-e'], 'SOLICITUD_EN_CURSO']] as [[string, string], string][]) {
      const uno = await cobrar('caja.norte', porta('maria'));
      await anular(uno.id);
      const envio = { ...(await cuerpo('caja.norte', porta('maria'))), sustituyeTicketId: uno.id };
      const mandar = (key: string) => e.api('caja.norte').post(`${V}/tickets`, envio).set('Idempotency-Key', key);
      const r = await aLaVez("SELECT 1 FROM series_folio WHERE privada_id = $1 AND serie = 'ticket' FOR UPDATE", [e.ids.privadas.norte], mandar, llaves);
      expect(r.map((x) => [x.status, x.body.codigo]).sort()).toEqual([[201, undefined], [409, codigo]]);
    }
  });
});
