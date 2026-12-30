/**
 * Cliente mínimo de correo por SMTP (spec 051, E4), con `nodemailer`. Como `whatsapp.ts`: no lanza ni escribe al log, devuelve el resultado y el
 * llamador decide. No reintenta. TLS obligatorio y certificado válido.
 */

import { PassThrough } from 'node:stream';

export interface ConfigCorreo {
  host: string;
  puerto: number;
  /** TLS desde el inicio (465). Si no, se exige STARTTLS antes de mandar la contraseña. */
  tlsDirecto: boolean;
  usuario: string;
  clave: string;
  remitente: string;
  responderA: string;
}

export interface Correo {
  para: string;
  asunto: string;
  texto: string;
  html: string;
}

/** `noSalio`: es seguro que el mensaje no se entregó (falló al conectar, cifrar o autenticar). En duda, falso. */
export type ResultadoCorreo = { ok: true } | { ok: false; motivo: string; noSalio: boolean };

/** Nulo si el envío está apagado. */
export const ENVIADOR_CORREO = Symbol('ENVIADOR_CORREO');
export type EnviadorCorreo = (c: Correo) => Promise<ResultadoCorreo>;

/** Para conectar y recibir el saludo. */
export const CONEXION_CORREO_MS = 10_000;
/** De principio a fin: pasado esto se corta la conexión. */
export const PLAZO_CORREO_MS = 15_000;
export const NOMBRE_REMITENTE = 'InnovAccess';

/** `ca` y `plazoMs` solo los cambian las pruebas (servidor falso con certificado propio). */
export async function enviarCorreo(c: ConfigCorreo, m: Correo, { ca, plazoMs = PLAZO_CORREO_MS }: { ca?: string; plazoMs?: number } = {}): Promise<ResultadoCorreo> {
  let entregando = false;
  try {
    const { createTransport } = await import('nodemailer');
    const transporte = createTransport({
      host: c.host,
      port: c.puerto,
      secure: c.tlsDirecto,
      requireTLS: true,
      auth: { user: c.usuario, pass: c.clave },
      tls: { minVersion: 'TLSv1.2', ...(ca ? { ca } : {}) },
      connectionTimeout: CONEXION_CORREO_MS,
      greetingTimeout: CONEXION_CORREO_MS,
      socketTimeout: plazoMs,
      dnsTimeout: CONEXION_CORREO_MS,
    });
    // nodemailer solo lee el mensaje ya conectado, cifrado y autenticado: desde ahí no se puede asegurar que no salió.
    transporte.use('stream', (correo, sigue) => {
      correo.message.transform(() => {
        entregando = true;
        return new PassThrough();
      });
      sigue();
    });
    await transporte.sendMail({
      from: { name: NOMBRE_REMITENTE, address: c.remitente },
      // Como objeto: la dirección no se vuelve a interpretar como una lista.
      to: { name: '', address: m.para },
      replyTo: c.responderA,
      subject: m.asunto,
      text: m.texto,
      html: m.html,
      headers: { 'Auto-Submitted': 'auto-generated' },
      signal: AbortSignal.timeout(plazoMs),
    });
    return { ok: true };
  } catch (e) {
    const motivo = motivoDe(e);
    // Cortado por el plazo no se sabe dónde iba.
    return { ok: false, motivo, noSalio: !entregando && !motivo.startsWith('EABORT') };
  }
}

/** Solo el código del fallo y el número del servidor: el mensaje del error puede llevar la dirección o el usuario. */
function motivoDe(e: unknown): string {
  const { code, responseCode } = (e ?? {}) as { code?: unknown; responseCode?: unknown };
  const codigo = typeof code === 'string' && /^[A-Z_]{2,40}$/.test(code) ? code : 'ERROR';
  return typeof responseCode === 'number' ? `${codigo} (${responseCode})` : codigo;
}
