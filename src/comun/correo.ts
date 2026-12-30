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

/** `noSalio`: el mensaje no llegó a transmitirse ni rechazaron en definitivo al destinatario; el intento no cuenta a la dirección. En duda, falso. */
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
    // nodemailer solo conecta el mensaje a la red cuando el servidor acepta recibirlo (354 a DATA): desde ahí no se puede asegurar que no salió.
    // Antes de eso, al cortar cierra la conexión y ya no escribe nada en ella, así que el mensaje tampoco puede salir tarde.
    transporte.use('stream', (correo, sigue) => {
      correo.message.processFunc((entrada) => {
        const salida = new PassThrough();
        const conectar = salida.pipe.bind(salida);
        salida.pipe = (destino, opciones) => {
          entregando = true;
          return conectar(destino, opciones);
        };
        entrada.on('error', (e) => salida.destroy(e));
        entrada.pipe(salida);
        return salida;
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
    // Sin transmitirse, solo cuenta que rechacen en definitivo al destinatario: un 4xx es temporal y lo demás es nuestro.
    return { ok: false, motivo, noSalio: !entregando && !rechazaElDestinatario(e) };
  }
}

/** Un 5xx a `RCPT TO`, según el comando que nodemailer anota en el error (también `EENVELOPE` para `MAIL FROM` y `DATA`). */
function rechazaElDestinatario(e: unknown): boolean {
  const { command, responseCode } = (e ?? {}) as { command?: unknown; responseCode?: unknown };
  return command === 'RCPT TO' && typeof responseCode === 'number' && responseCode >= 500;
}

/** Solo el código del fallo y el número del servidor: el mensaje del error puede llevar la dirección o el usuario. */
function motivoDe(e: unknown): string {
  const { code, responseCode } = (e ?? {}) as { code?: unknown; responseCode?: unknown };
  const codigo = typeof code === 'string' && /^[A-Z_]{2,40}$/.test(code) ? code : 'ERROR';
  return typeof responseCode === 'number' ? `${codigo} (${responseCode})` : codigo;
}
