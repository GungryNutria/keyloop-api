import { Controller, Get, VERSION_NEUTRAL } from '@nestjs/common';

@Controller({ path: 'health', version: VERSION_NEUTRAL })
export class SaludController {
  @Get()
  health(): { ok: true; version: string } {
    return { ok: true, version: process.env.npm_package_version ?? '0.0.0' };
  }
}
