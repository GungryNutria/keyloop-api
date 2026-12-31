import { Module } from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { FraseGuard, OrigenGuard, PasarelaGuard, PermisoGuard, ResidenteGuard, SesionGuard } from './comun/guards';
import { TransaccionInterceptor } from './comun/transaccion.interceptor';
import { DbModule } from './db/db.module';
import { AuthModule } from './modulos/auth/auth.module';
import { CallesModule } from './modulos/calles/calles.controller';
import { TitularesModule } from './modulos/titulares/titulares.controller';
import { UnidadesModule } from './modulos/unidades/unidades.controller';
import { CobroModule } from './modulos/cobro/cobro.controller';
import { BusquedaModule } from './modulos/busqueda/busqueda.controller';
import { SolicitudesModule } from './modulos/solicitudes/solicitudes.controller';
import { CargaPanelModule } from './modulos/carga-panel/carga-panel.controller';
import { ImportacionModule } from './modulos/importacion/importacion.controller';
import { CatalogosModule } from './modulos/catalogos/catalogos.controller';
import { ConfiguracionModule } from './modulos/configuracion/configuracion.controller';
import { BitacoraModule } from './modulos/bitacora/bitacora.module';
import { ResidenteModule } from './modulos/residente/residente.module';
import { ResidentePagosModule } from './modulos/residente/residente-pagos.controller';
import { PrivadasModule } from './modulos/privadas/privadas.controller';
import { SaludModule } from './modulos/salud/salud.module';
import { UsuariosModule } from './modulos/usuarios/usuarios.controller';
import { GastosModule } from './modulos/gastos/gastos.controller';
import { CierresModule } from './modulos/cierres/cierres.controller';
import { ReportesModule } from './modulos/reportes/reportes.controller';
import { ProyeccionesModule } from './modulos/proyecciones/proyecciones.controller';
import { RecordatoriosModule } from './modulos/recordatorios/recordatorios.controller';
import { PagosEnLineaModule } from './modulos/pagos/pagos-en-linea.controller';
import { InventarioModule } from './modulos/inventario/inventario.controller';
import { DomiciliosModule } from './modulos/domicilios/domicilios.controller';
import { DocumentosModule } from './modulos/documentos/documentos.controller';
import { AltasEnEsperaModule } from './modulos/altas-en-espera/altas-en-espera.controller';
import { FirmasModule } from './modulos/firmas/firmas.controller';
import { PreRegistrosModule } from './modulos/pre-registros/pre-registros.controller';
import { FacturasModule } from './modulos/facturas/facturas.controller';
import { FraseModule } from './modulos/frase/frase.controller';
import { PromosModule } from './modulos/promos/promos.controller';
import { AvisosEquipoModule } from './modulos/avisos-equipo/avisos-equipo.controller';

@Module({
  imports: [DbModule, SaludModule, AuthModule, BitacoraModule, UsuariosModule, PrivadasModule, CatalogosModule, ConfiguracionModule, CallesModule, DomiciliosModule, UnidadesModule, TitularesModule, CobroModule, BusquedaModule, SolicitudesModule, CargaPanelModule, ImportacionModule, ResidenteModule, ResidentePagosModule, GastosModule, CierresModule, ReportesModule, ProyeccionesModule, RecordatoriosModule, PagosEnLineaModule, PromosModule, InventarioModule, FacturasModule, DocumentosModule, AltasEnEsperaModule, FirmasModule, PreRegistrosModule, AvisosEquipoModule, FraseModule],
  providers: [
    // El orden importa: origen (CSRF), sesión y permiso del panel (las rutas @Residente(), @Pasarela() y @Frase() se los saltan), guard de residente,
    // guard de la pasarela (Basic del webhook) y el de la frase del día (su llave); después la transacción con el contexto de RLS.
    { provide: APP_GUARD, useClass: OrigenGuard },
    { provide: APP_GUARD, useClass: SesionGuard },
    { provide: APP_GUARD, useClass: PermisoGuard },
    { provide: APP_GUARD, useClass: ResidenteGuard },
    { provide: APP_GUARD, useClass: PasarelaGuard },
    { provide: APP_GUARD, useClass: FraseGuard },
    { provide: APP_INTERCEPTOR, useClass: TransaccionInterceptor },
  ],
})
export class AppModule {}
