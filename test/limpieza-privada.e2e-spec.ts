import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import ExcelJS from 'exceljs';
import { Client } from 'pg';
import { appHttp, baseAislada, entrar, escenarioHttp, esperarBloqueo, idsF1 } from './arnes';

type Fila = (string | number)[];
const SCRIPT = join(__dirname, '..', 'scripts', 'limpieza-privada.sql');
/** El script usa metacomandos de psql: se prueba con el psql real (`PSQL_BIN` o el del PATH). En CI es obligatorio; en local, sin psql se omite. */
const PSQL = process.env.PSQL_BIN ?? 'psql';
const hayPsql = spawnSync(PSQL, ['--version']).status === 0;
if (!hayPsql && !process.env.CI) console.warn('Sin psql (PSQL_BIN): se omiten las pruebas de scripts/limpieza-privada.sql');

const BORRA = [
  'avisos_equipo_vistos', 'avisos_equipo', 'recordatorios_envios', 'recordatorios_corridas', 'avisos_whatsapp', 'consentimientos_whatsapp', 'reembolsos', 'devoluciones_ticket', 'solicitudes', 'solicitudes_factura', 'historial_pagos_importado',
  'proyecciones_historial', 'carga_panel_tags', 'cargas_panel', 'panel_personas', 'ticket_renglones', 'tags', 'inventario_tags', 'inventario_bloques', 'tickets', 'turnos', 'cierres_correcciones', 'cierres_caja', 'cajas_iniciales', 'gastos',
  'datos_fiscales', 'marbete_asignaciones', 'marbetes', 'vehiculos', 'enlaces_firma', 'enlaces_pre_registro', 'altas_en_espera', 'titulares', 'importaciones',
];
const CONSERVA = ['colonias', 'calles', 'edificios', 'unidades', 'tarifas', 'ciclos_escolares', 'descuentos', 'promos', 'logos', 'series_folio', 'usuario_privadas', 'bitacora'];
const V = '/api/v1';

async function xlsx(hojas: Record<string, Fila[]>): Promise<Buffer> {
  const libro = new ExcelJS.Workbook();
  for (const [nombre, filas] of Object.entries(hojas)) {
    const ws = libro.addWorksheet(nombre);
    filas.forEach((f) => ws.addRow(f));
  }
  return Buffer.from(await libro.xlsx.writeBuffer());
}

