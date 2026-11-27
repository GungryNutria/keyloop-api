import { escenarioHttp } from './arnes';

describe('ciclos escolares (AC-85)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte']);
  });
  afterAll(() => e.cerrar());

  it('los ven todos los que cobran, en orden', async () => {
    const r = await e.api('caja.norte').get('/api/v1/ciclos');
    expect(r.body.map((c: { nombre: string }) => c.nombre)).toEqual(['2026-2027', '2027-2028']);
  });

  it('un ciclo que se traslapa con 2026-2027 se rechaza con 409 CICLO_TRASLAPADO', async () => {
    const r = await e.api('admin.demo').post('/api/v1/ciclos', { nombre: 'Traslapado', inicio: '2027-06-01', fin: '2027-12-31' });
    expect([r.status, r.body.codigo]).toEqual([409, 'CICLO_TRASLAPADO']);
    expect((await e.api('admin.demo').get('/api/v1/ciclos')).body).toHaveLength(2); // la transacción se revirtió
  });

  it('un ciclo sin traslape se crea, se edita y deja bitácora; editarlo hasta traslaparse se rechaza', async () => {
    const api = e.api('admin.demo');
    const c = await api.post('/api/v1/ciclos', { nombre: '2028-2029', inicio: '2028-08-01', fin: '2029-07-31' });
    expect([c.status, c.body.nombre]).toEqual([201, '2028-2029']);
    const edit = await api.patch(`/api/v1/ciclos/${c.body.id}`, { fin: '2029-06-30' });
    expect([edit.status, edit.body.fin]).toEqual([200, '2029-06-30']);
    expect((await api.patch(`/api/v1/ciclos/${c.body.id}`, { inicio: '2028-01-01' })).body.codigo).toBe('CICLO_TRASLAPADO');
    const log = await e.api('super.norte').get('/api/v1/bitacora?entidad=ciclo');
    expect(log.body.items.map((i: { accion: string }) => i.accion)).toEqual(['editar', 'crear']);
  });

  it('validación: fin antes del inicio, fechas falsas y ciclos de otra privada', async () => {
    const api = e.api('admin.demo');
    expect((await api.post('/api/v1/ciclos', { nombre: 'x', inicio: '2030-02-01', fin: '2030-01-01' })).body.campos[0].campo).toBe('fin');
    expect((await api.post('/api/v1/ciclos', { nombre: 'x', inicio: '2030-02-30', fin: '2030-03-01' })).status).toBe(400);
    expect((await api.patch('/api/v1/ciclos/00000000-0000-4000-8000-000000000001', { nombre: 'x' })).status).toBe(404);
  });

  it('solo el administrador cambia ciclos', async () => {
    const cuerpo = { nombre: 'Z', inicio: '2031-08-01', fin: '2032-07-31' };
    expect((await e.api('super.norte').post('/api/v1/ciclos', cuerpo)).status).toBe(403);
    expect((await e.api('caja.norte').post('/api/v1/ciclos', cuerpo)).status).toBe(403);
  });
});
