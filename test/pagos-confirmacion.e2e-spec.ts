import request from 'supertest';
import { CONTRASENA_F1R, CUERPO_PAGAR, WEBHOOK_PRUEBA, appResidente, clienteResidenteWeb, cookieResidente, entrar, escenarioResidente } from './arnes';
import { openpayFalso, type OperacionFalsa } from './openpay-falso';
import { CELULARES_F1R } from '../src/db/semillas-f1r';
import { PagosDb } from '../src/db/pagos';
import { BarridoPagos } from '../src/modulos/pagos/barrido';

const R = '/api/v1/residente';
const WEBHOOK = '/api/v1/pasarela/openpay/notificaciones';
const BASIC = `Basic ${Buffer.from(`${WEBHOOK_PRUEBA.usuario}:${WEBHOOK_PRUEBA.clave}`).toString('base64')}`;
const IP = '198.51.100.60';

type Escenario = Awaited<ReturnType<typeof escenarioResidente>>;
type Falso = ReturnType<typeof openpayFalso>;

/**
 * Lo común de las pruebas de la confirmación (spec 020 F2, T-3): María (F1-R, por TAG) debe 10000001 y 10000002 ($360.00); hoy =
 * 2026-12-05. Cada pago se crea por el Pagar real con la pasarela falsa (que lleva el estado de los cargos «en Openpay»).
 */
function piezas(f: Falso) {
  let e!: Escenario;
  let maria = '';
  let pagadoOriginal: { id: string; pagado_hasta: string | null }[] = [];
  /** Cuántas veces una llamada a la pasarela vio una transacción de la app abierta (H6: siempre 0), por operación. */
  const sondas: { op: OperacionFalsa; enTransaccion: number }[] = [];
  let sondear = true;

  const p = {
    get e() {
      return e;
    },
    sondas,
    /** Apaga la sonda en las pruebas de carrera (ahí otra petición puede estar legítimamente en un tramo mientras una espera a Openpay). */
    sondear: (x: boolean) => (sondear = x),
    async iniciar() {
      e = await escenarioResidente({ pasarela: f.pasarela });
      await e.admin.query('UPDATE privadas SET pagos_en_linea_activo = true WHERE id = $1', [e.ids.privadas.norte]);
      const r = await clienteResidenteWeb(e.app, undefined, IP).post(`${R}/sesion`, { celular: CELULARES_F1R.maria, contrasena: CONTRASENA_F1R });
      maria = cookieResidente(r) as string;
      pagadoOriginal = (await e.admin.query('SELECT id, pagado_hasta::text AS pagado_hasta FROM tags WHERE titular_id = $1', [e.ids.titulares.maria])).rows;
      // H6 / AC-27 en la T-3: durante cualquier llamada a Openpay (crear, consultar, buscar, reembolsar) ningún backend de la app está «idle in
      // transaction»: ninguna confirmación retiene una transacción durante el HTTP.
      f.durante = async (op) => {
        if (!sondear) return;
        const { rows } = await e.admin.query(
          "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND usename = 'keyloop_app' AND state LIKE 'idle in transaction%'",
        );
        sondas.push({ op, enTransaccion: rows[0].n });
      };
    },
    web: () => e.web(maria, IP),
    /** Pagar de María (cierra antes sus abiertos, le devuelve su adeudo original y libera el límite por hora); devuelve el id del pago. */
    async pagar(llave: string): Promise<string> {
      await e.admin.query("UPDATE pagos_en_linea SET estado = 'rechazado', actualizado_en = now() WHERE titular_id = $1 AND estado IN ('creando', 'pendiente')", [e.ids.titulares.maria]);
      await p.restaurarAdeudo();
      await p.liberarLimite();
      const r = await p.web().post(`${R}/pagos`, CUERPO_PAGAR).set('Idempotency-Key', llave);
      if (r.status !== 201) throw new Error(`Pagar ${llave}: ${r.status} ${JSON.stringify(r.body)}`);
      return r.body.id as string;
    },
    /** Cuántos TAGs de María tienen hoy un pagado hasta distinto del original. */
    movidos: async () => {
      const ahora = new Map((await e.admin.query('SELECT id, pagado_hasta::text AS pagado_hasta FROM tags WHERE titular_id = $1', [e.ids.titulares.maria])).rows.map((t: { id: string; pagado_hasta: string }) => [t.id, t.pagado_hasta]));
      return pagadoOriginal.filter((t) => ahora.get(t.id) !== t.pagado_hasta).length;
    },
    restaurarAdeudo: async () => {
      for (const t of pagadoOriginal) await e.admin.query('UPDATE tags SET pagado_hasta = $2, actualizado_en = now() WHERE id = $1', [t.id, t.pagado_hasta]);
    },
    /**
     * Saca del último día (Q11, 10 por día) los pagos de María sin sacarlos de la ventana del barrido (48 h). `creado_en` es congelado
     * (trigger `pagos_en_linea_congelado`): solo como superusuario con `session_replication_role = replica`.
     */
    liberarLimite: () => p.sinTrigger("UPDATE pagos_en_linea SET creado_en = creado_en - interval '25 hours' WHERE titular_id = $1 AND creado_en > now() - interval '1 day'", [e.ids.titulares.maria]),
    async sinTrigger(sql: string, params: unknown[]) {
      await e.admin.query('BEGIN');
      try {
        await e.admin.query('SET LOCAL session_replication_role = replica');
        await e.admin.query(sql, params);
        await e.admin.query('COMMIT');
      } catch (x) {
        await e.admin.query('ROLLBACK');
        throw x;
      }
    },
    /** S9: quita el freno de 5 s de un pago (para la siguiente confirmación de la misma prueba). */
    soltarFreno: (id: string) => e.admin.query('UPDATE pagos_en_linea SET consultado_en = NULL WHERE id = $1', [id]),
    webhook: (cuerpo: object, auth: string | null = BASIC) => {
      let r = request(e.app.getHttpServer()).post(WEBHOOK);
      if (auth) r = r.set('Authorization', auth);
      return r.send(cuerpo);
    },
    /** Una notificación de Openpay: el cuerpo dice lo que quiera (pagado, por un monto enorme); solo cuentan el tipo y los ids. */
    evento: (cargoId: string, ordenId?: string, tipo = 'charge.succeeded') => ({
      type: tipo, event_date: '2026-12-05T12:00:00-06:00',
      transaction: { id: cargoId, order_id: ordenId, status: 'completed', amount: 999999, currency: 'MXN', method: 'card', card: { card_number: '411111XXXXXX1111', holder_name: 'María Ejemplo' } },
    }),
    pago: async (id: string) =>
      (await e.admin.query(
        'SELECT estado, cargo_id, ticket_id, motivo, autorizacion, pagado_en IS NOT NULL AS pagado, reembolso_id, reembolso_intentos, reembolso_error, total_centavos::int AS total FROM pagos_en_linea WHERE id = $1',
        [id],
      )).rows[0],
    ticketsDe: async (id: string) => (await e.admin.query("SELECT id, folio, metodo, cajero_id, autor_sistema, total_centavos::int AS total, referencia FROM tickets WHERE idempotency_key = 'en_linea:' || $1", [id])).rows,
    bitacoraDe: async (id: string) =>
      (await e.admin.query("SELECT accion, usuario_id, autor_sistema, despues FROM bitacora WHERE entidad = 'pago' AND entidad_id = $1 ORDER BY id", [id])).rows,
    consultasDe: (cargoId: string) => f.consultas.filter((c) => c === cargoId).length,
  };
  return p;
}

