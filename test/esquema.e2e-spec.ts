import { DataSource, EntityManager } from 'typeorm';
import { Privada, Tag, Titular } from '../src/db/entidades';
import { dsApp, idsF1, probar } from './arnes';

describe('esquema: llaves compuestas, CHECKs y funciones', () => {
  let ds: DataSource;
  const ids = idsF1();
  const { innovaccess } = ids.empresas;
  const { norte, sur } = ids.privadas;
  const admin = { empresaId: innovaccess, privadas: [norte, sur], rol: 'administrador' } as const;
  const enNorte = (fn: (m: EntityManager) => Promise<unknown>) => probar(ds, admin, fn);

  beforeAll(async () => {
    ds = dsApp();
    await ds.initialize();
  });
  afterAll(() => ds.destroy());

  it('F1 quedó sembrado completo en Demo Norte', async () => {
    const [titulares, tags, sinCobro] = await probar(ds, admin, async (m) => [
      await m.countBy(Titular, { privadaId: norte }),
      await m.countBy(Tag, { privadaId: norte }),
      await m.countBy(Tag, { privadaId: norte, sinCobro: true }),
    ]);
    expect([titulares, tags, sinCobro]).toEqual([7, 8, 2]);
    const [{ rev }] = await enNorte((m) => m.query("SELECT numero_rev AS rev FROM tags WHERE numero = '10000001' AND privada_id = $1", [norte])) as { rev: string }[];
    expect(rev).toBe('10000001'.split('').reverse().join(''));
  });

  it('una llave compuesta impide apuntar a otra privada de la misma empresa', async () => {
    const tagSur = ids.tags['sur:10000001'];
    await expect(enNorte((m) => m.query('UPDATE tags SET repone_a_tag_id = $1 WHERE id = $2', [tagSur, ids.tags['norte:10000001']]))).rejects.toThrow(/foreign key/);
  });

  it('un TAG de 8 dígitos y único por privada, pero repetible entre privadas', async () => {
    const nuevo = (privadaId: string, numero: string) => (m: EntityManager) =>
      m.insert(Tag, { empresaId: innovaccess, privadaId, numero, titularId: privadaId === norte ? ids.titulares.ana : ids.titulares.sur } as Tag);
    await expect(enNorte(nuevo(norte, '10000001'))).rejects.toThrow(/tags_numero_uq/);
    await expect(enNorte(nuevo(norte, '1234'))).rejects.toThrow(/tags_numero_ck/);
    await expect(enNorte(nuevo(sur, '10000099'))).resolves.toBeDefined();
  });

  it('AC-118 (base): métodos de pago sin activos o con una omisión desactivada se rechazan', async () => {
    const cambia = (activos: string[], omision: string) => (m: EntityManager) =>
      m.update(Privada, { id: norte }, { metodosPagoActivos: activos, metodoPagoOmision: omision });
    await expect(enNorte(cambia([], 'efectivo'))).rejects.toThrow(/privadas_metodos_pago_ck/);
    await expect(enNorte(cambia(['efectivo', 'tarjeta'], 'transferencia'))).rejects.toThrow(/privadas_metodos_pago_ck/);
    await expect(enNorte(cambia(['cheque'], 'cheque'))).rejects.toThrow(/privadas_metodos_pago_ck/);
    await expect(enNorte(cambia(['transferencia'], 'transferencia'))).resolves.toBeDefined();
  });

  it('REQ-96: el tope de vigencia escolar es de 12 meses por omisión y debe estar entre 1 y 24', async () => {
    const tope = (n: number) => (m: EntityManager) => m.update(Privada, { id: norte }, { topeVigenciaEscolarMeses: n });
    expect((await enNorte((m) => m.findOneByOrFail(Privada, { id: norte }))) as Privada).toMatchObject({ topeVigenciaEscolarMeses: 12 });
    await expect(enNorte(tope(0))).rejects.toThrow(/privadas_tope_vigencia_ck/);
    await expect(enNorte(tope(25))).rejects.toThrow(/privadas_tope_vigencia_ck/);
    await expect(enNorte(tope(24))).resolves.toBeDefined();
  });

  it('un residente necesita unidad y tenencia', async () => {
    await expect(
      enNorte((m) => m.insert(Titular, { empresaId: innovaccess, privadaId: norte, tipo: 'residente', nombre: 'Sin unidad', busqueda: 'x' })),
    ).rejects.toThrow(/titulares_residente_ck/);
  });

  it('dos ciclos escolares de una privada no se traslapan (AC-85)', async () => {
    await expect(
      enNorte((m) => m.query("INSERT INTO ciclos_escolares (empresa_id, privada_id, nombre, inicio, fin) VALUES ($1, $2, 'traslapa', '2027-01-01', '2027-12-31')", [innovaccess, norte])),
    ).rejects.toThrow(/ciclos_traslape_ex/);
    await expect(
      enNorte((m) => m.query("INSERT INTO ciclos_escolares (empresa_id, privada_id, nombre, inicio, fin) VALUES ($1, $2, 'sin traslape', '2028-08-01', '2029-07-31')", [innovaccess, norte])),
    ).resolves.toBeDefined();
  });

  it('un ticket con total cero no existe y el folio es único por privada', async () => {
    const ticket = (total: number, folio: number) => (m: EntityManager) =>
      m.query(
        `INSERT INTO tickets (empresa_id, privada_id, folio, titular_id, cajero_id, tarifa_id, metodo, subtotal_centavos, extras_centavos, base_iva_centavos, iva_centavos, total_centavos, idempotency_key)
         SELECT $1, $2, $3, $4, $5, t.id, 'efectivo', $6, 0, $6, 0, $6, gen_random_uuid()::text FROM tarifas t WHERE t.privada_id = $2`,
        [innovaccess, norte, folio, ids.titulares.ana, ids.usuarios['caja.norte'], total],
      );
    await expect(enNorte(ticket(0, 40249))).rejects.toThrow(/tickets_total_positivo_ck/);
    await expect(enNorte(async (m) => { await ticket(9000, 40249)(m); await ticket(9000, 40249)(m); })).rejects.toThrow(/tickets_folio_uq/);
  });

  it('principio 2 (spec 035): quien solicita o cobró no autoriza la solicitud, salvo el administrador; lo exige la base, no solo la API', async () => {
    const solicitud = (resueltaPor: string, registro: string | null) => (m: EntityManager) =>
      m.query(
        `INSERT INTO solicitudes (empresa_id, privada_id, tipo, estado, motivo, solicitada_por, registro_dinero_por, resuelta_por, resuelta_en)
         VALUES ($1, $2, 'anulacion', 'aprobada', 'prueba', $3, $4, $5, now())`,
        [innovaccess, norte, ids.usuarios['caja.norte'], registro, resueltaPor],
      );
    // Antes de la 035 lo impedía el CHECK `solicitudes_dos_personas_ck` (también al administrador); ahora, las políticas RESTRICTIVE de `solicitudes`.
    const comoSupervisor = (fn: (m: EntityManager) => Promise<unknown>) => probar(ds, { ...admin, rol: 'supervisor' }, fn);
    await expect(comoSupervisor(solicitud(ids.usuarios['caja.norte'], null))).rejects.toMatchObject({ code: '42501' });
    await expect(comoSupervisor(solicitud(ids.usuarios['super.norte'], ids.usuarios['super.norte']))).rejects.toMatchObject({ code: '42501' });
    await expect(comoSupervisor(solicitud(ids.usuarios['super.norte'], ids.usuarios['caja.norte']))).resolves.toBeDefined();
    // el administrador sí: lo que pidió y lo que cobró
    await expect(enNorte(solicitud(ids.usuarios['caja.norte'], null))).resolves.toBeDefined();
    await expect(enNorte(solicitud(ids.usuarios['super.norte'], ids.usuarios['super.norte']))).resolves.toBeDefined();
  });

  it('REQ-120: copiar_configuracion copia dentro de la empresa y rechaza otra empresa', async () => {
    const nueva = '00000000-0000-4000-8000-0000000000aa';
    const resultado = await probar(ds, { ...admin, privadas: [norte, sur, nueva] }, async (m) => {
      await m.query("INSERT INTO privadas (id, empresa_id, nombre, organizacion_carga) VALUES ($1, $2, 'Demo Oriente', 'ORIENTE')", [nueva, innovaccess]);
      await m.query("UPDATE privadas SET tope_vigencia_escolar_meses = 6, telefono_emergencia = '8710000099' WHERE id = $1", [sur]);
      await m.query('SELECT copiar_configuracion($1, $2)', [sur, nueva]);
      const [p] = await m.query('SELECT metodos_pago_activos AS m, metodo_pago_omision AS o, tope_vigencia_escolar_meses AS tope, telefono_emergencia AS tel FROM privadas WHERE id = $1', [nueva]);
      const [{ t }] = await m.query('SELECT count(*)::int AS t FROM tarifas WHERE privada_id = $1', [nueva]);
      const [{ tit }] = await m.query('SELECT count(*)::int AS tit FROM titulares WHERE privada_id = $1', [nueva]);
      return { p, t, tit };
    });
    expect(resultado).toEqual({ p: { m: ['efectivo', 'tarjeta', 'transferencia'], o: 'tarjeta', tope: 6, tel: '8710000099' }, t: 1, tit: 0 });
    // Capa técnica (ADR 0004): una segunda empresa creada por SQL sigue sin poder copiar de InnovAccess.
    const otraEmpresa = '00000000-0000-4000-8000-0000000000bb';
    const otraPrivada = '00000000-0000-4000-8000-0000000000cc';
    await expect(
      probar(ds, { empresaId: otraEmpresa, privadas: [otraPrivada], rol: 'administrador' }, async (m) => {
        await m.query("INSERT INTO empresas (id, nombre) VALUES ($1, 'Otra Empresa de Prueba')", [otraEmpresa]);
        await m.query("INSERT INTO privadas (id, empresa_id, nombre, organizacion_carga) VALUES ($1, $2, 'Privada Ajena', 'AJENA')", [otraPrivada, otraEmpresa]);
        await m.query('SELECT copiar_configuracion($1, $2)', [norte, otraPrivada]);
      }),
    ).rejects.toThrow(/misma empresa/);
  });

  it('003: telefono_emergencia solo admite 10 dígitos o nulo', async () => {
    const op = admin;
    const poner = (tel: string | null) => probar(ds, op, (m) => m.query('UPDATE privadas SET telefono_emergencia = $2 WHERE id = $1', [sur, tel]));
    await expect(poner('8710000099')).resolves.toBeDefined();
    await expect(poner(null)).resolves.toBeDefined();
    for (const mal of ['', '871000009', '87100000999', '871000009a']) await expect(poner(mal)).rejects.toThrow(/privadas_telefono_emergencia_ck/);
  });
});
