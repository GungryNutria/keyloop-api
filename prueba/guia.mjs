// SOLO en las ramas `prueba/conjunto-*`: imprime los bloques `bash` de una sección de scripts/regreso-041-045.md, precedidos por los `export` de la
// preparación, para ejecutar en CI los comandos tal como están escritos en la guía.
//   node prueba/guia.mjs "1.3" keyloop | docker exec -i kl-db bash
import { readFileSync } from 'node:fs';

const [seccion, bd] = process.argv.slice(2);
const bloques = {};
let titulo = '';
let dentro = null;
for (const linea of readFileSync('scripts/regreso-041-045.md', 'utf8').split(/\r?\n/)) {
  if (dentro === null && /^##+ /.test(linea)) titulo = linea.replace(/^#+ /, '');
  else if (dentro === null && /^\s*```bash$/.test(linea)) dentro = [];
  else if (dentro !== null && /^\s*```$/.test(linea)) {
    (bloques[titulo] ??= []).push(dentro.join('\n'));
    dentro = null;
  } else if (dentro !== null) dentro.push(linea);
}
const de = (inicio) => {
  const t = Object.keys(bloques).find((x) => x.startsWith(inicio));
  if (!t) throw new Error(`La guía no tiene bloques en «${inicio}»`);
  return bloques[t];
};
console.log(['set -e', ...de('Preparación').map((b) => b.replace('nombre_de_la_base', bd)), ...de(seccion)].join('\n'));
