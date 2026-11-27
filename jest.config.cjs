// Pruebas unitarias y de módulo sin base de datos: src/**/*.spec.ts
module.exports = {
  rootDir: '.',
  testMatch: ['<rootDir>/src/**/*.spec.ts', '<rootDir>/scripts/**/*.spec.ts'],
  transform: { '^.+\\.ts$': ['ts-jest', {}] },
  testEnvironment: 'node',
  coverageThreshold: { "./src/core/": { statements: 95, branches: 95, functions: 95, lines: 95 } },
  collectCoverageFrom: ['src/core/**/*.ts', '!src/core/**/*.spec.ts'],
};
