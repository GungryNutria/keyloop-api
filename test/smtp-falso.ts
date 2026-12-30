import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSecureContext, type SecureContext, TLSSocket } from 'node:tls';

/** Servidor SMTP falso en 127.0.0.1 para las pruebas: nada sale a internet. Su certificado se genera al vuelo (necesita `openssl`). */

export interface MensajeRecibido {
  de: string;
  para: string[];
  /** El mensaje tal cual llegó (encabezados y cuerpo). */
  datos: string;
}

export interface Comportamiento {
  /** No ofrece STARTTLS. */
  sinStartTls?: boolean;
  /** TLS desde el inicio (como el puerto 465). */
  tlsDirecto?: boolean;
  /** 535 a la contraseña. */
  rechazaClave?: boolean;
  /** El saludo no termina nunca, un renglón cada 50 ms. */
  goteaSaludo?: boolean;
  /** Recibe el mensaje completo y corta sin contestar. */
  cortaTrasDatos?: boolean;
  /** 550 al destinatario. */
  rechazaDestino?: boolean;
  /** Contesta esa orden con ese código en vez de aceptarla. */
  rechaza?: { orden: 'MAIL' | 'RCPT' | 'DATA'; codigo: number };
  /** Tras MAIL FROM contesta sin terminar nunca, un renglón cada 50 ms: la conexión nunca queda inactiva. */
  gotea?: boolean;
  /** No contesta a tiempo en esta etapa: la respuesta sale hasta `TARDA_MUDO_MS` después. `FIN` es la del mensaje ya recibido. */
  mudo?: 'EHLO' | 'STARTTLS' | 'AUTH' | 'MAIL' | 'RCPT' | 'DATA' | 'FIN';
}

export const TARDA_MUDO_MS = 900;

export interface SmtpFalso {
  puerto: number;
  ca: string;
  mensajes: MensajeRecibido[];
  /** Lo que mandó el cliente al autenticarse, y si ya iba cifrado. */
  autenticaciones: { cifrado: boolean; usuario: string; clave: string }[];
  comportamiento: Comportamiento;
  /** Conexiones que siguen abiertas. */
  abiertas: () => number;
  cerrar: () => Promise<void>;
}

function certificado(): { key: string; cert: string } {
  const dir = mkdtempSync(join(tmpdir(), 'smtp-falso-'));
  try {
    const [key, cert] = [join(dir, 'llave.pem'), join(dir, 'cert.pem')];
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=localhost', '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', key, '-out', cert], { stdio: 'ignore' });
    return { key: readFileSync(key, 'utf8'), cert: readFileSync(cert, 'utf8') };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function atender(falso: SmtpFalso, contexto: SecureContext, crudo: Socket): void {
  let socket: Socket = crudo;
  let cifrado = false;
  let pendiente = '';
  let datos: string | null = null;
  let mensaje: MensajeRecibido = { de: '', para: [], datos: '' };
  let goteo: NodeJS.Timeout | undefined;
  const decir = (linea: string) => void socket.write(`${linea}\r\n`);

  const cifrar = () => {
    crudo.removeAllListeners('data');
    socket = new TLSSocket(crudo, { isServer: true, secureContext: contexto });
    cifrado = true;
    escuchar();
  };

  const orden = (linea: string, tarde = false): void => {
    const etapa = datos === null ? linea.split(' ')[0].toUpperCase() : linea === '.' ? 'FIN' : null;
    if (!tarde && etapa === falso.comportamiento.mudo) return void setTimeout(() => orden(linea, true), TARDA_MUDO_MS).unref();
    if (datos !== null) {
      if (linea !== '.') {
        datos += `${linea}\r\n`;
        return;
      }
      falso.mensajes.push({ ...mensaje, datos });
      datos = null;
      if (falso.comportamiento.cortaTrasDatos) return void socket.destroy();
      return decir('250 aceptado');
    }
    const verbo = linea.split(' ')[0].toUpperCase();
    if (verbo === falso.comportamiento.rechaza?.orden) return decir(`${falso.comportamiento.rechaza.codigo} no se pudo`);
    if (verbo === 'EHLO') {
      decir('250-falso');
      if (!cifrado && !falso.comportamiento.sinStartTls) decir('250-STARTTLS');
      return decir('250 AUTH PLAIN');
    }
    if (verbo === 'STARTTLS') {
      if (falso.comportamiento.sinStartTls) return decir('502 no lo tengo');
      decir('220 adelante');
      return cifrar();
    }
    if (verbo === 'AUTH') {
      const [, usuario, clave] = Buffer.from(linea.split(' ')[2] ?? '', 'base64').toString().split('\0');
      falso.autenticaciones.push({ cifrado, usuario, clave });
      return decir(falso.comportamiento.rechazaClave ? '535 clave incorrecta' : '235 bien');
    }
    if (verbo === 'MAIL') {
      mensaje = { de: /<(.*)>/.exec(linea)?.[1] ?? '', para: [], datos: '' };
      if (falso.comportamiento.gotea) {
        goteo = setInterval(() => decir('250-sigo'), 50);
        return;
      }
      return decir('250 bien');
    }
    if (verbo === 'RCPT') {
      if (falso.comportamiento.rechazaDestino) return decir(`550 no existe ${/<.*>/.exec(linea)?.[0]}`);
      mensaje.para.push(/<(.*)>/.exec(linea)?.[1] ?? '');
      return decir('250 bien');
    }
    if (verbo === 'DATA') {
      datos = '';
      return decir('354 manda');
    }
    if (verbo === 'QUIT') return void socket.end('221 adios\r\n');
    decir('250 bien');
  };

  const escuchar = () => {
    socket.on('error', () => socket.destroy());
    socket.on('data', (x: Buffer) => {
      pendiente += x.toString();
      const lineas = pendiente.split('\r\n');
      pendiente = lineas.pop() as string;
      for (const l of lineas) orden(l);
    });
  };

  crudo.on('close', () => clearInterval(goteo));
  if (falso.comportamiento.tlsDirecto) cifrar();
  else escuchar();
  if (falso.comportamiento.goteaSaludo) goteo = setInterval(() => decir('220-sigo'), 50);
  else decir('220 falso');
}

export async function smtpFalso(): Promise<SmtpFalso> {
  const { key, cert } = certificado();
  const contexto = createSecureContext({ key, cert });
  const vivas = new Set<Socket>();
  const servidor: Server = createServer((socket) => {
    vivas.add(socket);
    socket.on('close', () => vivas.delete(socket));
    socket.on('error', () => socket.destroy());
    atender(falso, contexto, socket);
  });
  const falso: SmtpFalso = {
    puerto: 0,
    ca: cert,
    mensajes: [],
    autenticaciones: [],
    comportamiento: {},
    abiertas: () => vivas.size,
    cerrar: () =>
      new Promise((listo) => {
        for (const s of vivas) s.destroy();
        servidor.close(() => listo());
      }),
  };
  await new Promise<void>((listo) => servidor.listen(0, '127.0.0.1', listo));
  falso.puerto = (servidor.address() as AddressInfo).port;
  return falso;
}

/** El cuerpo y los encabezados sin la codificación de transporte, para buscar texto en ellos. */
export function legible(datos: string): string {
  const sinCortes = datos.replace(/=\r\n/g, '');
  return Buffer.from(sinCortes.replace(/=([0-9A-F]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16))), 'latin1').toString('utf8');
}
