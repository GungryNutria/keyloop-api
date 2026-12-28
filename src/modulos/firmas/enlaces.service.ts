import { Inject, Injectable } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { setTimeout as esperar } from 'node:timers/promises';
import { type CuerpoError, ErrorApi } from '../../comun/error-api';
import { redDe } from '../../comun/red';
import { type CatalogoTextos, sha256 } from '../../comun/textos-firma';
import { nombreIncompleto } from '../../core/firmas';
import { type ClaseFirma, firmaDocumentos } from '../../core/textos-firma';
import { AccesoResidenteDb } from '../../db/acceso-residente';
import { ContextoSolicitud } from '../../db/contexto-solicitud';
import { type EnlaceVigente, EnlacesFirmaDb } from '../../db/enlaces-firma';
import { Privada, type Titular } from '../../db/entidades';
import { BitacoraService } from '../bitacora/bitacora.service';
import type { FirmaPendienteDto } from '../documentos/documentos.dto';
import { GuardadoDocumentos } from '../documentos/guardado';
import type { EnlaceCreadoDto, FirmaCelularDto, FirmarEnCelularDto, TextoFirmaDto } from './firmas.dto';
import { type Firmante, FirmasService } from './firmas.service';
import { firmasDe } from './pendientes';
import { TEXTOS_FIRMA } from './textos.provider';

const VENTANA = 600;
/** Por red en 10 minutos. Holgado para varios clientes en el mismo wifi; quien falla mucho se detiene antes. */
const MAX_POR_RED = 120;
const MAX_FALLOS_POR_RED = 20;
/** Por código en 10 minutos: leer y firmar dos documentos usa unas seis. */
const MAX_POR_ENLACE = 60;
const MAX_FIRMAR_POR_ENLACE = 12;
/** Un código que no sirve se contesta siempre a este tiempo, cueste lo que cueste averiguarlo. */
const PISO_MS = 250;

const noVigente = () => new ErrorApi(410, 'ENLACE_NO_VIGENTE', 'Este código ya venció. Pide uno nuevo en la caja y vuelve a escanearlo.');
const noDisponible = () => new ErrorApi(409, 'DOCUMENTO_NO_DISPONIBLE', 'Ese documento no se puede firmar ahora.');
/** Lo que la página pública puede decir, y nunca con `detalles`. */
const PUBLICOS = new Set(['DATOS_CAMBIARON', 'DOCUMENTO_NO_VIGENTE', 'DOCUMENTO_NO_DISPONIBLE', 'LECTURA_INCOMPLETA', 'TRAZO_INVALIDO', 'YA_FIRMADO', 'ALMACEN_NO_DISPONIBLE']);

/**
 * La firma en el celular del cliente (spec 045, G5). La caja crea un código de un titular para todo lo que le falta firmar; el celular lo manda en el
 * cuerpo de cada petición, sin sesión. Es lo más expuesto del sistema: del token solo existe su huella, los ids salen de la base y no del cuerpo, lo
 * que no sirve se contesta igual y al mismo tiempo, y la firma pasa por el mismo camino que en la caja.
 */
@Injectable()
export class EnlacesFirmaService {
  constructor(
    private readonly contexto: ContextoSolicitud,
    private readonly db: EnlacesFirmaDb,
    private readonly limites: AccesoResidenteDb,
    private readonly firmas: FirmasService,
    private readonly guardado: GuardadoDocumentos,
    private readonly bitacora: BitacoraService,
    @Inject(TEXTOS_FIRMA) private readonly textos: CatalogoTextos,
  ) {}

  private get m() {
    return this.contexto.manager();
  }

  /** Lo que falta y sí se puede firmar. */
  private async pendientes(t: Titular): Promise<FirmaPendienteDto[]> {
    return (await firmasDe(this.m, this.textos, t)).firmasPendientes.filter((p) => p.faltanDatos.length === 0);
  }

  // --- caja ---

