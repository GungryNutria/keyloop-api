/** A lo más `cupo` trabajos a la vez; los demás esperan en orden. */
export class Turnos {
  private libres: number;
  private readonly espera: (() => void)[] = [];

  constructor(cupo: number) {
    this.libres = cupo;
  }

  async usar<T>(trabajo: () => Promise<T>): Promise<T> {
    if (this.libres > 0) this.libres--;
    else await new Promise<void>((sigue) => this.espera.push(sigue));
    try {
      return await trabajo();
    } finally {
      const siguiente = this.espera.shift();
      if (siguiente) siguiente();
      else this.libres++;
    }
  }
}
