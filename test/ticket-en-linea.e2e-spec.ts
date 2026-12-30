import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import { conContexto } from '../src/db/contexto';
import { ContextoSolicitud } from '../src/db/contexto-solicitud';
import { CobroService, type TicketACrear } from '../src/modulos/cobro/cobro.service';
import { escenarioHttp, textoPdf } from './arnes';
import { conCajaInicial, contando } from './escenarios/corte';

/**
 * Spec 020 F2, T-1: el ticket que cobra el sistema (la pasarela de pago en línea), sin cajero y con método `en_linea`.
 * - El esquema exige exactamente un autor (`tickets_autor_ck`) y amarra `en_linea` al autor de sistema (`tickets_en_linea_ck`).
 * - `CobroService.crear` en el contexto de escritura del sistema (`ejecutarAutorSistema`) lo firma la pasarela: ticket y bitácora.
 * - La caja y la configuración de la privada no aceptan `en_linea` (`METODOS_CAJA`): 400.
 * - La lista, el detalle y el PDF de la caja aguantan el ticket sin cajero («En línea»); el corte (011) y el reporte (012) lo cuentan.
 * Datos sintéticos de F1; hoy = 2026-12-05 (KEYLOOP_HOY). Las pruebas van en orden.
 */
describe('ticket cobrado en línea, sin cajero (spec 020 F2, T-1)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  const V = '/api/v1';
  const DIA = '2026-12-04';
  let norte: string;
  let empresa: string;
  let tz: string;
  let ticketA: { id: string; folio: number; totalCentavos: number };

  /** Cobra `d` como lo hará la confirmación de un pago: rol `pasarela` y `ejecutarAutorSistema`, sin sesión del panel. */
  const enPasarela = async (titularId: string, tagId: string, llave: string) => {
    const ds = e.app.get(DataSource);
    const contexto = e.app.get(ContextoSolicitud);
    const cobro = e.app.get(CobroService);
    const borrador = { titularId, renglones: [{ tagId, esquema: 'mensual' as const, meses: 1 }], metodo: 'en_linea' as const };
    return conContexto(ds, { empresaId: empresa, privadas: [norte], privadaId: norte, rol: 'pasarela' }, (m) =>
      contexto.ejecutarAutorSistema(m, { empresaId: empresa, privadaId: norte, autor: 'pasarela' }, async () => {
        const previa = await cobro.vistaPrevia(borrador as never);
        return cobro.crear({ ...borrador, totalEsperadoCentavos: previa.totalCentavos } as TicketACrear, llave);
      }),
    ) as Promise<{ id: string; folio: number; totalCentavos: number }>;
  };
  /** Pasa el ticket a la hora local `hora` de `DIA` (la pasarela escribe con `now()`; el corte filtra por día local). */
  const alDia = (id: string, hora: string) => db.query(`UPDATE tickets SET creado_en = ($1::timestamp AT TIME ZONE $2) WHERE id = $3`, [`${DIA} ${hora}`, tz, id]);
  const binario = (u: string, url: string) => e.api(u).get(url).buffer(true).parse((res, cb) => {
    const trozos: Buffer[] = [];
    res.on('data', (c: Buffer) => trozos.push(c));
    res.on('end', () => cb(null, Buffer.concat(trozos)));
  });
  /** INSERT crudo de un ticket con el autor y el método dados (para los CHECK); revierte siempre. */
  const insertar = async (cajeroId: string | null, autorSistema: string | null, metodo: string) => {
    await db.query('BEGIN');
    try {
      await db.query(
        `INSERT INTO tickets (empresa_id, privada_id, folio, estado, titular_id, cajero_id, autor_sistema, tarifa_id, metodo, subtotal_centavos, extras_centavos, base_iva_centavos, iva_centavos, total_centavos, idempotency_key)
         SELECT $1, $2, 990001, 'vigente', $3, $4, $5, t.id, $6, 9000, 0, 9000, 0, 9000, gen_random_uuid()::text FROM tarifas t WHERE t.privada_id = $2 LIMIT 1`,
        [empresa, norte, e.ids.titulares.ana, cajeroId, autorSistema, metodo],
      );
    } finally {
      await db.query('ROLLBACK');
    }
  };

  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte']);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
    norte = e.ids.privadas.norte;
    empresa = e.ids.empresas.innovaccess;
    tz = (await db.query('SELECT zona_horaria FROM privadas WHERE id = $1', [norte])).rows[0].zona_horaria;
  });
  afterAll(async () => {
    await db?.end();
    await e?.cerrar();
  });

  it('esquema (discriminante): exactamente un autor, y en_linea si y solo si lo escribió el sistema', async () => {
    const cajero = e.ids.usuarios['caja.norte'];
    await expect(insertar(null, null, 'efectivo')).rejects.toThrow(/tickets_autor_ck/);
    await expect(insertar(cajero, 'pasarela', 'en_linea')).rejects.toThrow(/tickets_autor_ck/);
    await expect(insertar(cajero, null, 'en_linea')).rejects.toThrow(/tickets_en_linea_ck/);
    await expect(insertar(null, 'pasarela', 'tarjeta')).rejects.toThrow(/tickets_en_linea_ck/);
    await expect(insertar(null, 'otro', 'en_linea')).rejects.toThrow(/tickets_autor_sistema_ck/);
    await expect(insertar(cajero, null, 'cheque')).rejects.toThrow(/tickets_metodo_ck/);
    await expect(insertar(null, 'pasarela', 'en_linea')).resolves.toBeUndefined();
    await expect(insertar(cajero, null, 'efectivo')).resolves.toBeUndefined();
    // La bitácora admite la pasarela como autor de sistema; un autor desconocido no.
    const bitacora = (autor: string) => db.query(
      "INSERT INTO bitacora (empresa_id, privada_id, usuario_id, autor_sistema, entidad, entidad_id, accion) VALUES ($1, $2, NULL, $3, 'ticket', 'x', 'crear')",
      [empresa, norte, autor],
    );
    await db.query('BEGIN');
    try {
      await expect(bitacora('pasarela')).resolves.toBeDefined();
    } finally {
      await db.query('ROLLBACK');
    }
    await expect(bitacora('otro')).rejects.toThrow(/bitacora_autor_sistema_ck/);
  });

  it('AC-22/AC-23: la caja y la configuración de la privada no aceptan en_linea (400) y nada cambia', async () => {
    const borrador = { titularId: e.ids.titulares.ana, renglones: [{ tagId: e.ids.tags['norte:10000003'], esquema: 'mensual', meses: 1 }], metodo: 'en_linea' };
    const previa = await e.api('caja.norte').post(`${V}/cobro/vista-previa`, borrador);
    expect([previa.status, previa.body.codigo]).toEqual([400, 'VALIDACION']);
    const ticket = await e.api('caja.norte').post(`${V}/tickets`, { ...borrador, totalEsperadoCentavos: 9000 }).set('Idempotency-Key', 'caja-en-linea');
    expect([ticket.status, ticket.body.codigo]).toEqual([400, 'VALIDACION']);
    for (const metodosPago of [{ activos: ['efectivo', 'en_linea'], porOmision: 'efectivo' }, { activos: ['efectivo'], porOmision: 'en_linea' }]) {
      expect((await e.api('admin.demo').patch(`${V}/configuracion`, { metodosPago })).status).toBe(400);
    }
    expect((await db.query("SELECT count(*)::int AS n FROM tickets WHERE metodo = 'en_linea' OR idempotency_key = 'caja-en-linea'")).rows[0].n).toBe(0);
    expect((await db.query('SELECT metodos_pago_activos FROM privadas WHERE id = $1', [norte])).rows[0].metodos_pago_activos).not.toContain('en_linea');
  });

  it('AC-9 (parcial, sin Openpay): CobroService.crear con la pasarela deja el ticket sin cajero, firmado por el sistema, y es idempotente', async () => {
    const llave = `en_linea:${randomUUID()}`;
    ticketA = await enPasarela(e.ids.titulares.ana, e.ids.tags['norte:10000003'], llave);
    const fila = (await db.query('SELECT cajero_id, autor_sistema, metodo, referencia, creado_por, idempotency_key FROM tickets WHERE id = $1', [ticketA.id])).rows[0];
    expect(fila).toEqual({ cajero_id: null, autor_sistema: 'pasarela', metodo: 'en_linea', referencia: null, creado_por: null, idempotency_key: llave });
    expect((await db.query('SELECT pagado_hasta::text AS p, actualizado_por FROM tags WHERE id = $1', [e.ids.tags['norte:10000003']])).rows[0]).toEqual({ p: '2027-01-01', actualizado_por: null });
    const bitacora = (await db.query("SELECT usuario_id, autor_sistema, despues->>'metodo' AS metodo FROM bitacora WHERE entidad = 'ticket' AND entidad_id = $1", [ticketA.id])).rows;
    expect(bitacora).toEqual([{ usuario_id: null, autor_sistema: 'pasarela', metodo: 'en_linea' }]);
    // La misma llave devuelve el mismo ticket (dos confirmaciones del mismo pago dan un solo ticket).
    expect((await enPasarela(e.ids.titulares.ana, e.ids.tags['norte:10000003'], llave)).id).toBe(ticketA.id);
    expect((await db.query('SELECT count(*)::int AS n FROM tickets WHERE idempotency_key = $1', [llave])).rows[0].n).toBe(1);
    await alDia(ticketA.id, '10:00');
  });

  it('el historial del titular muestra la entrada de la pasarela con autor «sistema»', async () => {
    const r = await e.api('super.norte').get(`${V}/bitacora?entidad=ticket&entidadId=${ticketA.id}`);
    expect(r.status).toBe(200);
    expect(r.body.items.map((x: { autor: string; usuarioId: string | null }) => [x.autor, x.usuarioId])).toEqual([['sistema', null]]);
  });

  it('lista, detalle y PDF de la caja: «En línea» en lugar del cajero; el cajero no lo ve como suyo', async () => {
    const lista = await e.api('super.norte').get(`${V}/tickets`);
    expect(lista.status).toBe(200);
    const item = lista.body.items.find((x: { id: string }) => x.id === ticketA.id);
    expect(item).toMatchObject({ cajeroId: null, cajeroNombre: 'En línea', autor: 'sistema', metodo: 'en_linea', totalCentavos: ticketA.totalCentavos });
    expect(lista.body.items.filter((x: { autor: string }) => x.autor === 'usuario').every((x: { cajeroId: string | null }) => x.cajeroId !== null)).toBe(true);
    const deCaja = await e.api('caja.norte').get(`${V}/tickets`);
    expect(deCaja.body.items.map((x: { id: string }) => x.id)).not.toContain(ticketA.id);
    expect((await e.api('caja.norte').get(`${V}/tickets/${ticketA.id}`)).status).toBe(404);

    const detalle = await e.api('super.norte').get(`${V}/tickets/${ticketA.id}`);
    expect([detalle.status, detalle.body.cajero, detalle.body.autor, detalle.body.metodo]).toEqual([200, null, 'sistema', 'en_linea']);

    const pdf = await binario('super.norte', `${V}/tickets/${ticketA.id}/pdf`);
    expect([pdf.status, pdf.headers['content-type']]).toEqual([200, 'application/pdf']);
    const texto = textoPdf(pdf.body as Buffer);
    expect(texto).toContain('Pago en línea');
    expect(texto).toContain('En línea');
    expect(texto).not.toContain('Cajero:');
  });

  it('AC-13/AC-19 (discriminante): el corte del día con en_linea responde 200, lo congela en el snapshot y uno posterior sale con efecto 0', async () => {
    const abierto = await e.api('admin.demo').get(`${V}/cierres/dia?fecha=${DIA}`);
    expect([abierto.status, abierto.body.estado, abierto.body.efectivoCobradoCentavos, abierto.body.ticketsEfectivo]).toEqual([200, 'abierto', 0, 0]);
    const cierre = await e.api('admin.demo').post(`${V}/cierres`, contando(await conCajaInicial(db, norte, { fecha: DIA, saldoInicialCentavos: 10_000, esperadoCentavos: 10_000, contadoCentavos: 10_000, retiroBancoCentavos: 0 })));
    expect([cierre.status, cierre.body.estado]).toEqual([201, 'cerrado']);
    const resumen = (await db.query('SELECT resumen FROM cierres_caja WHERE privada_id = $1 AND fecha = $2', [norte, DIA])).rows[0].resumen;
    expect(resumen.porMetodo.en_linea).toEqual({ tickets: 1, centavos: ticketA.totalCentavos });
    expect(resumen.porMetodo.efectivo).toEqual({ tickets: 0, centavos: 0 });

    // Un pago en línea que se aplica después del cierre (H9): no es conflicto; sale como movimiento posterior sin efecto en la caja.
    const tarde = await enPasarela(e.ids.titulares.maria, e.ids.tags['norte:10000001'], `en_linea:${randomUUID()}`);
    await alDia(tarde.id, '22:30');
    const cerrado = await e.api('admin.demo').get(`${V}/cierres/dia?fecha=${DIA}`);
    expect(cerrado.status).toBe(200);
    expect(cerrado.body.movimientosPosteriores).toEqual([expect.objectContaining({ tipo: 'ticket_cobrado', folio: tarde.folio, metodo: 'en_linea', montoCentavos: tarde.totalCentavos, efectoCentavos: 0 })]);
  });

  it('AC-20: el reporte de cierre y su PDF muestran «En línea» (nunca activo: solo porque hubo tickets)', async () => {
    const r = await e.api('super.norte').get(`${V}/reportes/cierre?fecha=${DIA}`);
    expect(r.status).toBe(200);
    expect(r.body.metodos.at(-1)).toBe('en_linea');
    const total = (await db.query("SELECT sum(total_centavos)::int AS s FROM tickets WHERE privada_id = $1 AND metodo = 'en_linea' AND estado = 'vigente'", [norte])).rows[0].s;
    expect(r.body.resultados.dia.filas.at(-1)).toEqual({ etiqueta: 'en_linea', valores: [total, 0], total });
    expect(r.body.formaDePago.dia.segmentos.at(-1)).toMatchObject({ metodo: 'en_linea', centavos: total });
    expect(r.body.recaudacionDiaria.total.enLineaCentavos).toBe(total);
    const pdf = await binario('super.norte', `${V}/reportes/cierre/pdf?fecha=${DIA}`);
    expect(pdf.status).toBe(200);
    expect(textoPdf(pdf.body as Buffer)).toContain('En línea');
  });
});
