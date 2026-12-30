import { Inject, Injectable } from '@nestjs/common';
import { setTimeout as esperar } from 'node:timers/promises';
import { type CuerpoError, ErrorApi } from '../../comun/error-api';
import { redDe } from '../../comun/red';
import { sha256 } from '../../comun/sha256';
import type { CatalogoTextos } from '../../comun/textos-firma';
import { archivosFaltantes, archivosRequeridos, type ClaseRequerida } from '../../core/documentos';
import { CLASES_FIRMA } from '../../core/textos-firma';
import { AccesoResidenteDb } from '../../db/acceso-residente';
import { ContextoSolicitud } from '../../db/contexto-solicitud';
import { type EnlaceRegistro, EnlacesPreRegistroDb } from '../../db/enlaces-pre-registro';
import { DocumentoTitular, Privada, Unidad } from '../../db/entidades';
import { quienDelAlta } from '../altas-en-espera/altas-en-espera.service';
import { GuardadoDocumentos } from '../documentos/guardado';
import type { Recibidos } from '../documentos/recepcion';
import type { TextoFirmaDto } from '../firmas/firmas.dto';
import { FirmasService } from '../firmas/firmas.service';
import { firmasDe } from '../firmas/pendientes';
import { TEXTOS_FIRMA } from '../firmas/textos.provider';
import type { DatosRegistroDto, FirmaRegistroDto, RegistroDto, SubirRegistroDto, VehiculosRegistroDto } from './registro.dto';
import { noVigente, RegistroService } from './registro.service';

const VENTANA = 600;
/** Por red en 10 minutos, y solo cuenta lo que no sirve: quien trae un enlace bueno nunca paga por los demás de su wifi. */
const MAX_FALLOS_POR_RED = 20;
/** Por enlace en 10 minutos. */
const MAX_POR_ENLACE = 120;
const MAX_CODIGOS_FIRMA = 20;
/** Por pre-registro en 10 minutos, también las subidas que no pasaron las reglas. */
const MAX_INTENTOS_SUBIR = 30;
/** Un enlace que no sirve se contesta siempre a este tiempo, cueste lo que cueste averiguarlo. */
const PISO_MS = 250;

/** Lo que la persona puede saber, tal cual. Cualquier otro error (vencida, ya registrada, almacén apagado…) sale como un enlace que ya no sirve. */
const PUBLICOS = new Set([
  'VALIDACION', 'SOLICITUD_CORTADA', 'DEMASIADOS_INTENTOS', 'REGISTRO_TERMINADO', 'REGISTRO_INCOMPLETO', 'NADA_POR_FIRMAR', 'DOCUMENTO_NO_DISPONIBLE', 'SUBIDAS_AGOTADAS', 'SUBIDAS_OCUPADAS', 'ARCHIVO_REQUERIDO',
  'DOCUMENTO_YA_EXISTE', 'DOCUMENTO_CAMBIO', 'DOCUMENTO_NO_APLICA', 'PDF_INVALIDO', 'PDF_CON_CONTRASENA', 'FOTO_INVALIDA', 'ALMACEN_NO_DISPONIBLE',
]);
const codigoDelError = (x: unknown): string | null => (x instanceof ErrorApi ? (x.getResponse() as CuerpoError).codigo : null);

/**
 * La puerta de `/registro/*` (spec 051): sin sesión, con el token del QR. Resuelve el enlace, pone los topes y deja salir solo lo que la persona puede ver.
 * Las reglas y el candado están en `RegistroService`. El token no se escribe en ningún registro ni error.
 */
@Injectable()
export class RegistroPublicoService {
  constructor(
    private readonly contexto: ContextoSolicitud,
    private readonly db: EnlacesPreRegistroDb,
    private readonly registro: RegistroService,
    private readonly firmas: FirmasService,
    private readonly guardado: GuardadoDocumentos,
    private readonly limites: AccesoResidenteDb,
    @Inject(TEXTOS_FIRMA) private readonly textos: CatalogoTextos,
  ) {}

