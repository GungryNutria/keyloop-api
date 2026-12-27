import { Client } from 'pg';
import { escenarioHttp } from './arnes';

describe('completar un dato opcional vacío (AC-123, REQ-129)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  const V = '/api/v1';
  beforeAll(async () => {
    e = await escenarioHttp(['super.norte', 'caja.norte', 'caja.sur']);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
  });
  afterAll(async () => {
    await db.end();
    await e.cerrar();
  });

  /** Un residente "migrado": el alta ya exige teléfono (003/REQ-10), así que se da de alta con uno y se deja con el provisional. */
  const sinTelefono = async (cuerpo: object) => {
    const t = (await e.api('caja.norte').post(`${V}/titulares`, { tipo: 'residente', celular: '8710000098', ...cuerpo })).body;
    await db.query("UPDATE titulares SET celular = '0000000000', busqueda = lower(nombre) WHERE id = $1", [t.id]);
    return (await e.api('caja.norte').get(`${V}/titulares/${t.id}`)).body;
  };

  it('AC-123: el cajero completa lo vacío con la validación del alta, no cambia lo capturado y la bitácora registra cada dato', async () => {
    const caja = e.api('caja.norte');
    const unidadId = (await caja.get(`${V}/titulares/${e.ids.titulares.ana}`)).body.unidad.id;
    const rosa = await sinTelefono({ nombre: 'Rosa Pendiente', unidadId });
    const completar = (usuario: string, cuerpo: object, id = rosa.id) => e.api(usuario).post(`${V}/titulares/${id}/completar`, cuerpo);

    // La validación del alta: un celular de 9 dígitos se rechaza junto al campo, y no se escribe nada
    const mal = await completar('caja.norte', { celular: '871000006', tenencia: 'inquilino' });
    expect([mal.status, mal.body.campos.map((c: { campo: string }) => c.campo)]).toEqual([400, ['celular']]);
    expect((await caja.get(`${V}/titulares/${rosa.id}`)).body).toMatchObject({ celular: null, tenencia: null });
    expect((await completar('caja.norte', { tenencia: 'okupa' })).body.campos[0].campo).toBe('tenencia');
    expect((await completar('caja.norte', { celular: '' })).body.campos[0].campo).toBe('celular');
    expect((await completar('caja.norte', {})).body.campos[0].campo).toBe('cuerpo');
    expect((await completar('caja.norte', { razonSocial: 'No aplica SA' })).body.campos[0].campo).toBe('razonSocial'); // es residente
    expect((await completar('caja.norte', { nombre: 'Otro' })).status).toBe(400); // solo los datos opcionales

    // Completa lo vacío
    const ok = await completar('caja.norte', { celular: '871 000 0060', tenencia: 'inquilino', correo: ' Rosa@Demo.Test ' });
    expect([ok.status, ok.body.celular, ok.body.tenencia, ok.body.correo]).toEqual([200, '8710000060', 'inquilino', 'rosa@demo.test']);

    // Cambiar lo ya capturado es de un supervisor: 409 y no se escribe nada (todo o nada)
    const ya = await completar('caja.norte', { celular: '8710000099', correo: 'otro@demo.test' });
    expect([ya.status, ya.body.codigo, ya.body.detalles.campos]).toEqual([409, 'DATO_YA_CAPTURADO', ['celular', 'correo']]);
    expect(ya.body.mensaje).toContain('supervisor');
    expect((await caja.get(`${V}/titulares/${rosa.id}`)).body).toMatchObject({ celular: '8710000060', correo: 'rosa@demo.test' });
    expect((await e.api('super.norte').patch(`${V}/titulares/${rosa.id}`, { celular: '8710000099' })).body.celular).toBe('8710000099');

    // Vehículo: sin placas se completan; con placas no se cambian
    const conVehiculo = await caja.post(`${V}/titulares/${rosa.id}/vehiculos`, { marcaModelo: 'Auto Demo' });
    const vehiculo = conVehiculo.body.vehiculos[0];
    expect(vehiculo).toMatchObject({ marcaModelo: 'Auto Demo', placas: null });
    const completarVeh = (usuario: string, cuerpo: object) => e.api(usuario).post(`${V}/vehiculos/${vehiculo.id}/completar`, cuerpo);
    expect((await completarVeh('caja.norte', { placas: '' })).body.campos[0].campo).toBe('placas');
    expect((await completarVeh('caja.norte', { marcaModelo: 'Otro' })).body.detalles.campos).toEqual(['marcaModelo']);
    const conPlacas = await completarVeh('caja.norte', { placas: 'QWE-123-A' });
    expect([conPlacas.status, conPlacas.body.vehiculos[0].placas]).toEqual([200, 'QWE-123-A']);
    const cambio = await completarVeh('caja.norte', { placas: 'ZZZ-000-Z' });
    expect([cambio.status, cambio.body.codigo, cambio.body.detalles.campos]).toEqual([409, 'DATO_YA_CAPTURADO', ['placas']]);
    expect((await e.api('caja.sur').post(`${V}/vehiculos/${vehiculo.id}/completar`, { marcaModelo: 'x' })).status).toBe(404); // otra privada

    // La bitácora registra cada dato completado, con quién
    const log = (await e.api('super.norte').get(`${V}/bitacora?entidad=titular&entidadId=${rosa.id}`)).body.items;
    expect(log.find((x: { accion: string }) => x.accion === 'completar')).toMatchObject({ usuarioId: e.ids.usuarios['caja.norte'], antes: { celular: null, tenencia: null, correo: null }, despues: { celular: '8710000060', tenencia: 'inquilino', correo: 'rosa@demo.test' } });
    const logVeh = (await e.api('super.norte').get(`${V}/bitacora?entidad=vehiculo&entidadId=${vehiculo.id}`)).body.items;
    expect(logVeh.find((x: { accion: string }) => x.accion === 'completar')).toMatchObject({ usuarioId: e.ids.usuarios['caja.norte'], antes: { placas: null }, despues: { placas: 'QWE-123-A' } });
  });
  it('dos peticiones a la vez sobre el mismo dato: una completa y la otra recibe 409; nada se pisa', async () => {
    const caja = e.api('caja.norte');
    const unidadId = (await caja.get(`${V}/titulares/${e.ids.titulares.ana}`)).body.unidad.id;
    const t = await sinTelefono({ nombre: 'Concurrente Uno', unidadId });
    const [a, b] = await Promise.all([
      e.api('caja.norte').post(`${V}/titulares/${t.id}/completar`, { celular: '8710000071' }),
      e.api('super.norte').post(`${V}/titulares/${t.id}/completar`, { celular: '8710000072' }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const ganador = a.status === 200 ? '8710000071' : '8710000072';
    expect((await caja.get(`${V}/titulares/${t.id}`)).body.celular).toBe(ganador);
    const log = (await e.api('super.norte').get(`${V}/bitacora?entidad=titular&entidadId=${t.id}`)).body.items.filter((x: { accion: string }) => x.accion === 'completar');
    expect(log).toHaveLength(1);
    expect(log[0].antes).toEqual({ celular: null });
    // la búsqueda ve el celular completado
    expect((await caja.get(`${V}/busqueda?q=${ganador}`)).body.resultados.some((r: { titularId?: string; id: string }) => (r.titularId ?? r.id) === t.id)).toBe(true);
  });

  it('en un vehículo, completar la marca y las placas a la vez no se pisan: solo se escribe lo enviado', async () => {
    const caja = e.api('caja.norte');
    const unidadId = (await caja.get(`${V}/titulares/${e.ids.titulares.ana}`)).body.unidad.id;
    const t = await sinTelefono({ nombre: 'Concurrente Dos', unidadId, vehiculos: [{ marcaModelo: 'Auto Demo' }] });
    const v = t.vehiculos[0];
    const [placas, marca, placasOtra] = await Promise.all([
      e.api('caja.norte').post(`${V}/vehiculos/${v.id}/completar`, { placas: 'CON-111-A' }),
      e.api('super.norte').post(`${V}/vehiculos/${v.id}/completar`, { marcaModelo: 'Otra Marca' }),
      e.api('caja.norte').post(`${V}/vehiculos/${v.id}/completar`, { placas: 'CON-222-B' }),
    ]);
    expect(marca.status).toBe(409); // la marca ya estaba capturada
    expect([placas.status, placasOtra.status].sort()).toEqual([200, 409]);
    const final = (await caja.get(`${V}/titulares/${t.id}`)).body.vehiculos[0];
    expect(final).toMatchObject({ marcaModelo: 'Auto Demo', placas: placas.status === 200 ? 'CON-111-A' : 'CON-222-B' });
  });

  it('spec 040 (A10): a un personal especial ya cargado sin dependencia se le completa; no aplica a otros tipos ni cambia lo capturado', async () => {
    // Como llega de la importación: sin dependencia ni teléfono.
    const id = (await db.query(
      `INSERT INTO titulares (empresa_id, privada_id, tipo, nombre, busqueda)
       SELECT empresa_id, privada_id, 'personal_especial', 'Especial Importado', 'especial importado' FROM titulares WHERE id = $1 RETURNING id`, [e.ids.titulares.ana],
    )).rows[0].id as string;
    const completar = (cuerpo: object, titular = id) => e.api('caja.norte').post(`${V}/titulares/${titular}/completar`, cuerpo);
    const campo = (r: { status: number; body: { campos?: { campo: string }[] } }) => [r.status, r.body.campos?.[0].campo];
    expect(campo(await completar({ dependenciaMotivo: ' ' }))).toEqual([400, 'dependenciaMotivo']);
    expect(campo(await completar({ dependenciaMotivo: 'x'.repeat(201) }))).toEqual([400, 'dependenciaMotivo']);
    expect(campo(await completar({ dependenciaMotivo: 'Bomberos Demo' }, e.ids.titulares.ana))).toEqual([400, 'dependenciaMotivo']); // es residente
    const ok = await completar({ dependenciaMotivo: ' Bomberos Demo ' });
    expect([ok.status, ok.body.dependenciaMotivo]).toEqual([200, 'Bomberos Demo']);
    const ya = await completar({ dependenciaMotivo: 'Policía Demo' });
    expect([ya.status, ya.body.codigo, ya.body.detalles.campos]).toEqual([409, 'DATO_YA_CAPTURADO', ['dependenciaMotivo']]);
    const [mov] = (await e.api('super.norte').get(`${V}/titulares/${id}/historial`)).body.items;
    expect(mov).toMatchObject({ accion: 'completar', frase: 'Dato completado: dependencia', antes: { dependenciaMotivo: null }, despues: { dependenciaMotivo: 'Bomberos Demo' } });
  });

  it('un titular dado de baja no se completa: 409 TITULAR_EN_BAJA (también sus vehículos)', async () => {
    const caja = e.api('caja.norte');
    const unidadId = (await caja.get(`${V}/titulares/${e.ids.titulares.ana}`)).body.unidad.id;
    const t = await sinTelefono({ nombre: 'Baja Demo', unidadId, vehiculos: [{ marcaModelo: 'Auto Demo' }] });
    await e.api('super.norte').post(`${V}/titulares/${t.id}/baja`, { motivo: 'Se mudó' });
    const r = await caja.post(`${V}/titulares/${t.id}/completar`, { celular: '8710000073' });
    expect([r.status, r.body.codigo]).toEqual([409, 'TITULAR_EN_BAJA']);
    const rv = await caja.post(`${V}/vehiculos/${t.vehiculos[0].id}/completar`, { placas: 'BAJ-111-A' });
    expect([rv.status, rv.body.codigo]).toEqual([409, 'TITULAR_EN_BAJA']);
  });
});
