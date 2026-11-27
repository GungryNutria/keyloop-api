/**
 * Crea el primer operador SaaS (también en producción, donde `sembrar:f1` se niega).
 *
 *   OPERADOR_USUARIO=... OPERADOR_CONTRASENA=... DATABASE_URL_MIGRACIONES=... npm run crear-operador
 *
 * - Usuario y contraseña vienen del entorno, nunca de argumentos ni de logs; la contraseña lleva 12 caracteres como mínimo y se guarda con argon2id.
 * - Es idempotente: si el usuario ya existe, no lo cambia y avisa.
 * - Conecta con el mismo rol que las migraciones (`DATABASE_URL_MIGRACIONES`) y llama a `acceso_crear_operador`, que deja la bitácora.
 * - No crea empresas ni administradores: el operador los da de alta desde la app.
 */
import { hash } from '@node-rs/argon2';
import { Client } from 'pg';
import { REGEX_USUARIO } from './modulos/usuarios/usuarios.dto';

export const CONTRASENA_MINIMA = 12;

export type ResultadoOperador = 'creado' | 'existente';

export async function crearOperador(env: NodeJS.ProcessEnv): Promise<ResultadoOperador> {
  const usuario = (env.OPERADOR_USUARIO ?? '').trim().toLowerCase();
  const contrasena = env.OPERADOR_CONTRASENA ?? '';
  const url = env.DATABASE_URL_MIGRACIONES;
  if (!REGEX_USUARIO.test(usuario)) throw new Error('OPERADOR_USUARIO es obligatorio: minúsculas, números, punto, guion o guion bajo (3 a 50).');
  if (contrasena.length < CONTRASENA_MINIMA) throw new Error(`OPERADOR_CONTRASENA es obligatoria y lleva ${CONTRASENA_MINIMA} caracteres como mínimo.`);
  if (!url) throw new Error('Falta DATABASE_URL_MIGRACIONES.');

  const cliente = new Client({ connectionString: url });
  await cliente.connect();
  try {
    const { rows } = await cliente.query<{ creado: boolean }>('SELECT acceso_crear_operador($1, $2, $3) AS creado', [
      usuario,
      env.OPERADOR_NOMBRE?.trim() || 'Operador de la plataforma',
      await hash(contrasena),
    ]);
    return rows[0].creado ? 'creado' : 'existente';
  } finally {
    await cliente.end();
  }
}

if (require.main === module) {
  crearOperador(process.env)
    .then((r) => {
      console.log(r === 'creado' ? 'Operador creado.' : 'El usuario ya existe: no se cambió nada.');
    })
    .catch((e: Error) => {
      console.error(`No se pudo crear el operador: ${e.message}`);
      process.exit(1);
    });
}
