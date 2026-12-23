import { CUERPO_PAGAR, entrar } from './arnes';
import { openpayFalso } from './openpay-falso';
import { R, piezas } from './pagos-piezas';

const V = '/api/v1';
type Sesion = Awaited<ReturnType<typeof entrar>>['api'];

/**
 * Spec 025 (pagos de seguimiento): suspender con un pago en línea abierto. Antes, `aprobarSuspension` solo bloqueaba los pagos que ya tenían
 * ticket: con un pago abierto la suspensión se aprobaba y, si el pago entraba después, quedaba por reembolsar (en SPEI, a mano). Ahora
 * solicitar y aprobar responden 409 `PAGO_EN_CURSO` si el TAG (o la casa) está en un pago `creando` o `pendiente`, y aprobar toma antes el
 * mismo candado de la privada que toma el Pagar para insertar, así que crear el pago y aprobar no se cruzan. F1 al 2026-12-05, D = 1.
 */
function armar() {
  const f = openpayFalso();
  const p = piezas(f, 'spei');
  const sesiones: Record<string, Sesion> = {};
  const t = {
    f, p,
    async iniciar() {
      await p.iniciar();
      for (const u of ['caja.norte', 'super.norte', 'admin.demo']) {
        const s = await entrar(p.e.app, u);
        if (s.res.body.requiereElegirPrivada) await s.api.put(`${V}/sesion/privada`, { privadaId: p.e.ids.privadas.norte });
        sesiones[u] = s.api;
      }
    },
    panel: (u: 'caja.norte' | 'super.norte' | 'admin.demo') => sesiones[u],
    tag: (n: string) => p.e.ids.tags[`norte:${n}`] as string,
    solicitar: (ruta: string, id: string) => sesiones['caja.norte'].post(`${V}/${ruta}/${id}/solicitar-suspension`, { motivo: 'Se muda' }),
    aprobar: (id: string) => sesiones['super.norte'].post(`${V}/solicitudes/${id}/aprobar`, {}),
    pagar: async (llave: string) => {
      await p.liberarLimite();
      return p.web().post(`${R}/pagos`, CUERPO_PAGAR).set('Idempotency-Key', llave);
    },
    cerrarAbiertos: () => p.e.admin.query("UPDATE pagos_en_linea SET estado = 'rechazado', actualizado_en = now() WHERE estado IN ('creando', 'pendiente')"),
    suspendido: async (tabla: 'tags' | 'unidades', id: string) =>
      (await p.e.admin.query(`SELECT ${tabla === 'tags' ? 'suspendido_desde' : 'suspendida_desde'} IS NOT NULL AS s FROM ${tabla} WHERE id = $1`, [id])).rows[0].s as boolean,
    /** Quita una solicitud pendiente (no hay ruta para rechazarla sin su resolución): deja libre al TAG o la casa para pedir otra. */
    quitarSolicitud: (id: string) => p.e.admin.query('DELETE FROM solicitudes WHERE id = $1', [id]),
    estadoSolicitud: async (id: string) => (await p.e.admin.query('SELECT estado FROM solicitudes WHERE id = $1', [id])).rows[0].estado as string,
  };
  return t;
}