describe('pago en línea: webhook y confirmación (spec 020 F2, T-3)', () => {
  const f = openpayFalso();
  const p = piezas(f);
  let pago1 = '';
  let cargo1 = '';

  beforeAll(() => p.iniciar());
  afterAll(async () => {
    await p.e?.cerrar();
  });

  it('AC-8: sin Basic o con Basic incorrecto es 401 y no consulta a Openpay; con el Basic correcto y sin Origin, 200', async () => {
    pago1 = await p.pagar('c-1');
    cargo1 = f.cargoDe(pago1).id;
    const malos = [null, `Basic ${Buffer.from(`${WEBHOOK_PRUEBA.usuario}:otra`).toString('base64')}`, `Basic ${Buffer.from(`otro:${WEBHOOK_PRUEBA.clave}`).toString('base64')}`, `Bearer ${WEBHOOK_PRUEBA.clave}`];
    for (const auth of malos) {
      const r = await p.webhook(p.evento(cargo1, pago1), auth);
      expect([auth, r.status, r.body.codigo]).toEqual([auth, 401, 'NO_AUTENTICADO']);
    }
    expect(p.consultasDe(cargo1)).toBe(0);
    // La verificación del alta del webhook (sin Origin, como Openpay) responde 200.
    const v = await p.webhook({ type: 'verification', verification_code: 'abc123XYZ' });
    expect(v.status).toBe(200);
  });

  it('con PAGOS_EN_LINEA_MODO apagado el webhook no existe (404)', async () => {
    const apagada = await appResidente(p.e.base.urlApp);
    try {
      const r = await request(apagada.app.getHttpServer()).post(WEBHOOK).set('Authorization', BASIC).send(p.evento(cargo1, pago1));
      expect(r.status).toBe(404);
    } finally {
      await apagada.app.close();
    }
  });

  it('AC-7: un cargo que no es nuestro, un tipo desconocido o un cuerpo raro: 200 y ningún GET a Openpay', async () => {
    const antes = f.consultas.length;
    for (const cuerpo of [p.evento('trdesconocido'), p.evento('trdesconocido', '00000000-0000-4000-8000-000000000000'), { type: 'payout.created', transaction: { id: cargo1 } }, { type: 'charge.succeeded' }, {}, { type: 'charge.succeeded', transaction: { id: '../x' } }]) {
      const r = await p.webhook(cuerpo);
      expect([JSON.stringify(cuerpo), r.status]).toEqual([JSON.stringify(cuerpo), 200]);
    }
    expect(f.consultas.length).toBe(antes);
  });

  it('AC-6 (discriminante): el webhook dice pagado pero el GET dice charge_pending: 0 tickets y el pago sigue pendiente', async () => {
    const r = await p.webhook(p.evento(cargo1, pago1));
    expect(r.status).toBe(200);
    expect(p.consultasDe(cargo1)).toBe(1);
    expect((await p.pago(pago1)).estado).toBe('pendiente');
    expect(await p.ticketsDe(pago1)).toEqual([]);
  });

  it('S9: 10 webhooks y 10 regresos a la vez del mismo pago: 1 solo GET a Openpay', async () => {
    await p.soltarFreno(pago1);
    const antes = p.consultasDe(cargo1);
    p.sondear(false);
    const rs = await Promise.all([...Array.from({ length: 10 }, () => p.webhook(p.evento(cargo1, pago1))), ...Array.from({ length: 10 }, () => p.web().get(`${R}/pagos/${pago1}`))]);
    p.sondear(true);
    expect(rs.map((r) => r.status).filter((s) => s !== 200)).toEqual([]);
    expect(p.consultasDe(cargo1) - antes).toBe(1);
  });

  it('AC-9: pagado en Openpay, el webhook crea 1 ticket en_linea sin cajero, con el total congelado y la llave del pago; el regreso lo muestra', async () => {
    await p.soltarFreno(pago1);
    f.cobrar(pago1);
    expect((await p.webhook(p.evento(cargo1, pago1))).status).toBe(200);
    const [ticket] = await p.ticketsDe(pago1);
    expect(ticket).toMatchObject({ metodo: 'en_linea', cajero_id: null, autor_sistema: 'pasarela', total: 36000, referencia: cargo1 });
    expect(await p.pago(pago1)).toMatchObject({ estado: 'aplicado', ticket_id: ticket.id, autorizacion: '801585', pagado: true, motivo: null });
    // El pagado hasta de sus dos TAGs se movió.
    expect(await p.movidos()).toBe(2);
    // Bitácora: el ticket y el pago aplicado, firmados por el sistema (pasarela), sin usuario.
    expect((await p.e.admin.query("SELECT usuario_id, autor_sistema FROM bitacora WHERE entidad = 'ticket' AND entidad_id = $1::text AND accion = 'crear'", [ticket.id])).rows).toEqual([{ usuario_id: null, autor_sistema: 'pasarela' }]);
    expect((await p.bitacoraDe(pago1)).map((b) => [b.accion, b.autor_sistema])).toEqual([['crear', null], ['aplicar', 'pasarela']]);
    // S16: de la tarjeta (que venía en el cuerpo del webhook) no se guarda nada.
    const fila = JSON.stringify((await p.e.admin.query('SELECT * FROM pagos_en_linea WHERE id = $1', [pago1])).rows) + JSON.stringify(await p.bitacoraDe(pago1));
    expect(fila).not.toMatch(/card_number|holder_name|411111/);
    // El regreso lo ve aplicado, con su ticket; reenvíos del webhook no hacen nada (ni GET).
    const regreso = await p.web().get(`${R}/pagos/${pago1}`);
    expect([regreso.status, regreso.body.estado, regreso.body.ticketId]).toEqual([200, 'aplicado', ticket.id]);
    // T-2b: el folio del ticket, cuándo se aplicó, el periodo y los TAGs; sin motivo ni reembolso, y nada de la tarjeta.
    expect(regreso.body).toMatchObject({ folio: Number(ticket.folio), periodo: '2027-01', motivo: null, reembolsadoEn: null, aplicadoEn: expect.any(String), creadoEn: expect.any(String) });
    expect(regreso.body.conceptos.map((c: { numero: string; meses: number }) => [c.numero, c.meses])).toEqual([['10000001', 1], ['10000002', 3]]);
    expect(new Date(regreso.body.aplicadoEn).getTime()).toBeGreaterThanOrEqual(new Date(regreso.body.creadoEn).getTime());
    expect(JSON.stringify(regreso.body)).not.toMatch(/card|411111|holder|801585|trprueba/);
    const consultas = p.consultasDe(cargo1);
    await p.soltarFreno(pago1);
    for (let i = 0; i < 3; i++) expect((await p.webhook(p.evento(cargo1, pago1))).status).toBe(200);
    expect([await p.ticketsDe(pago1), p.consultasDe(cargo1)]).toEqual([[ticket], consultas]);
  });

  it('AC-16: failed en Openpay deja el pago rechazado, sin ticket, y se puede pagar otra vez', async () => {
    const id = await p.pagar('c-2');
    Object.assign(f.cargoDe(id), { estado: 'failed' });
    expect((await p.webhook(p.evento(f.cargoDe(id).id, id, 'charge.failed'))).status).toBe(200);
    expect(await p.pago(id)).toMatchObject({ estado: 'rechazado', motivo: 'PASARELA:failed', ticket_id: null });
    expect(await p.ticketsDe(id)).toEqual([]);
    const r = await p.web().post(`${R}/pagos`, CUERPO_PAGAR).set('Idempotency-Key', 'c-2b');
    expect([r.status, r.body.estado]).toEqual([201, 'pendiente']);
  });

  it('AC-15 (discriminante): el monto cobrado no es el congelado: 0 tickets, MONTO_DISTINTO y reembolso por el total del cargo', async () => {
    const id = await p.pagar('c-3');
    const cargo = f.cobrar(id, { importeCentavos: 35999 });
    expect((await p.webhook(p.evento(cargo.id, id))).status).toBe(200);
    expect(await p.ticketsDe(id)).toEqual([]);
    expect(await p.pago(id)).toMatchObject({ estado: 'reembolsado', motivo: 'MONTO_DISTINTO', reembolso_id: `trr${cargo.id}`, reembolso_intentos: 0, ticket_id: null });
    expect(f.reembolsos.filter((r) => r.cargoId === cargo.id)).toEqual([{ cargoId: cargo.id, descripcion: 'Reembolso de pago Keyloop' }]);
    expect((await p.bitacoraDe(id)).map((b) => [b.accion, b.autor_sistema, b.despues.motivo ?? null])).toEqual([['crear', null, null], ['no_aplica', 'pasarela', 'MONTO_DISTINTO'], ['reembolsar', 'pasarela', null]]);
  });

  it('S22: moneda distinta (o un cargo de otra orden): 0 tickets, CARGO_DISTINTO y reembolso', async () => {
    const id = await p.pagar('c-4');
    const cargo = f.cobrar(id, { moneda: 'USD' });
    expect((await p.webhook(p.evento(cargo.id, id))).status).toBe(200);
    expect([await p.ticketsDe(id), (await p.pago(id)).estado, (await p.pago(id)).motivo]).toEqual([[], 'reembolsado', 'CARGO_DISTINTO']);
  });

  it('H6: ninguna llamada a Openpay se hizo con una transacción abierta de la app', () => {
    expect(p.sondas.length).toBeGreaterThan(5);
    expect(new Set(p.sondas.map((s) => s.op))).toEqual(new Set(['crear', 'consultar', 'reembolsar']));
    expect(p.sondas.filter((s) => s.enTransaccion !== 0)).toEqual([]);
  });
});

