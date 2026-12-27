import ExcelJS from 'exceljs';
import { Client } from 'pg';
import { filasPorTag } from '../src/modulos/proyecciones/consultas';
import { conDesde, crearDs, escenarioHttp, esperarBloqueo } from './arnes';

/**
 * Spec 041, I1: al cobrar de nuevo un ticket anulado (`sustituyeTicketId`), el número de un TAG que canceló esa anulación se puede usar
 * otra vez. La fila anterior deja de ser la asignación actual y nace otra. Hoy 2026-12-05; privada por TAG.
 */
describe('usar otra vez el TAG de un ticket anulado (spec 041, I1)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  const V = '/api/v1';
  let llave = 0;
  const tag = (n: string) => e.ids.tags[`norte:${n}`];
  const ana = () => e.ids.titulares.ana;
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte']);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
  });
  afterAll(async () => {
    await db.end();
    await e.cerrar();
  });

  type Resp = { status: number; body: { codigo?: string; detalles?: Record<string, unknown> } };
  type Creado = { id: string; folio: number; totalCentavos: number; tagsCreados: { tagId: string; numero: string; pagadoHasta: string | null }[] };
  type Reutilizable = { tagId: string; numero: string; origen: 'nuevo' | 'reposicion'; vehiculoId: string | null; repone: { tagId: string; numero: string } | null };
  const liga = (id?: string) => (id ? { sustituyeTicketId: id, devolucionMetodo: 'efectivo' } : {}); // spec 043: por si sobra saldo
  const previa = (borrador: object, sustituye?: string) => e.api('caja.norte').post(`${V}/cobro/vista-previa`, { metodo: 'efectivo', ...borrador, ...liga(sustituye) });
  /** Un TAG nuevo con su mes. */
  const nuevo = (numero: string, titularId = ana(), extra: object = {}) => ({ titularId, alta: { tags: [{ numero, ...extra }] }, renglones: [{ tagIndiceAlta: 0, esquema: 'mensual', meses: 1 }], extras: { nuevoTag: 1 } });
  const reponer = (tagAnteriorId: string, numeroNuevo: string) => ({ titularId: ana(), renglones: [], extras: { reposicion: [{ tagAnteriorId, numeroNuevo }] } });
  const porta = () => ({ titularId: ana(), renglones: [], extras: { portaTag: 1 } });
  const cuerpo = async (borrador: object, sustituye?: string) => {
    const p = await previa(borrador, sustituye);
    expect([p.status, p.body.codigo]).toEqual([200, undefined]);
    return conDesde(e.api('caja.norte'), { metodo: 'efectivo', totalEsperadoCentavos: p.body.totalCentavos, ...borrador, ...liga(sustituye) });
  };
  const mandar = (c: object, key = `reu-${++llave}`) => e.api('caja.norte').post(`${V}/tickets`, c).set('Idempotency-Key', key);
  const cobrar = async (borrador: object, sustituye?: string): Promise<Creado> => {
    const r = await mandar(await cuerpo(borrador, sustituye));
    expect([r.status, r.body.codigo]).toEqual([201, undefined]);
    return r.body;
  };
  const anular = async (id: string) => expect((await e.api('admin.demo').post(`${V}/tickets/${id}/solicitar-anulacion`, { motivo: 'se cobró mal', devolucion: { montoCentavos: 0 } })).body.estado).toBe('aprobada');
  const reutilizables = async (id: string): Promise<Reutilizable[]> => (await e.api('caja.norte').get(`${V}/tickets/${id}`)).body.tagsReutilizables;
  /** Todas las filas del número en Demo Norte, de la más vieja a la más nueva. */
  const filas = async (numero: string) =>
    (await db.query('SELECT id, titular_id, estado_admin, asignacion_actual AS actual, pagado_hasta::text AS pagado, creado_por_ticket_id AS ticket FROM tags WHERE privada_id = $1 AND numero = $2 ORDER BY creado_en', [e.ids.privadas.norte, numero])).rows as
      { id: string; titular_id: string; estado_admin: string; actual: boolean; pagado: string | null; ticket: string | null }[];
  /** En uso, o (spec 041, I2) cancelado y sin marcar devuelto. */
  const duplicado = (r: Resp, codigo = 'TAG_NO_DISPONIBLE') => expect([r.status, r.body.codigo]).toEqual([409, codigo]);
  /** El número no se puede usar con esa liga: ni en la vista previa ni en el ticket, y no queda otra fila. */
  const noSirve = async (numero: string, sustituye: string, codigo?: string) => {
    const antes = await filas(numero);
    duplicado(await previa(nuevo(numero), sustituye), codigo);
    duplicado(await previa(reponer(tag('10000003'), numero), sustituye), codigo);
    duplicado(await mandar({ ...nuevo(numero), metodo: 'efectivo', totalEsperadoCentavos: 29000, sustituyeTicketId: sustituye }), codigo);
    expect(await filas(numero)).toEqual(antes);
  };

  it('TAG nuevo: con la liga se vende el mismo número (vista previa y ticket) y nace otra fila; la vieja, sus renglones, su bitácora y su pagado hasta no cambian', async () => {
    const vehiculoId = (await e.api('caja.norte').post(`${V}/titulares/${ana()}/vehiculos`, { marcaModelo: 'Auto Reuso' })).body.vehiculos[0].id as string;
    const uno = await cobrar(nuevo('10000601', ana(), { vehiculoId }));
    const viejo = uno.tagsCreados[0].tagId;
    expect(await reutilizables(uno.id)).toEqual([]); // vigente: nada que reutilizar
    await anular(uno.id);
    expect(await reutilizables(uno.id)).toEqual([{ tagId: viejo, numero: '10000601', origen: 'nuevo', vehiculoId, repone: null }]);
    const foto = async () => ({
      fila: (await filas('10000601'))[0].pagado,
      renglones: (await e.api('caja.norte').get(`${V}/tickets/${uno.id}`)).body.renglones,
      bitacora: (await e.api('super.norte').get(`${V}/tags/${viejo}/historial`)).body.filter((b: { accion: string }) => b.accion !== 'soltar_numero'),
    });
    const antes = await foto();

    // Sin la liga, el número sigue ocupado: en la vista previa, en el ticket y en el alta directa.
    duplicado(await previa(nuevo('10000601')));
    duplicado(await mandar({ ...nuevo('10000601'), metodo: 'efectivo', totalEsperadoCentavos: 29000 }));
    duplicado(await e.api('caja.norte').post(`${V}/titulares`, { tipo: 'visita_programada', nombre: 'Otra Persona', celular: '8710000161', tags: [{ numero: '10000601' }] }));
    expect(await filas('10000601')).toHaveLength(1);

    const dos = await cobrar(nuevo('10000601', ana(), { vehiculoId }), uno.id);
    expect([dos.totalCentavos, dos.tagsCreados.map((t) => [t.numero, t.pagadoHasta])]).toEqual([uno.totalCentavos, [['10000601', '2026-12']]]);
    expect((await filas('10000601')).map((f) => [f.id, f.estado_admin, f.actual, f.pagado, f.ticket])).toEqual([
      [viejo, 'cancelado', false, expect.anything(), uno.id], [dos.tagsCreados[0].tagId, 'activo', true, '2026-12-01', dos.id],
    ]);
    expect(await foto()).toEqual(antes);
    const [suelto] = (await e.api('super.norte').get(`${V}/tags/${viejo}/historial`)).body; // I2: queda dicho que el número se soltó
    expect(suelto).toMatchObject({ accion: 'soltar_numero', despues: { numero: '10000601', causa: 'cobro' } });
    expect([await reutilizables(uno.id), await reutilizables(dos.id)]).toEqual([[], []]); // ya sustituido; vigente

    // Lo que ve la caja: una sola vez, la asignación actual.
    const actual = dos.tagsCreados[0].tagId;
    const ficha = (await e.api('caja.norte').get(`${V}/titulares/${ana()}`)).body;
    expect(ficha.tags.filter((t: { numero: string }) => t.numero === '10000601')).toEqual([expect.objectContaining({ id: actual, estadoAdmin: 'activo', vehiculo: expect.objectContaining({ id: vehiculoId }) })]);
    for (const q of ['q=10000601', 'q=10000601&incluirBajas=true']) {
      const r = (await e.api('caja.norte').get(`${V}/busqueda?${q}`)).body.resultados.filter((x: { tipo: string }) => x.tipo === 'tag');
      expect([q, r.map((x: { id: string }) => x.id)]).toEqual([q, [actual]]);
    }
    expect((await e.api('caja.norte').get(`${V}/cobro/propuesta?titularId=${ana()}`)).body.avisos.filter((a: { numero: string }) => a.numero === '10000601')).toEqual([]);
    const unidad = (await e.api('caja.norte').get(`${V}/unidades/${ficha.unidad.id}`)).body;
    expect(unidad.titulares.flatMap((t: { tags: { id: string; numero: string }[] }) => t.tags).filter((t: { numero: string }) => t.numero === '10000601').map((t: { id: string }) => t.id)).toEqual([actual]);
    const reactivar = await e.api('super.norte').post(`${V}/tags/${viejo}/estado`, { accion: 'reactivar', motivo: 'Lo encontró' });
    expect([reactivar.status, reactivar.body.codigo, reactivar.body.detalles]).toEqual([409, 'TAG_REASIGNADO', { tagId: viejo, numero: '10000601' }]);
  });

  it('no sirve el número de otro titular, ni el que canceló un supervisor (aunque el motivo diga «anulación»), ni el cancelado por reposición', async () => {
    const ajeno = await cobrar(nuevo('10000602', e.ids.titulares.jardines));
    await anular(ajeno.id);
    const base = await cobrar(porta());
    await anular(base.id);
    await noSirve('10000602', base.id); // de otro titular, también anulado
    await noSirve('10000001', base.id, 'TAG_DUPLICADO'); // de otra persona, en uso

    for (const [numero, motivo] of [['10000603', 'anulación'], ['10000604', 'Se anuló el ticket']]) {
      const t = await cobrar(nuevo(numero));
      const m = motivo === 'anulación' ? motivo : `${motivo} ${t.folio}`;
      expect((await e.api('super.norte').post(`${V}/tags/${t.tagsCreados[0].tagId}/estado`, { accion: 'cancelar', motivo: m })).status).toBe(200);
      await anular(t.id);
      expect([numero, await reutilizables(t.id)]).toEqual([numero, []]);
      await noSirve(numero, t.id);
    }

    // Cancelado por una reposición vigente.
    const x = await cobrar(nuevo('10000605'));
    await cobrar(reponer(x.tagsCreados[0].tagId, '10000606'));
    await noSirve('10000605', base.id);
  });

  it('reposición en los dos sentidos: el número de una reposición anulada sirve de reposición o de TAG nuevo, y el de un TAG nuevo anulado sirve de reposición', async () => {
    const base = await cobrar(nuevo('10000610'));
    const anterior = { tagId: base.tagsCreados[0].tagId, numero: '10000610' };
    const uno = await cobrar(reponer(anterior.tagId, '10000611'));
    await anular(uno.id);
    expect(await reutilizables(uno.id)).toEqual([{ tagId: uno.tagsCreados[0].tagId, numero: '10000611', origen: 'reposicion', vehiculoId: null, repone: anterior }]);
    // De reposición a reposición.
    const dos = await cobrar(reponer(anterior.tagId, '10000611'), uno.id);
    expect((await filas('10000611')).map((f) => [f.estado_admin, f.actual, f.ticket])).toEqual([['cancelado', false, uno.id], ['activo', true, dos.id]]);
    expect((await filas('10000610')).map((f) => [f.estado_admin, f.actual])).toEqual([['cancelado', true]]);
    // De reposición a TAG nuevo: el anterior sigue en uso.
    await anular(dos.id);
    const tres = await cobrar(nuevo('10000611'), dos.id);
    expect((await filas('10000611')).map((f) => [f.estado_admin, f.actual])).toEqual([['cancelado', false], ['cancelado', false], ['activo', true]]);
    expect((await filas('10000610')).map((f) => f.estado_admin)).toEqual(['activo']);
    // De TAG nuevo a reposición.
    await anular(tres.id);
    expect((await reutilizables(tres.id)).map((x) => [x.numero, x.repone])).toEqual([['10000611', null]]);
    const cuatro = await cobrar(reponer(anterior.tagId, '10000611'), tres.id);
    expect(cuatro.tagsCreados).toEqual([expect.objectContaining({ numero: '10000611', reemplazaA: anterior })]);
  });

  it('`repone` solo si el TAG anterior sigue activo', async () => {
    const base = await cobrar(nuevo('10000613'));
    const anterior = base.tagsCreados[0].tagId;
    const uno = await cobrar(reponer(anterior, '10000614'));
    await anular(uno.id);
    expect((await reutilizables(uno.id)).map((x) => x.repone)).toEqual([{ tagId: anterior, numero: '10000613' }]);
    expect((await e.api('super.norte').post(`${V}/tags/${anterior}/estado`, { accion: 'cancelar', motivo: 'Se perdió' })).status).toBe(200);
    // `origen` lo distingue de un TAG nuevo aunque ya no haya a quién reponer.
    expect((await reutilizables(uno.id)).map((x) => [x.numero, x.origen, x.repone])).toEqual([['10000614', 'reposicion', null]]);
  });

  it('baja del titular: el TAG que canceló la baja no se reutiliza, y a un titular de baja no se le cobra de nuevo', async () => {
    const alta = await e.api('caja.norte').post(`${V}/titulares`, { tipo: 'proveedor', nombre: 'Proveedor Baja', celular: '8710000162', razonSocial: 'PB SA' });
    const t = await cobrar(nuevo('10000616', alta.body.id));
    expect((await e.api('super.norte').post(`${V}/titulares/${alta.body.id}/baja`, { motivo: 'anulación' })).status).toBe(200);
    await anular(t.id);
    expect(await reutilizables(t.id)).toEqual([]);
    const r = await previa(nuevo('10000616', alta.body.id), t.id);
    expect([r.status, r.body.codigo]).toEqual([422, 'TITULAR_EN_BAJA']);
    const base = await cobrar(porta());
    await anular(base.id);
    await noSirve('10000616', base.id);
  });

  it('proyección: un número reutilizado cuenta una sola vez, sin sumar la asignación anterior a los excluidos', async () => {
    const uno = await cobrar(nuevo('10000618'));
    await anular(uno.id);
    const dos = await cobrar(nuevo('10000618'), uno.id);
    const ds = crearDs(e.base.urlAdmin, 1);
    await ds.initialize();
    try {
      const f = await filasPorTag(ds.manager, e.ids.privadas.norte, '2026-12-01', '2027-01-01', 'America/Monterrey');
      expect(f.filter((x) => x.clave === '10000618').map((x) => [x.id, x.estadoAdmin])).toEqual([[dos.tagsCreados[0].tagId, 'activo']]);
    } finally {
      await ds.destroy();
    }
  });

  it('cadena 120 ← 121 ← 122: sirve el número aunque el 121 no lo haya usado; si lo usó y se anula el 121, vuelve a servir', async () => {
    const t120 = await cobrar(nuevo('10000620'));
    await anular(t120.id);
    const t121 = await cobrar(porta(), t120.id); // no usó el TAG
    duplicado(await previa(nuevo('10000620')));
    await anular(t121.id);
    expect((await reutilizables(t121.id)).map((x) => x.tagId)).toEqual([t120.tagsCreados[0].tagId]);
    const t122 = await cobrar(nuevo('10000620'), t121.id);
    await anular(t122.id); // lo usó
    expect((await reutilizables(t122.id)).map((x) => [x.tagId, x.numero])).toEqual([[t122.tagsCreados[0].tagId, '10000620']]);
    expect((await filas('10000620')).map((f) => [f.estado_admin, f.actual])).toEqual([['cancelado', false], ['cancelado', true]]);
    await cobrar(nuevo('10000620'), t122.id);
    expect((await filas('10000620')).map((f) => [f.estado_admin, f.actual])).toEqual([['cancelado', false], ['cancelado', false], ['activo', true]]);
  });

  it('un cobro que no se confirma no deja nada: la fila vieja sigue siendo la actual', async () => {
    const uno = await cobrar(nuevo('10000625'));
    await anular(uno.id);
    const r = await mandar({ ...nuevo('10000625'), metodo: 'efectivo', totalEsperadoCentavos: 1, sustituyeTicketId: uno.id });
    expect([r.status, r.body.codigo]).toEqual([409, 'TOTAL_CAMBIO']);
    expect((await filas('10000625')).map((f) => [f.estado_admin, f.actual])).toEqual([['cancelado', true]]);
    expect((await reutilizables(uno.id)).map((x) => x.numero)).toEqual(['10000625']);
  });

  it('dos cajas a la vez con el mismo número: una lo vende y la otra recibe 409 TICKET_YA_SUSTITUIDO, también si reponen TAGs distintos', async () => {
    const otros = [await cobrar(nuevo('10000630')), await cobrar(nuevo('10000631'))].map((t) => t.tagsCreados[0].tagId);
    for (const [numero, borradores] of [['10000632', () => [nuevo('10000632'), nuevo('10000632')]], ['10000633', () => otros.map((id) => reponer(id, '10000633'))]] as [string, () => object[]][]) {
      const uno = await cobrar(nuevo(numero));
      await anular(uno.id);
      const cuerpos = [];
      for (const b of borradores()) cuerpos.push(await cuerpo(b, uno.id));
      await db.query('BEGIN');
      let enCurso: Promise<Resp>[] = [];
      try {
        await db.query('SELECT 1 FROM tags WHERE id = $1 FOR UPDATE', [uno.tagsCreados[0].tagId]);
        enCurso = cuerpos.map((c) => Promise.resolve(mandar(c)));
        await esperarBloqueo(db, 2);
      } finally {
        await db.query('COMMIT');
      }
      const r = await Promise.all(enCurso);
      expect(r.map((x) => [x.status, x.body.codigo]).sort()).toEqual([[201, undefined], [409, 'TICKET_YA_SUSTITUIDO']]);
      expect((await filas(numero)).map((f) => [f.estado_admin, f.actual])).toEqual([['cancelado', false], ['activo', true]]);
    }
  });

  it('carga al panel: compara titular y número, así que el TAG vendido de nuevo no sale ni entra; anulado, sale; y el motivo es el de su asignación actual', async () => {
    const vista = async () => {
      const r = (await e.api('super.norte').post(`${V}/cargas/vista-previa`)).body;
      const de = (l: { numero: string; motivo: string }[]) => l.filter((x) => x.numero === '10000640').map((x) => x.motivo);
      return { entran: de(r.entran), salen: de(r.salen) };
    };
    const uno = await cobrar(nuevo('10000640'));
    expect((await e.api('super.norte').post(`${V}/cargas`)).status).toBe(201);
    await anular(uno.id);
    expect(await vista()).toEqual({ entran: [], salen: ['CANCELADO'] });
    const dos = await cobrar(nuevo('10000640'), uno.id);
    expect(await vista()).toEqual({ entran: [], salen: [] });
    await db.query("UPDATE tags SET suspendido_desde = '2026-12-01' WHERE id = $1", [dos.tagsCreados[0].tagId]);
    expect(await vista()).toEqual({ entran: [], salen: ['SUSPENDIDO'] });
    await db.query('UPDATE tags SET suspendido_desde = NULL WHERE id = $1', [dos.tagsCreados[0].tagId]);
  });

  it('importación: el archivo actualiza la asignación actual y su historial, y no toca ni duplica la anterior', async () => {
    const uno = await cobrar(nuevo('10000650'));
    await anular(uno.id);
    const dos = await cobrar(nuevo('10000650'), uno.id);
    const antes = (await db.query('SELECT to_jsonb(g) AS x FROM tags g WHERE id = $1', [uno.tagsCreados[0].tagId])).rows[0].x;
    const libro = new ExcelJS.Workbook();
    const hojas: Record<string, (string | number)[][]> = {
      Titulares: [['clave_externa', 'tipo', 'nombre', 'celular', 'calle', 'edificio', 'interior'], ['REU-1', 'residente', 'Ana Prueba', '8710000003', 'Calle Uno', 'Torre B', '204']],
      Tags: [['numero', 'titular', 'pagado_hasta', 'estatus'], ['10000650', 'REU-1', '2026-12', 'OK']],
      Historial: [['tag', 'mes', 'meses_pagados'], ['10000650', '2025-01', 1]],
    };
    for (const [nombre, fs] of Object.entries(hojas)) {
      const ws = libro.addWorksheet(nombre);
      fs.forEach((f) => ws.addRow(f));
    }
    const vista = await e.api('admin.demo').enviarArchivo(`${V}/importaciones`, Buffer.from(await libro.xlsx.writeBuffer()), 'reuso.xlsx');
    expect([vista.status, vista.body.errores, vista.body.tags]).toEqual([201, [], [expect.objectContaining({ numero: '10000650', estadoAdmin: 'activo', accion: 'actualizada' })]]);
    const ok = await e.api('admin.demo').post(`${V}/importaciones/${vista.body.id}/confirmar`);
    expect([ok.status, ok.body.codigo]).toEqual([200, undefined]);
    const nuevoId = dos.tagsCreados[0].tagId;
    expect((await filas('10000650')).map((f) => [f.id, f.estado_admin, f.actual])).toEqual([[uno.tagsCreados[0].tagId, 'cancelado', false], [nuevoId, 'activo', true]]);
    expect((await db.query('SELECT estatus_excel AS x FROM tags WHERE id = $1', [nuevoId])).rows[0].x).toBe('OK');
    expect((await db.query('SELECT to_jsonb(g) AS x FROM tags g WHERE id = $1', [uno.tagsCreados[0].tagId])).rows[0].x).toEqual(antes);
    expect((await db.query("SELECT tag_id FROM historial_pagos_importado WHERE mes = '2025-01-01'")).rows).toEqual([{ tag_id: nuevoId }]);
  });
});

