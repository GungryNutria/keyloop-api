/**
 * Arranque de una instalación nueva (spec 003, T-40): en una base vacía y ya migrada crea la empresa InnovAccess, su primera
 * privada (con su serie de folios) y su primer administrador. Reemplaza al antiguo `crear-operador`.
 *
 *   read -rs ARRANQUE_CONTRASENA && export ARRANQUE_CONTRASENA   # sin eco: no queda en el historial
 *   node dist/arranque.js --privada "Mi Privada" --zona America/Monterrey --folio 1 --usuario admin
 *
 * - Cada dato viene como argumento (`--privada`, `--zona`, `--folio`, `--usuario`) o, si falta, de su variable de entorno
 *   (`ARRANQUE_PRIVADA`, `ARRANQUE_ZONA`, `ARRANQUE_FOLIO`, `ARRANQUE_USUARIO`).
 * - La contraseña (12 caracteres como mínimo, se guarda con argon2id) nunca va en argumentos: `ARRANQUE_CONTRASENA` o la primera línea de stdin.
 * - Se niega si ya existe una empresa y no cambia nada. No imprime la contraseña ni su hash.
 * - Conecta con el mismo rol que las migraciones (`DATABASE_URL_MIGRACIONES`) y hace todo en una sola transacción.
 */
import { hash } from '@node-rs/argon2';
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { REGEX_USUARIO } from './modulos/usuarios/usuarios.dto';

export const CONTRASENA_MINIMA = 12;
const TABLAS = ['empresas', 'privadas', 'series_folio', 'usuarios', 'bitacora'];
const OPCIONES = ['privada', 'zona', 'folio', 'usuario'] as const;

export interface ResultadoArranque {
  empresaId: string;
  privadaId: string;
  usuarioId: string;
}

/** `--clave valor` o `--clave=valor`; lo demás es un error. */
export function leerArgumentos(args: string[]): Partial<Record<(typeof OPCIONES)[number], string>> {
  const r: Record<string, string> = {};
  for (let i = 0; i < args.length; i++) {
    const m = /^--([a-z]+)(?:=(.*))?$/.exec(args[i]);
    if (!m || !(OPCIONES as readonly string[]).includes(m[1])) throw new Error(`Argumento desconocido: ${args[i]}. Opciones: ${OPCIONES.map((o) => `--${o}`).join(', ')}.`);
    const valor = m[2] ?? args[++i];
    if (valor === undefined) throw new Error(`Falta el valor de --${m[1]}.`);
    r[m[1]] = valor;
  }
  return r;
}

function zonaValida(zona: string): boolean {
  try {
    new Intl.DateTimeFormat('es-MX', { timeZone: zona });
    return true;
  } catch {
    return false;
  }
}

