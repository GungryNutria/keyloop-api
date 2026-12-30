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
import { Privada, Titular } from '../../db/entidades';
import { AltasEnEsperaService } from '../altas-en-espera/altas-en-espera.service';
import { BitacoraService } from '../bitacora/bitacora.service';
import type { FirmaPendienteDto } from '../documentos/documentos.dto';
import { GuardadoDocumentos } from '../documentos/guardado';
import { candadoCodigos } from './codigos';
import type { EnlaceCreadoDto, FirmaCelularDto, FirmarEnCelularDto, TextoFirmaDto } from './firmas.dto';
import { type Firmante, FirmasService } from './firmas.service';
import { firmasDe } from './pendientes';
import { duenoDe, idDe, type Persona, type QuienFirma, suyo } from './persona';
import { TEXTOS_FIRMA } from './textos.provider';

const VENTANA = 600;
/** Por red en 10 minutos, y solo cuenta lo que no sirve: quien trae un código bueno nunca paga por los demás de su wifi. */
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
 * La firma en el celular del cliente (spec 045, G5). La caja crea un código de un titular o de un alta en
 * espera (spec 050, F2) para todo lo que le falta firmar; el celular lo manda en el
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
    private readonly altas: AltasEnEsperaService,
    @Inject(TEXTOS_FIRMA) private readonly textos: CatalogoTextos,
  ) {}

  private get m() {
    return this.contexto.manager();
  }

  /** Lo que falta firmar. */
  private async pendientes(t: QuienFirma): Promise<FirmaPendienteDto[]> {
    return (await firmasDe(this.m, this.textos, t)).firmasPendientes;
  }

  // --- caja ---

  /** Sin sesión lo pide la persona desde su pre-registro (spec 051), a nombre de quien le dio el QR: quien llama ya comprobó ese enlace en la misma transacción. */
  async crear(persona: Persona): Promise<EnlaceCreadoDto> {
    this.guardado.almacen();
    const [privadaId, empresaId, usuarioId] = [this.contexto.privadaActiva(), this.contexto.empresaActiva(), this.contexto.autor().usuarioId as string];
    const sesion = this.contexto.sesionOpcional();
    // Mientras se le quita el acceso a un usuario no nace ningún código suyo: se espera, y aquí se ve si todavía puede.
    await candadoCodigos(this.m, usuarioId);
    if (sesion) await this.exigirQuePueda(usuarioId, sesion.sesionId, privadaId);
    // Con el titular o la ancla bloqueados: dos cajas a la vez no dejan dos códigos vivos.
    const t = await this.firmas.quien(privadaId, persona, true);
    if (!firmaDocumentos(t.tipo)) throw new ErrorApi(422, 'DOCUMENTO_NO_APLICA', 'Ese documento no se le pide a esta persona.');
    const pendientes = await this.pendientes(t);
    if (pendientes.length === 0) throw new ErrorApi(409, 'NADA_POR_FIRMAR', 'No hay nada que esta persona pueda firmar ahora.');
    const token = randomBytes(32).toString('base64url');
    await this.m.query(`UPDATE enlaces_firma SET cancelado_en = now(), actualizado_en = now(), actualizado_por = $3 WHERE privada_id = $1 AND ${suyo(persona, 2)} AND cancelado_en IS NULL`, [privadaId, idDe(persona), usuarioId]);
    const [f]: { id: string; expira_en: Date }[] = await this.m.query(
      // El de un alta no dura más que ella (LEAST ignora el nulo de un titular).
      `INSERT INTO enlaces_firma (empresa_id, privada_id, titular_id, alta_id, creado_por, token_sha256, expira_en)
       VALUES ($1, $2, $3, $4, $5, $6, LEAST(now() + interval '30 minutes', (SELECT a.expira_en FROM altas_en_espera a WHERE a.id = $4))) RETURNING id, expira_en`,
      [empresaId, privadaId, persona.titularId ?? null, persona.altaId ?? null, usuarioId, sha256(token)],
    );
    await this.bitacora.registrar({ entidad: 'documento', entidadId: idDe(persona) as string, privadaId, accion: 'crear_codigo_firma', despues: { ...duenoDe(persona), clases: pendientes.map((p) => p.clase) } });
    return { id: f.id, token, venceEn: f.expira_en.toISOString(), documentos: pendientes.map(({ clase, titulo }) => ({ clase, titulo })) };
  }

  /** La sesión pudo cerrarse después de que la petición la comprobó. */
  private async exigirQuePueda(usuarioId: string, sesionId: string, privadaId: string): Promise<void> {
    const [puede]: unknown[] = await this.m.query(
      `SELECT 1 FROM usuarios u JOIN sesiones s ON s.usuario_id = u.id AND s.id = $2
       WHERE u.id = $1 AND u.activo AND (u.rol = 'administrador' OR EXISTS (SELECT 1 FROM usuario_privadas p WHERE p.usuario_id = u.id AND p.privada_id = $3))`, [usuarioId, sesionId, privadaId],
    );
    if (!puede) throw new ErrorApi(401, 'NO_AUTENTICADO', 'Inicia sesión para continuar.');
  }

  /** Cancela el código vivo sin crear otro. Sin ninguno no hace nada. También con el titular de baja o el alta vencida. */
  async cancelar(persona: Persona): Promise<void> {
    const { privadaActivaId: privadaId, usuarioId } = this.contexto.sesion();
    if (persona.altaId) await this.altas.vigente(privadaId as string, persona.altaId, false, true);
    else if (!(await this.m.existsBy(Titular, { id: persona.titularId, privadaId: privadaId as string }))) throw new ErrorApi(404, 'NO_ENCONTRADO', 'No se encontró lo que buscas.');
    const vivo = `privada_id = $1 AND ${suyo(persona, 2)} AND cancelado_en IS NULL`;
    const [f]: unknown[] = await this.m.query(`SELECT 1 FROM enlaces_firma WHERE ${vivo} FOR NO KEY UPDATE`, [privadaId, idDe(persona)]);
    if (!f) return;
    await this.m.query(`UPDATE enlaces_firma SET cancelado_en = now(), actualizado_en = now(), actualizado_por = $3 WHERE ${vivo}`, [privadaId, idDe(persona), usuarioId]);
    await this.bitacora.registrar({ entidad: 'documento', entidadId: idDe(persona) as string, privadaId, accion: 'cancelar_codigo_firma', despues: duenoDe(persona) });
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
        const pendientes = await this.pendientes(await this.firmas.quien(e.privadaId, e.persona, false));
        if (pendientes.length === 0) throw noVigente();
        if (!pendientes.some((p) => p.clase === clase)) throw noDisponible();
        const { texto, huellaImpreso } = await this.firmas.textoConHuella(e, e.persona, clase);
        await this.m.query('UPDATE enlaces_firma SET leido = leido || jsonb_build_object($2::text, jsonb_build_object($3::text, $4::text)), actualizado_en = now() WHERE id = $1', [e.id, clase, texto.huella, huellaImpreso]);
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
        if (e.terminado) throw noVigente();
        await this.firmas.firmar(firmante, e.persona, d);
      } catch (x) {
        const codigo = this.codigo(x);
        if (codigo !== 'YA_FIRMADO' && codigo !== 'ENLACE_NO_VIGENTE') throw x;
        // El último envío, repetido porque se perdió la respuesta o llegó dos veces: ya está hecho.
        if (await tramo(() => this.yaHecho(e, d))) return tramo(() => this.vista(e, true));
        // Ya no le falta nada: el código está usado, como al abrirlo.
        if (codigo === 'YA_FIRMADO' && (await tramo(async () => (await this.vista(e)).documentos.length)) === 0) throw noVigente();
        throw x;
      }
      return tramo(() => this.vista(e));
    }, true);
  }

  /** Si ese mismo envío, con este código, fue el que terminó. */
  private async yaHecho(e: EnlaceVigente, d: FirmarEnCelularDto): Promise<boolean> {
    const huella = this.firmas.huellaEnvio(d);
    const filas: unknown[] = huella === null ? [] : await this.m.query(
      `SELECT 1 FROM firmas_titular f JOIN documentos_titular d ON d.id = f.documento_id JOIN enlaces_firma e ON e.id = f.enlace_id
       WHERE e.id = $1 AND e.terminado_en IS NOT NULL AND f.clase = $2 AND d.huella = $3`, [e.id, d.clase, huella],
    );
    return filas.length > 0;
  }

  /**
   * En la misma transacción que la firma. Al bloquear, se toman el código y el usuario: si alguien lo canceló o desactivó al usuario mientras se generaba
   * el PDF, no hay firma. Quien alcanzó a mandarla a tiempo no la pierde por los segundos que tarda en guardarse. Devuelve la huella de los datos que se
   * iban a imprimir cuando se leyó ese texto, o nulo si no se leyó con este código.
   */
  private async comprobar(e: EnlaceVigente, tokenSha256: string, clase: ClaseFirma, huellaTexto: string, bloquea: boolean): Promise<string | null> {
    if (bloquea) {
      await this.m.query('SELECT 1 FROM enlaces_firma WHERE id = $1 FOR NO KEY UPDATE', [e.id]);
      await this.m.query('SELECT 1 FROM usuarios WHERE id = $1 FOR SHARE', [e.usuarioId]);
    }
    const [sigue]: unknown[] = await this.m.query("SELECT 1 FROM enlace_firma_resolver($1, interval '2 minutes') WHERE NOT terminado", [tokenSha256]);
    if (!sigue) throw noVigente();
    const [f]: { impreso: string | null }[] = await this.m.query('SELECT leido -> $2::text ->> $3::text AS impreso FROM enlaces_firma WHERE id = $1', [e.id, clase, huellaTexto]);
    return f?.impreso ?? null;
  }

  private async vista(e: EnlaceVigente, terminado = false): Promise<FirmaCelularDto> {
    const t = await this.firmas.quien(e.privadaId, e.persona, false);
    const { nombre } = await this.m.findOneByOrFail(Privada, { id: e.privadaId });
    const [{ expira_en }]: { expira_en: Date }[] = await this.m.query('SELECT expira_en FROM enlaces_firma WHERE id = $1', [e.id]);
    return { nombre: nombreIncompleto(t.nombre), privada: nombre, venceEn: expira_en.toISOString(), documentos: terminado ? [] : (await this.pendientes(t)).map(({ clase, titulo, borrador }) => ({ clase, titulo, borrador })) };
  }

  /**
   * Toda petición del celular pasa por aquí. Primero se resuelve el código: al que sirve solo lo detiene su propio tope; lo que no sirve cuenta contra su
   * red y se contesta siempre igual y al mismo tiempo, también cuando ya se pasó del tope.
   */
  private async conEnlace<T>(token: string, ip: string, fn: (e: EnlaceVigente) => Promise<T>, terminado = false): Promise<T> {
    const inicio = performance.now();
    try {
      const e = await this.db.resolver(sha256(token));
      if (!e || !this.guardado.habilitado || (e.terminado && !terminado)) throw noVigente();
      await this.limitar(`firma:enlace:${e.id}`, MAX_POR_ENLACE);
      return await fn(e);
    } catch (x) {
      const error = this.publico(x);
      if (this.codigo(error) !== 'ENLACE_NO_VIGENTE') throw error;
      const tope = await this.limitar(`firma:fallo:${redDe(ip)}`, MAX_FALLOS_POR_RED).then(() => null, (y: unknown) => y);
      await esperar(Math.max(0, PISO_MS - (performance.now() - inicio)));
      throw tope ?? error;
    }
  }

  private async limitar(llave: string, max: number): Promise<void> {
    const l = await this.limites.limite(llave, VENTANA, max, true);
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
    // Lo que diría algo de la persona; y lo demás (de baja, almacén apagado), como un código que ya no sirve.
    return codigo === 'DOCUMENTO_NO_APLICA' ? noDisponible() : noVigente();
  }
}
