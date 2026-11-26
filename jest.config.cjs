// Pruebas unitarias y de módulo sin base de datos: src/**/*.spec.ts
module.exports = {
  rootDir: '.',
  testMatch: ['<rootDir>/src/**/*.spec.ts'],
  transform: { '^.+\\.ts$': ['ts-jest', {}] },
  testEnvironment: 'node',
  collectCoverageFrom: ['src/core/**/*.ts', '!src/core/**/*.spec.ts'],
};
