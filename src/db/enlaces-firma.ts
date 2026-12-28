import { Inject, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { conContexto } from './contexto';
import { ContextoSolicitud } from './contexto-solicitud';
import type { Tramo } from './tramo';

/** A quién pertenece un código que sirve. Todo sale de nuestra base, nunca del cuerpo de la petición. */
export interface EnlaceVigente {
  id: string;
  empresaId: string;
  privadaId: string;
  titularId: string;
  /** Quien lo creó: es quien atendió. */
  usuarioId: string;
  /** Ya se firmó todo: solo sirve para repetir el último envío. */
  terminado: boolean;
}

/** Lo que hace en la base la página pública de firma (spec 045, G5): resolver la huella de un token y trabajar en la privada de ese código. */
@Injectable()
export class EnlacesFirmaDb {
  constructor(
    @Inject(DataSource) private readonly ds: DataSource,
    private readonly contexto: ContextoSolicitud,
  ) {}

  /** Nulo si no existe, venció, se canceló, su creador ya no puede o el titular está de baja: una sola consulta en todos los casos. */
  async resolver(tokenSha256: string): Promise<EnlaceVigente | null> {
    const [f]: EnlaceVigente[] = await this.ds.query(
      `SELECT enlace_id AS id, empresa_id AS "empresaId", privada_id AS "privadaId", titular_id AS "titularId", usuario_id AS "usuarioId", terminado FROM enlace_firma_resolver($1, interval '0')`, [tokenSha256],
    );
    return f ?? null;
  }

  /** Transacciones cortas con la RLS de esa privada, a nombre de quien creó el código. */
  tramo(e: EnlaceVigente): Tramo {
    return (fn) => conContexto(this.ds, { empresaId: e.empresaId, privadas: [e.privadaId], privadaId: e.privadaId, rol: 'firma' }, (m) => this.contexto.ejecutarFirma(m, e, fn));
  }
}
