import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';

const mensajeBase =
  'Los servicios acceden a la base solo con el contexto por request (src/db/); ver plan.md, Contexto por request.';

export default tseslint.config(
  { ignores: ['dist/**', 'coverage/**', 'node_modules/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  { languageOptions: { globals: { ...globals.node, ...globals.jest } } },
  { rules: { '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }] } },

  // Una sola vía de acceso a la base: fuera de src/db/ no se usa @InjectRepository,
  // dataSource.manager ni dataSource.query (usarían otra conexión sin contexto de RLS).
  {
    files: ['src/**/*.ts'],
    ignores: ['src/db/**', 'src/core/**'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: '@nestjs/typeorm',
              importNames: ['InjectRepository', 'InjectDataSource', 'InjectEntityManager', 'getRepositoryToken'],
              message: mensajeBase,
            },
          ],
        },
      ],
      'no-restricted-syntax': [
        'error',
        {
          selector:
            "MemberExpression[property.name=/^(manager|query)$/]:matches([object.name=/^(dataSource|ds)$/i], [object.property.name=/^(dataSource|ds)$/i])",
          message: mensajeBase,
        },
      ],
    },
  },

  // Núcleo puro: src/core solo importa archivos de src/core (sin I/O, sin red, sin Nest).
  // Los tests (*.spec.ts) quedan fuera para poder importar jest.
  {
    files: ['src/core/**/*.ts'],
    ignores: ['src/core/**/*.spec.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex: '^(?!\\./).*',
              message:
                'src/core es puro: solo puede importar archivos de src/core (nada de pg, typeorm, @nestjs/*, node:fs, red ni otras capas).',
            },
          ],
        },
      ],
      'no-restricted-globals': [
        'error',
        { name: 'process', message: 'src/core es puro: no lee el entorno.' },
        { name: 'fetch', message: 'src/core es puro: no usa la red.' },
        { name: 'require', message: 'src/core es puro: solo import estático de archivos de src/core.' },
      ],
    },
  },
);
