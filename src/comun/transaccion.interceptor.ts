import { CallHandler, ExecutionContext, Inject, Injectable, NestInterceptor } from '@nestjs/common';
import { from, lastValueFrom, Observable } from 'rxjs';
import { DataSource } from 'typeorm';
import { conContexto } from '../db/contexto';
import { ContextoSolicitud } from '../db/contexto-solicitud';
import type { SesionActual } from './sesion';

/**
 * Cada petición autenticada corre en una transacción de un QueryRunner con el contexto de RLS puesto
 * (`conContexto`), y su `EntityManager` queda en AsyncLocalStorage. Commit si responde, rollback si falla,
 * y `release()` siempre.
 */
@Injectable()
export class TransaccionInterceptor implements NestInterceptor {
  constructor(
    @Inject(DataSource) private readonly ds: DataSource,
    private readonly contexto: ContextoSolicitud,
  ) {}

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    const sesion = ctx.switchToHttp().getRequest<{ sesion?: SesionActual }>().sesion;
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
