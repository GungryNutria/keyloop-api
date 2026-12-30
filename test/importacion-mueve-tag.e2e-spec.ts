import ExcelJS from 'exceljs';
import { Client } from 'pg';
import { conDesde, escenarioHttp } from './arnes';

type Fila = (string | number)[];
type Aviso = { hoja: string; fila: number; columna: string; motivo: string };
type Persona = [clave: string, nombre: string, celular?: string, casa?: Fila, tipo?: string];
interface Previa {
  id: string; errores: Aviso[]; advertencias: Aviso[]; titularesNuevos: number; conteos: Record<string, number>;
  titularesQueCambian: { total: number; otraPersona: number; lista: { titularId: string; reconocidoPor: string; otraPersona: boolean; tag: string | null }[] };
  tagsQueCambianDePersona: { total: number; personasSinTag: number; tagsDelArchivo: number; resaltar: boolean; lista: Cambia[] }; tagsQueNoSeMueven: { total: number; lista: NoMueve[] };
  tags: { numero: string; accion: string; pagadoHasta: string | null }[]; historial?: { nuevas: number; aCero: number; omitidas: Record<string, number> };
}
interface Cambia { fila: number; numero: string; loTiene: string; leQuedan: number; pasaA: string; ficha: string; parecidaA: string | null; pagadoAntes: string | null; pagadoDespues: string | null }
interface NoMueve { fila: number; numero: string; loTiene: string | null; loTuvo: string | null; enElArchivo: string; motivo: string; bloqueo: string | null; repuestoPor: string | null }
const V = '/api/v1';
const B204: Fila = ['Calle Uno', 'B', '204', 'propietario'];
const NUEVA: Fila = ['Calle Uno', 'C', '301', 'propietario'];

/** Spec 047: si la fila es de otra persona se mueve solo el TAG; la ficha de quien lo tenía no cambia. Datos ficticios. */
async function escenario() {
  const e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte']);
  const db = new Client({ connectionString: e.base.urlAdmin });
  await db.connect();
  const norte = e.ids.privadas.norte;
  const admin = () => e.api('admin.demo');
  const previa = async (personas: Persona[], tags: Fila[], historial: Fila[] = []): Promise<Previa> => {
    const libro = new ExcelJS.Workbook();
    const hoja = (nombre: string, filas: Fila[]) => {
      const ws = libro.addWorksheet(nombre);
      filas.forEach((f) => ws.addRow(f));
    };
    if (personas.length > 0) {
      hoja('Titulares', [['clave_externa', 'tipo', 'nombre', 'celular', 'calle', 'edificio', 'interior', 'tenencia'],
        ...personas.map(([clave, nombre, celular, casa, tipo]): Fila => [clave, tipo ?? 'residente', nombre, celular ?? '', ...(casa ?? (tipo && tipo !== 'residente' ? [] : B204))])]);
    }
    hoja('Tags', [['numero', 'titular', 'pagado_hasta', 'estatus'], ...tags]);
    if (historial.length > 0) hoja('Historial', [['tag', 'mes', 'meses_pagados'], ...historial]);
    const r = await admin().enviarArchivo(`${V}/importaciones`, Buffer.from(await libro.xlsx.writeBuffer()), 'mover.xlsx');
    expect([r.status, r.body.codigo]).toEqual([201, undefined]);
    return r.body;
  };
  const confirmar = async (id: string) => {
    const r = await admin().post(`${V}/importaciones/${id}/confirmar`);
    expect([r.status, r.body.codigo]).toEqual([200, undefined]);
    return r.body as { omitidos: { numero: string; motivo: string }[]; tagsQueCambiaronDePersona: number; conteos: Record<string, number> };
  };
  const quien = async (numero: string) => (await db.query(
    `SELECT t.id, t.nombre, g.id AS "tagId", g.estado_admin AS estado, to_char(g.pagado_hasta, 'YYYY-MM') AS pagado FROM tags g JOIN titulares t ON t.id = g.titular_id WHERE g.numero = $1 AND g.privada_id = $2 AND g.asignacion_actual`, [numero, norte])).rows[0];
  const ficha = async (titularId: string) => (await db.query('SELECT to_jsonb(t) AS t FROM titulares t WHERE id = $1', [titularId])).rows[0].t;
  const cuantos = async () => (await db.query('SELECT count(*)::int AS n FROM titulares WHERE privada_id = $1', [norte])).rows[0].n as number;
  const cambian = (r: Previa) => r.tagsQueCambianDePersona.total;
  const deNombre = (r: Previa) => r.advertencias.filter((a) => a.columna === 'nombre').map((a) => a.motivo);
  const cerrar = async () => {
    await db.end();
    await e.cerrar();
  };
  return { e, db, norte, admin, previa, confirmar, quien, ficha, cuantos, cambian, deNombre, cerrar, tag: (n: string) => e.ids.tags[`norte:${n}`], titular: (t: string) => e.ids.titulares[t] };
}
type Escenario = Awaited<ReturnType<typeof escenario>>;

