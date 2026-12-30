// SOLO en las ramas `prueba/conjunto-*`: un S3 de mentira, en memoria, para arrancar con las variables de producción. No comprueba la firma AWS4.
import { readFileSync } from 'node:fs';
import { createServer } from 'node:https';
const [cert, key] = process.argv.slice(2);
const archivos = new Map();
createServer({ cert: readFileSync(cert), key: readFileSync(key) }, (q, r) => {
  const partes = [];
  q.on('data', (x) => partes.push(x)).on('end', () => {
    if (q.method === 'PUT') archivos.set(q.url, Buffer.concat(partes));
    const dato = archivos.get(q.url);
    if (q.method === 'DELETE') archivos.delete(q.url);
    r.writeHead(q.method === 'DELETE' ? 204 : dato ? 200 : 404).end(q.method === 'GET' ? dato : undefined);
  });
}).listen(9443, () => console.log('almacén de mentira en 9443'));
