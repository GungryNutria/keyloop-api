import { AVISO_VIGENTE, CONTRASENA_F1R, TERMINOS_VIGENTE, entrar } from './arnes';
import { openpayFalso } from './openpay-falso';
import { R, piezas } from './pagos-piezas';
import { CELULARES_F1R } from '../src/db/semillas-f1r';

const V = '/api/v1';

/**
 * Spec 031 (restablecer el portal desde la caja borra la cuenta) × spec 025 (SPEI y términos del portal). Datos solo sintéticos.
 * - La evidencia de los términos y condiciones se conserva igual que la del aviso de privacidad: sin FK a la cuenta, solo inserción, y la
 *   baja queda en `avisos_privacidad_bajas` (la retención de las dos evidencias).
 * - Un pago SPEI pendiente de esa cuenta sigue aplicándose: el pago es del titular (no hay FK a la cuenta) y su confirmación no usa la cuenta.
 */
describe('restablecer el portal con la 025: evidencia de términos y pago pendiente', () => {
  const f = openpayFalso();
  const p = piezas(f, 'spei', { codigoModo: 'ninguno' });
  const celular = CELULARES_F1R.maria;

  beforeAll(() => p.iniciar());
  afterAll(async () => {
    await p.e?.cerrar();
  });

  const cuentaDe = async () => (await p.e.admin.query('SELECT id FROM cuentas_residente WHERE celular = $1', [celular])).rows[0]?.id as string | undefined;
  const evidencia = async (tabla: 'terminos_aceptaciones' | 'avisos_privacidad_aceptaciones') =>
    (await p.e.admin.query(`SELECT cuenta_id, version, texto_sha256 AS sha FROM ${tabla} WHERE celular = $1 ORDER BY aceptado_en, id`, [celular])).rows as { cuenta_id: string; version: string; sha: string }[];

  it('la evidencia de los términos de la cuenta borrada se conserva (igual que la del aviso), con su baja anotada; la cuenta nueva guarda la suya', async () => {
    const vieja = (await cuentaDe()) as string;
    expect(vieja).toBeTruthy();
    await p.e.aceptarAviso(celular);
    await p.e.aceptarTerminos(celular);
    const antes = { terminos: await evidencia('terminos_aceptaciones'), aviso: await evidencia('avisos_privacidad_aceptaciones') };
    expect(antes.terminos.filter((x) => x.cuenta_id === vieja)).toHaveLength(1);

    const panel = await entrar(p.e.app, 'admin.demo');
    if (panel.res.body.requiereElegirPrivada) await panel.api.put(`${V}/sesion/privada`, { privadaId: p.e.ids.privadas.norte });
    const r = await panel.api.post(`${V}/titulares/${p.e.ids.titulares.maria}/portal/restablecer`, {});
    expect(r.status).toBe(200);
    expect(await cuentaDe()).toBeUndefined();

    // Se conservan las dos evidencias de la cuenta borrada, byte por byte, y la baja inicia su retención
    expect(await evidencia('terminos_aceptaciones')).toEqual(antes.terminos);
    expect(await evidencia('avisos_privacidad_aceptaciones')).toEqual(antes.aviso);
    expect((await p.e.admin.query('SELECT count(*)::int AS n FROM avisos_privacidad_bajas WHERE cuenta_id = $1', [vieja])).rows[0].n).toBe(1);
    // Y sigue siendo de solo inserción: ni la baja de la cuenta permite tocarla
    const borrar = await p.e.admin.query('DELETE FROM terminos_aceptaciones WHERE cuenta_id = $1', [vieja]).then(() => null, (x: { code?: string }) => x.code);
    expect(borrar).toBe('42501');

    // La persona que crea la cuenta nueva acepta de nuevo: fila nueva con otro cuenta_id (no se hereda la aceptación de quien creó antes la cuenta)
    const nueva = await p.e.api(undefined, '203.0.113.71').post(`${R}/acceso/crear`, { celular, contrasena: 'clave-despues-1', avisoPrivacidad: AVISO_VIGENTE, terminos: TERMINOS_VIGENTE });
    expect(nueva.status).toBe(200);
    expect(nueva.body.terminos).toEqual({ vigente: TERMINOS_VIGENTE.version, aceptado: true });
    const despues = await evidencia('terminos_aceptaciones');
    expect(despues).toHaveLength(2);
    expect(new Set(despues.map((x) => x.cuenta_id)).size).toBe(2);
    expect(despues[0]).toEqual(antes.terminos[0]);
    expect(await cuentaDe()).not.toBe(vieja);
  });

  it('un pago SPEI pendiente de la cuenta restablecida se sigue aplicando: ticket, adeudo pagado y visible con la cuenta nueva', async () => {
    // La cuenta nueva de la prueba anterior ya existe: entra con su contraseña y paga como cualquier residente
    await p.reentrar('clave-despues-1');
    const pagoId = await p.pagar('restablecer-1');
    expect((await p.pago(pagoId)).estado).toBe('pendiente');
    const cuentaDelPago = (await p.e.admin.query('SELECT creado_por_cuenta FROM pagos_en_linea WHERE id = $1', [pagoId])).rows[0].creado_por_cuenta as string;
    expect(cuentaDelPago).toBe(await cuentaDe());

    // La caja restablece el portal con la referencia SPEI abierta: la cuenta que creó el pago desaparece
    const panel = await entrar(p.e.app, 'admin.demo');
    if (panel.res.body.requiereElegirPrivada) await panel.api.put(`${V}/sesion/privada`, { privadaId: p.e.ids.privadas.norte });
    expect((await panel.api.post(`${V}/titulares/${p.e.ids.titulares.maria}/portal/restablecer`, {})).status).toBe(200);
    expect(await cuentaDe()).toBeUndefined();
    expect((await p.pago(pagoId)).estado).toBe('pendiente');

    // Llega la transferencia: el webhook confirma contra Openpay y aplica sin la cuenta (ticket en línea, adeudo pagado)
    const cargo = f.cobrar(pagoId);
    expect((await p.webhook(p.evento(cargo.id, pagoId))).status).toBe(200);
    expect(await p.pago(pagoId)).toMatchObject({ estado: 'aplicado', motivo: null });
    const tickets = await p.ticketsDe(pagoId);
    expect(tickets).toHaveLength(1);
    expect(tickets[0]).toMatchObject({ metodo: 'en_linea', total: 36000, autor_sistema: 'pasarela' });
    expect(await p.movidos()).toBeGreaterThan(0);
    // La bitácora del pago no se rompió por la cuenta ausente (sin FK)
    expect((await p.bitacoraDe(pagoId)).map((b) => b.accion)).toEqual(expect.arrayContaining(['crear', 'aplicar']));

    // Y quien crea la cuenta nueva (con sus avisos y términos) ve el pago aplicado
    const nueva = await p.e.api(undefined, '203.0.113.72').post(`${R}/acceso/crear`, { celular, contrasena: CONTRASENA_F1R, avisoPrivacidad: AVISO_VIGENTE, terminos: TERMINOS_VIGENTE });
    expect(nueva.status).toBe(200);
    const visto = await p.e.api(nueva.body.token, '203.0.113.72').get(`${R}/pagos/${pagoId}`);
    expect([visto.status, visto.body.estado]).toEqual([200, 'aplicado']);
  }, 60000);
});