export async function arrancar(env: NodeJS.ProcessEnv, args: string[], contrasena: string): Promise<ResultadoArranque> {
  const a = leerArgumentos(args);
  const privada = (a.privada ?? env.ARRANQUE_PRIVADA ?? '').trim();
  const zona = (a.zona ?? env.ARRANQUE_ZONA ?? '').trim();
  const folio = Number(a.folio ?? env.ARRANQUE_FOLIO ?? '');
  const usuario = (a.usuario ?? env.ARRANQUE_USUARIO ?? '').trim().toLowerCase();
  const problemas: string[] = [];
  if (privada.length < 1 || privada.length > 100) problemas.push('nombre de la privada (--privada o ARRANQUE_PRIVADA, 1 a 100 caracteres)');
  if (!zona || !zonaValida(zona)) problemas.push('zona horaria IANA válida (--zona o ARRANQUE_ZONA, p. ej. America/Monterrey)');
  if (!Number.isInteger(folio) || folio < 1) problemas.push('folio inicial entero de 1 en adelante (--folio o ARRANQUE_FOLIO)');
  if (!REGEX_USUARIO.test(usuario)) problemas.push('usuario del administrador (--usuario o ARRANQUE_USUARIO: minúsculas, números, punto, guion o guion bajo, 3 a 50)');
  if (contrasena.length < CONTRASENA_MINIMA) problemas.push(`contraseña (ARRANQUE_CONTRASENA o stdin, ${CONTRASENA_MINIMA} caracteres como mínimo)`);
  if (!env.DATABASE_URL_MIGRACIONES) problemas.push('DATABASE_URL_MIGRACIONES');
  if (problemas.length) throw new Error(`Faltan o son inválidos:\n- ${problemas.join('\n- ')}`);

  const ids: ResultadoArranque = { empresaId: randomUUID(), privadaId: randomUUID(), usuarioId: randomUUID() };
  const claveHash = await hash(contrasena);
  const c = new Client({ connectionString: env.DATABASE_URL_MIGRACIONES });
  await c.connect();
  try {
    await c.query('BEGIN');
    // Con RLS forzado el dueño no ve ni escribe nada (las políticas son TO keyloop_app). Dentro de esta transacción se quita FORCE a las
    // tablas que se tocan, como hace la migración de empresa única, y se vuelve a poner antes del COMMIT; un fallo lo revierte todo.
    // El candado sobre `empresas` deja pasar a un solo arranque a la vez.
    for (const t of TABLAS) await c.query(`ALTER TABLE ${t} NO FORCE ROW LEVEL SECURITY`);
    const { rows } = await c.query<{ n: number }>('SELECT count(*)::int AS n FROM empresas');
    if (rows[0].n > 0) throw new Error(`Ya existe ${rows[0].n === 1 ? 'una empresa' : `${rows[0].n} empresas`}: el arranque solo sirve en una base vacía. No se cambió nada.`);
    await c.query('INSERT INTO empresas (id, nombre) VALUES ($1, $2)', [ids.empresaId, 'InnovAccess']);
    await c.query(
      'INSERT INTO privadas (id, empresa_id, nombre, organizacion_carga, zona_horaria, modalidad_cobro) VALUES ($1, $2, $3, $4, $5, $6)',
      [ids.privadaId, ids.empresaId, privada, privada.toUpperCase(), zona, 'por_tag'],
    );
    await c.query("INSERT INTO series_folio (privada_id, empresa_id, serie, siguiente) VALUES ($1, $2, 'ticket', $3)", [ids.privadaId, ids.empresaId, folio]);
    await c.query("INSERT INTO usuarios (id, empresa_id, usuario, nombre, rol, hash) VALUES ($1, $2, $3, 'Administrador', 'administrador', $4)", [ids.usuarioId, ids.empresaId, usuario, claveHash]);
    await c.query(
      "INSERT INTO bitacora (empresa_id, privada_id, usuario_id, entidad, entidad_id, accion, despues) VALUES ($1, NULL, $2, 'empresa', $3, 'arranque', $4::jsonb)",
      [ids.empresaId, ids.usuarioId, ids.empresaId, JSON.stringify({ privada, zonaHoraria: zona, folioInicial: folio, administrador: usuario })],
    );
    for (const t of TABLAS) await c.query(`ALTER TABLE ${t} FORCE ROW LEVEL SECURITY`);
    await c.query('COMMIT');
  } catch (e) {
    await c.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    await c.end();
  }
  return ids;
}

/** Con terminal: pide el texto sin eco (modo raw); Enter termina y Ctrl+C cancela. */
function leerSinEco(pregunta: string): Promise<string> {
  const entrada = process.stdin;
  return new Promise((resolve, reject) => {
    let texto = '';
    const fin = (): void => {
      entrada.off('data', alDato);
      entrada.setRawMode(false);
      entrada.pause();
      process.stderr.write('\n');
    };
    const alDato = (trozo: Buffer): void => {
      for (const c of trozo.toString('utf8')) {
        if (c === '\r' || c === '\n') {
          fin();
          return resolve(texto);
        }
        if (c === '\u0003') {
          fin();
          return reject(new Error('cancelado'));
        }
        if (c === '\u007f' || c === '\b') texto = texto.slice(0, -1);
        else texto += c;
      }
    };
    process.stderr.write(pregunta);
    entrada.setRawMode(true);
    entrada.resume();
    entrada.on('data', alDato);
  });
}

async function leerContrasena(env: NodeJS.ProcessEnv): Promise<string> {
  if (env.ARRANQUE_CONTRASENA) return env.ARRANQUE_CONTRASENA;
  if (process.stdin.isTTY) return leerSinEco('Contraseña del administrador: ');
  let texto = '';
  for await (const trozo of process.stdin) texto += trozo;
  return texto.split(/\r?\n/)[0];
}

if (require.main === module) {
  leerContrasena(process.env)
    .then((contrasena) => arrancar(process.env, process.argv.slice(2), contrasena))
    .then((r) => console.log(`Arranque listo: empresa InnovAccess (${r.empresaId}), privada ${r.privadaId} y administrador creados. Entra con ese usuario y su contraseña.`))
    .catch((e: Error) => {
      console.error(`No se pudo arrancar: ${e.message}`);
      process.exit(1);
    });
}
