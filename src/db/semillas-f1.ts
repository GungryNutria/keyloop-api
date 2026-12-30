/**
 * Escenario ficticio F1-I (spec 001 §Criterios de aceptación, con los cambios de la spec 003): una sola empresa,
 * "InnovAccess", con Demo Norte y Demo Sur; sin operador ni otras empresas. Todo es inventado: nada de datos reales.
 * Lo siembra `dist/sembrar-f1.js` (`npm run sembrar:f1:dist`; se niega con APP_ENV=production) y lo usan las pruebas de integración.
 * Corre con el rol de la app (`keyloop_app`) y pone el contexto de la empresa y sus dos privadas, como la API para un administrador.
 */
import { registrarBloque } from './inventario';
import { hash } from '@node-rs/argon2';
import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { celularVisible, TELEFONO_PROVISIONAL } from '../core/contacto';
import { normalizarTexto } from '../core/unidad';
import { conContexto } from './contexto';
import {
  CajaInicial, Calle, CicloEscolar, DatosFiscales, Descuento, Empresa, Marbete, MarbeteAsignacion, Privada, SerieFolio, Tag, Tarifa,
  Titular, Unidad, Usuario, UsuarioPrivada, Vehiculo,
} from './entidades';

export const PASSWORD_F1 = 'demo-f1-no-real';

/**
 * SCRUM-82: las dos privadas empiezan con la caja configurada y dinero de sobra ($100,000); sin eso no se cierra ni sale efectivo. La fecha es anterior a los
 * movimientos de cualquier escenario.
 */
export const CAJA_F1 = { fecha: '2026-01-01', centavos: 10_000_000 } as const;

export interface IdsF1 {
  empresas: { innovaccess: string };
  privadas: { norte: string; sur: string };
  usuarios: Record<string, string>;
  titulares: Record<string, string>;
  tags: Record<string, string>;
}

const PRECIOS_NORTE = {
  mensualResidente: 9000,
  mensualProveedor: 11500,
  mensualPersonalEspecial: 0,
  cicloEscolar: 20000,
  nuevoTag: 20000,
  reposicion: 15000,
  portaTag: 3000,
  ivaBp: 1600,
};