describe('importar mueve solo el TAG (spec 047)', () => {
  let x: Escenario;
  beforeEach(async () => {
    x = await escenario();
  });
  afterEach(() => x.cerrar());

  it('AC-1 a AC-3: la persona nueva entra en su ficha con el TAG; quien lo tenía queda idéntica, con sus tickets, documentos y pagos', async () => {
    const ana = x.titular('ana');
    await x.db.query("INSERT INTO datos_fiscales (empresa_id, privada_id, titular_id, rfc, razon_social, regimen, cp, uso_cfdi) SELECT empresa_id, privada_id, id, 'XAXX010101000', 'Ana Prueba', '612', '27000', 'G03' FROM titulares WHERE id = $1", [ana]);
    const api = x.e.api('caja.norte');
    const cobro = await conDesde(api, { titularId: ana, metodo: 'efectivo', renglones: [{ tagId: x.tag('10000003'), esquema: 'mensual', meses: 1 }], totalEsperadoCentavos: 9_000 });
    expect((await api.post(`${V}/tickets`, cobro).set('Idempotency-Key', 'mover-1')).status).toBe(201);
    await x.db.query("UPDATE tags SET suspendido_desde = '2027-02-01' WHERE id = $1", [x.tag('10000003')]);
    const suyo = async () => (await x.db.query(
      `SELECT (SELECT jsonb_agg(to_jsonb(k) ORDER BY k.id) FROM tickets k WHERE k.titular_id = $1) AS tickets, (SELECT jsonb_agg(to_jsonb(r) ORDER BY r.id) FROM ticket_renglones r WHERE r.tag_id = $2) AS renglones,
         (SELECT jsonb_agg(to_jsonb(d)) FROM datos_fiscales d WHERE d.titular_id = $1) AS fiscales`, [ana, x.tag('10000003')])).rows[0];
    const [antes, cosas, n] = [await x.ficha(ana), await suyo(), await x.cuantos()];

    const r = await x.previa([['X-9', 'Luisa Ficticia', '8710000999', NUEVA]], [['10000003', 'X-9', '2026-10', 'OK']]);
    // En su lista y solo ahí: ni error ni advertencia.
    expect([r.errores, r.advertencias.filter((a) => a.columna !== 'celular'), r.tagsQueNoSeMueven]).toEqual([[], [], { total: 0, lista: [] }]);
    expect(r.tagsQueCambianDePersona).toEqual({
      total: 1, personasSinTag: 1, tagsDelArchivo: 1, resaltar: true,
      lista: [{ fila: 2, numero: '10000003', loTiene: 'Ana Prueba', leQuedan: 0, pasaA: 'Luisa Ficticia', ficha: 'nueva', parecidaA: null, pagadoAntes: '2027-01', pagadoDespues: '2026-10' }],
    });
    expect((await x.admin().get(`${V}/importaciones/${r.id}`)).body.tagsQueCambianDePersona).toEqual(r.tagsQueCambianDePersona);
    expect([r.titularesNuevos, r.titularesQueCambian.total]).toEqual([1, 0]);
    expect(r.tags[0]).toMatchObject({ accion: 'actualizada', pagadoHasta: '2026-10' });
    expect((await x.quien('10000003')).nombre).toBe('Ana Prueba'); // la vista previa no mueve nada
    expect(await x.confirmar(r.id)).toMatchObject({ omitidos: [], tagsQueCambiaronDePersona: 1 });

    expect(await x.quien('10000003')).toMatchObject({ nombre: 'Luisa Ficticia', estado: 'activo', pagado: '2026-10' });
    expect([await x.ficha(ana), await suyo()]).toEqual([antes, cosas]);
    expect(await x.cuantos()).toBe(n + 1);
    const [vieja] = (await x.db.query("SELECT titular_id, estado_admin, motivo_estado, asignacion_actual, to_char(pagado_hasta, 'YYYY-MM') AS pagado, suspendido_desde::text AS suspendido, baja_en IS NOT NULL AS baja FROM tags WHERE id = $1", [x.tag('10000003')])).rows;
    expect(vieja).toEqual({ titular_id: ana, estado_admin: 'cancelado', motivo_estado: 'cambio de titular', asignacion_actual: false, pagado: '2027-01', suspendido: '2027-02-01', baja: true });
    const [nueva] = (await x.db.query('SELECT suspendido_desde, vehiculo_id, creado_por_ticket_id, repone_a_tag_id FROM tags WHERE id = $1', [(await x.quien('10000003')).tagId])).rows;
    expect(nueva).toEqual({ suspendido_desde: null, vehiculo_id: null, creado_por_ticket_id: null, repone_a_tag_id: null });
    const historial = (await x.e.api('super.norte').get(`${V}/titulares/${ana}/historial`)).body.items.map((i: { frase: string }) => i.frase);
    expect(historial).toContain('TAG 10000003: pasó a otra persona al importar');
    expect((await x.db.query("SELECT estado FROM inventario_tags WHERE numero = '10000003' AND privada_id = $1", [x.norte])).rows).toEqual([{ estado: 'entregado' }]);

    // El mismo archivo otra vez: nada cambia.
    const otra = await x.previa([['X-9', 'Luisa Ficticia', '8710000999', NUEVA]], [['10000003', 'X-9', '2026-10', 'OK']]);
    expect([otra.conteos.nuevas, otra.conteos.actualizadas, otra.advertencias, x.cambian(otra)]).toEqual([0, 0, [], 0]);
    expect((await x.confirmar(otra.id)).tagsQueCambiaronDePersona).toBe(0);
    expect(await x.cuantos()).toBe(n + 1);
  });

  it('si la persona ya tiene ficha se usa, con clave o sin ella, por su nombre y además su teléfono o su casa', async () => {
    const maria = x.titular('maria');
    const n = await x.cuantos();
    // Por teléfono, sin clave.
    const uno = await x.previa([['M-1', 'MARIA EJEMPLO', '8710000001', NUEVA]], [['10000003', 'M-1', '2026-12', 'OK']]);
    expect([uno.errores, uno.titularesNuevos, uno.tagsQueCambianDePersona.lista[0].ficha, x.deNombre(uno)]).toEqual([[], 0, 'existente', []]);
    expect(uno.titularesQueCambian.lista).toEqual([expect.objectContaining({ titularId: maria, reconocidoPor: 'nombre', tag: null, otraPersona: false })]);
    await x.confirmar(uno.id);
    expect((await x.quien('10000003')).id).toBe(maria);
    // Por casa, y ya con otra clave: toma la del archivo.
    const dos = await x.previa([['M-2', 'María Ejemplo', '', NUEVA]], [['10000004', 'M-2', '2026-12', 'OK']]);
    expect([dos.errores, dos.titularesNuevos]).toEqual([[], 0]);
    await x.confirmar(dos.id);
    expect([(await x.quien('10000004')).id, (await x.ficha(maria)).clave_externa, await x.cuantos()]).toEqual([maria, 'M-2', n]);
  });

  it('alguien con el mismo nombre pero otro teléfono y otra casa queda en una ficha aparte, y se avisa', async () => {
    const r = await x.previa([['M-1', 'María Ejemplo', '8710000777', NUEVA]], [['10000003', 'M-1', '2026-12', 'OK']]);
    expect([r.titularesNuevos, x.deNombre(r)]).toEqual([1, []]);
    expect(r.tagsQueCambianDePersona.lista[0]).toMatchObject({ loTiene: 'Ana Prueba', pasaA: 'María Ejemplo', ficha: 'aparte', parecidaA: 'María Ejemplo' });
    await x.confirmar(r.id);
    const q = await x.quien('10000003');
    expect([q.nombre, q.id === x.titular('maria')]).toEqual(['María Ejemplo', false]);
  });

  it('AC-5: una corrección del nombre de la misma persona no crea otra ficha ni mueve el TAG', async () => {
    await x.db.query("UPDATE titulares SET celular = '8710000003' WHERE id = $1", [x.titular('ana')]);
    const n = await x.cuantos();
    for (const [i, [nombre, celular]] of ([['ANA PRUEBA', ''], ['Ana Prueba Gómez', ''], ['Ana Prueva Gómez', ''], ['Ana Gómez', '8710000003']] as const).entries()) {
      const r = await x.previa([[`C-${i}`, nombre, celular]], [['10000003', `C-${i}`, '2026-12', 'OK']]);
      expect([nombre, r.errores, r.titularesNuevos, x.cambian(r)]).toEqual([nombre, [], 0, 0]);
      expect(r.titularesQueCambian.lista[0]).toMatchObject({ titularId: x.titular('ana'), reconocidoPor: 'tag', tag: '10000003', otraPersona: false });
      await x.confirmar(r.id);
      expect(await x.quien('10000003')).toMatchObject({ id: x.titular('ana'), tagId: x.tag('10000003'), nombre });
      await x.db.query('UPDATE titulares SET clave_externa = NULL WHERE id = $1', [x.titular('ana')]);
    }
    expect(await x.cuantos()).toBe(n);
  });

  it.each(['Jorge Ficticio', 'Luisa Prueba', 'A. Prueba'])('una pareja o una familia (mismo teléfono, misma casa, y hasta el apellido) son dos personas, con la duda a la vista: %s', async (nombre) => {
    await x.db.query("UPDATE titulares SET celular = '8710000003' WHERE id = $1", [x.titular('ana')]);
    const antes = await x.ficha(x.titular('ana'));
    const r = await x.previa([['X-9', nombre, '8710000003']], [['10000003', 'X-9', '2026-12', 'OK']]);
    expect([r.titularesNuevos, r.titularesQueCambian.total, x.deNombre(r)]).toEqual([1, 0, []]);
    expect(r.tagsQueCambianDePersona.lista[0]).toMatchObject({ pasaA: nombre, ficha: 'aparte', parecidaA: 'Ana Prueba' });
    await x.confirmar(r.id);
    expect([(await x.quien('10000003')).nombre, await x.ficha(x.titular('ana'))]).toEqual([nombre, antes]);
  });

  it('dos personas intercambian sus TAGs, con clave o sin ella; y una clave conocida recibe el de otra persona', async () => {
    const [ana, jose] = [x.titular('ana'), x.titular('jose')];
    const r = await x.previa([['A-1', 'Ana Prueba'], ['J-1', 'José Muestra']], [['10000004', 'A-1', '2026-12', 'OK'], ['10000003', 'J-1', '2026-11', 'OK']]);
    expect([r.errores, r.titularesNuevos, x.cambian(r)]).toEqual([[], 0, 2]);
    // A cada quien le quitan uno y el mismo archivo le da otro: nadie se queda sin TAG.
    expect([r.tagsQueCambianDePersona.personasSinTag, r.tagsQueCambianDePersona.lista.map((t) => [t.loTiene, t.leQuedan, t.ficha])]).toEqual([0, [['José Muestra', 1, 'existente'], ['Ana Prueba', 1, 'existente']]]);
    expect(await x.confirmar(r.id)).toMatchObject({ omitidos: [], tagsQueCambiaronDePersona: 2 });
    expect([await x.quien('10000004'), await x.quien('10000003')]).toMatchObject([{ id: ana, pagado: '2026-12' }, { id: jose, pagado: '2026-11' }]);
    // De regreso, ya con sus claves y solo con la hoja Tags.
    const vuelta = await x.previa([], [['10000003', 'A-1', '2026-12', 'OK'], ['10000004', 'J-1', '2026-11', 'OK']]);
    expect([vuelta.errores, vuelta.tagsQueCambianDePersona.lista]).toMatchObject([[], [
      { numero: '10000003', loTiene: 'José Muestra', pasaA: 'Ana Prueba', pagadoAntes: '2026-11', pagadoDespues: '2026-12' }, { numero: '10000004', loTiene: 'Ana Prueba', pasaA: 'José Muestra', pagadoAntes: '2026-12', pagadoDespues: '2026-11' },
    ]]);
    await x.confirmar(vuelta.id);
    expect([(await x.quien('10000003')).id, (await x.quien('10000004')).id]).toEqual([ana, jose]);
  });

  it('el ingreso de cada mes no se cuenta dos veces: el Historial de un TAG movido no se escribe, tampoco al volver a importar', async () => {
    const historial: Fila[] = [['10000003', '2025-05', 1], ['10000003', '2025-06', 2]];
    const porMes = async () => (await x.db.query("SELECT to_char(mes, 'YYYY-MM') AS mes, sum(meses_pagados)::int AS meses, count(*)::int AS filas FROM historial_pagos_importado WHERE privada_id = $1 GROUP BY 1 ORDER BY 1", [x.norte])).rows;
    await x.confirmar((await x.previa([['A-1', 'Ana Prueba']], [['10000003', 'A-1', '2026-12', 'OK']], historial)).id);
    const antes = await porMes();
    expect(antes).toEqual([{ mes: '2025-05', meses: 1, filas: 1 }, { mes: '2025-06', meses: 2, filas: 1 }]);
    for (const vez of ['al mover', 'otra vez']) {
      const r = await x.previa([['X-9', 'Luisa Ficticia', '', NUEVA]], [['10000003', 'X-9', '2026-12', 'OK']], historial);
      expect([vez, r.historial?.nuevas, r.historial?.aCero, r.historial?.omitidas.tagMovido]).toEqual([vez, 0, 0, 2]);
      await x.confirmar(r.id);
      expect([vez, await porMes()]).toEqual([vez, antes]);
    }
    expect((await x.db.query('SELECT DISTINCT tag_id FROM historial_pagos_importado WHERE privada_id = $1', [x.norte])).rows).toEqual([{ tag_id: x.tag('10000003') }]);
  });

  it('no se mueve uno reemplazado, con su venta anulada, bloqueado, con solicitud pendiente o con un pago en línea en curso; y se dice por qué', async () => {
    const mover = async (numero = '10000003', estatus = 'OK') => {
      const r = await x.previa([['X-9', 'Luisa Ficticia', '', NUEVA]], [[numero, 'X-9', '2026-12', estatus]]);
      // Solo en su lista: no se repite en errores, pero cuenta como fila que no entra.
      expect([x.cambian(r), r.errores, r.conteos.conError, r.tagsQueNoSeMueven.total]).toEqual([0, [], 1, 1]);
      return r.tagsQueNoSeMueven.lista;
    };
    const no = (motivo: string, d: Partial<NoMueve> = {}) => [{ fila: 2, numero: '10000003', loTiene: 'Ana Prueba', loTuvo: null, enElArchivo: 'Luisa Ficticia', motivo, bloqueo: null, repuestoPor: null, ...d }];
    const t3 = x.tag('10000003');

    await x.db.query("INSERT INTO solicitudes (empresa_id, privada_id, tipo, motivo, solicitada_por, tag_id) SELECT empresa_id, privada_id, 'suspension', 'x', $2, id FROM tags WHERE id = $1", [t3, x.e.ids.usuarios['caja.norte']]);
    expect(await mover()).toEqual(no('SOLICITUD_PENDIENTE'));
    await x.db.query('DELETE FROM solicitudes');

    const [{ id: cuenta }] = (await x.db.query("INSERT INTO cuentas_residente (celular, hash) VALUES ('8710000088', 'x') RETURNING id")).rows;
    await x.db.query("INSERT INTO pagos_en_linea (empresa_id, privada_id, titular_id, creado_por_cuenta, llave, borrador, total_centavos, periodo, expira_en) SELECT empresa_id, privada_id, id, $2, 'k', '{}', 9000, '2026-12-01', now() + interval '1 day' FROM titulares WHERE id = $1", [x.titular('ana'), cuenta]);
    expect(await mover()).toEqual(no('PAGO_EN_LINEA'));
    await x.db.query("UPDATE pagos_en_linea SET estado = 'expirado'");

    await x.db.query("UPDATE tags SET estado_admin = 'cancelado', motivo_estado = 'reposición' WHERE id = $1", [t3]);
    await x.db.query("INSERT INTO tags (empresa_id, privada_id, numero, titular_id, repone_a_tag_id) SELECT empresa_id, privada_id, '10000905', titular_id, id FROM tags WHERE id = $1", [t3]);
    expect(await mover()).toEqual(no('REPUESTO', { repuestoPor: '10000905' }));
    // Tampoco a la misma persona, si el archivo lo trae como vigente; si lo trae cancelado, sigue igual.
    const suyo = async (estatus: string) => (await x.previa([['A-1', 'Ana Prueba']], [['10000003', 'A-1', '2026-12', estatus]])).tagsQueNoSeMueven.lista;
    expect(await suyo('OK')).toEqual(no('REPUESTO', { enElArchivo: 'Ana Prueba', repuestoPor: '10000905' }));
    expect([await suyo(''), await suyo('CANCELAR')]).toEqual([[], []]);

    const api = x.e.api('caja.norte');
    const venta = await api.post(`${V}/tickets`, { titularId: x.titular('jardines'), metodo: 'efectivo', alta: { tags: [{ numero: '10000700' }] }, renglones: [{ tagIndiceAlta: 0, esquema: 'mensual', meses: 1 }], extras: { nuevoTag: 1 }, totalEsperadoCentavos: 31_500 }).set('Idempotency-Key', 'mover-venta');
    expect([venta.status, venta.body.codigo]).toEqual([201, undefined]);
    expect((await x.admin().post(`${V}/tickets/${venta.body.id}/solicitar-anulacion`, { motivo: 'x', devolucion: { montoCentavos: 0 } })).status).toBe(201);
    expect(await mover('10000700')).toEqual(no('VENTA_ANULADA', { numero: '10000700', loTiene: 'Jardines Demo' }));

    expect((await x.e.api('super.norte').post(`${V}/inventario/tags/10000701/estado`, { accion: 'bloquear', motivo: 'robado' })).status).toBe(200);
    expect(await mover('10000701')).toEqual(no('BLOQUEADO', { numero: '10000701', loTiene: null, bloqueo: 'robado' }));
    // Uno que alguien tuvo: se dice quién.
    await x.db.query("UPDATE tags SET estado_admin = 'cancelado' WHERE id = $1", [x.tag('10000004')]);
    expect((await x.e.api('super.norte').post(`${V}/inventario/tags/10000004/estado`, { accion: 'bloquear', motivo: 'perdido' })).status).toBe(200);
    expect(await mover('10000004')).toEqual(no('BLOQUEADO', { numero: '10000004', loTiene: null, loTuvo: 'José Muestra', bloqueo: 'perdido' }));
    // Con otro error en la fila va todo en errores, y no en las dos partes.
    const dos = await x.previa([['X-9', 'Luisa Ficticia', '', NUEVA]], [['10000004', 'X-9', 'mal', 'OK']]);
    expect([dos.tagsQueNoSeMueven, dos.errores.map((e) => e.motivo), dos.conteos.conError]).toEqual([{ total: 0, lista: [] }, ['El pagado hasta debe ser AAAA-MM.', 'Está bloqueado (perdido). Quita el bloqueo en Inventario.'], 1]);
    expect(await x.ficha(x.titular('ana'))).toMatchObject({ nombre: 'Ana Prueba', clave_externa: null });
  });

  it('si el TAG no se mueve, solo no entra su fila: la persona del archivo sí se guarda, y la duda se avisa en ella', async () => {
    await x.db.query("INSERT INTO solicitudes (empresa_id, privada_id, tipo, motivo, solicitada_por, tag_id) SELECT empresa_id, privada_id, 'suspension', 'x', $2, id FROM tags WHERE id = $1", [x.tag('10000003'), x.e.ids.usuarios['caja.norte']]);
    const r = await x.previa([['X-9', 'Luisa Prueba', '', NUEVA]], [['10000003', 'X-9', '2026-12', 'OK']]);
    expect([r.titularesNuevos, r.tagsQueNoSeMueven.total, x.deNombre(r)]).toEqual([1, 1, ['Luisa Prueba entra en su propia ficha, aparte de Ana Prueba. Si es la misma persona, corrige el nombre en su ficha y vuelve a subir el archivo.']]);
    await x.confirmar(r.id);
    const [luisa] = (await x.db.query("SELECT t.nombre, (SELECT count(*)::int FROM tags g WHERE g.titular_id = t.id) AS tags FROM titulares t WHERE clave_externa = 'X-9'")).rows;
    expect([luisa, (await x.quien('10000003')).id]).toEqual([{ nombre: 'Luisa Prueba', tags: 0 }, x.titular('ana')]);
  });

  it('la lista: primero quien se queda sin TAG, luego las dudas y luego el resto; se resalta con más de 10 o más del 2 %', async () => {
    // María tiene dos y le quitan uno; José, su único TAG; Ana, el suyo, pero el archivo le da otro nuevo y quien lo recibe se le parece.
    const r = await x.previa(
      [['L-1', 'Luisa Ficticia', '', NUEVA], ['L-2', 'Luis Prueba', '', NUEVA], ['L-3', 'Rosa Ficticia', '', NUEVA], ['A-1', 'Ana Prueba']],
      [['10000001', 'L-1', '', 'OK'], ['10000003', 'L-2', '2026-12', 'OK'], ['10000004', 'L-3', '2026-12', 'OK'], ['20000900', 'A-1', '2026-12', 'OK']],
    );
    expect(r.errores).toEqual([]);
    expect(r.tagsQueCambianDePersona).toMatchObject({ total: 3, personasSinTag: 1, tagsDelArchivo: 4, resaltar: true });
    expect(r.tagsQueCambianDePersona.lista.map((t) => [t.fila, t.loTiene, t.leQuedan, t.pasaA, t.ficha, t.pagadoAntes, t.pagadoDespues])).toEqual([
      [4, 'José Muestra', 0, 'Rosa Ficticia', 'nueva', '2026-07', '2026-12'], [3, 'Ana Prueba', 1, 'Luis Prueba', 'aparte', '2026-12', '2026-12'], [2, 'María Ejemplo', 1, 'Luisa Ficticia', 'nueva', '2026-11', null],
    ]);
    const n = await x.cuantos();
    await x.confirmar(r.id);
    expect([(await x.quien('20000900')).id, await x.cuantos()]).toEqual([x.titular('ana'), n + 3]); // Ana recibe el nuevo en su ficha de siempre
    // Ahora le quitan a María el que le quedaba.
    const cancela = await x.previa([['L-9', 'Otra Persona', '', NUEVA], ['M-1', 'María Ejemplo']], [['10000002', 'L-9', '', 'OK']]);
    expect(cancela.tagsQueCambianDePersona).toMatchObject({ personasSinTag: 1, lista: [{ leQuedan: 0 }] });

    await x.db.query("INSERT INTO tags (empresa_id, privada_id, numero, titular_id) SELECT empresa_id, privada_id, (30000900 + n)::text, id, true FROM titulares, generate_series(1, 600) AS n WHERE id = $1".replace('titular_id)', 'titular_id, sin_cobro)'), [x.titular('jose')]);
    const muchos = async (mueven: number, total: number) => (await x.previa([['L-1', 'Luisa Ficticia', '', NUEVA]], Array.from({ length: total }, (_, i): Fila => [String(i < mueven ? 30_000_901 + i : 31_000_000 + i), 'L-1', '', 'OK']))).tagsQueCambianDePersona;
    const resaltar = async (mueven: number, total: number) => (await muchos(mueven, total)).resaltar;
    expect([await resaltar(10, 500), await resaltar(10, 499), await resaltar(11, 900), await resaltar(1, 50), await resaltar(1, 49)]).toEqual([false, true, true, false, true]);
    // Acotada: el total va aparte.
    const todos = await muchos(600, 600);
    expect([todos.total, todos.lista.length]).toEqual([600, 500]);
  });

  it('uno cancelado que no se reemplazó sí se mueve, y se avisa que vuelve a servir; el motivo se queda con la asignación anterior', async () => {
    await x.db.query("UPDATE tags SET estado_admin = 'cancelado', motivo_estado = 'perdido' WHERE id = $1", [x.tag('10000003')]);
    const r = await x.previa([['X-9', 'Luisa Ficticia', '', NUEVA]], [['10000003', 'X-9', '2026-12', 'OK']]);
    expect(r.advertencias.filter((a) => a.columna === 'estatus').map((a) => a.motivo)).toEqual(['El TAG 10000003 de Ana Prueba está cancelado (perdido). Al importar, vuelve a servir.']);
    await x.confirmar(r.id);
    expect(await x.quien('10000003')).toMatchObject({ nombre: 'Luisa Ficticia', estado: 'activo' });
    expect((await x.db.query('SELECT motivo_estado FROM tags WHERE id = $1', [x.tag('10000003')])).rows).toEqual([{ motivo_estado: 'perdido' }]);
  });

  it('lo que cambió entre la vista previa y la confirmación no se mueve: trámite, cobro, cancelación o entrega; y a nadie se le cambia nada', async () => {
    const t3 = x.tag('10000003');
    const antes = await x.ficha(x.titular('ana'));
    const probar = async (clave: string, cambio: () => Promise<unknown>) => {
      const r = await x.previa([[clave, `Luisa Ficticia ${clave}`, '', NUEVA]], [['10000003', clave, '2026-10', 'OK']]);
      expect(x.cambian(r)).toBe(1);
      await cambio();
      const c = await x.confirmar(r.id);
      expect([clave, c.tagsQueCambiaronDePersona, c.conteos.conservados]).toEqual([clave, 0, r.conteos.conservados + 1]);
      expect((await x.ficha(x.titular('ana')))).toEqual(antes);
      return c.omitidos;
    };
    const omitido = (motivo: string) => [{ numero: '10000003', motivo }];
    expect(await probar('T-1', () => x.db.query("INSERT INTO solicitudes (empresa_id, privada_id, tipo, motivo, solicitada_por, tag_id) SELECT empresa_id, privada_id, 'suspension', 'x', $2, id FROM tags WHERE id = $1", [t3, x.e.ids.usuarios['caja.norte']])))
      .toEqual(omitido('El TAG 10000003 es de Ana Prueba y tiene una solicitud pendiente: no se mueve hasta que se resuelva.'));
    await x.db.query('DELETE FROM solicitudes');
    expect(await probar('T-2', () => x.db.query("UPDATE tags SET pagado_hasta = '2027-01-01' WHERE id = $1", [t3]))).toEqual(omitido('Cambió después de la vista previa: vuelve a subir el archivo.'));
    expect(await probar('T-3', () => x.db.query("UPDATE tags SET estado_admin = 'cancelado', motivo_estado = 'robado' WHERE id = $1", [t3]))).toEqual(omitido('Se canceló después de la vista previa.'));
    expect((await x.quien('10000003')).id).toBe(x.titular('ana'));
    expect(await probar('T-4', async () => {
      expect((await x.e.api('super.norte').post(`${V}/inventario/tags/10000003/estado`, { accion: 'devolver' })).status).toBe(200);
    })).toEqual(omitido('Cambió después de la vista previa: vuelve a subir el archivo.'));
  });

  it('si algo falla al guardar no queda nada a medias: el TAG sigue con quien lo tenía', async () => {
    const { ImportacionService } = await import('../src/modulos/importacion/importacion.service');
    const { BitacoraService } = await import('../src/modulos/bitacora/bitacora.service');
    expect(ImportacionService).toBeDefined();
    const n = await x.cuantos();
    const r = await x.previa([['X-9', 'Luisa Ficticia', '', NUEVA]], [['10000003', 'X-9', '2026-12', 'OK']]);
    const espia = jest.spyOn(BitacoraService.prototype, 'registrar').mockRejectedValue(new Error('falla simulada'));
    expect((await x.admin().post(`${V}/importaciones/${r.id}/confirmar`)).status).toBe(500);
    espia.mockRestore();
    expect([await x.quien('10000003'), await x.cuantos()]).toMatchObject([{ id: x.titular('ana'), tagId: x.tag('10000003') }, n]);
  });

  it('una vista previa de antes de la 047 con filas de otra persona no se confirma; sin ellas, sí', async () => {
    const vieja = async (id: string, cambio: string) => x.db.query(`UPDATE importaciones SET resultado = ${cambio} WHERE id = $1`, [id]);
    // Así la guardó la versión anterior: Ana reconocida por su TAG y con otro nombre.
    const comoAntes = async () => {
      const r = await x.previa([['X-9', 'Luisa Ficticia', '', NUEVA]], [['10000003', 'X-9', '2026-12', 'OK']]);
      await vieja(r.id, `jsonb_set(jsonb_set(resultado #- '{plan,mueveTags}' #- '{plan,tags,0,mueve}', '{plan,titulares,0,existenteId}', '"${x.titular('ana')}"'), '{resumen,titularesQueCambian,otraPersona}', '1')`);
      return r.id;
    };
    const rechazada = async (id: string) => {
      const c = await x.admin().post(`${V}/importaciones/${id}/confirmar`);
      expect([c.status, c.body.codigo]).toEqual([409, 'VISTA_PREVIA_ANTERIOR']);
      expect((await x.quien('10000003')).nombre).toBe('Ana Prueba');
    };
    await rechazada(await comoAntes());
    // De antes de la 046, que no contaba las filas de otra persona.
    const id = await comoAntes();
    await vieja(id, "resultado #- '{resumen,titularesQueCambian}'");
    await rechazada(id);
    const buena = await x.previa([['A-1', 'Ana Prueba']], [['10000003', 'A-1', '2026-12', 'OK']]);
    await vieja(buena.id, "resultado #- '{plan,mueveTags}' #- '{resumen,titularesQueCambian}'");
    await x.confirmar(buena.id);
    expect((await x.ficha(x.titular('ana'))).clave_externa).toBe('A-1');
  });

  it('por casa: la que pierde un TAG nunca baja su pagado, aunque lo que quede en el archivo esté más atrasado', async () => {
    const tarifa = { mensualResidente: 9000, mensualProveedor: 11500, mensualPersonalEspecial: 0, cicloEscolar: 20000, nuevoTag: 20000, reposicion: 15000, portaTag: 3000, ivaBp: 1600, mensualUnidad: 25000 };
    expect((await x.admin().post(`${V}/tarifas`, tarifa)).status).toBe(201);
    expect((await x.admin().patch(`${V}/configuracion`, { modalidadCobro: 'por_unidad' })).status).toBe(200);
    const casa = async (clave: string) => (await x.db.query("SELECT to_char(pagado_hasta, 'YYYY-MM') AS p FROM unidades WHERE clave = $1 AND privada_id = $2", [clave, x.norte])).rows[0]?.p;
    expect(await casa('UNO-B-204')).toBe('2026-12'); // la de Ana y José, por el TAG de Ana
    const r = await x.previa([['X-9', 'Luisa Ficticia', '', NUEVA], ['J-1', 'José Muestra']], [['10000003', 'X-9', '2026-09', 'OK'], ['10000004', 'J-1', '2026-08', 'OK']]);
    expect([r.errores, x.cambian(r)]).toEqual([[], 1]);
    await x.confirmar(r.id);
    expect([await casa('UNO-B-204'), await casa('UNO-C-301')]).toEqual(['2026-12', '2026-09']);
    expect([await x.quien('10000003'), await x.quien('10000004')]).toMatchObject([{ nombre: 'Luisa Ficticia', pagado: '2026-09' }, { nombre: 'José Muestra', pagado: '2026-12' }]);
    // Sin el resto de la casa en el archivo, tampoco se toca; y quien recibe el TAG en una casa pagada lo tiene pagado.
    const otra = await x.previa([['X-9', 'Luisa Ficticia', '', NUEVA]], [['10000004', 'X-9', '2026-07', 'OK']]);
    await x.confirmar(otra.id);
    expect([await casa('UNO-B-204'), await casa('UNO-C-301')]).toEqual(['2026-12', '2026-09']);
    expect(await x.quien('10000004')).toMatchObject({ nombre: 'Luisa Ficticia', pagado: '2026-09' });
  });

  it('una caja que está cobrando ese TAG termina primero: la importación lo ve cobrado y no lo mueve', async () => {
    const r = await x.previa([['X-9', 'Luisa Ficticia', '', NUEVA]], [['10000003', 'X-9', '2026-12', 'OK']]);
    await x.db.query('BEGIN');
    await x.db.query("UPDATE tags SET pagado_hasta = '2027-01-01' WHERE id = $1", [x.tag('10000003')]);
    const enCurso = Promise.resolve(x.admin().post(`${V}/importaciones/${r.id}/confirmar`));
    await new Promise((listo) => setTimeout(listo, 500));
    await x.db.query('COMMIT');
    const c = await enCurso;
    expect([c.status, c.body.omitidos, c.body.tagsQueCambiaronDePersona]).toEqual([200, [{ numero: '10000003', motivo: 'Cambió después de la vista previa: vuelve a subir el archivo.' }], 0]);
    expect(await x.quien('10000003')).toMatchObject({ id: x.titular('ana'), pagado: '2027-01' });
  });
});
