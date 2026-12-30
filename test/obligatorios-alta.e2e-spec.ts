import { Client } from 'pg';
import { escenarioHttp } from './arnes';

/**
 * Spec 040, parte A (API): lo obligatorio al dar de alta (A4, A7, A8, A10), a quién no se le exige (A9) y el tope de las placas (A1). La
 * importación no cambia (la cubren `importacion*.e2e-spec.ts`).
 */
let serie = 0;
/** SCRUM-84: dentro de la privada un celular lo usa un solo titular activo. */
const cel = () => `87132${String(++serie).padStart(5, '0')}`;

describe('obligatorios del alta y tope de placas (spec 040, parte A)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  const V = '/api/v1';
  beforeAll(async () => {
    e = await escenarioHttp(['super.norte', 'caja.norte']);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
  });
  afterAll(async () => {
    await db.end();
    await e.cerrar();
  });

  type Campo = { campo: string; codigo: string; mensaje: string };
  type Resp = { status: number; body: { id: string; codigo?: string; campos?: Campo[] } };
  const alta = (cuerpo: object): PromiseLike<Resp> => e.api('super.norte').post(`${V}/titulares`, cuerpo);
  const editar = (id: string, cuerpo: object): PromiseLike<Resp> => e.api('super.norte').patch(`${V}/titulares/${id}`, cuerpo);
  const faltan = (r: Resp) => [r.status, (r.body.campos ?? []).map((c) => [c.campo, c.codigo])];
  const crear = async (cuerpo: object): Promise<string> => {
    const r = await alta(cuerpo);
    expect([r.status, r.body.campos]).toEqual([201, undefined]);
    return r.body.id;
  };

  it('A4: ningún tipo se da de alta sin teléfono, tampoco visita programada ni personal especial', async () => {
    for (const tipo of ['visita_programada', 'personal_especial', 'proveedor']) {
      const dato = tipo === 'personal_especial' ? { dependenciaMotivo: 'Bomberos Demo' } : {};
      expect([tipo, faltan(await alta({ tipo, ...dato, nombre: 'Sin Teléfono' }))]).toEqual([tipo, [400, [['celular', 'requerido']]]]);
      expect([tipo, faltan(await alta({ tipo, ...dato, nombre: 'Sin Teléfono', celular: ' ' }))]).toEqual([tipo, [400, [['celular', 'requerido']]]]);
      expect([tipo, (await alta({ tipo, ...dato, nombre: 'Con Teléfono', celular: cel() })).status]).toEqual([tipo, 201]);
    }
  });

  it('A7 y A8: al padre se le piden alumno y nivel (la escuela no); al docente, solo la escuela; sin puesto no hay alta', async () => {
    const escolar = { tipo: 'escolar', nombre: 'Escolar Demo', get celular() { return cel(); } };
    expect(faltan(await alta(escolar))).toEqual([400, [['puesto', 'requerido']]]);
    expect(faltan(await alta({ ...escolar, puesto: 'director' }))).toEqual([400, [['puesto', 'invalido']]]);
    expect(faltan(await alta({ ...escolar, puesto: 'padre de familia' }))).toEqual([400, [['alumno', 'requerido'], ['nivel', 'requerido']]]);
    expect(faltan(await alta({ ...escolar, puesto: 'padre de familia', alumno: 'Alumno Demo', nivel: 'prepa' }))).toEqual([400, [['nivel', 'invalido']]]);
    expect(faltan(await alta({ ...escolar, puesto: 'docente' }))).toEqual([400, [['escuela', 'requerido']]]);
    await crear({ ...escolar, puesto: 'padre de familia', alumno: 'Alumno Demo', nivel: 'primaria' });
    await crear({ ...escolar, puesto: 'docente', escuela: 'Escuela Demo' });
  });

  it('A10: el personal especial necesita su dependencia o motivo; en la visita sigue opcional; al editar no se exige si ya faltaba, pero no se vacía', async () => {
    const especial = { tipo: 'personal_especial', nombre: 'Especial Demo', get celular() { return cel(); } };
    for (const x of [{}, { dependenciaMotivo: ' ' }]) expect(faltan(await alta({ ...especial, ...x }))).toEqual([400, [['dependenciaMotivo', 'requerido']]]);
    const id = await crear({ ...especial, dependenciaMotivo: 'Policía Demo' });
    for (const vacio of ['', null]) expect(faltan(await editar(id, { dependenciaMotivo: vacio }))).toEqual([400, [['dependenciaMotivo', 'requerido']]]);
    expect((await editar(id, { dependenciaMotivo: 'Bomberos Demo' })).status).toBe(200);
    await db.query('UPDATE titulares SET dependencia_motivo = NULL WHERE id = $1', [id]);
    expect((await editar(id, { comentarios: 'ok', dependenciaMotivo: '' })).status).toBe(200);
    const visita = await crear({ tipo: 'visita_programada', nombre: 'Visita Sin Motivo', celular: cel(), dependenciaMotivo: 'Plomería' });
    expect((await editar(visita, { dependenciaMotivo: '' })).status).toBe(200);
  });

  it('el alta dentro del cobro pide lo mismo, en la vista previa y en el ticket', async () => {
    const borrador = { metodo: 'efectivo', alta: { titular: { tipo: 'escolar', nombre: 'Padre Del Ticket', puesto: 'padre de familia' }, tags: [] }, renglones: [], extras: { portaTag: 1 } };
    const esperado = [400, [['celular', 'requerido'], ['alumno', 'requerido'], ['nivel', 'requerido']]];
    expect(faltan(await e.api('caja.norte').post(`${V}/cobro/vista-previa`, borrador))).toEqual(esperado);
    expect(faltan(await e.api('caja.norte').post(`${V}/tickets`, { ...borrador, totalEsperadoCentavos: 1 }).set('Idempotency-Key', 'obl-1'))).toEqual(esperado);
  });

  it('A9: a quien ya estaba no se le exige al editar otra cosa ni al cobrarle; lo que tenía valor no se puede vaciar', async () => {
    const viejo = (await db.query(
      `INSERT INTO titulares (empresa_id, privada_id, tipo, nombre, busqueda, celular)
       SELECT empresa_id, privada_id, 'escolar', 'Padre Importado', 'padre importado', '8710000142' FROM titulares WHERE id = $1 RETURNING id`, [e.ids.titulares.luis],
    )).rows[0].id as string;
    expect((await editar(viejo, { comentarios: 'ok', alumno: '', escuela: null })).status).toBe(200);
    expect((await editar(viejo, { puesto: 'padre de familia' })).status).toBe(200); // cambiar el puesto no pide datos nuevos
    expect((await e.api('caja.norte').post(`${V}/cobro/vista-previa`, { metodo: 'efectivo', titularId: viejo, renglones: [], extras: { portaTag: 1 } })).status).toBe(200);

    const padre = await crear({ tipo: 'escolar', nombre: 'Padre Demo', celular: cel(), puesto: 'padre de familia', alumno: 'Alumno Demo', nivel: 'primaria', escuela: 'Escuela Demo' });
    expect(faltan(await editar(padre, { alumno: '', nivel: null, puesto: ' ' }))).toEqual([400, [['puesto', 'requerido']]]);
    expect(faltan(await editar(padre, { alumno: '', nivel: null }))).toEqual([400, [['alumno', 'requerido'], ['nivel', 'requerido']]]);
    expect((await editar(padre, { escuela: '' })).status).toBe(200); // la escuela del padre ya no es obligatoria
    expect((await editar(padre, { puesto: 'docente', alumno: '', nivel: '' })).status).toBe(200); // de docente no se pide alumno ni nivel
    const visita = await crear({ tipo: 'visita_programada', nombre: 'Visita Demo', celular: cel() });
    expect(faltan(await editar(visita, { celular: '' }))).toEqual([400, [['celular', 'requerido']]]);
    expect((await editar(visita, { nombre: 'Visita Editada' })).status).toBe(200);
  });

  it('A1: placas de máximo 8 letras o números en toda captura; guiones y espacios no cuentan', async () => {
    const larga = 'ABC-123-456';
    const proveedor = { tipo: 'proveedor', nombre: 'Proveedor Placas', get celular() { return cel(); } };
    expect(faltan(await alta({ ...proveedor, vehiculos: [{ placas: 'ABC-123-A' }, { placas: larga }] }))).toEqual([400, [['vehiculos.1.placas', 'invalido']]]);
    const id = await crear({ ...proveedor, vehiculos: [{ placas: 'AB-12-CD-34' }] });
    const enCobro = { metodo: 'efectivo', titularId: id, alta: { tags: [{ numero: '10000951', vehiculoIndice: 0 }], vehiculos: [{ placas: larga }] }, renglones: [{ tagIndiceAlta: 0, esquema: 'mensual', meses: 1 }], extras: { nuevoTag: 1 } };
    expect(faltan(await e.api('caja.norte').post(`${V}/cobro/vista-previa`, enCobro))).toEqual([400, [['vehiculos.0.placas', 'invalido']]]);
    expect(faltan(await e.api('caja.norte').post(`${V}/tickets`, { ...enCobro, totalEsperadoCentavos: 1 }).set('Idempotency-Key', 'obl-2'))).toEqual([400, [['vehiculos.0.placas', 'invalido']]]);
    expect(faltan(await e.api('caja.norte').post(`${V}/titulares/${id}/vehiculos`, { placas: larga }))).toEqual([400, [['vehiculo.0.placas', 'invalido']]]);

    const { rows } = await db.query("INSERT INTO vehiculos (empresa_id, privada_id, titular_id, marca_modelo, placas, placas_norm) SELECT empresa_id, privada_id, id, NULL, 'IMP-123-456', 'imp123456' FROM titulares WHERE id = $1 RETURNING id", [id]);
    const patch = (cuerpo: object) => e.api('super.norte').patch(`${V}/vehiculos/${rows[0].id}`, cuerpo);
    // Las largas que ya estaban (importadas) no estorban si no cambian.
    expect((await patch({ marcaModelo: 'Auto Demo', placas: 'IMP-123-456' })).status).toBe(200);
    expect(faltan(await patch({ placas: 'IMP-123-457' }))).toEqual([400, [['vehiculo.0.placas', 'invalido']]]);
    expect((await patch({ placas: null })).status).toBe(200);
    const completar = (placas: string) => e.api('caja.norte').post(`${V}/vehiculos/${rows[0].id}/completar`, { placas });
    expect(faltan(await completar(larga))).toEqual([400, [['placas', 'invalido']]]);
    expect((await completar('IMP-123-4')).status).toBe(200);
  });
});