export async function sembrarF1(ds: DataSource): Promise<IdsF1> {
  const id = () => randomUUID();
  const hashF1 = await hash(PASSWORD_F1);
  const e = { innovaccess: id() };
  const p = { norte: id(), sur: id() };
  const usuarios: Record<string, string> = {};
  const titulares: Record<string, string> = {};
  const tags: Record<string, string> = {};

  const nuevoUsuario = (usuario: string, rol: string): Partial<Usuario> => {
    usuarios[usuario] = id();
    return { id: usuarios[usuario], empresaId: e.innovaccess, usuario, nombre: usuario, rol, hash: hashF1 };
  };

  // Una sola transacción como administrador de InnovAccess: la empresa, sus privadas, su configuración, sus usuarios y los datos operativos.
  await conContexto(ds, { empresaId: e.innovaccess, privadas: [p.norte, p.sur], rol: 'administrador' }, async (m) => {
    await m.insert(Empresa, { id: e.innovaccess, nombre: 'InnovAccess' });
    await m.insert(Privada, [
      { id: p.norte, empresaId: e.innovaccess, nombre: 'Demo Norte', organizacionCarga: 'DEMO', textoPublicitario: 'Anúnciate aquí (demo)', telefonoEmergencia: '8710000099', metodosPagoActivos: ['efectivo', 'tarjeta'], metodoPagoOmision: 'efectivo' },
      { id: p.sur, empresaId: e.innovaccess, nombre: 'Demo Sur', organizacionCarga: 'DEMO SUR', metodosPagoActivos: ['efectivo', 'tarjeta', 'transferencia'], metodoPagoOmision: 'tarjeta' },
    ]);
    await m.insert(SerieFolio, [
      { privadaId: p.norte, empresaId: e.innovaccess, serie: 'ticket', siguiente: 40249 },
      { privadaId: p.sur, empresaId: e.innovaccess, serie: 'ticket', siguiente: 1000 },
    ]);
    const tarifa = (privadaId: string) => ({ privadaId, empresaId: e.innovaccess, vigenteDesde: '2026-01-01', ...PRECIOS_NORTE });
    await m.insert(Tarifa, [tarifa(p.norte), tarifa(p.sur)]);
    await m.insert(CicloEscolar, [
      { privadaId: p.norte, empresaId: e.innovaccess, nombre: '2026-2027', inicio: '2026-08-01', fin: '2027-07-31' },
      { privadaId: p.norte, empresaId: e.innovaccess, nombre: '2027-2028', inicio: '2027-08-01', fin: '2028-07-31' },
    ]);
    await m.insert(Descuento, [
      { privadaId: p.norte, empresaId: e.innovaccess, nombre: 'Demo 10 %', tipo: 'porcentaje', valor: 1000, aplicaA: 'mensualidades' },
      { privadaId: p.norte, empresaId: e.innovaccess, nombre: 'Porta tag de cortesía', tipo: 'porcentaje', valor: 10000, aplicaA: 'porta_tag' },
    ]);
    await m.insert(Usuario, [
      nuevoUsuario('admin.demo', 'administrador'),
      nuevoUsuario('super.norte', 'supervisor'),
      nuevoUsuario('caja.norte', 'cajero'),
      nuevoUsuario('caja2.norte', 'cajero'),
      nuevoUsuario('caja.sur', 'cajero'),
      nuevoUsuario('caja.ambas', 'cajero'),
    ] as Usuario[]);
    const asigna = (u: string, privadaId: string) => ({ usuarioId: usuarios[u], privadaId, empresaId: e.innovaccess });
    await m.insert(UsuarioPrivada, [
      asigna('super.norte', p.norte), asigna('caja.norte', p.norte), asigna('caja2.norte', p.norte),
      asigna('caja.sur', p.sur), asigna('caja.ambas', p.norte), asigna('caja.ambas', p.sur),
    ]);

    await m.insert(CajaInicial, [p.norte, p.sur].map((privadaId) => ({
      empresaId: e.innovaccess, privadaId, creadoPor: usuarios['admin.demo'], fecha: CAJA_F1.fecha,
      montoCentavos: CAJA_F1.centavos, desglose: { '100000': CAJA_F1.centavos / 100_000 }, saldoInicialCentavos: CAJA_F1.centavos,
    })));

    const calleId = id();
    const unidadA = id();
    const unidadB = id();
    const base = { empresaId: e.innovaccess, privadaId: p.norte };
    await m.insert(Calle, { id: calleId, ...base, nombre: 'Calle Uno', nombreNorm: 'calle uno', claveCorta: 'UNO' });
    await m.insert(Unidad, [
      { id: unidadA, ...base, calleId, edificio: 'A', interior: '101', clave: 'UNO-A-101', busqueda: 'calle uno a 101' },
      { id: unidadB, ...base, calleId, edificio: 'B', interior: '204', clave: 'UNO-B-204', busqueda: 'calle uno b 204' },
    ]);

    const titular = (clave: string, nombre: string, tipo: string, extra: Partial<Titular> = {}) => {
      titulares[clave] = id();
      return { id: titulares[clave], ...base, tipo, nombre, busqueda: normalizarTexto(`${nombre} ${extra.razonSocial ?? ''} ${extra.alumno ?? ''} ${celularVisible(extra.celular) ?? ''}`), ...extra } as Titular;
    };
    await m.insert(Titular, [
      titular('maria', 'María Ejemplo', 'residente', { unidadId: unidadA, tenencia: 'propietario', celular: '8710000001' }),
      // Ana y José están ya migrados (003/REQ-12): tienen el teléfono provisional, que no entra en el texto de búsqueda.
      titular('ana', 'Ana Prueba', 'residente', { unidadId: unidadB, tenencia: 'propietario', celular: TELEFONO_PROVISIONAL }),
      titular('jose', 'José Muestra', 'residente', { unidadId: unidadB, tenencia: 'propietario', celular: TELEFONO_PROVISIONAL }),
      titular('jardines', 'Jardines Demo', 'proveedor', { razonSocial: 'Jardines Demo SA de CV', conFactura: true, celular: '8710000005' }),
      titular('luis', 'Luis Ficticio', 'escolar', { escuela: 'Escuela Demo', puesto: 'padre de familia', alumno: 'Alumno Ficticio', nivel: 'primaria', celular: '8710000006' }),
      titular('visita', 'Visita Demo', 'visita_programada'),
      titular('pedro', 'Pedro Especial', 'personal_especial', { dependenciaMotivo: 'Policía municipal' }),
    ]);

    const autoDemo = id();
    const autoLuis = id();
    await m.insert(Vehiculo, [
      { id: autoDemo, ...base, titularId: titulares.maria, marcaModelo: 'Auto Demo', placas: 'ABC-123-A', placasNorm: 'abc123a' },
      { id: autoLuis, ...base, titularId: titulares.luis, marcaModelo: 'Auto Demo', placas: 'XYZ-987-B', placasNorm: 'xyz987b' },
    ]);
    await m.insert(DatosFiscales, {
      ...base, titularId: titulares.jardines, rfc: 'JDE010101AB1', razonSocial: 'Jardines Demo SA de CV', regimen: '601', cp: '27000', usoCfdi: 'G03',
    });

    const tag = (numero: string, titular: string, pagadoHasta: string | null, extra: Partial<Tag> = {}) => {
      tags[`norte:${numero}`] = id();
      return { id: tags[`norte:${numero}`], ...base, numero, titularId: titulares[titular], pagadoHasta, ...extra } as Tag;
    };
    await m.insert(Tag, [
      tag('10000001', 'maria', '2026-11-01', { unidadId: unidadA, vehiculoId: autoDemo }),
      tag('10000002', 'maria', '2026-09-01', { unidadId: unidadA }),
      tag('10000003', 'ana', '2026-12-01', { unidadId: unidadB }),
      tag('10000004', 'jose', '2026-07-01', { unidadId: unidadB }),
      tag('10000010', 'jardines', '2026-11-01'),
      tag('10000020', 'luis', '2027-07-01', { vehiculoId: autoLuis }),
      tag('10000040', 'visita', null, { sinCobro: true }),
      tag('10000050', 'pedro', null, { sinCobro: true }),
    ]);
    const marbete018 = id();
    await m.insert(Marbete, [
      { id: marbete018, ...base, folio: '018', categoria: 'escolar', estado: 'asignado', vehiculoId: autoLuis },
      { ...base, folio: '019', categoria: 'escolar' },
      { ...base, folio: '020', categoria: 'escolar' },
    ]);
    await m.insert(MarbeteAsignacion, { ...base, marbeteId: marbete018, vehiculoId: autoLuis });

    // Demo Sur: un titular con el mismo número de TAG que en Demo Norte.
    const sur = { empresaId: e.innovaccess, privadaId: p.sur };
    titulares.sur = id();
    await m.insert(Titular, { id: titulares.sur, ...sur, tipo: 'proveedor', nombre: 'Titular Sur Demo', busqueda: 'titular sur demo', celular: '8710000007' });
    tags['sur:10000001'] = id();
    await m.insert(Tag, { id: tags['sur:10000001'], ...sur, numero: '10000001', titularId: titulares.sur, pagadoHasta: '2026-11-01' });
    // Spec 041: en las dos privadas, el bloque 10000001 a 10001000; los que ya tiene alguien quedan entregados y los demás, Libres.
    for (const b of [base, sur]) await registrarBloque(m, { ...b, usuarioId: null, primero: '10000001', cantidad: 1000, llave: 'semilla-f1' });
  });

  return { empresas: e, privadas: p, usuarios, titulares, tags };
}
