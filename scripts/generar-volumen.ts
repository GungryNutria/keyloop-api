/**
 * Volumen de referencia de RNF-9, todo sintético: 6,000 titulares, 6,000 unidades, 15,000 TAGs (2xxxxxxx),
 * 6,000 vehículos y 100,000 tickets con su renglón repartidos en 5 años, más 3,340 gastos del 1 ene al 30 nov 2026 (10 por día,
 * spec 012 D-6), en una empresa nueva ("Volumen Demo").
 * Se niega con APP_ENV=production. Uso:
 *   DATABASE_URL=... DATABASE_URL_MIGRACIONES=... APP_ENV=development \
 *   npx ts-node --transpile-only scripts/generar-volumen.ts [--muestra perf/muestra.json]
 * Usuarios: admin.volumen, super.volumen (supervisor, para el reporte y el corte), caja.volumen, caja2.volumen y caja3.volumen
 * (contraseña `demo-volumen-no-real`).
 * `DATABASE_URL_MIGRACIONES` se usa solo para `ANALYZE` (el autovacuum lo haría en segundos).
 */
import 'reflect-metadata';
import { hash } from '@node-rs/argon2';
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { DataSource } from 'typeorm';
import { conContexto } from '../src/db/contexto';
import { ENTIDADES, Empresa, Privada, SerieFolio, Tarifa, Usuario, UsuarioPrivada } from '../src/db/entidades';
import { NombresSnake } from '../src/db/nombres-snake';

const TITULARES = 6000;
const TAGS = 15000;
const TICKETS = 100000;
/** Gastos del año del reporte (D-6): 10 por día del 1 ene al 30 nov 2026. */
const GASTOS_POR_DIA = 10;
const DIAS_GASTOS = 334;
const GASTOS = GASTOS_POR_DIA * DIAS_GASTOS;
export const PASSWORD_VOLUMEN = 'demo-volumen-no-real';

function ds(url: string): DataSource {
  return new DataSource({ type: 'postgres', url, entities: ENTIDADES, namingStrategy: new NombresSnake(), uuidExtension: 'pgcrypto', installExtensions: false, synchronize: false });
}

async function analizar(url: string | undefined, tablas: string[]): Promise<void> {
  if (!url) return;
  const dueno = ds(url);
  await dueno.initialize();
  for (const t of tablas) await dueno.query(`ANALYZE ${t}`);
  await dueno.destroy();
}

