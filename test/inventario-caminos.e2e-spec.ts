import ExcelJS from 'exceljs';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';
import { escenarioHttp } from './arnes';

/**
 * Spec 041: todos los caminos que insertan en `tags`, cada uno contra cada estado del inventario. Si agregas un camino, agrégalo a `CAMINOS`; la
 * última prueba falla mientras el código inserte en `tags` desde un archivo que no está aquí.
 */
const V = '/api/v1';
const ESTADOS = ['libre', 'libre_devuelto', 'en_uso', 'no_devuelto', 'bloqueado', 'retirado', 'no_registrado'] as const;
type Estado = (typeof ESTADOS)[number];
type Resp = { status: number; body: { codigo?: string; detalles?: { estado?: string } } };

/** En la caja: entregado, o el rechazo de siempre. */
const EN_CAJA: Record<Estado, string> = {
  libre: 'entregado', libre_devuelto: 'entregado', en_uso: 'TAG_DUPLICADO', no_devuelto: 'NO_DEVUELTO', bloqueado: 'BLOQUEADO', retirado: 'NO_REGISTRADO', no_registrado: 'NO_REGISTRADO',
};
/** Al importar no hace falta que esté registrado; bloqueado o de otra persona, no. */
const AL_IMPORTAR: Record<Estado, string> = {
  libre: 'entregado', libre_devuelto: 'entregado', en_uso: 'rechazado', no_devuelto: 'rechazado', bloqueado: 'rechazado', retirado: 'entregado', no_registrado: 'entregado',
};

let serie = 0;
/** SCRUM-84: dentro de la privada un celular lo usa un solo titular activo. */
const cel = () => `87126${String(++serie).padStart(5, '0')}`;

