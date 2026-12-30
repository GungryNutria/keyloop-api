import { escenarioHttp } from './arnes';

let serie = 0;
/** SCRUM-84: dentro de la privada un celular lo usa un solo titular activo. */
const cel = () => `87129${String(++serie).padStart(5, '0')}`;

describe('nota del titular (spec 004: R-6, AC-9)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  const V = '/api/v1';
  beforeAll(async () => {
    e = await escenarioHttp(['super.norte', 'caja.norte', 'caja.sur']);
  });
  afterAll(() => e.cerrar());

  const nota = (u: string, titular: string, cuerpo: object) => e.api(u).put(`${V}/titulares/${titular}/nota`, cuerpo);
  const ficha = async (titular: string) => (await e.api('caja.norte').get(`${V}/titulares/${titular}`)).body;

  it('AC-9: el cajero escribe la nota (200), la ficha la trae y queda en la bitácora y el historial', async () => {
    const luis = e.ids.titulares.luis;
    expect((await ficha(luis)).nota).toBeNull();
    const r = await nota('caja.norte', luis, { nota: '  Paga siempre con transferencia  ' });
    expect([r.status, r.body.id, r.body.nota]).toEqual([200, luis, 'Paga siempre con transferencia']);
    expect((await ficha(luis)).nota).toBe('Paga siempre con transferencia');
    const log = await e.api('super.norte').get(`${V}/bitacora?entidad=titular&entidadId=${luis}`);
    expect(log.body.items[0]).toMatchObject({ accion: 'nota', usuarioId: e.ids.usuarios['caja.norte'], antes: { nota: null }, despues: { nota: 'Paga siempre con transferencia' } });
    const historial = await e.api('super.norte').get(`${V}/titulares/${luis}/historial`);
    expect(historial.body.items[0]).toMatchObject({ tipo: 'titular', accion: 'nota', frase: 'Nota actualizada' });
  });

  it('AC-9: 300 caracteres se aceptan; 301 dan 400 con campo nota y no se guarda nada', async () => {
    const maria = e.ids.titulares.maria;
    expect((await nota('caja.norte', maria, { nota: 'a'.repeat(300) })).body.nota).toHaveLength(300);
    const r = await nota('caja.norte', maria, { nota: 'b'.repeat(301) });
    expect([r.status, r.body.campos?.[0]?.campo]).toEqual([400, 'nota']);
    expect((await ficha(maria)).nota).toBe('a'.repeat(300));
    expect((await nota('caja.norte', maria, { nota: 5 })).status).toBe(400);
    // 300 "❤️" pasan @MaxLength (no cuenta U+FE0F) pero son 600 para char_length: 400, no 500 del CHECK.
    const emojis = await nota('caja.norte', maria, { nota: '❤️'.repeat(300) });
    expect([emojis.status, emojis.body.codigo, emojis.body.campos?.[0]?.campo]).toEqual([400, 'VALIDACION', 'nota']);
    expect((await ficha(maria)).nota).toBe('a'.repeat(300));
  });

  it('AC-9: "", solo espacios y null borran la nota', async () => {
    const jose = e.ids.titulares.jose;
    for (const vacia of ['', '   ', null]) {
      expect((await nota('caja.norte', jose, { nota: 'temporal' })).body.nota).toBe('temporal');
      const r = await nota('caja.norte', jose, { nota: vacia });
      expect([JSON.stringify(vacia), r.status, r.body.nota]).toEqual([JSON.stringify(vacia), 200, null]);
    }
    expect((await ficha(jose)).nota).toBeNull();
  });

  it('AC-9: un titular dado de baja responde 409 TITULAR_EN_BAJA; uno de otra privada, 404', async () => {
    const visita = e.ids.titulares.visita;
    expect((await e.api('super.norte').post(`${V}/titulares/${visita}/baja`, { motivo: 'prueba de nota' })).status).toBe(200);
    const r = await nota('caja.norte', visita, { nota: 'no debe guardarse' });
    expect([r.status, r.body.codigo, r.body.mensaje]).toEqual([409, 'TITULAR_EN_BAJA', 'El titular está dado de baja: no se puede cambiar su nota.']);
    expect((await ficha(visita)).nota).toBeNull();
    expect((await nota('caja.sur', e.ids.titulares.luis, { nota: 'x' })).status).toBe(404);
  });

  describe('la caja la pone al dar de alta', () => {
    const alta = (cuerpo: object) => e.api('caja.norte').post(`${V}/titulares`, { tipo: 'visita_programada', celular: cel(), ...cuerpo });
    const bitacoraAlta = async (id: string) => (await e.api('super.norte').get(`${V}/bitacora?entidad=titular&entidadId=${id}`)).body.items.find((x: { accion: string }) => x.accion === 'crear');

    it('con nota: se guarda limpia, la ficha la trae y la bitácora del alta la incluye', async () => {
      const r = await alta({ nombre: 'Visita Con Nota', nota: '  Llega los martes  ' });
      expect([r.status, r.body.nota]).toEqual([201, 'Llega los martes']);
      expect((await ficha(r.body.id)).nota).toBe('Llega los martes');
      expect((await bitacoraAlta(r.body.id)).despues).toMatchObject({ nombre: 'Visita Con Nota', nota: 'Llega los martes' });
    });

    it('sin nota, vacía o solo espacios: sin nota', async () => {
      for (const [i, extra] of [{}, { nota: '' }, { nota: '   ' }, { nota: null }].entries()) {
        const r = await alta({ nombre: `Visita Sin Nota ${i}`, ...extra });
        expect([i, r.status, r.body.nota]).toEqual([i, 201, null]);
        expect((await bitacoraAlta(r.body.id)).despues.nota).toBeNull();
      }
    });

    it('más de 300 caracteres (también por código, como Postgres) o no texto: 400 con campo nota y no se da de alta', async () => {
      for (const nota of ['c'.repeat(301), '❤️'.repeat(300), 7]) {
        const r = await alta({ nombre: 'Visita Nota Larga', nota });
        expect([r.status, r.body.codigo, [...new Set(r.body.campos?.map((c: { campo: string }) => c.campo))]]).toEqual([400, 'VALIDACION', ['nota']]);
      }
      expect((await alta({ nombre: 'Visita Nota Justa', nota: 'd'.repeat(300) })).body.nota).toHaveLength(300);
    });

    it('en el alta del cobro: la vista previa rechaza más de 300 y el ticket la guarda', async () => {
      const titular = { tipo: 'escolar', nombre: 'Padre Con Nota', celular: cel(), puesto: 'padre de familia', alumno: 'Alumno Nota', nivel: 'primaria' };
      const borrador = { metodo: 'efectivo', alta: { titular: { ...titular, nota: 'Viene por la tarde' }, tags: [] }, renglones: [], extras: { portaTag: 1 } };
      const larga = { ...borrador, alta: { ...borrador.alta, titular: { ...titular, nota: 'e'.repeat(301) } } };
      const malPrevia = await e.api('caja.norte').post(`${V}/cobro/vista-previa`, larga);
      expect([malPrevia.status, [...new Set(malPrevia.body.campos?.map((c: { campo: string }) => c.campo))]]).toEqual([400, ['alta.titular.nota']]);
      // 300 "❤️" pasan el DTO y los rechaza el servicio: ahí el campo sale sin prefijo.
      const emojis = { ...borrador, alta: { ...borrador.alta, titular: { ...titular, nota: '❤️'.repeat(300) } } };
      const servicio = await e.api('caja.norte').post(`${V}/cobro/vista-previa`, emojis);
      expect([servicio.status, servicio.body.codigo, [...new Set(servicio.body.campos?.map((c: { campo: string }) => c.campo))]]).toEqual([400, 'VALIDACION', ['nota']]);
      const previa = await e.api('caja.norte').post(`${V}/cobro/vista-previa`, borrador);
      expect(previa.status).toBe(200);
      const malTicket = await e.api('caja.norte').post(`${V}/tickets`, { ...larga, totalEsperadoCentavos: previa.body.totalCentavos }).set('Idempotency-Key', 'nota-alta-larga');
      expect(malTicket.status).toBe(400);
      const servicioTicket = await e.api('caja.norte').post(`${V}/tickets`, { ...emojis, totalEsperadoCentavos: previa.body.totalCentavos }).set('Idempotency-Key', 'nota-alta-emojis');
      expect([servicioTicket.status, [...new Set(servicioTicket.body.campos?.map((c: { campo: string }) => c.campo))]]).toEqual([400, ['nota']]);
      const t = await e.api('caja.norte').post(`${V}/tickets`, { ...borrador, totalEsperadoCentavos: previa.body.totalCentavos }).set('Idempotency-Key', 'nota-alta-1');
      expect(t.status).toBe(201);
      const detalle = await e.api('caja.norte').get(`${V}/tickets/${t.body.id}`);
      expect((await ficha(detalle.body.titular.id)).nota).toBe('Viene por la tarde');
    });

    it('una visita con TAG sin cobro (ticket de entrega en $0) se da de alta con su nota', async () => {
      const r = await alta({ nombre: 'Visita Con Tag Y Nota', nota: ' Entra por la pluma 2 ', tags: [{ numero: '10000045' }] });
      expect([r.status, r.body.nota, r.body.tags[0]?.sinCobro, r.body.ultimosTickets]).toEqual([201, 'Entra por la pluma 2', true, [expect.anything()]]);
      const t = await e.api('caja.norte').get(`${V}/tickets/${r.body.ultimosTickets[0].id}`);
      expect([t.body.totalCentavos, t.body.entrega?.tipo, t.body.titular.id]).toEqual([0, 'visita_programada', r.body.id]);
      expect((await ficha(r.body.id)).nota).toBe('Entra por la pluma 2');
    });
  });
});
