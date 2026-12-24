import { escenarioHttp, textoPdf, conDesde } from './arnes';

/** Teléfono obligatorio y provisional (003: REQ-10 a REQ-16; AC-9, AC-10, AC-13, AC-15 y la parte de API de AC-12). */
describe('teléfono obligatorio y provisional (003, AC-9, AC-10, AC-12, AC-13, AC-15)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  const V = '/api/v1';
  const PROVISIONAL = '0000000000';
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte', 'caja.sur']);
  });
  afterAll(() => e.cerrar());

  const ficha = async (id: string, u = 'caja.norte') => (await e.api(u).get(`${V}/titulares/${id}`)).body;
  const campos = (r: { body: { campos?: { campo: string; codigo: string; mensaje: string }[] } }) => r.body.campos;
  const requerido = [{ campo: 'celular', codigo: 'requerido', mensaje: 'Escriba un teléfono de 10 dígitos' }];

  it('ninguna respuesta de la API contiene 0000000000: ficha, búsqueda, ticket (JSON y PDF) y lista de bitácora', async () => {
    const ana = e.ids.titulares.ana;
    expect(await ficha(ana)).toMatchObject({ celular: null, telefonoProvisional: true });
    expect(await ficha(e.ids.titulares.maria)).toMatchObject({ celular: '8710000001', telefonoProvisional: false });
    expect(await ficha(e.ids.titulares.visita)).toMatchObject({ celular: null, telefonoProvisional: false });

    // Búsqueda: ni por el número ni por su texto; Ana se encuentra por nombre y su resultado no trae el número.
    for (const q of [PROVISIONAL, '0000', '000000']) {
      const r = await e.api('caja.norte').get(`${V}/busqueda?q=${q}`);
      expect(r.status).toBe(200);
      expect(r.body.resultados.map((x: { titularId: string }) => x.titularId)).not.toContain(ana);
    }
    const porNombre = await e.api('caja.norte').get(`${V}/busqueda?q=ana`);
    expect(JSON.stringify(porNombre.body)).toContain('Ana Prueba');
    expect(JSON.stringify(porNombre.body)).not.toContain(PROVISIONAL);

    // Ticket de Ana: el JSON del ticket y el PDF no llevan teléfono.
    const t = await e.api('caja.norte').post(`${V}/tickets`, await conDesde(e.api('caja.norte'), { titularId: ana, metodo: 'efectivo', totalEsperadoCentavos: 9000, renglones: [{ tagId: e.ids.tags['norte:10000003'], esquema: 'mensual', meses: 1 }] })).set('Idempotency-Key', 'tel-1');
    expect(t.status).toBe(201);
    const detalle = await e.api('caja.norte').get(`${V}/tickets/${t.body.id}`);
    expect(JSON.stringify(detalle.body)).not.toContain(PROVISIONAL);
    const pdf = await e.api('caja.norte').get(`${V}/tickets/${t.body.id}/pdf`).buffer(true).parse((res, cb) => {
      const trozos: Buffer[] = [];
      res.on('data', (c: Buffer) => trozos.push(c));
      res.on('end', () => cb(null, Buffer.concat(trozos)));
    });
    expect(pdf.status).toBe(200);
    expect(textoPdf(pdf.body as Buffer)).not.toContain(PROVISIONAL);
    expect(JSON.stringify((await e.api('super.norte').get(`${V}/bitacora?entidad=titular&entidadId=${ana}`)).body)).not.toContain(PROVISIONAL);
  });

  it('AC-9: residente, proveedor y escolar sin teléfono o con 8 dígitos se rechazan junto al campo; visita y personal especial no lo exigen', async () => {
    const unidadId = (await ficha(e.ids.titulares.ana)).unidad.id;
    const alta = (cuerpo: object, u = 'caja.norte') => e.api(u).post(`${V}/titulares`, cuerpo);
    const casos = [
      { tipo: 'residente', nombre: 'Sin Tel Residente', unidadId },
      { tipo: 'proveedor', nombre: 'Sin Tel Proveedor', razonSocial: 'ST SA' },
      { tipo: 'escolar', nombre: 'Sin Tel Escolar', escuela: 'Escuela Demo', alumno: 'Alumno', nivel: 'primaria' },
    ];
    for (const c of casos) {
      const sin = await alta(c);
      expect([c.tipo, sin.status, campos(sin)]).toEqual([c.tipo, 400, requerido]);
      const corto = await alta({ ...c, celular: '87100000' });
      expect([c.tipo, corto.status, campos(corto)]).toEqual([c.tipo, 400, [{ campo: 'celular', codigo: 'invalido', mensaje: 'Escriba un teléfono de 10 dígitos' }]]);
      const vacio = await alta({ ...c, celular: '   ' });
      expect([c.tipo, vacio.status, campos(vacio)]).toEqual([c.tipo, 400, requerido]);
      const ok = await alta({ ...c, celular: '871 000 0010' });
      expect([c.tipo, ok.status, ok.body.celular, ok.body.telefonoProvisional]).toEqual([c.tipo, 201, '8710000010', false]);
    }
    // Visita programada y personal especial: opcional (el personal especial sin cobro lo da de alta un supervisor).
    const visita = await alta({ tipo: 'visita_programada', nombre: 'Visita Sin Tel' });
    expect([visita.status, visita.body.celular, visita.body.telefonoProvisional]).toEqual([201, null, false]);
    const especial = await alta({ tipo: 'personal_especial', nombre: 'Especial Sin Tel' }, 'super.norte');
    expect([especial.status, especial.body.celular]).toEqual([201, null]);
    // Con un teléfono mal escrito se rechaza igual en los opcionales.
    const mal = await alta({ tipo: 'visita_programada', nombre: 'Visita Mal Tel', celular: '12' });
    expect([mal.status, campos(mal)?.[0].campo]).toEqual([400, 'celular']);
  });

  it('AC-9 en el alta cobrable: POST /tickets con un titular nuevo exige el teléfono y la vista previa lo avisa', async () => {
    const borrador = {
      metodo: 'efectivo',
      alta: { titular: { tipo: 'proveedor', nombre: 'Proveedor Del Ticket', razonSocial: 'PT SA' }, tags: [{ numero: '10000060' }] },
      renglones: [{ tagIndiceAlta: 0, esquema: 'mensual', meses: 1 }], extras: { nuevoTag: 1 },
    };
    const previa = await e.api('caja.norte').post(`${V}/cobro/vista-previa`, borrador);
    expect([previa.status, campos(previa)]).toEqual([400, requerido]);
    const crear = await e.api('caja.norte').post(`${V}/tickets`, await conDesde(e.api('caja.norte'), { ...borrador, totalEsperadoCentavos: 1 })).set('Idempotency-Key', 'tel-2');
    expect([crear.status, campos(crear)]).toEqual([400, requerido]);
    const prov = await e.api('caja.norte').post(`${V}/cobro/vista-previa`, { ...borrador, alta: { ...borrador.alta, titular: { ...borrador.alta.titular, celular: PROVISIONAL } } });
    expect([prov.status, campos(prov)]).toEqual([400, [{ campo: 'celular', codigo: 'provisional', mensaje: 'Escriba el teléfono real del titular' }]]);
  });

  it('AC-10: nadie captura 0000000000, ni en el alta, ni al editar, ni al completar', async () => {
    const unidadId = (await ficha(e.ids.titulares.ana)).unidad.id;
    const provisional = [{ campo: 'celular', codigo: 'provisional', mensaje: 'Escriba el teléfono real del titular' }];
    const alta = await e.api('caja.norte').post(`${V}/titulares`, { tipo: 'residente', nombre: 'Provisional Capturado', unidadId, celular: PROVISIONAL });
    expect([alta.status, campos(alta)]).toEqual([400, provisional]);
    const visita = await e.api('caja.norte').post(`${V}/titulares`, { tipo: 'visita_programada', nombre: 'Visita Provisional', celular: PROVISIONAL });
    expect([visita.status, campos(visita)]).toEqual([400, provisional]);
    const edicion = await e.api('super.norte').patch(`${V}/titulares/${e.ids.titulares.maria}`, { celular: PROVISIONAL });
    expect([edicion.status, campos(edicion)]).toEqual([400, provisional]);
    const completar = await e.api('caja.norte').post(`${V}/titulares/${e.ids.titulares.jose}/completar`, { celular: PROVISIONAL });
    expect([completar.status, campos(completar)]).toEqual([400, provisional]);
    // Nada se escribió.
    expect(await ficha(e.ids.titulares.jose)).toMatchObject({ celular: null, telefonoProvisional: true });
    expect(await ficha(e.ids.titulares.maria)).toMatchObject({ celular: '8710000001' });
  });

  it('AC-13 y REQ-14: con teléfono provisional no se guarda ninguna edición hasta capturar un teléfono real', async () => {
    const jose = e.ids.titulares.jose;
    const editar = (cuerpo: object) => e.api('super.norte').patch(`${V}/titulares/${jose}`, cuerpo);
    const sin = await editar({ nombre: 'José Muestra Editado' });
    expect([sin.status, campos(sin)]).toEqual([400, requerido]);
    const vacio = await editar({ nombre: 'José Muestra Editado', celular: '' });
    expect([vacio.status, campos(vacio)]).toEqual([400, requerido]);
    expect((await ficha(jose)).nombre).toBe('José Muestra');
    const ok = await editar({ nombre: 'José Muestra Editado', celular: '8710000004' });
    expect([ok.status, ok.body.nombre, ok.body.celular, ok.body.telefonoProvisional]).toEqual([200, 'José Muestra Editado', '8710000004', false]);
    // Con teléfono real se puede editar otro campo sin mandarlo, pero no dejarlo vacío (en tipos que lo exigen).
    expect((await e.api('super.norte').patch(`${V}/titulares/${jose}`, { comentarios: 'ok' })).status).toBe(200);
    const borrar = await editar({ celular: null });
    expect([borrar.status, campos(borrar)]).toEqual([400, requerido]);
    // La visita (sin teléfono, opcional) se edita sin pedirlo, y puede vaciarse.
    expect((await e.api('super.norte').patch(`${V}/titulares/${e.ids.titulares.visita}`, { nombre: 'Visita Demo' })).status).toBe(200);
    expect((await e.api('super.norte').patch(`${V}/titulares/${e.ids.titulares.visita}`, { celular: '' })).body.celular).toBeNull();
    // La bitácora de la edición no guarda el provisional como "antes".
    const log = (await e.api('super.norte').get(`${V}/bitacora?entidad=titular&entidadId=${jose}`)).body.items;
    const conTelefono = log.find((x: { accion: string; despues: { celular?: string } }) => x.accion === 'editar' && x.despues.celular === '8710000004');
    expect(conTelefono).toMatchObject({ antes: { nombre: 'José Muestra', celular: null }, despues: { nombre: 'José Muestra Editado', celular: '8710000004' } });
  });

  it('AC-12 (API): el cajero completa el teléfono provisional de Ana con 8710000002; después ya está capturado', async () => {
    const ana = e.ids.titulares.ana;
    const ok = await e.api('caja.norte').post(`${V}/titulares/${ana}/completar`, { celular: '8710000002' });
    expect([ok.status, ok.body.celular, ok.body.telefonoProvisional]).toEqual([200, '8710000002', false]);
    const ya = await e.api('caja.norte').post(`${V}/titulares/${ana}/completar`, { celular: '8710000099' });
    expect([ya.status, ya.body.codigo]).toEqual([409, 'DATO_YA_CAPTURADO']);
    const log = (await e.api('super.norte').get(`${V}/bitacora?entidad=titular&entidadId=${ana}`)).body.items;
    expect(log.find((x: { accion: string }) => x.accion === 'completar')).toMatchObject({ antes: { celular: null }, despues: { celular: '8710000002' } });
    // Ya con teléfono, se encuentra por él.
    const r = await e.api('caja.norte').get(`${V}/busqueda?q=8710000002`);
    expect(JSON.stringify(r.body)).toContain('Ana Prueba');
  });
});

