import { Client } from 'pg';
import { escenarioHttp } from './arnes';

/** TAG nuevo con número en el cobro (003: REQ-24, REQ-25; AC-21, AC-22, AC-23). */
describe('TAG nuevo con número en el cobro (003, AC-21, AC-22, AC-23)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  const V = '/api/v1';
  beforeAll(async () => {
    e = await escenarioHttp(['super.norte', 'caja.norte']);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
    // Spec 026: en F1 María debe oct y nov de 10000002 y no da de alta otro TAG sin pagarlos; aquí queda solo "por pagar" (nov), para
    // probar el TAG nuevo sin el candado (que se prueba en candado-tag-moroso.e2e-spec.ts).
    await db.query("UPDATE tags SET pagado_hasta = '2026-11-01' WHERE id = $1", [e.ids.tags['norte:10000002']]);
  });
  afterAll(async () => {
    await db.end();
    await e.cerrar();
  });

  const maria = () => e.ids.titulares.maria;
  const ficha = async (titular = maria()) => (await e.api('caja.norte').get(`${V}/titulares/${titular}`)).body;
  const previa = (borrador: object) => e.api('caja.norte').post(`${V}/cobro/vista-previa`, { metodo: 'efectivo', ...borrador });
  const cobrar = (borrador: object, total: number, llave: string) =>
    e.api('caja.norte').post(`${V}/tickets`, { metodo: 'efectivo', totalEsperadoCentavos: total, ...borrador }).set('Idempotency-Key', llave);
  const nuevoTag = (numeros: string[], extra: object = {}) => ({
    titularId: maria(), alta: { tags: numeros.map((numero) => ({ numero })) }, renglones: numeros.map((_, i) => ({ tagIndiceAlta: i, esquema: 'mensual', meses: 1 })), extras: { nuevoTag: numeros.length }, ...extra,
  });
  const campo = (r: { body: { campos?: { campo: string; codigo: string }[] } }) => r.body.campos?.map((c) => `${c.campo}:${c.codigo}`);
  const tagsEnCarga = async () => (await e.api('super.norte').post(`${V}/cargas/vista-previa`)).body.tags as number;

  it('AC-21: cada TAG nuevo necesita su número: sin número, mal escrito, ya existente o repetido se rechaza y no queda nada', async () => {
    // Cobrar "TAG nuevo" sin el número de cada uno: 400 TAG_NUEVO_SIN_NUMERO, en la vista previa y al confirmar
    const sinNumero = { titularId: maria(), renglones: [], extras: { nuevoTag: 1 } };
    for (const r of [await previa(sinNumero), await cobrar(sinNumero, 20000, 'tn-1')]) {
      expect([r.status, r.body.codigo, r.body.mensaje, campo(r)]).toEqual([400, 'TAG_NUEVO_SIN_NUMERO', 'Cada TAG nuevo necesita su número.', ['extras.nuevoTag:requerido']]);
    }
    // Más números que TAGs cobrados también cuadra mal con un titular existente
    expect((await previa({ ...nuevoTag(['10000888']), extras: { nuevoTag: 2 } })).body.codigo).toBe('TAG_NUEVO_SIN_NUMERO');
    expect((await previa({ ...nuevoTag(['10000888']), extras: { nuevoTag: 0 } })).body.codigo).toBe('TAG_NUEVO_SIN_NUMERO');

    const corto = await cobrar(nuevoTag(['1234567']), 29000, 'tn-1b');
    expect([corto.status, campo(corto)]).toEqual([400, ['tags.0.numero:invalido']]);
    const existente = await cobrar(nuevoTag(['10000001']), 29000, 'tn-2');
    expect([existente.status, existente.body.codigo, existente.body.mensaje]).toEqual([409, 'TAG_DUPLICADO', expect.stringContaining('María Ejemplo')]);
    const repetidos = await previa(nuevoTag(['10000888', '10000888']));
    expect([repetidos.status, campo(repetidos)]).toEqual([400, ['tags.1.numero:duplicado']]);

    // Un cobro que no se confirma no deja el TAG: el total cambió -> nada queda registrado
    const malTotal = await cobrar(nuevoTag(['10000888']), 1, 'tn-3');
    expect([malTotal.status, malTotal.body.codigo]).toEqual([409, 'TOTAL_CAMBIO']);
    expect((await db.query("SELECT 1 FROM tags WHERE numero = '10000888'")).rows).toEqual([]);
    expect((await ficha()).tags).toHaveLength(2);
  });

  it('vista previa con el número a medio escribir: 200 con total y sinNumero; el mismo cuerpo en POST /tickets sigue siendo 400', async () => {
    for (const numero of ['', '1234567']) {
      const p = await previa(nuevoTag([numero]));
      expect([p.status, p.body.totalCentavos, p.body.extrasCentavos]).toEqual([200, 29000, 20000]);
      expect(p.body.tags).toEqual([expect.objectContaining({ tagId: null, numero: null, sinNumero: true })]);
      expect(p.body.renglones.map((x: { tipo: string; numero: string | null; sinNumero: boolean }) => [x.tipo, x.numero, x.sinNumero]))
        .toEqual([['mensual', null, true], ['nuevo_tag', null, true]]);
      const real = await cobrar(nuevoTag([numero]), 29000, `tn-sn-${numero.length}`);
      expect([real.status, campo(real)]).toEqual([400, ['tags.0.numero:invalido']]);
    }
    // Reposición sin número o con número corto
    for (const numeroNuevo of ['', '100']) {
      const rep = { titularId: maria(), renglones: [], extras: { reposicion: [{ tagAnteriorId: e.ids.tags['norte:10000001'], numeroNuevo }] } };
      const p = await previa(rep);
      expect([p.status, p.body.totalCentavos]).toEqual([200, 15000]);
      expect(p.body.renglones).toEqual([expect.objectContaining({ tipo: 'reposicion', numero: null, sinNumero: true })]);
      const real = await cobrar(rep, 15000, `rp-sn-${numeroNuevo.length}`);
      expect([real.status, campo(real)]).toEqual([400, ['extras.reposicion.0.numeroNuevo:invalido']]);
    }
    // Con número completo, sinNumero es false
    const ok = await previa(nuevoTag(['10000888']));
    expect(ok.body.tags[0]).toEqual(expect.objectContaining({ numero: '10000888', sinNumero: false }));
  });

  it('AC-21 y AC-22: con 10000888 el ticket cobra $200.00 de TAG nuevo + $90.00 de dic 2026, y el TAG queda activo, ligado al ticket y en la siguiente carga', async () => {
    const antes = await tagsEnCarga();
    const p = await previa(nuevoTag(['10000888']));
    expect([p.status, p.body.totalCentavos, p.body.extrasCentavos]).toEqual([200, 29000, 20000]);
    const r = await cobrar(nuevoTag(['10000888']), 29000, 'tn-4');
    expect([r.status, r.body.folio, r.body.totalCentavos]).toEqual([201, 40249, 29000]);
    expect(r.body.tagsCreados).toEqual([{ tagId: expect.any(String), numero: '10000888', origen: 'nuevo', reemplazaA: null, pagadoHasta: '2026-12' }]);
    expect(r.body).not.toHaveProperty('reposicionPendiente');

    const nuevo = (await ficha()).tags.find((t: { numero: string }) => t.numero === '10000888');
    expect(nuevo).toMatchObject({ id: r.body.tagsCreados[0].tagId, estadoAdmin: 'activo', pagadoHasta: '2026-12', estadoCobranza: 'AVISAR', reemplazaA: null });
    expect((await db.query('SELECT creado_por_ticket_id FROM tags WHERE numero = $1', ['10000888'])).rows).toEqual([{ creado_por_ticket_id: r.body.id }]);
    expect(await tagsEnCarga()).toBe(antes + 1);
    // Un TAG nuevo no lleva solicitud ni queda pendiente
    expect((await e.api('super.norte').get(`${V}/solicitudes`)).body.items).toEqual([]);
  });

  it('el vehículo del TAG nuevo es opcional: uno que el titular ya tiene (vehiculoId), uno nuevo del mismo ticket (vehiculoIndice), y se rechaza el ajeno o indicar los dos', async () => {
    const vehiculoId = (await ficha()).vehiculos[0].id;
    const ajeno = (await ficha(e.ids.titulares.luis)).vehiculos[0].id;
    const con = (tags: object[], vehiculos: object[] = []) => ({ titularId: maria(), alta: { tags, vehiculos }, renglones: tags.map((_, i) => ({ tagIndiceAlta: i, esquema: 'mensual', meses: 1 })), extras: { nuevoTag: tags.length } });
    const malo = await previa(con([{ numero: '10000890', vehiculoId: ajeno }]));
    expect([malo.status, campo(malo)]).toEqual([400, ['tags.0.vehiculoId:invalido']]);
    const ambos = await previa(con([{ numero: '10000890', vehiculoId, vehiculoIndice: 0 }], [{ marcaModelo: 'Moto Demo' }]));
    expect([ambos.status, campo(ambos)]).toEqual([400, ['tags.0.vehiculoId:invalido']]);

    const r = await cobrar(con([{ numero: '10000890', vehiculoId }, { numero: '10000891', vehiculoIndice: 0 }, { numero: '10000892' }], [{ marcaModelo: 'Moto Demo', placas: 'MOT-9' }]), 3 * 29000, 'tn-5');
    expect([r.status, r.body.tagsCreados.map((t: { numero: string }) => t.numero)]).toEqual([201, ['10000890', '10000891', '10000892']]);
    const f = await ficha();
    const veh = (n: string) => (f.tags.find((t: { numero: string }) => t.numero === n) as { vehiculo: { placas: string | null } | null }).vehiculo;
    expect([veh('10000890')?.placas, veh('10000891')?.placas, veh('10000892')]).toEqual(['ABC-123-A', 'MOT-9', null]);
  });

  it('AC-23: un solo ticket que repone 10000002 por 10000777 y agrega el TAG nuevo 10000889 deja los dos activos con un solo folio', async () => {
    const borrador = {
      titularId: maria(), alta: { tags: [{ numero: '10000889' }] }, renglones: [{ tagIndiceAlta: 0, esquema: 'mensual', meses: 1 }],
      extras: { nuevoTag: 1, reposicion: [{ tagAnteriorId: e.ids.tags['norte:10000002'], numeroNuevo: '10000777' }] },
    };
    const r = await cobrar(borrador, 44000, 'tn-6'); // $200 TAG nuevo + $90 su mes + $150 reposición
    expect([r.status, r.body.folio]).toEqual([201, 40251]); // los dos tickets anteriores usaron 40249 y 40250
    expect(r.body.tagsCreados.map((t: { numero: string; origen: string }) => [t.numero, t.origen]).sort()).toEqual([['10000777', 'reposicion'], ['10000889', 'nuevo']]);
    const f = await ficha();
    const por = (n: string) => f.tags.find((t: { numero: string }) => t.numero === n);
    expect([por('10000777').estadoAdmin, por('10000889').estadoAdmin, por('10000002').estadoAdmin]).toEqual(['activo', 'activo', 'cancelado']);
    expect((await db.query('SELECT count(*)::int AS n FROM tags WHERE creado_por_ticket_id = $1', [r.body.id])).rows[0].n).toBe(2);
  });

  it('en el alta de un titular nuevo no se cobran más TAGs nuevos que los del alta; con menos, el resto se cobra sin TAG', async () => {
    const alta = (tags: object[], nuevos: number) => ({
      alta: { titular: { tipo: 'proveedor', nombre: 'Proveedor Con Tag', celular: '8710000080', razonSocial: 'PCT SA' }, tags },
      renglones: tags.map((_, i) => ({ tagIndiceAlta: i, esquema: 'mensual', meses: 1 })), extras: { nuevoTag: nuevos },
    });
    const de_mas = await previa(alta([{ numero: '10000900' }], 2));
    expect([de_mas.status, de_mas.body.codigo, campo(de_mas)]).toEqual([400, 'TAG_NUEVO_SIN_NUMERO', ['extras.nuevoTag:requerido']]);
    expect((await previa(alta([{ numero: '10000900' }], 1))).status).toBe(200);
    expect((await previa(alta([{ numero: '10000900' }], 0))).status).toBe(200);
  });
});
