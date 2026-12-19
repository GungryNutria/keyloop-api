import { IsOptional, Matches } from 'class-validator';

export class ConsultaResumenRecordatoriosDto {
  /** Día local de la privada (AAAA-MM-DD); por omisión, hoy. */
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'AAAA-MM-DD' }) fecha?: string;
}

export class CorridaRecordatoriosDto {
  iniciadaEn!: string;
  /** Nulo mientras la corrida del día siga abierta (hay reintentos o Meta pidió pausa). */
  terminadaEn!: string | null;
  /** Última vez que la corrida guardó sus conteos. */
  actualizadaEn!: string;
}

/** Un aviso que no se confirmó: `fallido` (Meta lo rechazó) o `incierto` (Meta no respondió a tiempo; nunca se reintenta). */
export class PendienteRecordatorioDto {
  titularId!: string;
  nombre!: string;
  /** Solo los últimos 4 dígitos: `••• ••• 4410`. */
  celular!: string;
  tipo!: 'vence' | 'plazo';
  /** T-3b: la clave de la casa (`UNO-B-204`) si es el aviso de una casa (cobro por casa); nula en un aviso por TAG. */
  casa!: string | null;
  estado!: 'fallido' | 'incierto';
  /** `400 (meta 131026)`, `429`, `timeout`, `red`, `celular`… nulo si no hubo respuesta registrada. */
  error!: string | null;
  intentos!: number;
  /** `true` si la siguiente corrida lo vuelve a intentar. */
  seReintenta!: boolean;
}

/** `GET /recordatorios/resumen` (spec 021): el resumen del día para supervisor y administrador. */
export class ResumenRecordatoriosDto {
  fecha!: string;
  /** Nula si ese día no hubo corrida (recordatorios apagados, antes de la hora o sin WhatsApp en el servidor). */
  corrida!: CorridaRecordatoriosDto | null;
  enviados!: number;
  fallidos!: number;
  /** Sin confirmar: Meta no respondió a tiempo. */
  inciertos!: number;
  sinCelular!: number;
  /** Solo el número (decisión del Chief): titulares a los que les tocaba aviso pero no aceptan avisos por WhatsApp. */
  noAceptan!: number;
  pendientes!: PendienteRecordatorioDto[];
}
