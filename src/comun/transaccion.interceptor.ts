import { CallHandler, ExecutionContext, Inject, Injectable, NestInterceptor } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { from, lastValueFrom, Observable } from 'rxjs';
import { DataSource } from 'typeorm';
import { conContexto } from '../db/contexto';
import { ContextoSolicitud } from '../db/contexto-solicitud';
import type { SesionActual, SesionResidente } from './sesion';

/**
 * Cada petición autenticada corre en una transacción de un QueryRunner con el contexto de RLS puesto
 * (`conContexto`), y su `EntityManager` queda en AsyncLocalStorage. Commit si responde, rollback si falla,
 * y `release()` siempre. Las rutas `@SinTransaccion()` (spec 020 F2) no abren ninguna: su servicio maneja sus propios tramos.
 */
@Injectable()
export class TransaccionInterceptor implements NestInterceptor {
  constructor(
    @Inject(DataSource) private readonly ds: DataSource,
    private readonly contexto: ContextoSolicitud,
    private readonly reflector: Reflector,
  ) {}

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (this.reflector.getAllAndOverride<boolean>('sinTransaccion', [ctx.getHandler(), ctx.getClass()])) return next.handle();
    const { sesion, residente } = ctx.switchToHttp().getRequest<{ sesion?: SesionActual; residente?: SesionResidente }>();
    if (residente?.titular) {
      // Rol `residente`: la base solo deja ver a ese titular (políticas restrictivas de la migración `residentes`).
      const t = residente.titular;
      return from(
        conContexto(
          this.ds,
          { empresaId: t.empresaId, privadas: [t.privadaId], privadaId: t.privadaId, rol: 'residente', titularId: t.id, cuentaId: residente.cuentaId },
          (manager) => this.contexto.ejecutarResidente(manager, residente, () => lastValueFrom(next.handle(), { defaultValue: undefined })),
        ),
      );
    }
    if (!sesion) return next.handle();
    return from(
      conContexto(
        this.ds,
        { empresaId: sesion.empresaId, privadas: sesion.privadas, privadaId: sesion.privadaActivaId, rol: sesion.rol },
        (manager) => this.contexto.ejecutar(manager, sesion, () => lastValueFrom(next.handle(), { defaultValue: undefined })),
      ),
    );
  }
}
