import { Client } from 'pg';
import type { QueryRunner } from 'typeorm';
import { TicketEntrega1797279300000 } from '../src/db/migraciones/1797279300000-ticket-entrega';
import { escenarioHttp, textoPdf } from './arnes';
import { prepararDevoluciones } from './escenarios/devoluciones';
import { conCajaInicial, contando } from './escenarios/corte';

/**
 * Spec 042: a quien no paga mensualidad se le entrega el TAG con un ticket, en $0 salvo lo que la caja decida cobrarle. Hoy 2026-12-05; TAG nuevo
 * $200.00, reposición $150.00, porta TAG $30.00; Pedro es personal especial con el TAG 10000050.
 */
const V = '/api/v1';
type Ticket = { id: string; folio: number; estado: string; totalCentavos: number; entrega?: { tipo: string; leyenda: string; deTag: boolean }; renglones: { tipo: string; cantidad: number; precioUnitarioCentavos: number; importeCentavos: number }[] };

let serie = 0;
/** SCRUM-84: dentro de la privada un celular lo usa un solo titular activo. */
const cel = () => `87122${String(++serie).padStart(5, '0')}`;

describe('ticket de entrega (spec 042)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  let llave = 0;
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte']);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
  });
  afterAll(async () => {
    await db.end();
    await e.cerrar();
  });

  const pedro = () => e.ids.titulares.pedro;
  const alta = (u: string, cuerpo: object, key?: string) => {
    const r = e.api(u).post(`${V}/titulares`, cuerpo);
    return key ? r.set('Idempotency-Key', key) : r;
  };
  const especial = (nombre: string, ...numeros: string[]) => ({ tipo: 'personal_especial', nombre, celular: cel(), dependenciaMotivo: 'Vigilancia Demo', tags: numeros.map((numero) => ({ numero })) });
  const previa = (u: string, borrador: object) => e.api(u).post(`${V}/cobro/vista-previa`, { metodo: 'efectivo', renglones: [], ...borrador });
  const enviar = (u: string, borrador: object, total: number, key = `ent-${++llave}`) => e.api(u).post(`${V}/tickets`, { metodo: 'efectivo', renglones: [], totalEsperadoCentavos: total, ...borrador }).set('Idempotency-Key', key);
  const emitir = async (u: string, borrador: object, total: number): Promise<Ticket> => {
    const p = await previa(u, borrador);
    expect([p.status, p.body.codigo, p.body.totalCentavos]).toEqual([200, undefined, total]);
    const r = await enviar(u, borrador, total);
    expect([r.status, r.body.codigo]).toEqual([201, undefined]);
    expect(r.body.entrega).toEqual(p.body.entrega);
    return r.body;
  };
  const detalle = async (id: string) => (await e.api('admin.demo').get(`${V}/tickets/${id}`)).body;
  const lineas = (t: Ticket) => t.renglones.map((r) => [r.tipo, r.cantidad, r.precioUnitarioCentavos, r.importeCentavos]);
  const foto = async () => (await db.query('SELECT (SELECT count(*)::int FROM tickets) AS tickets, (SELECT count(*)::int FROM titulares) AS titulares, (SELECT count(*)::int FROM tags) AS tags, (SELECT sum(siguiente)::int FROM series_folio) AS folios, (SELECT count(*)::int FROM bitacora) AS bitacora')).rows[0];
  const pdf = async (id: string, formato = '80mm') => (await e.api('admin.demo').get(`${V}/tickets/${id}/pdf?formato=${formato}`).buffer(true).parse((res, cb) => {
    const trozos: Buffer[] = [];
    res.on('data', (c: Buffer) => trozos.push(c));
    res.on('end', () => cb(null, Buffer.concat(trozos)));
  })).body as Buffer;
  const SIN_COBRO = { tipo: 'personal_especial', leyenda: 'Personal especial, sin cobro', deTag: true };

  it('POST /titulares de un especial con TAG deja un ticket en $0 con folio; repetir la llave no crea otro, ni a la vez; la respuesta es la ficha de siempre', async () => {
    const antes = await foto();
    const r = await alta('super.norte', especial('Pedro Prueba', '10000201'), 'ent-alta');
    expect(r.status).toBe(201);
    expect(r.body.tags).toEqual([expect.objectContaining({ numero: '10000201', sinCobro: true, estadoCobranza: 'OK', estadoAdmin: 'activo', pagadoHasta: null })]);
    expect(r.body.ultimosTickets).toEqual([{ id: expect.any(String), folio: expect.any(Number), estado: 'vigente', totalCentavos: 0, creadoEn: expect.any(String) }]);
    const t = await detalle(r.body.ultimosTickets[0].id);
    expect(t).toMatchObject({ totalCentavos: 0, entrega: SIN_COBRO, titular: { id: r.body.id }, cajero: { nombre: 'super.norte' }, tags: [], saldoSinDevolver: null });
    expect(lineas(t)).toEqual([['nuevo_tag', 1, 0, 0]]);
    const despues = await foto();
    expect([despues.tickets - antes.tickets, despues.titulares - antes.titulares, despues.folios - antes.folios]).toEqual([1, 1, 1]);
    const otra = await alta('super.norte', especial('Pedro Prueba', '10000201'), 'ent-alta');
    expect([otra.status, otra.body]).toEqual([201, r.body]);
    expect(await foto()).toEqual(despues);
    // Dos veces a la vez, y una llave de 100 caracteres.
    const larga = 'x'.repeat(100);
    const dos = await Promise.all([alta('super.norte', especial('Doble Prueba', '10000202'), larga), alta('super.norte', especial('Doble Prueba', '10000202'), larga)]);
    expect(dos.map((x) => x.status)).toEqual([201, 201]);
    expect(dos[0].body.id).toBe(dos[1].body.id);
    expect((await foto()).tickets).toBe(despues.tickets + 1);
    const frases = (await e.api('super.norte').get(`${V}/titulares/${r.body.id}/historial`)).body.items.map((x: { frase: string }) => x.frase);
    expect(frases).toEqual(expect.arrayContaining([`Ticket ${t.folio} emitido por entrega de TAG, sin cobro`, 'Alta del TAG 10000201']));
  });

  it('sin TAG no hay ticket; con dos TAGs, uno solo con los dos', async () => {
    const sin = await alta('super.norte', especial('Sin Tag'));
    expect([sin.status, sin.body.ultimosTickets]).toEqual([201, []]);
    const dos = await alta('caja.norte', { tipo: 'visita_programada', nombre: 'Visita De Dos', celular: cel(), tags: [{ numero: '10000203' }, { numero: '10000204' }] });
    expect(dos.body.ultimosTickets).toHaveLength(1);
    const t = await detalle(dos.body.ultimosTickets[0].id);
    expect([lineas(t), t.entrega]).toEqual([[['nuevo_tag', 2, 0, 0]], { tipo: 'visita_programada', leyenda: 'Visita programada, sin cobro', deTag: true }]);
  });

  it('un cajero no da de alta ni entrega a un especial: 403 en el alta, en el TAG adicional, en la vista previa y en el ticket, sin gastar folio', async () => {
    const antes = await foto();
    const nuevo = { alta: { titular: { tipo: 'personal_especial', nombre: 'No Pasa', celular: cel(), dependenciaMotivo: 'Vigilancia Demo' }, tags: [{ numero: '10000205' }] } };
    const adicional = { titularId: pedro(), alta: { tags: [{ numero: '10000205' }] } };
    for (const r of [await alta('caja.norte', especial('No Pasa', '10000205')), await e.api('caja.norte').post(`${V}/titulares/${pedro()}/tags`, { numero: '10000205' }), await previa('caja.norte', nuevo), await enviar('caja.norte', nuevo, 0), await previa('caja.norte', adicional), await enviar('caja.norte', adicional, 0)]) {
      expect([r.status, r.body.codigo]).toEqual([403, 'SIN_PERMISO']);
    }
    expect(await foto()).toEqual(antes);
  });

  it('un especial que ya existe recibe otro TAG: desde su ficha y desde la caja; dos TAGs con un plástico cobrado llevan un renglón cobrado y otro en $0', async () => {
    const ficha = await e.api('super.norte').post(`${V}/titulares/${pedro()}/tags`, { numero: '10000206' }).set('Idempotency-Key', 'ent-tag');
    expect([ficha.status, ficha.body.id, ficha.body.ultimosTickets.map((t: { totalCentavos: number }) => t.totalCentavos)]).toEqual([201, pedro(), [0]]);
    const otra = await e.api('super.norte').post(`${V}/titulares/${pedro()}/tags`, { numero: '10000206' }).set('Idempotency-Key', 'ent-tag');
    expect([otra.status, otra.body.ultimosTickets.length]).toEqual([201, 1]);

    const t = await emitir('super.norte', { titularId: pedro(), alta: { tags: [{ numero: '10000207' }, { numero: '10000208' }] }, extras: { nuevoTag: 1 } }, 20_000);
    expect([lineas(t), t.entrega]).toEqual([[['nuevo_tag', 1, 20_000, 20_000], ['nuevo_tag', 1, 0, 0]], { tipo: 'personal_especial', leyenda: 'Personal especial, sin mensualidad', deTag: true }]);
    expect(lineas(await detalle(t.id))).toEqual(lineas(t));
    const conPorta = await emitir('super.norte', { titularId: pedro(), alta: { tags: [{ numero: '10000209' }] }, extras: { portaTag: 1 } }, 3000);
    expect(lineas(conPorta)).toEqual([['nuevo_tag', 1, 0, 0], ['porta_tag', 1, 3000, 3000]]);
    // Más plásticos cobrados que TAGs, no.
    const r = await previa('super.norte', { titularId: pedro(), alta: { tags: [{ numero: '10000210' }] }, extras: { nuevoTag: 2 } });
    expect([r.status, r.body.codigo]).toEqual([400, 'TAG_NUEVO_SIN_NUMERO']);
  });

  it('a un especial con TAG se le vende después un porta TAG, también un cajero: no es entrega, y sin nada agregado no hay ticket', async () => {
    const t = await emitir('caja.norte', { titularId: pedro(), extras: { portaTag: 2 } }, 6000);
    expect(t.entrega).toEqual({ tipo: 'personal_especial', leyenda: 'Personal especial, sin mensualidad', deTag: false });
    // Un porta TAG suelto no lleva TAGs: ni «recibe 0» ni, a quien sí paga, «paga 0».
    const deAna = await enviar('caja.norte', { titularId: e.ids.titulares.ana, extras: { portaTag: 1 } }, 3000);
    for (const id of [t.id, deAna.body.id]) expect(textoPdf(await pdf(id))).not.toMatch(/TAGs que|Tarjetas que/);
    const vacio = await previa('caja.norte', { titularId: pedro() });
    expect([vacio.status, vacio.body.codigo]).toEqual([422, 'TOTAL_NO_POSITIVO']);
    expect((await enviar('caja.norte', { titularId: pedro() }, 0)).body.codigo).toBe('TOTAL_NO_POSITIVO');
    // Con algo que cobrar, el método tiene que estar activo; en $0 no importa.
    await db.query("UPDATE privadas SET metodos_pago_activos = '{tarjeta}', metodo_pago_omision = 'tarjeta' WHERE id = $1", [e.ids.privadas.norte]);
    try {
      expect((await previa('caja.norte', { titularId: pedro(), extras: { portaTag: 1 } })).body.codigo).toBe('METODO_INACTIVO');
      expect((await alta('caja.norte', { tipo: 'visita_programada', nombre: 'Sin Efectivo', celular: cel(), tags: [{ numero: '10000211' }] })).status).toBe(201);
    } finally {
      await db.query("UPDATE privadas SET metodos_pago_activos = '{efectivo,tarjeta,transferencia}', metodo_pago_omision = 'efectivo' WHERE id = $1", [e.ids.privadas.norte]);
    }
  });

  it('reposición de un especial o una visita: en $0 con su leyenda y su impreso, o cobrada si la caja lo marca; el anterior queda cancelado; un residente la paga siempre', async () => {
    const estadoDe = async (id: string) => (await db.query('SELECT estado_admin AS e, motivo_estado AS m FROM tags WHERE id = $1', [id])).rows[0];
    const idDe = async (numero: string) => (await db.query('SELECT id FROM tags WHERE numero = $1 AND privada_id = $2', [numero, e.ids.privadas.norte])).rows[0].id as string;
    const viejo = e.ids.tags['norte:10000050'];
    // En $0, la de un especial es de supervisor y administrador, como su alta; un cajero la hace si la cobra.
    const enCero = { titularId: pedro(), extras: { reposicion: [{ tagAnteriorId: viejo, numeroNuevo: '10000212' }] } };
    const antes = await foto();
    for (const r of [await previa('caja.norte', enCero), await enviar('caja.norte', enCero, 0)]) expect([r.status, r.body.codigo]).toEqual([403, 'SIN_PERMISO']);
    expect(await foto()).toEqual(antes);
    const uno = await emitir('super.norte', enCero, 0);
    expect([lineas(uno), uno.entrega]).toEqual([[['reposicion', 1, 0, 0]], SIN_COBRO]);
    expect(await estadoDe(viejo)).toEqual({ e: 'cancelado', m: 'reposición' });
    const impreso = textoPdf(await pdf(uno.id));
    for (const t of ['ENTREGA DE TAG', 'Personal especial, sin cobro', 'Reposición$0.00', 'Tarjetas que recibe10000212']) expect([t, impreso.includes(t)]).toEqual([t, true]);
    const nuevo = await idDe('10000212');
    const dos = await emitir('caja.norte', { titularId: pedro(), extras: { reposicion: [{ tagAnteriorId: nuevo, numeroNuevo: '10000213', cobrar: true }] } }, 15_000);
    expect([lineas(dos), dos.entrega?.leyenda]).toEqual([[['reposicion', 1, 15_000, 15_000]], 'Personal especial, sin mensualidad']);
    expect((await estadoDe(nuevo)).e).toBe('cancelado');
    // Una reposición en $0 se anula sin hablar de dinero, y el TAG anterior regresa.
    const tres = await emitir('super.norte', { titularId: pedro(), extras: { reposicion: [{ tagAnteriorId: await idDe('10000213'), numeroNuevo: '10000216' }] } }, 0);
    const anulada = await e.api('admin.demo').post(`${V}/tickets/${tres.id}/solicitar-anulacion`, { motivo: 'era otro' });
    expect([anulada.body.estado, anulada.body.regresos.map((x: { numero: string; efecto: string }) => [x.numero, x.efecto])]).toEqual(['aprobada', [['10000213', 'vuelve_a_estado'], ['10000216', 'se_cancela']]]);
    expect([(await estadoDe(await idDe('10000213'))).e, (await estadoDe(await idDe('10000216'))).e]).toEqual(['activo', 'cancelado']);
    // Una visita, con los tres roles; en $0 y con un porta TAG cobrado.
    const visita = await emitir('caja.norte', { titularId: e.ids.titulares.visita, extras: { portaTag: 1, reposicion: [{ tagAnteriorId: e.ids.tags['norte:10000040'], numeroNuevo: '10000215' }] } }, 3000);
    expect([lineas(visita), visita.entrega?.leyenda]).toEqual([[['reposicion', 1, 0, 0], ['porta_tag', 1, 3000, 3000]], 'Visita programada, sin mensualidad']);
    // Anularla regresa el TAG anterior.
    expect((await e.api('admin.demo').post(`${V}/tickets/${visita.id}/solicitar-anulacion`, { motivo: 'x', devolucion: { montoCentavos: 3000, metodo: 'efectivo' } })).body.estado).toBe('aprobada');
    expect((await estadoDe(e.ids.tags['norte:10000040'])).e).toBe('activo');
    // A los demás se les cobra, digan lo que digan.
    for (const cobrar of [undefined, false, true]) {
      const deAna = await previa('caja.norte', { titularId: e.ids.titulares.ana, extras: { reposicion: [{ tagAnteriorId: e.ids.tags['norte:10000003'], numeroNuevo: '10000214', ...(cobrar === undefined ? {} : { cobrar }) }] } });
      expect([cobrar, deAna.body.totalCentavos, deAna.body.entrega]).toEqual([cobrar, 15_000, undefined]);
    }
    const gratis = await enviar('caja.norte', { titularId: e.ids.titulares.ana, extras: { reposicion: [{ tagAnteriorId: e.ids.tags['norte:10000003'], numeroNuevo: '10000214', cobrar: false }] } }, 0);
    expect([gratis.status, gratis.body.codigo]).toEqual([409, 'TOTAL_CAMBIO']);
  });

  it('ningún otro tipo logra $0: sin cobrar el plástico es 400, con descuento 422, y la base lo rechaza', async () => {
    const antes = await foto();
    for (const titularId of [e.ids.titulares.ana, e.ids.titulares.jardines, e.ids.titulares.luis]) {
      const sinPlastico = { titularId, alta: { tags: [{ numero: '10000220' }] } };
      for (const r of [await previa('super.norte', sinPlastico), await enviar('super.norte', sinPlastico, 0)]) expect([r.status, r.body.codigo]).toEqual([400, 'TAG_NUEVO_SIN_NUMERO']);
    }
    const nuevo = { alta: { titular: { tipo: 'proveedor', nombre: 'Gratis No', celular: cel(), razonSocial: 'G SA' }, tags: [{ numero: '10000220' }] } };
    expect([(await previa('super.norte', nuevo)).status, (await enviar('super.norte', nuevo, 0)).status]).toEqual([422, 422]);
    const porta = { titularId: e.ids.titulares.ana, extras: { portaTag: 1 } };
    for (const montoCentavos of [3000, 5000]) {
      const r = await enviar('super.norte', { ...porta, descuento: { alcance: 'total', montoCentavos, motivo: 'gratis' } }, 0);
      expect([r.status, r.body.codigo]).toEqual([422, 'DESCUENTO_EXCEDE']);
    }
    // Tampoco a un especial con descuento: el $0 es solo por no cobrarle.
    expect((await enviar('super.norte', { titularId: pedro(), ...{ extras: { portaTag: 1 } }, descuento: { alcance: 'total', montoCentavos: 3000, motivo: 'x' } }, 0)).body.codigo).toBe('DESCUENTO_EXCEDE');
    expect((await enviar('super.norte', porta, 0)).body.codigo).toBe('TOTAL_CAMBIO');
    expect(await foto()).toEqual(antes);
    const directo = (columnas: string, valores: string) =>
      db.query(
        `INSERT INTO tickets (empresa_id, privada_id, folio, titular_id, cajero_id, tarifa_id, metodo, subtotal_centavos, extras_centavos, base_iva_centavos, iva_centavos, total_centavos, idempotency_key, ${columnas})
         SELECT empresa_id, privada_id, 980001, id, $2, (SELECT id FROM tarifas t WHERE t.privada_id = titulares.privada_id LIMIT 1), 'efectivo', 0, 0, 0, 0, 0, 'directo', ${valores} FROM titulares WHERE id = $1`,
        [e.ids.titulares.ana, e.ids.usuarios['caja.norte']],
      ).then(() => null, (x: { code: string; constraint: string }) => [x.code, x.constraint]);
    expect(await directo('entrega_tipo', 'NULL')).toEqual(['23514', 'tickets_total_positivo_ck']);
    expect(await directo('entrega_tipo', "'residente'")).toEqual(['23514', 'tickets_entrega_tipo_ck']);
    expect(await directo('entrega_tipo, descuento_centavos', "'visita_programada', 100")).toEqual(['23514', 'tickets_total_positivo_ck']);
  });

  it('anular una entrega en $0: sin preguntar devolución ni saldo, con su plazo; el TAG se cancela y se vuelve a entregar con el mismo número', async () => {
    const t = await emitir('super.norte', { titularId: pedro(), alta: { tags: [{ numero: '10000230' }] } }, 0);
    const pedir = (id: string, cuerpo: object = {}) => e.api('admin.demo').post(`${V}/tickets/${id}/solicitar-anulacion`, { motivo: 'era otro TAG', ...cuerpo });
    const de = await pedir(t.id, { devolucion: { montoCentavos: 100, metodo: 'efectivo' } });
    expect([de.status, de.body.codigo]).toEqual([422, 'DEVOLUCION_EXCEDE']);
    // La cajera lo pide y el supervisor lo aprueba, sin decir nada de dinero.
    const s = await e.api('caja.norte').post(`${V}/tickets/${t.id}/solicitar-anulacion`, { motivo: 'era otro TAG' });
    expect(s.status).toBe(201);
    const ok = await e.api('admin.demo').post(`${V}/solicitudes/${s.body.solicitudId}/aprobar`, {});
    expect([ok.status, ok.body.devolucionPedida, ok.body.devolucionAprobada]).toEqual([200, null, null]);
    const d = await detalle(t.id);
    expect(d).toMatchObject({ estado: 'anulado', devolucion: null, saldoSinDevolver: null, plazoCobrarDeNuevo: { vencido: false }, tagsReutilizables: [expect.objectContaining({ numero: '10000230', origen: 'nuevo' })] });
    expect((await db.query('SELECT count(*)::int AS n FROM devoluciones_ticket WHERE ticket_id = $1', [t.id])).rows[0].n).toBe(0);

    const dos = await emitir('super.norte', { titularId: pedro(), alta: { tags: [{ numero: '10000230' }] }, extras: { portaTag: 1 }, sustituyeTicketId: t.id }, 3000);
    expect(await detalle(dos.id)).toMatchObject({ sustituyeA: { folio: t.folio }, saldoAFavorCentavos: 0, porCobrarCentavos: 3000 });
    // Vencido, ya no.
    const viejo = await emitir('super.norte', { titularId: pedro(), alta: { tags: [{ numero: '10000231' }] } }, 0);
    await db.query("UPDATE tickets SET creado_en = now() - interval '48 hours 1 minute' WHERE id = $1", [viejo.id]);
    expect((await pedir(viejo.id)).body.codigo).toBe('ANULACION_FUERA_DE_PLAZO');
  });

  it('impresos: en $0 «ENTREGA DE TAG» sin método ni agradecimiento; con cobro, recibo normal con su leyenda; cambiar el tipo del titular no cambia el PDF', async () => {
    const ficha = (await alta('super.norte', { ...especial('Rosa Impresa', '10000240'), celular: cel() })).body;
    const enCero = ficha.ultimosTickets[0].id as string;
    const conCobro = (await emitir('super.norte', { titularId: ficha.id, alta: { tags: [{ numero: '10000241' }] }, extras: { portaTag: 1 } }, 3000)).id;
    for (const f of ['80mm', 'carta']) {
      const [a, b] = [textoPdf(await pdf(enCero, f)), textoPdf(await pdf(conCobro, f))];
      expect(a).toContain('ENTREGA DE TAG');
      expect(a).toMatch(/Folio\d+Personal especial, sin cobroNombreRosa ImpresaTAGs que recibe1TAG nuevo\$0\.00Total\$0\.00Tarjetas que recibe10000240Si tienes/);
      expect(a).not.toMatch(/RECIBO|Método|gracias|paga/);
      expect(b).toMatch(/RECIBO PAGO DE SERVICIO.*Personal especial, sin mensualidad.*Método de pagoEfectivoTAGs que recibe1TAG nuevo\$0\.00Porta tag\$30\.00Total\$30\.00Tarjetas que recibe10000241.*gracias/);
    }
    const antes = [await pdf(enCero), await pdf(conCobro), await pdf(enCero, 'carta')];
    const r = await e.api('admin.demo').post(`${V}/titulares/${ficha.id}/tipo`, { tipo: 'proveedor', motivo: 'Ahora es proveedor' });
    expect([r.status, r.body.tipo]).toEqual([200, 'proveedor']);
    const despues = [await pdf(enCero), await pdf(conCobro), await pdf(enCero, 'carta')];
    expect(despues.map((x, i) => x.equals(antes[i]))).toEqual([true, true, true]);
    expect((await detalle(enCero)).entrega).toEqual(SIN_COBRO);
  });

  it('una entrega en $0 no impide corregir los precios del día; un cobro sí. La misma llave en el alta y en otro TAG no se confunde', async () => {
    const { id, vigenteDesde, ...precios } = (await e.api('admin.demo').get(`${V}/tarifas/vigente`)).body;
    expect(id && vigenteDesde).toBeTruthy();
    const corregir = (portaTag: number) => e.api('admin.demo').post(`${V}/tarifas`, { ...precios, portaTag });
    expect((await corregir(3500)).status).toBe(201); // una versión de hoy
    const a = await alta('super.norte', especial('Misma Llave', '10000260'), 'ent-misma');
    const b = await e.api('super.norte').post(`${V}/titulares/${a.body.id}/tags`, { numero: '10000261' }).set('Idempotency-Key', 'ent-misma');
    expect([b.status, b.body.tags.map((t: { numero: string }) => t.numero), b.body.ultimosTickets.length]).toEqual([201, ['10000260', '10000261'], 2]);
    expect((await corregir(3000)).status).toBe(201);
    await emitir('caja.norte', { titularId: pedro(), extras: { portaTag: 1 } }, 3000);
    const r = await corregir(3500);
    expect([r.status, r.body.codigo]).toEqual([409, 'TARIFA_EN_USO']);
  });

  it('con precio mensual para el especial deja de ser entrega; las visitas siguen; sin tarifa vigente el alta con TAG dice qué falta', async () => {
    const { id, vigenteDesde, ...precios } = (await e.api('admin.demo').get(`${V}/tarifas/vigente`)).body;
    expect(id && vigenteDesde).toBeTruthy();
    await db.query('UPDATE tarifas SET mensual_personal_especial = 5000 WHERE privada_id = $1', [e.ids.privadas.norte]);
    try {
      const r = await previa('super.norte', { titularId: pedro(), alta: { tags: [{ numero: '10000250' }] } });
      expect([r.status, r.body.codigo]).toEqual([400, 'TAG_NUEVO_SIN_NUMERO']);
      expect((await alta('super.norte', especial('Con Precio', '10000251'))).body).toMatchObject({ ultimosTickets: [], tags: [{ estadoCobranza: 'SIN_PAGO' }] }); // como siempre
      expect((await alta('caja.norte', { tipo: 'visita_programada', nombre: 'Visita Igual', celular: cel(), tags: [{ numero: '10000252' }] })).body.ultimosTickets).toHaveLength(1);
    } finally {
      await db.query('UPDATE tarifas SET mensual_personal_especial = $2 WHERE privada_id = $1', [e.ids.privadas.norte, precios.mensualPersonalEspecial]);
    }
    await db.query("UPDATE tarifas SET vigente_desde = vigente_desde + interval '50 years' WHERE privada_id = $1", [e.ids.privadas.norte]);
    try {
      const r = await alta('caja.norte', { tipo: 'visita_programada', nombre: 'Sin Tarifa', celular: cel(), tags: [{ numero: '10000253' }] });
      expect([r.status, r.body.codigo]).toEqual([422, 'SIN_TARIFA']);
      expect((await alta('caja.norte', { tipo: 'visita_programada', nombre: 'Sin Tarifa', celular: cel() })).status).toBe(201);
    } finally {
      await db.query("UPDATE tarifas SET vigente_desde = vigente_desde - interval '50 years' WHERE privada_id = $1", [e.ids.privadas.norte]);
    }
  });

  it('migración: down se niega con 55000 si hay tickets de entrega; sin ellos, down y up repetibles', async () => {
    const owner = new Client({ connectionString: e.base.urlOwner });
    await owner.connect();
    const qr = { query: (sql: string, params?: unknown[]) => owner.query(sql, params) } as unknown as QueryRunner;
    const m = new TicketEntrega1797279300000();
    const checks = async () => (await db.query("SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname IN ('tickets_total_positivo_ck', 'tickets_entrega_tipo_ck') ORDER BY 1")).rows;
    try {
      const antes = await checks();
      expect(antes).toHaveLength(2);
      await expect(m.down(qr)).rejects.toMatchObject({ code: '55000' });
      await m.up(qr);
      expect(await checks()).toEqual(antes);
      await db.query('SET session_replication_role = replica');
      await db.query('DELETE FROM tickets WHERE entrega_tipo IS NOT NULL');
      await db.query('SET session_replication_role = DEFAULT');
      await m.down(qr);
      await m.down(qr);
      expect(await checks()).toEqual([{ conname: 'tickets_total_positivo_ck', def: 'CHECK ((total_centavos > 0))' }]);
      expect((await db.query("SELECT relforcerowsecurity AS f FROM pg_class WHERE relname = 'tickets'")).rows[0].f).toBe(true);
      await m.up(qr);
      expect(await checks()).toEqual(antes);
    } finally {
      await owner.end();
    }
  });
});