/** Privada que cobra por casa: el TAG cubierto no lleva pagado propio, lo toma de su casa. */
describe('usar otra vez el TAG en una privada que cobra por casa (spec 041, I1)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  const V = '/api/v1';
  let llave = 0;
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'caja.norte']);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
    const tarifa = { mensualResidente: 9000, mensualProveedor: 11500, mensualPersonalEspecial: 0, cicloEscolar: 20000, nuevoTag: 20000, reposicion: 15000, portaTag: 3000, ivaBp: 1600, mensualUnidad: 25000 };
    expect((await e.api('admin.demo').post(`${V}/tarifas`, tarifa)).status).toBe(201);
    expect((await e.api('admin.demo').patch(`${V}/configuracion`, { modalidadCobro: 'por_unidad' })).status).toBe(200);
  });
  afterAll(async () => {
    await db.end();
    await e.cerrar();
  });

  it('nace con el pagado de su casa y la cuota siguiente mueve solo la asignación actual', async () => {
    const cobrar = async (borrador: object) => {
      const previa = await e.api('caja.norte').post(`${V}/cobro/vista-previa`, { metodo: 'efectivo', ...borrador });
      expect([previa.status, previa.body.codigo]).toEqual([200, undefined]);
      const r = await e.api('caja.norte').post(`${V}/tickets`, await conDesde(e.api('caja.norte'), { metodo: 'efectivo', totalEsperadoCentavos: previa.body.totalCentavos, ...borrador })).set('Idempotency-Key', `reu-casa-${++llave}`);
      expect([r.status, r.body.codigo]).toEqual([201, undefined]);
      return r.body as { id: string; tagsCreados: { tagId: string; pagadoHasta: string }[] };
    };
    const filas = async () => (await db.query("SELECT id, estado_admin AS estado, asignacion_actual AS actual, to_char(pagado_hasta, 'YYYY-MM') AS p FROM tags WHERE numero = '10000660' ORDER BY creado_en")).rows;
    const plastico = { titularId: e.ids.titulares.ana, renglones: [], alta: { tags: [{ numero: '10000660' }] }, extras: { nuevoTag: 1 } };
    const uno = await cobrar(plastico);
    expect((await e.api('admin.demo').post(`${V}/tickets/${uno.id}/solicitar-anulacion`, { motivo: 'se cobró mal', devolucion: { montoCentavos: 0 } })).body.estado).toBe('aprobada');
    const [vieja] = await filas();
    const dos = await cobrar({ ...plastico, sustituyeTicketId: uno.id });
    const casa = async () => (await db.query("SELECT to_char(pagado_hasta, 'YYYY-MM') AS p FROM unidades WHERE clave = 'UNO-B-204'")).rows[0].p as string;
    expect(dos.tagsCreados[0].pagadoHasta).toBe(await casa());
    expect(await filas()).toEqual([{ ...vieja, actual: false }, { id: dos.tagsCreados[0].tagId, estado: 'activo', actual: true, p: await casa() }]);
    const antes = await casa();
    await cobrar({ titularId: e.ids.titulares.ana, renglones: [], cuotaCasa: { meses: 1 } });
    expect(await casa()).not.toBe(antes);
    expect(await filas()).toEqual([{ ...vieja, actual: false }, { id: dos.tagsCreados[0].tagId, estado: 'activo', actual: true, p: await casa() }]);
  });
});
