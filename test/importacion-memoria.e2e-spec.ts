import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { libroCompleto } from '../perf/memoria-importacion';

/**
 * Guarda contra la regresión que tumbó la API: leer un libro de ~162 mil filas en un proceso con el heap limitado a 192 MB. El límite lo
 * pone V8, así que no depende de la carga del runner. Medido con este mismo libro: pasa desde 96 MB; el lector que cargaba el libro
 * entero muere todavía con 256. El flujo completo en un contenedor de 384 MB lo revisa `.github/workflows/memoria.yml`.
 */
describe('memoria al leer una importación grande', () => {
  it('lee ~162 mil filas con 192 MB de heap', async () => {
    const { archivo, celdas, tags } = await libroCompleto();
    const carpeta = mkdtempSync(join(tmpdir(), 'keyloop-memoria-'));
    try {
      const ruta = join(carpeta, 'libro.xlsx');
      writeFileSync(ruta, archivo);
      const programa = `require(process.argv[1]).leerArchivo(require('node:fs').readFileSync(process.argv[2]), 'libro.xlsx').then((f) => console.log(f.length))`;
      const { stdout } = await promisify(execFile)(process.execPath, ['--max-old-space-size=192', '-e', programa, resolve('dist/modulos/importacion/plantilla.js'), ruta]);
      expect(Number(stdout)).toBe(22 + 3491 + 7167 + tags + celdas);
    } finally {
      rmSync(carpeta, { recursive: true, force: true });
    }
  }, 180_000);
});