describe('suspender con un pago en línea abierto: privada por TAG', () => {
  const t = armar();
  let solicitud = '';
  let pago = '';
  beforeAll(async () => {
    await t.iniciar();
    // Los tres TAGs al corriente (la suspensión no admite adeudo); María paga entonces el periodo que sigue (adelantar).
    await t.p.e.admin.query("UPDATE tags SET pagado_hasta = '2026-12-01', actualizado_en = now() WHERE id = ANY($1::uuid[])", [[t.tag('10000001'), t.tag('10000002'), t.tag('10000003')]]);
  });
  afterAll(async () => {
    await t.p.e?.cerrar();
  });

  it('con la solicitud ya pedida y sin pago, aprobar es posible; se pide aquí y se aprueba tras la prueba siguiente', async () => {
    const s = await t.solicitar('tags', t.tag('10000001'));
    expect([s.status, s.body.codigo]).toEqual([201, undefined]);
    solicitud = s.body.solicitudId;
    const r = await t.pagar('sp-1');
    expect([r.status, r.body.estado]).toEqual([201, 'pendiente']);
    pago = r.body.id;
  });

  it('aprobar con el TAG en un pago pendiente: 409 PAGO_EN_CURSO con mensaje claro; la solicitud sigue pendiente y el TAG sin suspender', async () => {
    const a = await t.aprobar(solicitud);
    expect([a.status, a.body.codigo]).toEqual([409, 'PAGO_EN_CURSO']);
    expect(a.body.mensaje).toMatch(/^Ese TAG tiene un pago en línea en curso \(una referencia de transferencia SPEI/);
    expect(a.body.mensaje).toMatch(/vuelve a intentarlo\.$/);
    expect([await t.estadoSolicitud(solicitud), await t.suspendido('tags', t.tag('10000001'))]).toEqual(['pendiente', false]);
    expect((await t.p.e.admin.query('SELECT count(*)::int AS n FROM reembolsos')).rows[0].n).toBe(0);
  });

  it('solicitar la suspensión de otro TAG del mismo titular que también está en el pago: 409 PAGO_EN_CURSO sin crear la solicitud', async () => {
    const antes = (await t.p.e.admin.query("SELECT count(*)::int AS n FROM solicitudes WHERE tipo = 'suspension'")).rows[0].n;
    const s = await t.solicitar('tags', t.tag('10000002'));
    expect([s.status, s.body.codigo]).toEqual([409, 'PAGO_EN_CURSO']);
    expect((await t.p.e.admin.query("SELECT count(*)::int AS n FROM solicitudes WHERE tipo = 'suspension'")).rows[0].n).toBe(antes);
  });

  it('es por TAG, no por privada: el TAG de otro titular que no está en el pago se solicita y se aprueba', async () => {
    const s = await t.solicitar('tags', t.tag('10000003'));
    expect([s.status, s.body.codigo]).toEqual([201, undefined]);
    const a = await t.aprobar(s.body.solicitudId);
    expect([a.status, a.body.codigo, await t.suspendido('tags', t.tag('10000003'))]).toEqual([200, undefined, true]);
  });

  it('un pago que ya no está abierto (rechazado) no estorba: aprobar es 200 y el TAG queda suspendido', async () => {
    await t.cerrarAbiertos();
    expect((await t.p.e.admin.query('SELECT estado FROM pagos_en_linea WHERE id = $1', [pago])).rows[0].estado).toBe('rechazado');
    const a = await t.aprobar(solicitud);
    expect([a.status, a.body.codigo, await t.suspendido('tags', t.tag('10000001'))]).toEqual([200, undefined, true]);
  });

  it('crear el pago y aprobar a la vez nunca dejan un TAG suspendido dentro de un pago abierto (sin 500)', async () => {
    const tag = t.tag('10000002');
    const invariante = async () => (await t.p.e.admin.query(
      `SELECT count(*)::int AS n FROM pagos_en_linea WHERE estado IN ('creando', 'pendiente') AND borrador -> 'renglones' @> jsonb_build_array(jsonb_build_object('tagId', $1::text))
         AND EXISTS (SELECT 1 FROM tags WHERE id = $2::uuid AND suspendido_desde IS NOT NULL)`, [tag, tag],
    )).rows[0].n as number;
    const resultados: string[] = [];
    for (let i = 0; i < 4; i++) {
      await t.cerrarAbiertos();
      await t.p.e.admin.query("UPDATE tags SET suspendido_desde = NULL, pagado_hasta = '2026-12-01', actualizado_en = now() WHERE id = $1", [tag]);
      const s = await t.solicitar('tags', tag);
      expect([i, s.status]).toEqual([i, 201]);
      const [a, r] = await Promise.all([t.aprobar(s.body.solicitudId), t.pagar(`sp-carrera-${i}`)]);
      expect([i, a.status < 500, r.status < 500]).toEqual([i, true, true]);
      expect([i, await invariante()]).toEqual([i, 0]);
      resultados.push(`${a.status}/${r.status}`);
      // Lo que se aprobó nunca deja al TAG fuera de la solicitud: o suspendido o 409 PAGO_EN_CURSO.
      expect([i, a.status === 200 ? true : a.body.codigo === 'PAGO_EN_CURSO']).toEqual([i, true]);
      await t.quitarSolicitud(s.body.solicitudId);
    }
    expect(resultados).toHaveLength(4);
  });
});

describe('suspender con un pago en línea abierto: privada por casa', () => {
  const t = armar();
  let casa = '';
  let solicitud = '';
  beforeAll(async () => {
    await t.iniciar();
    const { e } = t.p;
    const tarifa = await t.panel('admin.demo').post(`${V}/tarifas`, {
      mensualResidente: 9000, mensualProveedor: 11500, mensualPersonalEspecial: 0, cicloEscolar: 20000, nuevoTag: 20000, reposicion: 15000, portaTag: 3000,
      ivaBp: 1600, mensualUnidad: 25000,
    });
    expect(tarifa.status).toBe(201);
    expect((await t.panel('admin.demo').patch(`${V}/configuracion`, { modalidadCobro: 'por_unidad' })).status).toBe(200);
    casa = (await e.admin.query("SELECT id FROM unidades WHERE clave = 'UNO-A-101'")).rows[0].id;
    await e.admin.query("UPDATE unidades SET pagado_hasta = '2026-12-01' WHERE id = $1", [casa]);
    await e.admin.query("UPDATE tags SET pagado_hasta = '2026-12-01', actualizado_en = now() WHERE titular_id = $1 AND NOT sin_cobro AND estado_admin <> 'cancelado'", [e.ids.titulares.maria]);
  });
  afterAll(async () => {
    await t.p.e?.cerrar();
  });

  it('con la cuota de la casa en un pago pendiente: solicitar y aprobar son 409 PAGO_EN_CURSO (la casa); sin el pago, 201 y 200', async () => {
    const previa = await t.solicitar('unidades', casa);
    expect([previa.status, previa.body.codigo]).toEqual([201, undefined]);
    solicitud = previa.body.solicitudId;
    const r = await t.pagar('sp-casa');
    expect([r.status, r.body.estado, r.body.conceptos.map((c: { tipo: string }) => c.tipo)]).toEqual([201, 'pendiente', ['cuota_unidad']]);

    const a = await t.aprobar(solicitud);
    expect([a.status, a.body.codigo]).toEqual([409, 'PAGO_EN_CURSO']);
    expect(a.body.mensaje).toMatch(/^Esa casa tiene un pago en línea en curso/);
    expect([await t.estadoSolicitud(solicitud), await t.suspendido('unidades', casa)]).toEqual(['pendiente', false]);
    await t.quitarSolicitud(solicitud);
    const otra = await t.solicitar('unidades', casa);
    expect([otra.status, otra.body.codigo]).toEqual([409, 'PAGO_EN_CURSO']);

    await t.cerrarAbiertos();
    const libre = await t.solicitar('unidades', casa);
    expect([libre.status, libre.body.codigo]).toEqual([201, undefined]);
    const ok = await t.aprobar(libre.body.solicitudId);
    expect([ok.status, ok.body.codigo, await t.suspendido('unidades', casa)]).toEqual([200, undefined, true]);
  });
});
