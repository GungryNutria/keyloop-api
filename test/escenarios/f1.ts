/**
 * Escenario ficticio F1 (spec 001, §Criterios de aceptación). Todo es inventado: nada de datos reales.
 * Lo siembra `npm run sembrar:f1` (se niega con APP_ENV=production) y lo usan las pruebas de integración.
 * Corre con el rol de la app (`keyloop_app`) y pone el contexto de cada empresa, como la API.
 */
import { hash } from '@node-rs/argon2';
import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { normalizarTexto } from '../../src/core/unidad';
import { conContexto } from '../../src/db/contexto';
import {
  Calle, CicloEscolar, DatosFiscales, Descuento, Empresa, Marbete, MarbeteAsignacion, Privada, SerieFolio, Tag, Tarifa,
  Titular, Unidad, Usuario, UsuarioPrivada, Vehiculo,
} from '../../src/db/entidades';

export const PASSWORD_F1 = 'demo-f1-no-real';

export interface IdsF1 {
  empresas: { accesosDemo: string; otraEmpresaDemo: string };
  privadas: { norte: string; sur: string; poniente: string };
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
  anualidadMesesCobrados: 12,
  ivaBp: 1600,
};

export async function sembrarF1(ds: DataSource): Promise<IdsF1> {
  const id = () => randomUUID();
  const hashF1 = await hash(PASSWORD_F1);
  const e = { accesosDemo: id(), otraEmpresaDemo: id() };
  const p = { norte: id(), sur: id(), poniente: id() };
  const usuarios: Record<string, string> = {};
  const titulares: Record<string, string> = {};
  const tags: Record<string, string> = {};

  // 1. Plataforma, como operador: empresas, privadas y la configuración inicial de cada una.
  await conContexto(ds, { empresaId: null, privadas: [], rol: 'operador' }, async (m) => {
    await m.insert(Empresa, [
      { id: e.accesosDemo, nombre: 'Accesos Demo' },
      { id: e.otraEmpresaDemo, nombre: 'Otra Empresa Demo' },
    ]);
    await m.insert(Privada, [
      { id: p.norte, empresaId: e.accesosDemo, nombre: 'Demo Norte', organizacionCarga: 'DEMO', metodosPagoActivos: ['efectivo', 'tarjeta'], metodoPagoOmision: 'efectivo' },
      { id: p.sur, empresaId: e.accesosDemo, nombre: 'Demo Sur', organizacionCarga: 'DEMO SUR', metodosPagoActivos: ['efectivo', 'tarjeta', 'transferencia'], metodoPagoOmision: 'tarjeta' },
      { id: p.poniente, empresaId: e.otraEmpresaDemo, nombre: 'Demo Poniente', organizacionCarga: 'DEMO PONIENTE', metodosPagoActivos: ['efectivo', 'tarjeta'], metodoPagoOmision: 'efectivo' },
    ]);
    await m.insert(SerieFolio, [
      { privadaId: p.norte, empresaId: e.accesosDemo, serie: 'ticket', siguiente: 40249 },
      { privadaId: p.sur, empresaId: e.accesosDemo, serie: 'ticket', siguiente: 1000 },
      { privadaId: p.poniente, empresaId: e.otraEmpresaDemo, serie: 'ticket', siguiente: 1 },
    ]);
    const tarifa = (privadaId: string, empresaId: string) => ({ privadaId, empresaId, vigenteDesde: '2026-01-01', ...PRECIOS_NORTE });
    await m.insert(Tarifa, [tarifa(p.norte, e.accesosDemo), tarifa(p.sur, e.accesosDemo), tarifa(p.poniente, e.otraEmpresaDemo)]);
    await m.insert(CicloEscolar, [
      { privadaId: p.norte, empresaId: e.accesosDemo, nombre: '2026-2027', inicio: '2026-08-01', fin: '2027-07-31' },
      { privadaId: p.norte, empresaId: e.accesosDemo, nombre: '2027-2028', inicio: '2027-08-01', fin: '2028-07-31' },
    ]);
    await m.insert(Descuento, [
      { privadaId: p.norte, empresaId: e.accesosDemo, nombre: 'Demo 10 %', tipo: 'porcentaje', valor: 1000, aplicaA: 'mensualidades' },
      { privadaId: p.norte, empresaId: e.accesosDemo, nombre: 'Porta tag de cortesía', tipo: 'porcentaje', valor: 10000, aplicaA: 'porta_tag' },
    ]);
    usuarios.operador = id();
    usuarios['admin.demo'] = id();
    usuarios['admin.poniente'] = id();
    await m.insert(Usuario, [
      { id: usuarios.operador, empresaId: null, usuario: 'operador', nombre: 'Operador MEJ', rol: 'operador', hash: hashF1 },
      { id: usuarios['admin.demo'], empresaId: e.accesosDemo, usuario: 'admin.demo', nombre: 'Admin Demo', rol: 'administrador', hash: hashF1 },
      { id: usuarios['admin.poniente'], empresaId: e.otraEmpresaDemo, usuario: 'admin.poniente', nombre: 'Admin Poniente', rol: 'administrador', hash: hashF1 },
    ]);
  });

  // 2. Cada empresa: sus usuarios y sus datos operativos.
  const nuevoUsuario = (empresaId: string, usuario: string, rol: string): Partial<Usuario> => {
    usuarios[usuario] = id();
    return { id: usuarios[usuario], empresaId, usuario, nombre: usuario, rol, hash: hashF1 };
  };

  await conContexto(ds, { empresaId: e.accesosDemo, privadas: [p.norte, p.sur], rol: 'administrador' }, async (m) => {
    await m.insert(Usuario, [
      nuevoUsuario(e.accesosDemo, 'super.norte', 'supervisor'),
      nuevoUsuario(e.accesosDemo, 'caja.norte', 'cajero'),
      nuevoUsuario(e.accesosDemo, 'caja2.norte', 'cajero'),
      nuevoUsuario(e.accesosDemo, 'caja.sur', 'cajero'),
      nuevoUsuario(e.accesosDemo, 'caja.ambas', 'cajero'),
    ] as Usuario[]);
    const asigna = (u: string, privadaId: string) => ({ usuarioId: usuarios[u], privadaId, empresaId: e.accesosDemo });
    await m.insert(UsuarioPrivada, [
      asigna('super.norte', p.norte), asigna('caja.norte', p.norte), asigna('caja2.norte', p.norte),
      asigna('caja.sur', p.sur), asigna('caja.ambas', p.norte), asigna('caja.ambas', p.sur),
    ]);

    const calleId = id();
    const unidadA = id();
    const unidadB = id();
    const base = { empresaId: e.accesosDemo, privadaId: p.norte };
    await m.insert(Calle, { id: calleId, ...base, nombre: 'Calle Uno', nombreNorm: 'calle uno', claveCorta: 'UNO' });
    await m.insert(Unidad, [
      { id: unidadA, ...base, calleId, edificio: 'A', interior: '101', clave: 'UNO-A-101', busqueda: 'calle uno a 101' },
      { id: unidadB, ...base, calleId, edificio: 'B', interior: '204', clave: 'UNO-B-204', busqueda: 'calle uno b 204' },
    ]);

    const titular = (clave: string, nombre: string, tipo: string, extra: Partial<Titular> = {}) => {
      titulares[clave] = id();
      return { id: titulares[clave], ...base, tipo, nombre, busqueda: normalizarTexto(`${nombre} ${extra.razonSocial ?? ''} ${extra.alumno ?? ''} ${extra.celular ?? ''}`), ...extra } as Titular;
    };
    await m.insert(Titular, [
      titular('maria', 'María Ejemplo', 'residente', { unidadId: unidadA, tenencia: 'propietario', celular: '8710000001' }),
      titular('ana', 'Ana Prueba', 'residente', { unidadId: unidadB, tenencia: 'propietario' }),
      titular('jose', 'José Muestra', 'residente', { unidadId: unidadB, tenencia: 'propietario' }),
      titular('jardines', 'Jardines Demo', 'proveedor', { razonSocial: 'Jardines Demo SA de CV', conFactura: true }),
      titular('luis', 'Luis Ficticio', 'escolar', { escuela: 'Escuela Demo', puesto: 'padre de familia', alumno: 'Alumno Ficticio', nivel: 'primaria' }),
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
    const sur = { empresaId: e.accesosDemo, privadaId: p.sur };
    titulares.sur = id();
    await m.insert(Titular, { id: titulares.sur, ...sur, tipo: 'proveedor', nombre: 'Titular Sur Demo', busqueda: 'titular sur demo' });
    tags['sur:10000001'] = id();
    await m.insert(Tag, { id: tags['sur:10000001'], ...sur, numero: '10000001', titularId: titulares.sur, pagadoHasta: '2026-11-01' });
  });

  await conContexto(ds, { empresaId: e.otraEmpresaDemo, privadas: [p.poniente], rol: 'administrador' }, async (m) => {
    await m.insert(Usuario, [nuevoUsuario(e.otraEmpresaDemo, 'caja.poniente', 'cajero')] as Usuario[]);
    await m.insert(UsuarioPrivada, { usuarioId: usuarios['caja.poniente'], privadaId: p.poniente, empresaId: e.otraEmpresaDemo });
    const pon = { empresaId: e.otraEmpresaDemo, privadaId: p.poniente };
    titulares.poniente = id();
    await m.insert(Titular, { id: titulares.poniente, ...pon, tipo: 'proveedor', nombre: 'Titular Poniente Demo', busqueda: 'titular poniente demo' });
    tags['poniente:10000001'] = id();
    await m.insert(Tag, { id: tags['poniente:10000001'], ...pon, numero: '10000001', titularId: titulares.poniente, pagadoHasta: '2026-11-01' });
  });

  return { empresas: e, privadas: p, usuarios, titulares, tags };
}
