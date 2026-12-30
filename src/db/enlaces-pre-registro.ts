import { Inject, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { conContexto } from './contexto';
import { ContextoSolicitud } from './contexto-solicitud';
import type { Tramo } from './tramo';

/** De qué pre-registro es un enlace que sirve. Todo sale de nuestra base, nunca del cuerpo de la petición. */
export interface EnlaceRegistro {
  id: string;
  empresaId: string;
  privadaId: string;
  altaId: string;
  /** Quien hizo el QR. */
  usuarioId: string;
}

/** Lo que hace en la base la página pública del pre-registro (spec 051): resolver la huella de un token y trabajar en la privada de ese enlace. */
@Injectable()
export class EnlacesPreRegistroDb {
  constructor(
    @Inject(DataSource) private readonly ds: DataSource,
    private readonly contexto: ContextoSolicitud,
  ) {}

  /** Nulo si no existe, venció, se canceló, lo tiene la caja, ya se registró o quien lo creó ya no puede: una sola consulta en todos los casos. */
  async resolver(tokenSha256: string): Promise<EnlaceRegistro | null> {
    const [f]: EnlaceRegistro[] = await this.ds.query('SELECT enlace_id AS id, empresa_id AS "empresaId", privada_id AS "privadaId", alta_id AS "altaId", usuario_id AS "usuarioId" FROM pre_registro_resolver($1)', [tokenSha256]);
    return f ?? null;
  }

  /** Transacciones cortas con la RLS de esa privada, a nombre de quien hizo el QR. */
  tramo(e: EnlaceRegistro): Tramo {
    return (fn) => conContexto(this.ds, { empresaId: e.empresaId, privadas: [e.privadaId], privadaId: e.privadaId, rol: 'firma' }, (m) => this.contexto.ejecutarFirma(m, e, fn));
  }
}
