import { IsString } from 'class-validator';

export class RegistrarFraseDto {
  /**
   * De 10 a 120 caracteres en una línea: letras del español, números, espacios y `. , ; : ¡ ! ¿ ? ( ) « » … % -`. Sin enlaces, sin espacios dobles ni en las
   * orillas. Lo que no cumple se rechaza; no se corrige.
   */
  @IsString() texto!: string;
}

export class FraseRegistradaDto {
  /** AAAA-MM-DD, el día en America/Mexico_City. */
  fecha!: string;
  /** Falso si ya había una de ese día: se queda la primera. */
  creada!: boolean;
}

export class FraseDelDiaDto {
  /** AAAA-MM-DD, el día en America/Mexico_City. */
  fecha!: string;
  /** Nula si todavía no llega o se retiró: se enseña una de reserva. */
  texto!: string | null;
}