  private get m() {
    return this.contexto.manager();
  }

  abrir(token: string, ip: string): Promise<RegistroDto> {
    return this.conRegistro(token, ip, (e) =>
      this.db.tramo(e)(async () => {
        const vista = await this.vista(e, token);
        await this.m.query('UPDATE enlaces_pre_registro SET abierto_en = now(), actualizado_en = now() WHERE id = $1 AND abierto_en IS NULL', [e.id]);
        return vista;
      }),
    );
  }

  datos({ token, ...d }: DatosRegistroDto, ip: string): Promise<RegistroDto> {
    return this.conRegistro(token, ip, async (e) => {
      await this.registro.guardarDatos(e, token, d);
      return this.ver(e, token);
    });
  }

  vehiculos({ token, vehiculos }: VehiculosRegistroDto, ip: string): Promise<RegistroDto> {
    return this.conRegistro(token, ip, async (e) => {
      await this.registro.guardarVehiculos(e, token, vehiculos);
      return this.ver(e, token);
    });
  }

  aviso(token: string, ip: string): Promise<TextoFirmaDto> {
    return this.conRegistro(token, ip, (e) => this.db.tramo(e)(async () => this.firmas.textoParaLeer(e.privadaId, (await this.registro.leer(e, token)).tipo, 'aviso_privacidad')));
  }

  firma(token: string, ip: string): Promise<FirmaRegistroDto> {
    return this.conRegistro(token, ip, async (e) => {
      await this.limitar(`registro:firma:${e.id}`, MAX_CODIGOS_FIRMA);
      const c = await this.registro.codigoDeFirma(e, token);
      return { token: c.token, venceEn: c.venceEn, documentos: c.documentos };
    });
  }

  terminar(token: string, ip: string): Promise<RegistroDto> {
    return this.conRegistro(token, ip, async (e) => {
      await this.registro.terminar(e, token);
      return this.ver(e, token);
    });
  }

  // --- subir ---

  /** Antes de leer el archivo: el enlace sirve, no ha terminado y le quedan archivos e intentos. `apartar` toma el lugar; si no hay, el intento no se le cuenta. */
  recibir<T>(token: string, ip: string, apartar: (e: EnlaceRegistro) => T): Promise<T> {
    return this.conRegistro(token, ip, async (e) => {
      const intentos = `registro:subir:${e.altaId}`;
      await this.limitar(intentos, MAX_INTENTOS_SUBIR);
      await this.db.tramo(e)(async () => {
        this.registro.exigirSinTerminar(await this.registro.leer(e, token));
        await this.registro.exigirLugar(e);
      });
      try {
        return apartar(e);
      } catch (x) {
        if (codigoDelError(x) === 'SUBIDAS_OCUPADAS') await this.limites.liberarLimite(intentos);
        throw x;
      }
    });
  }

  subir(e: EnlaceRegistro, token: string, ip: string, d: SubirRegistroDto, recibidos: Recibidos): Promise<RegistroDto> {
    return this.cuidar(ip, async () => {
      await this.registro.subir(e, token, d, recibidos);
      return this.ver(e, token);
    });
  }

  // --- lo que ve ---

  private ver(e: EnlaceRegistro, token: string): Promise<RegistroDto> {
    return this.db.tramo(e)(() => this.vista(e, token));
  }

