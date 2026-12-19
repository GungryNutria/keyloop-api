import { Controller, Headers, HttpCode, Module, Post, Req } from '@nestjs/common';
import { ApiBody, ApiHeader, ApiOkResponse } from '@nestjs/swagger';
import type { Request } from 'express';
import { Bot } from '../../comun/decoradores';
import { CobroModule } from '../cobro/cobro.controller';
import { RespuestaEntrantesDto } from './bot.dto';
import { BotService } from './bot.service';

/**
 * Bot de WhatsApp (spec 022). Solo para n8n por la red interna: Bearer del bot (`BotGuard`), sin cookie ni Origin. El nginx de la web
 * no debe proxear `/api/v1/bot/` (H5).
 */
@Controller('bot')
export class BotController {
  constructor(private readonly bot: BotService) {}

  /**
   * El webhook de WhatsApp tal como lo mandó Meta, reenviado crudo por n8n con su `X-Hub-Signature-256` (Q1). La API verifica la firma
   * (401 `FIRMA_INVALIDA` sin guardar nada), quita duplicados por `wamid`, guarda y contesta los mensajes a mandar. n8n le responde 200 a
   * Meta solo después de esta respuesta.
   */
  @Post('entrantes')
  @Bot('entrantes')
  @HttpCode(200)
  @ApiHeader({ name: 'X-Hub-Signature-256', required: true, description: 'sha256=<HMAC-SHA256 del cuerpo crudo con el App Secret de Meta>' })
  @ApiBody({ description: 'El webhook crudo de WhatsApp Cloud API (`object: whatsapp_business_account`).', schema: { type: 'object', additionalProperties: true } })
  @ApiOkResponse({ type: RespuestaEntrantesDto })
  entrantes(@Req() req: Request, @Headers('x-hub-signature-256') firma: string | undefined): Promise<RespuestaEntrantesDto> {
    const cuerpo = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    return this.bot.entrantes(cuerpo, firma);
  }
}

@Module({ imports: [CobroModule], controllers: [BotController], providers: [BotService] })
export class BotModule {}
