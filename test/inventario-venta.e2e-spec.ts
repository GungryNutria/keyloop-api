import ExcelJS from 'exceljs';
import { Client } from 'pg';
import { conDesde, escenarioHttp, esperarBloqueo } from './arnes';

/**
 * Spec 041, I2: la caja solo entrega TAGs Libres del inventario y un TAG devuelto puede pasar a otra persona sin tocar lo de la anterior.
 * Hoy 2026-12-05; la semilla registra el bloque 10000001 a 10001000.
 */
const V = '/api/v1';
type Resp = { status: number; body: { codigo?: string; mensaje?: string; detalles?: Record<string, unknown> } };
type Creado = { id: string; folio: number; tagsCreados: { tagId: string; numero: string }[] };

let serie = 0;
/** SCRUM-84: dentro de la privada un celular lo usa un solo titular activo. */
const cel = () => `87127${String(++serie).padStart(5, '0')}`;

describe('la caja vende solo TAGs libres (spec 041, I2)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  let llave = 0;
  const tag = (n: string) => e.ids.tags[`norte:${n}`];
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte', 'caja2.norte']);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
    await db.query("UPDATE tags SET pagado_hasta = '2026-12-01' WHERE id = $1", [tag('10000004')]); // José sin adeudo: puede comprar otro TAG
  });
  afterAll(async () => {
    await db.end();
    await e.cerrar();
  });

  const titulares = () => e.ids.titulares;
  const nuevo = (titularId: string, numero: string) => ({ titularId, alta: { tags: [{ numero }] }, renglones: [{ tagIndiceAlta: 0, esquema: 'mensual', meses: 1 }], extras: { nuevoTag: 1 } });
  const reponer = (titularId: string, tagAnteriorId: string, numeroNuevo: string) => ({ titularId, renglones: [], extras: { reposicion: [{ tagAnteriorId, numeroNuevo }] } });
  const previa = (borrador: object, u = 'caja.norte') => e.api(u).post(`${V}/cobro/vista-previa`, { metodo: 'efectivo', ...borrador });
  const enviar = (borrador: object, total: number, u = 'caja.norte', key = `iv-${++llave}`) => e.api(u).post(`${V}/tickets`, { metodo: 'efectivo', totalEsperadoCentavos: total, ...borrador }).set('Idempotency-Key', key);
  const cobrar = async (borrador: object): Promise<Creado> => {
    const p = await previa(borrador);
    expect([p.status, p.body.codigo]).toEqual([200, undefined]);
    const r = await enviar(await conDesde(e.api('caja.norte'), borrador), p.body.totalCentavos);
    expect([r.status, r.body.codigo]).toEqual([201, undefined]);
    return r.body;
  };
  const cancelar = async (id: string, motivo = 'vendió el auto') => expect((await e.api('super.norte').post(`${V}/tags/${id}/estado`, { accion: 'cancelar', motivo })).status).toBe(200);
  const inventario = (numero: string, accion: string, motivo?: string) => e.api('super.norte').post(`${V}/inventario/tags/${numero}/estado`, { accion, ...(motivo ? { motivo } : {}) });
  const ok = async (numero: string, accion: string, motivo?: string) => {
    const r = await inventario(numero, accion, motivo);
    expect([accion, r.status, r.body.codigo]).toEqual([accion, 200, undefined]);
    return r.body;
  };
  const anular = (id: string) => e.api('admin.demo').post(`${V}/tickets/${id}/solicitar-anulacion`, { motivo: 'se cobró mal', devolucion: { montoCentavos: 0 } });
  const filas = async (numero: string) =>
    (await db.query('SELECT id, titular_id, estado_admin AS estado, asignacion_actual AS actual, pagado_hasta::text AS pagado FROM tags WHERE privada_id = $1 AND numero = $2 ORDER BY creado_en', [e.ids.privadas.norte, numero])).rows as
      { id: string; titular_id: string; estado: string; actual: boolean; pagado: string | null }[];
  const enInventario = async (numero: string) => (await db.query('SELECT estado FROM inventario_tags WHERE privada_id = $1 AND numero = $2', [e.ids.privadas.norte, numero])).rows[0]?.estado as string | undefined;
  const ficha = async (titularId: string) => (await e.api('super.norte').get(`${V}/titulares/${titularId}`)).body;
  const rechazo = (r: Resp) => [r.status, r.body.codigo, r.body.detalles?.estado];

  it('María se da de baja, su TAG se marca devuelto y Juan lo compra: dos asignaciones; lo de María queda intacto y anular su ticket viejo no toca a Juan', async () => {
    const persona = async (nombre: string, celular: string) => (await e.api('caja.norte').post(`${V}/titulares`, { tipo: 'proveedor', nombre, celular, razonSocial: nombre })).body.id as string;
    const [maria, juan] = [await persona('María Baja', '8710000201'), await persona('Juan Compra', '8710000202')];
    const deMaria = await cobrar(nuevo(maria, '10000301'));
    const viejo = deMaria.tagsCreados[0].tagId;
    expect((await e.api('super.norte').post(`${V}/titulares/${maria}/baja`, { motivo: 'se mudó' })).status).toBe(200);
    // Cancelado no es devuelto: todavía no se vende.
    expect(rechazo(await previa(nuevo(juan, '10000301')))).toEqual([409, 'TAG_NO_DISPONIBLE', 'NO_DEVUELTO']);
    await ok('10000301', 'devolver');
    const foto = async () => ({
      ticket: (await e.api('admin.demo').get(`${V}/tickets/${deMaria.id}`)).body, fila: (await db.query('SELECT to_jsonb(g) - \'actualizado_en\' AS x FROM tags g WHERE id = $1', [viejo])).rows[0].x,
      historial: (await e.api('super.norte').get(`${V}/titulares/${maria}/historial?tamano=200`)).body.items, ficha: (await ficha(maria)).tags,
    });
    const antes = await foto();
    // Su ficha lo sigue mostrando entre los dados de baja, y no se reactiva.
    expect(antes.ficha).toEqual([expect.objectContaining({ id: viejo, numero: '10000301', estadoAdmin: 'cancelado', noReactivable: 'REASIGNADO' })]);
    expect(antes.historial[0].frase).toBe('TAG 10000301: devuelto');

    const deJuan = await cobrar(nuevo(juan, '10000301'));
    const actual = deJuan.tagsCreados[0].tagId;
    expect((await filas('10000301')).map((f) => [f.id, f.titular_id, f.estado, f.actual])).toEqual([[viejo, maria, 'cancelado', false], [actual, juan, 'activo', true]]);
    expect(await foto()).toEqual(antes);
    expect((await ficha(juan)).tags.map((t: { id: string }) => t.id)).toEqual([actual]);

    const deAntes = await filas('10000301');
    expect((await anular(deMaria.id)).body.estado).toBe('aprobada');
    expect((await filas('10000301'))[1]).toEqual(deAntes[1]);
    expect((await filas('10000301'))[0]).toMatchObject({ estado: 'cancelado', actual: false });
    expect(await enInventario('10000301')).toBe('entregado');
  });

  it('entre dos cargas al panel: la misma persona no aparece; si pasa a otra, sale de una y entra con la otra, una sola vez en el archivo', async () => {
    const [ana, jose] = [titulares().ana, titulares().jose];
    const carga = async () => {
      const r = (await e.api('super.norte').post(`${V}/cargas/vista-previa`)).body;
      const de = (l: { numero: string; titular: string; motivo: string }[]) => l.filter((x) => x.numero === '10000310').map((x) => [x.titular, x.motivo]);
      return { entran: de(r.entran), salen: de(r.salen) };
    };
    const uno = (await cobrar(nuevo(ana, '10000310'))).tagsCreados[0].tagId;
    expect((await e.api('super.norte').post(`${V}/cargas`)).status).toBe(201);
    await cancelar(uno);
    await ok('10000310', 'devolver');
    expect(await carga()).toEqual({ entran: [], salen: [['Ana Prueba', 'CANCELADO']] });
    const dos = (await cobrar(nuevo(ana, '10000310'))).tagsCreados[0].tagId;
    expect(await carga()).toEqual({ entran: [], salen: [] });
    await cancelar(dos);
    await ok('10000310', 'devolver');
    await cobrar(nuevo(jose, '10000310'));
    expect(await carga()).toEqual({ entran: [['José Muestra', 'nuevo']], salen: [['Ana Prueba', 'CANCELADO']] });
    const generada = (await e.api('super.norte').post(`${V}/cargas`)).body.id;
    expect((await db.query("SELECT count(*)::int AS n FROM carga_panel_tags WHERE carga_id = $1 AND numero = '10000310'", [generada])).rows[0].n).toBe(1);
    // Ana lo tuvo dos veces: en su ficha sale una.
    expect((await ficha(ana)).tags.filter((t: { numero: string }) => t.numero === '10000310').map((t: { id: string; noReactivable: string }) => [t.id, t.noReactivable])).toEqual([[dos, 'REASIGNADO']]);
  });

  it('cada punto de entrada rechaza el no registrado, el no devuelto y el bloqueado, con su mensaje según el rol, y no escribe nada', async () => {
    const [ana, jardines] = [titulares().ana, titulares().jardines];
    await cancelar((await cobrar(nuevo(jardines, '10000321'))).tagsCreados[0].tagId);
    await ok('10000322', 'bloquear', 'robado');
    const visita = (await e.api('caja.norte').post(`${V}/titulares`, { tipo: 'visita_programada', nombre: 'Visita Inventario', celular: cel() })).body.id as string;
    const anulado = await cobrar({ titularId: ana, renglones: [], extras: { portaTag: 1 } });
    expect((await anular(anulado.id)).status).toBe(201);
    const foto = async () => (await db.query("SELECT (SELECT count(*)::int FROM tags) AS tags, (SELECT count(*)::int FROM tickets) AS tickets, (SELECT count(*)::int FROM titulares) AS titulares, (SELECT count(*)::int FROM bitacora) AS bitacora, (SELECT string_agg(estado, ',' ORDER BY numero) FROM inventario_tags WHERE numero IN ('10000321', '10000322')) AS inventario")).rows[0];
    const antes = await foto();
    const casos: [string, string, string, string][] = [
      ['80000001', 'NO_REGISTRADO', 'El TAG 80000001 no está en el inventario. Pide a un supervisor que lo agregue.', 'El TAG 80000001 no está en el inventario. Agrégalo en Inventario.'],
      ['10000321', 'NO_DEVUELTO', 'El TAG 10000321 lo tuvo Jardines Demo y no está marcado como devuelto. Si ya lo tienes, avisa a un supervisor.', 'El TAG 10000321 lo tuvo Jardines Demo y no está marcado como devuelto. Si ya lo tienes, márcalo en Inventario.'],
      ['10000322', 'BLOQUEADO', 'El TAG 10000322 está bloqueado (robado). Usa otro.', 'El TAG 10000322 está bloqueado (robado). Usa otro.'],
    ];
    for (const [numero, estado, cajero, supervisor] of casos) {
      const entradas: [string, (u: string) => PromiseLike<Resp>][] = [
        ['alta directa', (u) => e.api(u).post(`${V}/titulares`, { tipo: 'visita_programada', nombre: 'Otra Visita', celular: cel(), tags: [{ numero }] })],
        ['TAG a un titular', (u) => e.api(u).post(`${V}/titulares/${visita}/tags`, { numero })],
        ['alta con cobro', (u) => enviar({ alta: { titular: { tipo: 'proveedor', nombre: 'Proveedor Nuevo', celular: '8710000203', razonSocial: 'PN SA' }, tags: [{ numero }] }, renglones: [{ tagIndiceAlta: 0, esquema: 'mensual', meses: 1 }], extras: { nuevoTag: 1 } }, 31_500, u)],
        ['TAG nuevo, vista previa', (u) => previa(nuevo(ana, numero), u)],
        ['TAG nuevo', (u) => enviar(nuevo(ana, numero), 29_000, u)],
        ['reposición, vista previa', (u) => previa(reponer(ana, tag('10000003'), numero), u)],
        ['reposición', (u) => enviar(reponer(ana, tag('10000003'), numero), 15_000, u)],
        ['cobrar de nuevo', (u) => enviar({ ...nuevo(ana, numero), sustituyeTicketId: anulado.id }, 29_000, u)],
      ];
      for (const [nombre, pedir] of entradas) {
        for (const [u, mensaje] of [['caja.norte', cajero], ['super.norte', supervisor]]) {
          const r = await pedir(u);
          expect([nombre, u, ...rechazo(r), r.body.mensaje, r.body.detalles?.numero]).toEqual([nombre, u, 409, 'TAG_NO_DISPONIBLE', estado, mensaje, numero]);
        }
      }
    }
    // Uno en uso conserva su código de siempre.
    const enUso = await previa(nuevo(ana, '10000010'));
    expect([enUso.status, enUso.body.codigo, enUso.body.mensaje]).toEqual([409, 'TAG_DUPLICADO', 'El TAG 10000010 ya existe y es de Jardines Demo.']);
    expect(await foto()).toEqual(antes);
    // Y los que sí: el mismo camino los deja entregados.
    expect((await e.api('caja.norte').post(`${V}/titulares/${visita}/tags`, { numero: '10000323' })).status).toBe(201);
    expect((await e.api('caja.norte').post(`${V}/titulares`, { tipo: 'visita_programada', nombre: 'Visita Libre', celular: cel(), tags: [{ numero: '10000324' }] })).status).toBe(201);
    await cobrar(reponer(jardines, tag('10000010'), '10000325'));
    expect([await enInventario('10000323'), await enInventario('10000324'), await enInventario('10000325')]).toEqual(['entregado', 'entregado', 'entregado']);
  });

  it('dos cajas a la vez con el mismo número: una lo vende y la otra recibe 409 TAG_DUPLICADO', async () => {
    const [ana, jose] = [titulares().ana, titulares().jose];
    await db.query('BEGIN');
    let enCurso: Promise<Resp>[] = [];
    try {
      await db.query("SELECT 1 FROM inventario_tags WHERE privada_id = $1 AND numero = '10000330' FOR UPDATE", [e.ids.privadas.norte]);
      enCurso = [enviar(nuevo(ana, '10000330'), 29_000, 'caja.norte'), enviar(nuevo(jose, '10000330'), 29_000, 'caja2.norte')].map((x) => Promise.resolve(x));
      await esperarBloqueo(db, 2);
    } finally {
      await db.query('COMMIT');
    }
    const r = await Promise.all(enCurso);
    expect(r.map((x) => [x.status, x.body.codigo]).sort()).toEqual([[201, undefined], [409, 'TAG_DUPLICADO']]);
    expect(await filas('10000330')).toHaveLength(1);
  });

  it('dos cajas con dos números en orden inverso (uno nuevo y uno de reposición): sin deadlock, una vende los dos y la otra ninguno', async () => {
    const [ana, jose] = [titulares().ana, titulares().jose];
    const [a, b] = [(await cobrar(nuevo(ana, '10000340'))).tagsCreados[0].tagId, (await cobrar(nuevo(jose, '10000341'))).tagsCreados[0].tagId];
    const mixto = (titularId: string, anterior: string, alta: string, repo: string) => ({ ...nuevo(titularId, alta), extras: { nuevoTag: 1, reposicion: [{ tagAnteriorId: anterior, numeroNuevo: repo }] } });
    for (let vuelta = 0; vuelta < 4; vuelta++) {
      const [x, y] = [`1000035${vuelta * 2}`, `1000035${vuelta * 2 + 1}`];
      const r: Resp[] = await Promise.all([enviar(mixto(ana, a, x, y), 1, 'caja.norte'), enviar(mixto(jose, b, y, x), 1, 'caja2.norte')]);
      expect(r.map((z) => z.body.codigo)).toEqual(['TOTAL_CAMBIO', 'TOTAL_CAMBIO']); // con el total mal ninguna escribe: se repite el cruce sin gastar números
    }
    await db.query('BEGIN');
    let enCurso: Promise<Resp>[] = [];
    try {
      await db.query("SELECT 1 FROM inventario_tags WHERE privada_id = $1 AND numero IN ('10000358', '10000359') ORDER BY numero FOR UPDATE", [e.ids.privadas.norte]);
      enCurso = [enviar(mixto(ana, a, '10000358', '10000359'), 44_000, 'caja.norte'), enviar(mixto(jose, b, '10000359', '10000358'), 44_000, 'caja2.norte')].map((z) => Promise.resolve(z));
      await esperarBloqueo(db, 2);
    } finally {
      await db.query('COMMIT');
    }
    const r = await Promise.all(enCurso);
    expect(r.map((z) => [z.status, z.body.codigo]).sort()).toEqual([[201, undefined], [409, 'TAG_DUPLICADO']]);
  });

  it('dos veces la misma alta directa con TAG y la misma llave, a la vez: un solo titular, sin TAG_DUPLICADO', async () => {
    const alta = () => e.api('caja.norte').post(`${V}/titulares`, { tipo: 'visita_programada', nombre: 'Visita Doble', celular: cel(), tags: [{ numero: '10000360' }] }).set('Idempotency-Key', 'iv-alta-doble');
    const r = await Promise.all([alta(), alta()]);
    expect(r.map((x) => x.status)).toEqual([201, 201]);
    expect(r[0].body.id).toBe(r[1].body.id);
    expect(await filas('10000360')).toHaveLength(1);
  });

  it('anular una reposición cuyo TAG anterior ya se devolvió o ya es de otro: el anterior se queda cancelado y la anulación procede', async () => {
    const [ana, jose] = [titulares().ana, titulares().jose];
    for (const [anterior, repuesto, otro] of [['10000370', '10000371', false], ['10000372', '10000373', true]] as [string, string, boolean][]) {
      const base = await cobrar(nuevo(ana, anterior));
      const viejo = base.tagsCreados[0].tagId;
      const repo = await cobrar(reponer(ana, viejo, repuesto));
      await ok(anterior, 'devolver');
      if (otro) await cobrar(nuevo(jose, anterior));
      const previaAnular = (await e.api('admin.demo').get(`${V}/tickets/${repo.id}/regresos`)).body.regresos as { numero: string; efecto: string }[];
      expect(previaAnular.map((x) => [x.numero, x.efecto])).toEqual([[anterior, 'no_regresa'], [repuesto, 'se_cancela']]);
      expect((await anular(repo.id)).body.estado).toBe('aprobada');
      const [fila, siguiente] = await filas(anterior);
      expect([fila.id, fila.estado, fila.actual]).toEqual([viejo, 'cancelado', false]);
      expect(siguiente?.titular_id).toBe(otro ? jose : undefined);
      expect(await enInventario(anterior)).toBe(otro ? 'entregado' : 'libre');
      expect((await db.query('SELECT motivo_estado AS m FROM tags WHERE id = $1', [viejo])).rows[0].m).toBe('reposición');
    }
  });

  it('«reemplazado por» se ve aunque el anterior ya sea de otra persona', async () => {
    const [ana, jose] = [titulares().ana, titulares().jose];
    const viejo = (await cobrar(nuevo(ana, '10000380'))).tagsCreados[0].tagId;
    const repo = (await cobrar(reponer(ana, viejo, '10000381'))).tagsCreados[0].tagId;
    await ok('10000380', 'devolver');
    await cobrar(nuevo(jose, '10000380'));
    const de = async () => (await ficha(ana)).tags as { id: string; reemplazadoPor: object | null; reemplazaA: object | null; noReactivable: string | null }[];
    expect((await de()).find((t) => t.id === viejo)).toMatchObject({ reemplazadoPor: { id: repo, numero: '10000381' }, noReactivable: 'REASIGNADO' });
    expect((await de()).find((t) => t.id === repo)).toMatchObject({ reemplazaA: { id: viejo, numero: '10000380' } });
    const unidad = (await ficha(ana)).unidad.id as string;
    const enCasa = (await e.api('super.norte').get(`${V}/unidades/${unidad}`)).body.titulares.flatMap((t: { nombre: string; tags: { numero: string; estadoAdmin: string }[] }) => t.tags.filter((x) => x.numero === '10000380').map((x) => [t.nombre, x.estadoAdmin]));
    expect(enCasa.sort()).toEqual([['Ana Prueba', 'cancelado'], ['José Muestra', 'activo']]);
    const r = await e.api('super.norte').post(`${V}/tags/${viejo}/estado`, { accion: 'reactivar', motivo: 'x' });
    expect([r.status, r.body.codigo]).toEqual([409, 'TAG_REASIGNADO']);
  });
});

