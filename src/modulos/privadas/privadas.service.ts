import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { ErrorApi } from '../../comun/error-api';
import { ContextoSolicitud } from '../../db/contexto-solicitud';
import { Privada, SerieFolio } from '../../db/entidades';
import { BitacoraService } from '../bitacora/bitacora.service';
import type { CrearPrivadaDto } from './privadas.dto';

function zonaValida(zona: string): boolean {
  try {
    new Intl.DateTimeFormat('es-MX', { timeZone: zona });
    return true;
  } catch {
    return false;
  }
}

/** Alta de privadas por el administrador (spec 003, REQ-3). */
@Injectable()
export class PrivadasService {
  constructor(
    private readonly contexto: ContextoSolicitud,
    private readonly bitacora: BitacoraService,
  ) {}

  /** REQ-120: la copia de configuración solo viene de una privada visible para el usuario (y por tanto de la empresa); si no, 404. */
  async crear(dto: CrearPrivadaDto): Promise<{ id: string }> {
    const m = this.contexto.manager();
    const empresaId = this.contexto.sesion().empresaId;
    if (!zonaValida(dto.zonaHoraria)) {
      throw new ErrorApi(400, 'VALIDACION', 'Hay datos inválidos en la solicitud.', {
        campos: [{ campo: 'zonaHoraria', codigo: 'zonaHoraria', mensaje: 'La zona horaria no es válida.' }],
      });
    }
    if (dto.copiarConfiguracionDe && !(await m.existsBy(Privada, { id: dto.copiarConfiguracionDe, empresaId }))) {
      throw new ErrorApi(404, 'NO_ENCONTRADO', 'No se encontró lo que buscas.');
    }

    const id = randomUUID();
    // La política `aislamiento` de `privadas` exige `id = ANY(app_privadas())`: la privada nueva se agrega al contexto de esta transacción.
    await m.query("SELECT set_config('app.privadas', (COALESCE(NULLIF(current_setting('app.privadas', true), '')::uuid[], '{}') || $1::uuid)::text, true)", [id]);
    await m.insert(Privada, { id, empresaId, nombre: dto.nombre, organizacionCarga: dto.organizacionCarga, zonaHoraria: dto.zonaHoraria, modalidadCobro: dto.modalidadCobro });
    await m.insert(SerieFolio, { privadaId: id, empresaId, serie: 'ticket', siguiente: dto.folioInicial });
    if (dto.copiarConfiguracionDe) {
      await m.query('SELECT copiar_configuracion($1, $2)', [dto.copiarConfiguracionDe, id]);
      // La función también copia zona horaria y modalidad del origen: lo que capturó el usuario en el alta manda.
      await m.update(Privada, { id }, { zonaHoraria: dto.zonaHoraria, modalidadCobro: dto.modalidadCobro });
    }
    await this.bitacora.registrar({
      entidad: 'privada',
      entidadId: id,
      privadaId: null,
      accion: 'crear',
      despues: { nombre: dto.nombre, folioInicial: dto.folioInicial, copiadaDe: dto.copiarConfiguracionDe ?? null },
    });
    return { id };
  }
}
