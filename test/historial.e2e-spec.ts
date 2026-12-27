import ExcelJS from 'exceljs';
import { escenarioHttp } from './arnes';

async function xlsx(hojas: Record<string, (string | number)[][]>): Promise<Buffer> {
  const libro = new ExcelJS.Workbook();
  for (const [nombre, filas] of Object.entries(hojas)) {
    const ws = libro.addWorksheet(nombre);
    filas.forEach((f) => ws.addRow(f));
  }
  return Buffer.from(await libro.xlsx.writeBuffer());
}

describe('historial y fecha de alta del titular (T-29: REQ-46, REQ-47, REQ-48, AC-44 y AC-45 por API)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  const V = '/api/v1';
  let llave = 0;
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte']);
  });
  afterAll(() => e.cerrar());

  const historial = (u: string, titular: string, q = '') => e.api(u).get(`${V}/titulares/${titular}/historial${q}`);
  type Mov = { id: number; en: string; tipo: string; accion: string; frase: string; autor: string; usuario: { id: string; nombre: string } | null; autorizo: { id: string; nombre: string } | null; motivo: string | null; antes: unknown; despues: unknown };

  it('AC-44: la ficha de un titular dado de alta en Keyloop trae fecha y hora de alta y quién lo registró, sin importación', async () => {
    const r = await e.api('caja.norte').post(`${V}/titulares`, { tipo: 'visita_programada', nombre: 'Visita Alta', celular: '8710000143' });
    expect(r.status).toBe(201);
    const antes = Date.now();
    const ficha = (await e.api('caja.norte').get(`${V}/titulares/${r.body.id}`)).body;
    expect(ficha.alta).toEqual({ en: expect.any(String), por: { id: e.ids.usuarios['caja.norte'], nombre: 'caja.norte' }, importacion: null });
    expect(Math.abs(antes - Date.parse(ficha.alta.en))).toBeLessThan(60_000);
  });

  it('AC-44: la ficha de un titular importado trae "Importado el" con su importación, y quién importó', async () => {
    const libro = await xlsx({
      Calles: [['nombre', 'clave_corta'], ['Calle Uno', 'UNO']],
      Titulares: [['clave_externa', 'tipo', 'nombre', 'celular', 'calle', 'edificio', 'interior', 'tenencia'], ['J-1', 'residente', 'José Muestra', '8710000199', 'Calle Uno', 'Torre B', '204', 'propietario']],
      Tags: [['numero', 'titular', 'pagado_hasta', 'estatus'], ['20000099', 'J-1', '2026-12', 'OK']],
    });
    const vista = await e.api('admin.demo').enviarArchivo(`${V}/importaciones`, libro, 'jose.xlsx');
    expect(vista.status).toBe(201);
    expect((await e.api('admin.demo').post(`${V}/importaciones/${vista.body.id}/confirmar`)).status).toBe(200);
    const confirmada = (await e.api('admin.demo').get(`${V}/importaciones/${vista.body.id}`)).body;
    const tag = (await e.api('caja.norte').get(`${V}/busqueda?q=20000099`)).body.resultados.find((x: { tipo: string }) => x.tipo === 'tag');
    const ficha = (await e.api('caja.norte').get(`${V}/titulares/${tag.titularId}`)).body;
    expect(ficha.alta).toEqual({ en: expect.any(String), por: { id: e.ids.usuarios['admin.demo'], nombre: 'admin.demo' }, importacion: { id: vista.body.id, en: confirmada.confirmadaEn } });

    // Reimportar el mismo titular (actualización) no le cambia el origen.
    const otra = await e.api('admin.demo').enviarArchivo(`${V}/importaciones`, await xlsx({ Titulares: [['clave_externa', 'tipo', 'nombre', 'celular', 'calle', 'edificio', 'interior', 'tenencia'], ['J-1', 'residente', 'José Muestra Cambiado', '8710000199', 'Calle Uno', 'Torre B', '204', 'propietario']] }), 'jose-2.xlsx');
    expect((await e.api('admin.demo').post(`${V}/importaciones/${otra.body.id}/confirmar`)).status).toBe(200);
    const despues = (await e.api('caja.norte').get(`${V}/titulares/${tag.titularId}`)).body;
    expect([despues.nombre, despues.alta.importacion.id]).toEqual(['José Muestra Cambiado', vista.body.id]);
  });

  describe('AC-45: el historial de María', () => {
    const maria = () => e.ids.titulares.maria;
    const tag1 = () => e.ids.tags['norte:10000001'];
    const tag2 = () => e.ids.tags['norte:10000002'];
    let folio: number;

    beforeAll(async () => {
      // AC-24: reposición de 10000002 por 10000777 (activa en el cobro, sin solicitud desde T-20); luego cancelar y reactivar 10000001 con motivo (spec 017: sacar y reintegrar ya no existen).
      const t = await e.api('caja.norte').post(`${V}/tickets`, { titularId: maria(), renglones: [], extras: { reposicion: [{ tagAnteriorId: tag2(), numeroNuevo: '10000777' }] }, metodo: 'efectivo', totalEsperadoCentavos: 15000 }).set('Idempotency-Key', `hist-${++llave}`);
      expect(t.status).toBe(201);
      folio = t.body.folio;
      expect((await e.api('super.norte').post(`${V}/tags/${tag1()}/estado`, { accion: 'cancelar', motivo: 'Deja de pagar' })).status).toBe(200);
      expect((await e.api('super.norte').post(`${V}/tags/${tag1()}/estado`, { accion: 'reactivar', motivo: 'Se puso al corriente' })).status).toBe(200);
    });

    it('super.norte ve, del más reciente al más antiguo, reactivación, cancelación, la reposición y el ticket, cada uno con fecha, quién, motivo y valores', async () => {
      const r = await historial('super.norte', maria());
      expect(r.status).toBe(200);
      const items = r.body.items as Mov[];
      expect(r.body.cantidad).toBe(items.length);
      expect(items.map((x) => Date.parse(x.en))).toEqual([...items.map((x) => Date.parse(x.en))].sort((a, b) => b - a));
      expect(items.slice(0, 2)).toEqual([
        expect.objectContaining({
          tipo: 'tags', accion: 'reactivar', frase: 'TAG 10000001: reactivado', motivo: 'Se puso al corriente', usuario: { id: e.ids.usuarios['super.norte'], nombre: 'super.norte' }, autor: 'usuario',
          antes: expect.objectContaining({ estadoAdmin: 'cancelado', motivoEstado: 'Deja de pagar' }), despues: { estadoAdmin: 'activo' },
        }),
        expect.objectContaining({ tipo: 'tags', accion: 'cancelar', frase: 'TAG 10000001: cancelado', motivo: 'Deja de pagar', antes: { estadoAdmin: 'activo' }, despues: { estadoAdmin: 'cancelado' } }),
      ]);
      const frases = items.map((x) => x.frase);
      expect(frases).toEqual(expect.arrayContaining([
        'Reposición: 10000002 por 10000777', 'TAG 10000002: cancelado por reposición', `Ticket ${folio} emitido`,
      ]));
      // Orden relativo: reactivación y cancelación después del ticket, que es más antiguo.
      expect(frases.indexOf('TAG 10000001: cancelado')).toBeLessThan(frases.indexOf(`Ticket ${folio} emitido`));
      const ticket = items.find((x) => x.tipo === 'tickets') as Mov;
      expect(ticket).toMatchObject({ accion: 'crear', usuario: { nombre: 'caja.norte' }, despues: expect.objectContaining({ folio, totalCentavos: 15000 }) });
      const repuesto = items.find((x) => x.accion === 'reponer') as Mov; // T-20: la reposición activa no pasa por pendiente_activar
      expect(repuesto).toMatchObject({ motivo: 'reposición', antes: expect.objectContaining({ estadoAdmin: 'activo' }), despues: expect.objectContaining({ estadoAdmin: 'cancelado' }) });
      expect(Number.isNaN(Date.parse(r.body.primerRegistro))).toBe(false);
      expect(Date.parse(r.body.primerRegistro)).toBeLessThanOrEqual(Date.parse(items[items.length - 1].en));
    });

    it('filtrar por "TAGs" deja solo los movimientos de TAGs; "tickets" solo el ticket; "documentos" ninguno todavía', async () => {
      const todos = (await historial('super.norte', maria())).body;
      const tags = (await historial('super.norte', maria(), '?tipo=tags')).body;
      expect(tags.items.length).toBeGreaterThanOrEqual(4);
      expect(new Set(tags.items.map((x: Mov) => x.tipo))).toEqual(new Set(['tags']));
      expect(tags.cantidad).toBe(tags.items.length);
      expect(tags.primerRegistro).toBe(todos.primerRegistro); // el filtro no cambia desde cuándo hay registro
      const tickets = (await historial('super.norte', maria(), '?tipo=tickets')).body;
      expect(tickets.items.map((x: Mov) => x.frase)).toEqual([`Ticket ${folio} emitido`]);
      expect((await historial('super.norte', maria(), '?tipo=documentos')).body).toMatchObject({ items: [], cantidad: 0 });
    });

    it('pagina: tamano y pagina recortan sin cambiar la cantidad', async () => {
      const todos = (await historial('super.norte', maria())).body;
      const p1 = (await historial('super.norte', maria(), '?tamano=2&pagina=1')).body;
      const p2 = (await historial('super.norte', maria(), '?tamano=2&pagina=2')).body;
      expect([p1.items.length, p1.cantidad, p2.cantidad]).toEqual([2, todos.cantidad, todos.cantidad]);
      expect([...p1.items, ...p2.items].map((x: Mov) => x.id)).toEqual(todos.items.slice(0, 4).map((x: Mov) => x.id));
      expect((await historial('super.norte', maria(), '?tipo=otro')).status).toBe(400);
    });

    it('el administrador también lo ve; caja.norte no tiene acceso (403) y un titular inexistente da 404', async () => {
      expect((await historial('admin.demo', maria())).status).toBe(200);
      const r = await historial('caja.norte', maria());
      expect([r.status, r.body.items]).toEqual([403, undefined]);
      expect((await historial('super.norte', '00000000-0000-4000-8000-00000000dead')).status).toBe(404);
    });

    it('los movimientos de un vehículo y de un cambio de datos del titular entran en "titular"; un TAG cancelado sigue en el historial', async () => {
      const v = await e.api('super.norte').post(`${V}/titulares/${maria()}/vehiculos`, { marcaModelo: 'Auto Historial', placas: 'HIS-001-A' });
      expect(v.status).toBe(201);
      expect((await e.api('super.norte').patch(`${V}/titulares/${maria()}`, { correo: 'maria@ejemplo.test' })).status).toBe(200);
      const titular = (await historial('super.norte', maria(), '?tipo=titular')).body.items as Mov[];
      expect(titular.slice(0, 2).map((x) => x.frase)).toEqual(['Cambio de datos: correo', 'Vehículo agregado: Auto Historial HIS-001-A']);
      const cancelado = (await historial('super.norte', maria(), '?tipo=tags')).body.items.find((x: Mov) => x.accion === 'reponer') as Mov;
      expect(cancelado.frase).toBe('TAG 10000002: cancelado por reposición');
    });

    it('un titular sin movimientos en la bitácora (importado antes de la 003) devuelve lista vacía y primerRegistro nulo', async () => {
      const importado = (await e.api('caja.norte').get(`${V}/busqueda?q=20000099`)).body.resultados.find((x: { tipo: string }) => x.tipo === 'tag').titularId;
      const r = (await historial('super.norte', importado)).body;
      expect(r).toEqual({ items: [], cantidad: 0, primerRegistro: null });
    });
  });
});
