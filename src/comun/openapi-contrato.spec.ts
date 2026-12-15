// Guardián del contrato: toda propiedad que la API valida (class-validator) debe salir en el openapi.json commiteado, que es de
// donde keyloop-web genera sus tipos. El plugin de @nestjs/swagger omite propiedades sin avisar (p. ej. con
// `@Min(-Number.MAX_SAFE_INTEGER)`), y también avisa si se olvidó `npm run openapi:generar` tras agregar un campo.
import 'reflect-metadata';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getMetadataStorage } from 'class-validator';

interface Parametro { name: string; in: string }
interface Documento {
  paths: Record<string, Record<string, { parameters?: Parametro[] }>>;
  components: { schemas: Record<string, { properties?: Record<string, unknown> }> };
}

const raiz = join(__dirname, '..', '..');
const documento = JSON.parse(readFileSync(join(raiz, 'openapi.json'), 'utf8')) as Documento;
// Validan variables de entorno, no son contrato HTTP.
const fueraDelContrato = new Set([join(raiz, 'src', 'comun', 'config.ts')]);

/** Archivos de `src` (sin pruebas) que usan class-validator. */
function archivosConValidadores(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const ruta = join(dir, e.name);
    if (e.isDirectory()) return archivosConValidadores(ruta);
    const candidato = e.name.endsWith('.ts') && !e.name.endsWith('.spec.ts') && !fueraDelContrato.has(ruta);
    return candidato && readFileSync(ruta, 'utf8').includes("from 'class-validator'") ? [ruta] : [];
  });
}

/** Cada clase exportada con validadores: sus propiedades validadas (incluye las heredadas) y todos sus campos. */
function dtosValidados(): { nombre: string; validadas: string[]; campos: string[] }[] {
  return archivosConValidadores(join(raiz, 'src')).flatMap((archivo) =>
    Object.entries(jest.requireActual<Record<string, unknown>>(archivo)).flatMap(([nombre, valor]) => {
      if (typeof valor !== 'function') return [];
      const metadatos = getMetadataStorage().getTargetValidationMetadatas(valor, '', true, false);
      const validadas = [...new Set(metadatos.map((m) => m.propertyName))];
      if (!validadas.length) return [];
      const instancia = new (valor as new () => object)();
      return [{ nombre, validadas, campos: [...new Set([...Object.keys(instancia), ...validadas])].sort() }];
    }));
}

/** Los nombres (ordenados) de los parámetros de query de cada operación. */
const consultas = Object.values(documento.paths).flatMap((ruta) =>
  Object.values(ruta).map((op) => (op.parameters ?? []).filter((p) => p.in === 'query').map((p) => p.name).sort().join(',')));

describe('openapi.json publica todo lo que la API valida', () => {
  const dtos = dtosValidados();

  it('encuentra los DTO de entrada', () => {
    expect(dtos.length).toBeGreaterThan(50);
  });

  it.each(dtos.map((d) => [d.nombre, d] as const))('%s', (nombre, { validadas, campos }) => {
    const esquema = documento.components.schemas[nombre];
    if (esquema) {
      // Body (o DTO anidado): sus propiedades en components.schemas.
      expect(validadas.filter((p) => !(p in (esquema.properties ?? {})))).toEqual([]);
    } else {
      // Query: alguna operación tiene exactamente sus campos como parámetros (si el plugin omitiera uno, no cuadra).
      expect(consultas).toContain(campos.join(','));
    }
  });
});
