import { Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { IsNull } from 'typeorm';
import { ErrorApi } from '../../comun/error-api';
import { ContextoSolicitud } from '../../db/contexto-solicitud';
import { Logo } from '../../db/entidades';
import { BitacoraService } from '../bitacora/bitacora.service';

export const LOGO_MAX_BYTES = 1_048_576;
const LOGO_MAX_LADO = 2000;
const LOGO_COLOR_LADO = 512;
/** Ancho de impresión de 80 mm a 203 dpi. */
const LOGO_MONO_ANCHO = 384;

const invalido = (motivo: string) => new ErrorApi(422, 'LOGO_INVALIDO', motivo);

/** El tipo se decide por la firma del archivo, no por la extensión. */
function tipoPorFirma(b: Buffer): 'png' | 'jpeg' | 'webp' | null {
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg';
  if (b.length >= 12 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  return null;
}

export interface LogoResuelto {
  datos: Buffer;
  etag: string;
}

/** Logos de la empresa y de la privada (REQ-118): privada activa, luego empresa, luego el nombre en texto. */
@Injectable()
export class LogoService {
  constructor(
    private readonly contexto: ContextoSolicitud,
    private readonly bitacora: BitacoraService,
  ) {}

  async guardar(ambito: 'empresa' | 'privada', archivo: Buffer | undefined): Promise<void> {
    if (!archivo || archivo.length === 0) throw invalido('Falta el archivo del logo (campo "archivo").');
    if (archivo.length > LOGO_MAX_BYTES) throw invalido('El logo pesa más de 1 MB.');
    const tipo = tipoPorFirma(archivo);
    if (!tipo) throw invalido('El logo debe ser una imagen PNG, JPEG o WebP.');

    let color: Buffer;
    let mono: Buffer;
    try {
      const meta = await sharp(archivo).metadata();
      if (!meta.width || !meta.height || meta.width > LOGO_MAX_LADO || meta.height > LOGO_MAX_LADO) {
        throw invalido('El logo mide más de 2000 × 2000 píxeles.');
      }
      color = await sharp(archivo).resize(LOGO_COLOR_LADO, LOGO_COLOR_LADO, { fit: 'inside', withoutEnlargement: true }).png().toBuffer();
      mono = await sharp(archivo).resize({ width: LOGO_MONO_ANCHO }).flatten({ background: '#ffffff' }).greyscale().threshold(128).png().toBuffer();
    } catch (e) {
      if (e instanceof ErrorApi) throw e;
      throw invalido('No se pudo leer la imagen: el archivo está dañado.');
    }

    const m = this.contexto.manager();
    const s = this.contexto.sesion();
    const privadaId = ambito === 'privada' ? (s.privadaActivaId as string) : null;
    const existente = await m.findOneBy(Logo, { empresaId: s.empresaId as string, privadaId: privadaId ?? IsNull() });
    if (existente) await m.delete(Logo, { id: existente.id });
    await m.insert(Logo, { empresaId: s.empresaId as string, privadaId, logoColor: color, logoMono: mono, tipoOriginal: tipo, creadoPor: s.usuarioId });
    await this.bitacora.registrar({
      entidad: 'logo',
      entidadId: (privadaId ?? s.empresaId) as string,
      privadaId,
      accion: existente ? 'reemplazar' : 'subir',
      despues: { ambito, tipo, bytes: archivo.length },
    });
  }

  async quitar(ambito: 'empresa' | 'privada'): Promise<void> {
    const m = this.contexto.manager();
    const s = this.contexto.sesion();
    const privadaId = ambito === 'privada' ? (s.privadaActivaId as string) : null;
    const existente = await m.findOneBy(Logo, { empresaId: s.empresaId as string, privadaId: privadaId ?? IsNull() });
    if (!existente) return;
    await m.delete(Logo, { id: existente.id });
    await this.bitacora.registrar({ entidad: 'logo', entidadId: (privadaId ?? s.empresaId) as string, privadaId, accion: 'quitar', antes: { ambito, tipo: existente.tipoOriginal } });
  }

  /** El de la privada activa o, si no tiene, el de la empresa; nulo si no hay ninguno. */
  async resolver(variante: 'color' | 'mono'): Promise<LogoResuelto | null> {
    const m = this.contexto.manager();
    // Spec 020: también en el contexto de sistema (el PDF del ticket de un residente).
    const empresaId = this.contexto.empresaActiva();
    const propio = await m.findOneBy(Logo, { empresaId, privadaId: this.contexto.privadaActiva() });
    const logo = propio ?? (await m.findOneBy(Logo, { empresaId, privadaId: IsNull() }));
    if (!logo) return null;
    const datos = variante === 'color' ? logo.logoColor : logo.logoMono;
    return { datos, etag: `"${createHash('sha1').update(datos).digest('hex')}"` };
  }
}