/** Al menos una fila en cada tabla de la privada (todo inventado), con los enlaces entre ellas que obligan a un orden de borrado. */
async function llenar(db: Client, privada: string, cajero: string, supervisor: string): Promise<void> {
  await db.query(`DO $$
    DECLARE
      p uuid := '${privada}'; caja uuid := '${cajero}'; sup uuid := '${supervisor}'; e uuid; tar uuid;
      calle uuid; uni uuid; imp uuid; tit uuid; veh uuid; mar uuid; tur uuid; tik uuid; tag1 uuid; tag2 uuid; gas uuid; cie uuid; car uuid; sol uuid; cor uuid; blo uuid; fis uuid;
    BEGIN
      SELECT empresa_id INTO e FROM privadas WHERE id = p;
      SELECT id INTO tar FROM tarifas WHERE privada_id = p LIMIT 1;
      INSERT INTO calles (empresa_id, privada_id, nombre, nombre_norm, clave_corta) VALUES (e, p, 'Calle Vieja', 'calle vieja', 'VIE') RETURNING id INTO calle;
      INSERT INTO colonias (empresa_id, privada_id, nombre, nombre_norm) VALUES (e, p, 'Colonia Vieja', 'colonia vieja');
      INSERT INTO unidades (empresa_id, privada_id, calle_id, edificio, interior, clave, busqueda) VALUES (e, p, calle, 'A', '9', 'VIE-A-9', 'calle vieja a 9') RETURNING id INTO uni;
      INSERT INTO importaciones (empresa_id, privada_id, archivo_nombre, archivo_sha256, estado, creada_por) VALUES (e, p, 'vieja.xlsx', 'x', 'confirmada', caja) RETURNING id INTO imp;
      INSERT INTO titulares (empresa_id, privada_id, tipo, nombre, busqueda, unidad_id, tenencia, celular, importacion_id)
        VALUES (e, p, 'residente', 'Titular Viejo', 'titular viejo', uni, 'propietario', '8710000088', imp) RETURNING id INTO tit;
      INSERT INTO vehiculos (empresa_id, privada_id, titular_id, marca_modelo) VALUES (e, p, tit, 'Auto Viejo') RETURNING id INTO veh;
      INSERT INTO enlaces_firma (empresa_id, privada_id, titular_id, creado_por, token_sha256, expira_en) VALUES (e, p, tit, caja, md5(p::text) || md5('x'), now() + interval '30 minutes');
      INSERT INTO altas_en_espera (id, empresa_id, privada_id, creado_por, tipo, nombre, unidad_id, expira_en, titular_id, ligada_en) VALUES (gen_random_uuid(), e, p, caja, 'residente', 'Titular Viejo', uni, now() + interval '24 hours', tit, now());
      INSERT INTO enlaces_pre_registro (empresa_id, privada_id, alta_id, creado_por, token_sha256, expira_en) SELECT e, p, id, caja, md5(p::text) || md5('y'), now() + interval '48 hours' FROM altas_en_espera WHERE titular_id = tit;
      INSERT INTO datos_fiscales (empresa_id, privada_id, titular_id, rfc, razon_social, regimen, cp, uso_cfdi) VALUES (e, p, tit, 'XAXX010101000', 'Demo', '601', '27000', 'G03') RETURNING id INTO fis;
      INSERT INTO marbetes (empresa_id, privada_id, folio, categoria, estado, vehiculo_id) VALUES (e, p, '900', 'escolar', 'asignado', veh) RETURNING id INTO mar;
      INSERT INTO marbete_asignaciones (empresa_id, privada_id, marbete_id, vehiculo_id) VALUES (e, p, mar, veh);
      INSERT INTO turnos (empresa_id, privada_id, cajero_id, cerrado_en) VALUES (e, p, caja, now()) RETURNING id INTO tur;
      INSERT INTO tickets (empresa_id, privada_id, folio, titular_id, cajero_id, tarifa_id, turno_id, metodo, subtotal_centavos, extras_centavos, base_iva_centavos, iva_centavos, total_centavos, idempotency_key, creado_en)
        VALUES (e, p, 900001, tit, caja, tar, tur, 'efectivo', 9000, 0, 9000, 0, 9000, 'prueba', '2026-02-10T12:00:00-06:00') RETURNING id INTO tik;
      INSERT INTO tags (empresa_id, privada_id, numero, titular_id, unidad_id, vehiculo_id, pagado_hasta, creado_por_ticket_id) VALUES (e, p, '10000777', tit, uni, veh, '2026-02-01', tik) RETURNING id INTO tag1;
      INSERT INTO tags (empresa_id, privada_id, numero, titular_id, pagado_hasta, repone_a_tag_id) VALUES (e, p, '10000778', tit, '2026-02-01', tag1) RETURNING id INTO tag2;
      INSERT INTO inventario_bloques (empresa_id, privada_id, primero, ultimo, agregados, idempotency_key) VALUES (e, p, '10000777', '10000778', 2, 'limpieza') RETURNING id INTO blo;
      INSERT INTO inventario_tags (empresa_id, privada_id, numero, estado, origen, bloque_id) VALUES (e, p, '10000777', 'entregado', 'bloque', blo) ON CONFLICT (privada_id, numero) DO UPDATE SET estado = 'entregado';
      INSERT INTO ticket_renglones (empresa_id, privada_id, ticket_id, tag_id, tipo, meses_cubiertos, meses_cobrados, cantidad, precio_unitario_centavos, importe_centavos)
        VALUES (e, p, tik, tag1, 'mensual', 1, 1, 1, 9000, 9000);
      INSERT INTO solicitudes_factura (empresa_id, privada_id, ticket_id, datos_fiscales_id, base_centavos, iva_centavos, total_centavos, estado, folio_fiscal) VALUES (e, p, tik, fis, 9000, 0, 9000, 'hecha', 'FOLIO-DEMO-' || p);
      INSERT INTO historial_pagos_importado (empresa_id, privada_id, tag_id, mes, meses_pagados, importacion_id) VALUES (e, p, tag1, '2026-01-01', 1, imp);
      INSERT INTO gastos (empresa_id, privada_id, folio, monto_centavos, concepto, usuario_id, idempotency_key) VALUES (e, p, 1, 100, 'Prueba', caja, 'g1') RETURNING id INTO gas;
      INSERT INTO series_folio (empresa_id, privada_id, serie, siguiente) VALUES (e, p, 'gasto', 2);
      INSERT INTO cajas_iniciales (empresa_id, privada_id, fecha, monto_centavos, desglose, saldo_inicial_centavos, creado_por) VALUES (e, p, '2026-02-10', 100, '{"100": 1}', 100, sup) ON CONFLICT (privada_id) DO NOTHING;
      INSERT INTO cierres_caja (empresa_id, privada_id, fecha, saldo_inicial_centavos, efectivo_cobrado_centavos, gastos_efectivo_centavos, esperado_centavos, contado_centavos, diferencia_centavos,
          retiro_banco_centavos, saldo_calculado_centavos, saldo_a_continuar_centavos, cerrado_por, resumen)
        VALUES (e, p, '2026-02-10', 0, 9000, 100, 8900, 8900, 0, 0, 8900, 8900, caja, '{"version": 1}') RETURNING id INTO cie;
      INSERT INTO cierres_correcciones (empresa_id, privada_id, cierre_id, monto_centavos, desglose, motivo, antes, idempotency_key, creado_por) VALUES (e, p, cie, -100, '{"100": -1}', 'x', '{}', 'c1', sup);
      INSERT INTO solicitudes (empresa_id, privada_id, tipo, motivo, solicitada_por, gasto_id) VALUES (e, p, 'gasto_cancelacion', 'x', caja, gas);
      INSERT INTO solicitudes (empresa_id, privada_id, tipo, motivo, solicitada_por, cierre_id, monto_centavos) VALUES (e, p, 'cierre_ajuste', 'x', caja, cie, 5);
      INSERT INTO solicitudes (empresa_id, privada_id, tipo, motivo, solicitada_por, ticket_id) VALUES (e, p, 'anulacion', 'x', caja, tik);
      INSERT INTO solicitudes (empresa_id, privada_id, tipo, estado, motivo, solicitada_por, resuelta_por, resuelta_en, tag_id) VALUES (e, p, 'suspension', 'aprobada', 'x', caja, sup, now(), tag1) RETURNING id INTO sol;
      INSERT INTO reembolsos (empresa_id, privada_id, solicitud_id, tag_id, monto_centavos, sugerido_centavos, metodo, ticket_ids, desde_mes, hasta_mes, meses, solicitado_por, autorizo_por)
        VALUES (e, p, sol, tag1, 100, 100, 'efectivo', ARRAY[tik], '2026-02-01', '2026-02-01', 1, caja, sup);
      INSERT INTO devoluciones_ticket (empresa_id, privada_id, ticket_id, tipo, ticket_nuevo_id, monto_centavos, metodo, solicitado_por, autorizo_por) VALUES (e, p, tik, 'sobrante', tik, 100, 'efectivo', caja, caja);
      INSERT INTO panel_personas (empresa_id, privada_id, titular_id, bloque, person_id) VALUES (e, p, tit, 0, 77);
      INSERT INTO cargas_panel (empresa_id, privada_id, generada_por, filas, tags, archivo) VALUES (e, p, caja, 1, 1, '\\x00') RETURNING id INTO car;
      INSERT INTO carga_panel_tags (empresa_id, privada_id, carga_id, tag_id, numero) VALUES (e, p, car, tag1, '10000777');
      INSERT INTO proyecciones_historial (empresa_id, privada_id, corrida_id, fecha_corrida, mes_objetivo, horizonte, x_centavos, y_centavos, z_centavos, probable_centavos,
          rango_min_centavos, rango_max_centavos, confianza_decimas, conteos, mezcla, parametros)
        VALUES (e, p, gen_random_uuid(), '2026-02-10', '2026-03-01', 1, 0, 0, 0, 0, 0, 0, 0, '{}', '{}', '{"version": 1}');
      INSERT INTO avisos_whatsapp (empresa_id, privada_id, titular_id, celular, acepta, origen) VALUES (e, p, tit, '8710000088', true, 'caja');
      INSERT INTO avisos_equipo (empresa_id, privada_id, creado_por, titulo, texto, roles, inicio, fin, idempotency_key)
        VALUES (e, p, sup, 'Aviso viejo', 'Texto', '{cajero}', now(), now() + interval '1 day', 'limpieza');
      INSERT INTO avisos_equipo_vistos (aviso_id, usuario_id, empresa_id, privada_id) SELECT id, caja, e, p FROM avisos_equipo WHERE privada_id = p;
      INSERT INTO recordatorios_corridas (empresa_id, privada_id, fecha) VALUES (e, p, '2026-02-10') RETURNING id INTO cor;
      INSERT INTO recordatorios_envios (empresa_id, privada_id, titular_id, corrida_id, tipo, periodo, celular, unidad_id) VALUES (e, p, tit, cor, 'vence', '2026-02-01', '8710000088', uni);
      IF NOT EXISTS (SELECT 1 FROM ciclos_escolares WHERE privada_id = p) THEN INSERT INTO ciclos_escolares (empresa_id, privada_id, nombre, inicio, fin) VALUES (e, p, '2026-2027', '2026-08-01', '2027-07-31'); END IF;
      IF NOT EXISTS (SELECT 1 FROM descuentos WHERE privada_id = p) THEN INSERT INTO descuentos (empresa_id, privada_id, nombre, tipo, valor, aplica_a) VALUES (e, p, 'Demo', 'monto', 1, 'mensualidades'); END IF;
      INSERT INTO promos (empresa_id, privada_id, tipo, metodos) SELECT e, p, 'mes_regalo', '{efectivo,transferencia}' WHERE NOT EXISTS (SELECT 1 FROM promos WHERE privada_id = p);
      INSERT INTO logos (empresa_id, privada_id, logo_color, logo_mono, tipo_original) VALUES (e, p, '\\x01', '\\x02', 'png');
      INSERT INTO bitacora (empresa_id, privada_id, usuario_id, entidad, entidad_id, accion) VALUES (e, p, caja, 'tag', tag1::text, 'crear');
    END $$`);
}

