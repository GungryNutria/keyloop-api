import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';
import { arrancar } from '../src/arranque';
import { conContexto } from '../src/db/contexto';
import { appHttp, crearDs, entrar } from './arnes';
import { Tablas1795716301415 } from '../src/db/migraciones/1795716301415-tablas';
import { Restricciones1795716400000 } from '../src/db/migraciones/1795716400000-restricciones';
import { Seguridad1795716500000 } from '../src/db/migraciones/1795716500000-seguridad';
import { Acceso1795716600000 } from '../src/db/migraciones/1795716600000-acceso';
import { Vigencia1795733061174 } from '../src/db/migraciones/1795733061174-vigencia';
import { Anualidad1795733300000 } from '../src/db/migraciones/1795733300000-anualidad';
import { Operador1795733400000 } from '../src/db/migraciones/1795733400000-operador';
import { Contrasena1795733500000 } from '../src/db/migraciones/1795733500000-contrasena';
import { CamposOpcionales1795733600000 } from '../src/db/migraciones/1795733600000-campos-opcionales';
import { Residentes1795733700000 } from '../src/db/migraciones/1795733700000-residentes';
import { ResidentesEndurecer1795733800000 } from '../src/db/migraciones/1795733800000-residentes-endurecer';
import { EmpresaUnica1795734000000 } from '../src/db/migraciones/1795734000000-empresa-unica';
import { BajaTag1795734100000 } from '../src/db/migraciones/1795734100000-baja-tag';
import { TelefonoProvisional1795734200000 } from '../src/db/migraciones/1795734200000-telefono-provisional';
import { ReposicionActiva1795734300000 } from '../src/db/migraciones/1795734300000-reposicion-activa';
import { TicketInnovaccess1795734400000 } from '../src/db/migraciones/1795734400000-ticket-innovaccess';
import { TitularOrigen1795734500000 } from '../src/db/migraciones/1795734500000-titular-origen';
import { CallesBaja1797274600000 } from '../src/db/migraciones/1797274600000-calles-baja';
import { TitularNota1797274700000 } from '../src/db/migraciones/1797274700000-titular-nota';
import { DescuentoLibre1797274800000 } from '../src/db/migraciones/1797274800000-descuento-libre';
import { ConversionTipo1797274900000 } from '../src/db/migraciones/1797274900000-conversion-tipo';
import { DiaInicioPeriodo1797275000000 } from '../src/db/migraciones/1797275000000-dia-inicio-periodo';
import { CobroPorUnidad1797275100000 } from '../src/db/migraciones/1797275100000-cobro-por-unidad';
import { Gastos1797275300000 } from '../src/db/migraciones/1797275300000-gastos';
import { CierresCaja1797275400000 } from '../src/db/migraciones/1797275400000-cierres-caja';
import { HistorialPagosImportado1797275500000 } from '../src/db/migraciones/1797275500000-historial-pagos-importado';
import { ProyeccionesHistorial1797275600000 } from '../src/db/migraciones/1797275600000-proyecciones-historial';
import { DiasParaPagar1797275700000 } from '../src/db/migraciones/1797275700000-dias-para-pagar';
import { PanelNumeroNombreDefault1797275750000 } from '../src/db/migraciones/1797275750000-panel-numero-nombre-default';
import { FinSacado1797275800000 } from '../src/db/migraciones/1797275800000-fin-sacado';
import { Suspender1797275900000 } from '../src/db/migraciones/1797275900000-suspender';
import { SolicitudSuspension1797276000000 } from '../src/db/migraciones/1797276000000-solicitud-suspension';
import { ResidenteCelular1797276100000 } from '../src/db/migraciones/1797276100000-residente-celular';
import { ResidenteSesionWeb1797276200000 } from '../src/db/migraciones/1797276200000-residente-sesion-web';
import { Recordatorios1797276300000 } from '../src/db/migraciones/1797276300000-recordatorios';
import { RecordatoriosTarea1797276400000 } from '../src/db/migraciones/1797276400000-recordatorios-tarea';
import { RecordatoriosCasa1797276500000 } from '../src/db/migraciones/1797276500000-recordatorios-casa';
import { RetiroBot1797276700000 } from '../src/db/migraciones/1797276700000-retiro-bot';
import { TicketAutorSistema1797276800000 } from '../src/db/migraciones/1797276800000-ticket-autor-sistema';
import { PagosEnLinea1797276900000 } from '../src/db/migraciones/1797276900000-pagos-en-linea';
import { AvisoPrivacidad1797277000000 } from '../src/db/migraciones/1797277000000-aviso-privacidad';
import { PagosEnLineaConciliar1797277100000 } from '../src/db/migraciones/1797277100000-pagos-en-linea-conciliar';
import { PagosTerminos1797277200000 } from '../src/db/migraciones/1797277200000-pagos-terminos';
import { PagosAlertas1797277300000 } from '../src/db/migraciones/1797277300000-pagos-alertas';
import { DevolucionesEnLinea1797277400000 } from '../src/db/migraciones/1797277400000-devoluciones-en-linea';
import { Promos1797277500000 } from '../src/db/migraciones/1797277500000-promos';
import { PagosSpei1797277600000 } from '../src/db/migraciones/1797277600000-pagos-spei';
import { TerminosAceptaciones1797277700000 } from '../src/db/migraciones/1797277700000-terminos-aceptaciones';
import { DevolucionManual1797277800000 } from '../src/db/migraciones/1797277800000-devolucion-manual';
import { SuspensionSinPagos1797277900000 } from '../src/db/migraciones/1797277900000-suspension-sin-pagos';
import { RevertirSuspensionSinPagos1797278000000 } from '../src/db/migraciones/1797278000000-revertir-suspension-sin-pagos';
import { AccesoPadres1797278100000 } from '../src/db/migraciones/1797278100000-acceso-padres';
import { CicloUnico1797278200000 } from '../src/db/migraciones/1797278200000-ciclo-unico';
import { AccesoSinCodigo1797278300000 } from '../src/db/migraciones/1797278300000-acceso-sin-codigo';
import { PromoPortaTag1797278400000 } from '../src/db/migraciones/1797278400000-promo-porta-tag';
import { AutoaprobacionAdmin1797278500000 } from '../src/db/migraciones/1797278500000-autoaprobacion-admin';
import { HistorialSolicitudes1797278600000 } from '../src/db/migraciones/1797278600000-historial-solicitudes';
import { ReanudarAlCobrar1797278700000 } from '../src/db/migraciones/1797278700000-reanudar-al-cobrar';
import { IndiceRenglonesTicket1797278800000 } from '../src/db/migraciones/1797278800000-indice-renglones-ticket';
import { TitularIdempotencia1797278900000 } from '../src/db/migraciones/1797278900000-titular-idempotencia';
import { TicketSustituye1797279000000 } from '../src/db/migraciones/1797279000000-ticket-sustituye';
import { AsignacionActual1797279100000 } from '../src/db/migraciones/1797279100000-asignacion-actual';
import { InventarioTags1797279200000 } from '../src/db/migraciones/1797279200000-inventario-tags';
import { TicketEntrega1797279300000 } from '../src/db/migraciones/1797279300000-ticket-entrega';
import { AnulacionDevolucion1797279400000 } from '../src/db/migraciones/1797279400000-anulacion-devolucion';
import { Facturacion1797279500000 } from '../src/db/migraciones/1797279500000-facturacion';
import { DocumentosTitular1797279600000 } from '../src/db/migraciones/1797279600000-documentos-titular';
import { DocumentosBorrado1797279650000 } from '../src/db/migraciones/1797279650000-documentos-borrado';
import { Firmas1797279700000 } from '../src/db/migraciones/1797279700000-firmas';
import { EnlacesFirma1797279800000 } from '../src/db/migraciones/1797279800000-enlaces-firma';
import { AnularYCobrar1797280400000 } from '../src/db/migraciones/1797280400000-anular-y-cobrar';
import { PromoMetodos1797280450000 } from '../src/db/migraciones/1797280450000-promo-metodos';
import { CorteDenominacion1797280500000 } from '../src/db/migraciones/1797280500000-corte-denominacion';
import { SesionAppVence1797280600000 } from '../src/db/migraciones/1797280600000-sesion-app-vence';
import { FirmasEnAlta1797280700000 } from '../src/db/migraciones/1797280700000-firmas-en-alta';
import { PreRegistro1797280800000 } from '../src/db/migraciones/1797280800000-pre-registro';
import { FraseDelDia1797280900000 } from '../src/db/migraciones/1797280900000-frase-del-dia';
import { AvisosEquipo1797281000000 } from '../src/db/migraciones/1797281000000-avisos-equipo';
import { CorregirCortes1797281100000 } from '../src/db/migraciones/1797281100000-corregir-cortes';
import { CajaInicial1797281300000 } from '../src/db/migraciones/1797281300000-caja-inicial';
import { CambiarCelular1797281400000 } from '../src/db/migraciones/1797281400000-cambiar-celular';
import { VersionesFiscales1797281500000 } from '../src/db/migraciones/1797281500000-versiones-fiscales';
import { ConsentimientosWhatsapp1797281600000 } from '../src/db/migraciones/1797281600000-consentimientos-whatsapp';
import { Domicilios1797282000000 } from '../src/db/migraciones/1797282000000-domicilios';
import { MovimientoAjuste1797282100000 } from '../src/db/migraciones/1797282100000-movimiento-ajuste';
import { AltasEnEspera1797280100000 } from '../src/db/migraciones/1797280100000-altas-en-espera';