describe('pago en línea: conflictos, reembolsos y barrido (spec 020 F2, T-3)', () => {
  const f = openpayFalso();
  const p = piezas(f);
  let panel: Awaited<ReturnType<typeof entrar>>;
  let barrido: BarridoPagos;
  const timeout = { ok: false as const, motivo: 'timeout' as const, estado: null, codigo: null };

  beforeAll(async () => {
    await p.iniciar();
    panel = await entrar(p.e.app, 'admin.demo');
    if (panel.res.body.requiereElegirPrivada) await panel.api.put('/api/v1/sesion/privada', { privadaId: p.e.ids.privadas.norte });
    barrido = p.e.app.get(BarridoPagos);
  });
  afterAll(async () => {
    await p.e?.cerrar();
  });

  it('AC-11: la caja cobra los mismos meses antes de la confirmación: por_reembolsar (MES_YA_PAGADO), 1 reembolso y queda solo el ticket de la caja', async () => {
    const id = await p.pagar('k-1');
    const { borrador } = (await p.e.admin.query('SELECT borrador FROM pagos_en_linea WHERE id = $1', [id])).rows[0];
    const caja = await panel.api.post('/api/v1/tickets', { ...borrador, metodo: 'efectivo', totalEsperadoCentavos: 36000 }).set('Idempotency-Key', 'caja-k-1');
    expect(caja.status).toBe(201);
    const cargo = f.cobrar(id);
    expect((await p.webhook(p.evento(cargo.id, id))).status).toBe(200);
    expect(await p.ticketsDe(id)).toEqual([]);
    expect(await p.pago(id)).toMatchObject({ estado: 'reembolsado', motivo: 'PAGO_YA_NO_APLICA:MES_YA_PAGADO', reembolso_id: `trr${cargo.id}` });
    expect(f.reembolsos.filter((r) => r.cargoId === cargo.id)).toHaveLength(1);
    // T-2b: el residente ve el código legible y cuándo se reembolsó (lo fija `pasar`), sin folio ni aplicación.
    const regreso = await p.web().get(`${R}/pagos/${id}`);
    expect(regreso.body).toMatchObject({ estado: 'reembolsado', motivo: 'MES_YA_PAGADO', folio: null, aplicadoEn: null, reembolsadoEn: expect.any(String) });
    const [{ reembolsado_en: reembolsadoEn }] = (await p.e.admin.query('SELECT reembolsado_en FROM pagos_en_linea WHERE id = $1', [id])).rows;
    expect(new Date(regreso.body.reembolsadoEn).getTime()).toBe(reembolsadoEn.getTime());
    expect((await p.e.admin.query("SELECT metodo FROM tickets WHERE titular_id = $1 AND creado_en > now() - interval '1 minute'", [p.e.ids.titulares.maria])).rows).toEqual([{ metodo: 'efectivo' }]);
  });

  it('AC-12: cambió la tarifa: TOTAL_CAMBIO, reembolso y ningún ticket con el total nuevo (nunca se recalcula)', async () => {
    const id = await p.pagar('k-2');
    const tarifa = await panel.api.post('/api/v1/tarifas', {
      mensualResidente: 25000, mensualProveedor: 11500, mensualPersonalEspecial: 0, cicloEscolar: 20000, nuevoTag: 20000, reposicion: 15000, portaTag: 3000, anualidadMesesCobrados: 12, ivaBp: 1600,
    });
    expect(tarifa.status).toBe(201);
    const cargo = f.cobrar(id);
    expect((await p.webhook(p.evento(cargo.id, id))).status).toBe(200);
    expect([await p.ticketsDe(id), (await p.pago(id)).estado, (await p.pago(id)).motivo]).toEqual([[], 'reembolsado', 'PAGO_YA_NO_APLICA:TOTAL_CAMBIO']);
  });

  it('AC-14: el reembolso falla (4001): intentos 1 y el error; el barrido consulta, ya está reembolsado y no repite el POST', async () => {
    const id = await p.pagar('k-3');
    const cargo = f.cobrar(id, { importeCentavos: 1 });
    f.responderReembolso = () => ({ ok: false, motivo: 'http', estado: 412, codigo: 4001 });
    expect((await p.webhook(p.evento(cargo.id, id))).status).toBe(200);
    expect(await p.pago(id)).toMatchObject({ estado: 'por_reembolsar', reembolso_intentos: 1, reembolso_error: '412 (openpay 4001)', reembolso_id: null });
    // Antes de su espera (4 min con 1 intento) el barrido no lo toca.
    const antes = p.consultasDe(cargo.id);
    expect(await barrido.correr()).toMatchObject({ en_espera: 1 });
    expect(p.consultasDe(cargo.id)).toBe(antes);
    // Openpay terminó haciéndolo (o alguien en el dashboard): pasada la espera, el GET lo dice y no hay otro POST.
    cargo.reembolsado = true;
    await p.e.admin.query("UPDATE pagos_en_linea SET actualizado_en = now() - interval '5 minutes' WHERE id = $1", [id]);
    expect(await barrido.correr()).toMatchObject({ reembolsado: 1 });
    expect(await p.pago(id)).toMatchObject({ estado: 'reembolsado', reembolso_intentos: 1 });
    expect(f.reembolsos.filter((r) => r.cargoId === cargo.id)).toHaveLength(1);
  });

  it('el barrido reintenta un reembolso que sigue pendiente en Openpay (GET primero, luego el POST)', async () => {
    const id = await p.pagar('k-4');
    const cargo = f.cobrar(id, { importeCentavos: 1 });
    f.responderReembolso = () => timeout;
    await p.webhook(p.evento(cargo.id, id));
    expect((await p.pago(id)).estado).toBe('por_reembolsar');
    await p.e.admin.query("UPDATE pagos_en_linea SET actualizado_en = now() - interval '5 minutes' WHERE id = $1", [id]);
    await barrido.correr();
    expect(await p.pago(id)).toMatchObject({ estado: 'reembolsado', reembolso_id: `trr${cargo.id}`, reembolso_error: null });
    expect(f.reembolsos.filter((r) => r.cargoId === cargo.id)).toHaveLength(2);
  });

  it('S19: sin webhook, el barrido busca por order_id el cargo de un POST que nunca respondió (creando) y lo aplica', async () => {
    f.responder = (_d, normal) => {
      normal(); // Openpay sí creó el cargo, pero la respuesta se perdió.
      return timeout;
    };
    const r = await p.web().post(`${R}/pagos`, CUERPO_PAGAR).set('Idempotency-Key', 'k-5');
    expect(r.status).toBe(502);
    const id = (await p.e.admin.query("SELECT id FROM pagos_en_linea WHERE llave = 'k-5'")).rows[0].id as string;
    expect((await p.pago(id)).estado).toBe('creando');
    // Recién creado (menos de 2 min) el barrido no lo busca: el POST podría seguir en curso.
    await barrido.correr();
    expect(f.consultas).not.toContain(`orden:${id}`);
    await p.sinTrigger("UPDATE pagos_en_linea SET creado_en = creado_en - interval '3 minutes' WHERE id = $1", [id]);
    const cargo = f.cobrar(id);
    await barrido.correr();
    expect(f.consultas).toContain(`orden:${id}`);
    expect(await p.pago(id)).toMatchObject({ estado: 'aplicado', cargo_id: cargo.id });
    expect(await p.ticketsDe(id)).toHaveLength(1);
  });

  it('un creando que Openpay no conoce lo cierra el barrido como rechazado (SIN_CARGO)', async () => {
    await p.restaurarAdeudo();
    await p.liberarLimite();
    f.responder = () => timeout; // y Openpay nunca lo recibió
    expect((await p.web().post(`${R}/pagos`, CUERPO_PAGAR).set('Idempotency-Key', 'k-6')).status).toBe(502);
    const id = (await p.e.admin.query("SELECT id FROM pagos_en_linea WHERE llave = 'k-6'")).rows[0].id as string;
    await p.sinTrigger("UPDATE pagos_en_linea SET creado_en = creado_en - interval '3 minutes' WHERE id = $1", [id]);
    await barrido.correr();
    expect(await p.pago(id)).toMatchObject({ estado: 'rechazado', motivo: 'SIN_CARGO', cargo_id: null });
  });

  it('la arista expirado sin cargo_id: el webhook lo ubica por order_id, le adjunta el cargo y lo aplica; el pago nuevo del mismo mes se reembolsa', async () => {
    await p.restaurarAdeudo();
    await p.liberarLimite();
    f.responder = (_d, normal) => {
      normal();
      return timeout;
    };
    expect((await p.web().post(`${R}/pagos`, CUERPO_PAGAR).set('Idempotency-Key', 'k-7')).status).toBe(502);
    const viejo = (await p.e.admin.query("SELECT id FROM pagos_en_linea WHERE llave = 'k-7'")).rows[0].id as string;
    // Pasan los 30 min: el Pagar siguiente lo vence (creando → expirado, sin cargo_id) y abre otro.
    await p.e.admin.query("UPDATE pagos_en_linea SET expira_en = now() - interval '1 minute' WHERE id = $1", [viejo]);
    const r = await p.web().post(`${R}/pagos`, CUERPO_PAGAR).set('Idempotency-Key', 'k-8');
    expect(r.status).toBe(201);
    const nuevo = r.body.id as string;
    expect(await p.pago(viejo)).toMatchObject({ estado: 'expirado', cargo_id: null });
    // El residente sí pagó el primero (el formulario de Openpay seguía abierto).
    const cargoViejo = f.cobrar(viejo);
    expect((await p.webhook(p.evento(cargoViejo.id, viejo))).status).toBe(200);
    expect(await p.pago(viejo)).toMatchObject({ estado: 'aplicado', cargo_id: cargoViejo.id });
    expect(await p.ticketsDe(viejo)).toHaveLength(1);
    // Y también el segundo: el mismo mes ya está pagado, así que se reembolsa (R2 del T-0).
    const cargoNuevo = f.cobrar(nuevo);
    expect((await p.webhook(p.evento(cargoNuevo.id, nuevo))).status).toBe(200);
    expect(await p.pago(nuevo)).toMatchObject({ estado: 'reembolsado', motivo: 'PAGO_YA_NO_APLICA:MES_YA_PAGADO' });
    expect(await p.ticketsDe(nuevo)).toEqual([]);
  });

  it('B2 (discriminante, review #92): con el reembolso del webhook en vuelo, el barrido con una foto vieja (pendiente) no manda otro /refund', async () => {
    const id = await p.pagar('k-9');
    const cargo = f.cobrar(id, { importeCentavos: 1 });
    // La foto del barrido se tomó antes de que el webhook pasara el pago a por_reembolsar (sigue diciendo pendiente y viejo).
    const db = p.e.app.get(PagosDb);
    jest.spyOn(db, 'porConciliar').mockResolvedValueOnce([
      { pagoId: id, empresaId: p.e.ids.empresas.innovaccess, privadaId: p.e.ids.privadas.norte, estado: 'pendiente', reembolsoIntentos: 0, actualizadoEn: new Date(Date.now() - 3_600_000) },
    ]);
    const sonda = f.durante;
    let corrida: unknown = null;
    let retenido = false;
    // Mientras el /refund del webhook está en vuelo (el pago ya está en por_reembolsar), corre el barrido.
    f.durante = async (op, x) => {
      await sonda?.(op, x);
      if (op !== 'reembolsar' || x !== cargo.id || retenido) return;
      retenido = true;
      corrida = await barrido.correr();
    };
    try {
      expect((await p.webhook(p.evento(cargo.id, id))).status).toBe(200);
    } finally {
      f.durante = sonda;
    }
    expect(retenido).toBe(true);
    // Sin el arreglo: 2 (el barrido mandó su propio /refund y quedó en `reembolsado:1`; CI de 5fd5fd4).
    expect(f.reembolsos.filter((r) => r.cargoId === cargo.id)).toHaveLength(1);
    expect(corrida).toEqual({ en_espera: 1 });
    expect(await p.pago(id)).toMatchObject({ estado: 'reembolsado', reembolso_intentos: 0 });
  });

  it('H6: ninguna llamada a Openpay (crear, consultar, buscar, reembolsar) se hizo con una transacción abierta de la app', () => {
    expect(new Set(p.sondas.map((s) => s.op))).toEqual(new Set(['crear', 'consultar', 'buscar', 'reembolsar']));
    expect(p.sondas.filter((s) => s.enTransaccion !== 0)).toEqual([]);
  });
});

