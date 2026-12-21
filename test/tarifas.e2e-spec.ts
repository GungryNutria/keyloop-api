import { escenarioHttp } from './arnes';

describe('tarifas por versión (AC-86, AC-101, AC-115)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte', 'caja.sur']);
  });
  afterAll(() => e.cerrar());

  const nueva = (cambios: object = {}) => ({
    mensualResidente: 9000, mensualProveedor: 12000, mensualPersonalEspecial: 0, cicloEscolar: 20000, nuevoTag: 20000, reposicion: 15000,
    portaTag: 3500, ivaBp: 1600, ...cambios,
  });

  it('la vigente de Demo Norte es la de F1 y la ven todos los que cobran', async () => {
    for (const u of ['admin.demo', 'super.norte', 'caja.norte']) {
      const r = await e.api(u).get('/api/v1/tarifas/vigente');
      expect([u, r.status, r.body.mensualResidente, r.body.mensualProveedor, r.body.anualidadMesesCobrados]).toEqual([u, 200, 9000, 11500, 12]);
    }
  });

  it('AC-86: admin.demo cambia precios; se guarda una versión nueva, la anterior queda y la bitácora tiene antes y después', async () => {
    const r = await e.api('admin.demo').post('/api/v1/tarifas', nueva());
    expect([r.status, r.body.vigenteDesde, r.body.mensualProveedor, r.body.portaTag]).toEqual([201, '2026-12-05', 12000, 3500]);
    const vigente = await e.api('caja.norte').get('/api/v1/tarifas/vigente');
    expect([vigente.body.mensualProveedor, vigente.body.portaTag]).toEqual([12000, 3500]);

    const versiones = await e.api('admin.demo').get('/api/v1/tarifas');
    expect(versiones.body.map((t: { vigenteDesde: string; mensualProveedor: number }) => [t.vigenteDesde, t.mensualProveedor])).toEqual([['2026-12-05', 12000], ['2026-01-01', 11500]]);

    const log = await e.api('super.norte').get('/api/v1/bitacora?entidad=tarifa');
    expect(log.body.items[0]).toMatchObject({ accion: 'cambiar', usuarioId: e.ids.usuarios['admin.demo'], antes: { mensualProveedor: 11500, portaTag: 3000 }, despues: { mensualProveedor: 12000, portaTag: 3500 } });
    // Spec 024: los meses de la anualidad ya no son un precio; la bitácora de la tarifa no los lleva.
    expect([log.body.items[0].antes.anualidadMesesCobrados, log.body.items[0].despues.anualidadMesesCobrados]).toEqual([undefined, undefined]);
  });

  it('AC-86: super.norte y caja.norte no pueden cambiar ningún precio', async () => {
    for (const u of ['super.norte', 'caja.norte']) {
      expect((await e.api(u).post('/api/v1/tarifas', nueva())).status).toBe(403);
      expect((await e.api(u).get('/api/v1/tarifas')).status).toBe(403);
    }
  });

  it('AC-101: el nuevo TAG sube a $250.00 desde una fecha futura; hoy sigue en $200.00', async () => {
    await e.api('admin.demo').post('/api/v1/tarifas', nueva({ nuevoTag: 25000, vigenteDesde: '2027-01-01' }));
    expect((await e.api('caja.norte').get('/api/v1/tarifas/vigente')).body.nuevoTag).toBe(20000);
    const log = await e.api('super.norte').get('/api/v1/bitacora?entidad=tarifa');
    expect(log.body.items[0]).toMatchObject({ antes: { nuevoTag: 20000 }, despues: { nuevoTag: 25000, vigenteDesde: '2027-01-01' } });
  });

  it('corregir la versión de hoy antes de usarla la reemplaza en lugar de duplicarla', async () => {
    const otra = await e.api('admin.demo').post('/api/v1/tarifas', nueva({ mensualProveedor: 12500 }));
    expect([otra.status, otra.body.mensualProveedor]).toEqual([201, 12500]);
    expect((await e.api('admin.demo').get('/api/v1/tarifas')).body).toHaveLength(3);
  });

  it('spec 024 (h): la web anterior sigue mandando anualidadMesesCobrados: 201, se ignora y la vigente dice 12 (obsoleto)', async () => {
    const api = e.api('admin.demo');
    const r = await api.post('/api/v1/tarifas', nueva({ mensualProveedor: 12600, anualidadMesesCobrados: 10 }));
    expect([r.status, r.body.mensualProveedor, r.body.anualidadMesesCobrados]).toEqual([201, 12600, 12]);
    expect((await api.get('/api/v1/tarifas/vigente')).body.anualidadMesesCobrados).toBe(12);
    // Lo ignorado no se valida como precio, pero un valor fuera de 1..12 sigue siendo 400 (lo mismo que validaba la web anterior).
    expect((await api.post('/api/v1/tarifas', nueva({ anualidadMesesCobrados: 13 }))).status).toBe(400);
    // Y no enciende la promo: el mes de regalo solo se cambia en Promos.
    expect((await api.get('/api/v1/promos')).body.promos[0]).toMatchObject({ tipo: 'mes_regalo', activa: false });
  });

  it('validación: precios enteros y no negativos, fecha real', async () => {
    const api = e.api('admin.demo');
    expect((await api.post('/api/v1/tarifas', nueva({ mensualResidente: -1 }))).body.campos[0].campo).toBe('mensualResidente');
    expect((await api.post('/api/v1/tarifas', nueva({ mensualResidente: 90.5 }))).status).toBe(400);
    expect((await api.post('/api/v1/tarifas', nueva({ ivaBp: 20000 }))).status).toBe(400);
    expect((await api.post('/api/v1/tarifas', nueva({ vigenteDesde: '2027-02-30' }))).status).toBe(400);
    expect((await api.post('/api/v1/tarifas', { mensualResidente: 1 })).status).toBe(400);
  });

  it('AC-115: cada privada tiene sus precios; los de Demo Sur no cambian con los de Demo Norte', async () => {
    const sur = await e.api('admin.demo').put('/api/v1/sesion/privada', { privadaId: e.ids.privadas.sur });
    expect(sur.status).toBe(200);
    expect((await e.api('admin.demo').get('/api/v1/tarifas/vigente')).body).toMatchObject({ mensualProveedor: 11500, portaTag: 3000 });
    expect((await e.api('caja.sur').get('/api/v1/tarifas/vigente')).body.mensualProveedor).toBe(11500);
    await e.api('admin.demo').put('/api/v1/sesion/privada', { privadaId: e.ids.privadas.norte });
  });
});