  async crear(titularId: string): Promise<EnlaceCreadoDto> {
    this.guardado.almacen();
    const { privadaActivaId, usuarioId, empresaId } = this.contexto.sesion();
    const privadaId = privadaActivaId as string;
    // Con el titular bloqueado: dos cajas a la vez no dejan dos códigos vivos.
    const t = await this.firmas.titular(privadaId, titularId, true);
    if (!firmaDocumentos(t.tipo)) throw new ErrorApi(422, 'DOCUMENTO_NO_APLICA', 'Ese documento no se le pide a esta persona.');
    const pendientes = await this.pendientes(t);
    if (pendientes.length === 0) throw new ErrorApi(409, 'NADA_POR_FIRMAR', 'No hay nada que esta persona pueda firmar ahora.');
    const token = randomBytes(32).toString('base64url');
    await this.m.query('UPDATE enlaces_firma SET cancelado_en = now(), actualizado_en = now(), actualizado_por = $3 WHERE privada_id = $1 AND titular_id = $2 AND cancelado_en IS NULL', [privadaId, titularId, usuarioId]);
    const [f]: { id: string; expira_en: Date }[] = await this.m.query(
      "INSERT INTO enlaces_firma (empresa_id, privada_id, titular_id, creado_por, token_sha256, expira_en) VALUES ($1, $2, $3, $4, $5, now() + interval '30 minutes') RETURNING id, expira_en",
      [empresaId, privadaId, titularId, usuarioId, sha256(token)],
    );
    await this.bitacora.registrar({ entidad: 'documento', entidadId: titularId, privadaId, accion: 'crear_codigo_firma', despues: { titularId, clases: pendientes.map((p) => p.clase) } });
    return { id: f.id, token, venceEn: f.expira_en.toISOString(), documentos: pendientes.map(({ clase, titulo }) => ({ clase, titulo })) };
  }

  // --- celular ---

  abrir(token: string, ip: string): Promise<FirmaCelularDto> {
    return this.conEnlace(token, ip, (e) =>
      this.db.tramo(e)(async () => {
        const vista = await this.vista(e);
        if (vista.documentos.length === 0) throw noVigente();
        await this.m.query('UPDATE enlaces_firma SET abierto_en = now(), actualizado_en = now() WHERE id = $1 AND abierto_en IS NULL', [e.id]);
        return vista;
      }),
    );
  }

  /** Deja anotado qué se mostró y con qué datos se imprimiría: el celular no los ve, así que se comparan aquí al firmar. */
  texto(token: string, clase: ClaseFirma, ip: string): Promise<TextoFirmaDto> {
    return this.conEnlace(token, ip, (e) =>
      this.db.tramo(e)(async () => {
        const pendientes = await this.pendientes(await this.firmas.titular(e.privadaId, e.titularId, false));
        if (pendientes.length === 0) throw noVigente();
        if (!pendientes.some((p) => p.clase === clase)) throw noDisponible();
        const { texto, impreso } = await this.firmas.textoConImpreso(e, e.titularId, clase);
        await this.m.query('UPDATE enlaces_firma SET leido = leido || jsonb_build_object($2::text, jsonb_build_object($3::text, $4::text)), actualizado_en = now() WHERE id = $1', [e.id, clase, texto.huella, impreso]);
        return texto;
      }),
    );
  }

  /** Repetir el mismo envío no firma otra vez, tampoco si era lo último que faltaba. */
  firmar(d: FirmarEnCelularDto, ip: string, navegador: string | undefined): Promise<FirmaCelularDto> {
    return this.conEnlace(d.token, ip, async (e) => {
      await this.limitar(`firma:firmar:${e.id}`, MAX_FIRMAR_POR_ENLACE);
      const tramo = this.db.tramo(e);
      const huella = sha256(d.token);
      const firmante: Firmante = {
        ...e, tramo, medio: 'celular',
        enlace: { id: e.id, ip, navegador: (navegador ?? '').replace(/[^\x20-\x7e]/g, '').slice(0, 300) || null, comprobar: (bloquea) => this.comprobar(e, huella, d.clase, d.huella, bloquea) },
      };
      try {
        await this.firmas.firmar(firmante, e.titularId, d);
      } catch (x) {
        // Ya no le falta nada: el código está usado, como al abrirlo.
        if (this.codigo(x) === 'YA_FIRMADO' && (await tramo(async () => (await this.vista(e)).documentos.length)) === 0) throw noVigente();
        throw x;
      }
      return tramo(() => this.vista(e));
    });
  }

