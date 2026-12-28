import { Client } from 'pg';
import sharp from 'sharp';
import { crearDs, escenarioHttp, textoPdf, conDesde } from './arnes';
import { conContexto } from '../src/db/contexto';
import { Ticket } from '../src/db/entidades';

/** Ticket en PDF con el formato de InnovAccess (003 fase C: REQ-31 a REQ-35, AC-29 a AC-33, AC-UX-19) y los de la 001 que siguen vigentes. */
describe('ticket en PDF (REQ-47, RNF-4, AC-113; 003: AC-29 a AC-33, AC-UX-19)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  const V = '/api/v1';
  const tag = (n: string) => e.ids.tags[`norte:${n}`];
  let llave = 0;

  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte', 'caja.sur']);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
  });
  afterAll(async () => {
    await db.end();
    await e.cerrar();
  });

  /** Cobra con el total que calcula la vista previa; devuelve el ticket creado. */
  async function cobrar(borrador: object, usuario = 'caja.norte') {
    const cuerpo = { metodo: 'efectivo', ...borrador };
    const previa = await e.api(usuario).post(`${V}/cobro/vista-previa`, cuerpo);
    expect([previa.status, previa.body.codigo]).toEqual([200, undefined]);
    const r = await e.api(usuario).post(`${V}/tickets`, await conDesde(e.api(usuario), { ...cuerpo, totalEsperadoCentavos: previa.body.totalCentavos })).set('Idempotency-Key', `pdf-${++llave}`);
    expect(r.status).toBe(201);
    return r.body as { id: string; folio: number; totalCentavos: number };
  }

  const pdf = (u: string, id: string, formato?: string) =>
    e.api(u).get(`${V}/tickets/${id}/pdf${formato ? `?formato=${formato}` : ''}`).buffer(true).parse((res, cb) => {
      const trozos: Buffer[] = [];
      res.on('data', (c: Buffer) => trozos.push(c));
      res.on('end', () => cb(null, Buffer.concat(trozos)));
    });
  const texto = async (u: string, id: string, formato?: string) => textoPdf((await pdf(u, id, formato)).body as Buffer);
  /** El texto sin espacios entre palabras de teléfono: "871 000 0099" → "8710000099". */
  const digitos = (t: string) => t.replace(/(\d) (\d)/g, '$1$2').replace(/(\d) (\d)/g, '$1$2');
  const faltan = (t: string, esperados: string[]) => esperados.filter((x) => !t.includes(x));
  const MESES = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];

  let ticketB: { id: string; folio: number; totalCentavos: number };

  it('AC-29 y AC-UX-19: María de dic 2026 a feb 2027 con 10000001 y 10000002 (80 mm): 11 bloques, periodo con años (spec 034: sin cuadrícula) y los TAGs solo con su número', async () => {
    await cobrar({ titularId: e.ids.titulares.maria, renglones: [{ tagId: tag('10000002'), esquema: 'mensual', meses: 2 }] }); // oct y nov, para que ambos empiecen en dic
    ticketB = await cobrar({
      titularId: e.ids.titulares.maria, observaciones: 'Pago de prueba', metodo: 'tarjeta', referencia: 'AUT-77',
      renglones: [{ tagId: tag('10000001'), esquema: 'mensual', meses: 3 }, { tagId: tag('10000002'), esquema: 'mensual', meses: 3 }],
    });
    expect(ticketB.totalCentavos).toBe(54000);
    const r = await pdf('caja.norte', ticketB.id);
    expect([r.status, r.headers['content-type']]).toEqual([200, 'application/pdf']);
    const buf = r.body as Buffer;
    expect(buf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(buf.toString('latin1')).toMatch(/\/MediaBox \[0 0 226\.77 \d+/); // 80 mm por omisión (REQ-35)
    const t = textoPdf(buf);
    // Los 11 bloques, en orden.
    const en = ['RECIBO PAGO DE SERVICIO', 'Privada: Demo Norte', 'Fecha y hora', 'Folio', String(ticketB.folio), 'Nombre', 'María Ejemplo', 'Calle', 'Edificio', 'Int.', 'Teléfono', '871 000 0001',
      'Método de pago', 'Tarjeta · ref. AUT-77', 'TAGs que paga', 'Anualidad', 'dic 2026 a feb 2027', '6 mensualidades', '$540.00', 'Total',
      'Tarjetas que paga', '10000001', '10000002', 'Observaciones', 'Pago de prueba', '¡Muchas gracias por tu pago!', 'Si tienes una EMERGENCIA llama', 'al 55 5886 7725',
      'Anúnciate aquí (demo)', 'Cajero: caja.norte · Demo Norte'];
    expect(faltan(t, en)).toEqual([]);
    let desde = 0;
    for (const s of ['Fecha y hora', 'Folio', 'Nombre', 'Método de pago', 'dic 2026 a feb 2027', 'Total', 'Tarjetas que paga', 'Observaciones', 'Muchas gracias', 'Anúnciate', 'Cajero:']) {
      const i = t.indexOf(s, desde);
      expect([s, i >= desde]).toEqual([s, true]);
      desde = i;
    }
    expect(t).not.toMatch(/Keyloop|Emitido con|ANULADO|Ticket No/i);
    expect(t).not.toContain('Anualidad x'); // la casilla sí, el importe no
    expect(t).not.toContain('Auto Demo'); // spec 034 (R4): sin vehículo
    expect(MESES.filter((m) => t.includes(m))).toEqual([]); // spec 034 (R2): sin la cuadrícula de 12 meses
    expect(t).not.toContain('Periodo:');
  });

  it('REQ-35: el mismo ticket en carta lleva el mismo contenido', async () => {
    const carta = (await pdf('caja.norte', ticketB.id, 'carta')).body as Buffer;
    expect(carta.toString('latin1')).toMatch(/\/MediaBox \[0 0 612 792\]/);
    const mm = await texto('caja.norte', ticketB.id, '80mm');
    expect(textoPdf(carta)).toBe(mm);
    expect((await e.api('caja.norte').get(`${V}/tickets/${ticketB.id}/pdf?formato=a4`)).status).toBe(400);
  });

  it('AC-33 y RNF-7: monocromo (solo negro y blanco), sin tramas ni degradados', async () => {
    for (const f of ['80mm', 'carta']) {
      const c = (await pdf('caja.norte', ticketB.id, f)).body.toString('latin1') as string;
      const colores = [...c.matchAll(/((?:-?[\d.]+ ){1,3})(?:rg|RG|g|G|scn|SCN)\b/g)].flatMap((m) => m[1].trim().split(' '));
      expect([f, [...new Set(colores)].sort()]).toEqual([f, ['0', '1']]);
      expect(c).not.toMatch(/\/Pattern|\/Shading|\/ShadingType|\/SMask|\/ExtGState/);
    }
  });

  it('REQ-47 y AC-33: reimprimir sale idéntico, con el formato vigente y los precios originales aunque la tarifa cambie; lo ve su cajero y S/A, no otra privada', async () => {
    const a = (await pdf('caja.norte', ticketB.id)).body as Buffer;
    await db.query('UPDATE tarifas SET mensual_residente = 1');
    const b = (await pdf('super.norte', ticketB.id)).body as Buffer;
    expect(a.equals(b)).toBe(true); // el mismo archivo, byte a byte
    expect(textoPdf(b)).toContain('$540.00');
    expect((await pdf('caja.sur', ticketB.id)).status).toBe(404);
    expect((await pdf('caja.norte', '00000000-0000-4000-8000-000000000001')).status).toBe(404);
  });

  it('RNF-4: el PDF de F1 se genera en menos de 300 ms', async () => {
    await pdf('caja.norte', ticketB.id); // calentamiento
    const ms: number[] = [];
    for (let i = 0; i < 5; i++) {
      const t0 = Date.now();
      await pdf('caja.norte', ticketB.id);
      ms.push(Date.now() - t0);
    }
    expect(Math.max(...ms)).toBeLessThan(300);
  });

  it('AC-30 y AC-UX-19: si los TAGs pagan periodos distintos no hay periodo único arriba y cada TAG lleva el suyo con año', async () => {
    const t = await cobrar({
      alta: { titular: { tipo: 'proveedor', nombre: 'Proveedor Periodos', celular: '8710000071', razonSocial: 'PP SA' }, tags: [{ numero: '10000061' }, { numero: '10000062' }] },
      renglones: [{ tagIndiceAlta: 0, esquema: 'mensual', meses: 1 }, { tagIndiceAlta: 1, esquema: 'mensual', meses: 3 }],
    });
    const x = await texto('caja.norte', t.id);
    expect(faltan(x, ['10000061 · dic 2026', '10000062 · dic 2026 a feb 2027', 'Mensualidades', 'Tarjetas que paga'])).toEqual([]);
    expect(x).not.toContain('Periodo:');
    expect(MESES.filter((m) => x.includes(m))).toEqual([]);
  });

  it('AC-31: proveedor con razón social y RFC y sin casilla de anualidad', async () => {
    const t = await cobrar({ titularId: e.ids.titulares.jardines, renglones: [{ tagId: tag('10000010'), esquema: 'mensual', meses: 3 }] });
    const x = await texto('caja.norte', t.id);
    expect(faltan(x, ['Razón social', 'Jardines Demo SA de CV', 'RFC', 'JDE010101AB1', 'dic 2026 a feb 2027'])).toEqual([]);
    expect(x).not.toMatch(/Anualidad|Nombre|Calle/);
  });

  it('AC-31: escolar con escuela, alumno, ciclo y "Vigente hasta" en lugar de la cuadrícula', async () => {
    const t = await cobrar({ titularId: e.ids.titulares.luis, renglones: [{ tagId: tag('10000020'), esquema: 'ciclo', vigenteHasta: '2028-07-31' }] });
    const x = await texto('caja.norte', t.id);
    expect(faltan(x, ['Escuela', 'Escuela Demo', 'Alumno', 'Alumno Ficticio', 'Ciclo escolar', '2027-2028', 'Vigente hasta', '31 jul 2028', '10000020 · Hijo: Alumno Ficticio'])).toEqual([]);
    expect(x).not.toMatch(/Anualidad|Enero|Mensualidades|dic 2026 a/);
  });

  it('AC-31: residente con anualidad (casilla marcada, 12 meses) y reposición: el ticket imprime el número nuevo; el teléfono provisional no sale', async () => {
    const t = await cobrar({
      titularId: e.ids.titulares.ana, renglones: [{ tagId: tag('10000003'), esquema: 'anual' }], extras: { reposicion: [{ tagAnteriorId: tag('10000003'), numeroNuevo: '10000778' }] },
    });
    const x = await texto('caja.norte', t.id);
    expect(faltan(x, ['Anualidad x1', 'ene a dic 2027', 'Reposición', '10000778'])).toEqual([]);
    expect(x).not.toMatch(/10000003|Teléfono|0000000000/);
    expect(MESES.filter((m) => x.includes(m))).toEqual([]);
  });

  it('AC-31: personal especial a $0 no genera ticket', async () => {
    const r = await e.api('caja.norte').post(`${V}/cobro/vista-previa`, { metodo: 'efectivo', titularId: e.ids.titulares.pedro, renglones: [{ tagId: tag('10000050'), esquema: 'mensual', meses: 1 }] });
    expect([r.status, r.body.codigo]).toEqual([422, 'TAG_SIN_COBRO']);
  });

  it('AC-32: Demo Norte imprime su publicidad y su teléfono; Demo Sur, ni el texto ni los recuadros; admin.demo los cambia y super.norte no', async () => {
    const t = await cobrar({ titularId: e.ids.titulares.jose, renglones: [{ tagId: tag('10000004'), esquema: 'mensual', meses: 1 }] });
    const norte = await texto('caja.norte', t.id);
    expect(norte).toContain('Anúnciate aquí (demo)');
    expect(digitos(norte)).toContain('5558867725'); // fijo; la privada guarda otro (8710000099) y no se usa

    const s = await cobrar({ titularId: e.ids.titulares.sur, renglones: [{ tagId: e.ids.tags['sur:10000001'], esquema: 'mensual', meses: 1 }] }, 'caja.sur');
    const sur = await texto('caja.sur', s.id);
    expect(sur).not.toMatch(/Anúnciate|871 000 0099/);
    expect(faltan(sur, ['Si tienes una EMERGENCIA llama', 'al 55 5886 7725'])).toEqual([]); // fijo en todas las privadas, aunque la columna esté vacía
    expect(sur).toContain('¡Muchas gracias por tu pago!');
    const alto = (b: Buffer) => Number(/\/MediaBox \[0 0 226\.77 (\d+)/.exec(b.toString('latin1'))?.[1]);
    expect(alto((await pdf('caja.sur', s.id)).body as Buffer)).toBeLessThan(alto((await pdf('caja.norte', t.id)).body as Buffer)); // sin recuadros ni separadores

    expect((await e.api('super.norte').patch(`${V}/configuracion`, { textoPublicitario: 'No debe' })).status).toBe(403);
    const cambio = await e.api('admin.demo').patch(`${V}/configuracion`, { textoPublicitario: 'Nuevo aviso\nDos', telefonoEmergencia: '8715550000' }); // la web anterior lo manda: se ignora
    expect(cambio.status).toBe(200);
    const despues = await texto('caja.norte', t.id); // el siguiente ticket (aquí, la reimpresión) ya sale con el cambio
    expect(faltan(despues, ['Nuevo aviso', 'Dos'])).toEqual([]);
    expect(digitos(despues)).toContain('5558867725');
    expect(digitos(despues)).not.toContain('8715550000');
    expect(despues).not.toContain('Anúnciate aquí (demo)');
    for (const mala of [{ textoPublicitario: '1\n2\n3\n4\n5\n6\n7' }, { textoPublicitario: 'x'.repeat(41) }, { textoPublicitario: 'Oferta 🎉' }, { textoPublicitario: 'Solo 100€' }]) {
      expect([mala, (await e.api('admin.demo').patch(`${V}/configuracion`, mala)).status]).toEqual([mala, 400]);
    }
    expect((await e.api('admin.demo').patch(`${V}/configuracion`, { textoPublicitario: 'Año nuevo: ¡Oferta ñandú!' })).status).toBe(200); // Latin-1
    expect((await e.api('admin.demo').patch(`${V}/configuracion`, { textoPublicitario: ['1', '2', '3', '4', '5', '6'].map(() => 'x'.repeat(40)).join('\n') })).status).toBe(200);
    expect((await e.api('admin.demo').patch(`${V}/configuracion`, { textoPublicitario: '', telefonoEmergencia: null })).status).toBe(200);
    const vacio = await texto('caja.norte', t.id);
    expect(vacio).not.toMatch(/Nuevo aviso|8715550000|871 555 0000/);
    expect(digitos(vacio)).toContain('5558867725'); // vaciarlo ya no lo quita
  });

  it('AC-113: con logo de la empresa, carta lo lleva en color y 80 mm en monocromo; sin logo, el nombre en texto', async () => {
    expect((await pdf('caja.norte', ticketB.id)).body.toString('latin1')).not.toContain('/Subtype /Image');
    expect(await texto('caja.norte', ticketB.id)).toContain('InnovAccess');
    const logo = await sharp({ create: { width: 400, height: 200, channels: 4, background: '#336699' } }).png().toBuffer();
    expect((await e.api('admin.demo').subir(`${V}/configuracion/logo?ambito=empresa`, logo)).status).toBe(204);
    const carta = (await pdf('caja.norte', ticketB.id, 'carta')).body as Buffer;
    expect(carta.toString('latin1')).toContain('/Subtype /Image');
    const mm = (await pdf('caja.norte', ticketB.id)).body as Buffer;
    expect(mm.toString('latin1')).toContain('/Subtype /Image');
    expect(mm.toString('latin1')).toMatch(/\/MediaBox \[0 0 226\.77 \d+/);
    expect(mm.length).toBeLessThan(carta.length + 200_000);
  });

  it('un ticket anulado lleva el sello ANULADO arriba del folio y la fecha y el motivo en Observaciones', async () => {
    const ds = crearDs(e.base.urlApp, 2);
    await ds.initialize();
    await conContexto(ds, { empresaId: e.ids.empresas.innovaccess, privadas: [e.ids.privadas.norte], rol: 'supervisor' }, (m) =>
      m.update(Ticket, { id: ticketB.id }, { estado: 'anulado', anuladoEn: new Date('2026-12-07T18:00:00Z'), anuladoMotivo: 'cobro duplicado' }),
    );
    await ds.destroy();
    const x = await texto('super.norte', ticketB.id);
    expect(faltan(x, ['ANULADO', 'Anulado 7 dic 2026', 'Motivo: cobro duplicado'])).toEqual([]);
    expect(x.indexOf('ANULADO')).toBeLessThan(x.indexOf('Folio'));
    expect((await e.api('super.norte').get(`${V}/tickets/${ticketB.id}`)).body).toMatchObject({ estado: 'anulado', anuladoMotivo: 'cobro duplicado' });
  });

  it('POST /configuracion/ticket/vista-previa: PDF de 80 mm con un ticket de muestra, sin guardar; solo el administrador', async () => {
    const vp = (u: string, cuerpo: object) =>
      e.api(u).post(`${V}/configuracion/ticket/vista-previa`, cuerpo).buffer(true).parse((res, cb) => {
        const trozos: Buffer[] = [];
        res.on('data', (c: Buffer) => trozos.push(c));
        res.on('end', () => cb(null, Buffer.concat(trozos)));
      });
    const r = await vp('admin.demo', { textoPublicitario: 'Prueba de vista previa', telefonoEmergencia: '8712223344' });
    expect([r.status, r.headers['content-type']]).toEqual([200, 'application/pdf']);
    const t = textoPdf(r.body as Buffer);
    expect(r.body.toString('latin1')).toMatch(/\/MediaBox \[0 0 226\.77 \d+/);
    expect(faltan(t, ['María Ejemplo', 'dic 2026 a feb 2027', 'Prueba de vista previa', 'RECIBO PAGO DE SERVICIO'])).toEqual([]);
    expect(digitos(t)).toContain('5558867725');
    expect(digitos(t)).not.toContain('8712223344'); // el teléfono del cuerpo (web anterior) se ignora
    // Sin cuerpo sale lo guardado; con null o '' se quita el texto; el teléfono es siempre el fijo; nada de esto escribe.
    const guardado = await e.api('admin.demo').get(`${V}/configuracion`);
    expect([guardado.body.textoPublicitario || null, guardado.body.telefonoEmergencia]).toEqual([null, '5558867725']);
    const sinCuerpo = textoPdf((await vp('admin.demo', {})).body as Buffer);
    expect(sinCuerpo).not.toContain('Prueba de vista previa');
    expect(faltan(sinCuerpo, ['Si tienes una EMERGENCIA llama', 'al 55 5886 7725'])).toEqual([]);
    expect(textoPdf((await vp('admin.demo', { textoPublicitario: null })).body as Buffer)).not.toContain('Prueba');
    expect((await vp('super.norte', {})).status).toBe(403);
    expect((await vp('caja.norte', {})).status).toBe(403);
    expect((await vp('admin.demo', { telefonoEmergencia: '12' })).status).toBe(200); // obsoleto: se acepta y se ignora
    expect((await vp('admin.demo', { textoPublicitario: 'x'.repeat(41) })).status).toBe(400);
  });

  it('REQ-35: un ticket de reposición con un mes, ya anulado, se reimprime con los mismos TAGs que el original', async () => {
    const t = await cobrar({
      titularId: e.ids.titulares.jose, renglones: [{ tagId: tag('10000004'), esquema: 'mensual', meses: 1 }], extras: { reposicion: [{ tagAnteriorId: tag('10000004'), numeroNuevo: '10000779' }] },
    });
    const original = await texto('caja.norte', t.id);
    const s = await e.api('caja.norte').post(`${V}/tickets/${t.id}/solicitar-anulacion`, { motivo: 'cobro por error', devolucion: { montoCentavos: 0 } });
    expect(s.status).toBe(201);
    expect((await e.api('super.norte').post(`${V}/solicitudes/${s.body.solicitudId}/aprobar`, {})).status).toBe(200);
    const anulado = await texto('caja.norte', t.id);
    // Los TAGs que paga y las tarjetas: desde "TAGs que paga" hasta el total (sin el sello ni las observaciones de la anulación).
    const tags = (x: string) => x.slice(x.indexOf('TAGs que paga'), x.indexOf('Total'));
    const tarjetas = (x: string) => x.slice(x.indexOf('Tarjetas que paga'), x.search(/Observaciones|¡Muchas/));
    expect(tags(anulado)).toBe(tags(original));
    expect(tarjetas(anulado)).toBe(tarjetas(original));
  });
});
