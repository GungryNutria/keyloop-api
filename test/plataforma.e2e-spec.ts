import { INestApplication } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { conContexto } from '../src/db/contexto';
import { Bitacora, Calle, CicloEscolar, Descuento, Empresa, Privada, SerieFolio, Tag, Tarifa, Titular, Usuario } from '../src/db/entidades';
import { appHttp, baseAislada, crearDs, entrar, idsF1 } from './arnes';

describe('plataforma del operador (AC-2, AC-80, AC-115)', () => {
  let base: Awaited<ReturnType<typeof baseAislada>>;
  let app: INestApplication;
  let ds: DataSource;
  const ids = idsF1();
  const { accesosDemo, otraEmpresaDemo } = ids.empresas;
  const { norte, sur, poniente } = ids.privadas;
  const PASS = 'demo-f1-no-real';

  beforeAll(async () => {
    base = await baseAislada();
    app = await appHttp(base.urlApp);
    ds = crearDs(base.urlApp, 2);
    await ds.initialize();
  });
  afterAll(async () => {
    await ds.destroy();
    await app.close();
    await base.destruir();
  });

  const admin = { empresaId: accesosDemo, privadas: [norte, sur], rol: 'administrador' } as const;

  it('AC-2: el operador da de alta una empresa con su administrador; este entra y no ve nada de las demás', async () => {
    const op = await entrar(app, 'operador');
    const antes = await conContexto(ds, admin, (m) => Promise.all([m.count(Usuario), m.count(Tag), m.count(Titular)]));
    const r = await op.api.post('/api/v1/plataforma/empresas', { nombre: 'Accesos Oriente Demo', admin: { usuario: 'admin.oriente', nombre: 'Admin Oriente', contrasenaInicial: PASS } });
    expect([r.status, typeof r.body.id]).toEqual([201, 'string']);
    expect((await op.api.get('/api/v1/plataforma/empresas')).body.map((e: { nombre: string }) => e.nombre)).toEqual(['Accesos Demo', 'Accesos Oriente Demo', 'Otra Empresa Demo']);

    const nuevo = await entrar(app, 'admin.oriente');
    expect(nuevo.res.body).toMatchObject({ empresa: { nombre: 'Accesos Oriente Demo' }, privadas: [], privadaActiva: null });
    expect((await nuevo.api.get('/api/v1/usuarios')).body).toHaveLength(1);
    expect((await nuevo.api.get('/api/v1/privadas')).body).toEqual([]);
    // los conteos de las demás empresas no cambian
    expect(await conContexto(ds, admin, (m) => Promise.all([m.count(Usuario), m.count(Tag), m.count(Titular)]))).toEqual(antes);
    // administrador repetido
    const dup = await op.api.post('/api/v1/plataforma/empresas', { nombre: 'Otra', admin: { usuario: 'admin.demo', nombre: 'X', contrasenaInicial: PASS } });
    expect([dup.status, dup.body.codigo]).toEqual([409, 'USUARIO_DUPLICADO']);
    expect((await op.api.post('/api/v1/plataforma/empresas', { nombre: 'Corta', admin: { usuario: 'admin.corta', nombre: 'X', contrasenaInicial: 'corta' } })).status).toBe(400);
  });

  it('AC-115: Demo Centro copia la configuración de Demo Norte, sin datos y con su propio folio', async () => {
    const op = await entrar(app, 'operador');
    const r = await op.api.post(`/api/v1/plataforma/empresas/${accesosDemo}/privadas`, {
      nombre: 'Demo Centro', organizacionCarga: 'CENTRO', zonaHoraria: 'America/Monterrey', folioInicial: 500, modalidadCobro: 'por_tag', copiarConfiguracionDe: norte,
    });
    expect(r.status).toBe(201);
    const centro: string = r.body.id;

    const copia = await conContexto(ds, { ...admin, privadas: [norte, sur, centro] }, async (m) => {
      const t = async (privadaId: string) => (await m.findOneByOrFail(Tarifa, { privadaId })) as Tarifa;
      const sinAudit = ({ id, privadaId, creadoEn, actualizadoEn, creadoPor, actualizadoPor, ...resto }: Tarifa) => resto; // eslint-disable-line @typescript-eslint/no-unused-vars
      return {
        tarifaIgual: sinAudit(await t(centro)),
        tarifaNorte: sinAudit(await t(norte)),
        ciclos: await m.countBy(CicloEscolar, { privadaId: centro }),
        descuentos: await m.countBy(Descuento, { privadaId: centro }),
        privada: await m.findOneByOrFail(Privada, { id: centro }),
        norte: await m.findOneByOrFail(Privada, { id: norte }),
        vacias: [await m.countBy(Titular, { privadaId: centro }), await m.countBy(Calle, { privadaId: centro }), await m.countBy(Tag, { privadaId: centro })],
        folios: [(await m.findOneByOrFail(SerieFolio, { privadaId: centro })).siguiente, (await m.findOneByOrFail(SerieFolio, { privadaId: norte })).siguiente],
      };
    });
    expect(copia.tarifaIgual).toEqual(copia.tarifaNorte);
    expect([copia.ciclos, copia.descuentos]).toEqual([2, 2]);
    expect(copia.privada).toMatchObject({
      metodosPagoActivos: copia.norte.metodosPagoActivos, metodoPagoOmision: copia.norte.metodoPagoOmision, mesesGracia: copia.norte.mesesGracia, diasAviso: copia.norte.diasAviso, organizacionCarga: 'CENTRO',
    });
    expect(copia.vacias).toEqual([0, 0, 0]);
    expect(copia.folios).toEqual([500, 40249]);

    // el administrador de la empresa ve la privada nueva y cambiar su precio no toca el de Demo Norte
    const adm = await entrar(app, 'admin.demo');
    expect((await adm.api.get('/api/v1/privadas')).body.map((p: { nombre: string }) => p.nombre)).toEqual(['Demo Centro', 'Demo Norte', 'Demo Sur']);
    const precios = await conContexto(ds, { ...admin, privadas: [norte, sur, centro] }, async (m) => {
      await m.update(Tarifa, { privadaId: centro }, { mensualResidente: 9500 });
      return [(await m.findOneByOrFail(Tarifa, { privadaId: centro })).mensualResidente, (await m.findOneByOrFail(Tarifa, { privadaId: norte })).mensualResidente];
    });
    expect(precios).toEqual([9500, 9000]);

    // copiar desde otra empresa: misma respuesta que una privada inexistente
    const url = `/api/v1/plataforma/empresas/${accesosDemo}/privadas`;
    const cuerpo = (copiarConfiguracionDe: string) => ({ nombre: 'Z', organizacionCarga: 'Z', zonaHoraria: 'America/Monterrey', folioInicial: 1, modalidadCobro: 'por_tag', copiarConfiguracionDe });
    const inexistente = await op.api.post(url, cuerpo('00000000-0000-4000-8000-000000000001'));
    const ajena = await op.api.post(url, cuerpo(poniente));
    expect([ajena.status, ajena.body]).toEqual([404, inexistente.body]);
    expect((await op.api.post(`/api/v1/plataforma/empresas/00000000-0000-4000-8000-000000000001/privadas`, cuerpo(norte))).status).toBe(404);
    expect((await op.api.post(url, { ...cuerpo(norte), zonaHoraria: 'Marte/Olimpo' })).status).toBe(400);
    expect((await op.api.post(url, { ...cuerpo(norte), modalidadCobro: 'por_unidad' })).status).toBe(400);
    // sin copia: la privada nace sin precios
    const vacia = await op.api.post(url, { ...cuerpo(norte), copiarConfiguracionDe: undefined });
    expect(vacia.status).toBe(201);
    expect(otraEmpresaDemo).toBeDefined();
  });

  it('AC-80: el operador no ve ni escribe operación, pero deja bitácora de sus altas', async () => {
    const op = { empresaId: null, privadas: [], rol: 'operador' } as const;
    const vistos = await conContexto(ds, op, async (m) => ({ titulares: await m.count(Titular), tags: await m.count(Tag), bitacora: await m.find(Bitacora, { order: { id: 'ASC' } }) }));
    expect([vistos.titulares, vistos.tags]).toEqual([0, 0]);
    expect(vistos.bitacora.map((b) => [b.entidad, b.accion])).toEqual([['empresa', 'crear'], ['privada', 'crear'], ['privada', 'crear']]);
    const empresas = await conContexto(ds, op, (m) => m.count(Empresa));
    expect(empresas).toBe(3);
  });
});