async function main(): Promise<void> {
  if (process.env.APP_ENV === 'production') {
    console.error('generar-volumen se niega a correr con APP_ENV=production.');
    process.exit(1);
  }
  const urlDueno = process.env.DATABASE_URL_MIGRACIONES;
  const i = process.argv.indexOf('--muestra');
  const archivoMuestra = i >= 0 ? process.argv[i + 1] : undefined;
  const app = ds(process.env.DATABASE_URL as string);
  await app.initialize();
  const empresaId = randomUUID();
  const privadaId = randomUUID();
  const tarifaId = randomUUID();
  const hashPass = await hash(PASSWORD_VOLUMEN);
  const usuarios: Record<string, string> = {};
  const t0 = Date.now();
  const lap = (x: string) => console.log(`${x}: ${((Date.now() - t0) / 1000).toFixed(1)} s`);

  await conContexto(app, { empresaId, privadas: [privadaId], rol: 'administrador' }, async (m) => {
    await m.insert(Empresa, { id: empresaId, nombre: 'Volumen Demo' });
    await m.insert(Privada, { id: privadaId, empresaId, nombre: 'Demo Volumen', organizacionCarga: 'VOL' });
    await m.insert(SerieFolio, { privadaId, empresaId, serie: 'ticket', siguiente: TICKETS + 1 });
    await m.insert(Tarifa, {
      id: tarifaId, empresaId, privadaId, vigenteDesde: '2020-01-01', mensualResidente: 9000, mensualProveedor: 11500, mensualPersonalEspecial: 0, cicloEscolar: 20000,
      nuevoTag: 20000, reposicion: 15000, portaTag: 3000, anualidadMesesCobrados: 12, ivaBp: 1600,
    });
    usuarios['admin.volumen'] = randomUUID();
    await m.insert(Usuario, { id: usuarios['admin.volumen'], empresaId, usuario: 'admin.volumen', nombre: 'Admin Volumen', rol: 'administrador', hash: hashPass });
  });

  const ctx = { empresaId, privadas: [privadaId], privadaId, rol: 'administrador' as const };
  await conContexto(app, ctx, async (m) => {
    for (const [u, rol] of [['caja.volumen', 'cajero'], ['caja2.volumen', 'cajero'], ['caja3.volumen', 'cajero'], ['super.volumen', 'supervisor']] as const) {
      usuarios[u] = randomUUID();
      await m.insert(Usuario, { id: usuarios[u], empresaId, usuario: u, nombre: u, rol, hash: hashPass });
      await m.insert(UsuarioPrivada, { usuarioId: usuarios[u], privadaId, empresaId });
    }
    const p = [empresaId, privadaId];
    await m.query("INSERT INTO calles (empresa_id, privada_id, nombre, nombre_norm, clave_corta) VALUES ($1, $2, 'Calle Volumen', 'calle volumen', 'VOL')", p);
    await m.query(
      `INSERT INTO unidades (empresa_id, privada_id, calle_id, edificio, interior, clave, busqueda)
       SELECT $1, $2, (SELECT id FROM calles WHERE privada_id = $2), NULL, i::text, 'VOL-' || i, 'calle volumen ' || i FROM generate_series(1, ${TITULARES}) i`,
      p,
    );
    lap('unidades');
    await m.query(
      `INSERT INTO titulares (empresa_id, privada_id, tipo, nombre, busqueda, celular, unidad_id, tenencia, clave_externa)
       SELECT $1, $2, 'residente', n.nombre, lower(n.nombre) || ' ' || n.cel, n.cel, u.id, 'propietario', 'V-' || n.i
       FROM (SELECT i,
                    (array['Ana','Luis','Maria','Jose','Carla','Pedro','Sofia','Diego','Laura','Marco'])[1 + i % 10] || ' ' ||
                    (array['Ejemplo','Prueba','Muestra','Ficticio','Sintetico','Demo','Aleatorio','Inventado'])[1 + (i / 10) % 8] || ' ' ||
                    (array['Norte','Sur','Este','Oeste','Centro'])[1 + (i / 80) % 5] || ' ' || lpad(i::text, 4, '0') AS nombre,
                    '87' || lpad(i::text, 8, '0') AS cel
             FROM generate_series(1, ${TITULARES}) i) n
       JOIN unidades u ON u.privada_id = $2 AND u.clave = 'VOL-' || n.i`,
      p,
    );
    lap('titulares');
    await m.query(
      `INSERT INTO vehiculos (empresa_id, privada_id, titular_id, marca_modelo, placas, placas_norm)
       SELECT $1, $2, t.id, 'Auto Sintetico', 'VOL-' || substr(t.clave_externa, 3), 'vol' || substr(t.clave_externa, 3) FROM titulares t WHERE t.privada_id = $2`,
      p,
    );
    await m.query(
      `INSERT INTO tags (empresa_id, privada_id, numero, titular_id, unidad_id, pagado_hasta)
       SELECT $1, $2, lpad((20000000 + n)::text, 8, '0'), t.id, t.unidad_id, (date '2026-12-01' - ((n % 6) || ' months')::interval)::date
       FROM generate_series(0, ${TAGS - 1}) n JOIN titulares t ON t.privada_id = $2 AND t.clave_externa = 'V-' || (1 + n % ${TITULARES})`,
      p,
    );
    lap('tags y vehículos');
  });
  await analizar(urlDueno, ['titulares', 'tags', 'unidades']);

  await conContexto(app, ctx, async (m) => {
    // un ticket por cada uno de los 100,000 folios, repartidos en 5 años; el renglón paga un mes de uno de los TAGs del titular
    await m.query(
      `INSERT INTO tickets (id, empresa_id, privada_id, folio, estado, titular_id, cajero_id, metodo, tarifa_id, subtotal_centavos, extras_centavos, base_iva_centavos, iva_bp, iva_centavos, total_centavos, idempotency_key, creado_en)
       SELECT gen_random_uuid(), $1, $2, g.i, 'vigente', t.id, ($3::uuid[])[1 + g.i % 3], (array['efectivo','tarjeta'])[1 + g.i % 2], $4, 9000, 0, 9000, 1600, 0, 9000, 'vol-' || g.i,
              timestamp '2021-12-01' + g.i * (interval '5 years' / ${TICKETS})
       FROM generate_series(1, ${TICKETS}) g(i) JOIN titulares t ON t.privada_id = $2 AND t.clave_externa = 'V-' || (1 + (g.i % ${TAGS}) % ${TITULARES})`,
      [empresaId, privadaId, [usuarios['caja.volumen'], usuarios['caja2.volumen'], usuarios['caja3.volumen']], tarifaId],
    );
    lap('tickets');
    await m.query(
      `INSERT INTO ticket_renglones (empresa_id, privada_id, ticket_id, tag_id, tipo, desde_mes, hasta_mes, meses_cubiertos, meses_cobrados, cantidad, precio_unitario_centavos, importe_centavos, pagado_hasta_anterior)
       SELECT $1, $2, k.id, g.id, 'mensual', date_trunc('month', k.creado_en)::date, date_trunc('month', k.creado_en)::date, 1, 1, 1, 9000, 9000, (date_trunc('month', k.creado_en) - interval '1 month')::date
       FROM tickets k JOIN tags g ON g.privada_id = $2 AND g.numero = lpad((20000000 + (substr(k.idempotency_key, 5)::int % ${TAGS}))::text, 8, '0') WHERE k.privada_id = $2`,
      [empresaId, privadaId],
    );
    lap('renglones');
    // Spec 012 (D-6): gastos del año para el reporte de cierre y el corte; folios 1..GASTOS de la serie `gasto`.
    await m.query(
      `INSERT INTO gastos (empresa_id, privada_id, folio, monto_centavos, concepto, autorizo, usuario_id, idempotency_key, creado_en, estado)
       SELECT $1, $2, g.i, 5000 + (g.i * 137) % 95000, 'Gasto sintético ' || g.i, CASE WHEN g.i % 3 = 0 THEN 'Administración' END,
              ($3::uuid[])[1 + g.i % 2], 'vol-gasto-' || g.i,
              timestamp '2026-01-01 14:00' + ((g.i - 1) / ${GASTOS_POR_DIA}) * interval '1 day' + ((g.i - 1) % ${GASTOS_POR_DIA}) * interval '37 minutes', 'registrado'
       FROM generate_series(1, ${GASTOS}) g(i)`,
      [empresaId, privadaId, [usuarios['caja.volumen'], usuarios['super.volumen']]],
    );
    await m.insert(SerieFolio, { privadaId, empresaId, serie: 'gasto', siguiente: GASTOS + 1 });
    lap('gastos');
  });
  await analizar(urlDueno, ['tickets', 'ticket_renglones', 'vehiculos', 'gastos']);

  const muestra = await conContexto(app, ctx, async (m) => ({
    titulares: (await m.query('SELECT id FROM titulares WHERE privada_id = $1 ORDER BY clave_externa LIMIT 1000', [privadaId])).map((x: { id: string }) => x.id),
    tags: await m.query('SELECT id, numero, titular_id FROM tags WHERE privada_id = $1 ORDER BY numero DESC LIMIT 1000', [privadaId]),
  }));
  if (archivoMuestra) writeFileSync(archivoMuestra, JSON.stringify(muestra));
  const [conteos] = await conContexto(app, ctx, (m) =>
    m.query('SELECT (SELECT count(*) FROM titulares) titulares, (SELECT count(*) FROM tags) tags, (SELECT count(*) FROM tickets) tickets, (SELECT count(*) FROM ticket_renglones) renglones, (SELECT count(*) FROM unidades) unidades, (SELECT count(*) FROM gastos) gastos'),
  );
  console.log('Volumen generado:', conteos);
  await app.destroy();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
