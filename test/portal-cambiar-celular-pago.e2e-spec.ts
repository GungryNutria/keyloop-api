import { CONTRASENA_F1R, entrar } from './arnes';
import { openpayFalso } from './openpay-falso';
import { R, piezas } from './pagos-piezas';
import { CELULARES_F1R } from '../src/db/semillas-f1r';

const V = '/api/v1';

/** SCRUM-84: un pago SPEI abierto sigue visible después de mover la cuenta y de separarla. Datos solo sintéticos. */
describe('cambiar el celular con un pago SPEI abierto', () => {
  const f = openpayFalso();
  const p = piezas(f, 'spei', { codigoModo: 'ninguno' });
  const A = CELULARES_F1R.maria;

  beforeAll(() => p.iniciar());
  afterAll(async () => {
    await p.e?.cerrar();
  });

  it('se ve con el número nuevo, con la cuenta movida y con la cuenta separada', async () => {
    const pagoId = await p.pagar('cambiar-celular-1');
    const panel = await entrar(p.e.app, 'admin.demo');
    if (panel.res.body.requiereElegirPrivada) await panel.api.put(`${V}/sesion/privada`, { privadaId: p.e.ids.privadas.norte });
    const maria = p.e.ids.titulares.maria;
    const verCon = async (celular: string, ip: string) => {
      await p.e.aceptarAviso(celular);
      await p.e.aceptarTerminos(celular);
      const s = await p.e.api(undefined, ip).post(`${R}/sesion`, { celular, contrasena: CONTRASENA_F1R });
      expect(s.status).toBe(200);
      const visto = await p.e.api(s.body.token, ip).get(`${R}/pagos/${pagoId}`);
      return [visto.status, visto.body.estado];
    };
    const cambiar = async (celular: string) => (await panel.api.patch(`${V}/titulares/${maria}`, { celular, cuentaPortal: 'conservar' })).body.portalCambio as string;

    expect(await cambiar('8718400901')).toBe('movida');
    expect(await verCon('8718400901', '203.0.113.81')).toEqual([200, 'pendiente']);
    await p.e.nuevoResidente('8718400901', 'Comparte Con Maria');
    expect(await cambiar(A)).toBe('separada');
    await p.e.api(undefined, '203.0.113.82').post(`${R}/sesion`, { celular: A, contrasena: CONTRASENA_F1R });
    expect(await verCon(A, '203.0.113.83')).toEqual([200, 'pendiente']);
  }, 60000);
});