(hayPsql || process.env.CI ? describe : describe.skip)('scripts/limpieza-privada.sql', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  let norte = '';
  let sur = '';

  beforeEach(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte']);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
    ({ norte, sur } = e.ids.privadas);
    for (const p of [norte, sur]) await llenar(db, p, e.ids.usuarios['caja.ambas'], e.ids.usuarios['admin.demo']);
  });
  afterEach(async () => {
    await db.end();
    await e.cerrar();
  });

  const correr = (vars: Record<string, string>, url = e.base.urlAdmin) => {
    const r = spawnSync(PSQL, ['-X', '-d', url, ...Object.entries(vars).flatMap(([k, v]) => ['-v', `${k}=${v}`]), '-f', SCRIPT], { encoding: 'utf8', env: { ...process.env, PGCLIENTENCODING: 'UTF8' } });
    return { codigo: r.status, salida: `${r.stdout}${r.stderr}` };
  };
  /** Como `correr`, sin bloquear el proceso: para las pruebas con otra transacción abierta. */
  const correrAparte = () => new Promise<{ codigo: number | null; salida: string }>((listo, falla) => {
    const h = spawn(PSQL, ['-X', '-d', e.base.urlAdmin, '-v', `privada=${norte}`, '-v', 'confirmar=BORRAR', '-f', SCRIPT], { env: { ...process.env, PGCLIENTENCODING: 'UTF8' } });
    let salida = '';
    for (const s of [h.stdout, h.stderr]) s.setEncoding('utf8').on('data', (x: string) => (salida += x));
    h.on('error', falla).on('close', (codigo) => listo({ codigo, salida }));
  });
  const tablas = async () => (await db.query("SELECT tablename AS t FROM pg_tables WHERE schemaname = 'public' ORDER BY 1")).rows.map((r) => r.t as string);
  /** Filas y huella del contenido por tabla. `de`: solo esa privada, todo menos esa privada, o la base entera. */
  const foto = async (de?: { solo?: string; menos?: string }) => {
    const conPrivada = new Set((await db.query("SELECT table_name AS t FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'privada_id'")).rows.map((r) => r.t as string));
    const res: Record<string, string> = {};
    for (const t of await tablas()) {
      if (de?.solo && !conPrivada.has(t)) continue;
      const donde = !conPrivada.has(t) || !de ? '' : de.solo ? `WHERE x.privada_id = '${de.solo}'` : `WHERE x.privada_id IS DISTINCT FROM '${de.menos}'`;
      const [f] = (await db.query(`SELECT count(*)::int AS n, md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) AS h FROM "${t}" x ${donde}`)).rows;
      res[t] = `${f.n} ${f.h}`;
    }
    return res;
  };
  const filas = (f: Record<string, string>, t: string) => Number(f[t].split(' ')[0]);
  const esquema = async () => (await db.query("SELECT indexname AS x FROM pg_indexes WHERE schemaname = 'public' UNION ALL SELECT tgrelid::regclass || '.' || tgname || tgenabled::text FROM pg_trigger WHERE NOT tgisinternal ORDER BY 1")).rows;
  const elegir = (f: Record<string, string>, ts: string[]) => Object.fromEntries(ts.map((t) => [t, f[t]]));

  it('el conteo no cambia nada y da las filas por tabla sin datos personales', async () => {
    const antes = await foto();
    const r = correr({ privada: norte });
    expect(r).toMatchObject({ codigo: 0 });
    expect(await foto()).toEqual(antes);
    expect(r.salida).toContain('SOLO CONTEO: no se borró nada');
    const deNorte = await foto({ solo: norte });
    for (const t of BORRA) expect(r.salida).toMatch(new RegExp(`se borra\\s*\\|\\s*${t}\\s*\\|\\s*${filas(deNorte, t)}\\s`));
    for (const t of CONSERVA) expect(r.salida).toMatch(new RegExp(`se conserva\\s*\\|\\s*${t}\\s*\\|\\s*${filas(deNorte, t)}\\s`));
    expect(r.salida).toMatch(/hecha\s*\|\s*1\s*\|\s*1\s/);
    expect(r.salida).not.toMatch(/FOLIO-DEMO|Titular Viejo|María|8710000|10000777/);
  });

  it('sin la confirmación exacta, sin privada, con una que no existe o con un rol sujeto a RLS falla y no borra', async () => {
    const antes = await foto();
    const casos: [Record<string, string>, string, string?][] = [
      [{}, 'Falta el id de la privada'],
      [{ privada: norte, confirmar: 'si' }, 'Confirmación no reconocida'],
      [{ privada: norte, confirmar: '' }, 'Confirmación no reconocida'],
      [{ privada: '00000000-0000-4000-8000-000000000000', confirmar: 'BORRAR' }, 'No existe la privada'],
      [{ privada: 'norte', confirmar: 'BORRAR' }, 'uuid'],
      [{ privada: '', confirmar: 'BORRAR' }, 'uuid'],
      [{ privada: norte, confirmar: 'BORRAR' }, 'no se salta la RLS', e.base.urlOwner],
      [{ privada: norte }, 'no se salta la RLS', e.base.urlApp],
    ];
    for (const [vars, mensaje, url] of casos) {
      const r = correr(vars, url);
      expect([vars, r.codigo, r.salida.includes(mensaje)]).toEqual([vars, 3, true]);
    }
    expect(await foto()).toEqual(antes);
  });

  it('un fallo a medias revierte todo; una tabla de la privada sin clasificar detiene antes de borrar', async () => {
    // Una llave foránea hacia `titulares` (penúltima en borrarse), como la que podría agregar una migración futura.
    await db.query('CREATE TABLE estorbo (titular_id uuid REFERENCES titulares (id))');
    await db.query('INSERT INTO estorbo SELECT id FROM titulares WHERE privada_id = $1 LIMIT 1', [norte]);
    let antes = await foto();
    let r = correr({ privada: norte, confirmar: 'BORRAR' });
    expect([r.codigo, r.salida.includes('estorbo_titular_id_fkey')]).toEqual([3, true]);
    expect(await foto()).toEqual(antes);

    await db.query('ALTER TABLE estorbo ADD COLUMN privada_id uuid');
    antes = await foto();
    r = correr({ privada: norte, confirmar: 'BORRAR' });
    expect([r.codigo, r.salida.includes('sin clasificar en este script: estorbo')]).toEqual([3, true]);
    expect(await foto()).toEqual(antes);

    // Una llave en cascada borraría filas que el script no cuenta: se detiene también en el conteo.
    await db.query('DROP TABLE estorbo');
    await db.query('CREATE TABLE cascada (tag_id uuid REFERENCES tags (id) ON DELETE CASCADE)');
    antes = await foto();
    for (const vars of [{ privada: norte }, { privada: norte, confirmar: 'BORRAR' }] as Record<string, string>[]) {
      r = correr(vars);
      expect([r.codigo, r.salida.includes('en cascada: cascada_tag_id_fkey')]).toEqual([3, true]);
    }
    expect(await foto()).toEqual(antes);
  });

  // Un cobro de otra privada inserta su ticket y luego toca sus TAGs; el script toma `tags` antes que `tickets`: el ciclo se cierra en los
  // dos órdenes posibles. En ambos el script debe ceder y el cobro terminar.
  it.each(['el script espera primero', 'el cobro espera primero'])('deadlock con un cobro de otra privada, %s: cede el script', async (orden) => {
    const cobroPrimero = orden.startsWith('el cobro');
    if (cobroPrimero) {
      // Detiene al script con `tags` ya tomada (sin esperar ningún candado) hasta que el cobro se forme detrás de él.
      await db.query(`CREATE FUNCTION pausa() RETURNS event_trigger LANGUAGE plpgsql AS $$ BEGIN
        IF EXISTS (SELECT 1 FROM pg_event_trigger_ddl_commands() d JOIN pg_index i ON i.indexrelid = d.objid WHERE i.indrelid = 'public.tags'::regclass) THEN
          FOR i IN 1..400 LOOP
            EXIT WHEN EXISTS (SELECT 1 FROM pg_locks WHERE relation = 'public.tags'::regclass AND NOT granted);
            PERFORM pg_sleep(0.025);
          END LOOP;
        END IF; END $$`);
      await db.query("CREATE EVENT TRIGGER pausa ON ddl_command_end WHEN TAG IN ('CREATE INDEX') EXECUTE FUNCTION pausa()");
    }
    const antes = await foto({ solo: norte });
    const cobro = new Client({ connectionString: e.base.urlAdmin });
    await cobro.connect();
    try {
      await cobro.query('BEGIN');
      await cobro.query(
        `INSERT INTO tickets (empresa_id, privada_id, folio, titular_id, cajero_id, tarifa_id, metodo, subtotal_centavos, extras_centavos, base_iva_centavos, iva_centavos, total_centavos, idempotency_key)
         SELECT empresa_id, privada_id, 900002, titular_id, cajero_id, tarifa_id, metodo, 9000, 0, 9000, 0, 9000, 'cobro-vivo' FROM tickets WHERE privada_id = $1`,
        [sur],
      );
      const limpieza = correrAparte();
      if (cobroPrimero) {
        const tomada = async () => (await db.query("SELECT 1 FROM pg_locks WHERE relation = 'tags'::regclass AND mode = 'ShareLock' AND granted")).rowCount;
        for (let i = 0; i < 400 && !(await tomada()); i++) await new Promise((s) => setTimeout(s, 25));
        expect(await tomada()).toBeGreaterThan(0);
      } else {
        await esperarBloqueo(db);
        // Pasa la revisión de deadlock del script (10 ms) sin ciclo todavía: solo su `lock_timeout` puede salvar al cobro.
        await new Promise((s) => setTimeout(s, 150));
      }
      await cobro.query("UPDATE tags SET pagado_hasta = '2026-03-01' WHERE privada_id = $1 AND numero = '10000777'", [sur]);
      await cobro.query('COMMIT');
      const r = await limpieza;
      expect([r.codigo, r.salida.includes('== LISTO'), r.salida.includes(cobroPrimero ? 'deadlock detected' : 'lock timeout')]).toEqual([3, false, true]);
    } finally {
      await cobro.end();
    }
    expect((await db.query("SELECT 1 FROM tickets WHERE privada_id = $1 AND idempotency_key = 'cobro-vivo'", [sur])).rowCount).toBe(1);
    expect(await foto({ solo: norte })).toEqual(antes);
    await db.query('DROP EVENT TRIGGER IF EXISTS pausa');
    // Al repetir el paso, ya sin el cobro en curso, sí borra.
    expect(correr({ privada: norte, confirmar: 'BORRAR' }).codigo).toBe(0);
  });

  it('se detiene con una cuenta de residente ligada (la de otra privada no cuenta) o con un pago en línea', async () => {
    const cuenta = async (celular: string) => (await db.query("INSERT INTO cuentas_residente (celular, hash) VALUES ($1, 'x') RETURNING id", [celular])).rows[0].id as string;
    const ajena = await cuenta('8710000007'); // el titular de Demo Sur
    expect(correr({ privada: norte }).salida).toMatch(/cuentas de residente ligadas a la privada\s*\|\s*0\s/);

    const propia = await cuenta('8710000001'); // María, de Demo Norte
    let antes = await foto();
    expect(correr({ privada: norte }).salida).toMatch(/cuentas de residente ligadas a la privada\s*\|\s*1\s/);
    let r = correr({ privada: norte, confirmar: 'BORRAR' });
    expect([r.codigo, r.salida.includes('DETENIDO: hay cuentas de residente')]).toEqual([3, true]);
    expect(await foto()).toEqual(antes);

    // Aunque el titular haya cambiado de celular, la bitácora de la privada recuerda a la cuenta.
    await db.query("UPDATE titulares SET celular = '8710000099' WHERE id = $1", [e.ids.titulares.maria]);
    await db.query("INSERT INTO bitacora (empresa_id, privada_id, cuenta_residente_id, entidad, entidad_id, accion) VALUES ($1, $2, $3, 'titular', 'x', 'editar')", [e.ids.empresas.innovaccess, norte, propia]);
    expect(correr({ privada: norte, confirmar: 'BORRAR' }).codigo).toBe(3);
    await db.query('DELETE FROM cuentas_residente WHERE id = $1', [propia]);

    await db.query(
      `INSERT INTO pagos_en_linea (empresa_id, privada_id, titular_id, creado_por_cuenta, llave, borrador, total_centavos, periodo, expira_en)
       VALUES ($1, $2, $3, $4, 'k', '{}', 9000, '2026-12-01', now())`,
      [e.ids.empresas.innovaccess, norte, e.ids.titulares.maria, ajena],
    );
    antes = await foto();
    r = correr({ privada: norte, confirmar: 'BORRAR' });
    expect([r.codigo, r.salida.includes('DETENIDO: la privada tiene pagos en línea')]).toEqual([3, true]);
    expect(await foto()).toEqual(antes);
  });

  it('borra lo operativo, conserva la configuración, deja idéntica a la otra privada y la importación limpia entra', async () => {
    const archivo = await xlsx({
      Calles: [['nombre', 'clave_corta'], ['Calle Uno', 'UNO']],
      Titulares: [['clave_externa', 'tipo', 'nombre', 'calle', 'interior', 'tenencia', 'celular'], ['R-1', 'residente', 'Titular Bueno', 'Calle Uno', '5', 'propietario', '8710000055']],
      Tags: [['numero', 'titular', 'pagado_hasta'], ['10000777', 'R-1', '2026-12']],
      Historial: [['tag', 'mes', 'meses_pagados'], ['10000777', '2026-01', 1], ['10000777', '2026-02', 1], ['10000777', '2026-11', 1]],
    });
    const subir = async () => (await e.api('admin.demo').enviarArchivo(`${V}/importaciones`, archivo, 'buena.xlsx')).body;
    // Esta privada tiene colonias: la casa del archivo debe estar ya en el catálogo (spec 058, E2).
    await db.query(`INSERT INTO unidades (empresa_id, privada_id, calle_id, interior, clave, busqueda)
      SELECT empresa_id, privada_id, id, '5', 'UNO-5', 'calle uno 5' FROM calles WHERE privada_id = $1 AND clave_corta = 'UNO'`, [norte]);
    // El problema: el TAG es de otro titular y el ticket de prueba de febrero recorta el historial.
    const choca = await subir();
    expect(choca.tags.map((t: { numero: string; accion: string }) => [t.numero, t.accion])).toEqual([['10000777', 'conservado']]);
    expect(choca.historial).toMatchObject({ arranque: { mes: '2026-02' }, nuevas: 0, omitidas: { traslape: 2 } });

    const antesNorte = await foto({ solo: norte });
    const antesResto = await foto({ menos: norte });
    // La prueba solo discrimina si hay algo que borrar y algo ajeno que respetar en cada tabla.
    for (const t of BORRA) expect([t, filas(antesNorte, t) > 0, filas(antesResto, t) > 0]).toEqual([t, true, true]);
    for (const t of CONSERVA) expect([t, filas(antesNorte, t) > 0]).toEqual([t, true]);

    const esquemaAntes = await esquema();
    const r = correr({ privada: norte, confirmar: 'BORRAR' });
    expect([r.codigo, r.salida.includes('== LISTO')]).toEqual([0, true]);
    expect(await esquema()).toEqual(esquemaAntes); // sin índices temporales de sobra y con los mismos triggers activos

    const despuesNorte = await foto({ solo: norte });
    for (const t of BORRA) expect([t, filas(despuesNorte, t)]).toEqual([t, 0]);
    const config = CONSERVA.filter((t) => t !== 'bitacora');
    expect(elegir(despuesNorte, config)).toEqual(elegir(antesNorte, config));
    // Fuera de la privada nada cambió: la otra, `privadas`, `usuarios`, `empresas`, sesiones, cuentas...
    expect(await foto({ menos: norte })).toEqual(antesResto);
    // La bitácora anterior sigue completa y tiene una entrada más: la de la limpieza.
    expect(filas(despuesNorte, 'bitacora')).toBe(filas(antesNorte, 'bitacora') + 1);
    const [ultima] = (await db.query('SELECT entidad, accion, autor_sistema, despues FROM bitacora WHERE privada_id = $1 ORDER BY id DESC LIMIT 1', [norte])).rows;
    expect(ultima).toMatchObject({ entidad: 'privada', accion: 'limpieza', autor_sistema: 'migracion', despues: { borradas: { tickets: 1, tags: 10 } } });

    // La protección de la bitácora sigue puesta.
    await expect(db.query('DELETE FROM bitacora WHERE privada_id = $1', [norte])).rejects.toMatchObject({ code: '42501' });

    const limpia = await subir();
    expect([limpia.errores, limpia.tags.map((t: { numero: string; accion: string }) => [t.numero, t.accion])]).toEqual([[], [['10000777', 'nueva']]]);
    expect(limpia.historial).toMatchObject({ arranque: null, nuevas: 3, omitidas: { traslape: 0 } });
    expect((await e.api('admin.demo').post(`${V}/importaciones/${limpia.id}/confirmar`)).status).toBe(200);
    const [tag] = (await db.query("SELECT g.id, g.titular_id, t.nombre, g.pagado_hasta::text FROM tags g JOIN titulares t ON t.id = g.titular_id WHERE g.privada_id = $1 AND g.numero = '10000777'", [norte])).rows;
    expect(tag).toMatchObject({ nombre: 'Titular Bueno', pagado_hasta: '2026-12-01' });

    // Se puede volver a cobrar y a generar la carga: el folio sigue donde iba.
    const cobro = await e.api('caja.norte').post(`${V}/tickets`, { titularId: tag.titular_id, renglones: [{ tagId: tag.id, esquema: 'mensual', desde: '2027-01', meses: 1 }], metodo: 'efectivo', totalEsperadoCentavos: 9000 }).set('Idempotency-Key', 'tras-limpieza');
    expect([cobro.status, cobro.body.folio]).toEqual([201, 40249]);
    expect((await e.api('super.norte').post(`${V}/cargas`)).status).toBe(201);

    // Repetirla borra también lo recién importado (sirve para reintentar una importación).
    const antesDeRepetir = await foto({ menos: norte }); // las peticiones de arriba tocaron `sesiones`
    expect(correr({ privada: norte, confirmar: 'BORRAR' }).codigo).toBe(0);
    expect(filas(await foto({ solo: norte }), 'tags')).toBe(0);
    expect(await foto({ menos: norte })).toEqual(antesDeRepetir);
  });
});

