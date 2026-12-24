import { Client } from 'pg';
import { DataSource } from 'typeorm';
import { conContexto } from '../src/db/contexto';
import { ContextoSolicitud } from '../src/db/contexto-solicitud';
import { CobroService, type TicketACrear } from '../src/modulos/cobro/cobro.service';
import { escenarioHttp, textoPdf } from './arnes';

/**
 * Reanudar al cobrar, TAG (spec 036, T2). Hoy 2026-12-05 (H = 2026-12), día de inicio 1, gracia 1, mensualidad de residente $90.00.
 * Cada caso deja su TAG en el estado que necesita con SQL (suspendido desde S0 con su pagado hasta) y mide con SQL.
 * Regla (`pagadoHastaAlReanudar`): P < S0 recorre la deuda previa para que termine en H-1 (P' = P + (H - S0)); sin pagado, P' = H-1.
 * Con P = ago y S0 = oct, P' = oct: el ticket cobra nov y dic (2 meses, $180.00) y reactiva.
 */
const V = '/api/v1';
const MES = 9000;
const MES_PROVEEDOR = 11500;

describe('reanudar al cobrar: TAG (spec 036 T2)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  let n = 0;
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte', 'caja2.norte']);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
  });
  afterAll(async () => {
    await db.end();
    await e.cerrar();
  });

  const tag = (numero: string) => e.ids.tags[`norte:${numero}`];
  const motivo = 'Regresó el residente';
  const suspendido = async (numero: string, pagado: string | null, s0: string | null) => {
    await db.query('UPDATE tags SET pagado_hasta = $2, suspendido_desde = $3, reanudado_periodo = NULL WHERE id = $1', [tag(numero), pagado, s0]);
  };
  const fila = async (numero: string) =>
    (await db.query("SELECT to_char(pagado_hasta, 'YYYY-MM') AS p, to_char(suspendido_desde, 'YYYY-MM') AS s, to_char(reanudado_periodo, 'YYYY-MM') AS r FROM tags WHERE id = $1", [tag(numero)])).rows[0] as { p: string | null; s: string | null; r: string | null };
  const tickets = async (titular: string): Promise<number> => (await db.query('SELECT count(*)::int AS n FROM tickets WHERE titular_id = $1', [titular])).rows[0].n;
  const reanudar = { motivo };
  const renglon = (numero: string, extra: object = {}) => ({ tagId: tag(numero), esquema: 'mensual', desde: '2026-11', meses: 2, reanudar, ...extra });
  const cobrar = (u: string, borrador: object, total: number, llave = `reanudar-${++n}`) =>
    e.api(u).post(`${V}/tickets`, { metodo: 'efectivo', totalEsperadoCentavos: total, ...borrador }).set('Idempotency-Key', llave);
  const previa = (borrador: object, u = 'caja.norte') => e.api(u).post(`${V}/cobro/vista-previa`, { metodo: 'efectivo', ...borrador });
  const resumen = (r: { status: number; body: { codigo?: string } }) => [r.status, r.body.codigo];

  it('la propuesta con reanudarTagId trae lo que se reactiva con su `reanuda` y no repite el aviso SUSPENDIDO; sin el parámetro, el TAG sigue como aviso', async () => {
    await suspendido('10000003', '2026-08-01', '2026-10-01');
    const ana = e.ids.titulares.ana;
    const sin = (await e.api('caja.norte').get(`${V}/cobro/propuesta?titularId=${ana}`)).body;
    expect(sin.avisos).toEqual([expect.objectContaining({ numero: '10000003', motivo: 'SUSPENDIDO' })]);
    expect(sin.renglones.some((r: { numero: string }) => r.numero === '10000003')).toBe(false);
    const con = await e.api('caja.norte').get(`${V}/cobro/propuesta?titularId=${ana}&reanudarTagId=${tag('10000003')}`);
    expect(con.status).toBe(200);
    expect(con.body.avisos.filter((a: { numero: string }) => a.numero === '10000003')).toEqual([]);
    const r = con.body.renglones.find((x: { numero: string }) => x.numero === '10000003');
    expect([r.desdeMes, r.meses, r.reanuda]).toEqual(['2026-11', 2, { desde: '2026-10', pagadoHasta: '2026-08', adeudoPrevio: { desde: '2026-09', hasta: '2026-09', meses: 1 } }]);
    // No escribió nada.
    expect(await fila('10000003')).toEqual({ p: '2026-08', s: '2026-10', r: null });
    expect(await tickets(ana)).toBe(0);
  });

  it('reanudarTagId y reanudarCasa juntos: 400; un TAG que ya no está suspendido se ignora (reanuda nulo)', async () => {
    const ana = e.ids.titulares.ana;
    const dos = await e.api('caja.norte').get(`${V}/cobro/propuesta?titularId=${ana}&reanudarTagId=${tag('10000003')}&reanudarCasa=true`);
    expect(resumen(dos)).toEqual([400, 'VALIDACION']);
    await suspendido('10000003', '2026-12-01', null);
    const r = await e.api('caja.norte').get(`${V}/cobro/propuesta?titularId=${ana}&reanudarTagId=${tag('10000003')}`);
    expect(r.status).toBe(200);
    expect(r.body.renglones.every((x: { reanuda: unknown }) => x.reanuda === null)).toBe(true);
  });

  it('la vista previa con reanudar calcula con el pagado hasta recalculado y no escribe', async () => {
    await suspendido('10000003', '2026-08-01', '2026-10-01');
    const ana = e.ids.titulares.ana;
    const r = await previa({ titularId: ana, renglones: [renglon('10000003')] });
    expect(r.status).toBe(200);
    expect(r.body.totalCentavos).toBe(2 * MES);
    const t = r.body.tags.find((x: { numero: string }) => x.numero === '10000003');
    expect([t.pagadoHastaAnterior, t.pagadoHastaNuevo, t.estadoActual, t.reanuda]).toEqual([
      '2026-10', '2026-12', 'SUSPENDER', { desde: '2026-10', pagadoHasta: '2026-08', adeudoPrevio: { desde: '2026-09', hasta: '2026-09', meses: 1 } },
    ]);
    expect(await fila('10000003')).toEqual({ p: '2026-08', s: '2026-10', r: null });
    expect(await tickets(ana)).toBe(0);
  });

  it('cobrar con reanudar: un ticket que paga y reactiva en la misma transacción, con bitácora, columnas del renglón y `reanuda` en la respuesta', async () => {
    await suspendido('10000003', '2026-08-01', '2026-10-01');
    const ana = e.ids.titulares.ana;
    const r = await cobrar('caja.norte', { titularId: ana, renglones: [renglon('10000003')] }, 2 * MES);
    expect(r.status).toBe(201);
    expect(r.body.tags[0].reanuda).toEqual({ desde: '2026-10', pagadoHasta: '2026-08', adeudoPrevio: { desde: '2026-09', hasta: '2026-09', meses: 1 } });
    // El TAG queda activo y pagado hasta dic; nadie escribe `reanudado_periodo`.
    expect(await fila('10000003')).toEqual({ p: '2026-12', s: null, r: null });
    const renglones = (await db.query("SELECT to_char(suspendido_desde_anterior, 'YYYY-MM') AS s, to_char(pagado_hasta_suspendido, 'YYYY-MM') AS p, to_char(pagado_hasta_anterior, 'YYYY-MM') AS a FROM ticket_renglones WHERE ticket_id = $1 ORDER BY id", [r.body.id])).rows;
    expect(renglones).toEqual([{ s: '2026-10', p: '2026-08', a: '2026-10' }]);
    const log = (await db.query("SELECT accion, motivo, antes, despues FROM bitacora WHERE entidad = 'tag' AND entidad_id = $1 AND accion = 'reanudar'", [tag('10000003')])).rows;
    expect(log).toEqual([
      expect.objectContaining({ motivo, antes: { suspendidoDesde: '2026-10', pagadoHasta: '2026-08' }, despues: { suspendidoDesde: null, pagadoHasta: '2026-12', ticketId: r.body.id, folio: r.body.folio } }),
    ]);
    // El detalle del ticket lo sigue mostrando después.
    const detalle = await e.api('caja.norte').get(`${V}/tickets/${r.body.id}`);
    expect(detalle.body.tags[0].reanuda).toEqual(r.body.tags[0].reanuda);
    // El PDF dice que incluye el adeudo anterior a la suspensión.
    const pdf = await e.api('caja.norte').get(`${V}/tickets/${r.body.id}/pdf`).buffer(true).parse((res, cb) => {
      const trozos: Buffer[] = [];
      res.on('data', (c: Buffer) => trozos.push(c));
      res.on('end', () => cb(null, Buffer.concat(trozos)));
    });
    expect(textoPdf(pdf.body as Buffer)).toContain('Incluye sep 2026, adeudo anterior a la suspensión.');
  });

  it('un TAG que nunca había pagado: reactiva y cobra solo el periodo en curso, sin adeudo previo', async () => {
    await suspendido('10000010', null, '2026-11-01');
    const p = await previa({ titularId: e.ids.titulares.jardines, renglones: [{ tagId: tag('10000010'), esquema: 'mensual', desde: '2026-12', meses: 1, reanudar }] });
    expect([p.status, p.body.totalCentavos, p.body.tags[0].reanuda]).toEqual([200, MES_PROVEEDOR, { desde: '2026-11', pagadoHasta: null, adeudoPrevio: null }]);
    const r = await cobrar('caja.norte', { titularId: e.ids.titulares.jardines, renglones: [{ tagId: tag('10000010'), esquema: 'mensual', desde: '2026-12', meses: 1, reanudar }] }, MES_PROVEEDOR);
    expect(r.status).toBe(201);
    expect(await fila('10000010')).toEqual({ p: '2026-12', s: null, r: null });
  });

  it('anualidad: la propuesta calcula con el pagado hasta recalculado; basta `reanudar` en uno de sus dos renglones y se compara el `desde` del año', async () => {
    await suspendido('10000003', '2026-08-01', '2026-10-01');
    const ana = e.ids.titulares.ana;
    const prop = (await e.api('caja.norte').get(`${V}/cobro/propuesta?titularId=${ana}&reanudarTagId=${tag('10000003')}`)).body.renglones.find((x: { numero: string }) => x.numero === '10000003');
    expect(prop.anualidad).toEqual({ vencidas: { desde: '2026-11', meses: 1 }, desde: '2026-12', hasta: '2027-11' });
    const vencidas = { tagId: tag('10000003'), esquema: 'mensual', desde: '2026-11', meses: 1 };
    const anual = (desde: string, extra: object = {}) => ({ titularId: ana, renglones: [vencidas, { tagId: tag('10000003'), esquema: 'anual', desde, ...extra }] });
    const total = MES + 12 * MES;
    // Sin `reanudar` en ninguno: sigue suspendido. Con un `desde` que no es donde empieza el año: MESES_CAMBIARON. Con `reanudar` solo en el anual: reactiva.
    expect(resumen(await cobrar('caja.norte', anual('2026-12'), total))).toEqual([422, 'TAG_SUSPENDIDO']);
    const mal = await cobrar('caja.norte', anual('2027-01', { reanudar }), total);
    expect([mal.status, mal.body.codigo]).toEqual([409, 'MESES_CAMBIARON']);
    expect((await fila('10000003')).s).toBe('2026-10');
    const ok = await cobrar('caja.norte', anual('2026-12', { reanudar }), total);
    expect(ok.status).toBe(201);
    expect(await fila('10000003')).toEqual({ p: '2027-11', s: null, r: null });
    // Las columnas de lo reactivado van en un solo renglón del TAG.
    const marcados = (await db.query('SELECT tipo FROM ticket_renglones WHERE ticket_id = $1 AND suspendido_desde_anterior IS NOT NULL', [ok.body.id])).rows;
    expect(marcados).toHaveLength(1);
  });

  describe('errores: ningún ticket y el TAG sigue suspendido', () => {
    const intacto = async () => {
      expect(await fila('10000003')).toEqual({ p: '2026-08', s: '2026-10', r: null });
      expect(await tickets(e.ids.titulares.ana)).toBe(tickets0);
    };
    let tickets0 = 0;
    beforeEach(async () => {
      await suspendido('10000003', '2026-08-01', '2026-10-01');
      tickets0 = await tickets(e.ids.titulares.ana);
    });
    const ana = () => e.ids.titulares.ana;

    it('sin `reanudar`, el TAG suspendido sigue sin cobrarse (TAG_SUSPENDIDO)', async () => {
      const r = await cobrar('caja.norte', { titularId: ana(), renglones: [renglon('10000003', { reanudar: undefined })] }, 2 * MES);
      expect(resumen(r)).toEqual([422, 'TAG_SUSPENDIDO']);
      await intacto();
    });

    it('motivo vacío: 422 MOTIVO_REQUERIDO', async () => {
      const r = await cobrar('caja.norte', { titularId: ana(), renglones: [renglon('10000003', { reanudar: { motivo: '   ' } })] }, 2 * MES);
      expect([r.status, r.body.codigo, r.body.mensaje]).toEqual([422, 'MOTIVO_REQUERIDO', 'Reanudar necesita un motivo.']);
      await intacto();
    });

    it('pago parcial del adeudo: REANUDAR_SIN_MES con el periodo en `detalles`, en la vista previa y en el ticket', async () => {
      const b = { titularId: ana(), renglones: [renglon('10000003', { meses: 1 })] };
      const p = await previa(b);
      const t = await cobrar('caja.norte', b, MES);
      for (const r of [p, t]) {
        expect([r.status, r.body.codigo, r.body.detalles]).toEqual([422, 'REANUDAR_SIN_MES', { tagId: tag('10000003'), periodo: '2026-12' }]);
        expect(r.body.mensaje).toBe('Para reactivar el TAG 10000003, el ticket tiene que pagar hasta dic 2026.');
      }
      await intacto();
    });

    it('reponer el TAG que se reactiva en el mismo ticket: sigue siendo TAG_SUSPENDIDO (la reposición no reactiva)', async () => {
      const r = await cobrar('caja.norte', { titularId: ana(), renglones: [renglon('10000003')], extras: { reposicion: [{ tagAnteriorId: tag('10000003'), numeroNuevo: '10000902' }] } }, 3 * MES);
      expect(resumen(r)).toEqual([422, 'TAG_SUSPENDIDO']);
      await intacto();
    });

    it('total distinto: TOTAL_CAMBIO y el TAG sigue suspendido', async () => {
      const r = await cobrar('caja.norte', { titularId: ana(), renglones: [renglon('10000003')] }, MES);
      expect(resumen(r)).toEqual([409, 'TOTAL_CAMBIO']);
      await intacto();
    });

    it('pago en línea o TAG del alta con `reanudar`: 400 VALIDACION', async () => {
      const linea = await cobrar('caja.norte', { titularId: ana(), metodo: 'en_linea', renglones: [renglon('10000003')] }, 2 * MES);
      expect([linea.status, linea.status === 400 ? linea.body.codigo : 'otro']).toEqual([400, 'VALIDACION']);
      const alta = await previa({ titularId: ana(), alta: { tags: [{ numero: '10000099' }], vehiculos: [] }, renglones: [{ tagIndiceAlta: 0, esquema: 'mensual', meses: 1, reanudar }] });
      expect(resumen(alta)).toEqual([400, 'VALIDACION']);
      await intacto();
    });

    it('descuento que deja el mes en $0: REANUDAR_EN_CERO con el máximo (servicio - 1), antes de DESCUENTO_EXCEDE; por TAG y del total', async () => {
      const porTag = { alcance: 'tags', tags: [{ tagId: tag('10000003'), montoCentavos: 2 * MES }], motivo: 'Cortesía' };
      const total = { alcance: 'total', montoCentavos: 2 * MES, motivo: 'Cortesía' };
      for (const descuento of [porTag, total]) {
        const b = { titularId: ana(), renglones: [renglon('10000003')], descuento };
        for (const r of [await previa(b), await cobrar('caja.norte', b, 1)]) {
          expect([r.status, r.body.codigo, r.body.detalles]).toEqual([422, 'REANUDAR_EN_CERO', { tagId: tag('10000003'), maximoCentavos: 2 * MES - 1 }]);
          expect(r.body.mensaje).toBe('El descuento deja en $0.00 el mes del TAG 10000003 y así no se puede reactivar. Baja el descuento.');
        }
      }
      await intacto();
      // Un descuento menor sí se cobra y reactiva.
      const ok = await cobrar('admin.demo', { titularId: ana(), renglones: [renglon('10000003')], descuento: { alcance: 'total', montoCentavos: 2 * MES - 1, motivo: 'Cortesía' } }, 1);
      expect(ok.status).toBe(201);
      expect((await fila('10000003')).s).toBeNull();
    });
  });

  describe('dos cajas con la pantalla de antes', () => {
    it('simultáneas con llaves distintas: un ticket y un 409 YA_REANUDADO; el TAG queda pagado una sola vez', async () => {
      await suspendido('10000003', '2026-08-01', '2026-10-01');
      const ana = e.ids.titulares.ana;
      const antes = await tickets(ana);
      const b = { titularId: ana, renglones: [renglon('10000003')] };
      const [a, c] = await Promise.all([cobrar('caja.norte', b, 2 * MES, 'rc-A'), cobrar('caja2.norte', b, 2 * MES, 'rc-B')]);
      expect([a.status, c.status].sort()).toEqual([201, 409]);
      const perdedora = a.status === 409 ? a : c;
      expect([perdedora.body.codigo, perdedora.body.detalles]).toEqual(['YA_REANUDADO', { tagId: tag('10000003'), numero: '10000003' }]);
      expect(perdedora.body.mensaje).toBe('El TAG 10000003 ya se había reactivado. Este cobro no se hizo.');
      expect(await tickets(ana)).toBe(antes + 1);
      expect(await fila('10000003')).toEqual({ p: '2026-12', s: null, r: null });
    });

    it('en secuencia: la segunda caja recibe 409 YA_REANUDADO y nada cambia', async () => {
      await suspendido('10000003', '2026-08-01', '2026-10-01');
      const ana = e.ids.titulares.ana;
      const b = { titularId: ana, renglones: [renglon('10000003')] };
      expect((await cobrar('caja.norte', b, 2 * MES)).status).toBe(201);
      const antes = await tickets(ana);
      const segunda = await cobrar('caja2.norte', b, 2 * MES);
      expect(resumen(segunda)).toEqual([409, 'YA_REANUDADO']);
      expect(await tickets(ana)).toBe(antes);
      expect(await fila('10000003')).toEqual({ p: '2026-12', s: null, r: null });
    });

    it('la misma llave devuelve el mismo ticket, simultánea o después de un corte de red', async () => {
      await suspendido('10000003', '2026-08-01', '2026-10-01');
      const ana = e.ids.titulares.ana;
      const antes = await tickets(ana);
      const b = { titularId: ana, renglones: [renglon('10000003')] };
      const rs = await Promise.all([cobrar('caja.norte', b, 2 * MES, 'rc-misma'), cobrar('caja.norte', b, 2 * MES, 'rc-misma')]);
      expect(rs.map((r) => r.status)).toEqual([201, 201]);
      expect(rs[0].body.id).toBe(rs[1].body.id);
      const reintento = await cobrar('caja.norte', b, 2 * MES, 'rc-misma');
      expect([reintento.status, reintento.body.id]).toEqual([201, rs[0].body.id]);
      expect(await tickets(ana)).toBe(antes + 1);
    });

    it('el mes cambió antes de reactivar: MESES_CAMBIARON si `desde` no es el que toca (YA_REANUDADO va primero)', async () => {
      await suspendido('10000003', '2026-08-01', '2026-10-01');
      const ana = e.ids.titulares.ana;
      const r = await cobrar('caja.norte', { titularId: ana, renglones: [renglon('10000003', { desde: '2026-10', meses: 3 })] }, 3 * MES);
      expect([r.status, r.body.codigo, r.body.detalles]).toEqual([409, 'MESES_CAMBIARON', { tagId: tag('10000003'), esperado: '2026-11', recibido: '2026-10' }]);
      expect(await fila('10000003')).toEqual({ p: '2026-08', s: '2026-10', r: null });
    });
  });

  describe('el pago en línea (la pasarela) ni exige `desde` ni reactiva', () => {
    /** Cobra como la confirmación de un pago: rol `pasarela`, `ejecutarAutorSistema` y el borrador tal cual (sin `desde`). */
    const enPasarela = (borrador: object, llave: string) => {
      const norte = e.ids.privadas.norte;
      const contexto = e.app.get(ContextoSolicitud);
      return conContexto(e.app.get(DataSource), { empresaId: e.ids.empresas.innovaccess, privadas: [norte], privadaId: norte, rol: 'pasarela' }, (m) =>
        contexto.ejecutarAutorSistema(m, { empresaId: e.ids.empresas.innovaccess, privadaId: norte, autor: 'pasarela' }, async () => {
          const previa = await e.app.get(CobroService).vistaPrevia({ metodo: 'en_linea', ...borrador } as never);
          return e.app.get(CobroService).crear({ metodo: 'en_linea', ...borrador, totalEsperadoCentavos: previa.totalCentavos } as TicketACrear, llave);
        }),
      ) as Promise<{ id: string }>;
    };

    it('sin `desde` cobra (no hay DESDE_REQUERIDO) a un TAG al corriente', async () => {
      await suspendido('10000003', '2026-12-01', null);
      const r = await enPasarela({ titularId: e.ids.titulares.ana, renglones: [{ tagId: tag('10000003'), esquema: 'mensual', meses: 1 }] }, 'pasarela-sin-desde');
      expect(r.id).toBeTruthy();
      expect((await fila('10000003')).p).toBe('2027-01');
    });

    it('con `reanudar` lo rechaza (400 VALIDACION) y el TAG sigue suspendido; sin `reanudar`, un TAG suspendido da TAG_SUSPENDIDO', async () => {
      await suspendido('10000003', '2026-08-01', '2026-10-01');
      const antes = await tickets(e.ids.titulares.ana);
      await expect(enPasarela({ titularId: e.ids.titulares.ana, renglones: [renglon('10000003')] }, 'pasarela-reanuda')).rejects.toMatchObject({ response: expect.objectContaining({ codigo: 'VALIDACION' }) });
      await expect(enPasarela({ titularId: e.ids.titulares.ana, renglones: [renglon('10000003', { reanudar: undefined })] }, 'pasarela-suspendido')).rejects.toMatchObject({ response: expect.objectContaining({ codigo: 'TAG_SUSPENDIDO' }) });
      expect(await fila('10000003')).toEqual({ p: '2026-08', s: '2026-10', r: null });
      expect(await tickets(e.ids.titulares.ana)).toBe(antes);
    });
  });

  describe('permisos y camino directo', () => {
    it('el cajero reactiva al cobrar (201) pero el camino directo POST /tags/:id/estado le da 403', async () => {
      await suspendido('10000003', '2026-08-01', '2026-10-01');
      const directo = await e.api('caja.norte').post(`${V}/tags/${tag('10000003')}/estado`, { accion: 'reanudar', motivo });
      expect(resumen(directo)).toEqual([403, 'SIN_PERMISO']);
      expect((await fila('10000003')).s).toBe('2026-10');
      const r = await cobrar('caja.norte', { titularId: e.ids.titulares.ana, renglones: [renglon('10000003')] }, 2 * MES);
      expect(r.status).toBe(201);
    });

    it('el camino directo de un TAG que se cobra: 422 REANUDAR_AL_COBRAR (supervisor); con motivo vacío manda MOTIVO_REQUERIDO', async () => {
      await suspendido('10000003', '2026-08-01', '2026-10-01');
      const vacio = await e.api('super.norte').post(`${V}/tags/${tag('10000003')}/estado`, { accion: 'reanudar', motivo: '  ' });
      expect(resumen(vacio)).toEqual([422, 'MOTIVO_REQUERIDO']);
      const r = await e.api('super.norte').post(`${V}/tags/${tag('10000003')}/estado`, { accion: 'reanudar', motivo });
      expect([r.status, r.body.codigo, r.body.mensaje]).toEqual([422, 'REANUDAR_AL_COBRAR', 'Recarga la página: ahora se reactiva al cobrar.']);
      expect(await fila('10000003')).toEqual({ p: '2026-08', s: '2026-10', r: null });
    });

    it('el camino directo sigue para un TAG sin cobro y no escribe `reanudado_periodo`', async () => {
      await suspendido('10000003', '2026-08-01', '2026-10-01');
      await db.query('UPDATE tags SET sin_cobro = true WHERE id = $1', [tag('10000003')]);
      const r = await e.api('super.norte').post(`${V}/tags/${tag('10000003')}/estado`, { accion: 'reanudar', motivo });
      expect(r.status).toBe(200);
      expect(await fila('10000003')).toEqual({ p: '2026-10', s: null, r: null });
      await db.query('UPDATE tags SET sin_cobro = false WHERE id = $1', [tag('10000003')]);
    });
  });
});
