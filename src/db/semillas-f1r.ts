/**
 * Extensión ficticia F1-R del escenario F1 (spec 002, §Datos de ejemplo), solo para la app de residentes.
 * Es aditiva: no cambia F1 ni lo que usan las pruebas de la 001 (por eso no va en `sembrarF1`). Corre con el rol
 * de la app sobre una base que ya tiene F1 (Demo Norte) y se puede repetir sin duplicar nada.
 */
import { registrarNumeroDeSemilla } from './inventario';
import { hash } from '@node-rs/argon2';
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { sha256 } from '../comun/sha256';
import { AccesoResidenteDb, huellaCodigo } from './acceso-residente';
import { conContexto } from './contexto';
import { Privada, Tag, Titular, Vehiculo } from './entidades';

export const PASSWORD_F1R = 'demo-f1r-no-real';
export const CORREOS_F1R = { maria: 'maria.ejemplo@example.com', ana: 'ana.prueba@example.com' } as const;
/** Celulares ficticios con los que entran (spec 020: la cuenta se identifica por celular). El de María es el de F1. */
export const CELULARES_F1R = { maria: '8710000001', ana: '8710000003' } as const;

export async function sembrarF1R(ds: DataSource): Promise<void> {
  // La empresa y las privadas de `admin.demo` salen de la función de acceso (la misma del inicio de sesión): sin operador, nadie ve "todas las empresas".
  const [admin] = (await ds.query("SELECT empresa_id, privadas FROM acceso_buscar_usuario('admin.demo')")) as { empresa_id: string; privadas: string[] }[];
  const norte = admin
    ? await conContexto(ds, { empresaId: admin.empresa_id, privadas: admin.privadas, rol: 'administrador' }, (m) => m.findOneBy(Privada, { nombre: 'Demo Norte' }))
    : null;
  if (!norte) throw new Error('Falta el escenario F1-I (Demo Norte): corre sembrar:f1 antes.');

  await conContexto(ds, { empresaId: norte.empresaId, privadas: [norte.id], privadaId: norte.id, rol: 'administrador' }, async (m) => {
    const base = { empresaId: norte.empresaId, privadaId: norte.id };
    const titular = async (nombre: string) => {
      const t = await m.findOneBy(Titular, { privadaId: norte.id, nombre });
      if (!t) throw new Error(`Falta ${nombre} del escenario F1.`);
      return t;
    };
    const [maria, ana] = [await titular('María Ejemplo'), await titular('Ana Prueba')];
    await m.update(Titular, { id: maria.id }, { correo: CORREOS_F1R.maria });
    // Ana: con correo, con celular (en F1 tiene el provisional y sin celular no podría entrar, spec 020) y sin tenencia (1 de sus 2 datos faltantes).
    await m.update(Titular, { id: ana.id }, { correo: CORREOS_F1R.ana, celular: CELULARES_F1R.ana, tenencia: null });

    let sedan = await m.findOneBy(Vehiculo, { titularId: ana.id, marcaModelo: 'Sedán Demo' });
    if (!sedan) sedan = await m.save(Vehiculo, { ...base, titularId: ana.id, marcaModelo: 'Sedán Demo', placas: null, placasNorm: null });

    const tag = async (numero: string, datos: Partial<Tag>) => {
      if (await m.existsBy(Tag, { privadaId: norte.id, numero })) return;
      await m.insert(Tag, { ...base, numero, ...datos } as Tag);
      await registrarNumeroDeSemilla(m, { ...base, numero });
    };
    await tag('10000005', { titularId: ana.id, unidadId: ana.unidadId, vehiculoId: sedan.id, pagadoHasta: '2027-03-01' });
    // Frame 09: un TAG pendiente de activar, sin pago y sin vehículo.
    await tag('10000006', { titularId: maria.id, unidadId: maria.unidadId, estadoAdmin: 'pendiente_activar', pagadoHasta: null });
  });

  await crearCuentaDeMaria(new AccesoResidenteDb(ds));
}

/** Por el mismo camino que la app (código, verificación, contraseña), para no escribir en las tablas de cuentas a mano. */
async function crearCuentaDeMaria(acceso: AccesoResidenteDb): Promise<void> {
  const celular = CELULARES_F1R.maria;
  if (await acceso.buscarCuenta(celular)) return;
  const codigo = String(randomInt(0, 1_000_000)).padStart(6, '0');
  const verificacion = randomBytes(32).toString('base64url');
  const token = randomBytes(32).toString('base64url');
  const emitido = await acceso.emitirCodigo(randomUUID(), celular, 'activar', huellaCodigo(celular, 'activar', codigo), null);
  if (emitido.estado !== 'emitido') throw new Error(`No se pudo crear la cuenta de María: ${emitido.estado}.`);
  const verificado = await acceso.verificarCodigo(celular, 'activar', huellaCodigo(celular, 'activar', codigo), sha256(verificacion));
  if (verificado.resultado !== 'ok') throw new Error(`No se pudo crear la cuenta de María: ${verificado.resultado}.`);
  const fijada = await acceso.fijarContrasena(celular, 'activar', sha256(verificacion), await hash(PASSWORD_F1R), sha256(token), 'app', { inactividadDias: 7, vidaMaximaDias: 30 });
  if (fijada.resultado !== 'ok') throw new Error(`No se pudo crear la cuenta de María: ${fijada.resultado}.`);
  await acceso.cerrarSesion(sha256(token)); // la sesión de la siembra no la usa nadie
}