/** El bloque de «Restaurar · A» tal cual está en la guía, contra un respaldo de verdad: si la guía y la base se separan, falla aquí y no en producción. */
(hayPsql || process.env.CI ? describe : describe.skip)('scripts/limpieza-privada.md, «Restaurar · A»', () => {
  const GUIA = readFileSync(join(__dirname, '..', 'scripts', 'limpieza-privada.md'), 'utf8');
  /** No regresan, como dice la guía. */
  const TEMPORALES = ['enlaces_firma', 'enlaces_pre_registro', 'altas_en_espera'];

  it.each(['la casa', 'la calle con todo adentro'])('se dio de baja %s: devuelve la privada como estaba, respeta el catálogo y dice qué casas en baja tienen residentes', async (que) => {
    const conCalle = que !== 'la casa';
    const ids = idsF1();
    const base = await baseAislada();
    const respaldo = `${new URL(base.urlAdmin).pathname.slice(1)}_r`;
    const carpeta = mkdtempSync(join(tmpdir(), 'restaurar-'));
    const { norte, sur } = ids.privadas;
    const maestra = new Client({ connectionString: process.env.TEST_PG_ADMIN_URL_USADA });
    let db = new Client({ connectionString: base.urlAdmin });
    let app: Awaited<ReturnType<typeof appHttp>> | undefined;
    await maestra.connect();
    await db.connect();
    const huella = async (tabla: string, columnas = 'x') =>
      (await db.query(`SELECT count(*) || ' ' || md5(coalesce(string_agg((${columnas})::text, '|' ORDER BY (${columnas})::text), '')) AS h FROM "${tabla}" x WHERE privada_id = $1`, [norte])).rows[0].h as string;
    const foto = async () => {
      const res: Record<string, string> = { casas: await huella('unidades', 'x.id, x.pagado_hasta, x.suspendida_desde, x.reanudada_periodo') };
      for (const t of BORRA.filter((x) => !TEMPORALES.includes(x))) res[t] = await huella(t);
      return res;
    };
    try {
      for (const p of [norte, sur]) await llenar(db, p, ids.usuarios['caja.ambas'], ids.usuarios['admin.demo']);
      await db.query("UPDATE unidades SET pagado_hasta = '2026-03-01', suspendida_desde = '2026-05-01', reanudada_periodo = '2026-02-01' WHERE clave = 'VIE-A-9'");
      const antes = await foto();
      const [{ id: casa, edificio_id: edificio, calle_id: calle }] = (await db.query("SELECT id, edificio_id, calle_id FROM unidades WHERE clave = 'VIE-A-9' AND privada_id = $1", [norte])).rows;

      // El respaldo ya restaurado (paso 3). Copiar la base evita depender de la versión de `pg_dump`.
      await db.end();
      await maestra.query(`CREATE DATABASE "${respaldo}" TEMPLATE "${new URL(base.urlAdmin).pathname.slice(1)}" OWNER keyloop_owner`);
      db = new Client({ connectionString: base.urlAdmin });
      await db.connect();
      expect(spawnSync(PSQL, ['-X', '-d', base.urlAdmin, '-v', `privada=${norte}`, '-v', 'confirmar=BORRAR', '-f', SCRIPT], { encoding: 'utf8' }).status).toBe(0);

      // Después del respaldo, en el panel: se da de baja la casa (ya vacía), se renombra su edificio y se agrega otra.
      app = await appHttp(base.urlApp);
      const { api } = await entrar(app, 'admin.demo');
      await api.put(`${V}/sesion/privada`, { privadaId: norte });
      const nombre = await api.patch(`${V}/edificios/${edificio}`, { nombre: 'Torre Nueva' });
      const baja = conCalle ? await api.post(`${V}/calles/${calle}/baja`, { incluirVacios: true }) : await api.post(`${V}/unidades/${casa}/baja`);
      const otraCalle = (await api.post(`${V}/calles`, { nombre: 'Calle Agregada', claveCorta: 'AGR' })).body.id;
      const nueva = await api.post(`${V}/unidades`, { calleId: otraCalle, edificio: 'Torre Q', interior: '10' });
      expect([baja.status, nombre.status, nueva.status]).toEqual([200, 200, 201]);

      const bloque = /\*\*A\. Solo la privada\*\*[\s\S]*?```bash\n([\s\S]*?)```/.exec(GUIA)?.[1] ?? '';
      expect(bloque).toContain('keyloop_respaldo');
      const url = new URL(base.urlAdmin);
      const restaurar = () => spawnSync('bash', ['-c', bloque.replaceAll('keyloop_respaldo', respaldo).replaceAll('/tmp/restaurar-privada.sql', join(carpeta, 'restaurar.sql'))], {
        encoding: 'utf8',
        env: {
          ...process.env, PGCLIENTENCODING: 'UTF8', PGHOST: url.hostname, PGPORT: url.port || '5432', PGUSER: decodeURIComponent(url.username), PGPASSWORD: decodeURIComponent(url.password), BD: url.pathname.slice(1), PRIVADA: norte,
          PATH: isAbsolute(PSQL) ? `${dirname(PSQL)}:${process.env.PATH}` : process.env.PATH,
        },
      });
      const r = restaurar();
      expect([r.status, r.stderr]).toEqual([0, '']);
      expect(r.stdout).toContain('RESTAURADA');
      expect(r.stdout).toMatch(new RegExp(`${casa}\\s*\\|\\s*VIE-NUEVA-9\\s*\\|\\s*1\\s*\\|\\s*Calle Vieja\\s*\\|\\s*VIE\\s*\\|\\s*${conCalle ? 'baja' : 'activa'}\\s`));
      const { casas, ...tablas } = await foto();
      const { casas: casasAntes, ...tablasAntes } = antes;
      expect(tablas).toEqual(tablasAntes);
      await db.query('BEGIN');
      await db.query('DELETE FROM unidades WHERE id = $1', [nueva.body.id]);
      expect([casas === casasAntes, await huella('unidades', 'x.id, x.pagado_hasta, x.suspendida_desde, x.reanudada_periodo')]).toEqual([false, casasAntes]); // solo sobra la nueva
      await db.query('ROLLBACK');

      // Lo que indica la guía: agregarla otra vez la reactiva, con su id, lo pagado y la suspensión.
      let destino = { calleId: calle as string, edificio: 'Torre Nueva' };
      if (conCalle) {
        const creada = await api.post(`${V}/calles`, { nombre: 'Calle Vieja', claveCorta: 'VIE' });
        expect([creada.status, creada.body.claveCorta]).toEqual([201, 'VIE']);
        destino = { ...destino, calleId: creada.body.id };
      }
      const otra = await api.post(`${V}/unidades`, { ...destino, interior: '9' });
      expect([otra.status, otra.body.id]).toEqual([201, casa]);
      expect((await db.query('SELECT estado, pagado_hasta::text AS p, suspendida_desde::text AS s, reanudada_periodo::text AS r FROM unidades WHERE id = $1', [casa])).rows).toEqual([{ estado: 'activa', p: '2026-03-01', s: '2026-05-01', r: '2026-02-01' }]);

      // Sobre una privada que ya tiene datos no cambia nada.
      const llena = await foto();
      expect(restaurar().status).not.toBe(0);
      expect(await foto()).toEqual(llena);
    } finally {
      await app?.close();
      await db.end();
      await maestra.query(`DROP DATABASE IF EXISTS "${respaldo}" WITH (FORCE)`);
      await maestra.end();
      await base.destruir();
      rmSync(carpeta, { recursive: true, force: true });
    }
  });
});
