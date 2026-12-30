import { Inject, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';

/** La única escritura de la frase del día (spec 056, E5): sin sesión ni contexto, por su función SECURITY DEFINER. */
@Injectable()
export class FraseDb {
  constructor(@Inject(DataSource) private readonly ds: DataSource) {}

  /** La primera del día gana: con otra ya guardada no cambia nada y `creada` es falso. */
  async registrar(texto: string): Promise<{ fecha: string; creada: boolean }> {
    const [f]: { fecha: string; creada: boolean }[] = await this.ds.query('SELECT fecha, creada FROM frase_registrar($1)', [texto]);
    return f;
  }
}
