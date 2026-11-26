import { Injectable } from '@nestjs/common';
import { ErrorApi } from '../../comun/error-api';
import { validarConfigMetodos } from '../../core/metodos-pago';
import type { Metodo } from '../../core/tipos';
import { ContextoSolicitud } from '../../db/contexto-solicitud';
import { Privada } from '../../db/entidades';
import { BitacoraService } from '../bitacora/bitacora.service';
import type { ConfiguracionDto, EditarConfiguracionDto, MetodoPago } from './configuracion.dto';

const TIPOS = ['residente', 'proveedor', 'escolar', 'visita_programada', 'personal_especial'];

const vista = (p: Privada): ConfiguracionDto => ({
  privadaId: p.id,
  nombre: p.nombre,
  mesesGracia: p.mesesGracia,
  diasAviso: p.diasAviso,
  formatoTicket: p.formatoTicket as 'carta' | '80mm',
  textoAgradecimiento: p.textoAgradecimiento,
  textoPublicitario: p.textoPublicitario,
  categoriasCarga: p.categoriasCarga,
  topeVigenciaEscolarMeses: p.topeVigenciaEscolarMeses,
  metodosPago: { activos: p.metodosPagoActivos as MetodoPago[], porOmision: p.metodoPagoOmision as MetodoPago },
});

/** Configuración de la privada activa: lee todos; cambia el administrador (REQ-89, REQ-100, REQ-124). */
@Injectable()
export class ConfiguracionService {
  constructor(
    private readonly contexto: ContextoSolicitud,
    private readonly bitacora: BitacoraService,
  ) {}

  private privada(): Promise<Privada> {
    return this.contexto.manager().findOneByOrFail(Privada, { id: this.contexto.sesion().privadaActivaId as string });
  }

  async leer(): Promise<ConfiguracionDto> {
    return vista(await this.privada());
  }

  async cambiar(dto: EditarConfiguracionDto): Promise<ConfiguracionDto> {
    const actual = await this.privada();
    const cambios: Partial<Privada> = {};
    if (dto.mesesGracia !== undefined) cambios.mesesGracia = dto.mesesGracia;
    if (dto.diasAviso !== undefined) cambios.diasAviso = dto.diasAviso;
    if (dto.formatoTicket !== undefined) cambios.formatoTicket = dto.formatoTicket;
    if (dto.textoAgradecimiento !== undefined) cambios.textoAgradecimiento = dto.textoAgradecimiento;
    if (dto.textoPublicitario !== undefined) cambios.textoPublicitario = dto.textoPublicitario;
    if (dto.topeVigenciaEscolarMeses !== undefined) cambios.topeVigenciaEscolarMeses = dto.topeVigenciaEscolarMeses;
    if (dto.categoriasCarga) cambios.categoriasCarga = this.categorias(actual.categoriasCarga, dto.categoriasCarga);
    if (dto.metodosPago) {
      const error = validarConfigMetodos({ activos: dto.metodosPago.activos as Metodo[], omision: dto.metodosPago.porOmision as Metodo });
      if (error) throw new ErrorApi(422, 'METODOS_PAGO_INVALIDOS', error.message);
      cambios.metodosPagoActivos = dto.metodosPago.activos;
      cambios.metodoPagoOmision = dto.metodosPago.porOmision;
    }
    const s = this.contexto.sesion();
    await this.contexto.manager().update(Privada, { id: actual.id }, { ...cambios, actualizadoEn: new Date(), actualizadoPor: s.usuarioId } as object);
    const despues = vista(await this.privada());
    const antes = vista(actual);
    const campos = (Object.keys(despues) as (keyof ConfiguracionDto)[]).filter((k) => JSON.stringify(antes[k]) !== JSON.stringify(despues[k]));
    if (campos.length > 0) {
      await this.bitacora.registrar({
        entidad: 'configuracion',
        entidadId: actual.id,
        privadaId: actual.id,
        accion: 'cambiar',
        antes: Object.fromEntries(campos.map((k) => [k, antes[k]])),
        despues: Object.fromEntries(campos.map((k) => [k, despues[k]])),
      });
    }
    return despues;
  }

  /** Mezcla las categorías nuevas con las que ya había; solo se aceptan los 5 tipos, con texto corto. */
  private categorias(actuales: Record<string, unknown>, nuevas: { organizacion?: Record<string, string>; nombre?: Record<string, string> }): Record<string, unknown> {
    const resultado: Record<string, unknown> = { ...actuales };
    for (const grupo of ['organizacion', 'nombre'] as const) {
      const cambios = nuevas[grupo];
      if (!cambios) continue;
      for (const [tipo, texto] of Object.entries(cambios)) {
        if (!TIPOS.includes(tipo) || typeof texto !== 'string' || texto.trim() === '' || texto.length > 40) {
          throw new ErrorApi(400, 'VALIDACION', 'Hay datos inválidos en la solicitud.', {
            campos: [{ campo: `categoriasCarga.${grupo}.${tipo}`, codigo: 'invalido', mensaje: 'Usa un tipo de titular válido y un texto de 1 a 40 caracteres.' }],
          });
        }
      }
      resultado[grupo] = { ...((actuales[grupo] as object | undefined) ?? {}), ...cambios };
    }
    return resultado;
  }
}
