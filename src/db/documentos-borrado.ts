import { Inject, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { ContextoSistema } from './contexto';
import { candadoDeSesion } from './tarea';

/** Llave del candado consultivo de sesión: un solo borrado de documentos a la vez en todo el servidor. */
export const LLAVE_CANDADO_BORRADO = 'keyloop:documentos-borrado';

/** Lo que el borrado programado (spec 045, G6) hace fuera de una privada. Lo de cada privada va por `TareaDb#escribir`. */
@Injectable()
export class BorradoDb {
  constructor(@Inject(DataSource) private readonly ds: DataSource) {}

  /** Todas, también las inactivas. */
  privadas(): Promise<ContextoSistema[]> {
    return this.ds.query('SELECT empresa_id AS "empresaId", privada_id AS "privadaId" FROM documentos_privadas()');
  }

  /** La última corrida y su resumen. */
  async latir(resumen: object): Promise<void> {
    await this.ds.query('SELECT documentos_borrado_latir($1)', [JSON.stringify(resumen)]);
  }

  candado(): Promise<{ soltar: () => Promise<void> } | null> {
    return candadoDeSesion(this.ds, LLAVE_CANDADO_BORRADO);
  }
}
