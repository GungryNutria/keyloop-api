import { conContexto } from '../src/db/contexto';
import { crearDs, escenarioHttp, conDesde } from './arnes';

/** AC-33 (RNF-7): cada total se reconstruye al centavo con sus renglones y el pagado hasta de cada TAG es el último mes de sus tickets vigentes. */
describe('cuadre de cuentas (AC-33, RNF-7)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  const V = '/api/v1';
  let llave = 0;
  const tag = (n: string) => e.ids.tags[`norte:${n}`];
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte']);
  });
  afterAll(() => e.cerrar());

  const cobrar = async (borrador: object, total: number) => {
    const r = await e.api('caja.norte').post(`${V}/tickets`, await conDesde(e.api('caja.norte'), { metodo: 'efectivo', totalEsperadoCentavos: total, ...borrador })).set('Idempotency-Key', `cu-${++llave}`);
    expect(r.status).toBe(201);
    return r.body as { id: string; folio: number };
  };
  const anular = async (id: string) => {
    const s = await e.api('caja.norte').post(`${V}/tickets/${id}/solicitar-anulacion`, { motivo: 'cuadre', devolucion: { montoCentavos: 0 } });
    expect((await e.api('super.norte').post(`${V}/solicitudes/${s.body.solicitudId}/aprobar`, {})).status).toBe(200);
  };

  it('después de AC-40 a AC-45, AC-16 y AC-19, los totales y los pagados hasta cuadran', async () => {
    const { maria, ana, jardines, luis } = e.ids.titulares;
    // AC-19: reposición de 10000002 (003/REQ-26: el TAG nuevo queda activo al confirmar, sin activación)
    await cobrar({ titularId: maria, renglones: [], extras: { reposicion: [{ tagAnteriorId: tag('10000002'), numeroNuevo: '10000777' }] } }, 15000);
    // AC-40, AC-41, AC-42, AC-43
    const t40 = await cobrar({ titularId: maria, renglones: [{ tagId: tag('10000001'), esquema: 'mensual', meses: 1 }] }, 9000);
    await cobrar({ titularId: ana, metodo: 'tarjeta', renglones: [{ tagId: tag('10000003'), esquema: 'anual' }] }, 108000);
    await cobrar({ titularId: jardines, renglones: [{ tagId: tag('10000010'), esquema: 'mensual', meses: 3 }] }, 34500);
    // Spec 026: María debe vencidos (10000777 hereda sep de 10000002) y no da de alta otro TAG sin pagarlos; el TAG nuevo va a Ana.
    await cobrar({ titularId: ana, alta: { tags: [{ numero: '10000005' }] }, renglones: [{ tagIndiceAlta: 0, esquema: 'mensual', meses: 1 }], extras: { nuevoTag: 1, portaTag: 1 } }, 32000);
    // spec 006: el descuento es libre (en pesos, con justificación); el cuadre B-2 se conserva
    await cobrar({ titularId: jardines, renglones: [{ tagId: tag('10000010'), esquema: 'mensual', meses: 2 }], descuento: { alcance: 'total', montoCentavos: 2300, motivo: 'prueba' }, ajuste: { montoCentavos: 500, motivo: 'prueba' } }, 23000 - 2300 + 500);
    await cobrar({ titularId: luis, renglones: [{ tagId: tag('10000020'), esquema: 'ciclo', vigenteHasta: '2028-07-31' }] }, 20000);
    // AC-16: se anula el ticket de AC-40
    await anular(t40.id);

    const ds = crearDs(e.base.urlApp, 2);
    await ds.initialize();
    const ctx = { empresaId: e.ids.empresas.innovaccess, privadas: [e.ids.privadas.norte], rol: 'administrador' } as const;
    const { tickets, tags } = await conContexto(ds, ctx, async (m) => ({
      tickets: await m.query(
        `SELECT t.folio::int AS folio, t.estado, t.total_centavos::int AS total, t.base_iva_centavos::int AS base, t.iva_centavos::int AS iva, t.iva_bp, t.ajuste_centavos::int AS ajuste,
                t.descuento_centavos::int AS descuento, t.subtotal_centavos::int AS subtotal, t.extras_centavos::int AS extras, t.requiere_factura,
                COALESCE((SELECT sum(r.importe_centavos) FROM ticket_renglones r WHERE r.ticket_id = t.id), 0)::int AS renglones
         FROM tickets t ORDER BY t.folio`,
      ),
      tags: await m.query(
        `SELECT g.numero, g.pagado_hasta::text AS actual,
                (SELECT max(r.hasta_mes) FROM ticket_renglones r JOIN tickets t ON t.id = r.ticket_id
                  WHERE r.tag_id = g.id AND t.estado = 'vigente' AND r.tipo IN ('mensual','anual','ciclo'))::text AS esperado
         FROM tags g ORDER BY g.numero`,
      ),
    }));
    await ds.destroy();

    expect(tickets).toHaveLength(7);
    for (const t of tickets) {
      // total = base + IVA; base = subtotal + extras; todo se reconstruye con los renglones, el ajuste y el descuento
      expect([t.folio, t.total]).toEqual([t.folio, t.base + t.iva]);
      expect([t.folio, t.base]).toEqual([t.folio, t.subtotal + t.extras]);
      expect([t.folio, t.base]).toEqual([t.folio, t.renglones + t.ajuste - t.descuento]);
      expect([t.folio, t.iva]).toEqual([t.folio, t.requiere_factura ? Math.floor((t.base * t.iva_bp + 5000) / 10000) : 0]);
    }
    expect(tickets.map((t: { folio: number; estado: string }) => [t.folio, t.estado])).toEqual([[40249, 'vigente'], [40250, 'anulado'], [40251, 'vigente'], [40252, 'vigente'], [40253, 'vigente'], [40254, 'vigente'], [40255, 'vigente']]);
    expect(tickets.filter((t: { estado: string }) => t.estado === 'anulado')).toHaveLength(1);

    // el pagado hasta de cada TAG es el último mes de sus tickets vigentes; sin tickets vigentes, el que traía
    const inicial: Record<string, string> = {
      '10000001': '2026-11-01', '10000002': '2026-09-01', '10000003': '2026-12-01', '10000004': '2026-07-01', '10000010': '2026-11-01', '10000020': '2027-07-01', '10000777': '2026-09-01',
    };
    for (const g of tags as { numero: string; actual: string | null; esperado: string | null }[]) {
      expect([g.numero, g.actual]).toEqual([g.numero, g.esperado ?? inicial[g.numero] ?? null]);
    }
    const por = Object.fromEntries((tags as { numero: string; actual: string | null }[]).map((g) => [g.numero, g.actual]));
    expect(por['10000001']).toBe('2026-11-01'); // el ticket de AC-40 se anuló: vuelve a nov 2026
    expect(por['10000003']).toBe('2027-12-01'); // anualidad desde ene 2027
    expect(por['10000010']).toBe('2027-04-01'); // 3 + 2 meses a partir de dic 2026
    expect(por['10000005']).toBe('2026-12-01');
    expect(por['10000020']).toBe('2028-07-01');
  });
});