  private async vista(e: EnlaceRegistro, token: string): Promise<RegistroDto> {
    const a = await this.registro.leer(e, token);
    const d = a.datos ?? {};
    const { nombre: privada } = await this.m.findOneByOrFail(Privada, { id: e.privadaId });
    const unidad = a.unidadId ? await this.m.findOneBy(Unidad, { id: a.unidadId, privadaId: e.privadaId }) : null;
    const requeridos = archivosRequeridos(a.tipo, a.tenencia);
    const subidos = (await this.m.find(DocumentoTitular, { where: { altaId: a.id, privadaId: e.privadaId, estado: 'en_espera' }, order: { creadoEn: 'ASC', id: 'ASC' } }))
      // Lo que subió de más (el contrato de quien ya no es inquilino) no se enseña ni se liga.
      .filter((x) => (requeridos as string[]).includes(x.clase));
    const { firmas, firmasPendientes } = await firmasDe(this.m, this.textos, quienDelAlta(a));
    return {
      estado: a.terminadoEn ? 'terminado' : 'llenando', privada, tipo: a.tipo as RegistroDto['tipo'], unidad: unidad?.clave ?? null, venceEn: a.expiraEn.toISOString(), paso: (await this.registro.paso(a)) ?? 'firmas',
      datos: {
        nombre: a.nombre, celular: d.celular ?? null, correo: d.correo ?? null, tenencia: a.tenencia, razonSocial: d.razonSocial ?? null, puesto: d.puesto ?? null, alumno: d.alumno ?? null, nivel: d.nivel ?? null, escuela: d.escuela ?? null,
      },
      vehiculos: d.vehiculos?.map(({ marcaModelo, placas }) => ({ marcaModelo, placas })) ?? null,
      documentos: {
        requeridos, faltan: archivosFaltantes(a.tipo, a.tenencia, subidos.map((x) => x.clase)),
        subidos: subidos.map((x) => ({ id: x.id, clase: x.clase as ClaseRequerida, origen: x.origen as 'pdf' | 'fotos', paginas: x.paginas, subidoEn: x.creadoEn.toISOString() })),
      },
      // Una por documento, en el orden en que se piden; la que hay que firmar otra vez va solo en las pendientes.
      firmas: CLASES_FIRMA.flatMap((clase) => {
        const f = firmasPendientes.some((x) => x.clase === clase) ? undefined : firmas.find((x) => x.clase === clase);
        return f ? [{ clase, titulo: f.titulo, firmadoEn: f.firmadoEn }] : [];
      }),
      firmasPendientes: firmasPendientes.map(({ clase, titulo, motivo }) => ({ clase, titulo, motivo })),
      codigo: a.terminadoEn ? await this.registro.codigo(e, token) : null,
    };
  }

  // --- la puerta ---

  /** Primero se resuelve el enlace: al que sirve solo lo detiene su propio tope. */
  private conRegistro<T>(token: string, ip: string, fn: (e: EnlaceRegistro) => Promise<T>): Promise<T> {
    return this.cuidar(ip, async () => {
      const e = await this.db.resolver(sha256(token));
      if (!e || !this.guardado.habilitado) throw noVigente();
      await this.limitar(`registro:enlace:${e.id}`, MAX_POR_ENLACE);
      return fn(e);
    });
  }

  /** Lo que no sirve cuenta contra su red y se contesta siempre igual y al mismo tiempo, también cuando ya se pasó del tope. */
  private async cuidar<T>(ip: string, fn: () => Promise<T>): Promise<T> {
    const inicio = performance.now();
    try {
      return await fn();
    } catch (x) {
      if (!(x instanceof ErrorApi) || PUBLICOS.has(codigoDelError(x) as string)) throw x;
      const tope = await this.limitar(`registro:fallo:${redDe(ip)}`, MAX_FALLOS_POR_RED).then(() => null, (y: unknown) => y);
      await esperar(Math.max(0, PISO_MS - (performance.now() - inicio)));
      throw tope ?? noVigente();
    }
  }

  private async limitar(llave: string, max: number): Promise<void> {
    const l = await this.limites.limite(llave, VENTANA, max, true);
    if (!l.permitido) throw new ErrorApi(429, 'DEMASIADOS_INTENTOS', 'Demasiados intentos. Espera unos minutos.', { detalles: { reintentarEn: l.reintentarEn } });
  }
}
