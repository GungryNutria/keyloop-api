import { CUERPO_PAGAR } from './arnes';
import { openpayFalso } from './openpay-falso';
import { R, piezas } from './pagos-piezas';
import type { Config } from '../src/comun/config';
import { CONFIG } from '../src/db/db.module';

/**
 * Spec 025 (Q1-A, Q-3 B) con 3 o más TAGs: cada pago de una división cobra lo que se anunció. María con 4: A y B (los de F1-R, 10000001 y
 * 10000002) y C y D (10000011 y 10000012).
 */
describe('división del pago con 4 TAGs (spec 025)', () => {
  const f = openpayFalso();
  const p = piezas(f, 'spei');
  let tags: string[] = [];
  const maria = () => p.e.ids.titulares.maria;
  const tarifa = (centavos: number) => p.e.admin.query('UPDATE tarifas SET mensual_residente = $2 WHERE privada_id = $1', [p.e.ids.privadas.norte, centavos]);
  const pagadoHasta = async (...meses: string[]) => {
    for (const [i, mes] of meses.entries()) await p.e.admin.query('UPDATE tags SET pagado_hasta = $2, actualizado_en = now() WHERE id = $1', [tags[i], `${mes}-01`]);
  };
  const hoy = (fecha: string) => ((p.e.app.get<Config>(CONFIG) as { keyloopHoy?: string }).keyloopHoy = fecha);
  const aPagar = (anual?: string[]) => p.web().get(`${R}/pagos/a-pagar${anual?.length ? `?anual=${anual.join(',')}` : ''}`);
  const pagar = async (llave: string, anual?: string[]) => {
    await p.liberarLimite();
    return p.web().post(`${R}/pagos`, { ...CUERPO_PAGAR, ...(anual ? { anual } : {}) }).set('Idempotency-Key', llave);
  };
  const transferir = async (id: string) => {
    const cargo = f.cobrar(id);
    await p.soltarFreno(id);
    expect((await p.webhook(p.evento(cargo.id, id))).status).toBe(200);
  };
  type Grupo = { numero: number; totalCentavos: number };
  const montos = (g: Grupo[]) => g.map((x) => [x.numero, x.totalCentavos]);
  const olvidar = async () => {
    await p.e.admin.query("UPDATE pagos_en_linea SET estado = 'rechazado', actualizado_en = now() WHERE titular_id = $1 AND estado IN ('creando', 'pendiente')", [maria()]);
    // Fuera del periodo: si no, la división de un caso seguiría pendiente en el siguiente.
    await p.sinTrigger("UPDATE pagos_en_linea SET periodo = '2020-01-01' WHERE titular_id = $1", [maria()]);
  };
  /**
   * Anuncia con `anual` y paga todo lo anunciado, uno por uno, comparando cada cargo con su anuncio. `repite`: si manda la selección en cada
   * pago (web) o no (app). Devuelve lo anunciado, o nulo si no hay nada que dividir ni pagar.
   */
  const pagarLoAnunciado = async (llave: string, anual: string[], repite: boolean) => {
    const v = await aPagar(anual);
    if (v.status !== 200 || !v.body.division?.length) return null;
    const anunciado = montos(v.body.division);
    for (const [i, [numero, total]] of anunciado.entries()) {
      const seleccion = i === 0 || repite ? anual : undefined;
      if (i > 0) expect([llave, montos((await aPagar(seleccion)).body.division)]).toEqual([llave, anunciado.slice(i)]);
      const r = await pagar(`${llave}-${numero}`, seleccion);
      expect([llave, r.status, r.body.totalCentavos, r.body.division?.numero ?? 1, r.body.division?.de ?? 1]).toEqual([llave, 201, total, numero, anunciado.length]);
      await transferir(r.body.id);
    }
    return anunciado;
  };

  beforeAll(async () => {
    await p.iniciar();
    const [a, b] = [p.e.ids.tags['norte:10000001'], p.e.ids.tags['norte:10000002']];
    const nuevo = async (numero: string) =>
      (await p.e.admin.query('INSERT INTO tags (empresa_id, privada_id, numero, titular_id, unidad_id) SELECT empresa_id, privada_id, $2, titular_id, unidad_id FROM tags WHERE id = $1 RETURNING id', [a, numero])).rows[0].id as string;
    tags = [a, b, await nuevo('10000011'), await nuevo('10000012')];
  });
  afterAll(async () => {
    await p.e?.cerrar();
  });
  beforeEach(() => hoy('2026-12-05'));
  afterEach(olvidar);

  it.each([
    // [caso, mensualidad, pagado hasta de A..D, con anualidad, pagos anunciados]
    ['una anualidad entera en el pago 1', 200_000, ['2026-10', '2026-11', '2026-11', '2027-02'], [0], [2_800_000, 200_000]],
    ['dos anualidades en el pago 1', 117_000, ['2026-11', '2026-11', '2026-11', '2026-11'], [0, 1], [2_925_000, 117_000]],
    ['tres pagos', 240_000, ['2026-11', '2026-11', '2026-11', '2026-11'], [0, 2], [2_880_000, 480_000, 2_880_000]],
  ])('%s: cada pago cobra lo anunciado', async (caso, mensual, pagados, conAnual, esperado) => {
    await tarifa(mensual);
    await pagadoHasta(...pagados);
    const anunciado = await pagarLoAnunciado(caso.replaceAll(' ', '-'), conAnual.map((i) => tags[i]), false);
    expect(anunciado).toEqual(esperado.map((total, i) => [i + 1, total]));
  });

  it('al azar con semilla fija: con cualquier mezcla de cuotas, adeudos y anualidades, se cobra lo anunciado', async () => {
    let semilla = 2026;
    // mulberry32
    const azar = () => {
      semilla = (semilla + 0x6d2b79f5) | 0;
      let t = Math.imul(semilla ^ (semilla >>> 15), 1 | semilla);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const uno = <T>(lista: readonly T[]) => lista[Math.floor(azar() * lista.length)];
    let divididos = 0;
    for (const caso of Array.from({ length: 80 }, (_, i) => i)) {
      hoy(uno(['2026-12-05', '2026-12-30']));
      await tarifa(uno([90_000, 117_000, 150_000, 200_000, 240_000]));
      await pagadoHasta(...tags.map(() => uno(['2026-09', '2026-10', '2026-11', '2026-11', '2026-12', '2027-02'])));
      const anual = tags.filter(() => azar() < 0.4);
      const anunciado = await pagarLoAnunciado(`azar-${caso}`, anual, azar() < 0.5);
      if (anunciado && anunciado.length > 1) divididos += 1;
      await olvidar();
    }
    // Que la mezcla sí ejercite la división.
    expect(divididos).toBeGreaterThan(20);
  }, 300_000);
});
