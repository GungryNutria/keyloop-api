import { ApiProperty } from '@nestjs/swagger';

/**
 * Respuesta de `POST /bot/entrantes` (spec 022): los mensajes que n8n debe mandar, en orden, cada uno listo para
 * `POST /{WHATSAPP_NUMERO_ID}/messages` de la Graph API. Vacía si no hay nada que contestar (estados, ecos, duplicados, silencio).
 */
export class RespuestaEntrantesDto {
  @ApiProperty({ type: 'array', items: { type: 'object', additionalProperties: true } })
  mensajes!: Record<string, unknown>[];
}