const SECRETA = 'contrasena-de-arranque-1';

describe('arranque de una instalación nueva (T-40)', () => {
  let urlApp: string;
  let urlOwner: string;
  let nombre: string;
  let admin: Client;

  beforeAll(async () => {
    admin = new Client({ connectionString: process.env.TEST_PG_ADMIN_URL_USADA });
    await admin.connect();
    nombre = `keyloop_a_${Math.random().toString(16).slice(2, 10)}`;
    await admin.query(`CREATE DATABASE ${nombre} OWNER keyloop_owner`);
    const url = (rol: string) => (process.env.TEST_DB_APP_URL as string).replace('keyloop_app:app', rol).replace(/\/keyloop_test$/, `/${nombre}`);
    urlApp = url('keyloop_app:app');
    urlOwner = url('keyloop_owner:owner');
    const owner = crearDs(urlOwner, 1);
    Object.assign(owner.options, { migrations: [Tablas1795716301415, Restricciones1795716400000, Seguridad1795716500000, Acceso1795716600000, Vigencia1795733061174, Anualidad1795733300000, Operador1795733400000, Contrasena1795733500000, CamposOpcionales1795733600000, Residentes1795733700000, ResidentesEndurecer1795733800000, EmpresaUnica1795734000000, BajaTag1795734100000, TelefonoProvisional1795734200000, ReposicionActiva1795734300000, TicketInnovaccess1795734400000, TitularOrigen1795734500000, CallesBaja1797274600000, TitularNota1797274700000, DescuentoLibre1797274800000, ConversionTipo1797274900000, DiaInicioPeriodo1797275000000, CobroPorUnidad1797275100000, Gastos1797275300000, CierresCaja1797275400000, HistorialPagosImportado1797275500000, ProyeccionesHistorial1797275600000, DiasParaPagar1797275700000, PanelNumeroNombreDefault1797275750000, FinSacado1797275800000, Suspender1797275900000, SolicitudSuspension1797276000000, ResidenteCelular1797276100000, ResidenteSesionWeb1797276200000, Recordatorios1797276300000, RecordatoriosTarea1797276400000, RecordatoriosCasa1797276500000, RetiroBot1797276700000, TicketAutorSistema1797276800000, PagosEnLinea1797276900000, AvisoPrivacidad1797277000000, PagosEnLineaConciliar1797277100000, PagosTerminos1797277200000, PagosAlertas1797277300000, DevolucionesEnLinea1797277400000, Promos1797277500000, PagosSpei1797277600000, TerminosAceptaciones1797277700000, DevolucionManual1797277800000, SuspensionSinPagos1797277900000, RevertirSuspensionSinPagos1797278000000, AccesoPadres1797278100000, CicloUnico1797278200000, AccesoSinCodigo1797278300000, PromoPortaTag1797278400000, AutoaprobacionAdmin1797278500000, HistorialSolicitudes1797278600000, ReanudarAlCobrar1797278700000, IndiceRenglonesTicket1797278800000, TitularIdempotencia1797278900000, TicketSustituye1797279000000, AsignacionActual1797279100000, InventarioTags1797279200000, TicketEntrega1797279300000, AnulacionDevolucion1797279400000, Facturacion1797279500000, DocumentosTitular1797279600000, DocumentosBorrado1797279650000, Firmas1797279700000, EnlacesFirma1797279800000, AltasEnEspera1797280100000, AnularYCobrar1797280400000, PromoMetodos1797280450000, CorteDenominacion1797280500000, SesionAppVence1797280600000, FirmasEnAlta1797280700000, PreRegistro1797280800000, FraseDelDia1797280900000, AvisosEquipo1797281000000, CorregirCortes1797281100000, CajaInicial1797281300000, CambiarCelular1797281400000, VersionesFiscales1797281500000, ConsentimientosWhatsapp1797281600000, Domicilios1797282000000, MovimientoAjuste1797282100000] });
    await owner.initialize();
    await owner.runMigrations({ transaction: 'each' });
    await owner.destroy();
  });
  afterAll(async () => {
    await admin.query(`DROP DATABASE IF EXISTS ${nombre} WITH (FORCE)`);
    await admin.end();
  });

  const env = (extra: Record<string, string> = {}): NodeJS.ProcessEnv => ({ APP_ENV: 'production', DATABASE_URL: urlApp, DATABASE_URL_MIGRACIONES: urlOwner, ...extra });
  const ARGS = ['--privada', 'Privada Uno', '--zona', 'America/Monterrey', '--folio', '250', '--usuario', 'Admin.Inicial'];
  const empresas = async (): Promise<number> => {
    // Superusuario: el dueño, con RLS forzado, no ve ninguna fila.
    const u = new URL(process.env.TEST_PG_ADMIN_URL_USADA as string);
    u.pathname = `/${nombre}`;
    const c = new Client({ connectionString: u.toString() });
    await c.connect();
    try {
      return (await c.query('SELECT count(*)::int AS n FROM empresas')).rows[0].n;
    } finally {
      await c.end();
    }
  };

  it('datos inválidos o faltantes: falla con todos los problemas y no crea nada', async () => {
    await expect(arrancar(env(), [], 'corta')).rejects.toThrow(/privada[\s\S]*zona[\s\S]*folio[\s\S]*usuario[\s\S]*contraseña/);
    await expect(arrancar(env(), ['--privada', 'P', '--zona', 'Marte/Olimpo', '--folio', '1', '--usuario', 'admin'], SECRETA)).rejects.toThrow(/zona horaria/);
    await expect(arrancar(env(), ['--privada', 'P', '--zona', 'America/Monterrey', '--folio', '0', '--usuario', 'admin'], SECRETA)).rejects.toThrow(/folio/);
    await expect(arrancar(env(), ['--clave', 'x'], SECRETA)).rejects.toThrow(/Argumento desconocido/);
    expect(await empresas()).toBe(0);
  });

  it('base vacía: crea InnovAccess, la privada con su folio y el administrador, que puede iniciar sesión', async () => {
    const r = await arrancar(env(), ARGS, SECRETA);
    expect(await empresas()).toBe(1);
    // El aislamiento queda forzado como estaba.
    const forzadas = await admin.query("SELECT count(*)::int AS n FROM pg_class WHERE relname IN ('empresas','privadas','series_folio','usuarios','bitacora') AND NOT relforcerowsecurity");
    expect(forzadas.rows[0].n).toBe(0);

    const ds = crearDs(urlApp, 1);
    await ds.initialize();
    const datos = await conContexto(ds, { empresaId: r.empresaId, privadas: [r.privadaId], rol: 'administrador' }, async (m) => ({
      empresa: await m.query('SELECT nombre FROM empresas'),
      privada: await m.query('SELECT nombre, zona_horaria, modalidad_cobro FROM privadas'),
      folio: await m.query('SELECT serie, siguiente::int AS siguiente FROM series_folio'),
      usuarios: await m.query('SELECT usuario, rol, hash FROM usuarios'),
      bitacora: await m.query('SELECT accion, entidad FROM bitacora'),
    }));
    await ds.destroy();
    expect(datos.empresa).toEqual([{ nombre: 'InnovAccess' }]);
    expect(datos.privada).toEqual([{ nombre: 'Privada Uno', zona_horaria: 'America/Monterrey', modalidad_cobro: 'por_tag' }]);
    expect(datos.folio).toEqual([{ serie: 'ticket', siguiente: 250 }]);
    expect(datos.usuarios).toHaveLength(1);
    expect(datos.usuarios[0]).toMatchObject({ usuario: 'admin.inicial', rol: 'administrador' });
    expect(datos.usuarios[0].hash).toMatch(/^\$argon2id\$/);
    expect(datos.bitacora).toEqual([{ accion: 'arranque', entidad: 'empresa' }]);

    const app = await appHttp(urlApp);
    try {
      const s = await entrar(app, 'admin.inicial', SECRETA);
      expect([s.res.status, s.res.body.privadaActiva?.nombre]).toEqual([200, 'Privada Uno']);
    } finally {
      await app.close();
    }
  });

  it('con una empresa existente se niega y no cambia nada', async () => {
    await expect(arrancar(env(), ARGS.map((x) => (x === 'Privada Uno' ? 'Otra Privada' : x === 'Admin.Inicial' ? 'otro.admin' : x)), SECRETA)).rejects.toThrow(/Ya existe una empresa/);
    expect(await empresas()).toBe(1);
    const ds = crearDs(urlApp, 1);
    await ds.initialize();
    const app = await appHttp(urlApp);
    try {
      expect((await entrar(app, 'otro.admin', SECRETA)).res.status).toBe(401);
    } finally {
      await app.close();
      await ds.destroy();
    }
  });

  it('el archivo compilado corre con contraseña por stdin, se niega la segunda vez y no imprime secretos', () => {
    const dist = join(__dirname, '..', 'dist', 'arranque.js');
    if (!existsSync(dist)) execFileSync('npm', ['run', 'build'], { cwd: join(__dirname, '..'), shell: true, stdio: 'ignore' });
    let error = '';
    try {
      execFileSync('node', [dist, ...ARGS], { env: { ...process.env, ...env() }, input: `${SECRETA}\n`, encoding: 'utf8', stdio: 'pipe' });
    } catch (e) {
      error = String((e as { stderr?: string }).stderr);
    }
    expect(error).toMatch(/Ya existe una empresa/);
    expect(error).not.toContain(SECRETA);
  });
});