/** Con el reloj real: el corte y el reporte del mismo día, con y sin entregas en $0. */
describe('las entregas en $0 no son dinero (spec 042)', () => {
  let x: Awaited<ReturnType<typeof prepararDevoluciones>>;
  beforeAll(async () => {
    x = await prepararDevoluciones();
  });
  afterAll(() => x.cerrar());

  it('el corte, la lista y todo el reporte son idénticos con y sin entregas, también cerrado y al anularlas; solo salen en Ingresos del día', async () => {
    await x.cobrar(540);
    await x.cobrar(100, 'tarjeta');
    const entregar = async (numero: string) => {
      const r = await x.e.api('caja.norte').post(`${V}/titulares`, { tipo: 'visita_programada', nombre: `Visita ${numero}`, celular: cel(), tags: [{ numero }] });
      expect(r.status).toBe(201);
      return r.body.ultimosTickets[0] as { id: string; folio: number };
    };
    const lista = async () => {
      const l = (await x.e.api('admin.demo').get(`${V}/tickets?privada=todas&desde=${x.hoy}&hasta=${x.hoy}`)).body;
      const norte = l.totalesPorPrivada.find((p: { privadaId: string }) => p.privadaId === x.norte);
      expect(l.totalesPorPrivada.reduce((n: number, p: { tickets: number }) => n + p.tickets, 0)).toBe(l.cantidad);
      return [l.totalCentavos, norte.totalCentavos, norte.tickets - l.items.filter((f: { totalCentavos: number }) => f.totalCentavos === 0).length];
    };
    const sinIngresos = (r: Record<string, unknown>) => ({ ...r, ingresosDelDia: null, ajustes: null });
    const [corte, reporte, tickets] = [await x.corte(x.hoy), await x.reporte(x.hoy), await lista()];
    const uno = await entregar('10000270');
    const dos = await entregar('10000271');
    expect(await x.corte(x.hoy)).toEqual(corte);
    expect(await lista()).toEqual(tickets);
    const con = await x.reporte(x.hoy);
    expect(sinIngresos(con)).toEqual(sinIngresos(reporte));
    expect([con.ajustes, con.ingresosDelDia.totalCentavos]).toEqual([reporte.ajustes, 64_000]);
    expect(con.ingresosDelDia.tickets.slice(2)).toEqual([uno, dos].map((t) => expect.objectContaining({ folio: t.folio, conceptos: ['nuevo_tag'], totalCentavos: 0, ticketCentavos: 0, anulado: false })));
    const pdf = await x.e.api('admin.demo').get(`${V}/reportes/cierre/pdf?fecha=${x.hoy}`).buffer(true).parse((res, cb) => {
      const trozos: Buffer[] = [];
      res.on('data', (c: Buffer) => trozos.push(c));
      res.on('end', () => cb(null, Buffer.concat(trozos)));
    });
    expect(textoPdf(pdf.body as Buffer)).toContain('Visita 10000270TAG nuevoSin cobro$0.00');

    // Cerrado el día, entregar o anular una entrega no es un movimiento posterior.
    expect((await x.e.api('admin.demo').post(`${V}/cierres`, contando(await conCajaInicial(x.db, x.norte, { fecha: x.hoy, saldoInicialCentavos: 0, esperadoCentavos: 54_000, contadoCentavos: 54_000, retiroBancoCentavos: 0 })))).status).toBe(201);
    const cerrado = await x.corte(x.hoy);
    await entregar('10000272');
    expect((await x.e.api('admin.demo').post(`${V}/tickets/${uno.id}/solicitar-anulacion`, { motivo: 'x' })).body.estado).toBe('aprobada');
    expect(await x.corte(x.hoy)).toEqual(cerrado);
    expect(cerrado.movimientosPosteriores).toEqual([]);
    expect((await x.reporte(x.hoy)).ingresosDelDia.tickets.map((t: { folio: number }) => t.folio)).not.toContain(uno.folio);
    expect(await x.invariante()).toEqual({ entroMenosDevuelto: 640, vigentes: 640, sinDevolver: 0 });
  });
});
