import { Controller, Get, INestApplication, NotFoundException, Post, Body } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { IsString } from 'class-validator';
import request from 'supertest';
import { configurarApp } from '../../app';
import { ErrorApi } from '../../comun/error-api';
import { SaludModule } from './salud.module';

class CuerpoDto {
  @IsString()
  nombre!: string;
}

@Controller('prueba')
class PruebaController {
  @Get('negocio')
  negocio(): never {
    throw new ErrorApi(409, 'TAG_DUPLICADO', 'Ese TAG ya existe.', { detalles: { titularId: 'x' } });
  }
  @Get('no-encontrado')
  noEncontrado(): never {
    throw new NotFoundException();
  }
  @Get('roto')
  roto(): never {
    throw new Error('detalle interno que no debe salir');
  }
  @Post('validar')
  validar(@Body() _cuerpo: CuerpoDto): void {}
}

describe('salud y formato de errores', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const mod = await Test.createTestingModule({
      imports: [SaludModule],
      controllers: [PruebaController],
    }).compile();
    app = mod.createNestApplication({ logger: false });
    configurarApp(app);
    await app.init();
  });

  afterAll(() => app.close());

  it('GET /api/health responde 200 { ok, version }', async () => {
    const res = await request(app.getHttpServer()).get('/api/health').expect(200);
    expect(res.body).toEqual({ ok: true, version: expect.any(String) });
  });

  it('el prefijo versionado es /api/v1', async () => {
    await request(app.getHttpServer()).get('/api/v1/prueba/negocio').expect(409);
  });

  it('errores de negocio conservan codigo, mensaje y detalles', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/prueba/negocio').expect(409);
    expect(res.body).toEqual({
      codigo: 'TAG_DUPLICADO',
      mensaje: 'Ese TAG ya existe.',
      detalles: { titularId: 'x' },
    });
  });

  it('404 sale como NO_ENCONTRADO', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/no-existe').expect(404);
    expect(res.body).toEqual({ codigo: 'NO_ENCONTRADO', mensaje: expect.any(String) });
  });

  it('un error inesperado sale como 500 sin filtrar detalles', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/prueba/roto').expect(500);
    expect(res.body).toEqual({ codigo: 'ERROR_INTERNO', mensaje: expect.any(String) });
    expect(JSON.stringify(res.body)).not.toContain('detalle interno');
  });

  it('validación inválida: 400 VALIDACION con campos y rechaza campos extra', async () => {
    const res = await request(app.getHttpServer())
      .post('/api/v1/prueba/validar')
      .send({ nombre: 5, extra: 1 })
      .expect(400);
    expect(res.body.codigo).toBe('VALIDACION');
    expect(res.body.campos).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ campo: 'nombre', codigo: 'isString' }),
        expect.objectContaining({ campo: 'extra', codigo: 'whitelistValidation' }),
      ]),
    );
  });
});
