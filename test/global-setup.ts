import { execFileSync } from 'node:child_process';
import { Client } from 'pg';
import { crearDs } from './arnes';
import { conContexto } from '../src/db/contexto';
import { registrarBloque } from '../src/db/inventario';
import { sembrarF1 } from './escenarios/f1';
import { Restricciones1795716400000 } from '../src/db/migraciones/1795716400000-restricciones';
import { Seguridad1795716500000 } from '../src/db/migraciones/1795716500000-seguridad';
import { Acceso1795716600000 } from '../src/db/migraciones/1795716600000-acceso';
import { Vigencia1795733061174 } from '../src/db/migraciones/1795733061174-vigencia';
import { Anualidad1795733300000 } from '../src/db/migraciones/1795733300000-anualidad';
import { Contrasena1795733500000 } from '../src/db/migraciones/1795733500000-contrasena';
import { CamposOpcionales1795733600000 } from '../src/db/migraciones/1795733600000-campos-opcionales';
import { Operador1795733400000 } from '../src/db/migraciones/1795733400000-operador';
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
import { Tablas1795716301415 } from '../src/db/migraciones/1795716301415-tablas';

const docker = (...args: string[]): string => execFileSync('docker', args, { encoding: 'utf8' }).trim();

async function esperar(url: string): Promise<void> {
  for (let i = 0; i < 60; i++) {
    const c = new Client({ connectionString: url });
    try {
      await c.connect();
      await c.query('SELECT 1');
      await c.end();
      return;
    } catch {
      await c.end().catch(() => undefined);
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
  throw new Error('Postgres no respondió a tiempo');
}

/**
 * Levanta Postgres 17 (con Docker, o usa TEST_PG_ADMIN_URL si CI ya trae un servicio), crea los roles y la
 * base, migra como `keyloop_owner` y siembra F1. Nada se simula: si no hay Postgres, las pruebas fallan.
 */
export default async function globalSetup(): Promise<void> {
  let admin = process.env.TEST_PG_ADMIN_URL;
  if (!admin) {
    const nombre = `keyloop-pg-test-${process.pid}`;
    docker('run', '-d', '--rm', '--name', nombre, '-e', 'POSTGRES_PASSWORD=postgres', '-p', '127.0.0.1::5432', 'postgres:17');
    const puerto = docker('port', nombre, '5432/tcp').split('\n')[0].split(':').pop();
    admin = `postgres://postgres:postgres@127.0.0.1:${puerto}/postgres`;
    (globalThis as Record<string, unknown>).__keyloopContenedor = nombre;
  }
  await esperar(admin);

  const c = new Client({ connectionString: admin });
  await c.connect();
  await c.query('DROP DATABASE IF EXISTS keyloop_plantilla');
  await c.query('DROP DATABASE IF EXISTS keyloop_test');
  await c.query('DROP ROLE IF EXISTS keyloop_acceso'); // lo crea una migración, con keyloop_owner
  await c.query('DROP ROLE IF EXISTS keyloop_app');
  await c.query('DROP ROLE IF EXISTS keyloop_owner');
  await c.query("CREATE ROLE keyloop_owner LOGIN PASSWORD 'owner' CREATEROLE");
  await c.query("CREATE ROLE keyloop_app LOGIN PASSWORD 'app'");
  await c.query('CREATE DATABASE keyloop_test OWNER keyloop_owner');
  await c.end();

  process.env.TEST_PG_ADMIN_URL_USADA = admin;
  const base = new URL(admin);
  const url = (u: string, p: string) => `postgres://${u}:${p}@${base.host}/keyloop_test`;
  process.env.TEST_DB_OWNER_URL = url('keyloop_owner', 'owner');
  process.env.TEST_DB_APP_URL = url('keyloop_app', 'app');

  const owner = crearDs(process.env.TEST_DB_OWNER_URL, 2);
  Object.assign(owner.options, { migrations: [Tablas1795716301415, Restricciones1795716400000, Seguridad1795716500000, Acceso1795716600000, Vigencia1795733061174, Anualidad1795733300000, Operador1795733400000, Contrasena1795733500000, CamposOpcionales1795733600000, Residentes1795733700000, ResidentesEndurecer1795733800000, EmpresaUnica1795734000000, BajaTag1795734100000, TelefonoProvisional1795734200000, ReposicionActiva1795734300000, TicketInnovaccess1795734400000, TitularOrigen1795734500000, CallesBaja1797274600000, TitularNota1797274700000, DescuentoLibre1797274800000, ConversionTipo1797274900000, DiaInicioPeriodo1797275000000, CobroPorUnidad1797275100000, Gastos1797275300000, CierresCaja1797275400000, HistorialPagosImportado1797275500000, ProyeccionesHistorial1797275600000, DiasParaPagar1797275700000, PanelNumeroNombreDefault1797275750000, FinSacado1797275800000, Suspender1797275900000, SolicitudSuspension1797276000000, ResidenteCelular1797276100000, ResidenteSesionWeb1797276200000, Recordatorios1797276300000, RecordatoriosTarea1797276400000, RecordatoriosCasa1797276500000, RetiroBot1797276700000, TicketAutorSistema1797276800000, PagosEnLinea1797276900000, AvisoPrivacidad1797277000000, PagosEnLineaConciliar1797277100000, PagosTerminos1797277200000, PagosAlertas1797277300000, DevolucionesEnLinea1797277400000, Promos1797277500000, PagosSpei1797277600000, TerminosAceptaciones1797277700000, DevolucionManual1797277800000, SuspensionSinPagos1797277900000, RevertirSuspensionSinPagos1797278000000, AccesoPadres1797278100000, CicloUnico1797278200000, AccesoSinCodigo1797278300000, PromoPortaTag1797278400000, AutoaprobacionAdmin1797278500000, HistorialSolicitudes1797278600000, ReanudarAlCobrar1797278700000, IndiceRenglonesTicket1797278800000, TitularIdempotencia1797278900000, TicketSustituye1797279000000, AsignacionActual1797279100000, InventarioTags1797279200000, TicketEntrega1797279300000, AnulacionDevolucion1797279400000, Facturacion1797279500000, DocumentosTitular1797279600000, DocumentosBorrado1797279650000, Firmas1797279700000, EnlacesFirma1797279800000, AltasEnEspera1797280100000, AnularYCobrar1797280400000, PromoMetodos1797280450000, CorteDenominacion1797280500000, SesionAppVence1797280600000, FirmasEnAlta1797280700000, PreRegistro1797280800000, FraseDelDia1797280900000, AvisosEquipo1797281000000, CorregirCortes1797281100000, CajaInicial1797281300000, CambiarCelular1797281400000, VersionesFiscales1797281500000, ConsentimientosWhatsapp1797281600000, Domicilios1797282000000, MovimientoAjuste1797282100000] });
  await owner.initialize();
  await owner.runMigrations({ transaction: 'each' });
  await owner.destroy();

  // F1 se siembra con el rol de la app: las políticas de RLS son TO keyloop_app, así que el dueño no escribe datos.
  const app = crearDs(process.env.TEST_DB_APP_URL as string, 2);
  await app.initialize();
  const ids = await sembrarF1(app);
  process.env.TEST_F1_IDS = JSON.stringify(ids);
  // Spec 041: la caja solo vende números Libres. Además del bloque de la semilla (10000001 a 10001000), los rangos que usan las pruebas cuyo
  // tema es otro. Las del inventario usan números 8xxxxxxx, que nadie registra aquí.
  const norte = { empresaId: ids.empresas.innovaccess, privadaId: ids.privadas.norte };
  await conContexto(app, { empresaId: norte.empresaId, privadas: [norte.privadaId], privadaId: norte.privadaId, rol: 'administrador' }, async (m) => {
    for (const [primero, cantidad] of [['20000001', 100], ['30000001', 700], ['50000001', 30], ['65000001', 10], ['66000001', 30], ['70000001', 10], ['99999999', 1]] as const) {
      await registrarBloque(m, { ...norte, usuarioId: null, primero, cantidad, llave: `pruebas-${primero}` });
    }
    // El último bloque de la lista es el de la semilla, para que el número propuesto sea el de siempre.
    await m.query("UPDATE inventario_bloques SET creado_en = creado_en - interval '1 day' WHERE idempotency_key LIKE 'pruebas-%'");
  });
  await app.destroy();

  // Plantilla intacta de F1: cada prueba que escribe copia esta base (ver baseAislada en arnes.ts).
  const c2 = new Client({ connectionString: admin });
  await c2.connect();
  await c2.query('CREATE DATABASE keyloop_plantilla TEMPLATE keyloop_test OWNER keyloop_owner');
  await c2.end();
}
