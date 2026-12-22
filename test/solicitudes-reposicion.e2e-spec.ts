import { Client } from 'pg';
import { escenarioHttp } from './arnes';

/** AC-26 (REQ-28): ningún flujo nuevo deja un TAG en PENDIENTE DE ACTIVAR ni crea una solicitud de activación. */
describe('sin PENDIENTE DE ACTIVAR ni solicitudes de activación (003, AC-26, REQ-28)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  const V = '/api/v1';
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

  const cobrar = async (usuario: string, borrador: object, total: number) => {
    const r = await e.api(usuario).post(`${V}/tickets`, { metodo: 'efectivo', totalEsperadoCentavos: total, ...borrador }).set('Idempotency-Key', `sr-${++llave}`);
    expect([r.status, r.body.codigo]).toEqual([201, undefined]);
    return r.body;
  };
  const conteo = async () => ({
    pendientes: (await db.query("SELECT count(*)::int AS n FROM tags WHERE estado_admin = 'pendiente_activar'")).rows[0].n as number,
    activaciones: (await db.query("SELECT count(*)::int AS n FROM solicitudes WHERE tipo = 'activacion_reposicion'")).rows[0].n as number,
  });

  it('reposición (de cajero, supervisor y administrador), TAG nuevo y alta con TAG: todos quedan activos y sin solicitud', async () => {
    const { maria, ana, jose } = e.ids.titulares;
    await cobrar('caja.norte', { titularId: maria, renglones: [], extras: { reposicion: [{ tagAnteriorId: e.ids.tags['norte:10000002'], numeroNuevo: '10000777' }] } }, 15000);
    await cobrar('super.norte', { titularId: ana, renglones: [], extras: { reposicion: [{ tagAnteriorId: e.ids.tags['norte:10000003'], numeroNuevo: '10000778' }] } }, 15000);
    await cobrar('admin.demo', { titularId: jose, renglones: [], extras: { reposicion: [{ tagAnteriorId: e.ids.tags['norte:10000004'], numeroNuevo: '10000779' }] } }, 15000);
    // Spec 026: María debe vencidos (10000777 hereda sep de 10000002) y no da de alta otro TAG sin pagarlos; el TAG nuevo va a Ana.
    await cobrar('caja.norte', { titularId: ana, alta: { tags: [{ numero: '10000888' }] }, renglones: [{ tagIndiceAlta: 0, esquema: 'mensual', meses: 1 }], extras: { nuevoTag: 1 } }, 29000);
    await cobrar('caja.norte', {
      alta: { titular: { tipo: 'proveedor', nombre: 'Proveedor Con Tag', celular: '8710000080', razonSocial: 'PCT SA' }, tags: [{ numero: '10000900' }] },
      renglones: [{ tagIndiceAlta: 0, esquema: 'mensual', meses: 1 }], extras: { nuevoTag: 1 },
    }, 31500);
    expect(await conteo()).toEqual({ pendientes: 0, activaciones: 0 });
    expect((await e.api('super.norte').get(`${V}/solicitudes`)).body.items).toEqual([]);
    const estados = (await db.query("SELECT numero, estado_admin FROM tags WHERE numero IN ('10000777', '10000778', '10000779', '10000888', '10000900') ORDER BY numero")).rows;
    expect(estados.map((t: { estado_admin: string }) => t.estado_admin)).toEqual(['activo', 'activo', 'activo', 'activo', 'activo']);
  });
});