describe('pago en línea: concurrencia, día cerrado e interruptor (spec 020 F2, T-3)', () => {
  const f = openpayFalso();
  const p = piezas(f);
  let panel: Awaited<ReturnType<typeof entrar>>;

  beforeAll(async () => {
    await p.iniciar();
    panel = await entrar(p.e.app, 'admin.demo');
    if (panel.res.body.requiereElegirPrivada) await panel.api.put('/api/v1/sesion/privada', { privadaId: p.e.ids.privadas.norte });
  });
  afterAll(async () => {
    await p.e?.cerrar();
  });

  it('AC-10 (concurrencia): 2 webhooks, el regreso y el barrido a la vez, con dos GET en vuelo al mismo tiempo: 1 ticket', async () => {
    const id = await p.pagar('x-1');
    const cargo = f.cobrar(id);
    // Orden determinista (review #93: antes era flaky): primero los 2 webhooks y el regreso; el primero que consulta a Openpay marca el
    // freno y los otros dos responden sin consultar. Solo cuando esa consulta llegó se corre el barrido (que no tiene freno): es la segunda
    // consulta. Barrera: la primera espera a la segunda, así las dos llegan juntas al tramo que aplica. Con las dos retenidas, ninguna
    // transacción de la app debe quedar abierta (se espera a que terminen los tramos cortos de las frenadas; una transacción abierta durante
    // el HTTP nunca terminaría).
    let llegadas = 0;
    let enTransaccion = -1;
    let soltar!: () => void;
    let primera!: () => void;
    const juntas = new Promise<void>((ok) => (soltar = ok));
    const llegoPrimera = new Promise<void>((ok) => (primera = ok));
    const abiertas = async () =>
      (await p.e.admin.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND usename = 'keyloop_app' AND state LIKE 'idle in transaction%'")).rows[0].n as number;
    p.sondear(false);
    f.durante = async (op, x) => {
      if (op !== 'consultar' || x !== cargo.id) return;
      if (++llegadas === 2) {
        for (let i = 0; i < 40 && (enTransaccion = await abiertas()) > 0; i++) await new Promise((ok) => setTimeout(ok, 50));
        soltar();
      } else {
        primera();
        await Promise.race([juntas, new Promise((ok) => setTimeout(ok, 5000))]);
      }
    };
    // Promise.all ya dispara las tres peticiones (supertest arranca con `then`).
    const enVuelo = Promise.all([p.webhook(p.evento(cargo.id, id)), p.webhook(p.evento(cargo.id, id)), p.web().get(`${R}/pagos/${id}`)]);
    await Promise.race([llegoPrimera, new Promise((ok) => setTimeout(ok, 5000))]);
    const corrida = await p.e.app.get(BarridoPagos).correr();
    const [w1, w2, regreso] = await enVuelo;
    f.durante = null;
    expect([w1.status, w2.status, regreso.status]).toEqual([200, 200, 200]);
    expect([llegadas, enTransaccion]).toEqual([2, 0]);
    expect(corrida).not.toHaveProperty('error');
    const tickets = await p.ticketsDe(id);
    expect(tickets).toHaveLength(1);
    expect(await p.pago(id)).toMatchObject({ estado: 'aplicado', ticket_id: tickets[0].id });
    expect((await p.bitacoraDe(id)).filter((b) => b.accion === 'aplicar')).toHaveLength(1);
  });

  it('AC-13 (discriminante): con el día ya cerrado el ticket se crea igual y el corte lo muestra como movimiento posterior con efecto 0', async () => {
    const DIA = '2026-12-04';
    const id = await p.pagar('x-2');
    const cerrar = (esperadoCentavos: number) =>
      panel.api.post('/api/v1/cierres', { fecha: DIA, saldoInicialCentavos: 10_000, esperadoCentavos, contadoCentavos: esperadoCentavos, retiroBancoCentavos: 0 });
    let cierre = await cerrar(10_000);
    if (cierre.status === 409 && cierre.body.codigo === 'CIFRAS_CAMBIARON') cierre = await cerrar(cierre.body.detalles.esperadoCentavos);
    expect([cierre.status, cierre.body.estado]).toEqual([201, 'cerrado']);
    const cargo = f.cobrar(id);
    expect((await p.webhook(p.evento(cargo.id, id))).status).toBe(200);
    const [ticket] = await p.ticketsDe(id);
    expect((await p.pago(id)).estado).toBe('aplicado');
    // La pasarela escribe con now(); se pasa a la noche del día cerrado (el corte filtra por día local).
    const tz = (await p.e.admin.query('SELECT zona_horaria FROM privadas WHERE id = $1', [p.e.ids.privadas.norte])).rows[0].zona_horaria;
    await p.e.admin.query('UPDATE tickets SET creado_en = ($1::timestamp AT TIME ZONE $2) WHERE id = $3', [`${DIA} 22:30`, tz, ticket.id]);
    const dia = await panel.api.get(`/api/v1/cierres/dia?fecha=${DIA}`);
    expect(dia.status).toBe(200);
    expect(dia.body.movimientosPosteriores).toEqual(expect.arrayContaining([expect.objectContaining({ tipo: 'ticket_cobrado', folio: Number(ticket.folio), metodo: 'en_linea', montoCentavos: 36000, efectoCentavos: 0 })]));
  });

  it('S1 (discriminante): con la privada apagada (pagos_en_linea_activo = false) el webhook y el regreso igual aplican el pago pendiente', async () => {
    const id = await p.pagar('x-3');
    await p.e.admin.query('UPDATE privadas SET pagos_en_linea_activo = false WHERE id = $1', [p.e.ids.privadas.norte]);
    try {
      f.cobrar(id);
      const regreso = await p.web().get(`${R}/pagos/${id}`);
      expect([regreso.status, regreso.body.estado]).toEqual([200, 'aplicado']);
      expect(await p.ticketsDe(id)).toHaveLength(1);
    } finally {
      await p.e.admin.query('UPDATE privadas SET pagos_en_linea_activo = true WHERE id = $1', [p.e.ids.privadas.norte]);
    }
  });

  it('S10: un cuerpo de 1 MB al webhook es 413', async () => {
    const r = await p.webhook({ type: 'charge.succeeded', relleno: 'x'.repeat(1024 * 1024) });
    expect(r.status).toBe(413);
  });
});