describe('todo camino que da de alta un TAG respeta el inventario (spec 041)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  let llave = 0;
  let siguiente = 89_000_000;
  let especial: string;
  let otra: string;
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte']);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
    const alta = async (nombre: string) => (await e.api('caja.norte').post(`${V}/titulares`, { tipo: 'visita_programada', nombre, celular: cel() })).body.id as string;
    [especial, otra] = [await alta('Visita De Los Caminos'), await alta('Quien Lo Tuvo')];
  });
  afterAll(async () => {
    await db.end();
    await e.cerrar();
  });

  const cambiar = async (numero: string, cuerpo: object) => expect((await e.api('super.norte').post(`${V}/inventario/tags/${numero}/estado`, cuerpo)).status).toBe(200);
  const bloque = async (numero: string) => (await e.api('super.norte').post(`${V}/inventario/bloques`, { primero: numero, cantidad: 1, nuevosEsperados: 1 }).set('Idempotency-Key', `cam-b-${++llave}`)).body.id as string;
  const entregar = async (numero: string, cancelado: boolean) =>
    (await db.query("INSERT INTO tags (empresa_id, privada_id, numero, titular_id, sin_cobro, estado_admin) SELECT empresa_id, privada_id, $2, id, true, $3 FROM titulares WHERE id = $1 RETURNING id", [otra, numero, cancelado ? 'cancelado' : 'activo'])).rows[0].id as string;
  /** Un número nuevo en ese estado. */
  const preparar = async (estado: Estado): Promise<string> => {
    const numero = String(++siguiente);
    if (estado === 'no_registrado') return numero;
    const id = await bloque(numero);
    if (estado === 'retirado') expect((await e.api('super.norte').post(`${V}/inventario/bloques/${id}/deshacer`)).status).toBe(200);
    if (estado === 'bloqueado') await cambiar(numero, { accion: 'bloquear', motivo: 'robado' });
    if (['en_uso', 'no_devuelto', 'libre_devuelto'].includes(estado)) {
      await entregar(numero, estado !== 'en_uso');
      await db.query("UPDATE inventario_tags SET estado = 'entregado' WHERE numero = $1", [numero]);
    }
    if (estado === 'libre_devuelto') await cambiar(numero, { accion: 'devolver' });
    return numero;
  };

  const enCaja = async (r: PromiseLike<Resp>): Promise<string> => {
    const x = await r;
    return x.status === 201 ? 'entregado' : x.body.codigo === 'TAG_NO_DISPONIBLE' ? (x.body.detalles?.estado as string) : (x.body.codigo as string);
  };
  const ticket = async (borrador: object): Promise<string> => {
    const previa = await e.api('caja.norte').post(`${V}/cobro/vista-previa`, { metodo: 'efectivo', ...borrador });
    const r = await enCaja(e.api('caja.norte').post(`${V}/tickets`, { metodo: 'efectivo', totalEsperadoCentavos: previa.body.totalCentavos ?? 1, ...borrador }).set('Idempotency-Key', `cam-${++llave}`));
    if (r !== 'entregado') expect(await enCaja(Promise.resolve(previa))).toBe(r); // la vista previa ya lo decía
    return r;
  };
  const ana = () => e.ids.titulares.ana;
  const conMes = (numero: string) => ({ alta: { tags: [{ numero }] }, renglones: [{ tagIndiceAlta: 0, esquema: 'mensual', meses: 1 }], extras: { nuevoTag: 1 } });
  const nuevoDeAna = async (): Promise<string> => {
    const numero = String(++siguiente);
    await bloque(numero);
    return (await e.api('caja.norte').post(`${V}/tickets`, { metodo: 'efectivo', totalEsperadoCentavos: 29_000, titularId: ana(), ...conMes(numero) }).set('Idempotency-Key', `cam-${++llave}`)).body.tagsCreados[0].tagId;
  };

  const CAMINOS: [string, (numero: string) => Promise<string>, Record<Estado, string>][] = [
    ['alta directa', (numero) => enCaja(e.api('caja.norte').post(`${V}/titulares`, { tipo: 'visita_programada', nombre: `Alta ${numero}`, celular: cel(), tags: [{ numero }] })), EN_CAJA],
    ['TAG a un titular', (numero) => enCaja(e.api('caja.norte').post(`${V}/titulares/${especial}/tags`, { numero })), EN_CAJA],
    ['alta con cobro', (numero) => ticket({ ...conMes(numero), alta: { titular: { tipo: 'proveedor', nombre: `Proveedor ${numero}`, celular: cel(), razonSocial: 'P SA' }, tags: [{ numero }] } }), EN_CAJA],
    ['TAG nuevo a quien ya existe', (numero) => ticket({ titularId: ana(), ...conMes(numero) }), EN_CAJA],
    ['reposición', async (numero) => ticket({ titularId: ana(), renglones: [], extras: { reposicion: [{ tagAnteriorId: await nuevoDeAna(), numeroNuevo: numero }] } }), EN_CAJA],
    ['cobrar de nuevo', async (numero) => {
      const t = await e.api('caja.norte').post(`${V}/tickets`, { metodo: 'efectivo', totalEsperadoCentavos: 3000, titularId: ana(), renglones: [], extras: { portaTag: 1 } }).set('Idempotency-Key', `cam-${++llave}`);
      expect((await e.api('admin.demo').post(`${V}/tickets/${t.body.id}/solicitar-anulacion`, { motivo: 'x', devolucion: { montoCentavos: 0 } })).status).toBe(201);
      return ticket({ titularId: ana(), ...conMes(numero), sustituyeTicketId: t.body.id });
    }, EN_CAJA],
    ['importación', async (numero) => {
      const l = new ExcelJS.Workbook();
      const hojas = { Titulares: [['clave_externa', 'tipo', 'nombre', 'celular'], ['CAM-1', 'proveedor', 'Importado Caminos', '8710000402']], Tags: [['numero', 'titular', 'pagado_hasta', 'estatus'], [numero, 'CAM-1', '2026-12', 'OK']] };
      for (const [nombre, filas] of Object.entries(hojas)) {
        const ws = l.addWorksheet(nombre);
        filas.forEach((f) => ws.addRow(f));
      }
      const v = await e.api('admin.demo').enviarArchivo(`${V}/importaciones`, Buffer.from(await l.xlsx.writeBuffer()), 'caminos.xlsx');
      const c = await e.api('admin.demo').post(`${V}/importaciones/${v.body.id}/confirmar`);
      expect([v.status, c.status]).toEqual([201, 200]);
      return v.body.errores.length > 0 ? 'rechazado' : 'entregado';
    }, AL_IMPORTAR],
  ];

  it.each(CAMINOS)('%s', async (_nombre, camino, esperado) => {
    for (const estado of ESTADOS) {
      const numero = await preparar(estado);
      const foto = async () => (await db.query('SELECT (SELECT estado FROM inventario_tags WHERE numero = $1 AND privada_id = $2) AS inventario, (SELECT count(*)::int FROM tags WHERE numero = $1 AND privada_id = $2) AS filas', [numero, e.ids.privadas.norte])).rows[0];
      const antes = await foto();
      expect([estado, await camino(numero)]).toEqual([estado, esperado[estado]]);
      expect([estado, await foto()]).toEqual([estado, esperado[estado] === 'entregado' ? { inventario: 'entregado', filas: antes.filas + 1 } : antes]);
    }
  }, 60_000);

  it('invariante: un número entregado tiene una asignación actual; uno libre, bloqueado o retirado, ninguna', async () => {
    const mal = await db.query(
      `SELECT i.numero, i.estado, g.id IS NOT NULL AS tiene FROM inventario_tags i LEFT JOIN tags g ON g.privada_id = i.privada_id AND g.numero = i.numero AND g.asignacion_actual
       WHERE (i.estado = 'entregado') <> (g.id IS NOT NULL)`);
    expect(mal.rows).toEqual([]);
    expect((await db.query('SELECT count(*)::int AS n FROM tags g WHERE g.asignacion_actual AND NOT EXISTS (SELECT 1 FROM inventario_tags i WHERE i.privada_id = g.privada_id AND i.numero = g.numero)')).rows[0].n).toBe(0);
  });

  it('nadie más inserta en `tags`: los archivos que lo hacen son los de estos caminos (y las semillas)', () => {
    const src = join(__dirname, '..', 'src');
    const archivos = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? archivos(join(dir, d.name)) : d.name.endsWith('.ts') && !d.name.endsWith('.spec.ts') ? [join(dir, d.name)] : []));
    const insertan = archivos(src).filter((a) => !a.includes('migraciones')).filter((a) => /\.(insert|save)\(\s*Tag\b|INSERT INTO tags\b|upsert\(\s*'tags'|\.into\(\s*Tag\b/.test(readFileSync(a, 'utf8')));
    expect(insertan.map((a) => a.slice(src.length + 1).replace(/\\/g, '/')).sort()).toEqual([
      'db/semillas-f1.ts', 'db/semillas-f1r.ts', 'modulos/cobro/cobro.service.ts', 'modulos/importacion/importacion.service.ts', 'modulos/titulares/titulares.service.ts',
    ]);
  });
});