describe('importación e inventario (spec 041, I2)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte']);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
  });
  afterAll(async () => {
    await db.end();
    await e.cerrar();
  });

  const libro = async (tags: (string | number)[][], historial: (string | number)[][] = []) => {
    const l = new ExcelJS.Workbook();
    const hojas: Record<string, (string | number)[][]> = {
      Titulares: [['clave_externa', 'tipo', 'nombre', 'celular', 'razon_social'], ['IMP-1', 'proveedor', 'Importado Uno', '8710000301', 'IU SA'], ['IMP-2', 'proveedor', 'Importado Dos', '8710000302', 'ID SA']],
      Tags: [['numero', 'titular', 'pagado_hasta', 'estatus'], ...tags],
      ...(historial.length ? { Historial: [['tag', 'mes', 'meses_pagados'], ...historial] } : {}),
    };
    for (const [nombre, fs] of Object.entries(hojas)) {
      const ws = l.addWorksheet(nombre);
      fs.forEach((f) => ws.addRow(f));
    }
    return Buffer.from(await l.xlsx.writeBuffer());
  };
  const subir = async (archivo: Buffer, errores: object[] = []) => {
    const v = await e.api('admin.demo').enviarArchivo(`${V}/importaciones`, archivo, 'inventario.xlsx');
    expect([v.status, v.body.errores]).toEqual([201, errores]);
    return v.body as { id: string; tags: { numero: string; accion: string }[]; advertencias: { motivo: string }[] };
  };
  const confirmar = async (id: string) => {
    const r = await e.api('admin.demo').post(`${V}/importaciones/${id}/confirmar`);
    expect([r.status, r.body.codigo]).toEqual([200, undefined]);
    ultima = r.body;
    return r.body.conteos;
  };
  let ultima: { omitidos: { numero: string; motivo: string }[] };
  const NUMEROS = ['81000001', '81000002', '81000003', '10000400'];
  const estado = async () => (await db.query(
    `SELECT n.numero, i.estado, i.origen, (SELECT count(*)::int FROM tags g WHERE g.privada_id = $1 AND g.numero = n.numero) AS filas
     FROM unnest($2::text[]) n(numero) LEFT JOIN inventario_tags i ON i.privada_id = $1 AND i.numero = n.numero ORDER BY 1`, [e.ids.privadas.norte, NUMEROS])).rows;

  it('registra sin exigir que estén libres; reimportar el mismo archivo no duplica nada, tampoco los cancelados ni los que ya se devolvieron; uno bloqueado se rechaza', async () => {
    const archivo = await libro([['81000001', 'IMP-1', '2026-12', 'OK'], ['81000002', 'IMP-1', '2026-01', 'CANCELAR'], ['81000003', 'IMP-2', '2026-02', 'SACAR'], ['10000400', 'IMP-2', '2026-12', 'OK']]);
    await confirmar((await subir(archivo)).id);
    const primera = await estado();
    expect(primera).toEqual([
      { numero: '10000400', estado: 'entregado', origen: 'bloque', filas: 1 }, { numero: '81000001', estado: 'entregado', origen: 'importacion', filas: 1 },
      { numero: '81000002', estado: 'entregado', origen: 'importacion', filas: 1 }, { numero: '81000003', estado: 'entregado', origen: 'importacion', filas: 1 },
    ]);
    // Los SACAR y CANCELAR nacen No devueltos.
    expect((await e.api('super.norte').get(`${V}/inventario/tags?q=81000002`)).body.items).toEqual([expect.objectContaining({ estado: 'no_devuelto', persona: expect.objectContaining({ nombre: 'Importado Uno' }) })]);
    await confirmar((await subir(archivo)).id);
    expect(await estado()).toEqual(primera);

    for (const [numero, accion] of [['81000002', { accion: 'devolver' }], ['81000003', { accion: 'bloquear', motivo: 'perdido' }]] as const) {
      expect((await e.api('super.norte').post(`${V}/inventario/tags/${numero}/estado`, accion)).status).toBe(200);
    }
    const antes = await estado();
    const otra = await subir(archivo, [{ hoja: 'Tags', fila: 4, columna: 'numero', motivo: 'Está bloqueado (perdido). Quita el bloqueo en Inventario.' }]);
    expect(otra.tags.map((t) => [t.numero, t.accion])).toEqual([['81000001', 'sinCambios'], ['81000002', 'sinCambios'], ['10000400', 'sinCambios']]);
    expect(otra.advertencias.map((a) => a.motivo)).toEqual(expect.arrayContaining(['El TAG 81000002 ya se devolvió en Inventario: se conserva así.']));
    await confirmar(otra.id);
    expect(await estado()).toEqual(antes);
    expect(antes.map((x: { estado: string }) => x.estado)).toEqual(['entregado', 'entregado', 'libre', 'bloqueado']);
  });

  it('si se devuelve entre la vista previa y la confirmación, tampoco se duplica; con otra persona en el archivo, manda el archivo', async () => {
    const fila = async () => (await db.query("SELECT t.nombre, g.estado_admin AS estado, g.asignacion_actual AS actual FROM tags g JOIN titulares t ON t.id = g.titular_id WHERE g.numero = '81000010' ORDER BY g.creado_en")).rows;
    await confirmar((await subir(await libro([['81000010', 'IMP-1', '2026-03', 'CANCELAR']]))).id);
    const vista = await subir(await libro([['81000010', 'IMP-1', '2026-12', 'OK']])); // lo reactivaría
    expect(vista.tags[0].accion).toBe('actualizada');
    expect((await e.api('super.norte').post(`${V}/inventario/tags/81000010/estado`, { accion: 'devolver' })).status).toBe(200);
    expect(await confirmar(vista.id)).toMatchObject({ conservados: 0, sinCambios: 3 });
    expect(await fila()).toEqual([{ nombre: 'Importado Uno', estado: 'cancelado', actual: false }]);
    await confirmar((await subir(await libro([['81000010', 'IMP-2', '2026-12', 'OK']]))).id);
    expect(await fila()).toEqual([{ nombre: 'Importado Uno', estado: 'cancelado', actual: false }, { nombre: 'Importado Dos', estado: 'activo', actual: true }]);
    expect((await db.query("SELECT estado FROM inventario_tags WHERE numero = '81000010'")).rows).toEqual([{ estado: 'entregado' }]);
  });

  const accionar = async (numero: string, cuerpo: object) => expect((await e.api('super.norte').post(`${V}/inventario/tags/${numero}/estado`, cuerpo)).status).toBe(200);
  const inventarioDe = async (numero: string) => (await db.query('SELECT estado, motivo_bloqueo AS motivo FROM inventario_tags WHERE privada_id = $1 AND numero = $2', [e.ids.privadas.norte, numero])).rows[0];
  const vender = async (numero: string, titularId: string, total = 29_000) => {
    const r = await e.api('caja.norte').post(`${V}/tickets`, { metodo: 'efectivo', totalEsperadoCentavos: total, titularId, alta: { tags: [{ numero }] }, renglones: [{ tagIndiceAlta: 0, esquema: 'mensual', meses: 1 }], extras: { nuevoTag: 1 } }).set('Idempotency-Key', `imp-${numero}`);
    expect([r.status, r.body.codigo]).toEqual([201, undefined]);
  };

  it('vista previa: un número bloqueado rechaza su fila; uno devuelto que pasa a otra persona avisa quién lo tuvo; uno Libre nunca entregado, sin cambio', async () => {
    await confirmar((await subir(await libro([['81000020', 'IMP-1', '2026-03', 'CANCELAR'], ['81000021', 'IMP-1', '2026-03', 'CANCELAR']]))).id);
    await accionar('81000020', { accion: 'devolver' });
    await accionar('81000021', { accion: 'bloquear', motivo: 'robado' });
    await accionar('10000420', { accion: 'bloquear', motivo: 'danado' });
    const error = (fila: number, motivo: string) => ({ hoja: 'Tags', fila, columna: 'numero', motivo: `Está bloqueado (${motivo}). Quita el bloqueo en Inventario.` });
    const vista = await subir(await libro([['81000020', 'IMP-2', '2026-12', 'OK'], ['81000021', 'IMP-2', '2026-12', 'OK'], ['10000420', 'IMP-2', '2026-12', 'OK'], ['10000421', 'IMP-2', '2026-12', 'OK']]), [error(3, 'robado'), error(4, 'dañado')]);
    expect(vista.advertencias).toEqual([{ hoja: 'Tags', fila: 2, columna: 'numero', motivo: 'El TAG 81000020 lo tuvo Importado Uno y se devolvió: al importarlo queda asignado a esta persona.' }]);
    await confirmar(vista.id);
    expect(ultima.omitidos).toEqual([]);
    expect([await inventarioDe('81000020'), await inventarioDe('10000421'), await inventarioDe('81000021'), await inventarioDe('10000420')]).toEqual([
      { estado: 'entregado', motivo: null }, { estado: 'entregado', motivo: null }, { estado: 'bloqueado', motivo: 'robado' }, { estado: 'bloqueado', motivo: 'danado' },
    ]);
    expect((await db.query("SELECT count(*)::int AS n FROM tags WHERE numero = '10000420'")).rows[0].n).toBe(0);
  });

  it('confirmación: lo que se bloqueó o la caja entregó después de la vista previa no se escribe, y se dice cuál y por qué', async () => {
    const vista = await subir(await libro([['10000430', 'IMP-1', '2026-02', 'OK'], ['10000431', 'IMP-1', '2026-02', 'CANCELAR'], ['10000432', 'IMP-1', '2026-02', 'OK'], ['10000433', 'IMP-1', '2026-02', 'OK']], [['10000431', '2025-05', 1], ['10000433', '2025-05', 1]]));
    expect(vista.tags.map((t) => t.accion)).toEqual(['nueva', 'nueva', 'nueva', 'nueva']);
    await accionar('10000430', { accion: 'bloquear', motivo: 'perdido' });
    await vender('10000431', e.ids.titulares.ana);
    const uno = (await db.query("SELECT id FROM titulares WHERE nombre = 'Importado Uno'")).rows[0].id as string;
    await db.query("UPDATE tags SET pagado_hasta = '2026-12-01' WHERE titular_id = $1", [uno]); // sin adeudo, para que la caja le venda
    await vender('10000432', uno, 31_500); // a la misma persona del archivo
    const foto = async () => (await db.query("SELECT to_jsonb(g) AS x FROM tags g WHERE numero IN ('10000431', '10000432') ORDER BY numero")).rows;
    const antes = await foto();
    const conteos = await confirmar(vista.id);
    expect(ultima.omitidos).toEqual([
      { numero: '10000430', motivo: 'Está bloqueado (perdido). Quita el bloqueo en Inventario.' }, { numero: '10000431', motivo: 'La caja lo entregó a Ana Prueba después de la vista previa.' },
      { numero: '10000432', motivo: 'La caja lo entregó a Importado Uno después de la vista previa.' },
    ]);
    expect([conteos.nuevas, conteos.conservados]).toEqual([1, 0]); // ninguno se conservó «porque tiene cobros»: salen en `omitidos`
    expect(await foto()).toEqual(antes);
    expect(await inventarioDe('10000430')).toEqual({ estado: 'bloqueado', motivo: 'perdido' });
    expect((await db.query("SELECT count(*)::int AS n FROM tags WHERE numero = '10000430'")).rows[0].n).toBe(0);
    // El historial importado de un número omitido tampoco se le pega a quien lo tiene ahora.
    expect((await db.query("SELECT g.numero FROM historial_pagos_importado h JOIN tags g ON g.id = h.tag_id WHERE h.mes = '2025-05-01'")).rows).toEqual([{ numero: '10000433' }]);
  });

  it('confirmación: uno que la persona del archivo devolvió y volvió a recibir en la caja, sin cobro de meses, tampoco se pisa', async () => {
    const visita = async () => (await db.query("SELECT id FROM titulares WHERE nombre = 'Importado Uno'")).rows[0].id as string;
    await confirmar((await subir(await libro([['81000040', 'IMP-1', '2026-03', 'CANCELAR']]))).id);
    const vista = await subir(await libro([['81000040', 'IMP-1', '2026-01', 'OK']]));
    expect(vista.tags[0].accion).toBe('actualizada');
    await accionar('81000040', { accion: 'devolver' });
    await db.query("INSERT INTO tags (empresa_id, privada_id, numero, titular_id, sin_cobro) SELECT empresa_id, privada_id, '81000040', id, true FROM titulares WHERE id = $1", [await visita()]);
    await db.query("UPDATE inventario_tags SET estado = 'entregado' WHERE numero = '81000040'");
    expect(await confirmar(vista.id)).toMatchObject({ actualizadas: 0 });
    expect(ultima.omitidos).toEqual([{ numero: '81000040', motivo: 'La caja lo entregó a Importado Uno después de la vista previa.' }]);
    expect((await db.query("SELECT estado_admin AS estado, pagado_hasta AS pagado FROM tags WHERE numero = '81000040' AND asignacion_actual")).rows).toEqual([{ estado: 'activo', pagado: null }]);
  });

  it('confirmar a la vez que la caja vende uno del archivo: la importación espera a la venta y no toca ese TAG', async () => {
    const vista = await subir(await libro([['10000440', 'IMP-2', '2026-02', 'CANCELAR']]));
    await db.query('BEGIN');
    let enCurso: Promise<{ status: number; body: { omitidos?: object[] } }>[] = [];
    try {
      await db.query("SELECT 1 FROM series_folio WHERE privada_id = $1 AND serie = 'ticket' FOR UPDATE", [e.ids.privadas.norte]); // detiene la venta ya con su número
      const venta = Promise.resolve(e.api('caja.norte').post(`${V}/tickets`, { metodo: 'efectivo', totalEsperadoCentavos: 29_000, titularId: e.ids.titulares.ana, alta: { tags: [{ numero: '10000440' }] }, renglones: [{ tagIndiceAlta: 0, esquema: 'mensual', meses: 1 }], extras: { nuevoTag: 1 } }).set('Idempotency-Key', 'imp-carrera'));
      await esperarBloqueo(db, 1);
      enCurso = [venta, Promise.resolve(e.api('admin.demo').post(`${V}/importaciones/${vista.id}/confirmar`))];
      await esperarBloqueo(db, 2);
    } finally {
      await db.query('COMMIT');
    }
    const [venta, importacion] = await Promise.all(enCurso);
    expect([venta.status, importacion.status, importacion.body.omitidos]).toEqual([201, 200, [{ numero: '10000440', motivo: 'La caja lo entregó a Ana Prueba después de la vista previa.' }]]);
    expect((await db.query("SELECT t.nombre, g.estado_admin AS estado FROM tags g JOIN titulares t ON t.id = g.titular_id WHERE g.numero = '10000440'")).rows).toEqual([{ nombre: 'Ana Prueba', estado: 'activo' }]);
  });
});