describe('titulares sin teléfono (003/REQ-16, AC-15)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  const V = '/api/v1';
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte', 'caja.sur']);
  });
  afterAll(() => e.cerrar());

  it('super.norte ve a Ana y José ordenados por tipo, unidad y nombre; caja.norte no entra; Demo Sur no ve los de Demo Norte', async () => {
    const r = await e.api('super.norte').get(`${V}/titulares/sin-telefono`);
    expect(r.status).toBe(200);
    expect(r.body).toEqual([
      { id: e.ids.titulares.ana, nombre: 'Ana Prueba', tipo: 'residente', unidad: { id: expect.any(String), clave: 'UNO-B-204' } },
      { id: e.ids.titulares.jose, nombre: 'José Muestra', tipo: 'residente', unidad: { id: expect.any(String), clave: 'UNO-B-204' } },
    ]);
    expect(JSON.stringify(r.body)).not.toContain('0000000000');
    expect((await e.api('admin.demo').get(`${V}/titulares/sin-telefono`)).body).toHaveLength(2);
    const caja = await e.api('caja.norte').get(`${V}/titulares/sin-telefono`);
    expect([caja.status, caja.body.codigo]).toEqual([403, 'SIN_PERMISO']);
    expect((await e.api('caja.sur').get(`${V}/titulares/sin-telefono`)).status).toBe(403);
  });

  it('al completar el teléfono, el titular sale de la lista; un titular dado de baja no aparece', async () => {
    await e.api('caja.norte').post(`${V}/titulares/${e.ids.titulares.ana}/completar`, { celular: '8710000002' });
    expect((await e.api('super.norte').get(`${V}/titulares/sin-telefono`)).body.map((t: { nombre: string }) => t.nombre)).toEqual(['José Muestra']);
    await e.api('super.norte').post(`${V}/titulares/${e.ids.titulares.jose}/baja`, { motivo: 'prueba' });
    expect((await e.api('super.norte').get(`${V}/titulares/sin-telefono`)).body).toEqual([]);
  });
});
