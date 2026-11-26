// Pruebas de integración (necesitan Postgres): test/**/*.e2e-spec.ts
module.exports = {
  rootDir: '.',
  testMatch: ['<rootDir>/test/**/*.e2e-spec.ts'],
  transform: { '^.+\\.ts$': ['ts-jest', {}] },
  testEnvironment: 'node',
  passWithNoTests: true,
};
