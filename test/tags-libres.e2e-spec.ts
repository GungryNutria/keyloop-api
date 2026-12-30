import { escenarioHttp } from './arnes';

/** Spec 041: la lupa de la caja (`GET /tags/libres`), solo los TAGs Libres de la privada activa. Usa el bloque 83000001, que nadie más registra. */
const V = '/api/v1';
let serie = 0;
/** SCRUM-84: dentro de la privada un celular lo usa un solo titular activo. */
const cel = () => `87131${String(++serie).padStart(5, '0')}`;

describe('TAGs libres para la caja (spec 041)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte', 'caja.sur']);
  });
  afterAll(async () => {
    await e.cerrar();
  });

  const sup = () => e.api('super.norte');
  const libres = async (q = '', u = 'caja.norte') => {
    const r = await e.api(u).get(`${V}/tags/libres${q}`);
    expect(r.status).toBe(200);
    return r.body as { items: { numero: string }[]; total: number; limite: number };
  };
  const numeros = (b: { items: { numero: string }[] }) => b.items.map((x) => x.numero);
  const agregar = async (primero: string, cantidad: number, llave: string) => {
    const r = await sup().post(`${V}/inventario/bloques`, { primero, cantidad, nuevosEsperados: cantidad }).set('Idempotency-Key', llave);
    expect(r.status).toBe(201);
    return r.body.id as string;
  };
  const visita = async (nombre: string, numero: string) => {
    const r = await e.api('caja.norte').post(`${V}/titulares`, { tipo: 'visita_programada', nombre, celular: cel(), tags: [{ numero }] });
    expect([r.status, r.body.codigo]).toEqual([201, undefined]);
    return r.body.tags[0].id as string;
  };
  const cancelar = async (tagId: string) => expect((await sup().post(`${V}/tags/${tagId}/estado`, { accion: 'cancelar', motivo: 'se mudó' })).status).toBe(200);
  const inventario = async (numero: string, accion: string, motivo?: string) =>
    expect((await sup().post(`${V}/inventario/tags/${numero}/estado`, { accion, ...(motivo ? { motivo } : {}) })).status).toBe(200);

  beforeAll(async () => {
    await agregar('83000001', 10, 'libres-1');
    await visita('Laura Muestra', '83000002'); // en uso
    await inventario('83000003', 'bloquear', 'perdido'); // bloqueado
    await cancelar(await visita('Pedro Muestra', '83000004')); // no devuelto
    await cancelar(await visita('Rosa Muestra', '83000005'));
    await inventario('83000005', 'devolver'); // devuelto: Libre otra vez
    const retirado = await agregar('83000020', 2, 'libres-2');
    expect((await sup().post(`${V}/inventario/bloques/${retirado}/deshacer`, {})).status).toBe(200); // retirados
  });

  it('el cajero ve solo los Libres, en orden y sin historial: no los en uso, bloqueados, no devueltos ni retirados; el devuelto vuelve a salir', async () => {
    const b = await libres('?q=830000');
    expect(b).toEqual({ items: ['83000001', '83000005', '83000006', '83000007', '83000008', '83000009', '83000010'].map((numero) => ({ numero })), total: 7, limite: 20 });
    // La misma regla que la venta: lo que sale en la lista es justo lo que `disponibilidad` deja vender.
    for (let n = 83000001; n <= 83000010; n++) {
      const d = (await e.api('caja.norte').get(`${V}/tags/disponibilidad?numero=${n}`)).body;
      expect([n, d.disponible]).toEqual([n, numeros(b).includes(String(n))]);
    }
  });

  it('filtra por los primeros dígitos y respeta el límite; el total cuenta todos los que coinciden', async () => {
    expect(numeros(await libres('?q=8300000'))).toEqual(['83000001', '83000005', '83000006', '83000007', '83000008', '83000009']);
    expect(await libres('?q=830000&limite=3')).toEqual({ items: [{ numero: '83000001' }, { numero: '83000005' }, { numero: '83000006' }], total: 7, limite: 3 });
    expect(await libres('?q=83000005')).toEqual({ items: [{ numero: '83000005' }], total: 1, limite: 20 });
    expect(await libres('?q=83000002')).toEqual({ items: [], total: 0, limite: 20 });
    expect(await libres('?q=830000&limite=50')).toMatchObject({ total: 7, limite: 50 });

    const todos = await libres();
    expect([todos.items.length, todos.limite, todos.total > 20]).toEqual([20, 20, true]);
    expect(numeros(todos)).toEqual([...numeros(todos)].sort());
  });

  it('los tres roles la usan; valida q y límite', async () => {
    for (const u of ['super.norte', 'admin.demo']) expect((await libres('?q=830000', u)).total).toBe(7);
    for (const q of ['q=', 'q=12a', 'q=123456789', 'q=-1', 'limite=0', 'limite=51', 'limite=x', 'limite=1.5']) {
      const r = await e.api('caja.norte').get(`${V}/tags/libres?${q}`);
      expect([q, r.status, r.body.codigo]).toEqual([q, 400, 'VALIDACION']);
    }
  });

  it('otra privada no se ve: el cajero de Sur no ve el bloque de Norte y sí los suyos', async () => {
    expect(await libres('?q=83', 'caja.sur')).toEqual({ items: [], total: 0, limite: 20 });
    expect((await libres('?q=1000000', 'caja.sur')).total).toBeGreaterThan(0);
  });
});
