import { Inject, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { ContextoSistema } from './contexto';
import { candadoDeSesion } from './tarea';

/** Llave del candado consultivo de sesión: una sola purga de altas en espera a la vez en todo el servidor. */
export const LLAVE_CANDADO_PURGA_ALTAS = 'keyloop:altas-en-espera-purga';

/** Lo que la purga de altas en espera (spec 050) hace fuera de una privada. Lo de cada privada va por `TareaDb#escribir`. */
@Injectable()
export class PurgaAltasDb {
  constructor(@Inject(DataSource) private readonly ds: DataSource) {}

  /** Las privadas con anclas vencidas que no se han terminado de purgar. */
  privadas(): Promise<ContextoSistema[]> {
    return this.ds.query('SELECT empresa_id AS "empresaId", privada_id AS "privadaId" FROM altas_en_espera_vencidas()');
  }

  candado(): Promise<{ soltar: () => Promise<void> } | null> {
    return candadoDeSesion(this.ds, LLAVE_CANDADO_PURGA_ALTAS);
  }
}