  /**
   * En la misma transacción que la firma. Al bloquear, se toman el código y el usuario: si alguien lo canceló o desactivó al usuario mientras se generaba
   * el PDF, no hay firma. Quien alcanzó a mandarla a tiempo no la pierde por los segundos que tarda en guardarse. Devuelve la huella de los datos que se
   * iban a imprimir cuando se leyó ese texto, o nulo si no se leyó con este código.
   */
  private async comprobar(e: EnlaceVigente, tokenSha256: string, clase: ClaseFirma, huellaTexto: string, bloquea: boolean): Promise<string | null> {
    if (bloquea) {
      await this.m.query('SELECT 1 FROM enlaces_firma WHERE id = $1 FOR SHARE', [e.id]);
      await this.m.query('SELECT 1 FROM usuarios WHERE id = $1 FOR SHARE', [e.usuarioId]);
    }
    const [sigue]: unknown[] = await this.m.query("SELECT 1 FROM enlace_firma_resolver($1, interval '2 minutes')", [tokenSha256]);
    if (!sigue) throw noVigente();
    const [f]: { impreso: string | null }[] = await this.m.query('SELECT leido -> $2::text ->> $3::text AS impreso FROM enlaces_firma WHERE id = $1', [e.id, clase, huellaTexto]);
    return f?.impreso ?? null;
  }

  private async vista(e: EnlaceVigente): Promise<FirmaCelularDto> {
    const t = await this.firmas.titular(e.privadaId, e.titularId, false);
    const { nombre } = await this.m.findOneByOrFail(Privada, { id: e.privadaId });
    const [{ expira_en }]: { expira_en: Date }[] = await this.m.query('SELECT expira_en FROM enlaces_firma WHERE id = $1', [e.id]);
    return { nombre: nombreIncompleto(t.nombre), privada: nombre, venceEn: expira_en.toISOString(), documentos: (await this.pendientes(t)).map(({ clase, titulo, borrador }) => ({ clase, titulo, borrador })) };
  }

  /** Toda petición del celular pasa por aquí: límites, resolver el código y lo que se le puede decir. */
  private async conEnlace<T>(token: string, ip: string, fn: (e: EnlaceVigente) => Promise<T>): Promise<T> {
    const inicio = performance.now();
    const red = redDe(ip);
    // Primero lo que no depende del código: con la red detenida, uno bueno y uno malo contestan lo mismo.
    await this.limitar(`firma:fallo:${red}`, MAX_FALLOS_POR_RED, false);
    await this.limitar(`firma:red:${red}`, MAX_POR_RED);
    try {
      const e = await this.db.resolver(sha256(token));
      if (!e || !this.guardado.habilitado) throw noVigente();
      await this.limitar(`firma:enlace:${e.id}`, MAX_POR_ENLACE);
      return await fn(e);
    } catch (x) {
      const error = this.publico(x);
      if (this.codigo(error) === 'ENLACE_NO_VIGENTE') {
        await this.limites.limite(`firma:fallo:${red}`, VENTANA, MAX_FALLOS_POR_RED, true);
        await esperar(Math.max(0, PISO_MS - (performance.now() - inicio)));
      }
      throw error;
    }
  }

  private async limitar(llave: string, max: number, registrar = true): Promise<void> {
    const l = await this.limites.limite(llave, VENTANA, max, registrar);
    if (!l.permitido) throw new ErrorApi(429, 'DEMASIADOS_INTENTOS', 'Demasiados intentos. Espera unos minutos o firma en la caja.', { detalles: { reintentarEn: l.reintentarEn } });
  }

  private codigo(x: unknown): string | null {
    return x instanceof ErrorApi ? (x.getResponse() as CuerpoError).codigo : null;
  }

  private publico(x: unknown): unknown {
    if (!(x instanceof ErrorApi)) return x;
    const { codigo, mensaje } = x.getResponse() as CuerpoError;
    if (codigo === 'DEMASIADOS_INTENTOS') return x;
    if (PUBLICOS.has(codigo)) return new ErrorApi(x.getStatus(), codigo, mensaje);
    // Lo que diría algo de la privada; y lo demás (de baja, almacén apagado), como un código que ya no sirve.
    return codigo === 'FALTAN_DATOS_PRIVADA' || codigo === 'DOCUMENTO_NO_APLICA' ? noDisponible() : noVigente();
  }
}
